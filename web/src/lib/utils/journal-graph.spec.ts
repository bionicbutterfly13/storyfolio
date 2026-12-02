// fork: journal graph - plain-word helpers of the graph (made-up names only)
import type { JournalGraphPageEntityDto } from '@immich/sdk';
import { capList, formatPartialDate, groupEntitiesByType, relationLabel, relationWhen } from '$lib/utils/journal-graph';

const entity = (id: number, type: string, name: string): JournalGraphPageEntityDto => ({
  id,
  type,
  name,
  nameOnPage: name,
  kind: null,
  note: null,
  pageCount: 1,
  unsure: false,
});

describe('groupEntitiesByType', () => {
  it('lists People, Places, Events, Groups, Things in that order, only the groups that hold one', () => {
    const groups = groupEntitiesByType([
      entity(1, 'thing', 'Red Bicycle'),
      entity(2, 'person', 'Ann Example'),
      entity(3, 'place', 'Springfield'),
      entity(4, 'person', 'Bob Sample'),
    ]);
    expect(groups.map(({ type, entities }) => [type, entities.map(({ name }) => name)])).toEqual([
      ['person', ['Ann Example', 'Bob Sample']],
      ['place', ['Springfield']],
      ['thing', ['Red Bicycle']],
    ]);
  });

  it('leaves out a type it does not know', () => {
    expect(groupEntitiesByType([entity(1, 'mood', 'Calm')])).toEqual([]);
  });
});

describe('capList', () => {
  it('shows the first ones and counts the rest, or all of them', () => {
    expect(capList([1, 2, 3, 4], 3)).toEqual({ shown: [1, 2, 3], hidden: 1 });
    expect(capList([1, 2, 3, 4], 3, true)).toEqual({ shown: [1, 2, 3, 4], hidden: 0 });
    expect(capList([1], 3)).toEqual({ shown: [1], hidden: 0 });
  });
});

describe('relationLabel', () => {
  it('writes a relation type with spaces', () => {
    expect(relationLabel('works-for')).toBe('works for');
    expect(relationLabel('lives_in')).toBe('lives in');
    expect(relationLabel('knows')).toBe('knows');
  });
});

describe('formatPartialDate', () => {
  it('writes a year, a month or a day out in full', () => {
    expect(formatPartialDate('1991', 'en-US')).toBe('1991');
    expect(formatPartialDate('1991-07', 'en-US')).toBe('July 1991');
    expect(formatPartialDate('1991-07-09', 'en-US')).toBe('July 9, 1991');
  });

  it('keeps what it cannot read', () => {
    expect(formatPartialDate('summer', 'en-US')).toBe('summer');
  });
});

describe('relationWhen', () => {
  it('gives the dates when there are some, else the words of the page', () => {
    expect(relationWhen({ start: '1991-07-09', end: null, whenText: 'that summer' }, 'en-US')).toBe('July 9, 1991');
    expect(relationWhen({ start: '1990', end: '1992-03', whenText: null }, 'en-US')).toBe('1990 – March 1992');
    expect(relationWhen({ start: '1990', end: '1990', whenText: null }, 'en-US')).toBe('1990');
    expect(relationWhen({ start: null, end: '1993', whenText: null }, 'en-US')).toBe('1993');
    expect(relationWhen({ start: null, end: null, whenText: ' that summer ' }, 'en-US')).toBe('that summer');
    expect(relationWhen({ start: null, end: null, whenText: null }, 'en-US')).toBeUndefined();
  });
});
