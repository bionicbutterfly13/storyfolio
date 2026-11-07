import {
  AssetOrder,
  AssetTypeEnum,
  AssetVisibility,
  getTimeBuckets,
  searchAssets,
  type AssetResponseDto,
  type JournalFilter,
} from '@immich/sdk';
import { DateTime } from 'luxon';
import type { TimelineManager } from '$lib/managers/timeline-manager/timeline-manager.svelte';
import type { TimelineAsset } from '$lib/managers/timeline-manager/types';
import type { CommonJustifiedLayout } from '$lib/utils/layout-utils';
import { toTimelineAsset, type TimelineDateTime } from '$lib/utils/timeline-util';

type OrderingAsset = {
  id: string;
  localDateTime: string | TimelineDateTime;
  fileCreatedAt: string | TimelineDateTime;
  originalFileName: string;
  type?: AssetTypeEnum;
  isVideo?: boolean;
};

const dateTime = (value: string | TimelineDateTime) =>
  typeof value === 'string' ? DateTime.fromISO(value, { zone: 'UTC' }) : DateTime.fromObject(value, { zone: 'UTC' });

// Videos first; within each type match the album local date, capture time and filename order.
export const sortAlbumGalleryAssets = <T extends OrderingAsset>(
  assets: readonly T[],
  order = AssetOrder.Desc,
  videosFirst = true,
): T[] => {
  const direction = order === AssetOrder.Asc ? 1 : -1;
  const keyed = assets.map((asset) => ({
    asset,
    day: dateTime(asset.localDateTime).startOf('day').toMillis(),
    captured: dateTime(asset.fileCreatedAt).toMillis(),
  }));
  keyed.sort((a, b) => {
    const nameOrder =
      a.asset.originalFileName < b.asset.originalFileName
        ? -1
        : a.asset.originalFileName > b.asset.originalFileName
          ? 1
          : 0;
    const videoOrder =
      Number(b.asset.isVideo ?? b.asset.type === AssetTypeEnum.Video) -
      Number(a.asset.isVideo ?? a.asset.type === AssetTypeEnum.Video);
    return (videosFirst ? videoOrder : 0) || direction * (a.day - b.day || a.captured - b.captured || nameOrder);
  });
  return keyed.map(({ asset }) => asset);
};

export const getAlbumGalleryAssets = (
  manager: TimelineManager,
  source: AssetResponseDto[],
): (TimelineAsset & { originalFileName: string })[] => {
  const names = new Map(source.map((asset) => [asset.id, asset.originalFileName]));
  return sortAlbumGalleryAssets(
    manager.months.flatMap((month) =>
      month
        .getAssets()
        .filter((asset) => names.has(asset.id))
        .map((asset) => ({ ...asset, originalFileName: names.get(asset.id)! })),
    ),
    manager.getAssetOrder(),
  );
};

// Hydrate native state once per album response so every native action operates on the same assets the gallery renders.
export const hydrateAlbumGallery = async (
  manager: TimelineManager,
  source: AssetResponseDto[],
  canApply: () => boolean,
): Promise<boolean> => {
  await Promise.all(
    manager.months.filter((month) => month.loader?.loading).map((month) => month.loader!.waitUntilCompletion()),
  );
  if (!canApply()) {
    return false;
  }
  const ids = new Set(source.map(({ id }) => id));
  const removedIds = manager.months.flatMap((month) =>
    month
      .getAssets()
      .filter((asset) => !ids.has(asset.id))
      .map(({ id }) => id),
  );
  manager.removeAssets(removedIds);
  manager.upsertAssets(sortAlbumGalleryAssets(source, manager.getAssetOrder(), false).map(toTimelineAsset));
  // All DTOs are already present. Complete the existing bucket loaders without fetching duplicate data.
  await Promise.all(manager.months.map((month) => month.loader?.execute(async () => {}, false)));
  if (!canApply()) {
    return false;
  }
  manager.refreshLayout();
  return true;
};

// Share the flat gallery sequence with native viewer and keyboard navigation without changing calendar buckets.
export const synchronizeAlbumGalleryOrder = (manager: TimelineManager, ordered: TimelineAsset[]) => {
  manager.assetOrderOverride = ordered;
};

// Row tops/bottoms are monotonic in a justified layout, so virtualization needs only two binary searches.
export const getAlbumGalleryVisibleRange = (
  layout: Pick<CommonJustifiedLayout, 'getTop' | 'getHeight'>,
  count: number,
  scrollTop: number,
  viewportHeight: number,
  headerHeight: number,
  overscan = 500,
) => {
  const top = scrollTop - headerHeight - overscan;
  const bottom = scrollTop + viewportHeight - headerHeight + overscan;
  let low = 0;
  let high = count;
  while (low < high) {
    const middle = Math.floor((low + high) / 2);
    if (layout.getTop(middle) + layout.getHeight(middle) < top) {
      low = middle + 1;
    } else {
      high = middle;
    }
  }
  const start = low;
  high = count;
  while (low < high) {
    const middle = Math.floor((low + high) / 2);
    if (layout.getTop(middle) <= bottom) {
      low = middle + 1;
    } else {
      high = middle;
    }
  }
  return { start, end: low };
};

// Use the same album scope, visibility and stack inclusion as native calendar buckets.
export const loadAlbumGalleryAssets = async (
  albumId: string,
  auth: { key?: string; slug?: string },
  signal: AbortSignal,
  journal?: JournalFilter, // fork: journal filter - the filter of the album's (filtered) timeline; none for All
): Promise<AssetResponseDto[]> => {
  signal.throwIfAborted();
  const journalParam = journal ? { journal } : {};
  const buckets = await getTimeBuckets({ ...auth, albumId, ...journalParam }, { signal });
  const expectedCount = buckets.reduce((sum, bucket) => sum + bucket.count, 0);
  const assets = new Map<string, AssetResponseDto>();
  const maxPages = Math.ceil(expectedCount / 1000) + 1;
  // Explicit partitions exclude hidden/locked photos even in an elevated session.
  // Leave withStacked unset: native album calendar includes all stacked album members.
  for (const visibility of [AssetVisibility.Timeline, AssetVisibility.Archive]) {
    let page = 1;
    const seenPages = new Set<number>();
    for (;;) {
      signal.throwIfAborted();
      if (seenPages.has(page) || seenPages.size >= maxPages) {
        throw new Error('Album gallery pagination did not advance');
      }
      seenPages.add(page);
      const result = await searchAssets(
        {
          ...auth,
          metadataSearchDto: { albumIds: [albumId], visibility, page, size: 1000, withExif: true, ...journalParam },
        },
        { signal },
      );
      signal.throwIfAborted();
      const previousSize = assets.size;
      for (const asset of result.assets.items) {
        if (asset.visibility === visibility && !asset.isTrashed) {
          assets.set(asset.id, asset);
        }
      }
      if (assets.size > expectedCount) {
        throw new Error('Album gallery membership differs from the calendar');
      }
      if (!result.assets.nextPage) {
        break;
      }
      const nextPage = Number(result.assets.nextPage);
      if (assets.size === previousSize || !Number.isSafeInteger(nextPage) || nextPage <= page) {
        throw new Error('Album gallery pagination did not advance');
      }
      page = nextPage;
    }
  }
  if (assets.size !== expectedCount) {
    throw new Error('Album gallery membership differs from the calendar');
  }
  return [...assets.values()];
};
