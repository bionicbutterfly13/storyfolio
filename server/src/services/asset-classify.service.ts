// fork: filtered-upload duplicate detection.
// Classifies an upload candidate against everything the user can see; see .planning/specs/filtered-upload-SPEC.md,
// "Detection method". The candidate file is analysed and always deleted; nothing is stored.
import { Injectable } from '@nestjs/common';
import { ExifDateTime } from 'exiftool-vendored';
import type { UploadFile } from 'src/types.js';
import { StorageCore } from 'src/cores/storage.core.js';
import { AssetUploadClassifyDto, AssetUploadClassifyResponseDto } from 'src/dtos/asset-classify.dto.js';
import { AuthDto } from 'src/dtos/auth.dto.js';
import { AssetType, AssetVisibility, Permission } from 'src/enum.js';
import { ImmichTags } from 'src/repositories/metadata.repository.js';
import { BaseService } from 'src/services/base.service.js';
import {
  AssetUploadClassification,
  AssetUploadMatchSource,
  CLASSIFY_THRESHOLDS,
  ImageSignature,
  VisualRelation,
  compareImages,
  compareVideos,
  decideClassification,
  frameRotations,
  getFileNameStem,
  getImageDimensions,
  isOriginalLike,
  loadImageSignature,
  rotateSignature,
  signatureFromThumbhash,
  thumbhashFromSignature,
  thumbhashSimilarity,
  writeClassifyPreview,
} from 'src/utils/asset-classify.js';
import { getMyPartnerIds } from 'src/utils/asset.util.js';
import { mimeTypes } from 'src/utils/mime-types.js';
import { isSmartSearchEnabled } from 'src/utils/misc.js';

type Scope = { ownerId: string; partnerIds: string[] };
type CandidateRow = Awaited<ReturnType<BaseService['assetRepository']['getClassifyCandidates']>>[number];

export type ClassifyCandidateFile = {
  type: AssetType;
  width: number | null;
  height: number | null;
  fileSize: number;
  durationMs: number | null;
  originalLike: boolean;
  livePhotoCID: string | null;
  /** capture wall-clock time encoded as UTC (compares with asset.localDateTime) */
  localDateTime?: Date;
  /** capture instant, only when the file carries a time zone */
  dateTimeOriginal?: Date;
  tags: Partial<ImmichTags>;
};

type Verified = {
  row: CandidateRow;
  relation: VisualRelation;
  classification: AssetUploadClassification;
  isOwner: boolean;
  matchedBy: AssetUploadMatchSource;
};

const toLocalDate = (value: unknown) => {
  if (!(value instanceof ExifDateTime)) {
    return;
  }

  const { year, month, day, hour, minute, second, millisecond } = value;
  return new Date(Date.UTC(year, month - 1, day, hour, minute, second, millisecond ?? 0));
};

const toInstant = (value: unknown) => {
  if (value instanceof ExifDateTime && value.hasZone) {
    return value.toDate();
  }
};

const pixels = (width: number | null | undefined, height: number | null | undefined) =>
  width && height ? width * height : null;

@Injectable()
export class AssetClassifyService extends BaseService {
  async classifyUpload(
    auth: AuthDto,
    dto: AssetUploadClassifyDto,
    file: UploadFile,
  ): Promise<AssetUploadClassifyResponseDto> {
    try {
      await this.requireAccess({ auth, permission: Permission.AssetUpload, ids: [auth.user.id] });
      return await this.classify(auth, file, dto.filename || file.originalName);
    } finally {
      // the candidate is only analysed, never kept
      await this.storageRepository
        .unlink(file.originalPath)
        .catch((error) => this.logger.warn(`Unable to remove classify candidate ${file.originalPath}: ${error}`));
    }
  }

  private async classify(auth: AuthDto, file: UploadFile, fileName: string): Promise<AssetUploadClassifyResponseDto> {
    const ownerId = auth.user.id;
    const partnerIds = await getMyPartnerIds({ userId: ownerId, repository: this.partnerRepository });
    const scope: Scope = { ownerId, partnerIds };
    const candidate = await this.readCandidate(file, fileName);

    // 1. exact: same checksum as a visible asset
    const exactIds = await this.assetRepository.getClassifyIdsByChecksum(scope, file.checksum);
    const exactRows = this.ownFirst(await this.assetRepository.getClassifyCandidates(scope, exactIds), ownerId);
    if (exactRows.length > 0) {
      return this.respond(auth, file, candidate, {
        row: exactRows[0],
        classification: AssetUploadClassification.Exact,
        relation: { relation: 'same', similarity: 1, detail: 'same checksum' },
        isOwner: exactRows[0].ownerId === ownerId,
        matchedBy: AssetUploadMatchSource.Checksum,
      });
    }

    // 2. a previous version of an asset whose file was replaced by a better one
    const [history] = await this.assetRepository.getReplacedChecksumMatches(ownerId, [file.checksum]);
    if (history) {
      const [row] = await this.assetRepository.getClassifyCandidates(scope, [history.assetId]);
      if (row) {
        return this.respond(auth, file, candidate, {
          row,
          classification: AssetUploadClassification.SmallerOrSame,
          relation: { relation: 'same', similarity: 1, detail: 'previous version, already replaced by a better file' },
          isOwner: true,
          matchedBy: AssetUploadMatchSource.ReplaceHistory,
        });
      }
    }

    // 3. near copies and edits
    let verified: Verified[] = [];
    if (candidate.type === AssetType.Image) {
      verified = await this.findImageMatches(scope, file, fileName, candidate);
    } else if (candidate.type === AssetType.Video) {
      verified = await this.findVideoMatches(scope, fileName, candidate);
    }

    const best = this.pickBest(verified, ownerId);
    return this.respond(auth, file, candidate, best);
  }

  private ownFirst<T extends { ownerId: string; deletedAt: Date | null }>(rows: T[], ownerId: string) {
    const rank = (row: T) => (row.ownerId === ownerId ? 0 : 2) + (row.deletedAt ? 1 : 0);
    return rows.toSorted((a, b) => rank(a) - rank(b));
  }

  /**
   * Own matches win over partner matches. Among own: same before edited; a skip (a copy at least as good exists)
   * before a replace; then the highest similarity.
   */
  private pickBest(verified: Verified[], ownerId: string): Verified | undefined {
    const order = [
      AssetUploadClassification.SmallerOrSame,
      AssetUploadClassification.LargerOriginal,
      AssetUploadClassification.LargerOther,
      AssetUploadClassification.Edited,
    ];
    const rank = (v: Verified) =>
      (v.row.ownerId === ownerId ? 0 : 100) + order.indexOf(v.classification) * 10 + (v.row.deletedAt ? 1 : 0);
    return verified.toSorted((a, b) => rank(a) - rank(b) || b.relation.similarity - a.relation.similarity)[0];
  }

  private canReplace(row: CandidateRow, ownerId: string) {
    return (
      row.ownerId === ownerId &&
      !row.deletedAt &&
      !row.libraryId &&
      !row.isExternal &&
      !row.isVaultProtected &&
      !StorageCore.isAndroidMotionPath(row.originalPath)
    );
  }

  private async readCandidate(file: UploadFile, fileName: string): Promise<ClassifyCandidateFile> {
    const type = mimeTypes.assetType(fileName);
    const tags: Partial<ImmichTags> = await this.metadataRepository.readTags(file.originalPath).catch(() => ({}));

    let width: number | null = null;
    let height: number | null = null;
    let durationMs: number | null = null;
    if (type === AssetType.Video) {
      try {
        const { format, videoStreams } = await this.mediaRepository.probe(file.originalPath);
        const stream = videoStreams[0];
        if (stream) {
          const rotated = Math.abs(stream.rotation) === 90 || Math.abs(stream.rotation) === 270;
          width = rotated ? stream.height : stream.width;
          height = rotated ? stream.width : stream.height;
        }
        durationMs =
          Number.isFinite(format.duration) && format.duration > 0 ? Math.round(format.duration * 1000) : null;
      } catch (error) {
        this.logger.warn(`Unable to probe classify candidate: ${error}`);
      }
    } else if (type === AssetType.Image) {
      try {
        ({ width, height } = await getImageDimensions(file.originalPath));
      } catch {
        width = typeof tags.ImageWidth === 'number' ? tags.ImageWidth : null;
        height = typeof tags.ImageHeight === 'number' ? tags.ImageHeight : null;
      }
    }

    const date = tags.DateTimeOriginal ?? tags.CreationDate ?? tags.CreateDate;
    const cid = tags.ContentIdentifier || tags.MediaGroupUUID;
    return {
      type,
      width: width || null,
      height: height || null,
      fileSize: file.size,
      durationMs,
      originalLike: isOriginalLike(tags, type === AssetType.Video),
      livePhotoCID: typeof cid === 'string' && cid ? cid : null,
      localDateTime: toLocalDate(date),
      dateTimeOriginal: toInstant(date),
      tags,
    };
  }

  private async findImageMatches(
    scope: Scope,
    file: UploadFile,
    fileName: string,
    candidate: ClassifyCandidateFile,
  ): Promise<Verified[]> {
    const t = CLASSIFY_THRESHOLDS;
    let signature: ImageSignature;
    try {
      signature = await loadImageSignature(file.originalPath);
    } catch (error) {
      this.logger.warn(`Unable to decode classify candidate ${fileName}: ${error}`);
      return [];
    }

    const ids = new Set<string>();
    const add = (list: string[]) => {
      for (const id of list) {
        ids.add(id);
      }
    };

    add(
      await this.assetRepository.getClassifyIdsByDate(scope, {
        type: AssetType.Image,
        localDateTime: candidate.localDateTime,
        dateTimeOriginal: candidate.dateTimeOriginal,
        toleranceMs: t.dateToleranceMs,
        limit: 20,
      }),
    );

    const stem = getFileNameStem(fileName);
    if (stem) {
      add(await this.assetRepository.getClassifyIdsByFileName(scope, { type: AssetType.Image, stem, limit: 20 }));
    }

    add(await this.getThumbhashCandidates(scope, signature));
    add(await this.getClipCandidates(scope, file));

    const rows = await this.assetRepository.getClassifyCandidates(scope, [...ids]);
    const verified: Verified[] = [];
    for (const row of rows) {
      if (row.type !== AssetType.Image) {
        continue;
      }

      let library: ImageSignature;
      try {
        library = await loadImageSignature(row.previewPath ?? row.originalPath);
      } catch (error) {
        this.logger.debug(`Unable to decode library asset ${row.id} for classification: ${error}`);
        continue;
      }

      const relation = compareImages(signature, library);
      if (!relation) {
        continue;
      }

      const match = await this.toVerified(scope, row, relation, candidate, AssetUploadMatchSource.Visual);
      if (match) {
        verified.push(match);
      }
    }
    return verified;
  }

  private async getThumbhashCandidates(scope: Scope, signature: ImageSignature) {
    const t = CLASSIFY_THRESHOLDS;
    const ratio = Math.min(signature.width, signature.height) / Math.max(signature.width, signature.height);
    const rows = await this.assetRepository.getClassifyThumbhashes(scope, {
      minRatio: ratio * (1 - t.thumbhashAspectTolerance),
      maxRatio: Math.min(1, ratio * (1 + t.thumbhashAspectTolerance)),
      limit: 20_000,
    });
    if (rows.length === 0) {
      return [];
    }

    const own = await signatureFromThumbhash(await thumbhashFromSignature(signature));
    const scored: { id: string; score: number }[] = [];
    for (const row of rows) {
      try {
        const other = await signatureFromThumbhash(row.thumbhash);
        // fork: rotation — the repository ratio is already orientation-agnostic; score both frame shapes.
        const rotations = frameRotations(own, other, t.thumbhashAspectTolerance);
        if (rotations.length === 0) {
          continue;
        }
        const score = Math.max(
          ...rotations.map((rotation) => thumbhashSimilarity(rotateSignature(own, rotation), other)),
        );
        if (score >= t.thumbhashPrefilterNcc) {
          scored.push({ id: row.id, score });
        }
      } catch {
        // invalid thumbhash, ignore
      }
    }
    return scored
      .toSorted((a, b) => b.score - a.score)
      .slice(0, t.thumbhashCandidateLimit)
      .map(({ id }) => id);
  }

  /** Optional: nearest CLIP neighbours when smart search is enabled (finds crops). Failures are ignored. */
  private async getClipCandidates(scope: Scope, file: UploadFile) {
    const { machineLearning } = await this.getConfig({ withCache: true });
    if (!isSmartSearchEnabled(machineLearning)) {
      return [];
    }

    const previewPath = `${file.originalPath}.classify.jpg`;
    try {
      await writeClassifyPreview(file.originalPath, previewPath);
      const embedding = await this.machineLearningRepository.encodeImage(previewPath, machineLearning.clip);
      const rows = await this.assetRepository.getClassifyIdsByEmbedding(scope, {
        embedding,
        maxDistance: CLASSIFY_THRESHOLDS.clipMaxDistance,
        limit: CLASSIFY_THRESHOLDS.clipCandidateLimit,
      });
      return rows.map(({ id }) => id);
    } catch (error) {
      this.logger.debug(`CLIP candidates unavailable for classification: ${error}`);
      return [];
    } finally {
      await this.storageRepository.unlink(previewPath).catch(() => {});
    }
  }

  private async findVideoMatches(
    scope: Scope,
    fileName: string,
    candidate: ClassifyCandidateFile,
  ): Promise<Verified[]> {
    const t = CLASSIFY_THRESHOLDS;
    const byDate = new Set(
      await this.assetRepository.getClassifyIdsByDate(scope, {
        type: AssetType.Video,
        localDateTime: candidate.localDateTime,
        dateTimeOriginal: candidate.dateTimeOriginal,
        toleranceMs: t.dateToleranceMs,
        limit: 20,
      }),
    );
    const stem = getFileNameStem(fileName);
    const byName = stem
      ? await this.assetRepository.getClassifyIdsByFileName(scope, { type: AssetType.Video, stem, limit: 20 })
      : [];

    const rows = await this.assetRepository.getClassifyCandidates(scope, [...byDate.union(new Set(byName))]);
    const verified: Verified[] = [];
    for (const row of rows) {
      if (row.type !== AssetType.Video || candidate.width === null || candidate.height === null) {
        continue;
      }
      const relation = compareVideos(
        { width: candidate.width, height: candidate.height, durationMs: candidate.durationMs },
        { width: row.width, height: row.height, durationMs: row.duration },
        byDate.has(row.id),
      );
      if (!relation) {
        continue;
      }
      const match = await this.toVerified(scope, row, relation, candidate, AssetUploadMatchSource.Metadata);
      if (match) {
        verified.push(match);
      }
    }
    return verified;
  }

  private async getLibraryPixels(row: CandidateRow) {
    const fromAsset = pixels(row.width, row.height) ?? pixels(row.exifImageWidth, row.exifImageHeight);
    if (fromAsset || row.type !== AssetType.Image) {
      return fromAsset;
    }
    try {
      const { width, height } = await getImageDimensions(row.originalPath);
      return pixels(width, height);
    } catch {
      return null;
    }
  }

  private async toVerified(
    scope: Scope,
    row: CandidateRow,
    relation: VisualRelation,
    candidate: ClassifyCandidateFile,
    matchedBy: AssetUploadMatchSource,
  ): Promise<Verified | undefined> {
    const isOwner = row.ownerId === scope.ownerId;
    const classification = decideClassification({
      relation: relation.relation,
      // fork: rotation
      matchedRotation: relation.matchedRotation,
      isOwner,
      canReplace: this.canReplace(row, scope.ownerId),
      candidate: {
        pixels: pixels(candidate.width, candidate.height) ?? 0,
        fileSize: candidate.fileSize,
        originalLike: candidate.originalLike,
      },
      library: {
        pixels: await this.getLibraryPixels(row),
        fileSize: row.fileSizeInByte === null ? null : Number(row.fileSizeInByte),
      },
    });
    return classification ? { row, relation, classification, isOwner, matchedBy } : undefined;
  }

  private async respond(
    auth: AuthDto,
    file: UploadFile,
    candidate: ClassifyCandidateFile,
    match: Verified | undefined,
  ): Promise<AssetUploadClassifyResponseDto> {
    const base = {
      checksum: file.checksum.toString('base64'),
      isOriginalLike: candidate.originalLike,
      candidate: { width: candidate.width, height: candidate.height, fileSize: candidate.fileSize },
    };

    let livePhotoStillAssetId: string | undefined;
    if (candidate.type === AssetType.Video && candidate.livePhotoCID) {
      [livePhotoStillAssetId] = await this.assetRepository.getClassifyLivePhotoStills(
        auth.user.id,
        candidate.livePhotoCID,
      );
    }

    if (!match) {
      return {
        ...base,
        classification: AssetUploadClassification.New,
        canReplace: false,
        livePhotoMotionMissing: false,
        livePhotoStillAssetId,
        reason: livePhotoStillAssetId
          ? 'No match; this is the motion clip of a library live photo that has none'
          : 'No matching photo or video',
      };
    }

    const { row, relation, classification, isOwner, matchedBy } = match;
    const livePhotoMotionMissing =
      candidate.type === AssetType.Image &&
      !!candidate.livePhotoCID &&
      isOwner &&
      row.type === AssetType.Image &&
      !row.livePhotoVideoId &&
      classification !== AssetUploadClassification.Edited;

    let skipReason = 'Same photo or video, not higher resolution';
    if (!isOwner) {
      skipReason = 'Partner photo or video; partner matches are always skipped';
    } else if (matchedBy === AssetUploadMatchSource.ReplaceHistory) {
      skipReason = 'Previous version of a library file that was replaced by a better one';
    }

    const reasons: Record<AssetUploadClassification, string> = {
      [AssetUploadClassification.Exact]: 'Exact copy of a library file',
      [AssetUploadClassification.SmallerOrSame]: skipReason,
      [AssetUploadClassification.LargerOriginal]: 'Higher resolution camera original',
      // fork: rotation — explain why even a camera original needs review.
      [AssetUploadClassification.LargerOther]: relation.matchedRotation
        ? 'Higher resolution rotated copy; review required because replacement cannot rotate face boxes or crops'
        : this.canReplace(row, auth.user.id)
          ? 'Higher resolution, but not an original-looking file'
          : 'Higher resolution, but the library file cannot be replaced (trash, external library or protected)',
      [AssetUploadClassification.Edited]: 'Edited version of a library photo or video',
      [AssetUploadClassification.New]: 'No matching photo or video',
    };

    return {
      ...base,
      classification,
      assetId: row.id,
      matchedBy,
      // fork: rotation
      matchedRotation: relation.matchedRotation,
      isOwner,
      canReplace: isOwner && this.canReplace(row, auth.user.id),
      isTrashed: !!row.deletedAt,
      visibility: row.visibility,
      requiresUnlock: row.visibility === AssetVisibility.Locked || !!row.isVaultProtected,
      similarity: relation.similarity,
      match: {
        width: row.width,
        height: row.height,
        fileSize: row.fileSizeInByte === null ? null : Number(row.fileSizeInByte),
      },
      livePhotoMotionMissing,
      livePhotoStillAssetId,
      reason: `${reasons[classification]} (${relation.detail})`,
    };
  }
}
