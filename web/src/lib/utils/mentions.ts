// fork: search results view - find mentions of the search term (or person tag name) in page text.
// The word rule mirrors the server's all-text whole-word matcher (server/src/utils/all-text-search.ts,
// wholeWordPattern): a hyphen between two letters/digits joins them into one word, so "ray" never
// matches "X-ray", "Ray-Ban", "array" or "pray"; apostrophes, spaces, punctuation, underscores and free-standing
// dashes end a word ("Rex's", "Rex - then", "Rex--then"). Case and accents are ignored and abbreviation dots are
// dropped on both sides ("U.N." = "UN"), as on the server.
// fork: search text - as on the server, transcription markers are skipped ("turned [?] on" holds the phrase "turned on",
// "[crossed out]" is never a mention; page-text-markers.ts) and accents are folded with Postgres' own unaccent table
// (unaccent-rules.ts: "ﬁ" = "fi"); ranges still map onto the text as written.
import { SEARCH_DROPS_STRUCK_TEXT, stripControlCharacters, stripPageMarkersMapped } from '$lib/utils/page-text-markers';
import { UNACCENT_RULES } from '$lib/utils/unaccent-rules';

export type MentionRange = { start: number; end: number };

/**
 * fork: search text - a term to count. A plain string is matched like all-text and album page-text search, against
 * the page as the server stores it for search (transcription markers skipped); `{ raw }` is matched against the text
 * as written, like the server's legacy description and OCR filters.
 */
export type MentionTerm = string | { raw: string };

/** AND of OR-groups, as parsed by the server (parseAllTextQuery). */
export type AllTextQuery = string[][];

type Token = { kind: 'term'; value: string } | { kind: 'or' };

const tokenize = (query: string): Token[] => {
  const tokens: Token[] = [];
  let index = 0;
  while (index < query.length) {
    const char = query[index];
    if (/\s/.test(char)) {
      index++;
      continue;
    }
    if (char === '"') {
      const end = query.indexOf('"', index + 1);
      const stop = end === -1 ? query.length : end;
      tokens.push({ kind: 'term', value: query.slice(index + 1, stop) });
      index = stop + 1;
      continue;
    }
    let stop = index;
    while (stop < query.length && !/\s/.test(query[stop]) && query[stop] !== '"') {
      stop++;
    }
    const word = query.slice(index, stop);
    tokens.push(word === 'OR' ? { kind: 'or' } : { kind: 'term', value: word });
    index = stop;
  }
  return tokens;
};

/** Drop the dot after a single letter that starts a word, so "U.N." reads as "UN" (server: normalizeAbbreviations). */
export const normalizeAbbreviations = (value: string) => value.replaceAll(/(?<![\p{L}\p{N}_])(\p{L})\./gu, '$1');

/** Client copy of the server's parseAllTextQuery (quoted phrases, upper-case OR, AND by whitespace). */
export const parseAllTextQuery = (query: string): AllTextQuery => {
  const groups: AllTextQuery = [];
  let pendingOr = false;
  for (const token of tokenize(query)) {
    if (token.kind === 'or') {
      pendingOr = groups.length > 0;
      continue;
    }
    const term = token.value.replaceAll(/\s+/g, ' ').trim();
    if (!term) {
      pendingOr = false;
      continue;
    }
    const lastGroup = groups.at(-1);
    if (pendingOr && lastGroup) {
      lastGroup.push(term);
    } else {
      groups.push([term]);
    }
    pendingOr = false;
  }
  return groups;
};

/** Every distinct term of a query, any group (a mention is an occurrence of any of them). */
export const queryTerms = (query: string): string[] => {
  const seen = new Set<string>();
  const terms: string[] = [];
  for (const term of parseAllTextQuery(query).flat()) {
    const key = foldTerm(term);
    if (!key || seen.has(key)) {
      continue;
    }

    seen.add(key);
    terms.push(term);
  }
  return terms;
};

/** The server's f_unaccent: Postgres' unaccent table, one character at a time. */
const unaccent = (value: string) => {
  let out = '';
  for (const char of value) {
    out += UNACCENT_RULES.get(char) ?? char;
  }
  return out;
};

/**
 * A term as the server compares it: control characters dropped (so the search text's barrier U+0002 can never be
 * typed), unaccented, then abbreviation dots dropped (f_search_text), any case.
 */
const foldTerm = (term: string) => normalizeAbbreviations(unaccent(stripControlCharacters(term))).toLowerCase();

/**
 * Lower-case, unaccented text with abbreviation dots dropped (the server's f_search_text, in the same order), plus for
 * each output character the index of the original character it came from, so matches map back onto the text as
 * written. One character may become several ("ﬁ" -> "fi") or none (a stand-alone combining mark).
 */
export const foldText = (text: string): { folded: string; map: number[] } => {
  let unaccented = '';
  const unaccentedMap: number[] = [];
  let index = 0;
  for (const char of text) {
    const out = (UNACCENT_RULES.get(char) ?? char).toLowerCase();
    unaccented += out;
    for (let unit = 0; unit < out.length; unit++) {
      unaccentedMap.push(index);
    }
    index += char.length;
  }

  const dropped = new Set<number>();
  for (const match of unaccented.matchAll(/(?<![\p{L}\p{N}_])\p{L}\./gu)) {
    dropped.add(match.index + match[0].length - 1);
  }
  let folded = '';
  const map: number[] = [];
  for (let unit = 0; unit < unaccented.length; unit++) {
    if (!dropped.has(unit)) {
      folded += unaccented[unit];
      map.push(unaccentedMap[unit]);
    }
  }
  map.push(text.length);
  return { folded, map };
};

/** End of the original character at `index`, plus any combining marks after it (unaccent deletes those). */
const endOfCharacter = (text: string, index: number) => {
  let end = index + (text.codePointAt(index)! > 0xff_ff ? 2 : 1);
  while (end < text.length) {
    const next = String.fromCodePoint(text.codePointAt(end)!);
    if (!/\p{M}/u.test(next)) {
      break;
    }
    end += next.length;
  }
  return end;
};

const escapeRegex = (value: string) => value.replaceAll(/[\\^$.|?*+()[\]{}]/g, (match) => `\\${match}`);
const isAlphanumeric = (char: string | undefined) => !!char && /[\p{L}\p{N}]/u.test(char);

// Same edges as the server's WORD_START / WORD_END.
const WORD_START = String.raw`(?<=^|[^\p{L}\p{N}-]|(?:^|[^\p{L}\p{N}])-)`;
const WORD_END = String.raw`(?=$|[^\p{L}\p{N}-]|-(?:[^\p{L}\p{N}]|$))`;

export const wholeWordRegex = (term: string) => {
  const folded = foldTerm(term);
  const chars = [...folded];
  const start = isAlphanumeric(chars[0]) ? WORD_START : '';
  const end = isAlphanumeric(chars.at(-1)) ? WORD_END : '';
  // fork: phrase across lines - any whitespace between a phrase's words, as on the server
  return new RegExp(`${start}${folded.split(/\s+/).map(escapeRegex).join(String.raw`\s+`)}${end}`, 'gu');
};

/**
 * fork: search expand - the server's wordFormPattern: the term as a whole word or as the start of a longer word
 * ("zest" in "zestful", "Zesty"); the mention covers the whole word. A hyphenated word stays one word ("zest-ed" and
 * "X-ray" are not forms of "zest" and "ray").
 */
export const wordFormRegex = (term: string) => {
  const folded = foldTerm(term);
  const chars = [...folded];
  const start = isAlphanumeric(chars[0]) ? WORD_START : '';
  const end = isAlphanumeric(chars.at(-1)) ? String.raw`(?:[\p{L}\p{N}]+|${WORD_END})` : '';
  return new RegExp(`${start}${escapeRegex(folded)}${end}`, 'gu');
};

/**
 * fork: search groups - the server's PARTIAL_WORD_MIN_LENGTH: shorter terms (letters and digits) are matched as whole
 * words only, even in the partial-words group.
 */
export const PARTIAL_WORD_MIN_LENGTH = 3;

const allowsPartialWords = (term: string) =>
  [...foldTerm(term)].filter((char) => isAlphanumeric(char)).length >= PARTIAL_WORD_MIN_LENGTH;

/**
 * fork: search groups - the server's partialWordPattern: the term anywhere, also inside a longer word ("bump" in
 * "speedbumper"); the mention covers the whole word it sits in.
 */
export const partialWordRegex = (term: string) => {
  const folded = foldTerm(term);
  const chars = [...folded];
  const start = isAlphanumeric(chars[0]) ? String.raw`[\p{L}\p{N}]*` : '';
  const end = isAlphanumeric(chars.at(-1)) ? String.raw`[\p{L}\p{N}]*` : '';
  const words = folded.split(/\s+/).map((word) => escapeRegex(word));
  return new RegExp(`${start}${words.join(String.raw`\s+`)}${end}`, 'gu');
};

export type MentionOptions = {
  /** fork: search expand - words that start with a term too */
  wordForms?: boolean;
  /** fork: search groups - a term inside a longer word too (terms of PARTIAL_WORD_MIN_LENGTH or more) */
  partialWords?: boolean;
};

/** Mentions of any of `terms` in `text`, as ranges into the original text, in order, overlaps merged. */
export const findMentions = (
  text: string | null | undefined,
  terms: MentionTerm[],
  { wordForms = false, partialWords = false }: MentionOptions = {},
): MentionRange[] => {
  if (!text || terms.length === 0) {
    return [];
  }
  const base = wordForms ? wordFormRegex : wholeWordRegex;
  const regex = (term: string) => (partialWords && allowsPartialWords(term) ? partialWordRegex(term) : base(term));
  const ranges: MentionRange[] = [];
  const search = (source: { text: string; map: number[] }, words: string[]) => {
    if (words.length === 0) {
      return;
    }
    const { folded, map } = foldText(source.text);
    const original = (index: number) => source.map[map[index]];
    for (const term of words) {
      if (!foldTerm(term).trim()) {
        continue;
      }
      for (const match of folded.matchAll(regex(term))) {
        if (match[0].length === 0) {
          continue;
        }
        const start = original(match.index);
        ranges.push({ start, end: endOfCharacter(text, original(match.index + match[0].length - 1)) });
      }
    }
  };
  // fork: search text - search terms match the page without its transcription markers, as the server stores it;
  // legacy filter terms match the text as written
  search(
    stripPageMarkersMapped(text, { dropStruck: SEARCH_DROPS_STRUCK_TEXT }),
    terms.filter((term) => typeof term === 'string'),
  );
  search(
    { text, map: Array.from({ length: text.length + 1 }, (_, index) => index) },
    terms.flatMap((term) => (typeof term === 'string' ? [] : [term.raw])),
  );
  ranges.sort((a, b) => a.start - b.start || b.end - a.end);
  const merged: MentionRange[] = [];
  for (const range of ranges) {
    const last = merged.at(-1);
    if (last && range.start < last.end) {
      last.end = Math.max(last.end, range.end);
    } else {
      merged.push({ ...range });
    }
  }
  return merged;
};

export type TextSegment = { text: string; mention?: number; passage?: boolean };

/**
 * Split text into plain and mention segments; `mention` is the 0-based index of the mention within this text.
 * fork: meaning highlight - with a `passage` range, segments are also cut at its ends and those inside it are
 * marked `passage` (a mention across an end becomes two segments with the same index).
 */
export const splitByMentions = (text: string, ranges: MentionRange[], passage?: MentionRange): TextSegment[] => {
  const segments: Array<TextSegment & { start: number }> = [];
  let cursor = 0;
  for (const [index, range] of ranges.entries()) {
    if (range.start > cursor) {
      segments.push({ start: cursor, text: text.slice(cursor, range.start) });
    }
    segments.push({ start: range.start, text: text.slice(range.start, range.end), mention: index });
    cursor = range.end;
  }
  if (cursor < text.length) {
    segments.push({ start: cursor, text: text.slice(cursor) });
  }
  const strip = (segment: TextSegment & { start: number }): TextSegment => ({
    text: segment.text,
    ...(segment.mention !== undefined && { mention: segment.mention }),
  });
  const start = Math.max(0, passage?.start ?? 0);
  const end = Math.min(text.length, passage?.end ?? 0);
  if (!passage || start >= end) {
    return segments.map((segment) => strip(segment));
  }
  return segments.flatMap((segment) => {
    const segmentEnd = segment.start + segment.text.length;
    const cuts = [segment.start, ...[start, end].filter((at) => at > segment.start && at < segmentEnd), segmentEnd];
    return cuts.slice(0, -1).map((from, index) => ({
      text: text.slice(from, cuts[index + 1]),
      ...(segment.mention !== undefined && { mention: segment.mention }),
      ...(from >= start && from < end && { passage: true }),
    }));
  });
};

/** Search filters whose value is literal text the results must contain. */
type TextTerms = { allText?: string; description?: string; ocr?: string };

/**
 * The terms to count for a search: all-text is parsed like the server does; description/OCR are one phrase each,
 * matched against the text as written like the server's legacy filters (fork: search text).
 */
export const mentionTermsForSearch = (terms: TextTerms | null | undefined): MentionTerm[] => {
  if (!terms) {
    return [];
  }
  const result: MentionTerm[] = [];
  if (typeof terms.allText === 'string') {
    result.push(...queryTerms(terms.allText));
  }
  for (const value of [terms.description, terms.ocr]) {
    if (typeof value === 'string' && value.trim()) {
      result.push({ raw: value.trim() });
    }
  }
  return result;
};

/** A tag view counts the tag's own name: "Rex" for path "Rex" or "People/Rex". */
export const mentionTermsForTagPath = (path: string | null | undefined): string[] => {
  const name = path
    ?.split('/')
    .findLast((part) => part.trim())
    ?.trim();
  return name ? [name] : [];
};

/** Mention terms for the page the viewer was opened from (search `?query=` or tags `?path=`). */
export const mentionTermsFromUrl = (url: URL | undefined | null): MentionTerm[] => {
  if (!url) {
    return [];
  }
  if (/^\/search(\/|$)/.test(url.pathname)) {
    const query = url.searchParams.get('query');
    if (!query) {
      return [];
    }
    try {
      return mentionTermsForSearch(JSON.parse(query) as TextTerms);
    } catch {
      return [];
    }
  }
  if (/^\/tags(\/|$)/.test(url.pathname)) {
    return mentionTermsForTagPath(url.searchParams.get('path'));
  }
  return [];
};
