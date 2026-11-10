// fork: entry dates
import type { EntryDateItemDto } from '@immich/sdk';
import { countMidPage, entryDateParams, entryDateRequest, groupByEntryDate } from '$lib/utils/entry-dates';

const item = (id: string, entryDate: string, midPage: boolean) =>
  ({ asset: { id }, entryDate, midPage, line: midPage ? 8 : 0 }) as unknown as EntryDateItemDto;

describe('entryDateRequest', () => {
  it.each([
    ['date=1995-07-28', { date: '1995-07-28' }],
    ['md=07-28', { month: 7, day: 28 }],
    ['md=02-29', { month: 2, day: 29 }],
    ['date=bad&md=06-16', { month: 6, day: 16 }],
  ])('%s', (query, expected) => {
    expect(entryDateRequest(new URLSearchParams(query))).toEqual(expected);
  });

  it.each(['', 'date=1995-02-30', 'md=13-01', 'md=7-28', 'date=1995-7-28', 'date=1995-02-29'])(
    '%s is no request',
    (query) => {
      expect(entryDateRequest(new URLSearchParams(query))).toBeUndefined();
    },
  );
});

describe('entryDateParams', () => {
  it('pins the day when a year is given, else every year', () => {
    expect(entryDateParams({ month: 6, day: 16 })).toEqual({ md: '06-16' });
    expect(entryDateParams({ month: 7, day: 28, year: 1995 })).toEqual({ date: '1995-07-28' });
  });
});

describe('groupByEntryDate', () => {
  it('groups consecutive items by entry date and counts mid-page ones', () => {
    const items = [item('a', '1995-07-28', true), item('b', '1995-07-28', false), item('c', '1996-07-28', false)];
    expect(groupByEntryDate(items).map((g) => [g.entryDate, g.items.map((i) => i.asset.id)])).toEqual([
      ['1995-07-28', ['a', 'b']],
      ['1996-07-28', ['c']],
    ]);
    expect(countMidPage(items)).toBe(1);
  });
});
