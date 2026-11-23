// fork: search text - web copy of server/src/utils/page-text-markers.ts (the definition; read its header for the
// rules). Transcription markers ("[?]", "[crossed out]", "[strike]..[/strike]", "[crossed out: word]", "[illegible]")
// are handled exactly as the server handles them when it stores the search text: transparent markers vanish,
// omission and unpaired struck markers become a barrier no phrase matches across, and every remaining character keeps
// the index of the original character it came from so highlights land on the text as written. Keep the code identical
// to the server's: both run server/test/fixtures/page-text-marker-cases.json.

/**
 * The one switch for struck-through text in search (fork: search text). false = the words between paired strike tags
 * and in "[crossed out: word]" stay searchable (the writer did write them); true = they are dropped like the tags.
 * Must equal the server's value (the server stores the search text per this switch).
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
  /** The description has a struck-through word (case-insensitive). */
  struck: `(?:^|[^a-z])${STRUCK_HEAD}(?:[^a-z]|$)`,
  /** The description has an omission word (case-insensitive); omission wins over struck ("[illegible/crossed out]"). */
  omission: `(?:^|[^a-z])${OMISSION_HEAD}(?:[^a-z]|$)`,
  /** Colon content with nothing in it ("[crossed out: ]" is a stand-alone marker). */
  blank: String.raw`^[ \t\r\n]*$`,
  /** A text piece that may sit inside a run of transparent markers. */
  horizontalSpace: String.raw`^[ \t]*$`,
} as const;

/** Word characters for the spacing rule (the server's Postgres copy uses [[:alnum:]] plus combining-mark blocks). */
const WORD_REGEX = /^[\p{L}\p{N}\p{M}-]$/u;

export const BARRIER = '\u{2}';

const QUERY_REGEX = new RegExp(MARKER_PATTERNS.query);
const ELLIPSIS_REGEX = new RegExp(MARKER_PATTERNS.ellipsis);
const DESCRIPTOR_REGEX = new RegExp(MARKER_PATTERNS.descriptor, 'i');
const CLOSING_REGEX = new RegExp(MARKER_PATTERNS.closing);
const STRUCK_REGEX = new RegExp(MARKER_PATTERNS.struck, 'i');
const OMISSION_REGEX = new RegExp(MARKER_PATTERNS.omission, 'i');
const BLANK_REGEX = new RegExp(MARKER_PATTERNS.blank);

/** text = kept as written; remove = transparent; content = colon marker; barrier; open/close = struck tags. */
type Kind = 'text' | 'remove' | 'content' | 'barrier' | 'open' | 'close';
type Token = { start: number; end: number; kind: Kind; colon: number };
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

const classify = (text: string, start: number, end: number, dropStruck: boolean): { kind: Kind; colon: number } => {
  if (end - start < 2 || text[start] !== '[' || text[end - 1] !== ']') {
    return { kind: 'text', colon: -1 };
  }
  const inner = text.slice(start + 1, end - 1);
  if (QUERY_REGEX.test(inner)) {
    return { kind: 'remove', colon: -1 };
  }
  if (ELLIPSIS_REGEX.test(inner)) {
    return { kind: 'barrier', colon: -1 };
  }
  const colon = inner.indexOf(':');
  const head = colon === -1 ? inner : inner.slice(0, colon);
  if (!DESCRIPTOR_REGEX.test(head)) {
    return { kind: 'text', colon: -1 };
  }
  if (colon !== -1 && !BLANK_REGEX.test(inner.slice(colon + 1))) {
    return { kind: dropStruck && STRUCK_REGEX.test(head) ? 'barrier' : 'content', colon: start + 1 + colon };
  }
  if (OMISSION_REGEX.test(head)) {
    return { kind: 'barrier', colon: -1 };
  }
  if (STRUCK_REGEX.test(head)) {
    return { kind: CLOSING_REGEX.test(head) ? 'close' : 'open', colon: -1 };
  }
  return { kind: 'remove', colon: -1 };
};

const isWord = (char: string | undefined) => char !== undefined && WORD_REGEX.test(char);

/**
 * Text plus, for each UTF-16 unit, the index in the original text it came from (map has one extra entry at the end:
 * the original length), so a range found in the cleaned text maps back onto the text as written.
 */
export type MappedText = { text: string; map: number[] };

/** The page text with transcription markers removed, and where each remaining character came from. */
export const stripPageMarkersMapped = (text: string, { dropStruck }: { dropStruck: boolean }): MappedText => {
  // 1-2. tokens, classes, and struck pairs (stack: nearest open tag first)
  const tokens: Token[] = tokenize(text).map(({ start, end }) => ({
    start,
    end,
    ...classify(text, start, end, dropStruck),
  }));
  const partner = new Int32Array(tokens.length).fill(-1);
  const stack: number[] = [];
  for (const [index, token] of tokens.entries()) {
    if (token.kind === 'open') {
      stack.push(index);
    } else if (token.kind === 'close' && stack.length > 0) {
      const open = stack.pop()!;
      partner[open] = index;
      partner[index] = open;
    }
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
