import { AssetOrder, AssetTypeEnum, AssetVisibility } from '@immich/sdk';
import { sdkMock } from '$lib/__mocks__/sdk.mock';
import { TimelineManager } from '$lib/managers/timeline-manager/timeline-manager.svelte';
import type { CommonJustifiedLayout } from '$lib/utils/layout-utils';
import { toTimelineAsset } from '$lib/utils/timeline-util';
import { assetFactory } from '@test-data/factories/asset-factory';
import {
  getAlbumGalleryAssets,
  getAlbumGalleryVisibleRange,
  hydrateAlbumGallery,
  loadAlbumGalleryAssets,
  sortAlbumGalleryAssets,
  synchronizeAlbumGalleryOrder,
} from './album-gallery';

const asset = (id: string, localDateTime: string, fileCreatedAt = localDateTime, originalFileName = `${id}.jpg`) =>
  assetFactory.build({ id, localDateTime, fileCreatedAt, originalFileName, type: AssetTypeEnum.Image });
const older = asset('older', '2024-01-01T09:00:00Z');
const newer = asset('newer', '2024-03-01T09:00:00Z');

it('sorts by local day, then UTC capture time, then original filename without mutating input', () => {
  const sameDayLate = asset('late-local', '2024-02-01T23:00:00Z', '2024-02-01T05:00:00Z');
  const sameDayEarly = asset('early-local', '2024-02-01T01:00:00Z', '2024-02-01T10:00:00Z');
  const tieA = asset('tie-a', '2024-02-02T10:00:00Z', '2024-02-02T10:00:00Z', 'a.jpg');
  const tieB = asset('tie-b', '2024-02-02T10:00:00Z', '2024-02-02T10:00:00Z', 'b.jpg');
  const source = [tieA, older, sameDayLate, newer, tieB, sameDayEarly];
  const snapshot = [...source];
  expect(sortAlbumGalleryAssets(source).map(({ id }) => id)).toEqual([
    'newer',
    'tie-b',
    'tie-a',
    'early-local',
    'late-local',
    'older',
  ]);
  expect(sortAlbumGalleryAssets(source, AssetOrder.Asc).map(({ id }) => id)).toEqual([
    'older',
    'late-local',
    'early-local',
    'tie-a',
    'tie-b',
    'newer',
  ]);
  expect(source).toEqual(snapshot);
});

it('returns an empty sorted copy for an empty album', () => {
  const source: (typeof older)[] = [];
  expect(sortAlbumGalleryAssets(source)).toEqual([]);
  expect(sortAlbumGalleryAssets(source)).not.toBe(source);
});

const geometry: Pick<CommonJustifiedLayout, 'getTop' | 'getHeight'> = {
  getTop: (index: number) => Math.floor(index / 2) * 100,
  getHeight: () => 100,
};

it('accounts for the album header while virtualizing the first and distant rows', () => {
  expect(getAlbumGalleryVisibleRange(geometry, 200, 0, 400, 500, 0)).toEqual({ start: 0, end: 0 });
  expect(getAlbumGalleryVisibleRange(geometry, 200, 500, 200, 500, 0)).toEqual({ start: 0, end: 6 });
  expect(getAlbumGalleryVisibleRange(geometry, 200, 5500, 200, 500, 0)).toEqual({ start: 98, end: 106 });
});

it('includes overscan and handles empty galleries and scrolling beyond their end', () => {
  expect(getAlbumGalleryVisibleRange(geometry, 0, 100, 400, 0)).toEqual({ start: 0, end: 0 });
  expect(getAlbumGalleryVisibleRange(geometry, 20, 10_000, 400, 0, 0)).toEqual({ start: 20, end: 20 });
  const range = getAlbumGalleryVisibleRange(geometry, 200, 5500, 200, 500, 200);
  expect(range).toEqual({ start: 94, end: 110 });
});

describe('native gallery timeline hydration', () => {
  let manager: TimelineManager;
  beforeEach(async () => {
    vi.resetAllMocks();
    manager = new TimelineManager();
    manager.bodySectionHeightOverride = 1000;
    sdkMock.getTimeBuckets.mockResolvedValue([
      { count: 1, timeBucket: '2024-03-01' },
      { count: 1, timeBucket: '2024-01-01' },
    ]);
    await manager.updateOptions({ albumId: 'album', order: AssetOrder.Desc });
    await manager.updateViewport({ width: 1000, height: 600 });
  });
  afterEach(() => manager.destroy());

  it('uses the gallery body height for total scrolling and disables calendar anchoring', () => {
    manager.topSectionHeight = 300;
    expect(manager.totalViewerHeight).toBe(1360);
    expect(manager.maxScroll).toBe(760);
    manager.updateViewportProximities();
    expect(manager.viewportTopMonthIntersection).toBeUndefined();
    expect(sdkMock.getTimeBucket).not.toHaveBeenCalled();
  });

  it('hydrates native state while the viewer hides the grid and its viewport is empty', async () => {
    manager.viewportWidth = 0;
    manager.viewportHeight = 0;
    await expect(hydrateAlbumGallery(manager, [older, newer], () => true)).resolves.toBe(true);
    expect(getAlbumGalleryAssets(manager, [older, newer]).map(({ id }) => id)).toEqual(['newer', 'older']);
  });

  it('hydrates all DTOs into native state without duplicate bucket requests', async () => {
    expect(await hydrateAlbumGallery(manager, [older, newer], () => true)).toBe(true);
    expect(manager.assetCount).toBe(2);
    expect(manager.months.every((month) => month.isLoaded)).toBe(true);
    expect(getAlbumGalleryAssets(manager, [older, newer]).map(({ id }) => id)).toEqual(['newer', 'older']);
    expect(sdkMock.getTimeBucket).not.toHaveBeenCalled();
    expect((await manager.getEarlierAsset({ id: newer.id }))?.id).toBe(older.id);
  });

  it('reflects native remove, undo-upsert and asset updates in gallery state', async () => {
    await hydrateAlbumGallery(manager, [older, newer], () => true);
    manager.removeAssets([newer.id]);
    expect(getAlbumGalleryAssets(manager, [older, newer]).map(({ id }) => id)).toEqual(['older']);
    manager.upsertAssets([toTimelineAsset(newer)]);
    manager.update([newer.id], (asset) => {
      asset.isFavorite = true;
    });
    expect(getAlbumGalleryAssets(manager, [older, newer])[0]).toMatchObject({ id: newer.id, isFavorite: true });
  });

  it('removes obsolete assets when an album response refreshes', async () => {
    await hydrateAlbumGallery(manager, [older, newer], () => true);
    await hydrateAlbumGallery(manager, [older], () => true);
    expect(manager.assetCount).toBe(1);
    expect(manager.months.flatMap((month) => month.getAssets()).map(({ id }) => id)).toEqual(['older']);
  });

  it('abandons obsolete hydration before changing native state', async () => {
    expect(await hydrateAlbumGallery(manager, [older, newer], () => false)).toBe(false);
    expect(manager.months.flatMap((month) => month.getAssets())).toEqual([]);
  });

  it('keeps native navigation in ascending gallery order after a new month and filename ties', async () => {
    await manager.updateOptions({ albumId: 'album', order: AssetOrder.Asc });
    const tieB = asset('tie-b', newer.localDateTime, newer.fileCreatedAt, 'b.jpg');
    const tieA = asset('tie-a', newer.localDateTime, newer.fileCreatedAt, 'a.jpg');
    const newest = asset('newest', '2024-04-01T09:00:00Z');
    const source = [older, tieB, tieA, newest];
    await hydrateAlbumGallery(manager, source, () => true);
    const ordered = getAlbumGalleryAssets(manager, source);
    synchronizeAlbumGalleryOrder(manager, ordered);
    expect(ordered.map(({ id }) => id)).toEqual(['older', 'tie-a', 'tie-b', 'newest']);
    expect((await manager.getEarlierAsset({ id: older.id }))?.id).toBe('tie-a');
    expect((await manager.getEarlierAsset({ id: tieA.id }))?.id).toBe('tie-b');
    expect((await manager.getEarlierAsset({ id: tieB.id }))?.id).toBe('newest');
  });

  it('restores normal calendar height and proximity behavior when the override is removed', async () => {
    await hydrateAlbumGallery(manager, [older, newer], () => true);
    manager.bodySectionHeightOverride = undefined;
    manager.refreshLayout();
    expect(manager.bodySectionHeight).toBe(manager.months.reduce((sum, month) => sum + month.height, 0));
    expect(manager.viewportTopMonthIntersection).toBeDefined();
  });
});

describe('read-only album gallery pagination', () => {
  const timeline = assetFactory.build({ id: 'timeline', visibility: AssetVisibility.Timeline });
  const archive = assetFactory.build({ id: 'archive', visibility: AssetVisibility.Archive });
  const response = (items: (typeof timeline)[], nextPage: string | null = null) =>
    ({ assets: { items, nextPage } }) as never;
  beforeEach(() => {
    vi.resetAllMocks();
    sdkMock.getTimeBuckets.mockResolvedValue([{ count: 2, timeBucket: '2024-01-01' }]);
    sdkMock.searchAssets.mockImplementation(async ({ metadataSearchDto }) =>
      response(metadataSearchDto.visibility === AssetVisibility.Timeline ? [timeline] : [archive]),
    );
  });

  it('uses album-scoped read APIs with cancellation and matching visibility/stack defaults', async () => {
    const signal = new AbortController().signal;
    expect(
      (await loadAlbumGalleryAssets('album', { key: 'share-key', slug: 'share-slug' }, signal)).map(({ id }) => id),
    ).toEqual(['timeline', 'archive']);
    expect(sdkMock.getTimeBuckets).toHaveBeenCalledWith(
      { albumId: 'album', key: 'share-key', slug: 'share-slug' },
      { signal },
    );
    for (const [request, options] of sdkMock.searchAssets.mock.calls) {
      expect(request).toMatchObject({
        key: 'share-key',
        slug: 'share-slug',
        metadataSearchDto: { albumIds: ['album'], size: 1000, withExif: true },
      });
      expect(request.metadataSearchDto).not.toHaveProperty('withStacked');
      expect(options).toEqual({ signal });
    }
    expect(sdkMock.searchAssets.mock.calls.map(([request]) => request.metadataSearchDto.visibility)).toEqual([
      AssetVisibility.Timeline,
      AssetVisibility.Archive,
    ]);
  });

  it('collects subsequent pages without dropping or duplicating assets', async () => {
    const third = assetFactory.build({ id: 'third', visibility: AssetVisibility.Timeline });
    sdkMock.getTimeBuckets.mockResolvedValue([{ count: 3, timeBucket: '2024-01-01' }]);
    sdkMock.searchAssets.mockImplementation(async ({ metadataSearchDto }) => {
      if (metadataSearchDto.visibility === AssetVisibility.Archive) {
        return response([archive]);
      }
      return metadataSearchDto.page === 1 ? response([timeline], '2') : response([third]);
    });
    expect((await loadAlbumGalleryAssets('album', {}, new AbortController().signal)).map(({ id }) => id)).toEqual([
      'timeline',
      'third',
      'archive',
    ]);
    expect(sdkMock.searchAssets.mock.calls.map(([request]) => request.metadataSearchDto.page)).toEqual([1, 2, 1]);
  });

  it.each(['1', 'invalid', '-1'])('rejects repeated or invalid next-page tokens %s', async (nextPage) => {
    sdkMock.searchAssets.mockResolvedValue(response([timeline], nextPage));
    await expect(loadAlbumGalleryAssets('album', {}, new AbortController().signal)).rejects.toThrow(
      'pagination did not advance',
    );
  });

  it('rejects a continuing page with no new IDs', async () => {
    sdkMock.searchAssets.mockImplementation(async ({ metadataSearchDto }) =>
      response([timeline], String(metadataSearchDto.page! + 1)),
    );
    await expect(loadAlbumGalleryAssets('album', {}, new AbortController().signal)).rejects.toThrow(
      'pagination did not advance',
    );
    expect(sdkMock.searchAssets).toHaveBeenCalledTimes(2);
  });

  it('rejects membership differences from the native calendar count', async () => {
    sdkMock.getTimeBuckets.mockResolvedValue([{ count: 3, timeBucket: '2024-01-01' }]);
    await expect(loadAlbumGalleryAssets('album', {}, new AbortController().signal)).rejects.toThrow(
      'membership differs',
    );
  });

  it('does not fetch when canceled before starting', async () => {
    const controller = new AbortController();
    controller.abort();
    await expect(loadAlbumGalleryAssets('album', {}, controller.signal)).rejects.toMatchObject({ name: 'AbortError' });
    expect(sdkMock.getTimeBuckets).not.toHaveBeenCalled();
  });

  it('stops before another page when canceled during a response', async () => {
    const controller = new AbortController();
    sdkMock.searchAssets.mockImplementation(async () => {
      controller.abort();
      return response([timeline], '2');
    });
    await expect(loadAlbumGalleryAssets('album', {}, controller.signal)).rejects.toMatchObject({ name: 'AbortError' });
    expect(sdkMock.searchAssets).toHaveBeenCalledTimes(1);
  });
});

it.each([AssetOrder.Asc, AssetOrder.Desc])(
  'puts videos first with date order %s within each type without mutating input',
  (order) => {
    const videoOld = { ...older, id: 'video-old', type: AssetTypeEnum.Video };
    const videoNew = { ...newer, id: 'video-new', type: AssetTypeEnum.Video };
    const missing = { ...older, id: 'missing', type: undefined };
    const source = [newer, videoOld, missing, older, videoNew];
    const snapshot = [...source];
    const sorted = sortAlbumGalleryAssets(source, order);
    expect(sorted.slice(0, 2).map(({ id }) => id)).toEqual(
      order === AssetOrder.Asc ? ['video-old', 'video-new'] : ['video-new', 'video-old'],
    );
    expect(sorted.slice(2).every(({ type }) => type !== AssetTypeEnum.Video)).toBe(true);
    expect(sorted.findIndex(({ id }) => id === newer.id) < sorted.findIndex(({ id }) => id === older.id)).toBe(
      order === AssetOrder.Desc,
    );
    expect(source).toEqual(snapshot);
  },
);

it.each([AssetOrder.Asc, AssetOrder.Desc])(
  'keeps flat viewer/keyboard navigation across the video-photo boundary in %s',
  async (order) => {
    const manager = new TimelineManager();
    manager.bodySectionHeightOverride = 1000;
    sdkMock.getTimeBuckets.mockResolvedValue([
      { count: 2, timeBucket: '2024-03-01' },
      { count: 2, timeBucket: '2024-01-01' },
    ]);
    await manager.updateOptions({ albumId: 'album', order });
    await manager.updateViewport({ width: 1000, height: 600 });
    const videoOld = { ...older, id: 'video-old', type: AssetTypeEnum.Video };
    const videoNew = { ...newer, id: 'video-new', type: AssetTypeEnum.Video };
    const source = [older, videoNew, newer, videoOld];
    await hydrateAlbumGallery(manager, source, () => true);
    const nativeOrder = manager.months.flatMap((month) => month.getAssets()).map(({ id }) => id);
    const ordered = getAlbumGalleryAssets(manager, source);
    synchronizeAlbumGalleryOrder(manager, ordered);
    const expected =
      order === AssetOrder.Asc
        ? ['video-old', 'video-new', 'older', 'newer']
        : ['video-new', 'video-old', 'newer', 'older'];
    expect(ordered.map(({ id }) => id)).toEqual(expected);
    expect(manager.months.flatMap((month) => month.getAssets()).map(({ id }) => id)).toEqual(nativeOrder);
    expect(manager.getFirstAsset()?.id).toBe(expected[0]);
    for (let i = 0; i < expected.length; i++) {
      expect((await manager.getEarlierAsset({ id: expected[i] }))?.id).toBe(expected[i + 1]);
      expect((await manager.getLaterAsset({ id: expected[i] }))?.id).toBe(expected[i - 1]);
    }
    manager.removeAssets([expected[1]]);
    synchronizeAlbumGalleryOrder(manager, getAlbumGalleryAssets(manager, source));
    expect((await manager.getEarlierAsset({ id: expected[0] }))?.id).toBe(expected[2]);
    manager.upsertAssets([toTimelineAsset(source.find(({ id }) => id === expected[1])!)]);
    synchronizeAlbumGalleryOrder(manager, getAlbumGalleryAssets(manager, source));
    expect((await manager.getEarlierAsset({ id: expected[0] }))?.id).toBe(expected[1]);
    manager.assetOrderOverride = undefined;
    expect(manager.getFirstAsset()).toBe(manager.months[0]?.getFirstAsset());
    manager.destroy();
  },
);

it('keeps chronological filename ties in native calendar buckets while gallery puts videos first', async () => {
  const manager = new TimelineManager();
  manager.bodySectionHeightOverride = 1000;
  sdkMock.getTimeBuckets.mockResolvedValue([{ count: 2, timeBucket: '2024-01-01' }]);
  await manager.updateOptions({ albumId: 'album' });
  const photo = { ...older, id: 'photo-tie', originalFileName: 'z.jpg' };
  const video = { ...older, id: 'video-tie', originalFileName: 'a.mp4', type: AssetTypeEnum.Video };
  await hydrateAlbumGallery(manager, [video, photo], () => true);
  expect(manager.months.flatMap((month) => month.getAssets()).map(({ id }) => id)).toEqual(['photo-tie', 'video-tie']);
  expect(getAlbumGalleryAssets(manager, [video, photo]).map(({ id }) => id)).toEqual(['video-tie', 'photo-tie']);
  manager.destroy();
});
