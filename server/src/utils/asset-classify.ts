// fork: filtered-upload duplicate detection (pure helpers + small sharp wrappers, no database access).
// See .planning/specs/filtered-upload-SPEC.md, "Detection method".
import sharp from 'sharp';
import { ImmichTags } from 'src/repositories/metadata.repository.js';

export enum AssetUploadClassification {
  /** same checksum as a visible library asset: skip */
  Exact = 'exact',
  /** same photo/video, not more pixels: skip */
  SmallerOrSame = 'smaller_or_same',
  /** same photo/video, more pixels and looks like a camera original: auto-replace */
  LargerOriginal = 'larger_original',
  /** same photo/video, more pixels but not original-looking: review */
  LargerOther = 'larger_other',
  /** crop / color / filter / retouch / trim of a library asset: review */
  Edited = 'edited',
  /** nothing matched: upload as today */
  New = 'new',
}

export enum AssetUploadMatchSource {
  /** checksum equals the library asset's current checksum */
  Checksum = 'checksum',
  /** checksum equals a previous checksum recorded in fork:replace-history */
  ReplaceHistory = 'replace-history',
  /** verified by comparing the images */
  Visual = 'visual',
  /** videos: verified by capture date, duration and frame shape */
  Metadata = 'metadata',
}

/** Every tunable of the detector, documented in the spec ("Detection method"). */
export const CLASSIFY_THRESHOLDS = {
  /** long side, in pixels, of the grayscale/colour signature decoded from both images */
  signatureSize: 128,
  /** relative aspect-ratio difference under which two images are compared frame-to-frame */
  sameFrameAspectTolerance: 0.02,
  /** frame-to-frame luma correlation (NCC, 48x48 grid) required for "same photo" */
  sameNcc: 0.95,
  /** and mean absolute RGB difference (0-255, 48x48 grid) allowed for "same photo" */
  sameColorDiff: 10,
  /** frame-to-frame luma correlation at or above which a non-same image is an edit (color/filter/retouch) */
  editedNcc: 0.8,
  /** luma correlation required for "one image is a crop of the other" */
  cropNcc: 0.9,
  /** smallest crop considered, as a fraction of the larger image's side */
  cropMinScale: 0.35,
  /** images whose luma standard deviation is below this (0-255) carry too little structure to correlate */
  minLumaStd: 4,
  /** candidate must have this many times the library pixels to count as larger */
  largerPixelRatio: 1.01,
  /** loose thumbhash pre-filter used only to pick candidates to verify */
  thumbhashPrefilterNcc: 0.5,
  thumbhashAspectTolerance: 0.05,
  thumbhashCandidateLimit: 8,
  /** CLIP cosine distance for candidate generation (verification still decides) */
  clipMaxDistance: 0.15,
  clipCandidateLimit: 8,
  /** videos: capture dates within this many ms are the same recording */
  dateToleranceMs: 1000,
  /** videos: durations within max(this, 1%) are the same clip; a shorter clip with the same date is a trim */
  videoDurationToleranceMs: 500,
  videoDurationToleranceRatio: 0.01,
} as const;

/** EXIF Software values that mark a file as processed, never a camera original. */
const EDITOR_SOFTWARE =
  /photoshop|lightroom|snapseed|gimp|pixelmator|affinity|capture one|luminar|darktable|rawtherapee|topaz|gigapixel|upscayl|waifu2x|real-?esrgan|remini|picsart|vsco|facetune|canva|instagram|whatsapp|telegram|ffmpeg|handbrake|premiere|final cut|davinci|imovie|capcut/i;

export type ImageSignature = {
  /** decoded (oriented) dimensions of the signature */
  width: number;
  height: number;
  /** interleaved RGB, 8 bit */
  rgb: Uint8Array;
  /** luma 0-255 */
  luma: Float32Array;
};

// fork: rotation — clockwise correction applied to the candidate after EXIF auto-orientation.
export type MatchedRotation = 0 | 90 | 180 | 270;
export type VisualRelation = {
  relation: 'same' | 'edited';
  similarity: number;
  detail: string;
  matchedRotation?: MatchedRotation;
};

export const toSignature = (width: number, height: number, rgb: Uint8Array): ImageSignature => {
  const luma = new Float32Array(width * height);
  for (let i = 0; i < luma.length; i++) {
    luma[i] = 0.299 * rgb[i * 3] + 0.587 * rgb[i * 3 + 1] + 0.114 * rgb[i * 3 + 2];
  }
  return { width, height, rgb, luma };
};

/** Decodes an image (auto-oriented via EXIF) into a small signature. */
export const loadImageSignature = async (input: string | Buffer): Promise<ImageSignature> => {
  const size = CLASSIFY_THRESHOLDS.signatureSize;
  const { data, info } = await sharp(input, { failOn: 'none', limitInputPixels: false, unlimited: true })
    .rotate()
    .resize(size, size, { fit: 'inside' })
    .toColourspace('srgb')
    .removeAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  return toSignature(info.width, info.height, new Uint8Array(data.buffer, data.byteOffset, data.length));
};

/** Oriented pixel dimensions of an image file. */
export const getImageDimensions = async (input: string | Buffer) => {
  const {
    width = 0,
    height = 0,
    orientation,
  } = await sharp(input, {
    failOn: 'none',
    limitInputPixels: false,
    unlimited: true,
  }).metadata();
  return orientation && orientation >= 5 ? { width: height, height: width } : { width, height };
};

/** Writes a JPEG of the signature source, for CLIP encoding by the machine learning server. */
export const writeClassifyPreview = async (input: string, output: string) => {
  await sharp(input, { failOn: 'none', limitInputPixels: false, unlimited: true })
    .rotate()
    .resize(1440, 1440, { fit: 'inside', withoutEnlargement: true })
    .toColourspace('srgb')
    .jpeg({ quality: 85 })
    .toFile(output);
};

export const thumbhashFromSignature = async (signature: ImageSignature): Promise<Buffer> => {
  const { rgbaToThumbHash } = await import('thumbhash');
  const { data, info } = await sharp(Buffer.from(signature.rgb), {
    raw: { width: signature.width, height: signature.height, channels: 3 },
  })
    .resize(100, 100, { fit: 'inside' })
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  return Buffer.from(rgbaToThumbHash(info.width, info.height, data));
};

export const signatureFromThumbhash = async (hash: Buffer | Uint8Array): Promise<ImageSignature> => {
  const { thumbHashToRGBA } = await import('thumbhash');
  const { w, h, rgba } = thumbHashToRGBA(hash);
  const rgb = new Uint8Array(w * h * 3);
  for (let i = 0; i < w * h; i++) {
    rgb[i * 3] = rgba[i * 4];
    rgb[i * 3 + 1] = rgba[i * 4 + 1];
    rgb[i * 3 + 2] = rgba[i * 4 + 2];
  }
  return toSignature(w, h, rgb);
};

const aspect = (s: { width: number; height: number }) => s.width / s.height;

/** Bilinear sample of a single-channel plane at continuous pixel coordinates. */
const sample = (
  plane: ArrayLike<number>,
  width: number,
  height: number,
  x: number,
  y: number,
  stride = 1,
  offset = 0,
) => {
  const cx = Math.min(Math.max(x, 0), width - 1);
  const cy = Math.min(Math.max(y, 0), height - 1);
  const x0 = Math.floor(cx);
  const y0 = Math.floor(cy);
  const x1 = Math.min(x0 + 1, width - 1);
  const y1 = Math.min(y0 + 1, height - 1);
  const fx = cx - x0;
  const fy = cy - y0;
  const at = (px: number, py: number) => plane[(py * width + px) * stride + offset];
  return (
    at(x0, y0) * (1 - fx) * (1 - fy) + at(x1, y0) * fx * (1 - fy) + at(x0, y1) * (1 - fx) * fy + at(x1, y1) * fx * fy
  );
};

/** Resamples a region of the signature (in signature pixels) onto a gw x gh grid. */
const grid = (
  signature: ImageSignature,
  gw: number,
  gh: number,
  region?: { x: number; y: number; w: number; h: number },
  channel: 'luma' | 0 | 1 | 2 = 'luma',
) => {
  region ??= { x: 0, y: 0, w: signature.width, h: signature.height };
  const out = new Float32Array(gw * gh);
  for (let j = 0; j < gh; j++) {
    const y = region.y + ((j + 0.5) * region.h) / gh - 0.5;
    for (let i = 0; i < gw; i++) {
      const x = region.x + ((i + 0.5) * region.w) / gw - 0.5;
      out[j * gw + i] =
        channel === 'luma'
          ? sample(signature.luma, signature.width, signature.height, x, y)
          : sample(signature.rgb, signature.width, signature.height, x, y, 3, channel);
    }
  }
  return out;
};

const std = (values: Float32Array) => {
  let mean = 0;
  for (const v of values) {
    mean += v;
  }
  mean /= values.length;
  let variance = 0;
  for (const v of values) {
    variance += (v - mean) ** 2;
  }
  return Math.sqrt(variance / values.length);
};

/** Zero-mean normalized cross-correlation, -1..1. Invariant to brightness and contrast changes. */
export const ncc = (a: Float32Array, b: Float32Array) => {
  const n = a.length;
  let ma = 0;
  let mb = 0;
  for (let i = 0; i < n; i++) {
    ma += a[i];
    mb += b[i];
  }
  ma /= n;
  mb /= n;
  let ab = 0;
  let aa = 0;
  let bb = 0;
  for (let i = 0; i < n; i++) {
    const da = a[i] - ma;
    const db = b[i] - mb;
    ab += da * db;
    aa += da * da;
    bb += db * db;
  }
  if (aa === 0 || bb === 0) {
    return aa === bb ? 1 : 0;
  }
  return ab / Math.sqrt(aa * bb);
};

export const meanColorDiff = (a: ImageSignature, b: ImageSignature, size = 48) => {
  let total = 0;
  for (const channel of [0, 1, 2] as const) {
    const ga = grid(a, size, size, undefined, channel);
    const gb = grid(b, size, size, undefined, channel);
    for (let i = 0; i < ga.length; i++) {
      total += Math.abs(ga[i] - gb[i]);
    }
  }
  return total / (size * size * 3);
};

export const isSameFrame = (
  a: { width: number; height: number },
  b: { width: number; height: number },
  tolerance: number,
) => Math.abs(aspect(a) / aspect(b) - 1) <= tolerance;

// fork: rotation — keep isSameFrame unchanged for video and crop semantics.
export const frameRotations = (
  candidate: { width: number; height: number },
  library: { width: number; height: number },
  tolerance: number,
): MatchedRotation[] => {
  const rotations: MatchedRotation[] = [];
  if (isSameFrame(candidate, library, tolerance)) {
    rotations.push(0, 180);
  }
  if (isSameFrame({ width: candidate.height, height: candidate.width }, library, tolerance)) {
    rotations.push(90, 270);
  }
  return rotations;
};

/** Rotates both planes by a clockwise quarter turn, without interpolation or another decode. */
export const rotateSignature = (signature: ImageSignature, rotation: MatchedRotation): ImageSignature => {
  if (rotation === 0) {
    return signature;
  }
  const swapped = rotation === 90 || rotation === 270;
  const width = swapped ? signature.height : signature.width;
  const height = swapped ? signature.width : signature.height;
  const rgb = new Uint8Array(signature.rgb.length);
  const luma = new Float32Array(signature.luma.length);
  for (let y = 0; y < signature.height; y++) {
    for (let x = 0; x < signature.width; x++) {
      const dx = rotation === 90 ? signature.height - 1 - y : rotation === 180 ? signature.width - 1 - x : y;
      const dy = rotation === 90 ? x : rotation === 180 ? signature.height - 1 - y : signature.width - 1 - x;
      const source = y * signature.width + x;
      const target = dy * width + dx;
      luma[target] = signature.luma[source];
      for (let channel = 0; channel < 3; channel++) {
        rgb[target * 3 + channel] = signature.rgb[source * 3 + channel];
      }
    }
  }
  return { width, height, rgb, luma };
};

/** Frame-to-frame comparison of two signatures of (nearly) the same aspect ratio. */
export const compareFrames = (a: ImageSignature, b: ImageSignature, size = 48) => {
  const la = grid(a, size, size);
  const lb = grid(b, size, size);
  return { ncc: ncc(la, lb), colorDiff: meanColorDiff(a, b, size), std: Math.min(std(la), std(lb)) };
};

/**
 * Searches for `inner` as a sub-region (crop) of `outer`. Returns the best correlation found.
 * Coarse search on a 16px grid every 2 signature pixels, verified on a 48px grid.
 */
export const findCrop = (outer: ImageSignature, inner: ImageSignature) => {
  const coarse = 16;
  const fine = 48;
  const innerAspect = aspect(inner);
  const gw = innerAspect >= 1 ? coarse : Math.max(8, Math.round(coarse * innerAspect));
  const gh = innerAspect >= 1 ? Math.max(8, Math.round(coarse / innerAspect)) : coarse;
  const innerGrid = grid(inner, gw, gh);
  if (std(innerGrid) < CLASSIFY_THRESHOLDS.minLumaStd) {
    return { ncc: 0, scale: 0 };
  }

  // the largest region of `outer` with the aspect ratio of `inner`
  const maxW = Math.min(outer.width, outer.height * innerAspect);
  const maxH = maxW / innerAspect;

  let best = { ncc: -1, scale: 0, x: 0, y: 0, w: 0, h: 0 };
  for (let scale = 1; scale >= CLASSIFY_THRESHOLDS.cropMinScale - 1e-9; scale -= 0.05) {
    const w = maxW * scale;
    const h = maxH * scale;
    for (let y = 0; y <= outer.height - h + 1e-9; y += 2) {
      for (let x = 0; x <= outer.width - w + 1e-9; x += 2) {
        const score = ncc(grid(outer, gw, gh, { x, y, w, h }), innerGrid);
        if (score > best.ncc) {
          best = { ncc: score, scale, x, y, w, h };
        }
      }
    }
  }

  if (best.ncc < 0) {
    return { ncc: 0, scale: 0 };
  }

  // refine around the best coarse hit on a finer grid
  const fw = innerAspect >= 1 ? fine : Math.max(16, Math.round(fine * innerAspect));
  const fh = innerAspect >= 1 ? Math.max(16, Math.round(fine / innerAspect)) : fine;
  const innerFine = grid(inner, fw, fh);
  let refined = -1;
  for (let dy = -2; dy <= 2; dy += 0.5) {
    for (let dx = -2; dx <= 2; dx += 0.5) {
      const x = Math.min(Math.max(best.x + dx, 0), outer.width - best.w);
      const y = Math.min(Math.max(best.y + dy, 0), outer.height - best.h);
      refined = Math.max(refined, ncc(grid(outer, fw, fh, { x, y, w: best.w, h: best.h }), innerFine));
    }
  }

  return { ncc: refined, scale: best.scale };
};

/**
 * Decides whether `candidate` (the upload) and `library` show the same photo, an edit of it, or neither.
 * - same: same frame, luma NCC >= sameNcc and color difference <= sameColorDiff
 * - edited: same frame with NCC >= editedNcc (color/filter/retouch), or one is a crop of the other (NCC >= cropNcc)
 */
export const compareImages = (candidate: ImageSignature, library: ImageSignature): VisualRelation | null => {
  const t = CLASSIFY_THRESHOLDS;
  // fork: rotation — scores must come from the same orientation; never mix NCC and colour across turns.
  const frames = frameRotations(candidate, library, t.sameFrameAspectTolerance).map((matchedRotation) => ({
    ...compareFrames(rotateSignature(candidate, matchedRotation), library),
    matchedRotation,
  }));
  const matches: VisualRelation[] = [];
  for (const frame of frames) {
    const { matchedRotation } = frame;
    if (frame.std < t.minLumaStd) {
      // flat images: only colour can tell them apart
      if (frame.colorDiff <= t.sameColorDiff / 2) {
        matches.push({
          relation: 'same',
          similarity: 1 - frame.colorDiff / 255,
          detail: 'flat image, same colour',
          matchedRotation,
        });
      }
      continue;
    }
    if (frame.ncc >= t.sameNcc && frame.colorDiff <= t.sameColorDiff) {
      matches.push({
        relation: 'same',
        similarity: frame.ncc,
        detail: `frame ncc ${frame.ncc.toFixed(3)}`,
        matchedRotation,
      });
    } else if (frame.ncc >= t.editedNcc) {
      matches.push({
        relation: 'edited',
        similarity: frame.ncc,
        detail: `same frame, ncc ${frame.ncc.toFixed(3)}, colour diff ${frame.colorDiff.toFixed(1)}`,
        matchedRotation,
      });
    }
  }
  // A zero-turn "same" is sufficient: only matches requiring a turn must lose auto-replace eligibility.
  const unrotatedSame = matches.find((match) => match.relation === 'same' && match.matchedRotation === 0);
  const best =
    unrotatedSame ??
    matches.toSorted(
      (a, b) => Number(b.relation === 'same') - Number(a.relation === 'same') || b.similarity - a.similarity,
    )[0];
  if (best) {
    return best;
  }
  if (frames.length > 0 && frames.every((frame) => frame.std < t.minLumaStd)) {
    return null;
  }

  // one is a crop of the other (either direction: the library may hold the crop)
  const inLibrary = findCrop(library, candidate);
  const inCandidate = inLibrary.ncc >= t.cropNcc ? { ncc: -1, scale: 0 } : findCrop(candidate, library);
  const crop = inLibrary.ncc >= inCandidate.ncc ? inLibrary : inCandidate;
  if (crop.ncc >= t.cropNcc && crop.scale < 0.999) {
    return {
      relation: 'edited',
      similarity: crop.ncc,
      detail: `crop ncc ${crop.ncc.toFixed(3)} at scale ${crop.scale.toFixed(2)}`,
      matchedRotation: 0,
    };
  }
  return null;
};

/** Loose, cheap pre-filter on thumbhashes; only selects candidates for compareImages. */
export const thumbhashSimilarity = (a: ImageSignature, b: ImageSignature) => {
  const la = grid(a, 16, 16);
  const lb = grid(b, 16, 16);
  return ncc(la, lb);
};

const tagString = (value: unknown) =>
  typeof value === 'string' ? value.trim() : value === undefined || value === null ? '' : String(value);

export const getEditorSoftware = (tags: Partial<ImmichTags>) => {
  const software = [
    tags.Software,
    (tags as Record<string, unknown>).CreatorTool,
    (tags as Record<string, unknown>).HistorySoftwareAgent,
  ]
    .map((value) => tagString(value))
    .find((value) => value && EDITOR_SOFTWARE.test(value));
  return software || null;
};

/**
 * "Looks like an original": full camera EXIF (make, model, capture date and at least one exposure value for
 * photos), and no editor/upscaler software tag. The file-size condition is checked against the library asset.
 */
const has = (value: unknown) => tagString(value) !== '';

export const isOriginalLike = (tags: Partial<ImmichTags>, isVideo: boolean) => {
  const make = has(tags.Make) || has((tags as Record<string, unknown>)['AndroidMake']);
  const model = has(tags.Model) || has((tags as Record<string, unknown>)['AndroidModel']);
  const date = has(tags.DateTimeOriginal) || (isVideo && (has(tags.CreationDate) || has(tags.CreateDate)));
  const exposure = isVideo || has(tags.ExposureTime) || has(tags.FNumber) || has(tags.ISO);
  return make && model && date && exposure && !getEditorSoftware(tags);
};

export type ClassifyMatchInput = {
  relation: 'same' | 'edited';
  // fork: rotation — absent for metadata-only matches.
  matchedRotation?: MatchedRotation;
  isOwner: boolean;
  canReplace: boolean;
  candidate: { pixels: number; fileSize: number; originalLike: boolean };
  library: { pixels: number | null; fileSize: number | null };
};

/**
 * The rules of the spec. Partner assets can only cause a skip: any partner match (same, smaller, larger or edited)
 * is a skip, never a new upload, replace or review.
 */
export const decideClassification = ({
  relation,
  matchedRotation = 0,
  isOwner,
  canReplace,
  candidate,
  library,
}: ClassifyMatchInput): AssetUploadClassification | null => {
  if (!isOwner) {
    return AssetUploadClassification.SmallerOrSame;
  }

  if (relation === 'edited') {
    return AssetUploadClassification.Edited;
  }

  const libraryPixels = library.pixels ?? 0;
  if (libraryPixels > 0 && candidate.pixels <= libraryPixels * CLASSIFY_THRESHOLDS.largerPixelRatio) {
    return AssetUploadClassification.SmallerOrSame;
  }

  const largerFile = library.fileSize === null || candidate.fileSize > library.fileSize;
  // fork: rotation — replacement only rescales face boxes/crops; it cannot rotate their coordinates.
  if (libraryPixels > 0 && candidate.originalLike && largerFile && canReplace && matchedRotation === 0) {
    return AssetUploadClassification.LargerOriginal;
  }
  return AssetUploadClassification.LargerOther;
};

/** Videos: same recording when the frame shape and duration match; same date + shorter/reshaped = edit (trim/crop). */
export const compareVideos = (
  candidate: { width: number; height: number; durationMs: number | null },
  library: { width: number | null; height: number | null; durationMs: number | null },
  sameDate: boolean,
): VisualRelation | null => {
  const t = CLASSIFY_THRESHOLDS;
  if (!library.width || !library.height || !candidate.width || !candidate.height) {
    return null;
  }
  const shape = isSameFrame(candidate, library as { width: number; height: number }, t.sameFrameAspectTolerance);
  const durationKnown = candidate.durationMs !== null && library.durationMs !== null;
  const durationDelta = durationKnown ? Math.abs(candidate.durationMs! - library.durationMs!) : 0;
  const tolerance = durationKnown
    ? Math.max(
        t.videoDurationToleranceMs,
        t.videoDurationToleranceRatio * Math.max(candidate.durationMs!, library.durationMs!),
      )
    : 0;
  const sameDuration = durationKnown && durationDelta <= tolerance;

  if (shape && sameDuration) {
    return {
      relation: 'same',
      similarity: 1 - durationDelta / Math.max(1, library.durationMs!),
      detail: 'same shape and duration',
    };
  }
  if (sameDate) {
    return {
      relation: 'edited',
      similarity: 0,
      detail: shape ? 'same date, different duration (trim)' : 'same date, different frame (crop)',
    };
  }
  return null;
};

/** Normalizes a file name for candidate lookup: drops the extension and copy/edit suffixes. */
export const getFileNameStem = (fileName: string) => {
  const base = fileName.replace(/\.[^./\\]+$/, '').trim();
  const stem = base
    .replace(/\s*\(\d+\)$/, '')
    .replace(/(?:[\s_-]+(?:copy|edited|edit|\d)|\s+copy)$/i, '')
    .trim();
  return stem.length >= 4 ? stem : null;
};
