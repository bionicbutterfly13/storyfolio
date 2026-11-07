// fork: chrono arrows - the timeline viewer's ‹ / › follow the date, or the grid when chosen.
import { AssetOrder, AssetTypeEnum, type AssetResponseDto } from '@immich/sdk';
import { fireEvent, waitFor } from '@testing-library/svelte';
import { getAnimateMock } from '$lib/__mocks__/animate.mock';
import { getResizeObserverMock } from '$lib/__mocks__/resize-observer.mock';
import { assetCacheManager } from '$lib/managers/AssetCacheManager.svelte';
import { assetViewerManager } from '$lib/managers/asset-viewer-manager.svelte';
import { authManager } from '$lib/managers/auth-manager.svelte';
import { ViewerArrowMode, viewerArrowModeManager } from '$lib/managers/viewer-arrow-mode-manager.svelte';
import { SlideshowState, slideshowStore } from '$lib/stores/slideshow.store';
import { navigate } from '$lib/utils/navigation';
import { toTimelineAsset } from '$lib/utils/timeline-util';
import { renderWithTooltips } from '$tests/helpers';
import { assetFactory } from '@test-data/factories/asset-factory';
import { preferencesFactory } from '@test-data/factories/preferences-factory';
import { userAdminFactory } from '@test-data/factories/user-factory';
import TimelineAssetViewer from './TimelineAssetViewer.svelte';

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

describe('TimelineAssetViewer arrows (fork: chrono arrows)', () => {
  const image = { type: AssetTypeEnum.Image, livePhotoVideoId: null, hasMetadata: false, stack: null };
  const current = assetFactory.build({ ...image, localDateTime: '2020-06-01T00:00:00.000Z' });
  const older = assetFactory.build({ ...image, localDateTime: '2019-06-01T00:00:00.000Z' });
  const newer = assetFactory.build({ ...image, localDateTime: '2021-06-01T00:00:00.000Z' });
  const byId = new Map<string, AssetResponseDto>([older, newer, current].map((asset) => [asset.id, asset]));

  /** Timeline manager stub: getEarlierAsset = next grid position, getLaterAsset = previous grid position. */
  const timelineFor = (order: AssetOrder) => {
    const [gridNext, gridPrevious] = order === AssetOrder.Desc ? [older, newer] : [newer, older];
    return {
      getAssetOrder: () => order,
      getEarlierAsset: vi.fn().mockResolvedValue(toTimelineAsset(gridNext)),
      getLaterAsset: vi.fn().mockResolvedValue(toTimelineAsset(gridPrevious)),
      getRandomAsset: vi.fn(),
      upsertAssets: vi.fn(),
      removeAssets: vi.fn(),
    } as never;
  };

  const press = async (key: 'ArrowLeft' | 'ArrowRight', expectedId: string) => {
    vi.mocked(navigate).mockClear();
    await fireEvent.keyDown(document, { key });
    await waitFor(() => expect(navigate).toHaveBeenCalledWith({ targetRoute: 'current', assetId: expectedId }));
    expect(navigate).toHaveBeenCalledOnce();
  };

  const renderViewer = async (order: AssetOrder) => {
    assetViewerManager.setAsset(current);
    const result = renderWithTooltips(TimelineAssetViewer, { timelineManager: timelineFor(order), invisible: false });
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
    vi.spyOn(assetCacheManager, 'getAsset').mockImplementation(({ id }) => Promise.resolve(byId.get(id)!));
  });

  afterEach(() => {
    slideshowStore.slideshowState.set(SlideshowState.None);
    authManager.reset();
    vi.clearAllMocks();
  });

  it('CRITICAL: main timeline (newest first), By date: ArrowLeft goes to the older asset, ArrowRight to the newer', async () => {
    expect(viewerArrowModeManager.mode).toBe(ViewerArrowMode.ByDate);
    await renderViewer(AssetOrder.Desc);
    await press('ArrowLeft', older.id);
    await press('ArrowRight', newer.id);
  });

  it('CRITICAL: main timeline (newest first), Follow grid order: upstream behaviour (ArrowRight = next grid = older)', async () => {
    viewerArrowModeManager.mode = ViewerArrowMode.GridOrder;
    await renderViewer(AssetOrder.Desc);
    await press('ArrowRight', older.id);
    await press('ArrowLeft', newer.id);
  });

  it.each([ViewerArrowMode.ByDate, ViewerArrowMode.GridOrder])(
    'oldest-first album is unchanged in %s mode (ArrowRight = later)',
    async (mode) => {
      viewerArrowModeManager.mode = mode;
      await renderViewer(AssetOrder.Asc);
      await press('ArrowRight', newer.id);
      await press('ArrowLeft', older.id);
    },
  );

  it('switching the mode while viewing re-orients the arrows', async () => {
    await renderViewer(AssetOrder.Desc);
    await press('ArrowLeft', older.id);
    viewerArrowModeManager.toggle();
    await waitFor(async () => {
      vi.mocked(navigate).mockClear();
      await fireEvent.keyDown(document, { key: 'ArrowLeft' });
      expect(navigate).toHaveBeenCalledWith({ targetRoute: 'current', assetId: newer.id });
    });
  });
});
