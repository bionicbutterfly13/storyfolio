// fork: search expand - the grouped text search: whole words, word forms, related pages; each asset once, groups in
// order, each group by date; related pages sit apart at the end: the first batch loads by itself once the earlier
// groups end (fork: meaning search), more batches only on request, one per request.
import type { AssetResponseDto } from '@immich/sdk';
import { ExpandingSearch, orderBySection, type SearchPage } from '$lib/utils/expanding-search';

const asset = (id: string, day: string) =>
  ({ id, localDateTime: `${day}T10:00:00.000Z`, fileCreatedAt: `${day}T10:00:00.000Z` }) as AssetResponseDto;

const pages = (...list: SearchPage[]) => {
  const fn = vi.fn((page: number) => Promise.resolve(list[page - 1] ?? { items: [], nextPage: null }));
  return fn;
};

describe(ExpandingSearch.name, () => {
  it('lists whole-word hits, then word forms, then related pages, each asset once, each group by date', async () => {
    const w1 = asset('w1', '1994-07-26');
    const w2 = asset('w2', '1994-02-14');
    const f1 = asset('f1', '1994-03-01');
    const r1 = asset('r1', '1994-09-01');
    const r2 = asset('r2', '1994-01-02');
    const search = new ExpandingSearch({
      word: pages({ items: [w2, w1], nextPage: null }),
      forms: pages({ items: [w1, f1], nextPage: null }),
      related: pages(
        { items: [r1, w1, f1, r2], nextPage: '2' },
        { items: [asset('r3', '1994-05-05')], nextPage: null },
      ),
    });

    // short whole-word and word-form lists end at once, so one load shows both and goes on to the first batch of
    // related pages (fork: meaning search): by date (r2 before r1), never repeating w1/f1
    await search.next();
    expect(search.sectionOf(w1)).toBe('word'); // first group that found it wins
    expect(search.items.map(({ id }) => id)).toEqual(['w2', 'w1', 'f1', 'r2', 'r1']);
    expect(search.stage).toBe('related');
    expect(search.sectionOf(r1)).toBe('related');
    expect(search.canAutoLoad).toBe(false); // more related pages only on request
    expect(search.done).toBe(false);

    await search.next();
    expect(search.items.map(({ id }) => id)).toEqual(['w2', 'w1', 'f1', 'r2', 'r3', 'r1']);
    expect(search.done).toBe(true);
    expect([search.count('word'), search.count('forms'), search.count('related')]).toEqual([2, 1, 3]);
  });

  it('moves on by itself when a page adds nothing new, so an empty whole-word search still shows word forms', async () => {
    const word = pages({ items: [], nextPage: null });
    const forms = pages({ items: [asset('f1', '1994-03-01')], nextPage: null });
    const related = pages({ items: [asset('r1', '1994-01-01')], nextPage: null });
    const search = new ExpandingSearch({ word, forms, related });
    expect(await search.next()).toBe(2);
    expect(search.items.map(({ id }) => id)).toEqual(['f1', 'r1']);
    expect(related).toHaveBeenCalledOnce();
  });

  it('a group with more pages waits for the next load before the next group starts', async () => {
    const word = pages(
      { items: [asset('w1', '1994-01-01')], nextPage: '2' },
      { items: [asset('w2', '1994-01-02')], nextPage: null },
    );
    const forms = pages({ items: [asset('f1', '1994-03-01')], nextPage: null });
    const related = pages({ items: [asset('r1', '1994-01-01')], nextPage: null });
    const search = new ExpandingSearch({ word, forms, related });
    expect(await search.next()).toBe(1);
    expect(search.stage).toBe('word');
    expect(forms).not.toHaveBeenCalled();
    expect(related).not.toHaveBeenCalled(); // related pages never come before the earlier groups end
    expect(await search.next()).toBe(3);
    expect(search.items.map(({ id }) => id)).toEqual(['w1', 'w2', 'f1', 'r1']);
    expect(related).toHaveBeenCalledOnce();
  });

  // fork: meaning search - the first batch needs no request; a scroll to the end never loads a second one
  it('loads the first related batch by itself and later batches only on request', async () => {
    const related = pages(
      { items: [asset('r1', '1994-01-01')], nextPage: '2' },
      { items: [asset('r2', '1994-01-02')], nextPage: null },
    );
    const search = new ExpandingSearch({ word: pages({ items: [], nextPage: null }), related });
    expect(search.canAutoLoad).toBe(true);
    await search.next();
    expect(search.items.map(({ id }) => id)).toEqual(['r1']);
    expect(related).toHaveBeenCalledOnce();
    expect(search.stage).toBe('related');
    expect(search.canAutoLoad).toBe(false);
  });

  // fork: meaning search - the first related batch shares a load with the word matches; its failure (text embedding
  // switched off or down) must not take them along
  it('keeps the word matches when the first related batch fails, and never retries it on a scroll', async () => {
    const related = vi.fn(() => Promise.reject(new Error('embedding service down')));
    const search = new ExpandingSearch({
      word: pages({ items: [asset('w1', '1994-01-01')], nextPage: null }),
      related,
    });
    expect(await search.next()).toBe(1);
    expect(search.items.map(({ id }) => id)).toEqual(['w1']);
    expect(search.stage).toBe('related');
    expect(search.canAutoLoad).toBe(false);
    expect(search.failed).toBe('related');
    // an explicit request ("more related pages") tries again and shows the failure
    await expect(search.next()).rejects.toThrow('embedding service down');
    expect(related).toHaveBeenCalledTimes(2);
    expect(search.items.map(({ id }) => id)).toEqual(['w1']);
  });

  it('reports a failed first related batch when there is nothing else to show', async () => {
    const related = vi.fn(() => Promise.reject(new Error('embedding service down')));
    const search = new ExpandingSearch({ word: pages({ items: [], nextPage: null }), related });
    await expect(search.next()).rejects.toThrow('embedding service down');
  });

  it('without forms and related fetchers it is the plain whole-word search, paged', async () => {
    const word = pages(
      { items: [asset('a', '2019-01-01')], nextPage: '2' },
      { items: [asset('b', '2019-01-02')], nextPage: null },
    );
    const search = new ExpandingSearch({ word });
    await search.next();
    expect(search.canAutoLoad).toBe(true);
    await search.next();
    expect(search.items.map(({ id }) => id)).toEqual(['a', 'b']);
    expect(search.done).toBe(true);
    expect(word.mock.calls.map(([page]) => page)).toEqual([1, 2]);
  });

  it('newest-first lists each group newest first; removed assets leave the list and the counts', async () => {
    const search = new ExpandingSearch(
      {
        word: pages({ items: [asset('old', '1994-01-01'), asset('new', '1994-12-01')], nextPage: null }),
        related: pages({ items: [asset('r-old', '1994-02-01'), asset('r-new', '1994-11-01')], nextPage: null }),
      },
      { descending: true },
    );
    await search.next();
    expect(search.items.map(({ id }) => id)).toEqual(['new', 'old', 'r-new', 'r-old']);
    search.remove(['old', 'r-new']);
    expect(search.items.map(({ id }) => id)).toEqual(['new', 'r-old']);
    expect(search.count('related')).toBe(1);
  });
});

// fork: journal graph - the pages that involve a person, place, event, group or thing the query names: after the
// contains group, before the related pages; paged and loaded on scroll like the word groups
describe('connected group', () => {
  it('comes after the contains group and before related pages, each asset once, by date', async () => {
    const w1 = asset('w1', '1994-07-26');
    const p1 = asset('p1', '1994-08-01');
    const c1 = asset('c1', '1994-05-01');
    const c2 = asset('c2', '1994-01-01');
    const r1 = asset('r1', '1994-02-01');
    const connected = pages({ items: [w1, p1, c1, c2], nextPage: null });
    const search = new ExpandingSearch({
      word: pages({ items: [w1], nextPage: null }),
      partial: pages({ items: [p1], nextPage: null }),
      connected,
      related: pages({ items: [c1, r1], nextPage: null }),
    });
    await search.next();
    expect(search.items.map(({ id }) => id)).toEqual(['w1', 'p1', 'c2', 'c1', 'r1']);
    expect(search.sectionOf(w1)).toBe('word');
    expect(search.sectionOf(p1)).toBe('partial');
    expect(search.sectionOf(c1)).toBe('connected');
    expect([search.count('connected'), search.count('related')]).toEqual([2, 1]);
  });

  it('pages like the word groups: each further page on the next scroll, then the related pages', async () => {
    const connected = pages(
      { items: [asset('c1', '1994-01-01')], nextPage: '2' },
      { items: [asset('c2', '1994-01-02')], nextPage: null },
    );
    const related = pages({ items: [asset('r1', '1994-01-03')], nextPage: null });
    const search = new ExpandingSearch({
      word: pages({ items: [asset('w1', '1994-01-01')], nextPage: null }),
      connected,
      related,
    });
    await search.next();
    expect(search.items.map(({ id }) => id)).toEqual(['w1', 'c1']);
    expect(search.stage).toBe('connected');
    expect(search.canAutoLoad).toBe(true);
    expect(related).not.toHaveBeenCalled();
    await search.next();
    expect(search.items.map(({ id }) => id)).toEqual(['w1', 'c1', 'c2', 'r1']);
    expect(connected.mock.calls.map(([page]) => page)).toEqual([1, 2]);
  });

  // a failed graph request never blocks the groups after it: the group is left out of this search
  it.each([
    ['no text hits', [] as string[]],
    ['text hits', ['w1']],
  ])('goes on to the related pages when the graph fails, with %s', async (_, wordIds) => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    const connected = vi.fn((_: number) => Promise.reject<SearchPage>(new Error('graph down')));
    const related = pages({ items: [asset('r1', '1994-01-03')], nextPage: null });
    const search = new ExpandingSearch({
      word: pages({ items: wordIds.map((id) => asset(id, '1994-01-01')), nextPage: null }),
      connected,
      related,
    });
    await search.next();
    expect(search.items.map(({ id }) => id)).toEqual([...wordIds, 'r1']);
    expect(search.failed).toBeUndefined();
    expect(connected).toHaveBeenCalledOnce();
    expect(related).toHaveBeenCalledOnce();
    expect(log).toHaveBeenCalledOnce();
    log.mockRestore();
  });

  it('leaves out the rest of the connected group when a later page fails', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    const connected = vi
      .fn((_: number) => Promise.reject<SearchPage>(new Error('graph down')))
      .mockResolvedValueOnce({ items: [asset('c1', '1994-01-02')], nextPage: '2' });
    const related = pages({ items: [asset('r1', '1994-01-03')], nextPage: null });
    const search = new ExpandingSearch({ word: pages({ items: [], nextPage: null }), connected, related });
    await search.next();
    expect(search.stage).toBe('connected');
    await search.next();
    expect(search.items.map(({ id }) => id)).toEqual(['c1', 'r1']);
    expect(connected).toHaveBeenCalledTimes(2);
    log.mockRestore();
  });

  it('without a connected fetcher nothing changes: whole words, then related pages', async () => {
    const search = new ExpandingSearch({
      word: pages({ items: [asset('w1', '1994-01-01')], nextPage: null }),
      related: pages({ items: [asset('r1', '1994-01-03')], nextPage: null }),
    });
    await search.next();
    expect(search.items.map(({ id }) => id)).toEqual(['w1', 'r1']);
    expect(search.count('connected')).toBe(0);
  });
});

describe(orderBySection.name, () => {
  it('keeps group order over date order', () => {
    const sections: Record<string, 'word' | 'forms' | 'related'> = { a: 'related', b: 'word', c: 'forms' };
    const list = [asset('a', '1990-01-01'), asset('b', '2000-01-01'), asset('c', '1995-01-01')];
    expect(orderBySection(list, ({ id }) => sections[id]).map(({ id }) => id)).toEqual(['b', 'c', 'a']);
  });

  // fork: search groups - exact words, then words containing a term (auto-loading, by date), then related pages
  it('lists whole words, then the contains group, then related pages, each asset once', async () => {
    const w1 = asset('w1', '1994-07-26');
    const c1 = asset('c1', '1994-08-01');
    const c2 = asset('c2', '1994-01-01');
    const r1 = asset('r1', '1994-02-01');
    const partial = pages({ items: [c1], nextPage: '2' }, { items: [w1, c2], nextPage: null });
    const related = pages({ items: [c2, r1], nextPage: null });
    const search = new ExpandingSearch({ word: pages({ items: [w1], nextPage: null }), partial, related });

    await search.next();
    expect(search.items.map(({ id }) => id)).toEqual(['w1', 'c1']);
    expect(search.stage).toBe('partial');
    expect(search.canAutoLoad).toBe(true); // more contains pages come with the next scroll

    expect(related).not.toHaveBeenCalled();

    await search.next();
    expect(search.items.map(({ id }) => id)).toEqual(['w1', 'c2', 'c1', 'r1']);
    expect(search.done).toBe(true);
    expect(search.canAutoLoad).toBe(false);
    expect([search.count('word'), search.count('partial'), search.count('related')]).toEqual([1, 2, 1]);
  });
});
