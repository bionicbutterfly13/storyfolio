// fork: search text - transcription markers in page text ("[?]", "[crossed out]", "[strike]..[/strike]",
// "[crossed out: word]", ...) are the transcriber's notes, not the writer's words. This module is the single
// definition of how they are removed. The same rules run in three places and must stay identical:
//   - here (TypeScript): embeddings (DescriptionEmbeddingService) and the SQL function body below;
//   - Postgres: f_strip_page_markers(text, boolean), built from SQL_PATTERNS (src/schema/functions.ts), used by the
//     all-text search and its trigram index;
//   - the web client: web/src/lib/utils/page-text-markers.ts (a copy; highlights map back onto the original text).
// Every case in test/fixtures/page-text-marker-cases.json runs against all three. No imports: the schema imports this.
//
// Pipeline (each step is one regexp_replace in SQL, one pass here):
//   0. drop mode only: a paired struck span ("[strike]a b[/strike]", innermost pair only) and a struck colon marker
//      ("[crossed out: word]") become BARRIER, a non-space, non-letter character, so their words are gone and no
//      phrase can match across the place they were.
//   1. every marker becomes SENTINEL; a colon marker keeps its content between two sentinels
//      ("[crossed out: word]" -> SENTINEL word SENTINEL). Paired tags are plain markers here, so in keep mode the words
//      between them stay.
//   2-4. each run of sentinels is removed with the spaces/tabs before it; it becomes one space only when a letter,
//      digit or hyphen follows and there was a space before it or a letter, digit or hyphen right before it. So
//      "turned [?] on" -> "turned on", "word[?]." -> "word.", "foo[x]bar" -> "foo bar"; words are never glued.
// Brackets whose text is not in the marker vocabulary are left exactly as written; an unclosed "[" is never a marker.

/**
 * The one switch for struck-through text in search (fork: search text). false = the words between paired strike tags
 * and in "[crossed out: word]" stay searchable (the writer did write them); true = they are dropped like the tags.
 * Flipping it changes the search-text expression, so the trigram index on asset_exif must be rebuilt by a migration.
 * Embeddings always drop struck text (pageTextForEmbedding).
 */
export const SEARCH_DROPS_STRUCK_TEXT = false;

/** Marker words that mean struck-through or deleted text. */
const STRUCK_HEAD =
  '(?:strike(?:through|out)?|struck(?:through|out)?|stroke(?:through|out)|cross(?:e[ds]|ing)?(?:out|through|off)?|del|delete[ds]?|deletions?|scratch(?:e[ds]|ing)?(?:out)?)';
/** Other marker words: unreadable, missing or non-text parts of the page. */
const OTHER_HEAD = String.raw`(?:illegible|unclear|cut[ \t-]*off|scribbl(?:e[ds]?|ing)|cover(?:ed|ing)|obscured|gap|symbols?|(?:left|right)[ \t-]*page)`;
/** Words that only qualify a marker ("crossed out text", "covered by finger"); never a marker on their own. */
const MODIFIER =
  '(?:out|through|off|text|words?|letters?|lines?|by|fingers?|thumbs?|partially|partly|several|body|rest|doodles?|ink|blots?)';
const SEP = String.raw`[ \t/-]+`;
const TOKEN = `(?:${STRUCK_HEAD}|${OTHER_HEAD}|${MODIFIER})`;
/** A marker description: marker words only, at least one of them a head word, optionally ending in "?". */
const DESCRIPTOR = String.raw`(?:${MODIFIER}${SEP})*(?:${STRUCK_HEAD}|${OTHER_HEAD})(?:${SEP}${TOKEN})*\??`;
/** A description with a struck-through head word ("crossed out word", "illegible/crossed out"). */
const STRUCK_DESCRIPTOR = String.raw`(?:${TOKEN}${SEP})*${STRUCK_HEAD}(?:${SEP}${TOKEN})*\??`;
/** "[?]" (uncertain reading of the word before it) and "[...]" / "[…]" (text missing). */
const ELLIPSIS_OR_QUERY = String.raw`(?:\?+|\.{2,}|…+)`;

export const SENTINEL = '\u{1}';
export const BARRIER = '\u{2}';
const SENTINEL_ESCAPE = String.raw`\u0001`;
const RUN = String.raw`${SENTINEL_ESCAPE}(?:[ \t]*${SENTINEL_ESCAPE})*`;

// After "[": a struck tag, opening or closing (used to stop a struck span at the next struck tag).
const STRUCK_TAG_REST = String.raw`[ \t]*/?[ \t]*${STRUCK_DESCRIPTOR}[ \t]*\]`;

/**
 * Regex sources shared by both engines. They use only syntax that JavaScript and Postgres AREs read the same way
 * (no lazy quantifiers, no \s or \w, no POSIX classes); ALNUM is filled in per engine. Every match is unambiguous
 * (it ends at a fixed "]" or at the end of a sentinel run), so both engines find the same matches and groups.
 */
export const MARKER_PATTERNS = {
  /** Drop mode: an innermost "[struck]...[/struck]" pair (case-insensitive). */
  struckSpan: String.raw`\[[ \t]*${STRUCK_DESCRIPTOR}[ \t]*\](?:[^\[]|\[(?!${STRUCK_TAG_REST}))*\[[ \t]*/[ \t]*${STRUCK_DESCRIPTOR}[ \t]*\]`,
  /** Drop mode: "[crossed out: word]" (case-insensitive). */
  struckColon: String.raw`\[[ \t]*${STRUCK_DESCRIPTOR}[ \t]*:[^\[\]]*\]`,
  /** Any marker; group 1 is a colon marker's content (case-insensitive). */
  marker: String.raw`\[[ \t]*(?:/[ \t]*)?(?:${DESCRIPTOR}|${ELLIPSIS_OR_QUERY})[ \t]*(?::([^\[\]]*))?\]`,
  /** A sentinel run after a space, before a word: one space. */
  spacedBeforeWord: String.raw`[ \t]+${RUN}(?=[ALNUM-])`,
  /** A sentinel run between two words with nothing else around it: one space. */
  betweenWords: `(?<=[ALNUM-])${RUN}(?=[ALNUM-])`,
  /** Any other sentinel run, with the spaces before it: nothing. */
  rest: String.raw`[ \t]*${RUN}`,
} as const;

const jsPattern = (source: string) => source.replaceAll('ALNUM', String.raw`\p{L}\p{N}`);
/** Postgres ARE form of a pattern (string literal content, standard_conforming_strings). */
export const sqlPattern = (source: string) => source.replaceAll('ALNUM', '[:alnum:]');

// Marker patterns are ASCII and case-insensitive without the u flag (so no non-ASCII letter folds into them); the
// spacing patterns need \p{...}, hence u.
const STRUCK_SPAN_REGEX = new RegExp(MARKER_PATTERNS.struckSpan, 'gi');
const STRUCK_COLON_REGEX = new RegExp(MARKER_PATTERNS.struckColon, 'gi');
const MARKER_REGEX = new RegExp(MARKER_PATTERNS.marker, 'gi');
const SPACED_BEFORE_WORD_REGEX = new RegExp(jsPattern(MARKER_PATTERNS.spacedBeforeWord), 'gu');
const BETWEEN_WORDS_REGEX = new RegExp(jsPattern(MARKER_PATTERNS.betweenWords), 'gu');
const REST_REGEX = new RegExp(jsPattern(MARKER_PATTERNS.rest), 'gu');

/** A replacement piece: literal text, or a [start, end) slice of the current text (keeps its index map). */
type Piece = string | [number, number];

/**
 * Text plus, for each UTF-16 unit, the index in the original text it came from (map has one extra entry at the end:
 * the original length), so a range found in the cleaned text maps back onto the text as written.
 */
export type MappedText = { text: string; map: number[] };

const replaceMapped = (
  { text, map }: MappedText,
  regex: RegExp,
  replace: (match: RegExpExecArray) => Piece[],
): MappedText => {
  let out = '';
  const outMap: number[] = [];
  let cursor = 0;
  const copy = (start: number, end: number) => {
    out += text.slice(start, end);
    for (let index = start; index < end; index++) {
      outMap.push(map[index]);
    }
  };
  regex.lastIndex = 0;
  for (const match of text.matchAll(regex)) {
    copy(cursor, match.index);
    for (const piece of replace(match as RegExpExecArray)) {
      if (typeof piece === 'string') {
        out += piece;
        for (let unit = 0; unit < piece.length; unit++) {
          outMap.push(map[match.index]);
        }
      } else {
        copy(piece[0], piece[1]);
      }
    }
    cursor = match.index + match[0].length;
  }
  copy(cursor, text.length);
  outMap.push(map[text.length]);
  return { text: out, map: outMap };
};

/** The page text with transcription markers removed, and where each remaining character came from. */
export const stripPageMarkersMapped = (text: string, { dropStruck }: { dropStruck: boolean }): MappedText => {
  let current: MappedText = { text, map: Array.from({ length: text.length + 1 }, (_, index) => index) };
  if (dropStruck) {
    current = replaceMapped(current, STRUCK_SPAN_REGEX, () => [BARRIER]);
    current = replaceMapped(current, STRUCK_COLON_REGEX, () => [BARRIER]);
  }
  current = replaceMapped(current, MARKER_REGEX, (match) => {
    if (match[1] === undefined) {
      return [SENTINEL, SENTINEL];
    }
    const end = match.index + match[0].length - 1; // the closing "]"
    return [SENTINEL, [end - match[1].length, end], SENTINEL];
  });
  current = replaceMapped(current, SPACED_BEFORE_WORD_REGEX, () => [' ']);
  current = replaceMapped(current, BETWEEN_WORDS_REGEX, () => [' ']);
  current = replaceMapped(current, REST_REGEX, () => []);
  return current;
};

/** Same as f_strip_page_markers(text, dropStruck) in Postgres. */
export const stripPageMarkers = (text: string, options: { dropStruck: boolean }) =>
  stripPageMarkersMapped(text, options).text;

/**
 * The text a page's embedding is computed from: markers and struck-through text removed, case and accents as
 * written. A barrier left by a removed struck span reads as a single space between words, and as nothing before
 * punctuation, at the start or end of a line (no phrase matching applies here).
 */
export const pageTextForEmbedding = (text: string) => {
  const [first, ...rest] = stripPageMarkers(text, { dropStruck: true }).split(BARRIER);
  let out = first;
  for (const part of rest) {
    const left = out.replace(/[ \t]+$/, '');
    const right = part.replace(/^[ \t]+/, '');
    const joint = left === '' || left.endsWith('\n') || right === '' || /^[\n.,;:!?)]/.test(right) ? '' : ' ';
    out = left + joint + right;
  }
  return out.trim();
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

const sqlLiteral = (source: string) => `'${sqlPattern(source).replaceAll("'", "''")}'`;

/** Body of the SQL function f_strip_page_markers(text, drop_struck boolean). */
export const stripPageMarkersSqlBody = () => {
  const p = MARKER_PATTERNS;
  const dropped = `regexp_replace(regexp_replace($1, ${sqlLiteral(p.struckSpan)}, chr(2), 'gi'), ${sqlLiteral(p.struckColon)}, chr(2), 'gi')`;
  const marked = String.raw`regexp_replace(CASE WHEN $2 THEN ${dropped} ELSE $1 END, ${sqlLiteral(p.marker)}, chr(1) || '\1' || chr(1), 'gi')`;
  const spaced = `regexp_replace(regexp_replace(${marked}, ${sqlLiteral(p.spacedBeforeWord)}, ' ', 'g'), ${sqlLiteral(p.betweenWords)}, ' ', 'g')`;
  return `regexp_replace(${spaced}, ${sqlLiteral(p.rest)}, '', 'g')`;
};
