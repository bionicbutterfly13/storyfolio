// fork: chrono arrows - search results / gallery viewer ‹ / › follow the date when the list has a date order.
import { AssetOrder, AssetTypeEnum } from '@immich/sdk';
import { fireEvent, waitFor } from '@testing-library/svelte';
import { getAnimateMock } from '$lib/__mocks__/animate.mock';
import { getResizeObserverMock } from '$lib/__mocks__/resize-observer.mock';
import { AssetMultiSelectManager } from '$lib/managers/asset-multi-select-manager.svelte';
import { assetViewerManager } from '$lib/managers/asset-viewer-manager.svelte';
import { authManager } from '$lib/managers/auth-manager.svelte';
import { ViewerArrowMode, viewerArrowModeManager } from '$lib/managers/viewer-arrow-mode-manager.svelte';
import { navigate } from '$lib/utils/navigation';
import { renderWithTooltips } from '$tests/helpers';
import { assetFactory } from '@test-data/factories/asset-factory';
import { preferencesFactory } from '@test-data/factories/preferences-factory';
import { userAdminFactory } from '@test-data/factories/user-factory';
import GalleryViewer from './GalleryViewer.svelte';

vi.mock('$lib/managers/feature-flags-manager.svelte', () => ({
  featureFlagsManager: {
    init: vi.fn(),
    loadFeatureFlags: vi.fn(),
    value: { smartSearch: true, trash: true },
  } as never,
}));

vi.mock('$lib/stores/ocr.svelte', () => ({
  ocrManager: { clear: vi.fn(), getAssetOcr: vi.fn(), hasOcrData: false, showOverlay: false },
}));

vi.mock('$lib/stores/face.svelte', () => ({
  faceManager: { clear: vi.fn(), getAssetFaces: vi.fn(), data: [] },
}));

vi.mock('$lib/utils/navigation', async () => {
  const actual = await vi.importActual<typeof import('$lib/utils/navigation')>('$lib/utils/navigation');
  return { ...actual, navigate: vi.fn() };
});

vi.mock('@immich/sdk', async () => {
  const sdk = await vi.importActual<typeof import('@immich/sdk')>('@immich/sdk');
  return { ...sdk, getSequenceNeighbours: vi.fn().mockResolvedValue({}) };
});

// Rendering the full viewer can exceed Vitest's default timeout on this machine.
vi.setConfig({ testTimeout: 60_000 });

describe('GalleryViewer arrows (fork: chrono arrows)', () => {
  const image = { type: AssetTypeEnum.Image, livePhotoVideoId: null, hasMetadata: false, stack: null };
  const older = assetFactory.build({ ...image, localDateTime: '2019-06-01T00:00:00.000Z' });
  const current = assetFactory.build({ ...image, localDateTime: '2020-06-01T00:00:00.000Z' });
  const newer = assetFactory.build({ ...image, localDateTime: '2021-06-01T00:00:00.000Z' });

  const press = async (key: 'ArrowLeft' | 'ArrowRight', expectedId: string) => {
    vi.mocked(navigate).mockClear();
    await fireEvent.keyDown(document, { key });
    await waitFor(() => expect(navigate).toHaveBeenCalledWith({ targetRoute: 'current', assetId: expectedId }));
    expect(navigate).toHaveBeenCalledOnce();
  };

  const renderGallery = async (order: AssetOrder, dateOrder: AssetOrder | undefined) => {
    const assets = order === AssetOrder.Desc ? [newer, current, older] : [older, current, newer];
    assetViewerManager.setAsset(current);
    assetViewerManager.showAssetViewer(true);
    const result = renderWithTooltips(GalleryViewer, {
      assets,
      assetInteraction: new AssetMultiSelectManager(),
      viewport: { width: 1000, height: 800 },
      dateOrder,
    });
    await waitFor(() => expect(result.getByLabelText('view_previous_asset')).toBeTruthy(), { timeout: 30_000 });
    await waitFor(() => expect(result.getByLabelText('view_next_asset')).toBeTruthy(), { timeout: 30_000 });
    return result;
  };

  beforeAll(() => {
    Element.prototype.animate = getAnimateMock();
    vi.stubGlobal('ResizeObserver', getResizeObserverMock());
  });

  beforeEach(() => {
    localStorage.clear();
    viewerArrowModeManager.reload();
    authManager.setUser(userAdminFactory.build({ id: current.ownerId }));
    authManager.setPreferences(preferencesFactory.build({ cast: { gCastEnabled: false } }));
  });

  afterEach(() => {
    assetViewerManager.showAssetViewer(false);
    authManager.reset();
    vi.clearAllMocks();
  });

  it('CRITICAL: newest-first search results, By date: ArrowLeft goes earlier, ArrowRight later', async () => {
    await renderGallery(AssetOrder.Desc, AssetOrder.Desc);
    await press('ArrowLeft', older.id);
    await press('ArrowRight', newer.id);
  });

  it('CRITICAL: newest-first search results, Follow grid order: arrows follow the grid (ArrowRight = older)', async () => {
    viewerArrowModeManager.mode = ViewerArrowMode.GridOrder;
    await renderGallery(AssetOrder.Desc, AssetOrder.Desc);
    await press('ArrowRight', older.id);
    await press('ArrowLeft', newer.id);
  });

  it('oldest-first results are unchanged in By date mode', async () => {
    await renderGallery(AssetOrder.Asc, AssetOrder.Asc);
    await press('ArrowRight', newer.id);
    await press('ArrowLeft', older.id);
  });

  it('relevance-ranked results (no date order) keep grid order in By date mode', async () => {
    await renderGallery(AssetOrder.Desc, undefined);
    await press('ArrowRight', older.id);
    await press('ArrowLeft', newer.id);
  });
});
