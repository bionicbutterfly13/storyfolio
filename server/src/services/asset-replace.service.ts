// fork: filtered-upload replace mechanism.
// Swaps only the binary of an owned asset; see .planning/specs/filtered-upload-SPEC.md, "Replace mechanism".
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  InternalServerErrorException,
  NotFoundException,
} from '@nestjs/common';
import { extname, join } from 'node:path';
import type { ArgOf } from 'src/repositories/event.repository.js';
import type { JobItem, JobSource, UploadFile } from 'src/types.js';
import { StorageCore } from 'src/cores/storage.core.js';
import { OnEvent } from 'src/decorators.js';
import { AssetReplaceDto, AssetReplaceResponseDto, AssetReplaceStatus } from 'src/dtos/asset-replace.dto.js';
import { AuthDto } from 'src/dtos/auth.dto.js';
import { AssetType, ChecksumAlgorithm, JobName, JobStatus, Permission } from 'src/enum.js';
import { BaseService } from 'src/services/base.service.js';
import {
  ASSET_REPLACE_HISTORY_KEY,
  ASSET_REPLACE_QUARANTINE_FOLDER,
  AssetReplaceHistoryEntry,
  getOrientedDimensions,
  toReplaceHistory,
} from 'src/utils/asset-replace.js';
import { mimeTypes } from 'src/utils/mime-types.js';

@Injectable()
export class AssetReplaceService extends BaseService {
  static getQuarantineFolder(userId: string) {
    return join(StorageCore.getMediaLocation(), ASSET_REPLACE_QUARANTINE_FOLDER, userId);
  }

  async replaceAsset(
    auth: AuthDto,
    id: string,
    _dto: AssetReplaceDto,
    file: UploadFile,
  ): Promise<AssetReplaceResponseDto> {
    let committed = false;
    try {
      await this.requireAccess({ auth, permission: Permission.AssetUpdate, ids: [id] });

      const asset = await this.assetRepository.getById(id, { exifInfo: true });
      if (!asset) {
        throw new NotFoundException('Asset not found');
      }

      // owner only: partner, album and shared-link access can never replace a file
      if (asset.ownerId !== auth.user.id) {
        throw new ForbiddenException('Only the owner can replace an asset file');
      }

      this.validateReplace(asset, file);

      const previousSize = asset.exifInfo?.fileSizeInByte ?? 0;
      this.requireQuota(auth, file.size - previousSize);

      const duplicateId = await this.assetRepository.getUploadAssetIdByChecksum(auth.user.id, file.checksum);
      if (duplicateId) {
        throw new ConflictException(`This file already exists as asset ${duplicateId}`);
      }

      const quarantinePath = await this.quarantine(asset.ownerId, asset.originalPath, asset.checksum);

      const previousDimensions = getOrientedDimensions(asset.exifInfo) ?? {
        width: asset.width,
        height: asset.height,
      };
      const existingHistory = await this.assetRepository.getMetadataByKey(id, ASSET_REPLACE_HISTORY_KEY);
      const history = toReplaceHistory(existingHistory?.value);
      const entry: AssetReplaceHistoryEntry = {
        replacedAt: new Date().toISOString(),
        previousChecksum: asset.checksum.toString('hex'),
        previousWidth: previousDimensions.width ?? null,
        previousHeight: previousDimensions.height ?? null,
        previousFileSize: asset.exifInfo?.fileSizeInByte ?? null,
        previousMimeType: mimeTypes.lookup(asset.originalPath) || null,
      };
      history.replacements.push(entry);

      try {
        const updated = await this.assetRepository.replaceOriginal({
          id,
          originalPath: file.originalPath,
          checksum: file.checksum,
          fileSizeInByte: file.size,
          history,
        });
        if (!updated) {
          throw new NotFoundException('Asset not found');
        }
      } catch (error) {
        // put the original back where it was; the asset row still points there
        await this.restoreFromQuarantine(quarantinePath, asset.originalPath, asset.checksum);
        throw error;
      }

      committed = true;
      this.logger.log(`Replaced file of asset ${id}; previous file quarantined`);

      await this.jobRepository.queue({ name: JobName.AssetExtractMetadata, data: { id, source: 'replace' } });

      return {
        id,
        status: AssetReplaceStatus.Replaced,
        checksum: file.checksum.toString('base64'),
        previousChecksum: asset.checksum.toString('base64'),
      };
    } catch (error) {
      if (!committed) {
        // only the just-uploaded file, never a library original
        await this.jobRepository.queue({ name: JobName.FileDelete, data: { files: [file.originalPath] } });
      }
      throw error;
    }
  }

  /**
   * Continue the replace chain with the existing background jobs:
   * metadata (fill-only) -> storage template -> thumbnails -> smart search / OCR / transcode.
   * Face detection is intentionally not queued: faces are kept and rescaled.
   */
  @OnEvent({ name: 'JobSuccess' })
  async onJobSuccess({ job, response }: ArgOf<'JobSuccess'>) {
    if (response !== JobStatus.Success && response !== JobStatus.Skipped) {
      return;
    }

    const data = job.data as { id?: string; source?: JobSource } | undefined;
    if (data?.source !== 'replace' || !data.id) {
      return;
    }

    const { id } = data;
    switch (job.name) {
      case JobName.StorageTemplateMigrationSingle: {
        await this.jobRepository.queue({ name: JobName.AssetGenerateThumbnails, data: { id, source: 'replace' } });
        break;
      }

      case JobName.AssetGenerateThumbnails: {
        const asset = await this.assetRepository.getById(id);
        if (!asset) {
          break;
        }

        const jobs: JobItem[] = [
          { name: JobName.SmartSearch, data: { id } },
          { name: JobName.Ocr, data: { id } },
        ];
        if (asset.type === AssetType.Video) {
          jobs.push({ name: JobName.AssetEncodeVideo, data: { id } });
        }
        if (asset.isEdited) {
          // regenerates edited thumbnails and the edited width/height from the rescaled edits
          jobs.push({ name: JobName.AssetEditThumbnailGeneration, data: { id } });
        }
        await this.jobRepository.queueAll(jobs);
        break;
      }

      // no default
    }
  }

  private validateReplace(
    asset: {
      type: AssetType;
      libraryId: string | null;
      isExternal: boolean;
      deletedAt: Date | null;
      checksum: Buffer;
      checksumAlgorithm: ChecksumAlgorithm;
      originalPath: string;
    },
    file: UploadFile,
  ) {
    if (asset.libraryId || asset.isExternal || asset.checksumAlgorithm !== ChecksumAlgorithm.sha1File) {
      throw new BadRequestException('External library assets cannot be replaced');
    }

    if (asset.deletedAt) {
      throw new BadRequestException('Trashed assets cannot be replaced');
    }

    if (StorageCore.isAndroidMotionPath(asset.originalPath)) {
      throw new BadRequestException('Embedded motion photo videos cannot be replaced');
    }

    const type = mimeTypes.assetType(file.originalPath);
    if (type !== asset.type) {
      throw new BadRequestException(`A ${asset.type.toLowerCase()} can only be replaced by a file of the same type`);
    }

    if (asset.checksum.equals(file.checksum)) {
      throw new BadRequestException('The new file is identical to the current file');
    }
  }

  private requireQuota(auth: AuthDto, delta: number) {
    if (delta <= 0 || auth.user.quotaSizeInBytes === null) {
      return;
    }
    if (auth.user.quotaSizeInBytes < auth.user.quotaUsageInBytes + delta) {
      throw new BadRequestException('Quota has been exceeded!');
    }
  }

  /**
   * Moves (never deletes) the current original into <media>/quarantine/<userId>/<sha1><ext>
   * and verifies its sha1 at the new location. Nothing in the database points to it.
   */
  private async quarantine(ownerId: string, originalPath: string, checksum: Buffer): Promise<string> {
    const folder = AssetReplaceService.getQuarantineFolder(ownerId);
    this.storageRepository.mkdirSync(folder);

    const extension = extname(originalPath).toLowerCase();
    const base = checksum.toString('hex');
    let target = join(folder, `${base}${extension}`);
    for (let i = 1; await this.storageRepository.checkFileExists(target); i++) {
      target = join(folder, `${base}+${i}${extension}`);
    }

    await this.moveVerified(originalPath, target, checksum);
    return target;
  }

  private async restoreFromQuarantine(quarantinePath: string, originalPath: string, checksum: Buffer) {
    try {
      await this.moveVerified(quarantinePath, originalPath, checksum);
    } catch (error: Error | any) {
      this.logger.error(
        `Unable to restore ${originalPath} from quarantine (${quarantinePath}); the file is still in quarantine: ${error}`,
      );
    }
  }

  private async moveVerified(source: string, target: string, checksum: Buffer) {
    let copied = false;
    try {
      await this.storageRepository.rename(source, target);
    } catch (error: Error | any) {
      if (error?.code !== 'EXDEV') {
        throw error;
      }
      await this.storageRepository.copyFile(source, target);
      copied = true;
    }

    let actual: Buffer | undefined;
    try {
      actual = await this.cryptoRepository.hashFile(target);
    } catch (error: Error | any) {
      this.logger.error(`Unable to hash ${target}: ${error}`);
    }

    if (!actual?.equals(checksum)) {
      if (copied) {
        // the source is untouched; the bad copy is not media, remove it
        await this.storageRepository.unlink(target);
      } else {
        await this.storageRepository.rename(target, source);
      }
      throw new InternalServerErrorException(
        `Checksum mismatch after moving ${source}; expected ${checksum.toString('hex')}, got ${actual?.toString('hex') ?? 'no hash'}. Nothing was replaced.`,
      );
    }

    if (copied) {
      await this.storageRepository.unlink(source);
    }
  }
}
