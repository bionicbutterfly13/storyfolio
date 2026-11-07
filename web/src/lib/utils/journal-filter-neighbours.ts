// fork: journal filter - where the viewer goes when the asset it shows is not in the (filtered) list any more.
// Switching the filter keeps the viewer on the current asset; the next arrow press moves to the nearest asset of the
// filtered list in that direction.
import { AssetOrder, type AssetResponseDto } from '@immich/sdk';
import type { TimelineManager } from '$lib/managers/timeline-manager/timeline-manager.svelte';
import type { TimelineAsset } from '$lib/managers/timeline-manager/types';
import { toTimelineAsset } from '$lib/utils/timeline-util';

type Dated = Pick<AssetResponseDto, 'localDateTime' | 'fileCreatedAt'> & { originalFileName?: string };

const timeOf = (iso: string) => {
  const time = Date.parse(iso);
  return Number.isNaN(time) ? 0 : time;
};

/**
 * < 0: a comes before b in the timeline's own order: capture day (local date), then fileCreatedAt, then file name
 * (when both names are known), as the server sorts the timeline.
 */
export const compareDated = (a: Dated, b: Dated) => {
  const dayA = a.localDateTime.slice(0, 10);
  const dayB = b.localDateTime.slice(0, 10);
  if (dayA !== dayB) {
    return dayA < dayB ? -1 : 1;
  }
  const file = timeOf(a.fileCreatedAt) - timeOf(b.fileCreatedAt);
  if (file !== 0 || a.originalFileName === undefined || b.originalFileName === undefined) {
    return file;
  }
  return a.originalFileName < b.originalFileName ? -1 : a.originalFileName > b.originalFileName ? 1 : 0;
};

/**
 * Grid neighbours of an asset that dropped out of `list`, from the spot it held in the previous list (`ids`, at
 * `index`): the nearest earlier/later entries of that list which are still listed. Works for any list order
 * (relevance-ranked search included). `undefined` when the two lists share no asset.
 */
export const listNeighboursByPosition = <T extends { id: string }>(
  ids: readonly string[],
  index: number,
  list: readonly T[],
): { next: T | undefined; previous: T | undefined } | undefined => {
  const positions = new Map(list.map(({ id }, position) => [id, position]));
  for (let i = index + 1; i < ids.length; i++) {
    const position = positions.get(ids[i]);
    if (position !== undefined) {
      return { next: list[position], previous: position > 0 ? list[position - 1] : undefined };
    }
  }
  for (let i = index - 1; i >= 0; i--) {
    const position = positions.get(ids[i]);
    if (position !== undefined) {
      return { previous: list[position], next: list[position + 1] };
    }
  }
  return undefined;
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
  if (closest.id === current.id) {
    // it is listed after all: its plain grid neighbours
    return {
      next: await timelineManager.getEarlierAsset(closest),
      previous: await timelineManager.getLaterAsset(closest),
    };
  }
  const closestIsEarlier = compareDated(toDated(closest), current) < 0;
  // newest first: the following grid position is earlier in time
  const closestFollows = timelineManager.getAssetOrder() === AssetOrder.Desc ? closestIsEarlier : !closestIsEarlier;
  return closestFollows
    ? { next: closest, previous: await timelineManager.getLaterAsset(closest) }
    : { previous: closest, next: await timelineManager.getEarlierAsset(closest) };
};
