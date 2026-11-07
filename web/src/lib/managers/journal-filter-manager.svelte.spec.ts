// fork: journal filter
import { AssetOrder } from '@immich/sdk';
import {
  DEFAULT_JOURNAL_FILTER,
  JOURNAL_FILTER_STORAGE_KEY,
  JournalFilter,
  JournalFilterManager,
  journalParams,
  parseJournalFilter,
  withJournalParam,
} from '$lib/managers/journal-filter-manager.svelte';
import { listNeighboursByDate } from '$lib/utils/journal-filter-neighbours';

describe('JournalFilterManager (fork: journal filter)', () => {
  beforeEach(() => localStorage.clear());

  it('defaults to All', () => {
    expect(DEFAULT_JOURNAL_FILTER).toBe(JournalFilter.All);
    expect(new JournalFilterManager().filter).toBe(JournalFilter.All);
    expect(new JournalFilterManager().isActive).toBe(false);
  });

  it.each([JournalFilter.Only, JournalFilter.Exclude, JournalFilter.All])('honours a persisted %s', (value) => {
    localStorage.setItem(JOURNAL_FILTER_STORAGE_KEY, value);
    expect(new JournalFilterManager().filter).toBe(value);
  });

  it.each(['', 'journal', 'ONLY', '{}', 'null', 'photos'])('falls back to All for invalid stored value %j', (value) => {
    localStorage.setItem(JOURNAL_FILTER_STORAGE_KEY, value);
    expect(new JournalFilterManager().filter).toBe(JournalFilter.All);
  });

  it('parseJournalFilter rejects non-filter values', () => {
    expect(parseJournalFilter(null)).toBe(JournalFilter.All);
    expect(parseJournalFilter(undefined)).toBe(JournalFilter.All);
    expect(parseJournalFilter(1)).toBe(JournalFilter.All);
    expect(parseJournalFilter('exclude')).toBe(JournalFilter.Exclude);
  });

  it('persists the choice and an invalid assignment becomes All', () => {
    const sut = new JournalFilterManager();
    sut.filter = JournalFilter.Only;
    expect(localStorage.getItem(JOURNAL_FILTER_STORAGE_KEY)).toBe('only');
    expect(new JournalFilterManager().filter).toBe(JournalFilter.Only);
    sut.filter = 'bogus' as JournalFilter;
    expect(sut.filter).toBe(JournalFilter.All);
  });

  it('CRITICAL: All adds no parameter at all; the options object comes back untouched', () => {
    const options = { visibility: 'timeline', order: AssetOrder.Asc };
    expect(journalParams(JournalFilter.All)).toEqual({});
    expect('journal' in journalParams(JournalFilter.All)).toBe(false);
    expect(withJournalParam(options, JournalFilter.All)).toBe(options);
    const sut = new JournalFilterManager();
    expect(sut.params).toEqual({});
    expect(sut.apply(options)).toBe(options);
  });

  it('Journals only / Photos only add the journal parameter', () => {
    expect(journalParams(JournalFilter.Only)).toEqual({ journal: 'only' });
    expect(journalParams(JournalFilter.Exclude)).toEqual({ journal: 'exclude' });
    const sut = new JournalFilterManager();
    sut.filter = JournalFilter.Exclude;
    expect(sut.apply({ albumId: 'a' })).toEqual({ albumId: 'a', journal: 'exclude' });
  });
});

describe('listNeighboursByDate (fork: journal filter)', () => {
  const at = (id: string, day: number) => {
    const iso = `2024-01-${String(day).padStart(2, '0')}T10:00:00.000Z`;
    return { id, localDateTime: iso, fileCreatedAt: iso };
  };
  const j1 = at('j1', 2);
  const j2 = at('j2', 6);
  const j3 = at('j3', 9);
  const hidden = at('hidden', 4);

  it('oldest-first list: next is the first later item, previous the last earlier one', () => {
    expect(listNeighboursByDate([j1, j2, j3], hidden, AssetOrder.Asc)).toEqual({ next: j2, previous: j1 });
  });

  it('newest-first list: next (following position) is the first earlier item', () => {
    expect(listNeighboursByDate([j3, j2, j1], hidden, AssetOrder.Desc)).toEqual({ next: j1, previous: j2 });
  });

  it('before the start or after the end of the list', () => {
    expect(listNeighboursByDate([j2, j3], at('x', 1), AssetOrder.Asc)).toEqual({ next: j2, previous: undefined });
    expect(listNeighboursByDate([j1, j2], at('x', 20), AssetOrder.Asc)).toEqual({ next: undefined, previous: j2 });
  });

  it('a list without a date order (relevance-ranked) has no neighbours', () => {
    expect(listNeighboursByDate([j1, j2], hidden, undefined)).toEqual({ next: undefined, previous: undefined });
  });
});
