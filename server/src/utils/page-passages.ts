// fork: meaning highlight - a page has one embedding, so the part of it that carries a related meaning is found by
// splitting the page into passages (sentences grouped into windows of about PASSAGE_MIN_WORDS..PASSAGE_MAX_WORDS
// words), embedding each passage like the page itself (markers and struck-through text removed, see
// pageTextForEmbedding) and keeping the passage closest to the query. Offsets are into the page text as written
// (asset_exif.description), which is what the web shows.
import { BARRIER, stripPageMarkersMapped } from 'src/utils/page-text-markers.js';

/** Bump when the splitting changes, so cached passage vectors are not reused. */
export const PAGE_PASSAGES_VERSION = 'passages-v1';

export const PASSAGE_MIN_WORDS = 25;
export const PASSAGE_MAX_WORDS = 40;
/** A long sentence is cut into pieces of about this many words. */
const PASSAGE_CHUNK_WORDS = 32;
/** A short tail is merged into the passage before it while the two stay under this many words. */
const PASSAGE_MERGE_LIMIT = PASSAGE_MAX_WORDS + 15;
const PASSAGE_TAIL_WORDS = 10;

export type PagePassage = {
  /** start offset in the page text as written (UTF-16 units) */
  start: number;
  /** end offset (exclusive) in the page text as written */
  end: number;
  /** the text that is embedded: markers and struck-through text removed, whitespace collapsed */
  text: string;
};

type Word = { start: number; end: number; endsSentence: boolean };

// A word ends a sentence when it ends with . ! ? (possibly followed by closing quotes or brackets).
const SENTENCE_END = /[.!?…]+["'”’)\]]*$/u;

const words = (text: string): Word[] => {
  const found: Word[] = [];
  for (const match of text.matchAll(/\S+/gu)) {
    const start = match.index;
    const end = start + match[0].length;
    found.push({ start, end, endsSentence: SENTENCE_END.test(match[0]) });
  }
  // a blank line also ends a sentence
  for (let index = 0; index < found.length - 1; index++) {
    if (/\n[^\S\n]*\n/u.test(text.slice(found[index].end, found[index + 1].start))) {
      found[index].endsSentence = true;
    }
  }
  return found;
};

/** Word index ranges [from, to) of the sentences. */
const sentences = (list: Word[]): Array<[number, number]> => {
  const result: Array<[number, number]> = [];
  let from = 0;
  for (const [index, word] of list.entries()) {
    if (!word.endsSentence && index < list.length - 1) {
      continue;
    }
    result.push([from, index + 1]);
    from = index + 1;
  }
  return result;
};

/** Cut a long sentence into near-equal pieces of about PASSAGE_CHUNK_WORDS words. */
const chunk = ([from, to]: [number, number]): Array<[number, number]> => {
  const length = to - from;
  if (length <= PASSAGE_MAX_WORDS) {
    return [[from, to]];
  }
  const pieces = Math.ceil(length / PASSAGE_CHUNK_WORDS);
  const size = Math.ceil(length / pieces);
  const result: Array<[number, number]> = [];
  for (let start = from; start < to; start += size) {
    result.push([start, Math.min(start + size, to)]);
  }
  return result;
};

/** Sentences grouped greedily into windows of PASSAGE_MIN_WORDS..PASSAGE_MAX_WORDS words, sentence-aligned. */
const windows = (spans: Array<[number, number]>): Array<[number, number]> => {
  const result: Array<[number, number]> = [];
  let current: [number, number] | undefined;
  for (const span of spans.flatMap((sentence) => chunk(sentence))) {
    if (current && current[1] - current[0] + (span[1] - span[0]) > PASSAGE_MAX_WORDS) {
      result.push(current);
      current = undefined;
    }
    current = current ? [current[0], span[1]] : [span[0], span[1]];
    if (current[1] - current[0] < PASSAGE_MIN_WORDS) {
      continue;
    }
    result.push(current);
    current = undefined;
  }
  if (current) {
    const previous = result.at(-1);
    if (previous && current[1] - current[0] < PASSAGE_TAIL_WORDS && current[1] - previous[0] <= PASSAGE_MERGE_LIMIT) {
      previous[1] = current[1];
    } else {
      result.push(current);
    }
  }
  return result;
};

/** The page's passages, in order; empty when the page has no words left after removing markers. */
export const splitPagePassages = (page: string): PagePassage[] => {
  const { text, map } = stripPageMarkersMapped(page, { dropStruck: true });
  // a barrier (an omission or struck span) separates words like a space; same length, so offsets still hold
  const spaced = text.replaceAll(BARRIER, ' ');
  const list = words(spaced);
  if (list.length === 0) {
    return [];
  }
  return windows(sentences(list)).map(([from, to]) => {
    const cleanStart = list[from].start;
    const cleanEnd = list[to - 1].end;
    return {
      start: map[cleanStart],
      end: map[cleanEnd - 1] + 1,
      text: spaced.slice(cleanStart, cleanEnd).replaceAll(/\s+/gu, ' ').trim(),
    };
  });
};

/** Dot product of two vectors of the same length (cosine similarity for normalized vectors). */
export const dot = (a: ArrayLike<number>, b: ArrayLike<number>) => {
  // fork: meaning highlight - vectors of different lengths come from different models; no score is meaningful
  if (a.length !== b.length) {
    throw new Error(`Cannot compare vectors of length ${a.length} and ${b.length}`);
  }
  let sum = 0;
  for (let index = 0; index < a.length; index++) {
    sum += a[index] * b[index];
  }
  return sum;
};
