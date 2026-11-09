// fork: search results view
import { collectMentions, groupByDay, locateMention, MentionCursor } from '$lib/utils/dated-results.svelte';

const asset = (id: string, localDateTime: string, originalFileName = `${id}.jpg`) => ({
  id,
  localDateTime,
  fileCreatedAt: localDateTime,
  originalFileName,
});

describe('groupByDay', () => {
  const assets = [
    asset('c', '2021-03-05T09:00:00.000Z'),
    asset('a', '2019-01-02T23:30:00.000Z'),
    asset('b2', '2019-01-02T08:00:00.000Z', 'IMG_2.jpg'),
    asset('b1', '2019-01-02T08:00:00.000Z', 'IMG_1.jpg'),
  ];

  it('puts the oldest journal date first, one header per day, whatever the input order', () => {
    const groups = groupByDay(assets);
    expect(groups.map((group) => group.day)).toEqual(['2019-01-02', '2021-03-05']);
    expect(groups[0].items.map((item) => item.id)).toEqual(['b1', 'b2', 'a']);
  });

  it('uses the local date as stored, not the viewer time zone (23:30 stays on its day)', () => {
    expect(groupByDay([asset('a', '2019-01-02T23:30:00.000Z')])[0].day).toBe('2019-01-02');
  });

  it('can run newest first', () => {
    expect(groupByDay(assets, true).map((group) => group.day)).toEqual(['2021-03-05', '2019-01-02']);
  });
});

describe('collectMentions', () => {
  it('counts mentions in total and per page and numbers them in display order', () => {
    const texts: Record<string, string> = { p1: 'Rex and Rex', p2: 'no one, an X-rex', p3: "Rex's car" };
    const result = collectMentions(['p1', 'p2', 'p3'], (id) => texts[id], ['rex']);
    expect(result.total).toBe(3);
    expect(result.pages).toBe(2);
    expect(result.items.map((item) => [item.mentions.length, item.firstMention])).toEqual([
      [2, 0],
      [0, 2],
      [1, 2],
    ]);
  });
});

describe('locateMention', () => {
  it('maps a global mention index to the page and the mention inside it', () => {
    expect(locateMention([2, 0, 1], 0)).toEqual({ position: 0, mention: 0 });
    expect(locateMention([2, 0, 1], 2)).toEqual({ position: 2, mention: 0 });
    expect(locateMention([2, 0, 1], 3)).toBeUndefined();
  });
});

describe('MentionCursor', () => {
  it('starts on the first mention; one next lands on the 2nd, and it wraps', () => {
    const cursor = new MentionCursor(3);
    expect(cursor.current).toBe(0);
    expect(cursor.next()).toBe(1);
    expect(cursor.next()).toBe(2);
    expect(cursor.next()).toBe(0);
  });

  it('previous from the first goes to the last mention and wraps backwards', () => {
    const cursor = new MentionCursor(3);
    expect(cursor.previous()).toBe(2);
    expect(cursor.previous()).toBe(1);
    expect(cursor.previous()).toBe(0);
    expect(cursor.previous()).toBe(2);
  });

  it('does nothing without mentions, lands on the first when results arrive, keeps its place as more load', () => {
    const cursor = new MentionCursor(0);
    expect(cursor.current).toBe(-1);
    expect(cursor.next()).toBe(-1);
    cursor.setTotal(2);
    expect(cursor.current).toBe(0);
    cursor.next();
    cursor.setTotal(5);
    expect(cursor.current).toBe(1);
    cursor.setTotal(1);
    expect(cursor.current).toBe(0);
    cursor.setTotal(0);
    expect(cursor.current).toBe(-1);
  });

  it('reset goes back to the first mention', () => {
    const cursor = new MentionCursor(4);
    cursor.next();
    cursor.next();
    cursor.reset();
    expect(cursor.current).toBe(0);
  });
});
