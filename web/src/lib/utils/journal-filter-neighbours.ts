// fork: journal filter - where the viewer goes when the asset it shows is not in the (filtered) list any more.
// Switching the filter keeps the viewer on the current asset; the next arrow press moves to the nearest asset of the
// filtered list in that direction.
import { AssetOrder, type AssetResponseDto } from '@immich/sdk';
import type { TimelineManager } from '$lib/managers/timeline-manager/timeline-manager.svelte';
import type { TimelineAsset } from '$lib/managers/timeline-manager/types';
import { toTimelineAsset } from '$lib/utils/timeline-util';

type Dated = Pick<AssetResponseDto, 'localDateTime' | 'fileCreatedAt'>;

const timeOf = (asset: Dated) => {
  const local = Date.parse(asset.localDateTime);
  return { local: Number.isNaN(local) ? 0 : local, file: Date.parse(asset.fileCreatedAt) || 0 };
};

/** < 0: a is earlier than b, by capture date (local) then capture time */
const compareDated = (a: Dated, b: Dated) => {
  const ta = timeOf(a);
  const tb = timeOf(b);
  return ta.local === tb.local ? ta.file - tb.file : ta.local - tb.local;
};

/**
 * Grid neighbours (`next` = following list position) of `current`, which is not in the date-ordered `list`: the list
 * items it would sit between. A list without a date order (relevance-ranked search) has no such position.
 */
export const listNeighboursByDate = <T extends Dated>(
  list: T[],
  current: Dated,
  order: AssetOrder | undefined,
): { next: T | undefined; previous: T | undefined } => {
  if (order === undefined) {
    return { next: undefined, previous: undefined };
  }
  const follows = (item: T) =>
    order === AssetOrder.Asc ? compareDated(item, current) > 0 : compareDated(item, current) < 0;
  const index = list.findIndex((item) => follows(item));
  if (index === -1) {
    return { next: undefined, previous: list.at(-1) };
  }
  return { next: list[index], previous: index > 0 ? list[index - 1] : undefined };
};

const toDated = (asset: TimelineAsset): Dated => ({
  localDateTime: timelineDateToIso(asset.localDateTime),
  fileCreatedAt: timelineDateToIso(asset.fileCreatedAt),
});

const timelineDateToIso = (date: TimelineAsset['localDateTime']) =>
  new Date(
    Date.UTC(date.year, date.month - 1, date.day, date.hour, date.minute, date.second, date.millisecond),
  ).toISOString();

/**
 * Timeline grid neighbours of `current`, which is not in the (filtered) timeline: the closest timeline asset by date
 * and its neighbour on the other side.
 */
export const timelineNeighboursByDate = async (
  timelineManager: TimelineManager,
  current: AssetResponseDto,
): Promise<{ next?: TimelineAsset; previous?: TimelineAsset }> => {
  const closest = await timelineManager.getClosestAssetToDate(toTimelineAsset(current).localDateTime);
  if (!closest) {
    return {};
  }
  const closestIsEarlier = compareDated(toDated(closest), current) < 0;
  // newest first: the following grid position is earlier in time
  const closestFollows = timelineManager.getAssetOrder() === AssetOrder.Desc ? closestIsEarlier : !closestIsEarlier;
  return closestFollows
    ? { next: closest, previous: await timelineManager.getLaterAsset(closest) }
    : { previous: closest, next: await timelineManager.getEarlierAsset(closest) };
};
