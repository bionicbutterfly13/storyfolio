// fork: filtered-upload replace mechanism. Guarded fill-only metadata path, called from MetadataService.
import { Insertable, Updateable } from 'kysely';
import { DateTime } from 'luxon';
import type { JobSource } from 'src/types.js';
import { AssetEditActionItem } from 'src/dtos/editing.dto.js';
import { AssetType } from 'src/enum.js';
import { AssetEditRepository } from 'src/repositories/asset-edit.repository.js';
import { AssetRepository } from 'src/repositories/asset.repository.js';
import { AssetAudioTable, AssetKeyframeTable, AssetVideoTable } from 'src/schema/tables/asset-av.table.js';
import { AssetExifTable } from 'src/schema/tables/asset-exif.table.js';
import { AssetTable } from 'src/schema/tables/asset.table.js';
import {
  EditRow,
  getOrientedDimensions,
  mergeReplacedExif,
  rescaleEdits,
  rescaleFace,
} from 'src/utils/asset-replace.js';

export type ReplacedMetadataInput = {
  asset: { id: string; type: AssetType; isEdited: boolean; width: number | null; height: number | null };
  source?: JobSource;
  /** exif as read from the current file by the normal extraction */
  exif: Insertable<AssetExifTable>;
  audio?: Insertable<AssetAudioTable>;
  video?: Insertable<AssetVideoTable>;
  keyframes?: Insertable<AssetKeyframeTable>;
  duration: number | null;
  /** oriented dimensions of the current file */
  width?: number | null;
  height?: number | null;
};

const toLocalDateTime = (dateTimeOriginal: Date, timeZone: string | null | undefined) => {
  const zoned = DateTime.fromJSDate(dateTimeOriginal).setZone(timeZone ?? 'UTC');
  if (!zoned.isValid) {
    return;
  }
  return zoned.setZone('UTC', { keepLocalTime: true }).toJSDate();
};

/**
 * Metadata extraction for an asset whose file was replaced. Unlike the normal path it never
 * overwrites existing values: the file can only fill empty fields (see mergeReplacedExif).
 * With source 'replace' it also rescales face boxes and crop edits to the new dimensions.
 */
export const applyReplacedAssetMetadata = async (
  repos: { assetRepository: AssetRepository; assetEditRepository: AssetEditRepository },
  input: ReplacedMetadataInput,
): Promise<{ filled: string[] }> => {
  const { assetRepository, assetEditRepository } = repos;
  const { asset, source, exif, audio, video, keyframes, duration, width, height } = input;
  const isReplace = source === 'replace';

  const existing = await assetRepository.getExifForReplace(asset.id);
  const { exif: merged, filled } = mergeReplacedExif(existing, exif);

  const assetUpdate: Updateable<AssetTable> = {
    // binary properties follow the file
    duration,
    // keep unedited assets in sync with the file; edited dimensions are recomputed by the edit thumbnail job
    width: (!asset.isEdited || asset.width === null) && width ? width : undefined,
    height: (!asset.isEdited || asset.height === null) && height ? height : undefined,
  };

  // asset dates are never touched by a replace or a plain re-extraction; only a user edit
  // (which already updated and locked the exif date) is propagated, like upstream does.
  if (source === 'sidecar-write' && merged.dateTimeOriginal) {
    const dateTimeOriginal = new Date(merged.dateTimeOriginal as Date | string);
    const localDateTime = toLocalDateTime(dateTimeOriginal, merged.timeZone);
    if (localDateTime) {
      assetUpdate.fileCreatedAt = dateTimeOriginal;
      assetUpdate.localDateTime = localDateTime;
    }
  }

  let faces: Awaited<ReturnType<AssetRepository['getFacesForReplace']>> = [];
  let edits: EditRow[] = [];
  if (isReplace) {
    const target = getOrientedDimensions(merged as Parameters<typeof getOrientedDimensions>[0]);
    const previous = getOrientedDimensions(existing);
    if (target) {
      const currentFaces = await assetRepository.getFacesForReplace(asset.id);
      faces = currentFaces.map((face) => rescaleFace(face, target)).filter((face) => face !== null);

      if (previous) {
        const currentEdits = (await assetEditRepository.getAll(asset.id)) as Array<
          { id: string } & AssetEditActionItem
        >;
        edits = rescaleEdits(currentEdits, previous, target);
      }
    }
  }

  await assetRepository.applyReplacedMetadata({
    assetId: asset.id,
    exif: merged,
    audio,
    video,
    keyframes,
    // stream info of the old file must not survive a replace (it would mislead transcoding/streaming)
    removeMissingStreams: isReplace && asset.type === AssetType.Video,
    asset: assetUpdate,
    faces,
    edits,
  });

  return { filled };
};
