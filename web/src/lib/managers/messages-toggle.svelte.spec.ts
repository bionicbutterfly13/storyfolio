// fork: messages toggle - switch + toggle -> one wire value; persistence; client-side exclusion for every value.
import { AssetOrder, type AssetResponseDto } from '@immich/sdk';
import {
  DEFAULT_SHOW_MESSAGES,
  JOURNAL_FILTER_MESSAGES_STORAGE_KEY,
  JOURNAL_FILTER_STORAGE_KEY,
  JournalFilter,
  JournalFilterManager,
  parseJournalFilter,
  parseShowMessages,
  requestFilterFor,
} from '$lib/managers/journal-filter-manager.svelte';
import { hasMessageTag, isJournalExcluded, journalMarkFor } from '$lib/utils/journal-filter';
import { toTimelineAsset } from '$lib/utils/timeline-util';

const SWITCH = [JournalFilter.All, JournalFilter.Only, JournalFilter.Exclude] as const;

describe('messages toggle: JournalFilterManager', () => {
  beforeEach(() => localStorage.clear());

  it.each([
    [JournalFilter.All, true, JournalFilter.All],
    [JournalFilter.All, false, JournalFilter.AllNoMessages],
    [JournalFilter.Only, true, JournalFilter.OnlyWithMessages],
    [JournalFilter.Only, false, JournalFilter.Only],
    [JournalFilter.Exclude, true, JournalFilter.Exclude],
    [JournalFilter.Exclude, false, JournalFilter.ExcludeNoMessages],
  ])('(%s, messages %s) -> %s', (filter, showMessages, wire) => {
    expect(requestFilterFor(filter, showMessages)).toBe(wire);
    const sut = new JournalFilterManager();
    sut.filter = filter;
    sut.showMessages = showMessages;
    expect(sut.requestFilter).toBe(wire);
    expect(sut.isActive).toBe(wire !== JournalFilter.All);
    expect(sut.params).toEqual(wire === JournalFilter.All ? {} : { journal: wire });
  });

  it('messages are shown by default', () => {
    expect(DEFAULT_SHOW_MESSAGES).toBe(true);
    const sut = new JournalFilterManager();
    expect(sut.showMessages).toBe(true);
    expect(sut.requestFilter).toBe(JournalFilter.All);
  });

  it('CRITICAL: (All, on) sends no journal key; the options object comes back untouched', () => {
    const sut = new JournalFilterManager();
    const options = { visibility: 'timeline', order: AssetOrder.Asc };
    expect(sut.apply(options)).toBe(options);
    expect('journal' in sut.params).toBe(false);
    sut.showMessages = false;
    expect(sut.apply(options)).toEqual({ ...options, journal: 'all-no-messages' });
    sut.showMessages = true;
    expect(sut.apply(options)).toBe(options);
  });

  it('persists the toggle and reads it back', () => {
    const sut = new JournalFilterManager();
    sut.showMessages = false;
    expect(localStorage.getItem(JOURNAL_FILTER_MESSAGES_STORAGE_KEY)).toBe('false');
    expect(new JournalFilterManager().showMessages).toBe(false);
    sut.showMessages = true;
    expect(localStorage.getItem(JOURNAL_FILTER_MESSAGES_STORAGE_KEY)).toBe('true');
    expect(new JournalFilterManager().showMessages).toBe(true);
    // the switch keeps its own key with switch values only
    sut.filter = JournalFilter.Only;
    expect(localStorage.getItem(JOURNAL_FILTER_STORAGE_KEY)).toBe('only');
  });

  it('reload() picks both stored values up', () => {
    const sut = new JournalFilterManager();
    localStorage.setItem(JOURNAL_FILTER_STORAGE_KEY, 'exclude');
    localStorage.setItem(JOURNAL_FILTER_MESSAGES_STORAGE_KEY, 'false');
    sut.reload();
    expect(sut.requestFilter).toBe(JournalFilter.ExcludeNoMessages);
  });

  it.each(['', 'no', 'FALSE', '0', '{}', 'null', 'off'])('a bad stored toggle %j means on', (value) => {
    localStorage.setItem(JOURNAL_FILTER_MESSAGES_STORAGE_KEY, value);
    expect(new JournalFilterManager().showMessages).toBe(true);
  });

  it('parseShowMessages only accepts the strings true/false', () => {
    expect(parseShowMessages('false')).toBe(false);
    expect(parseShowMessages('true')).toBe(true);
    expect(parseShowMessages(false)).toBe(true);
    expect(parseShowMessages(null)).toBe(true);
    expect(parseShowMessages(undefined)).toBe(true);
  });

  it('a stored wire value is not a switch value (falls back to All)', () => {
    for (const value of [
      JournalFilter.AllNoMessages,
      JournalFilter.OnlyWithMessages,
      JournalFilter.ExcludeNoMessages,
    ]) {
      expect(parseJournalFilter(value)).toBe(JournalFilter.All);
      localStorage.setItem(JOURNAL_FILTER_STORAGE_KEY, value);
      expect(new JournalFilterManager().filter).toBe(JournalFilter.All);
    }
  });
});

describe('messages toggle: client-side exclusion', () => {
  const kinds = {
    plain: { isJournal: false, isMessage: false },
    journal: { isJournal: true, isMessage: false },
    message: { isJournal: false, isMessage: true },
    both: { isJournal: true, isMessage: true },
    unknown: {},
  };
  type Kind = keyof typeof kinds;
  // which known kinds pass each wire value (unknown: kept unless the filter needs a positive mark)
  const passes: Record<JournalFilter, Kind[]> = {
    [JournalFilter.All]: ['plain', 'journal', 'message', 'both', 'unknown'],
    [JournalFilter.AllNoMessages]: ['plain', 'journal', 'unknown'],
    [JournalFilter.Only]: ['journal', 'both'],
    [JournalFilter.OnlyWithMessages]: ['journal', 'message', 'both'],
    [JournalFilter.Exclude]: ['plain', 'message', 'unknown'],
    [JournalFilter.ExcludeNoMessages]: ['plain', 'unknown'],
  };

  it.each(Object.values(JournalFilter))('isJournalExcluded under %s', (filter) => {
    for (const [kind, asset] of Object.entries(kinds)) {
      expect(isJournalExcluded(filter, asset), `${kind} under ${filter}`).toBe(!passes[filter].includes(kind as Kind));
    }
    expect(isJournalExcluded(undefined, kinds.both)).toBe(false);
  });

  it.each(Object.values(JournalFilter))('a bucket asset loaded under %s is never excluded by that filter', (filter) => {
    expect(isJournalExcluded(filter, journalMarkFor(filter))).toBe(false);
  });

  it('marks: what each filtered bucket says about its assets', () => {
    expect(journalMarkFor(undefined)).toEqual({});
    expect(journalMarkFor(JournalFilter.All)).toEqual({});
    expect(journalMarkFor(JournalFilter.Only)).toEqual({ isJournal: true });
    expect(journalMarkFor(JournalFilter.Exclude)).toEqual({ isJournal: false });
    expect(journalMarkFor(JournalFilter.AllNoMessages)).toEqual({ isMessage: false });
    expect(journalMarkFor(JournalFilter.OnlyWithMessages)).toEqual({ journalFilterMatch: 'only-with-messages' });
    expect(journalMarkFor(JournalFilter.ExcludeNoMessages)).toEqual({ isJournal: false, isMessage: false });
  });

  it('the only-with-messages mark passes only that filter', () => {
    const mark = journalMarkFor(JournalFilter.OnlyWithMessages);
    expect(isJournalExcluded(JournalFilter.Only, mark)).toBe(true);
    expect(isJournalExcluded(JournalFilter.OnlyWithMessages, mark)).toBe(false);
  });

  it("CRITICAL: message tags are `Messages` or `Messages/...` (case-insensitive); 'MessagesX' is not", () => {
    expect(hasMessageTag([{ value: 'Messages/Example/2000-2001' }])).toBe(true);
    expect(hasMessageTag([{ value: 'messages' }])).toBe(true);
    expect(hasMessageTag([{ value: 'MESSAGES/Sample Contact' }])).toBe(true);
    expect(hasMessageTag([{ value: 'MessagesX' }])).toBe(false);
    expect(hasMessageTag([{ value: 'Messages-old' }])).toBe(false);
    expect(hasMessageTag([{ value: 'Old/Messages' }])).toBe(false);
    expect(hasMessageTag([])).toBe(false);
  });

  it('toTimelineAsset derives isMessage from tags, and sets no key without tags', () => {
    const base = {
      id: 'a',
      ownerId: 'u',
      localDateTime: '2024-01-01T00:00:00.000Z',
      fileCreatedAt: '2024-01-01T00:00:00.000Z',
      createdAt: '2024-01-01T00:00:00.000Z',
      type: 'IMAGE',
    } as unknown as AssetResponseDto;
    const tagged = toTimelineAsset({ ...base, tags: [{ id: 't', value: 'Messages/Example', name: 'Example' }] } as never);
    expect(tagged.isMessage).toBe(true);
    expect(tagged.isJournal).toBe(false);
    const x = toTimelineAsset({ ...base, tags: [{ id: 't', value: 'MessagesX', name: 'MessagesX' }] } as never);
    expect(x.isMessage).toBe(false);
    const untagged = toTimelineAsset(base);
    expect('isMessage' in untagged).toBe(false);
    expect('isJournal' in untagged).toBe(false);
  });

  it('every switch value has both toggle states', () => {
    const wires = new Set(SWITCH.flatMap((filter) => [true, false].map((on) => requestFilterFor(filter, on))));
    expect(wires).toEqual(new Set(Object.values(JournalFilter)));
  });
});
