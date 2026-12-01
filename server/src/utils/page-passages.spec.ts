// fork: meaning highlight - synthetic text only
import { PASSAGE_MAX_WORDS, PASSAGE_MIN_WORDS, dot, splitPagePassages } from 'src/utils/page-passages.js';

const sentence = (word: string, count: number) => `${Array.from({ length: count }, () => word).join(' ')}.`;
const wordCount = (text: string) => text.split(/\s+/).filter(Boolean).length;

describe('splitPagePassages', () => {
  it('returns nothing for a page without words', () => {
    expect(splitPagePassages('')).toEqual([]);
    expect(splitPagePassages('   \n ')).toEqual([]);
    expect(splitPagePassages('[illegible]')).toEqual([]);
  });

  it('keeps a short page as one passage covering it', () => {
    const page = 'The river was quiet. We walked home.';
    expect(splitPagePassages(page)).toEqual([{ start: 0, end: page.length, text: page }]);
  });

  it('groups sentences into windows between the minimum and maximum size', () => {
    const page = [
      sentence('alpha', 12),
      sentence('beta', 15),
      sentence('gamma', 10),
      sentence('delta', 20),
      sentence('omega', 14),
    ].join(' ');
    const passages = splitPagePassages(page);
    expect(passages.length).toBeGreaterThan(1);
    for (const passage of passages) {
      expect(wordCount(passage.text)).toBeLessThanOrEqual(PASSAGE_MAX_WORDS);
    }
    for (const passage of passages.slice(0, -1)) {
      expect(wordCount(passage.text)).toBeGreaterThanOrEqual(PASSAGE_MIN_WORDS);
    }
    // sentence-aligned: every passage ends at a full stop
    for (const passage of passages) {
      expect(page.slice(passage.start, passage.end).endsWith('.')).toBe(true);
    }
    // in order, not overlapping, and together they cover every word
    const covered = passages.map(({ start, end }) => page.slice(start, end)).join(' ');
    expect(covered).toBe(page);
  });

  it('cuts a very long sentence into pieces', () => {
    const page = sentence('word', 100);
    const passages = splitPagePassages(page);
    expect(passages.length).toBeGreaterThanOrEqual(3);
    expect(passages.every(({ text }) => wordCount(text) <= PASSAGE_MAX_WORDS)).toBe(true);
    expect(passages.reduce((total, { text }) => total + wordCount(text), 0)).toBe(100);
  });

  it('ends a sentence at a blank line but not at a line break', () => {
    const lines = `${'one two three four five six seven\n'.repeat(4)}\n${'eight nine ten eleven twelve\n'.repeat(6)}`;
    const passages = splitPagePassages(lines);
    expect(passages).toHaveLength(2);
    expect(passages[0].text).not.toContain('eight');
    expect(passages[1].text.startsWith('eight')).toBe(true);
    expect(passages[0].text).not.toContain('\n');
  });

  it('maps offsets onto the text as written and embeds the text without markers', () => {
    const page = 'We [?] walked to the [crossed out] old [illegible] mill by the river.';
    const [passage] = splitPagePassages(page);
    expect(passage.start).toBe(0);
    expect(passage.end).toBe(page.length);
    expect(passage.text).toBe('We walked to the old mill by the river.');
  });

  it('drops struck-through words from the embedded text', () => {
    const page = 'A calm [strike]angry[/strike] morning.';
    expect(splitPagePassages(page)[0].text).toBe('A calm morning.');
  });

  it('starts and ends the offsets on words, even after leading markers or spaces', () => {
    const page = '  [left page]  Rain all day.  ';
    const [passage] = splitPagePassages(page);
    expect(page.slice(passage.start, passage.end)).toBe('Rain all day.');
  });

  it('keeps offsets in UTF-16 units for characters outside the BMP', () => {
    const page = 'Good day 🙂. Then home.';
    const [passage] = splitPagePassages(page);
    expect(page.slice(passage.start, passage.end)).toBe(page);
  });
});

describe('dot', () => {
  it('multiplies and sums', () => {
    expect(dot([1, 2, 3], [4, 5, 6])).toBe(32);
    expect(dot(new Float32Array([1, 0]), [0, 1])).toBe(0);
  });

  it('refuses vectors of different lengths', () => {
    expect(() => dot([1, 0, 0], [1, 0])).toThrow('Cannot compare vectors of length 3 and 2');
  });
});
