// fork: Tags vs Classic info-panel layout (CRITICAL: Classic stays selectable, choice persists per browser)
import { getAllAlbums, getAllTags, getAssetInfo, untagAssets, type TagResponseDto } from '@immich/sdk';
import '@testing-library/jest-dom';
import { screen, waitFor } from '@testing-library/svelte';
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
import { assetFactory } from '@test-data/factories/asset-factory';
import { preferencesFactory } from '@test-data/factories/preferences-factory';
import { userAdminFactory } from '@test-data/factories/user-factory';

vi.mock('$lib/managers/feature-flags-manager.svelte', () => ({
  featureFlagsManager: { init: vi.fn(), loadFeatureFlags: vi.fn(), value: { map: false, trash: true } } as never,
}));

vi.mock('@immich/sdk', async () => {
  const sdk = await vi.importActual<typeof import('@immich/sdk')>('@immich/sdk');
  return {
    ...sdk,
    getAllAlbums: vi.fn(),
    getAllTags: vi.fn(),
    getAssetInfo: vi.fn(),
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

const makeAsset = (tags: TagResponseDto[] = [makeTag('t1', 'travel'), makeTag('t2', 'family')]) =>
  assetFactory.build({
    id: 'asset-1',
    ownerId,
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
      description: '',
    },
  });

const setup = () => {
  authManager.setUser(userAdminFactory.build({ id: ownerId }));
  authManager.setPreferences(preferencesFactory.build({ tags: { enabled: true, sidebarWeb: false } }));
  const user = userEvent.setup();
  renderWithTooltips(DetailPanel, { asset: makeAsset() });
  return { user };
};

describe('DetailPanel layout (fork)', () => {
  beforeAll(() => {
    Element.prototype.animate = getAnimateMock();
  });

  beforeEach(() => {
    localStorage.clear();
    detailPanelLayoutManager.layout = DetailPanelLayout.Tags;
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
});
