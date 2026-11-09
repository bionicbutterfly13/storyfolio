// fork: entry dates
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  ENTRY_DATE_MIN_CONFIDENCE,
  entryDatesOf,
  extractEntryDates,
  parseDateQuery,
} from 'src/utils/entry-dates.js';

type Case = {
  name: string;
  pageDate: string;
  text: string;
  expect: { date: string; line: number; source: string; confidence: number }[];
};

// Shared with the Python implementation (scripts/entry_dates.py); copied verbatim from spec/entry-date-cases.json.
const { cases } = JSON.parse(
  readFileSync(join(import.meta.dirname, '../../test/fixtures/entry-date-cases.json'), 'utf8'),
) as { cases: Case[] };

describe('extractEntryDates', () => {
  it('has the shared cases', () => {
    expect(cases.length).toBeGreaterThanOrEqual(18);
  });

  it.each(cases.map((c) => [c.name, c] as const))('%s', (_name, c) => {
    const hits = extractEntryDates(c.text, c.pageDate);
    expect(hits.map(({ date, line, source, confidence }) => ({ date, line, source, confidence }))).toEqual(c.expect);
    for (const hit of hits) {
      expect(hit.text).toBeTruthy();
      expect(hit.text).toBe(hit.text.trim());
    }
  });

  it('text is the matched substring', () => {
    const hits = extractEntryDates('x\nJuly 28, 1995 7 a.m. Friday\n', '1995-07-16');
    expect(hits).toHaveLength(1);
    expect(hits[0].text).toContain('July 28, 1995');
  });

  it('only the first date on a header line is a header', () => {
    const hits = extractEntryDates('7/28/95 see also July 30, 1995', '1995-07-27');
    expect(hits.map((h) => [h.date, h.source, h.confidence])).toEqual([
      ['1995-07-28', 'header', 0.7],
      ['1995-07-30', 'mention', 0.2],
    ]);
  });

  it('dash form requires a year', () => {
    expect(extractEntryDates('7-28\nentry', '1995-07-27')).toEqual([]);
  });

  it('two-digit year pivot', () => {
    expect(extractEntryDates('1/5/30', '2030-01-01')[0].date).toBe('2030-01-05');
    expect(extractEntryDates('1/5/31', '1931-01-01')[0].date).toBe('1931-01-05');
  });

  it('leap day', () => {
    expect(extractEntryDates('2/29/96', '1996-02-28')[0].date).toBe('1996-02-29');
    expect(extractEntryDates('2/29/95', '1995-02-28')).toEqual([]);
  });

  it('weekday without a date is nothing', () => {
    expect(extractEntryDates('Friday\nsample text', '1995-07-27')).toEqual([]);
  });

  it('accepts the time forms after a header', () => {
    for (const rest of ['12:45 a.m.', '7am', '10:30 pm', 'noon', 'midnight', '7 a.m. Friday', '- Tues.']) {
      expect(extractEntryDates(`July 28 ${rest}`, '1995-07-27')[0].confidence).toBe(0.9);
    }
  });

  it('accepts a quoted two-digit year after a comma', () => {
    expect(extractEntryDates("July 28, '95", '1995-07-01')[0]).toMatchObject({ date: '1995-07-28', confidence: 0.9 });
  });

  it('handles empty text and CRLF line endings', () => {
    expect(extractEntryDates('', '1995-07-27')).toEqual([]);
    expect(extractEntryDates('a\r\nJuly 28\r\nb', '1995-07-27')).toEqual([
      expect.objectContaining({ date: '1995-07-28', line: 2, source: 'header', confidence: 0.9 }),
    ]);
  });

  it('entryDatesOf keeps confident headers only', () => {
    const hits = extractEntryDates('July 28\nTo do\n11/4 task\nthe sample is on July 30 now', '1995-07-27');
    expect(ENTRY_DATE_MIN_CONFIDENCE).toBe(0.5);
    expect(entryDatesOf(hits).map((h) => h.date)).toEqual(['1995-07-28']);
  });
});

describe('parseDateQuery', () => {
  it.each([
    ['June 16', { month: 6, day: 16 }],
    ['june 16th', { month: 6, day: 16 }],
    ['Jun. 16', { month: 6, day: 16 }],
    ['6/16', { month: 6, day: 16 }],
    ['7/28', { month: 7, day: 28 }],
    ['July 28', { month: 7, day: 28 }],
    ['June 16, 1995', { month: 6, day: 16, year: 1995 }],
    ['June 16 1995', { month: 6, day: 16, year: 1995 }],
    ['6/16/95', { month: 6, day: 16, year: 1995 }],
    ['6/16/2018', { month: 6, day: 16, year: 2018 }],
    ['6-16-95', { month: 6, day: 16, year: 1995 }],
    ['1995-06-16', { month: 6, day: 16, year: 1995 }],
    ['  Friday, July 28  ', { month: 7, day: 28 }],
    ['2/29', { month: 2, day: 29 }],
  ])('%s', (query, expected) => {
    expect(parseDateQuery(query)).toEqual(expected);
  });

  it.each([
    'June',
    'May I',
    'river',
    'July 28 river',
    'river July 28',
    '2/30',
    '13/1',
    '2/29/95',
    '1995-02-30',
    '6-16',
    '1995',
    '',
    'June 32',
    '"July 28"',
    'July 28 OR July 29',
  ])('%s is not a date', (query) => {
    expect(parseDateQuery(query)).toBeNull();
  });
});
