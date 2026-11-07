// fork: sequence navigation — Command-click on the viewer's ‹ › buttons jumps to the
// asset's neighbour in the main timeline order instead of the current result set.
import {
  AssetOrder,
  AssetVisibility,
  searchAssets,
  SearchOrderField,
  type AssetResponseDto,
  type SearchFilter,
} from '@immich/sdk';

export type SequenceDirection = 'next' | 'previous';

type SequenceAsset = Pick<AssetResponseDto, 'id' | 'fileCreatedAt'>;

const PAGE_SIZE = 25;
const MAX_PAGES = 20;

/** Only Command-click (metaKey) triggers sequence navigation; Ctrl-click keeps its default behaviour. */
export const isSequenceClick = (event: MouseEvent) => event.metaKey;

const toMs = (value: string) => new Date(value).getTime();

/**
 * Sequence = timeline order: `fileCreatedAt` ("taken at") with `id` as tie-break, the order the
 * metadata search applies server-side (`orderBy fileCreatedAt, id`). Only non-trashed timeline-visibility
 * assets of the user (and partners shown in the timeline) are candidates, so archived, hidden and locked
 * assets are skipped like the timeline skips them.
 *
 * The API returns timestamps at millisecond precision while the DB stores microseconds, so the window
 * starts at the current asset's millisecond and the neighbour is the item that follows the current asset
 * in the server's own ordering. Everything ranked before the current asset must share its millisecond;
 * seeing a different millisecond first means the asset is outside the search scope (no neighbour).
 */
export const getSequenceNeighbour = async (
  asset: SequenceAsset,
  direction: SequenceDirection,
): Promise<AssetResponseDto | undefined> => {
  const ms = toMs(asset.fileCreatedAt);
  if (Number.isNaN(ms)) {
    return;
  }

  const isNext = direction === 'next';
  const takenAt = isNext ? { gte: new Date(ms).toISOString() } : { lt: new Date(ms + 1).toISOString() };
  const filter: SearchFilter = {
    takenAt,
    visibility: { eq: AssetVisibility.Timeline },
    trashedAt: { eq: null },
  };

  let cursor: string | undefined;
  let foundCurrent = false;
  for (let page = 0; page < MAX_PAGES; page++) {
    const { assets } = await searchAssets({
      metadataSearchDto: {
        filter,
        orderBy: { field: SearchOrderField.FileCreatedAt, direction: isNext ? AssetOrder.Asc : AssetOrder.Desc },
        size: PAGE_SIZE,
        cursor,
      },
    });

    for (const item of assets.items) {
      if (foundCurrent) {
        return item;
      }
      if (item.id === asset.id) {
        foundCurrent = true;
        continue;
      }
      if (toMs(item.fileCreatedAt) !== ms) {
        // ranked before the current asset but outside its millisecond: current is not in scope
        return;
      }
    }

    if (!assets.nextCursor) {
      return;
    }
    cursor = assets.nextCursor;
  }
};
