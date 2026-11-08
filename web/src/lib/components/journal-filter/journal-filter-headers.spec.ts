// fork: journal filter - album and search pages draw their own header instead of the top bar, so the switch must be
// in those headers; the shared-link album page never shows it.
import { AssetOrder, AlbumUserRole, type AlbumResponseDto } from '@immich/sdk';
import { fireEvent, waitFor } from '@testing-library/svelte';
import { flushSync, type Component } from 'svelte';
import { init, register, waitLocale } from 'svelte-i18n';
import AlbumViewer from '$lib/components/album-page/AlbumViewer.svelte';
import { authManager } from '$lib/managers/auth-manager.svelte';
import { JournalFilter, journalFilterManager } from '$lib/managers/journal-filter-manager.svelte';
import { renderWithTooltips } from '$tests/helpers';
import { albumFactory } from '@test-data/factories/album-factory';
import { sharedLinkFactory } from '@test-data/factories/shared-link-factory';
import { userAdminFactory } from '@test-data/factories/user-factory';
import AlbumPage from '../../../routes/(user)/albums/[albumId=id]/[[photos=photos]]/[[assetId=id]]/+page.svelte';
import SearchPage from '../../../routes/(user)/search/[[photos=photos]]/[[assetId=id]]/+page.svelte';

const { searchLoad, query } = vi.hoisted(() => ({
  searchLoad: vi.fn(),
  query: { value: '{"description":"crescent"}' },
}));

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
          ? new URL(`http://localhost/search?query=${encodeURIComponent(query.value)}`)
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
vi.mock('$lib/components/timeline/Timeline.svelte', () => import('./__test__/JournalTimelineMock.svelte'));
vi.mock(
  '$lib/components/shared-components/gallery-viewer/GalleryViewer.svelte',
  () => import('../browse-order/__test__/GalleryMock.svelte'),
);
vi.mock(
  '$lib/components/shared-components/search-bar/SearchBar.svelte',
  () => import('../browse-order/__test__/EmptyMock.svelte'),
);
vi.mock('$lib/components/album-page/AlbumMap.svelte', () => import('../browse-order/__test__/EmptyMock.svelte'));
vi.mock('$lib/utils/search-request', async () => {
  const actual = await vi.importActual<typeof import('$lib/utils/search-request')>('$lib/utils/search-request');
  class SearchPageLoader {
    load = searchLoad;
  }
  return { ...actual, SearchPageLoader };
});

vi.setConfig({ testTimeout: 60_000 });

const user = userAdminFactory.build();
const album = (): AlbumResponseDto =>
  albumFactory.build({
    order: AssetOrder.Asc,
    assetCount: 2,
    albumUsers: [{ user, role: AlbumUserRole.Owner }],
  });

beforeAll(async () => {
  await init({ fallbackLocale: 'en-US' });
  register('en-US', () => import('$i18n/en.json'));
  await waitLocale('en-US');
  Object.defineProperty(authManager, 'user', { get: () => user, configurable: true });
});

afterAll(() => {
  delete (authManager as { user?: unknown }).user;
});

beforeEach(() => {
  localStorage.clear();
  journalFilterManager.reload();
  searchLoad.mockResolvedValue('done');
});

afterEach(() => {
  journalFilterManager.filter = JournalFilter.All;
  vi.clearAllMocks();
});

describe('album page header', () => {
  it('shows the switch, and a change re-filters the opted-in album timeline', async () => {
    const sut = renderWithTooltips(AlbumPage as Component, { data: { album: album(), meta: { title: 'Album' } } });
    const timeline = sut.getByTestId('timeline');
    expect(timeline.dataset.journalFilter).toBe('true');
    expect(timeline.dataset.active).toBe(JournalFilter.All);

    const radiogroup = sut.getByRole('radiogroup', { name: 'Journal filter' });
    expect(radiogroup).toBeTruthy();
    await fireEvent.click(sut.getByRole('radio', { name: 'Journals only' }));
    flushSync();
    expect(journalFilterManager.filter).toBe(JournalFilter.Only);
    expect(timeline.dataset.active).toBe(JournalFilter.Only);
  });
});

describe('search results header', () => {
  const journals = () => searchLoad.mock.calls.map(([, context]) => (context as { journal: JournalFilter }).journal);

  it('shows the switch next to the order toggle, and a change re-runs the search with the filter', async () => {
    const sut = renderWithTooltips(SearchPage as Component, { data: { meta: { title: 'Search' } } });
    await waitFor(() => expect(searchLoad).toHaveBeenCalledOnce());
    expect(journals()).toEqual([JournalFilter.All]);

    const radiogroup = sut.getByRole('radiogroup', { name: 'Journal filter' });
    // same row as the Oldest/Newest toggle
    expect(radiogroup.parentElement).toBe(sut.getByTestId('search-order-toggle').parentElement);

    await fireEvent.click(sut.getByRole('radio', { name: 'Photos only' }));
    await waitFor(() => expect(searchLoad).toHaveBeenCalledTimes(2));
    expect(journals()).toEqual([JournalFilter.All, JournalFilter.Exclude]);
  });
});

describe('shared-link album page', () => {
  it('CRITICAL: never shows the switch', () => {
    const sharedLink = sharedLinkFactory.build({ album: album(), allowDownload: false, allowUpload: false });
    const sut = renderWithTooltips(AlbumViewer as Component, { sharedLink });
    expect(sut.getByTestId('timeline').dataset.journalFilter).toBe('false');
    expect(sut.queryByTestId('journal-filter-switch')).toBeNull();
  });
});
