// fork: filtered-upload replace mechanism (pure helpers, no I/O).
// See .planning/specs/filtered-upload-SPEC.md, "Replace mechanism".
import { BadRequestException } from '@nestjs/common';
import { Insertable, Selectable } from 'kysely';
import { AssetEditAction, AssetEditActionItem } from 'src/dtos/editing.dto.js';
import { AssetExifTable } from 'src/schema/tables/asset-exif.table.js';
import { getDimensions } from 'src/utils/asset.util.js';

/** asset_metadata key holding the replace history. Its presence marks an asset as "replaced". */
export const ASSET_REPLACE_HISTORY_KEY = 'fork:replace-history';

/** Folder name (directly under the media location) receiving replaced originals. */
export const ASSET_REPLACE_QUARANTINE_FOLDER = 'quarantine';

/** asset_metadata keys with this prefix are written by the server only (never by the metadata endpoints). */
export const FORK_METADATA_KEY_PREFIX = 'fork:';

export const isReservedMetadataKey = (key: string) => key.startsWith(FORK_METADATA_KEY_PREFIX);

/** Guard for the public asset metadata endpoints: the replace history must not be edited or removed by clients. */
export const requireUnreservedMetadataKeys = (keys: string[]) => {
  const reserved = keys.find((key) => isReservedMetadataKey(key));
  if (reserved !== undefined) {
    throw new BadRequestException(`Metadata key "${reserved}" is reserved`);
  }
};

export type AssetReplaceHistoryEntry = {
  replacedAt: string;
  /** sha1 of the previous file, base64 encoded like the API (older entries may be hex) */
  previousChecksum: string;
  previousWidth: number | null;
  previousHeight: number | null;
  previousFileSize: number | null;
  previousMimeType: string | null;
};

export type AssetReplaceHistory = {
  replacements: AssetReplaceHistoryEntry[];
  /**
   * Set by a replace, cleared in the same transaction that rescales faces and crops. Any guarded extraction
   * that sees it performs the rescale from the last entry's previous dimensions (exactly once).
   */
  rescalePending?: boolean;
};

export const toReplaceHistory = (value: Record<string, unknown> | undefined | null): AssetReplaceHistory => {
  const replacements = value?.replacements;
  const history: AssetReplaceHistory = {
    replacements: Array.isArray(replacements) ? (replacements as AssetReplaceHistoryEntry[]) : [],
  };
  if (value?.rescalePending === true) {
    history.rescalePending = true;
  }
  return history;
};

/** Dimensions of the file that faces/crops were made against, when a rescale is still pending. */
export const getPendingRescaleSource = (history: AssetReplaceHistory): Dimensions | null => {
  if (!history.rescalePending) {
    return null;
  }
  const last = history.replacements.at(-1);
  return last?.previousWidth && last.previousHeight ? { width: last.previousWidth, height: last.previousHeight } : null;
};

/** Decodes a stored previous checksum (base64, or hex in older entries). */
export const decodeHistoryChecksum = (value: string): Buffer =>
  /^[\da-f]{40}$/i.test(value) ? Buffer.from(value, 'hex') : Buffer.from(value, 'base64');

type ExifColumn = Exclude<keyof AssetExifTable, 'assetId' | 'updatedAt' | 'updateId' | 'lockedProperties'>;
type ExifRow = Selectable<AssetExifTable>;
type ExifInsert = Insertable<AssetExifTable>;

/**
 * Fields that describe the binary itself and therefore must follow the new file
 * (keeping the old value would mis-render or mis-transcode the new file).
 */
export const REPLACE_BINARY_EXIF_FIELDS = [
  'fileSizeInByte',
  'exifImageWidth',
  'exifImageHeight',
  'orientation',
  'bitsPerSample',
  'colorspace',
  'profileDescription',
  'fps',
] as const satisfies readonly ExifColumn[];

/** Kept or filled as one unit, so a kept GPS point never gets a city from a different point. */
export const REPLACE_GEO_GROUP = ['latitude', 'longitude', 'city', 'state', 'country'] as const satisfies ExifColumn[];
/** Kept or filled as one unit, so a kept date is never reinterpreted in another time zone. */
export const REPLACE_DATE_GROUP = ['dateTimeOriginal', 'timeZone'] as const satisfies ExifColumn[];

/** Everything else: original data wins, the new file may only fill empty values. */
export const REPLACE_PRESERVED_EXIF_FIELDS = [
  'make',
  'model',
  'lensModel',
  'fNumber',
  'focalLength',
  'iso',
  'exposureTime',
  'modifyDate',
  'description',
  'rating',
  'projectionType',
  'livePhotoCID',
  'autoStackId',
  'tags',
] as const satisfies readonly ExifColumn[];

/**
 * Never filled: an empty value may have been cleared on purpose (before property locking existed there is no
 * reliable signal), so a replacement file must not bring it back.
 */
export const REPLACE_NEVER_FILLED_FIELDS = ['description', 'rating'] as const satisfies readonly ExifColumn[];

// compile-time guard: every exif column must be classified above
type Classified =
  | (typeof REPLACE_BINARY_EXIF_FIELDS)[number]
  | (typeof REPLACE_GEO_GROUP)[number]
  | (typeof REPLACE_DATE_GROUP)[number]
  | (typeof REPLACE_PRESERVED_EXIF_FIELDS)[number];
type Unclassified = Exclude<ExifColumn, Classified>;
const _allExifColumnsClassified: Unclassified extends never ? true : Unclassified = true;
void _allExifColumnsClassified;

export const isEmptyValue = (value: unknown) =>
  value === null ||
  value === undefined ||
  (typeof value === 'string' && value.trim() === '') ||
  (Array.isArray(value) && value.length === 0);

const sameValue = (a: unknown, b: unknown) => {
  if (a instanceof Date || b instanceof Date) {
    const toTime = (v: unknown) => (v === null || v === undefined ? v : new Date(v as string | Date).getTime());
    return toTime(a) === toTime(b);
  }
  return JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
};

export type ReplacedExifMerge = {
  exif: ExifInsert;
  /** preserved fields that were empty and got a value from the new file */
  filled: ExifColumn[];
};

/**
 * Merge exif freshly read from the replacement file into the existing row.
 * Original data wins: existing non-empty or locked values are never changed.
 */
export const mergeReplacedExif = (
  existing: ExifRow | undefined,
  incoming: ExifInsert,
  options: {
    /** the asset already has tags (tag_asset rows), whatever exif.tags says */
    hasAssetTags?: boolean;
  } = {},
): ReplacedExifMerge => {
  if (!existing) {
    const exif = { ...incoming };
    for (const field of REPLACE_NEVER_FILLED_FIELDS) {
      delete exif[field];
    }
    if (options.hasAssetTags) {
      delete exif.tags;
    }
    return { exif, filled: [] };
  }

  const locked = new Set<string>(existing.lockedProperties);
  const result: Record<string, unknown> = { assetId: existing.assetId };
  const filled: ExifColumn[] = [];
  const keep = (field: ExifColumn) => {
    result[field] = existing[field];
  };
  const take = (field: ExifColumn) => {
    const value = incoming[field];
    if (isEmptyValue(value)) {
      // nothing better in the new file: keep whatever is there (e.g. '' stays '')
      result[field] = existing[field];
      return;
    }
    result[field] = value;
    if (!sameValue(existing[field], value)) {
      filled.push(field);
    }
  };

  for (const field of REPLACE_BINARY_EXIF_FIELDS) {
    const value = incoming[field];
    // dimensions and size describe the file: follow the new file, but never blank them if it could not be read
    const keepWhenUnknown = (['exifImageWidth', 'exifImageHeight', 'fileSizeInByte'] as string[]).includes(field);
    result[field] = value === undefined || (value === null && keepWhenUnknown) ? existing[field] : value;
  }

  // any existing or locked member keeps the whole group (e.g. an existing time zone is never overwritten)
  for (const group of [REPLACE_DATE_GROUP, REPLACE_GEO_GROUP] as readonly (readonly ExifColumn[])[]) {
    const isKept = group.some((field) => locked.has(field) || !isEmptyValue(existing[field]));
    for (const field of group) {
      if (isKept) {
        keep(field);
      } else {
        take(field);
      }
    }
  }

  const neverFilled = new Set<string>(REPLACE_NEVER_FILLED_FIELDS);
  // tags: only NULL (never set) on an asset without tag_asset rows; [] means the user removed them
  const tagsFillable = existing.tags === null && !options.hasAssetTags;
  for (const field of REPLACE_PRESERVED_EXIF_FIELDS) {
    if (
      locked.has(field) ||
      neverFilled.has(field) ||
      (field === 'tags' && !tagsFillable) ||
      !isEmptyValue(existing[field])
    ) {
      keep(field);
    } else {
      take(field);
    }
  }

  return { exif: result as ExifInsert, filled };
};

export type Dimensions = { width: number; height: number };

/** Oriented dimensions as used by edits (crop coordinates) and the web viewer. */
export const getOrientedDimensions = (
  exif: Pick<ExifRow, 'exifImageWidth' | 'exifImageHeight' | 'orientation'> | undefined | null,
): Dimensions | null => {
  if (!exif) {
    return null;
  }
  const dimensions = getDimensions(exif);
  return dimensions.width > 0 && dimensions.height > 0 ? dimensions : null;
};

export type FaceBox = {
  id: string;
  imageWidth: number;
  imageHeight: number;
  boundingBoxX1: number;
  boundingBoxY1: number;
  boundingBoxX2: number;
  boundingBoxY2: number;
};

/**
 * Face boxes are relative to the face's own imageWidth/imageHeight, so rescaling from those
 * (not from the old file) is idempotent: running it twice gives the same result.
 */
export const rescaleFace = (face: FaceBox, target: Dimensions): FaceBox | null => {
  if (!face.imageWidth || !face.imageHeight) {
    return null;
  }
  if (face.imageWidth === target.width && face.imageHeight === target.height) {
    return null;
  }

  const sx = target.width / face.imageWidth;
  const sy = target.height / face.imageHeight;
  const clampX = (value: number) => Math.min(Math.max(Math.round(value * sx), 0), target.width);
  const clampY = (value: number) => Math.min(Math.max(Math.round(value * sy), 0), target.height);

  return {
    id: face.id,
    imageWidth: target.width,
    imageHeight: target.height,
    boundingBoxX1: clampX(face.boundingBoxX1),
    boundingBoxY1: clampY(face.boundingBoxY1),
    boundingBoxX2: clampX(face.boundingBoxX2),
    boundingBoxY2: clampY(face.boundingBoxY2),
  };
};

export type EditRow = { id: string } & AssetEditActionItem;

/** Crops are stored in original-image pixels; rotations and mirrors are resolution independent. */
export const rescaleEdits = (edits: EditRow[], source: Dimensions, target: Dimensions): EditRow[] => {
  if (source.width === target.width && source.height === target.height) {
    return [];
  }

  const sx = target.width / source.width;
  const sy = target.height / source.height;
  const changed: EditRow[] = [];

  for (const edit of edits) {
    if (edit.action !== AssetEditAction.Crop) {
      continue;
    }

    const { x, y, width, height } = edit.parameters;
    const newX = Math.min(Math.max(Math.round(x * sx), 0), target.width - 1);
    const newY = Math.min(Math.max(Math.round(y * sy), 0), target.height - 1);
    const newWidth = Math.min(Math.max(Math.round(width * sx), 1), target.width - newX);
    const newHeight = Math.min(Math.max(Math.round(height * sy), 1), target.height - newY);

    changed.push({ ...edit, parameters: { x: newX, y: newY, width: newWidth, height: newHeight } });
  }

  return changed;
};
