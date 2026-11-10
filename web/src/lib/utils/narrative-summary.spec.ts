// fork: search results view
import { findMentions } from '$lib/utils/mentions';
import { buildNarrativeSummary, getNarrativeSummary, sentenceAround } from '$lib/utils/narrative-summary';

const source = (assetId: string, day: string, text: string) => ({
  assetId,
  day,
  text,
  mentions: findMentions(text, ['rex']),
});

describe('narrative summary', () => {
  it('quotes the sentence around the first mention of each page, in the given (date) order', () => {
    const lines = buildNarrativeSummary([
      source('a', '2019-01-02', 'Cold day. Rex came over with soup. We talked.'),
      source('b', '2019-01-03', 'Had a chest X-rex.'),
      source('c', '2019-02-01', "Called Rex's office\nShe was fine"),
    ]);
    expect(lines).toEqual([
      { assetId: 'a', day: '2019-01-02', sentence: 'Rex came over with soup.' },
      { assetId: 'c', day: '2019-02-01', sentence: "Called Rex's office" },
    ]);
  });

  it('only ever contains text from the page', () => {
    const text = 'Went out. Saw Rex at the market and bought bread. Home late.';
    const [line] = buildNarrativeSummary([source('a', '2019-01-02', text)]);
    expect(text).toContain(line.sentence);
  });

  it('cuts very long sentences around the mention', () => {
    const text = `${'word '.repeat(100)}Rex ${'word '.repeat(100)}`;
    const sentence = sentenceAround(text, findMentions(text, ['rex'])[0]);
    expect(sentence).toContain('Rex');
    expect(sentence.length).toBeLessThan(300);
  });

  it('is cached per query and result set', () => {
    const sources = [source('a', '2019-01-02', 'Rex.')];
    expect(getNarrativeSummary('q1', sources)).toBe(getNarrativeSummary('q1', sources));
    expect(getNarrativeSummary('q2', sources)).not.toBe(getNarrativeSummary('q1', sources));
  });
});
