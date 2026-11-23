// fork: search text - web copy of server/src/utils/page-text-markers.ts (the definition; read its header for the
// rules). Transcription markers ("[?]", "[crossed out]", "[strike]..[/strike]", "[crossed out: word]") are skipped when
// mentions are found, exactly as the server skips them when it matches, and every remaining character keeps the index
// of the original character it came from so highlights land on the text as written. Keep the patterns identical to the
// server's: both run server/test/fixtures/page-text-marker-cases.json.

/**
 * The one switch for struck-through text in search (fork: search text). false = the words between paired strike tags
 * and in "[crossed out: word]" stay searchable (the writer did write them); true = they are dropped like the tags.
 * Must equal the server's value (the server stores the search text per this switch).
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
