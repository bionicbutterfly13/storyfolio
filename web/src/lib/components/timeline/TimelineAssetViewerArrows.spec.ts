// fork: chrono arrows - the timeline viewer's ‹ / › follow the date, or the grid when chosen.
import { AssetOrder, AssetTypeEnum, getTimeBucket, getTimeBuckets, type AssetResponseDto } from '@immich/sdk';
import { fireEvent, waitFor } from '@testing-library/svelte';
import { getAnimateMock } from '$lib/__mocks__/animate.mock';
import { getResizeObserverMock } from '$lib/__mocks__/resize-observer.mock';
import { preloadManager } from '$lib/components/asset-viewer/PreloadManager.svelte';
import { assetCacheManager } from '$lib/managers/AssetCacheManager.svelte';
import { assetViewerManager } from '$lib/managers/asset-viewer-manager.svelte';
import { authManager } from '$lib/managers/auth-manager.svelte';
import { TimelineManager } from '$lib/managers/timeline-manager/timeline-manager.svelte';
import { ViewerArrowMode, viewerArrowModeManager } from '$lib/managers/viewer-arrow-mode-manager.svelte';
import { SlideshowState, slideshowStore } from '$lib/stores/slideshow.store';
import { navigate } from '$lib/utils/navigation';
import { toTimelineAsset } from '$lib/utils/timeline-util';
import { renderWithTooltips } from '$tests/helpers';
import { assetFactory, toResponseDto } from '@test-data/factories/asset-factory';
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
  return {
    ...sdk,
    getSequenceNeighbours: vi.fn().mockResolvedValue({}),
    deleteAssets: vi.fn().mockResolvedValue(undefined),
    getTimeBuckets: vi.fn(),
    getTimeBucket: vi.fn(),
  };
});

// Rendering the full viewer can exceed Vitest's default timeout on this machine.
vi.setConfig({ testTimeout: 60_000 });

describe('TimelineAssetViewer arrows (fork: chrono arrows)', () => {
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
  const byId = new Map<string, AssetResponseDto>(
    [oldest, older, current, newer, newest].map((asset) => [asset.id, asset]),
  );

  /**
   * Timeline manager stub over a list in grid order: getEarlierAsset = next grid position, getLaterAsset = previous
   * grid position (as the real manager), removeAssets drops from the list.
   */
  const timelineFor = (order: AssetOrder) => {
    const ascending = [oldest, older, current, newer, newest];
    const grid = order === AssetOrder.Desc ? [...ascending].reverse() : ascending;
    const indexOf = (asset: { id: string }) => grid.findIndex(({ id }) => id === asset.id);
    const gridAt = (index: number) => (index >= 0 && index < grid.length ? toTimelineAsset(grid[index]) : undefined);
    return {
      getAssetOrder: () => order,
      getEarlierAsset: vi.fn((asset: { id: string }) => Promise.resolve(gridAt(indexOf(asset) + 1))),
      getLaterAsset: vi.fn((asset: { id: string }) => Promise.resolve(gridAt(indexOf(asset) - 1))),
      getRandomAsset: vi.fn(),
      upsertAssets: vi.fn(),
      removeAssets: vi.fn((ids: string[]) => {
        for (const id of ids) {
          const index = indexOf({ id });
          if (index !== -1) {
            grid.splice(index, 1);
          }
        }
      }),
    };
  };

  /** The route sets the viewer asset after navigation; mimic it so the viewer really moves. */
  const followNavigation = () =>
    vi.mocked(navigate).mockImplementation(({ assetId }: { assetId?: string | null }) => {
      const asset = assetId ? byId.get(assetId) : undefined;
      if (asset) {
        assetViewerManager.setAsset(asset);
      }
      return Promise.resolve();
    });

  const expectNavigatedTo = async (expectedId: string) => {
    await waitFor(() => expect(navigate).toHaveBeenCalledWith({ targetRoute: 'current', assetId: expectedId }));
    expect(navigate).toHaveBeenCalledOnce();
  };

  const press = async (key: string, expectedId: string) => {
    vi.mocked(navigate).mockClear();
    await fireEvent.keyDown(document, { key });
    await expectNavigatedTo(expectedId);
  };

  const renderViewer = async (order: AssetOrder, timelineManager: unknown = timelineFor(order)) => {
    assetViewerManager.setAsset(current);
    const result = renderWithTooltips(TimelineAssetViewer, {
      timelineManager: timelineManager as never,
      invisible: false,
    });
    await waitFor(() => expect(result.getByLabelText('view_previous_asset')).toBeTruthy(), { timeout: 30_000 });
    await waitFor(() => expect(result.getByLabelText('view_next_asset')).toBeTruthy(), { timeout: 30_000 });
    return result;
  };

  type Rendered = Awaited<ReturnType<typeof renderViewer>>;

  /** Wait until the viewer shows `asset` with both neighbours loaded (‹ and › present). */
  const waitForViewing = async (result: Rendered, asset: AssetResponseDto) => {
    await waitFor(() => expect(assetViewerManager.asset?.id).toBe(asset.id));
    await waitFor(() => expect(result.getByLabelText('view_previous_asset')).toBeTruthy(), { timeout: 30_000 });
    await waitFor(() => expect(result.getByLabelText('view_next_asset')).toBeTruthy(), { timeout: 30_000 });
  };

  const trash = async (result: Rendered, expectedId: string) => {
    vi.mocked(navigate).mockClear();
    await fireEvent.click(result.getByLabelText('delete'));
    await expectNavigatedTo(expectedId);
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
    vi.mocked(navigate).mockReset();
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

  it('CRITICAL: main timeline (newest first), By date: the on-screen ‹ button opens the older asset, › the newer', async () => {
    const result = await renderViewer(AssetOrder.Desc);
    vi.mocked(navigate).mockClear();
    await fireEvent.click(result.getByLabelText('view_previous_asset'));
    await expectNavigatedTo(older.id);
    vi.mocked(navigate).mockClear();
    await fireEvent.click(result.getByLabelText('view_next_asset'));
    await expectNavigatedTo(newer.id);
  });

  it("CRITICAL: main timeline (newest first), By date: 'a' goes to the older asset, 'd' to the newer", async () => {
    await renderViewer(AssetOrder.Desc);
    await press('a', older.id);
    await press('d', newer.id);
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

  it.each([ViewerArrowMode.ByDate, ViewerArrowMode.GridOrder])(
    'oldest-first timeline with a real TimelineManager is unchanged in %s mode (ArrowRight = later)',
    async (mode) => {
      viewerArrowModeManager.mode = mode;
      const bucket = '2024-01-01T00:00:00.000Z';
      const [first, middle, last] = [
        at('2024-01-05T10:00:00.000Z'),
        at('2024-01-10T10:00:00.000Z'),
        at('2024-01-20T10:00:00.000Z'),
      ];
      for (const asset of [first, middle, last]) {
        byId.set(asset.id, asset);
      }
      vi.mocked(getTimeBuckets).mockResolvedValue([{ count: 3, timeBucket: bucket }]);
      vi.mocked(getTimeBucket).mockResolvedValue(
        toResponseDto(...[first, middle, last].map((asset) => toTimelineAsset(asset))),
      );
      const timelineManager = new TimelineManager();
      await timelineManager.updateOptions({ order: AssetOrder.Asc });
      await timelineManager.updateViewport({ width: 1588, height: 1000 });
      await timelineManager.loadTimelineMonth({ year: 2024, month: 1 });
      expect(timelineManager.getAssetOrder()).toBe(AssetOrder.Asc);

      assetViewerManager.setAsset(middle);
      const result = renderWithTooltips(TimelineAssetViewer, { timelineManager, invisible: false });
      await waitFor(() => expect(result.getByLabelText('view_previous_asset')).toBeTruthy(), { timeout: 30_000 });
      await waitFor(() => expect(result.getByLabelText('view_next_asset')).toBeTruthy(), { timeout: 30_000 });
      await press('ArrowRight', last.id);
      await press('ArrowLeft', first.id);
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

  it('a mode toggle re-orients the arrows at once, without refetching the neighbours', async () => {
    const timelineManager = timelineFor(AssetOrder.Desc);
    await renderViewer(AssetOrder.Desc, timelineManager);
    const fetches = timelineManager.getEarlierAsset.mock.calls.length;
    viewerArrowModeManager.toggle();
    vi.mocked(navigate).mockClear();
    // no await between the toggle and the key: the cursor must already follow the new mode
    await fireEvent.keyDown(document, { key: 'ArrowLeft' });
    await expectNavigatedTo(newer.id);
    expect(timelineManager.getEarlierAsset.mock.calls.length).toBe(fetches);
  });

  it("a slow neighbour load for an earlier asset can't overwrite the current asset's arrows", async () => {
    const timelineManager = timelineFor(AssetOrder.Desc);
    let releaseSlow: () => void = () => {};
    const slow = new Promise<void>((resolve) => (releaseSlow = resolve));
    const fast = timelineManager.getEarlierAsset.getMockImplementation()!;
    timelineManager.getEarlierAsset.mockImplementation(async (asset: { id: string }) => {
      if (asset.id === current.id) {
        await slow;
      }
      return fast(asset);
    });
    assetViewerManager.setAsset(current);
    const result = renderWithTooltips(TimelineAssetViewer, {
      timelineManager: timelineManager as never,
      invisible: false,
    });
    // the user moves on to `newer` before `current`'s neighbours arrive
    await waitFor(() => expect(timelineManager.getEarlierAsset).toHaveBeenCalled(), { timeout: 30_000 });
    assetViewerManager.setAsset(newer);
    await waitFor(() => expect(result.getByLabelText('view_previous_asset')).toBeTruthy(), { timeout: 30_000 });
    await waitFor(() => expect(result.getByLabelText('view_next_asset')).toBeTruthy(), { timeout: 30_000 });
    releaseSlow();
    await new Promise((resolve) => setTimeout(resolve, 50));
    // By date on `newer`: ‹ = current (earlier), › = newest (later); a stale write would make ‹ = older
    await press('ArrowLeft', current.id);
    await press('ArrowRight', newest.id);
  });

  it('preloads the arrow neighbours once they arrive and again after a mode toggle (same asset)', async () => {
    const spy = vi.spyOn(preloadManager, 'initializePreloads');
    await renderViewer(AssetOrder.Desc);
    await waitFor(() =>
      expect(spy).toHaveBeenCalledWith(
        expect.objectContaining({ nextAsset: expect.objectContaining({ id: newer.id }) }),
        undefined,
      ),
    );
    viewerArrowModeManager.toggle();
    await waitFor(() =>
      expect(spy).toHaveBeenLastCalledWith(
        expect.objectContaining({ nextAsset: expect.objectContaining({ id: older.id }) }),
        undefined,
      ),
    );
    spy.mockRestore();
  });

  describe('after removing the viewed asset', () => {
    beforeEach(() => followNavigation());

    it('CRITICAL: newest first, By date: opened from the grid, delete opens the older asset', async () => {
      const result = await renderViewer(AssetOrder.Desc);
      await trash(result, older.id);
    });

    it('CRITICAL: newest first, By date: after ArrowRight (newer), delete opens the next newer asset', async () => {
      const result = await renderViewer(AssetOrder.Desc);
      await press('ArrowRight', newer.id);
      await waitForViewing(result, newer);
      await trash(result, newest.id);
    });

    it('newest first, By date: after ArrowLeft (older), delete keeps going older', async () => {
      const result = await renderViewer(AssetOrder.Desc);
      await press('ArrowLeft', older.id);
      await waitForViewing(result, older);
      await trash(result, oldest.id);
    });

    it('CRITICAL: newest first, Follow grid order: delete opens the next grid asset (upstream), whatever the last arrow', async () => {
      viewerArrowModeManager.mode = ViewerArrowMode.GridOrder;
      const result = await renderViewer(AssetOrder.Desc);
      await press('ArrowLeft', newer.id); // grid previous
      await waitForViewing(result, newer);
      await trash(result, current.id); // upstream: next grid position
    });

    it('newest first, Follow grid order: opened from the grid, delete opens the next grid asset (older)', async () => {
      viewerArrowModeManager.mode = ViewerArrowMode.GridOrder;
      const result = await renderViewer(AssetOrder.Desc);
      await trash(result, older.id);
    });
  });

  describe('slideshow', () => {
    afterEach(() => {
      slideshowStore.slideshowDelay.set(5);
    });

    it('newest first, By date: the slideshow bar ‹ / › follow the date', async () => {
      const result = await renderViewer(AssetOrder.Desc);
      slideshowStore.slideshowDelay.set(600); // playing, but no automatic advance during the test
      slideshowStore.slideshowState.set(SlideshowState.PlaySlideshow);
      await waitFor(() => expect(result.getByLabelText('next')).toBeTruthy(), { timeout: 30_000 });
      vi.mocked(navigate).mockClear();
      await fireEvent.click(result.getByLabelText('previous'));
      await expectNavigatedTo(older.id);
      vi.mocked(navigate).mockClear();
      await fireEvent.click(result.getByLabelText('next'));
      await expectNavigatedTo(newer.id);
    });

    it('newest first, By date: automatic advance keeps grid order (next grid = older)', async () => {
      await renderViewer(AssetOrder.Desc);
      slideshowStore.slideshowDelay.set(0.05);
      vi.mocked(navigate).mockClear();
      slideshowStore.slideshowState.set(SlideshowState.PlaySlideshow);
      await waitFor(() => expect(navigate).toHaveBeenCalled(), { timeout: 10_000 });
      expect(navigate).toHaveBeenCalledWith({ targetRoute: 'current', assetId: older.id });
    });
  });
});
