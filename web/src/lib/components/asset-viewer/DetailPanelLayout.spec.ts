// fork: Tags vs Classic info-panel layout (CRITICAL: Classic stays selectable, choice persists per browser)
import {
  getAllAlbums,
  getAllTags,
  getAssetInfo,
  getJournalGraphAsset,
  untagAssets,
  type TagResponseDto,
} from '@immich/sdk';
import '@testing-library/jest-dom';
import { cleanup, screen, waitFor } from '@testing-library/svelte';
import userEvent from '@testing-library/user-event';
import { getAnimateMock } from '$lib/__mocks__/animate.mock';
import DetailPanel from '$lib/components/asset-viewer/DetailPanel.svelte';
import { authManager } from '$lib/managers/auth-manager.svelte';
import {
  DETAIL_PANEL_LAYOUT_KEY,
  DetailPanelLayout,
  detailPanelLayoutManager,
} from '$lib/managers/detail-panel-layout-manager.svelte';
import { renderWithTooltips } from '$tests/helpers';
import { albumFactory } from '@test-data/factories/album-factory';
import { assetFactory } from '@test-data/factories/asset-factory';
import { preferencesFactory } from '@test-data/factories/preferences-factory';
import { userAdminFactory } from '@test-data/factories/user-factory';

const featureFlags = vi.hoisted(() => ({ map: false, trash: true }));
const journalGraph = vi.hoisted(() => ({ available: false }));
vi.mock('$lib/managers/journal-graph-manager.svelte', () => ({
  journalGraphManager: {
    get available() {
      return journalGraph.available;
    },
    ensure: () => Promise.resolve(journalGraph.available),
  },
}));

vi.mock('$lib/managers/feature-flags-manager.svelte', () => ({
  featureFlagsManager: { init: vi.fn(), loadFeatureFlags: vi.fn(), value: featureFlags } as never,
}));

vi.mock('$lib/components/shared-components/map/Map.svelte', async () => {
  const { default: MapStub } = await import('$lib/__mocks__/MapStub.svelte');
  return { default: MapStub };
});

vi.mock('@immich/sdk', async () => {
  const sdk = await vi.importActual<typeof import('@immich/sdk')>('@immich/sdk');
  return {
    ...sdk,
    getAllAlbums: vi.fn(),
    getAllTags: vi.fn(),
    getAssetInfo: vi.fn(),
    getJournalGraphAsset: vi.fn(),
    untagAssets: vi.fn(),
  };
});

const makeTag = (id: string, value: string): TagResponseDto => ({
  id,
  value,
  name: value,
  createdAt: '2024-01-01T00:00:00.000Z',
  updatedAt: '2024-01-01T00:00:00.000Z',
});

const ownerId = 'owner-id';

const makeAsset = (
  tags: TagResponseDto[] = [makeTag('t1', 'travel'), makeTag('t2', 'family')],
  assetOwnerId: string = ownerId,
) =>
  assetFactory.build({
    id: 'asset-1',
    ownerId: assetOwnerId,
    isOffline: false,
    tags,
    exifInfo: {
      make: 'Acme',
      model: 'Cam 3000',
      iso: 200,
      lensModel: 'Acme Lens 50',
      fNumber: 1.8,
      city: 'Lyon',
      country: 'France',
      latitude: 45.764,
      longitude: 4.8357,
      description: '',
    },
  });

const setup = ({ tagsEnabled = true, asset = makeAsset() } = {}) => {
  authManager.setUser(userAdminFactory.build({ id: ownerId }));
  authManager.setPreferences(preferencesFactory.build({ tags: { enabled: tagsEnabled, sidebarWeb: false } }));
  const user = userEvent.setup();
  renderWithTooltips(DetailPanel, { asset });
  return { user };
};

const expectClassicDetails = () => {
  expect(screen.getByText(/Acme Lens 50/)).toBeInTheDocument();
  expect(screen.getByText(/Cam 3000/)).toBeInTheDocument();
  expect(screen.getByText(/ISO 200/)).toBeInTheDocument();
  expect(screen.getByText(/Lyon/)).toBeInTheDocument();
};

describe('DetailPanel layout (fork)', () => {
  beforeAll(() => {
    Element.prototype.animate = getAnimateMock();
  });

  beforeEach(() => {
    localStorage.clear();
    detailPanelLayoutManager.layout = DetailPanelLayout.Tags;
    featureFlags.map = false;
    journalGraph.available = false;
    vi.mocked(getAllAlbums).mockResolvedValue([]);
    vi.mocked(getAllTags).mockResolvedValue([]);
  });

  afterEach(() => {
    authManager.reset();
    vi.clearAllMocks();
  });

  it('Tags layout (default) shows the tag panel and hides camera, lens and location', () => {
    setup();

    expect(screen.getByTestId('detail-panel-tag-panel')).toBeInTheDocument();
    expect(screen.getByRole('combobox')).toBeInTheDocument();
    expect(screen.getByText('travel')).toBeInTheDocument();
    expect(screen.queryByText(/Acme Lens 50/)).not.toBeInTheDocument();
    expect(screen.queryByText(/Cam 3000/)).not.toBeInTheDocument();
    expect(screen.queryByText(/ISO 200/)).not.toBeInTheDocument();
    expect(screen.queryByText(/Lyon/)).not.toBeInTheDocument();
  });

  // fork: journal graph - "On this page" sits right below the description, only when the user has a graph
  it('shows what the page names right below the description with the journal graph on, and asks nothing without it', async () => {
    setup();
    expect(getJournalGraphAsset).not.toHaveBeenCalled();
    expect(screen.queryByTestId('journal-graph-panel')).toBeNull();
    cleanup();

    journalGraph.available = true;
    vi.mocked(getJournalGraphAsset).mockResolvedValue({
      entities: [
        {
          id: 1,
          type: 'person',
          name: 'Ann Example',
          nameOnPage: 'Ann',
          kind: null,
          note: null,
          pageCount: 2,
          unsure: false,
        },
      ],
      relations: [],
    });
    setup();
    const panel = await screen.findByTestId('journal-graph-panel');
    expect(getJournalGraphAsset).toHaveBeenCalledExactlyOnceWith({ id: 'asset-1' });
    expect(screen.getByTestId('autogrow-textarea').compareDocumentPosition(panel)).toBe(
      Node.DOCUMENT_POSITION_FOLLOWING,
    );
    expect(panel.compareDocumentPosition(screen.getByTestId('detail-panel-tag-panel'))).toBe(
      Node.DOCUMENT_POSITION_FOLLOWING,
    );
  });

  it('Classic stays selectable: it restores camera, lens, location and the upstream tag section', async () => {
    const { user } = setup();
    await user.click(screen.getByRole('button', { name: 'info_panel_layout_classic' }));

    expect(screen.getByRole('button', { name: 'info_panel_layout_classic' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.queryByTestId('detail-panel-tag-panel')).not.toBeInTheDocument();
    expect(screen.queryByRole('combobox')).not.toBeInTheDocument();
    expect(screen.getByTestId('detail-panel-tags')).toBeInTheDocument();
    expect(screen.getByText(/Acme Lens 50/)).toBeInTheDocument();
    expect(screen.getByText(/Cam 3000/)).toBeInTheDocument();
    expect(screen.getByText(/ISO 200/)).toBeInTheDocument();
    expect(screen.getByText(/Lyon/)).toBeInTheDocument();
  });

  it('persists the choice in localStorage and switches back to Tags', async () => {
    const { user } = setup();
    await user.click(screen.getByRole('button', { name: 'info_panel_layout_classic' }));
    expect(localStorage.getItem(DETAIL_PANEL_LAYOUT_KEY)).toBe('classic');

    await user.click(screen.getByRole('button', { name: 'tags' }));
    expect(localStorage.getItem(DETAIL_PANEL_LAYOUT_KEY)).toBe('tags');
    expect(screen.getByTestId('detail-panel-tag-panel')).toBeInTheDocument();
  });

  it("a chip's x removes only that tag, only from this asset", async () => {
    vi.mocked(untagAssets).mockResolvedValue([]);
    vi.mocked(getAssetInfo).mockResolvedValue(makeAsset([makeTag('t2', 'family')]));
    const { user } = setup();

    const removeButtons = screen.getAllByRole('button', { name: 'remove_tag' });
    expect(removeButtons).toHaveLength(2);
    await user.click(removeButtons[0]);

    await waitFor(() => expect(untagAssets).toHaveBeenCalledTimes(1));
    expect(untagAssets).toHaveBeenCalledWith({ id: 't1', bulkIdsDto: { ids: ['asset-1'] } });
    await waitFor(() => expect(screen.queryByText('travel')).not.toBeInTheDocument());
    expect(screen.getByText('family')).toBeInTheDocument();
  });

  // --- review fixes ---

  const expectTagsLayoutHidesDetails = () => {
    expect(screen.queryByText(/Acme Lens 50/)).not.toBeInTheDocument();
    expect(screen.queryByText(/Cam 3000/)).not.toBeInTheDocument();
    expect(screen.queryByText(/ISO 200/)).not.toBeInTheDocument();
    expect(screen.queryByText(/Lyon/)).not.toBeInTheDocument();
  };

  it('[2] tags disabled: Tags layout still hides camera/lens/location, no tag input; Classic restores them', async () => {
    featureFlags.map = true;
    const { user } = setup({ tagsEnabled: false });

    expect(screen.getByTestId('detail-panel-layout-toggle')).toBeInTheDocument();
    expect(screen.queryByTestId('detail-panel-tag-panel')).not.toBeInTheDocument();
    expect(screen.queryByRole('combobox')).not.toBeInTheDocument();
    expectTagsLayoutHidesDetails();
    expect(screen.queryByTestId('map-stub')).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'info_panel_layout_classic' }));
    expectClassicDetails();
    expect(await screen.findByTestId('map-stub')).toBeInTheDocument();
  });

  it('[2] non-owner: Tags layout still hides camera/lens/location, no tag input; Classic restores them', async () => {
    featureFlags.map = true;
    const { user } = setup({ asset: makeAsset(undefined, 'someone-else') });

    expect(screen.getByTestId('detail-panel-layout-toggle')).toBeInTheDocument();
    expect(screen.queryByTestId('detail-panel-tag-panel')).not.toBeInTheDocument();
    expect(screen.queryByRole('combobox')).not.toBeInTheDocument();
    expectTagsLayoutHidesDetails();
    expect(screen.queryByTestId('map-stub')).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'info_panel_layout_classic' }));
    expectClassicDetails();
    expect(await screen.findByTestId('map-stub')).toBeInTheDocument();
  });

  it('[2] shared link: Tags layout without the toggle, even if this browser chose Classic', () => {
    detailPanelLayoutManager.layout = DetailPanelLayout.Classic;
    Object.defineProperty(authManager, 'isSharedLink', { get: () => true, configurable: true });
    try {
      setup();
      expect(screen.queryByTestId('detail-panel-layout-toggle')).not.toBeInTheDocument();
      expect(screen.queryByTestId('detail-panel-tag-panel')).not.toBeInTheDocument();
      expectTagsLayoutHidesDetails();
    } finally {
      delete (authManager as { isSharedLink?: boolean }).isSharedLink;
    }
  });

  it('[5] map: present in Classic when enabled and the asset has coordinates, absent in Tags', async () => {
    featureFlags.map = true;
    const { user } = setup();
    expect(screen.queryByTestId('map-stub')).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'info_panel_layout_classic' }));
    expect(await screen.findByTestId('map-stub')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'tags' }));
    await waitFor(() => expect(screen.queryByTestId('map-stub')).not.toBeInTheDocument());
  });

  it('[5] Classic keeps the upstream order: tag section after the albums', async () => {
    vi.mocked(getAllAlbums).mockResolvedValue([albumFactory.build({ albumName: 'Holiday album' })]);
    detailPanelLayoutManager.layout = DetailPanelLayout.Classic;
    setup();

    const albums = await screen.findByText('appears_in');
    const tags = screen.getByTestId('detail-panel-tags');
    expect(albums.compareDocumentPosition(tags) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });
});

describe('detail panel layout at startup (fork)', () => {
  afterEach(() => {
    localStorage.clear();
  });

  it.each([
    ['classic', DetailPanelLayout.Classic],
    ['tags', DetailPanelLayout.Tags],
    ['garbage', DetailPanelLayout.Tags],
    ['"classic"', DetailPanelLayout.Tags],
  ])('stored %s -> %s', { timeout: 30_000 }, async (stored, expected) => {
    localStorage.setItem(DETAIL_PANEL_LAYOUT_KEY, stored);
    vi.resetModules();
    const fresh = await import('$lib/managers/detail-panel-layout-manager.svelte');
    expect(fresh.detailPanelLayoutManager.layout).toBe(expected);
  });

  // re-imports the whole panel module graph: slow on a loaded machine
  it('a persisted Classic choice renders the Classic panel on first open', { timeout: 60_000 }, async () => {
    localStorage.setItem(DETAIL_PANEL_LAYOUT_KEY, 'classic');
    vi.resetModules();
    const { authManager: freshAuth } = await import('$lib/managers/auth-manager.svelte');
    const { default: FreshDetailPanel } = await import('$lib/components/asset-viewer/DetailPanel.svelte');
    const { renderWithTooltips: freshRender } = await import('$tests/helpers');
    const { init } = await import('svelte-i18n');
    await init({ fallbackLocale: 'dev' });
    vi.mocked(getAllAlbums).mockResolvedValue([]);
    vi.mocked(getAllTags).mockResolvedValue([]);
    freshAuth.setUser(userAdminFactory.build({ id: ownerId }));
    freshAuth.setPreferences(preferencesFactory.build({ tags: { enabled: true, sidebarWeb: false } }));
    try {
      freshRender(FreshDetailPanel, { asset: makeAsset() });
      expect(screen.getByRole('button', { name: 'info_panel_layout_classic' })).toHaveAttribute('aria-pressed', 'true');
      expect(screen.queryByTestId('detail-panel-tag-panel')).not.toBeInTheDocument();
      expectClassicDetails();
    } finally {
      freshAuth.reset();
    }
  });
});
