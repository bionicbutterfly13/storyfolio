// fork: album search - every album page has a search box scoped to that album. The request carries the album id
// (server-side scope), the results use the dated layout with the mention counter, and clearing returns to the grid.
import { AlbumUserRole, AssetOrder, type AlbumResponseDto, type AssetResponseDto } from '@immich/sdk';
import { fireEvent, waitFor } from '@testing-library/svelte';
import { flushSync, type Component } from 'svelte';
import { init, register, waitLocale } from 'svelte-i18n';
import { goto } from '$app/navigation';
import { authManager } from '$lib/managers/auth-manager.svelte';
import { JournalFilter, journalFilterManager } from '$lib/managers/journal-filter-manager.svelte';
import { getAlbumSearchQuery, withAlbumSearchQuery } from '$lib/utils/album-search';
import { renderWithTooltips } from '$tests/helpers';
import { albumFactory } from '@test-data/factories/album-factory';
import { assetFactory } from '@test-data/factories/asset-factory';
import { userAdminFactory } from '@test-data/factories/user-factory';
import AlbumPage from '../../../routes/(user)/albums/[albumId=id]/[[photos=photos]]/[[assetId=id]]/+page.svelte';

const { searchAllText, location } = vi.hoisted(() => ({
  searchAllText: vi.fn(),
  location: { href: 'http://localhost/albums/x' },
}));

vi.mock('@immich/sdk', async () => {
  const actual = await vi.importActual<typeof import('@immich/sdk')>('@immich/sdk');
  return { ...actual, searchAllText };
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

    const journals = searchAllText.mock.calls.map(([{ allTextSearchDto }]) => allTextSearchDto.journal);
    expect(journals).toEqual([undefined, JournalFilter.Only, JournalFilter.Exclude]);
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
