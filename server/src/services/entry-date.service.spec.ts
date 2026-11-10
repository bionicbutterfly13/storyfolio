// fork: entry dates
import { computeEntryDateRows } from 'src/services/entry-date.service.js';
import { isIsoCalendarDate } from 'src/utils/entry-dates.js';

describe('isIsoCalendarDate', () => {
  it.each(['1995-07-28', '2000-02-29', '2018-12-31'])('%s is a calendar date', (value) => {
    expect(isIsoCalendarDate(value)).toBe(true);
  });

  it.each([
    '2018-02-30',
    '2018-02-31',
    '2018-04-31',
    '1995-02-29',
    '2018-13-01',
    '2018-00-10',
    '2018-1-5',
    'People/Rex',
    '',
  ])('%s is not a calendar date', (value) => {
    expect(isIsoCalendarDate(value)).toBe(false);
  });
});

describe('computeEntryDateRows', () => {
  const base = { id: 'a1', pageDate: '2018-02-27', description: 'nothing dated here' };

  it('keeps a real YYYY-MM-DD tag as a tag row', () => {
    const rows = computeEntryDateRows({ ...base, tags: ['2018-02-28'] });
    expect(rows).toEqual([
      { assetId: 'a1', date: '2018-02-28', line: 0, source: 'tag', confidence: 1, text: '2018-02-28' },
    ]);
  });

  it('drops an impossible date tag (2018-02-30) so the Postgres date insert cannot fail', () => {
    const rows = computeEntryDateRows({ ...base, tags: ['2018-02-30', '2018-04-31', '2018-02-28'] });
    expect(rows.map((r) => r.date)).toEqual(['2018-02-28']);
  });
});
