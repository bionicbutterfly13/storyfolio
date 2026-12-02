// fork: album search - every album page has a search box scoped to that album. The request carries the album id
// (server-side scope), the results use the dated layout with the mention counter, and clearing returns to the grid.
import { AlbumUserRole, AssetOrder, type AlbumResponseDto, type AssetResponseDto } from '@immich/sdk';
import { fireEvent, waitFor } from '@testing-library/svelte';
import { flushSync, type Component } from 'svelte';
import { init, register, waitLocale } from 'svelte-i18n';
import { goto } from '$app/navigation';
import { authManager } from '$lib/managers/auth-manager.svelte';
import { JournalFilter, journalFilterManager } from '$lib/managers/journal-filter-manager.svelte';
import { meaningSearchManager } from '$lib/managers/meaning-search-manager.svelte';
// fork: search expand
import { getAlbumSearchQuery, withAlbumSearchQuery } from '$lib/utils/album-search';
import { renderWithTooltips } from '$tests/helpers';
import { albumFactory } from '@test-data/factories/album-factory';
import { assetFactory } from '@test-data/factories/asset-factory';
import { userAdminFactory } from '@test-data/factories/user-factory';
import AlbumPage from '../../../routes/(user)/albums/[albumId=id]/[[photos=photos]]/[[assetId=id]]/+page.svelte';

const { searchAllText, searchDescriptionSemantic, searchJournalGraph, location, journalGraph } = vi.hoisted(() => ({
  searchAllText: vi.fn(),
  searchDescriptionSemantic: vi.fn(),
  searchJournalGraph: vi.fn(), // fork: journal graph
  location: { href: 'http://localhost/albums/x' },
  journalGraph: { available: false }, // fork: journal graph - GET journal-graph/status
}));

vi.mock('@immich/sdk', async () => {
  const actual = await vi.importActual<typeof import('@immich/sdk')>('@immich/sdk');
  return { ...actual, searchAllText, searchDescriptionSemantic, searchJournalGraph };
});
vi.mock('$app/navigation', () => ({
  goto: vi.fn(),
  invalidate: vi.fn(),
  invalidateAll: vi.fn(),
  afterNavigate: vi.fn(),
  beforeNavigate: vi.fn(),
  onNavigate: vi.fn(),
}));
vi.mock('$app/state', async () => {
  const actual = await vi.importActual<typeof import('$app/state')>('$app/state');
  return {
    ...actual,
    navigating: { complete: Promise.resolve() },
    page: new Proxy(actual.page, {
      get: (target, key) =>
        key === 'url'
          ? new URL(location.href)
          : key === 'route'
            ? { id: null }
            : key === 'params'
              ? {}
              : Reflect.get(target, key),
    }),
  };
});
vi.mock('$lib/managers/feature-flags-manager.svelte', () => ({
  featureFlagsManager: { value: { map: false, smartSearch: false, search: true } },
}));
vi.mock('$lib/managers/journal-graph-manager.svelte', () => ({
  journalGraphManager: {
    get available() {
      return journalGraph.available;
    },
    ensure: () => Promise.resolve(journalGraph.available),
  },
}));
vi.mock(
  '$lib/components/timeline/Timeline.svelte',
  () => import('../journal-filter/__test__/JournalTimelineMock.svelte'),
);
vi.mock(
  '$lib/components/shared-components/gallery-viewer/GalleryViewer.svelte',
  () => import('../browse-order/__test__/GalleryMock.svelte'),
);
vi.mock('$lib/components/album-page/AlbumMap.svelte', () => import('../browse-order/__test__/EmptyMock.svelte'));

vi.setConfig({ testTimeout: 60_000 });

const user = userAdminFactory.build();
const album = (): AlbumResponseDto =>
  albumFactory.build({
    order: AssetOrder.Asc,
    assetCount: 2,
    albumUsers: [{ user, role: AlbumUserRole.Owner }],
  });

const pageAsset = (id: string, localDateTime: string, description: string): AssetResponseDto =>
  assetFactory.build({ id, localDateTime, fileCreatedAt: localDateTime, exifInfo: { description } });

const result = (items: AssetResponseDto[], nextPage: string | null = null) => ({
  albums: { total: 0, count: 0, items: [], facets: [] },
  assets: { total: items.length, count: items.length, items, facets: [], nextPage, nextCursor: null },
});

const renderAlbum = (value: AlbumResponseDto, search = '') => {
  location.href = `http://localhost/albums/${value.id}${search}`;
  return renderWithTooltips(AlbumPage as Component, { data: { album: value, meta: { title: 'Album' } } });
};

beforeAll(async () => {
  await init({ fallbackLocale: 'en-US' });
  register('en-US', () => import('$i18n/en.json'));
  await waitLocale('en-US');
  Object.defineProperty(authManager, 'user', { get: () => user, configurable: true });
  Element.prototype.scrollIntoView = vi.fn();
});

afterAll(() => {
  delete (authManager as { user?: unknown }).user;
});

beforeEach(() => {
  localStorage.clear();
  journalFilterManager.reload();
  // the tests below 'album page search' cover the whole-word search (the earlier behaviour, still selectable)
  localStorage.setItem('meaning-search', 'off');
  meaningSearchManager.reload();
});

afterEach(() => {
  journalFilterManager.filter = JournalFilter.All;
  vi.clearAllMocks();
});

describe('album search URL', () => {
  it('reads a trimmed ?q= and writes it, keeping other parameters and dropping the grid scroll target', () => {
    expect(getAlbumSearchQuery(new URL('http://h/albums/a?q=%20Rex%20'))).toBe('Rex');
    expect(getAlbumSearchQuery(new URL('http://h/albums/a'))).toBe('');

    const set = withAlbumSearchQuery(new URL('http://h/albums/a?at=x&keep=1'), ' May UN ');
    expect(set.pathname).toBe('/albums/a');
    expect(set.searchParams.get('q')).toBe('May UN');
    expect(set.searchParams.get('keep')).toBe('1');
    expect(set.searchParams.has('at')).toBe(false);

    expect(withAlbumSearchQuery(new URL('http://h/albums/a?q=Rex&keep=1'), '  ').search).toBe('?keep=1');
  });
});

describe('album page search', () => {
  it('shows the search box on the album grid and does not search without a query', () => {
    const sut = renderAlbum(album());
    expect(sut.getByTestId('album-search-input')).toHaveAttribute('placeholder', 'Search page text in this album');
    expect(sut.getByTestId('timeline')).toBeTruthy();
    expect(sut.queryByTestId('album-search-view')).toBeNull();
    expect(searchAllText).not.toHaveBeenCalled();
  });

  it('CRITICAL: a query asks the server for this album only (albumIds), page text only, in album date order', async () => {
    const value = album();
    searchAllText.mockResolvedValue(result([pageAsset('p1', '2019-01-02T08:00:00.000Z', 'Lunch with Rex.')]));
    const sut = renderAlbum(value, '?q=Rex');

    await waitFor(() => expect(searchAllText).toHaveBeenCalledOnce());
    const { allTextSearchDto } = searchAllText.mock.calls[0][0];
    expect(allTextSearchDto).toEqual({
      query: 'Rex',
      albumIds: [value.id],
      pageTextOnly: true,
      withExif: true,
      order: AssetOrder.Asc,
      page: 1,
      size: 100,
    });
    // no visibility: the server then returns what the album grid shows (timeline + archived)
    expect(allTextSearchDto).not.toHaveProperty('visibility');

    // the results replace the grid, in the dated layout with the mention counter
    expect(sut.queryByTestId('timeline')).toBeNull();
    await waitFor(() => expect(sut.getAllByTestId('dated-result')).toHaveLength(1));
    expect(sut.getByTestId('mention-count')).toBeTruthy();
    expect(sut.getByTestId('mention-text')).toHaveTextContent('Lunch with Rex.');
    expect(sut.getByTestId('album-search-input')).toHaveValue('Rex');
  });

  it('shows only what the server returned; nothing is added or filtered on the client', async () => {
    const items = [
      pageAsset('a1', '2019-01-02T08:00:00.000Z', 'Rex came by.'),
      pageAsset('a2', '2019-03-02T08:00:00.000Z', 'No mention here.'),
    ];
    searchAllText.mockResolvedValue(result(items));
    const sut = renderAlbum(album(), '?q=Rex');
    await waitFor(() => expect(sut.getAllByTestId('dated-result')).toHaveLength(2));
    expect(sut.getAllByTestId('dated-result').map((row) => row.dataset.assetId)).toEqual(['a1', 'a2']);
  });

  it('newest-first albums ask for newest first', async () => {
    searchAllText.mockResolvedValue(result([]));
    renderAlbum({ ...album(), order: AssetOrder.Desc }, '?q=Rex');
    await waitFor(() => expect(searchAllText).toHaveBeenCalledOnce());
    expect(searchAllText.mock.calls[0][0].allTextSearchDto.order).toBe(AssetOrder.Desc);
  });

  it('re-runs the album search with the Journals only / Photos only switch', async () => {
    searchAllText.mockResolvedValue(result([pageAsset('p1', '2019-01-02T08:00:00.000Z', 'Rex.')]));
    const sut = renderAlbum(album(), '?q=Rex');
    await waitFor(() => expect(searchAllText).toHaveBeenCalledTimes(1));

    await fireEvent.click(sut.getByRole('radio', { name: 'Journals only' }));
    flushSync();
    await waitFor(() => expect(searchAllText).toHaveBeenCalledTimes(2));
    await fireEvent.click(sut.getByRole('radio', { name: 'Photos only' }));
    flushSync();
    await waitFor(() => expect(searchAllText).toHaveBeenCalledTimes(3));
    // fork: messages toggle - the toggle beside the switch re-runs the search too
    await fireEvent.click(sut.getByTestId('messages-toggle'));
    flushSync();
    await waitFor(() => expect(searchAllText).toHaveBeenCalledTimes(4));

    const journals = searchAllText.mock.calls.map(([{ allTextSearchDto }]) => allTextSearchDto.journal);
    // messages on by default: Journals only = journal pages + message items (fork: messages toggle)
    expect(journals).toEqual([
      undefined,
      JournalFilter.OnlyWithMessages,
      JournalFilter.Exclude,
      JournalFilter.ExcludeNoMessages,
    ]);
    for (const [{ allTextSearchDto }] of searchAllText.mock.calls) {
      expect(allTextSearchDto.albumIds).toHaveLength(1);
    }
  });

  it('says so when nothing in the album matches', async () => {
    searchAllText.mockResolvedValue(result([]));
    const sut = renderAlbum(album(), '?q=zanzibar');
    await waitFor(() => expect(sut.getByTestId('album-search-empty')).toBeTruthy());
    expect(sut.getByTestId('album-search-empty')).toHaveTextContent('No page in this album mentions zanzibar');
    expect(sut.queryByTestId('timeline')).toBeNull();
  });

  it('Enter puts the query in the URL; the clear button and Escape remove it (back to the grid)', async () => {
    const value = album();
    const sut = renderAlbum(value);
    const input = sut.getByTestId('album-search-input');
    await fireEvent.input(input, { target: { value: '  May UN ' } });
    await fireEvent.submit(sut.getByTestId('album-search'));
    expect(goto).toHaveBeenCalledOnce();
    const target = vi.mocked(goto).mock.calls[0][0] as URL;
    expect(target.pathname).toBe(`/albums/${value.id}`);
    expect(target.searchParams.get('q')).toBe('May UN');

    vi.mocked(goto).mockClear();
    searchAllText.mockResolvedValue(result([]));
    sut.unmount();
    const searching = renderAlbum(value, '?q=Rex');
    await fireEvent.click(searching.getByTestId('album-search-clear'));
    expect((vi.mocked(goto).mock.calls[0][0] as URL).searchParams.has('q')).toBe(false);

    vi.mocked(goto).mockClear();
    await fireEvent.keyDown(searching.getByTestId('album-search-input'), { key: 'Escape' });
    expect((vi.mocked(goto).mock.calls[0][0] as URL).searchParams.has('q')).toBe(false);
  });
});

// fork: search expand - an album search for zest used to match only the whole word
describe('album page search, expanded (default)', () => {
  // the end-of-list sentinel reports "on screen" at once, as a short list in a real browser does
  class OnScreen {
    constructor(private callback: IntersectionObserverCallback) {}
    observe() {
      queueMicrotask(() => this.callback([{ isIntersecting: true } as IntersectionObserverEntry], this as never));
    }
    disconnect() {}
    unobserve() {}
  }

  beforeEach(() => {
    localStorage.removeItem('meaning-search');
    meaningSearchManager.reload();
    vi.stubGlobal('IntersectionObserver', OnScreen);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  const w1 = pageAsset('w1', '1994-07-26T08:00:00.000Z', 'We talked about zest.');
  const w2 = pageAsset('w2', '1994-02-14T08:00:00.000Z', 'zest again');
  const f1 = pageAsset('f1', '1994-03-01T08:00:00.000Z', 'a zestful remark');
  const f2 = pageAsset('f2', '1994-01-05T08:00:00.000Z', 'Zesty, he said');
  const r1 = pageAsset('r1', '1994-09-01T08:00:00.000Z', 'desire and longing');
  const r2 = pageAsset('r2', '1994-01-02T08:00:00.000Z', 'the body, intimacy');

  const serve = () => {
    searchAllText.mockImplementation(({ allTextSearchDto }) =>
      Promise.resolve(allTextSearchDto.wordForms ? result([w1, f1, f2]) : result([w2, w1])),
    );
    searchDescriptionSemantic.mockImplementation(({ descriptionSemanticSearchDto }) =>
      Promise.resolve(
        descriptionSemanticSearchDto.page === 1
          ? result([r1, w1, f1, r2], '2')
          : result([pageAsset('r3', '1994-05-05T08:00:00.000Z', 'later')]),
      ),
    );
  };

  it('CRITICAL: whole-word hits first, then related by meaning, each labelled, scoped to the album; no word forms', async () => {
    serve();
    const value = album();
    const sut = renderAlbum(value, '?q=zest');

    // with the meaning search switched on (top bar), the pages close in meaning load by
    // themselves at the bottom, under a red line that says "Meaning search"; no button under the list
    await waitFor(() => expect(sut.getAllByTestId('result-section-header')).toHaveLength(2), { timeout: 30_000 });
    expect(sut.queryByTestId('show-related')).toBeNull();
    expect(sut.getAllByTestId('related-divider')).toHaveLength(1);
    expect(sut.getByTestId('related-divider')).toHaveTextContent('Meaning search');
    expect(sut.getByTestId('meaning-search-toggle')).toHaveAttribute('aria-pressed', 'true');
    expect(sut.getAllByTestId('result-section-header').map((header) => header.dataset.section)).toEqual([
      'word',
      'related',
    ]);
    expect(sut.getAllByTestId('result-section-header')[0]).toHaveTextContent('Exact word');
    expect(sut.getAllByTestId('result-section-header')[1]).toHaveTextContent('Meaning search');
    // each page once, in its first group; dates ascending within each group
    expect(sut.getAllByTestId('dated-result').map((row) => row.dataset.assetId)).toEqual([
      'w2',
      'w1',
      'r2',
      'f1',
      'r1',
    ]);

    // every request is scoped to this album on the server
    // exact words only, no word-forms request ("carol" never lists "Carolina")
    expect(searchAllText.mock.calls.every(([{ allTextSearchDto }]) => !('wordForms' in allTextSearchDto))).toBe(true);
    const [word] = searchAllText.mock.calls.map(([{ allTextSearchDto }]) => allTextSearchDto);
    expect(word).toMatchObject({ query: 'zest', albumIds: [value.id], pageTextOnly: true });
    expect(searchDescriptionSemantic.mock.calls[0][0].descriptionSemanticSearchDto).toEqual({
      query: 'zest',
      albumIds: [value.id],
      withExif: true,
      page: 1,
      size: 5,
    });

    // only the whole word is highlighted, never a longer word that starts with it
    const marks = [...sut.container.querySelectorAll('mark')].map((mark) => mark.textContent);
    expect(marks).toEqual(expect.arrayContaining(['zest']));
    expect(marks).not.toContain('zestful');

    // more related pages only on request
    expect(searchDescriptionSemantic).toHaveBeenCalledOnce();
    await fireEvent.click(sut.getByTestId('more-related'));
    await waitFor(() => expect(searchDescriptionSemantic).toHaveBeenCalledTimes(2));
    expect(searchDescriptionSemantic.mock.calls[1][0].descriptionSemanticSearchDto.page).toBe(2);
    await waitFor(() => expect(sut.getAllByTestId('dated-result')).toHaveLength(6));
  });

  // fork: journal graph - the album's pages that involve a person, place, event, group or thing the query names
  describe('connected group', () => {
    const g1 = pageAsset('g1', '1993-05-01T08:00:00.000Z', 'Lunch with Ann at the diner.');
    const ann = { id: 7, name: 'Ann Example', type: 'person', kind: null, note: null, pageCount: 2 };

    afterEach(() => {
      journalGraph.available = false;
    });

    it('lists them between the whole words and the related pages, scoped to the album, with the named entities', async () => {
      journalGraph.available = true;
      serve();
      searchJournalGraph.mockResolvedValue({ entities: [ann], assets: { items: [w1, g1], nextPage: null }, total: 2 });
      const value = album();
      const sut = renderAlbum(value, '?q=ann');
      await waitFor(() => expect(sut.getAllByTestId('result-section-header')).toHaveLength(3), { timeout: 30_000 });
      expect(sut.getAllByTestId('result-section-header').map((header) => header.dataset.section)).toEqual([
        'word',
        'connected',
        'related',
      ]);
      expect(sut.getAllByTestId('result-section-header')[1]).toHaveTextContent(
        'Connected through people, places and events',
      );
      expect(searchJournalGraph.mock.calls.map(([{ journalGraphSearchDto }]) => journalGraphSearchDto)).toEqual([
        { query: 'ann', page: 1, withExif: true, order: 'asc', albumId: value.id },
      ]);
      // w1 stays in the whole-word group
      expect(sut.getAllByTestId('dated-result').map((row) => row.dataset.assetId)).toEqual([
        'w2',
        'w1',
        'g1',
        'r2',
        'f1',
        'r1',
      ]);
      const chip = sut.getByTestId('entity-chip');
      expect(chip).toHaveTextContent('Ann Example');
      expect(chip).toHaveAttribute('href', '/journal-graph/7');
    });

    it('a newest-first album asks the graph for its newest pages first', async () => {
      journalGraph.available = true;
      serve();
      searchJournalGraph.mockResolvedValue({ entities: [ann], assets: { items: [g1], nextPage: null }, total: 1 });
      renderAlbum({ ...album(), order: AssetOrder.Desc }, '?q=ann');
      await waitFor(() => expect(searchJournalGraph).toHaveBeenCalled(), { timeout: 30_000 });
      expect(searchJournalGraph.mock.calls[0][0].journalGraphSearchDto.order).toBe('desc');
    });

    it('keeps the whole-word matches when the graph request fails, and offers to try again', async () => {
      journalGraph.available = true;
      serve();
      searchJournalGraph.mockRejectedValueOnce(new Error('graph down'));
      const sut = renderAlbum(album(), '?q=ann');
      await waitFor(() => expect(sut.getByTestId('connected-failed')).toBeInTheDocument(), { timeout: 30_000 });
      expect(sut.getAllByTestId('dated-result').map((row) => row.dataset.assetId)).toEqual(['w2', 'w1']);
      searchJournalGraph.mockResolvedValueOnce({ entities: [ann], assets: { items: [g1], nextPage: null }, total: 1 });
      await fireEvent.click(sut.getByTestId('connected-retry'));
      await waitFor(() => expect(sut.queryByTestId('connected-failed')).toBeNull());
      expect(sut.getAllByTestId('dated-result').map((row) => row.dataset.assetId)).toContain('g1');
    });

    it('asks the graph nothing when the user has no graph', async () => {
      serve();
      const sut = renderAlbum(album(), '?q=ann');
      await waitFor(() => expect(sut.getAllByTestId('result-section-header')).toHaveLength(2), { timeout: 30_000 });
      expect(searchJournalGraph).not.toHaveBeenCalled();
    });
  });

  it('switching the meaning search off goes back to the whole-word search with no groups', async () => {
    serve();
    const sut = renderAlbum(album(), '?q=zest');
    await waitFor(() => expect(sut.getAllByTestId('result-section-header')).toHaveLength(2), { timeout: 30_000 });

    searchAllText.mockClear();
    searchDescriptionSemantic.mockClear();
    await fireEvent.click(sut.getByTestId('meaning-search-toggle'));
    flushSync();
    await waitFor(() => expect(sut.getAllByTestId('dated-result')).toHaveLength(2));
    expect(sut.queryAllByTestId('result-section-header')).toHaveLength(0);
    expect(searchAllText).toHaveBeenCalledOnce();
    expect(searchAllText.mock.calls[0][0].allTextSearchDto).not.toHaveProperty('wordForms');
    expect(searchDescriptionSemantic).not.toHaveBeenCalled();
    expect(localStorage.getItem('meaning-search')).toBe('off');
  });
});
