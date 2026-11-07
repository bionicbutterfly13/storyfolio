// fork: DetailPanelTagPanel (Tags layout chips) review fixes
import { getAllTags, getAssetInfo, type AssetResponseDto, type TagResponseDto } from '@immich/sdk';
import '@testing-library/jest-dom';
import { screen, waitFor } from '@testing-library/svelte';
import { getAnimateMock } from '$lib/__mocks__/animate.mock';
import DetailPanelTagPanel from '$lib/components/asset-viewer/DetailPanelTagPanel.svelte';
import { authManager } from '$lib/managers/auth-manager.svelte';
import { eventManager } from '$lib/managers/event-manager.svelte';
import { renderWithTooltips } from '$tests/helpers';
import { assetFactory } from '@test-data/factories/asset-factory';
import { preferencesFactory } from '@test-data/factories/preferences-factory';
import { userAdminFactory } from '@test-data/factories/user-factory';

vi.mock('$lib/managers/feature-flags-manager.svelte', () => ({
  featureFlagsManager: { init: vi.fn(), loadFeatureFlags: vi.fn(), value: { map: false, trash: true } } as never,
}));

vi.mock('@immich/sdk', async () => {
  const sdk = await vi.importActual<typeof import('@immich/sdk')>('@immich/sdk');
  return { ...sdk, getAllTags: vi.fn(), getAssetInfo: vi.fn() };
});

const makeTag = (id: string, value: string): TagResponseDto => ({
  id,
  value,
  name: value,
  createdAt: '2024-01-01T00:00:00.000Z',
  updatedAt: '2024-01-01T00:00:00.000Z',
});

const ownerId = 'owner-id';
const makeAsset = (id: string, tags: TagResponseDto[]) => assetFactory.build({ id, ownerId, tags });

describe('DetailPanelTagPanel (fork)', () => {
  beforeAll(() => {
    Element.prototype.animate = getAnimateMock();
  });

  beforeEach(() => {
    authManager.setUser(userAdminFactory.build({ id: ownerId }));
    authManager.setPreferences(preferencesFactory.build({ tags: { enabled: true, sidebarWeb: false } }));
    vi.mocked(getAllTags).mockResolvedValue([]);
  });

  afterEach(() => {
    authManager.reset();
    vi.clearAllMocks();
  });

  it('[12] a slow refresh of the previous asset never overwrites the asset now shown', async () => {
    let resolveInfo!: (asset: AssetResponseDto) => void;
    vi.mocked(getAssetInfo).mockReturnValue(new Promise((resolve) => (resolveInfo = resolve)) as never);
    const { rerender } = renderWithTooltips(DetailPanelTagPanel, {
      asset: makeAsset('asset-1', [makeTag('t-alpha', 'alpha')]),
      isOwner: true,
    });

    eventManager.emit('AssetsTag', ['asset-1']);
    await waitFor(() => expect(getAssetInfo).toHaveBeenCalledWith({ id: 'asset-1' }));

    await rerender({
      componentProps: { asset: makeAsset('asset-2', [makeTag('t-beta', 'beta')]), isOwner: true },
    } as never);
    resolveInfo(makeAsset('asset-1', [makeTag('t-alpha', 'alpha'), makeTag('t-new', 'new')]));
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(screen.getByText('beta')).toBeInTheDocument();
    expect(screen.queryByText('new')).not.toBeInTheDocument();
    expect(screen.queryByText('alpha')).not.toBeInTheDocument();
  });

  it('[12] refreshes the chips of the asset shown after it is tagged', async () => {
    vi.mocked(getAssetInfo).mockResolvedValue(
      makeAsset('asset-1', [makeTag('t-alpha', 'alpha'), makeTag('t-new', 'new')]),
    );
    renderWithTooltips(DetailPanelTagPanel, {
      asset: makeAsset('asset-1', [makeTag('t-alpha', 'alpha')]),
      isOwner: true,
    });

    eventManager.emit('AssetsTag', ['asset-1']);
    expect(await screen.findByText('new')).toBeInTheDocument();
  });
});
