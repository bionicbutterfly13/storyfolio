// fork: search text - transcription markers in page text ("[?]", "[crossed out]", "[strike]..[/strike]",
// "[crossed out: word]", "[illegible]", ...) are the transcriber's notes, not the writer's words. This module is the
// single definition of how they are removed. The same algorithm runs in three places and must stay identical:
//   - here (TypeScript): embeddings (DescriptionEmbeddingService) and the body of the SQL function below;
//   - Postgres: f_strip_page_markers(text, boolean) (PL/pgSQL, src/schema/functions.ts), which fills the stored search
//     text (description_search_text) that all-text search matches;
//   - the web client: web/src/lib/utils/page-text-markers.ts (a copy; highlights map back onto the original text).
// Every case in test/fixtures/page-text-marker-cases.json runs against all three. No imports: the schema imports this.
//
// Algorithm (linear in the length of the page; every step is one pass):
//   0. Control characters other than tab, line feed and carriage return are dropped first, so a page can never forge
//      or hide a BARRIER (U+0002).
//   1. Tokens: a bracket group with no bracket inside ("[...]"), a run of text without "[", or a lone "[".
//   2. Each bracket group is classified by the text inside it (MARKER_PATTERNS; anything else stays as written):
//      - transparent, hides nothing: "[?]" (uncertain reading of the word before it), layout notes ("[left page]");
//      - colon marker "[crossed out: word]": its words stay, the label goes (struck ones become a barrier when
//        struck text is dropped);
//      - omission, something there cannot be read: "[...]", "[illegible]", "[gap]", "[cut off]", "[covered by
//        finger]", "[scribble]", "[symbol]", ... become BARRIER;
//      - struck tags. Tag-style names ("[strike]", "[strikethrough]", "[del]", "[s]", ...) pair with a stack, nearest
//        open tag first, with any tag-style closer ("[strike]x[/del]" is a pair). A descriptive label ("[crossed out]",
//        "[struck-through text]", "[scratched out]", ...) is mostly a stand-alone note, so it opens a span only when
//        the next label of its family (cross, struck, strike, stroke, scratch, del) after it is a closer
//        ("[crossed out]x[/cross-out]"); tag-style and descriptive tags never pair with each other.
//        A paired tag is transparent (its words stay); when struck text is dropped, the whole outermost pair and
//        everything in it becomes one BARRIER. An unpaired struck tag ("[crossed out]", "[struck through word]", an
//        unclosed "[strike]", an orphan "[/strike]") means a word was struck there and cannot be read: BARRIER, the
//        text around it stays.
//   3. BARRIER is a non-space, non-letter character that replaces the marker, so the words on either side stay
//      separate words but no phrase can match across it ("turned [illegible] on" never holds "turned on").
//   4. Each run of transparent markers (with only spaces/tabs between them) is removed together with the spaces and
//      tabs before it, and becomes one space only when a word character (letter, digit, MARK_RANGES or hyphen)
//      follows and there was a space before it or a word character right before it: "turned [?] on" -> "turned on",
//      "word[?]." -> "word.", "foo[?]bar" -> "foo bar". Two words are never glued into one.

/**
 * The one switch for struck-through text in search (fork: search text). false = the words between paired strike tags
 * and in "[crossed out: word]" stay searchable (the writer did write them); true = they are dropped like the tags.
 * Flipping it changes the stored search text, so a migration must refill description_search_text.
 * Embeddings always drop struck text (pageTextForEmbedding).
 */
export const SEARCH_DROPS_STRUCK_TEXT = false;

/** Marker words that mean struck-through or deleted text. */
const STRUCK_HEAD =
  '(?:strike(?:through|out)?|struck(?:through|out)?|stroke(?:through|out)|cross(?:e[ds]|ing)?(?:out|through|off)?|del|delete[ds]?|deletions?|scratch(?:e[ds]|ing)?(?:out)?)';
/** Marker words for text that is missing or cannot be read. */
const OMISSION_HEAD = String.raw`(?:illegible|unclear|cut[ \t-]*off|scribbl(?:e[ds]?|ing)|cover(?:ed|ing)|obscured|gap|symbols?)`;
/** Marker words for page layout, which hide no text. */
const LAYOUT_HEAD = String.raw`(?:(?:left|right)[ \t-]*page)`;
/** Words that only qualify a marker ("crossed out text", "covered by finger"); never a marker on their own. */
const MODIFIER =
  '(?:out|through|off|text|words?|letters?|lines?|by|fingers?|thumbs?|partially|partly|several|body|rest|doodles?|ink|blots?)';
const SEP = String.raw`[ \t/-]+`;
const HEAD = `(?:${STRUCK_HEAD}|${OMISSION_HEAD}|${LAYOUT_HEAD})`;
const TOKEN = `(?:${HEAD}|${MODIFIER})`;

/**
 * Regex sources shared by both engines, in syntax JavaScript and Postgres AREs read the same way. All but `token`
 * are anchored tests on the short text inside one bracket group (case-insensitive where noted), so none can rescan.
 */
export const MARKER_PATTERNS = {
  /** Step 1: one token. Every match is unambiguous, so both engines split the text the same way. */
  token: String.raw`\[[^\[\]]*\]|[^\[]+|\[`,
  /** "[?]", "[??]": transparent. */
  query: String.raw`^[ \t]*\?+[ \t]*$`,
  /** "[...]", "[…]": omission. */
  ellipsis: String.raw`^[ \t]*(?:\.{2,}|…+)[ \t]*$`,
  /** A marker description (before any colon): marker words only, one of them a head word (case-insensitive). */
  descriptor: String.raw`^[ \t]*(?:/[ \t]*)?(?:${MODIFIER}${SEP})*${HEAD}(?:${SEP}${TOKEN})*\??[ \t]*$`,
  /** A closing tag ("[/strike]"). */
  closing: String.raw`^[ \t]*/`,
  /** A tag-style struck name, opening or closing, the whole text inside the brackets (case-insensitive). */
  tagStyle: String.raw`^[ \t]*(?:/[ \t]*)?(?:strike(?:[ \t-]*(?:through|out))?|stroke[ \t-]*out|cross[ \t-]*through|del(?:eted)?|s)[ \t]*$`,
  /** The family of a descriptive struck label: its first struck word stem (case-insensitive). */
  family: '(cross|struck|strike|stroke|scratch|del)',
  /** The description has a struck-through word (case-insensitive). */
  struck: `(?:^|[^a-z])${STRUCK_HEAD}(?:[^a-z]|$)`,
  /** The description has an omission word (case-insensitive); omission wins over struck ("[illegible/crossed out]"). */
  omission: `(?:^|[^a-z])${OMISSION_HEAD}(?:[^a-z]|$)`,
  /** Colon content with nothing in it ("[crossed out: ]" is a stand-alone marker). */
  blank: String.raw`^[ \t\r\n]*$`,
  /** A text piece that may sit inside a run of transparent markers. */
  horizontalSpace: String.raw`^[ \t]*$`,
} as const;

/**
 * Marks that count as word characters next to a removed marker, the same ranges in both engines: combining
 * diacritical marks (and their extended and supplement blocks, marks for symbols, half marks) and the variation
 * selectors U+FE00-FE0F. Not the zero-width joiner U+200D (a format character in both engines).
 */
const MARK_RANGES = String.raw`\u0300-\u036f\u1ab0-\u1aff\u1dc0-\u1dff\u20d0-\u20ff\ufe00-\ufe0f\ufe20-\ufe2f`;
/** Word characters for the spacing rule: letters and digits (JavaScript \p{L}\p{N}, Postgres [[:alnum:]]), marks, "-". */
// eslint-disable-next-line no-misleading-character-class -- the marks are meant one by one, not combined with a base
const WORD_REGEX = new RegExp(String.raw`^[\p{L}\p{N}${MARK_RANGES}-]$`, 'u');
const SQL_WORD = `[[:alnum:]${MARK_RANGES}-]`;
/** Struck label families, in the order of MARKER_PATTERNS.family (descriptive labels pair within a family only). */
const FAMILIES = ['cross', 'struck', 'strike', 'stroke', 'scratch', 'del'];

export const BARRIER = '\u{2}';

/** Control characters dropped before cleaning (Postgres; JavaScript uses isControl, U+0000 cannot occur in Postgres text). */
const CONTROL_CHARACTERS = String.raw`[\u0001-\u0008\u000b\u000c\u000e-\u001f]`;

const isControl = (code: number) => code < 0x20 && code !== 0x09 && code !== 0x0a && code !== 0x0d;

/** The text without control characters other than tab, line feed and carriage return (step 0). */
export const stripControlCharacters = (text: string) => {
  let out = '';
  let start = 0;
  for (let index = 0; index < text.length; index++) {
    if (!isControl(text.codePointAt(index)!)) {
      continue;
    }
    out += text.slice(start, index);
    start = index + 1;
  }
  return start === 0 ? text : out + text.slice(start);
};

const QUERY_REGEX = new RegExp(MARKER_PATTERNS.query);
const ELLIPSIS_REGEX = new RegExp(MARKER_PATTERNS.ellipsis);
const DESCRIPTOR_REGEX = new RegExp(MARKER_PATTERNS.descriptor, 'i');
const CLOSING_REGEX = new RegExp(MARKER_PATTERNS.closing);
const STRUCK_REGEX = new RegExp(MARKER_PATTERNS.struck, 'i');
const OMISSION_REGEX = new RegExp(MARKER_PATTERNS.omission, 'i');
const BLANK_REGEX = new RegExp(MARKER_PATTERNS.blank);
const TAG_STYLE_REGEX = new RegExp(MARKER_PATTERNS.tagStyle, 'i');
const FAMILY_REGEX = new RegExp(MARKER_PATTERNS.family, 'i');

/** text = kept as written; remove = transparent; content = colon marker; barrier; open/close = struck tags. */
type Kind = 'text' | 'remove' | 'content' | 'barrier' | 'open' | 'close';
/** family: -1 for a tag-style struck tag, else the index in FAMILIES of a descriptive one. */
type Class = { kind: Kind; colon: number; family: number };
type Token = { start: number; end: number } & Class;
/** Output pieces: text [start, end) of the original, a transparent marker at `start`, or a barrier at `start`. */
type Piece = { kind: 'text' | 'sentinel' | 'barrier'; start: number; end: number };

const tokenize = (text: string) => {
  const tokens: Array<{ start: number; end: number }> = [];
  let index = 0;
  while (index < text.length) {
    let end: number;
    if (text[index] === '[') {
      let next = index + 1;
      while (next < text.length && text[next] !== '[' && text[next] !== ']') {
        next++;
      }
      end = next < text.length && text[next] === ']' ? next + 1 : index + 1;
    } else {
      const next = text.indexOf('[', index);
      end = next === -1 ? text.length : next;
    }
    tokens.push({ start: index, end });
    index = end;
  }
  return tokens;
};

const classify = (text: string, start: number, end: number, dropStruck: boolean): Class => {
  const as = (kind: Kind, colon = -1, family = -1): Class => ({ kind, colon, family });
  if (end - start < 2 || text[start] !== '[' || text[end - 1] !== ']') {
    return as('text');
  }
  const inner = text.slice(start + 1, end - 1);
  if (QUERY_REGEX.test(inner)) {
    return as('remove');
  }
  if (ELLIPSIS_REGEX.test(inner)) {
    return as('barrier');
  }
  if (TAG_STYLE_REGEX.test(inner)) {
    return as(CLOSING_REGEX.test(inner) ? 'close' : 'open');
  }
  const colon = inner.indexOf(':');
  const head = colon === -1 ? inner : inner.slice(0, colon);
  if (!DESCRIPTOR_REGEX.test(head)) {
    return as('text');
  }
  if (colon !== -1 && !BLANK_REGEX.test(inner.slice(colon + 1))) {
    return as(dropStruck && STRUCK_REGEX.test(head) ? 'barrier' : 'content', start + 1 + colon);
  }
  if (OMISSION_REGEX.test(head)) {
    return as('barrier');
  }
  if (STRUCK_REGEX.test(head)) {
    const family = FAMILIES.indexOf(FAMILY_REGEX.exec(head)![1].toLowerCase());
    return as(CLOSING_REGEX.test(head) ? 'close' : 'open', -1, family);
  }
  return as('remove');
};

const isWord = (char: string | undefined) => char !== undefined && WORD_REGEX.test(char);

/**
 * Text plus, for each UTF-16 unit, the index in the original text it came from (map has one extra entry at the end:
 * the original length), so a range found in the cleaned text maps back onto the text as written.
 */
export type MappedText = { text: string; map: number[] };

/** The page text with transcription markers removed, and where each remaining character came from. */
export const stripPageMarkersMapped = (page: string, options: { dropStruck: boolean }): MappedText => {
  // 0. control characters out, keeping where every remaining unit came from
  const text = stripControlCharacters(page);
  const result = stripCleanPageMarkers(text, options);
  if (text === page) {
    return result;
  }
  const kept: number[] = [];
  for (let index = 0; index < page.length; index++) {
    if (!isControl(page.codePointAt(index)!)) {
      kept.push(index);
    }
  }
  kept.push(page.length);
  return { text: result.text, map: result.map.map((index) => kept[index]) };
};

const stripCleanPageMarkers = (text: string, { dropStruck }: { dropStruck: boolean }): MappedText => {
  // 1-2. tokens, classes, and struck pairs
  const tokens: Token[] = tokenize(text).map(({ start, end }) => ({
    start,
    end,
    ...classify(text, start, end, dropStruck),
  }));
  const partner = new Int32Array(tokens.length).fill(-1);
  // tag-style tags: a stack, nearest open tag first
  const stack: number[] = [];
  for (const [index, token] of tokens.entries()) {
    if (token.family !== -1) {
      continue;
    }
    if (token.kind === 'open') {
      stack.push(index);
    } else if (token.kind === 'close' && stack.length > 0) {
      const open = stack.pop()!;
      partner[open] = index;
      partner[index] = open;
    }
  }
  // descriptive labels: an opener pairs with the next label of its family only when that one is a closer
  const nextInFamily = new Int32Array(tokens.length).fill(-1);
  const lastInFamily = new Int32Array(FAMILIES.length).fill(-1);
  for (let index = tokens.length - 1; index >= 0; index--) {
    const { kind, family } = tokens[index];
    if ((kind !== 'open' && kind !== 'close') || family === -1) {
      continue;
    }
    nextInFamily[index] = lastInFamily[family];
    lastInFamily[family] = index;
  }
  for (const [index, token] of tokens.entries()) {
    const next = nextInFamily[index];
    if (token.kind !== 'open' || token.family === -1 || next === -1 || tokens[next].kind !== 'close') {
      continue;
    }
    partner[index] = next;
    partner[next] = index;
  }

  // 3. pieces
  const pieces: Piece[] = [];
  const add = (kind: Piece['kind'], start: number, end = start) => {
    pieces.push({ kind, start, end });
  };
  let skipUntil = -1;
  for (const [index, token] of tokens.entries()) {
    if (index <= skipUntil) {
      continue;
    }
    switch (token.kind) {
      case 'text': {
        add('text', token.start, token.end);
        break;
      }
      case 'remove': {
        add('sentinel', token.start);
        break;
      }
      case 'barrier': {
        add('barrier', token.start);
        break;
      }
      case 'content': {
        add('sentinel', token.start);
        if (token.end - 1 > token.colon + 1) {
          add('text', token.colon + 1, token.end - 1);
        }
        add('sentinel', token.start);
        break;
      }
      default: {
        if (partner[index] === -1) {
          add('barrier', token.start);
        } else if (dropStruck) {
          add('barrier', token.start);
          skipUntil = partner[index];
        } else {
          add('sentinel', token.start);
        }
      }
    }
  }

  // 4. output, resolving each run of transparent markers
  const out: string[] = [];
  const outMap: number[] = [];
  const isHorizontalSpace = (piece: Piece) => {
    for (let index = piece.start; index < piece.end; index++) {
      if (text[index] !== ' ' && text[index] !== '\t') {
        return false;
      }
    }
    return true;
  };
  const lastChar = () => {
    const last = out.at(-1);
    if (last === undefined) {
      return;
    }
    const before = out.at(-2);
    return /[\uDC00-\uDFFF]/.test(last) && before !== undefined && /[\uD800-\uDBFF]/.test(before)
      ? before + last
      : last;
  };
  const firstChar = (piece: Piece | undefined) => {
    if (!piece) {
      return;
    }
    return piece.kind === 'barrier' ? BARRIER : String.fromCodePoint(text.codePointAt(piece.start)!);
  };

  let index = 0;
  while (index < pieces.length) {
    const piece = pieces[index];
    if (piece.kind === 'text') {
      for (let unit = piece.start; unit < piece.end; unit++) {
        out.push(text[unit]);
        outMap.push(unit);
      }
      index++;
      continue;
    }
    if (piece.kind === 'barrier') {
      out.push(BARRIER);
      outMap.push(piece.start);
      index++;
      continue;
    }

    let runEnd = index;
    let next = index + 1;
    for (;;) {
      while (next < pieces.length && pieces[next].kind === 'text' && isHorizontalSpace(pieces[next])) {
        next++;
      }
      if (next >= pieces.length || pieces[next].kind !== 'sentinel') {
        break;
      }
      runEnd = next;
      next++;
    }

    let hadSpace = false;
    while (out.length > 0 && (out.at(-1) === ' ' || out.at(-1) === '\t')) {
      out.pop();
      outMap.pop();
      hadSpace = true;
    }
    if (isWord(firstChar(pieces[runEnd + 1])) && (hadSpace || isWord(lastChar()))) {
      out.push(' ');
      outMap.push(piece.start);
    }
    index = runEnd + 1;
  }
  outMap.push(text.length);
  return { text: out.join(''), map: outMap };
};

/** Same as f_strip_page_markers(text, dropStruck) in Postgres. */
export const stripPageMarkers = (text: string, options: { dropStruck: boolean }) =>
  stripPageMarkersMapped(text, options).text;

const isSpace = (char: string | undefined) => char === ' ' || char === '\t';

/**
 * The text a page's embedding is computed from: markers and struck-through text removed, case and accents as
 * written. A barrier reads as a single space between words, and as nothing before punctuation, at the start or end
 * of a line (no phrase matching applies here).
 */
export const pageTextForEmbedding = (text: string) => {
  const parts = stripPageMarkers(text, { dropStruck: true }).split(BARRIER);
  // one forward pass: each chunk is trimmed at most once, so long space runs are never rescanned
  const out: string[] = [parts[0]];
  for (let part = 1; part < parts.length; part++) {
    while (out.length > 0) {
      const last = out.at(-1)!;
      let end = last.length;
      while (end > 0 && isSpace(last[end - 1])) {
        end--;
      }
      if (end > 0) {
        out[out.length - 1] = last.slice(0, end);
        break;
      }
      out.pop();
    }
    const next = parts[part];
    let start = 0;
    while (start < next.length && isSpace(next[start])) {
      start++;
    }
    const right = next.slice(start);
    const left = out.at(-1);
    if (left !== undefined && !left.endsWith('\n') && right !== '' && !/^[\n.,;:!?)]/.test(right)) {
      out.push(' ');
    }
    out.push(right);
  }
  return out.join('').trim();
};

/**
 * Version of the text preprocessing behind page-text embeddings, stored with the model identity: bump it whenever
 * pageTextForEmbedding changes, so existing vectors are rebuilt instead of mixed with new ones.
 */
export const DESCRIPTION_EMBEDDING_PREPROCESSING = 'markers-v1';

/**
 * SQL for the stored search text of a description (description_search_text."text", kept by a trigger): markers
 * removed per SEARCH_DROPS_STRUCK_TEXT, then f_search_text (unaccent, abbreviation dots).
 */
export const descriptionSearchTextSql = (column: string) =>
  `f_search_text(f_strip_page_markers(${column}, ${SEARCH_DROPS_STRUCK_TEXT}))`;

const sqlLiteral = (source: string) => `'${source.replaceAll("'", "''")}'`;

/**
 * PL/pgSQL body of f_strip_page_markers(text, drop_struck boolean): the same four steps as stripPageMarkersMapped,
 * over the same tokens, with the same patterns (case-insensitive ones through ~*). Arrays are filled by element
 * assignment (kept expanded by PL/pgSQL) and the text is read once through regexp_matches and FOREACH, so it stays
 * linear in the length of the page.
 */
export const stripPageMarkersSqlBody = () => {
  const p = MARKER_PATTERNS;
  return String.raw`
    DECLARE
      page text := regexp_replace($1, ${sqlLiteral(CONTROL_CHARACTERS)}, '', 'g');
      tokens text[];
      tok text;
      kinds text[] := '{}';
      partner int[] := '{}';
      fam int[] := '{}';
      next_fam int[] := '{}';
      last_fam int[] := '{0,0,0,0,0,0}';
      ntok int;
      stack int[] := '{}';
      top int := 0;
      i int := 0;
      j int;
      inner_text text;
      head text;
      colon int;
      skip_until int := 0;
      pkind text[] := '{}';
      ptext text[] := '{}';
      m int := 0;
      out_text text[] := '{}';
      outn int := 0;
      k int := 1;
      q int;
      r int;
      had_space boolean;
      trimmed text;
      before_char text;
      after_char text;
    BEGIN
      SELECT array_agg(t.match[1] ORDER BY t.n) INTO tokens
      FROM regexp_matches(page, ${sqlLiteral(`(${p.token})`)}, 'g') WITH ORDINALITY AS t(match, n);

      FOREACH tok IN ARRAY coalesce(tokens, '{}') LOOP
        i := i + 1;
        partner[i] := 0;
        fam[i] := 0;
        next_fam[i] := 0;
        kinds[i] := 'text';
        CONTINUE WHEN left(tok, 1) <> '[' OR length(tok) < 2 OR right(tok, 1) <> ']';
        inner_text := substr(tok, 2, length(tok) - 2);
        IF inner_text ~ ${sqlLiteral(p.query)} THEN
          kinds[i] := 'remove';
        ELSIF inner_text ~ ${sqlLiteral(p.ellipsis)} THEN
          kinds[i] := 'barrier';
        ELSIF inner_text ~* ${sqlLiteral(p.tagStyle)} THEN
          IF inner_text ~ ${sqlLiteral(p.closing)} THEN
            kinds[i] := 'close';
            IF top > 0 THEN
              j := stack[top];
              top := top - 1;
              partner[i] := j;
              partner[j] := i;
            END IF;
          ELSE
            kinds[i] := 'open';
            top := top + 1;
            stack[top] := i;
          END IF;
        ELSE
          colon := strpos(inner_text, ':');
          head := CASE WHEN colon > 0 THEN left(inner_text, colon - 1) ELSE inner_text END;
          IF head !~* ${sqlLiteral(p.descriptor)} THEN
            kinds[i] := 'text';
          ELSIF colon > 0 AND substr(inner_text, colon + 1) !~ ${sqlLiteral(p.blank)} THEN
            kinds[i] := CASE WHEN $2 AND head ~* ${sqlLiteral(p.struck)} THEN 'barrier' ELSE 'content' END;
          ELSIF head ~* ${sqlLiteral(p.omission)} THEN
            kinds[i] := 'barrier';
          ELSIF head ~* ${sqlLiteral(p.struck)} THEN
            kinds[i] := CASE WHEN head ~ ${sqlLiteral(p.closing)} THEN 'close' ELSE 'open' END;
            fam[i] := array_position(${sqlLiteral(`{${FAMILIES.join(',')}}`)}::text[], lower((regexp_match(head, ${sqlLiteral(p.family)}, 'i'))[1]));
          ELSE
            kinds[i] := 'remove';
          END IF;
        END IF;
      END LOOP;
      ntok := i;

      -- descriptive labels: an opener pairs with the next label of its family only when that one is a closer
      FOR i IN REVERSE ntok..1 LOOP
        IF fam[i] > 0 THEN
          next_fam[i] := last_fam[fam[i]];
          last_fam[fam[i]] := i;
        END IF;
      END LOOP;
      FOR i IN 1..ntok LOOP
        IF kinds[i] = 'open' AND fam[i] > 0 AND next_fam[i] > 0 AND kinds[next_fam[i]] = 'close' THEN
          partner[i] := next_fam[i];
          partner[next_fam[i]] := i;
        END IF;
      END LOOP;

      i := 0;
      FOREACH tok IN ARRAY coalesce(tokens, '{}') LOOP
        i := i + 1;
        CONTINUE WHEN i <= skip_until;
        IF kinds[i] = 'text' THEN
          m := m + 1; pkind[m] := 'text'; ptext[m] := tok;
        ELSIF kinds[i] = 'remove' THEN
          m := m + 1; pkind[m] := 'sentinel'; ptext[m] := '';
        ELSIF kinds[i] = 'barrier' THEN
          m := m + 1; pkind[m] := 'barrier'; ptext[m] := chr(2);
        ELSIF kinds[i] = 'content' THEN
          m := m + 1; pkind[m] := 'sentinel'; ptext[m] := '';
          inner_text := left(substr(tok, strpos(tok, ':') + 1), -1);
          IF inner_text <> '' THEN
            m := m + 1; pkind[m] := 'text'; ptext[m] := inner_text;
          END IF;
          m := m + 1; pkind[m] := 'sentinel'; ptext[m] := '';
        ELSIF partner[i] = 0 THEN
          m := m + 1; pkind[m] := 'barrier'; ptext[m] := chr(2);
        ELSIF $2 THEN
          m := m + 1; pkind[m] := 'barrier'; ptext[m] := chr(2);
          skip_until := partner[i];
        ELSE
          m := m + 1; pkind[m] := 'sentinel'; ptext[m] := '';
        END IF;
      END LOOP;

      WHILE k <= m LOOP
        IF pkind[k] <> 'sentinel' THEN
          outn := outn + 1;
          out_text[outn] := ptext[k];
          k := k + 1;
          CONTINUE;
        END IF;
        r := k;
        q := k + 1;
        LOOP
          WHILE q <= m AND pkind[q] = 'text' AND ptext[q] ~ ${sqlLiteral(p.horizontalSpace)} LOOP
            q := q + 1;
          END LOOP;
          EXIT WHEN q > m OR pkind[q] <> 'sentinel';
          r := q;
          q := q + 1;
        END LOOP;
        had_space := false;
        WHILE outn > 0 LOOP
          trimmed := rtrim(out_text[outn], E' \t');
          EXIT WHEN trimmed = out_text[outn];
          had_space := true;
          IF trimmed = '' THEN
            outn := outn - 1;
          ELSE
            out_text[outn] := trimmed;
            EXIT;
          END IF;
        END LOOP;
        before_char := CASE WHEN outn > 0 THEN right(out_text[outn], 1) END;
        after_char := CASE WHEN r < m THEN left(ptext[r + 1], 1) END;
        IF after_char ~ ${sqlLiteral(SQL_WORD)} AND (had_space OR before_char ~ ${sqlLiteral(SQL_WORD)}) THEN
          outn := outn + 1;
          out_text[outn] := ' ';
        END IF;
        k := r + 1;
      END LOOP;

      RETURN coalesce(array_to_string(out_text[1:outn], ''), '');
    END`;
};
