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
  return {
    ...sdk,
    getSequenceNeighbours: vi.fn().mockResolvedValue({}),
    deleteAssets: vi.fn().mockResolvedValue(undefined),
  };
});

// Rendering the full viewer can exceed Vitest's default timeout on this machine.
vi.setConfig({ testTimeout: 60_000 });

describe('GalleryViewer arrows (fork: chrono arrows)', () => {
  const image = {
    type: AssetTypeEnum.Image,
    livePhotoVideoId: null,
    hasMetadata: false,
    stack: null,
    isTrashed: false,
  };
  const ownerId = '00000000-0000-4000-8000-000000000001';
  const at = (iso: string) => assetFactory.build({ ...image, ownerId, localDateTime: iso, fileCreatedAt: iso });
  const oldest = at('2018-06-01T00:00:00.000Z');
  const older = at('2019-06-01T00:00:00.000Z');
  const current = at('2020-06-01T00:00:00.000Z');
  const newer = at('2021-06-01T00:00:00.000Z');
  const newest = at('2022-06-01T00:00:00.000Z');
  const byId = new Map([oldest, older, current, newer, newest].map((asset) => [asset.id, asset]));

  const expectNavigatedTo = async (expectedId: string) => {
    await waitFor(() => expect(navigate).toHaveBeenCalledWith({ targetRoute: 'current', assetId: expectedId }));
    expect(navigate).toHaveBeenCalledOnce();
  };

  const press = async (key: 'ArrowLeft' | 'ArrowRight', expectedId: string) => {
    vi.mocked(navigate).mockClear();
    await fireEvent.keyDown(document, { key });
    await expectNavigatedTo(expectedId);
  };

  const renderGallery = async (order: AssetOrder, dateOrder: AssetOrder | undefined) => {
    const ascending = [oldest, older, current, newer, newest];
    const assets = order === AssetOrder.Desc ? [...ascending].reverse() : ascending;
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
    vi.mocked(navigate).mockReset();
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

  describe('after removing the viewed asset', () => {
    type Rendered = Awaited<ReturnType<typeof renderGallery>>;

    beforeEach(() => {
      // the route sets the viewer asset after navigation; mimic it so the viewer really moves
      vi.mocked(navigate).mockImplementation(({ assetId }: { assetId?: string | null }) => {
        const asset = assetId ? byId.get(assetId) : undefined;
        if (asset) {
          assetViewerManager.setAsset(asset);
        }
        return Promise.resolve();
      });
    });

    const waitForViewing = async (result: Rendered, id: string) => {
      await waitFor(() => expect(assetViewerManager.asset?.id).toBe(id));
      await waitFor(() => expect(result.getByLabelText('view_previous_asset')).toBeTruthy(), { timeout: 30_000 });
      await waitFor(() => expect(result.getByLabelText('view_next_asset')).toBeTruthy(), { timeout: 30_000 });
    };

    const trash = async (result: Rendered, expectedId: string) => {
      vi.mocked(navigate).mockClear();
      await fireEvent.click(result.getByLabelText('delete'));
      await expectNavigatedTo(expectedId);
    };

    it('CRITICAL: newest-first results, By date: opened from the grid, delete opens the older asset', async () => {
      const result = await renderGallery(AssetOrder.Desc, AssetOrder.Desc);
      await trash(result, older.id);
    });

    it('CRITICAL: newest-first results, By date: after ArrowRight (newer), delete opens the next newer asset', async () => {
      const result = await renderGallery(AssetOrder.Desc, AssetOrder.Desc);
      await press('ArrowRight', newer.id);
      await waitForViewing(result, newer.id);
      await trash(result, newest.id);
    });

    it('CRITICAL: newest-first results, Follow grid order: delete opens the next grid asset (upstream)', async () => {
      viewerArrowModeManager.mode = ViewerArrowMode.GridOrder;
      const result = await renderGallery(AssetOrder.Desc, AssetOrder.Desc);
      await press('ArrowLeft', newer.id); // grid previous
      await waitForViewing(result, newer.id);
      await trash(result, current.id); // upstream: next grid position
    });

    // fork: viewer delete fix - album search: the album page reloads its data on delete, which aborted
    // the viewer's move to the neighbour; the viewer stayed on the trashed asset with both arrows dead.
    it('CRITICAL: a navigation aborted by a page reload is retried and the viewer opens the neighbour', async () => {
      const result = await renderGallery(AssetOrder.Asc, AssetOrder.Asc);
      const settle = vi.mocked(navigate).getMockImplementation()!;
      vi.mocked(navigate).mockClear();
      vi.mocked(navigate).mockImplementationOnce(() => Promise.reject(new Error('navigation aborted')));
      await fireEvent.click(result.getByLabelText('delete'));
      await waitFor(() => expect(navigate).toHaveBeenCalledTimes(2));
      expect(vi.mocked(navigate).mock.calls.map(([change]) => change)).toEqual([
        { targetRoute: 'current', assetId: newer.id },
        { targetRoute: 'current', assetId: newer.id },
      ]);
      await waitForViewing(result, newer.id);
      vi.mocked(navigate).mockImplementation(settle);
      await press('ArrowRight', newest.id);
    });

    it('CRITICAL: the viewed asset left the list and the viewer did not move: both arrows still work', async () => {
      const result = await renderGallery(AssetOrder.Asc, AssetOrder.Asc);
      const settle = vi.mocked(navigate).getMockImplementation()!;
      // the move after the delete lands back on the trashed asset (what the aborted navigation left on screen)
      vi.mocked(navigate).mockImplementationOnce(() => Promise.resolve());
      await fireEvent.click(result.getByLabelText('delete'));
      await waitFor(() => expect(navigate).toHaveBeenCalled());
      expect(assetViewerManager.asset?.id).toBe(current.id);
      // the parent's results list (a $state array in the app) no longer holds the trashed asset
      await result.rerender({
        componentProps: {
          assets: [oldest, older, newer, newest],
          assetInteraction: new AssetMultiSelectManager(),
          viewport: { width: 1000, height: 800 },
          dateOrder: AssetOrder.Asc,
        },
      } as never);
      vi.mocked(navigate).mockImplementation(settle);
      await waitFor(() => expect(result.getByLabelText('view_next_asset')).toBeTruthy(), { timeout: 30_000 });
      await waitFor(() => expect(result.getByLabelText('view_previous_asset')).toBeTruthy(), { timeout: 30_000 });
      await press('ArrowRight', newer.id);
      await waitForViewing(result, newer.id);
      await press('ArrowLeft', older.id);
    });
  });
});
