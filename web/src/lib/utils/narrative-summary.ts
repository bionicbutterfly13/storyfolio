// fork: search results view - on-demand "narrative sequence" for a search or name: one quoted sentence per page, in
// date order, taken verbatim from the page text (extractive, no model, so nothing can be invented). Cached per query.
import type { MentionRange } from '$lib/utils/mentions';

export type SummaryLine = { assetId: string; day: string; sentence: string };

type SummarySource = { assetId: string; day: string; text: string; mentions: MentionRange[] };

export const SUMMARY_MAX_SENTENCE = 280;

/** The sentence of `text` around `range` (bounded by . ! ? or a line break), trimmed to SUMMARY_MAX_SENTENCE. */
export const sentenceAround = (text: string, range: MentionRange) => {
  const before = text.slice(0, range.start);
  const boundary = /[.!?](?=\s)|\n/g;
  let start = 0;
  for (const match of before.matchAll(boundary)) {
    start = match.index + match[0].length;
  }
  const after = text.slice(range.end);
  const endMatch = /[.!?](?=\s|$)|\n/.exec(after);
  const end = endMatch ? range.end + endMatch.index + (endMatch[0] === '\n' ? 0 : 1) : text.length;
  let sentence = text.slice(start, end).replaceAll(/\s+/g, ' ').trim();
  if ([...sentence].length > SUMMARY_MAX_SENTENCE) {
    // keep the mention in view: cut around it
    const mentionAt = range.start - start;
    const from = Math.max(0, mentionAt - SUMMARY_MAX_SENTENCE / 2);
    sentence = `${from > 0 ? '… ' : ''}${sentence.slice(from, from + SUMMARY_MAX_SENTENCE).trim()} …`;
  }
  return sentence;
};

/** One line per page that mentions the term, in the order given (the caller passes date order). */
export const buildNarrativeSummary = (sources: SummarySource[]): SummaryLine[] =>
  sources
    .filter((source) => source.mentions.length > 0)
    .map((source) => ({
      assetId: source.assetId,
      day: source.day,
      sentence: sentenceAround(source.text, source.mentions[0]),
    }));

const cache = new Map<string, SummaryLine[]>();

/** Cached per query key and result set, so asking again is instant and a changed result set is rebuilt. */
export const getNarrativeSummary = (queryKey: string, sources: SummarySource[]) => {
  const key = `${queryKey}\u{0}${sources.map((source) => source.assetId).join(',')}`;
  let lines = cache.get(key);
  if (!lines) {
    lines = buildNarrativeSummary(sources);
    cache.set(key, lines);
  }
  return lines;
};

export const clearNarrativeSummaryCache = () => cache.clear();
