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
import { mapAsset } from 'src/dtos/asset-response.dto.js';
import { AuthDto } from 'src/dtos/auth.dto.js';
import { AssetType, ChecksumAlgorithm, JobName, JobStatus, Permission } from 'src/enum.js';
import { BaseService } from 'src/services/base.service.js';
import { isGranted } from 'src/utils/access.js';
import {
  ASSET_REPLACE_HISTORY_KEY,
  ASSET_REPLACE_QUARANTINE_FOLDER,
  AssetReplaceHistoryEntry,
  getOrientedDimensions,
  toReplaceHistory,
} from 'src/utils/asset-replace.js';
import { mimeTypes } from 'src/utils/mime-types.js';

/** link() errors that mean "hard links are not possible here", so a copy is made instead */
const NO_LINK_ERRORS = new Set(['EXDEV', 'EPERM', 'ENOTSUP', 'EOPNOTSUPP', 'EMLINK', 'ENOSYS']);
const MAX_QUARANTINE_NAMES = 1000;

type ReplaceJobData = { id?: string; source?: JobSource } | undefined;

@Injectable()
export class AssetReplaceService extends BaseService {
  static getQuarantineFolder(userId: string) {
    return join(StorageCore.getMediaLocation(), ASSET_REPLACE_QUARANTINE_FOLDER, userId);
  }

  async replaceAsset(
    auth: AuthDto,
    id: string,
    dto: AssetReplaceDto,
    file: UploadFile,
    sidecarFile?: UploadFile,
  ): Promise<AssetReplaceResponseDto> {
    let committed = false;
    try {
      // a replace uploads a file: API keys need asset.upload as well as asset.update
      if (auth.apiKey && !isGranted({ requested: [Permission.AssetUpload], current: auth.apiKey.permissions })) {
        throw new ForbiddenException(`Missing required permission: ${Permission.AssetUpload}`);
      }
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
      this.validateFilename(dto.filename, file);

      const previousSize = asset.exifInfo?.fileSizeInByte ?? 0;
      this.requireQuota(auth, file.size - previousSize);

      const duplicateId = await this.assetRepository.getUploadAssetIdByChecksum(auth.user.id, file.checksum);
      if (duplicateId) {
        throw new ConflictException(`This file already exists as asset ${duplicateId}`);
      }

      const previousDimensions = getOrientedDimensions(asset.exifInfo) ?? {
        width: asset.width,
        height: asset.height,
      };
      const existingHistory = await this.assetRepository.getMetadataByKey(id, ASSET_REPLACE_HISTORY_KEY);
      const history = toReplaceHistory(existingHistory?.value);
      const entry: AssetReplaceHistoryEntry = {
        replacedAt: new Date().toISOString(),
        previousChecksum: asset.checksum.toString('base64'),
        previousWidth: previousDimensions.width ?? null,
        previousHeight: previousDimensions.height ?? null,
        previousFileSize: asset.exifInfo?.fileSizeInByte ?? null,
        previousMimeType: mimeTypes.lookup(asset.originalPath) || null,
      };
      history.replacements.push(entry);
      history.rescalePending = true;

      // 1. durable, verified copy (or hard link) in quarantine; the original stays where it is
      const quarantinePath = await this.quarantine(asset.ownerId, asset.originalPath, asset.checksum);

      // 2. swap the database row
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
        // nothing points to the quarantine copy and the original never moved: only the copy goes
        await this.removeQuarantineCopy(quarantinePath);
        throw error;
      }

      committed = true;

      // 3. release the old path; the verified copy is in quarantine
      try {
        await this.storageRepository.unlink(asset.originalPath);
      } catch (error: Error | any) {
        this.logger.error(`Unable to remove ${asset.originalPath} after replacing asset ${id}: ${error}`);
      }

      await this.userRepository.updateUsage(asset.ownerId, file.size - previousSize);
      this.logger.log(`Replaced file of asset ${id}; previous file quarantined at ${quarantinePath}`);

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
    } finally {
      if (sidecarFile) {
        // a replace never uses a sidecar; don't leave the uploaded part behind
        await this.jobRepository.queue({ name: JobName.FileDelete, data: { files: [sidecarFile.originalPath] } });
      }
    }
  }

  /**
   * Continue the replace chain with the existing background jobs:
   * metadata (fill-only) -> storage template -> thumbnails -> smart search / OCR / transcode -> client update.
   * A failed step does not stop the chain: thumbnails are generated whatever the storage template outcome.
   * Face detection is intentionally not queued: faces are kept and rescaled.
   */
  @OnEvent({ name: 'JobSuccess' })
  async onJobSuccess({ job, response }: ArgOf<'JobSuccess'>) {
    const failed = response === JobStatus.Failed;
    await this.continueChain(job.name, job.data as ReplaceJobData, failed);
  }

  @OnEvent({ name: 'JobError' })
  async onJobError({ job }: ArgOf<'JobError'>) {
    await this.continueChain(job.name, job.data as ReplaceJobData, true);
  }

  private async continueChain(name: JobName, data: ReplaceJobData, failed: boolean) {
    if (data?.source !== 'replace' || !data.id) {
      return;
    }

    const { id } = data;
    switch (name) {
      case JobName.AssetExtractMetadata: {
        // on success the metadata job queues the storage template step itself
        if (failed) {
          await this.jobRepository.queue({
            name: JobName.StorageTemplateMigrationSingle,
            data: { id, source: 'replace' },
          });
        }
        break;
      }

      case JobName.StorageTemplateMigrationSingle: {
        await this.jobRepository.queue({ name: JobName.AssetGenerateThumbnails, data: { id, source: 'replace' } });
        break;
      }

      case JobName.AssetGenerateThumbnails: {
        const [asset] = await this.assetRepository.getByIdsWithAllRelationsButStacks([id]);
        if (!asset) {
          break;
        }

        if (!failed) {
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
        }

        // end of the chain: let web clients refresh the asset (same event as a metadata edit)
        this.websocketRepository.clientSend(
          'on_asset_update',
          asset.ownerId,
          mapAsset(asset, { auth: { user: { id: asset.ownerId } } as AuthDto }),
        );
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

  /** dto.filename is optional; when given it must describe the uploaded part (it never renames the asset). */
  private validateFilename(filename: string | undefined, file: UploadFile) {
    if (filename === undefined) {
      return;
    }
    const extension = extname(filename).toLowerCase();
    if (!extension || extension !== extname(file.originalPath).toLowerCase()) {
      throw new BadRequestException('The filename does not match the uploaded file type');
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
   * Puts a verified, durable copy of the current original at <media>/quarantine/<userId>/<sha1><ext>
   * (hard link on the same device, exclusive copy otherwise). Existing files are never overwritten: a taken
   * name gets a +N suffix. The original is not touched. Nothing in the database points to the copy.
   */
  private async quarantine(ownerId: string, originalPath: string, checksum: Buffer): Promise<string> {
    const folder = AssetReplaceService.getQuarantineFolder(ownerId);
    this.storageRepository.mkdirSync(folder);

    const extension = extname(originalPath).toLowerCase();
    const base = checksum.toString('hex');
    let target: string | undefined;
    for (let i = 0; i < MAX_QUARANTINE_NAMES && !target; i++) {
      const candidate = join(folder, i === 0 ? `${base}${extension}` : `${base}+${i}${extension}`);
      if (await this.createExclusive(originalPath, candidate)) {
        target = candidate;
      }
    }
    if (!target) {
      throw new InternalServerErrorException(`No free quarantine file name for ${originalPath}`);
    }

    try {
      await this.storageRepository.fsync(target);
      await this.storageRepository.fsync(folder);

      let actual: Buffer | undefined;
      try {
        actual = await this.cryptoRepository.hashFile(target);
      } catch (error: Error | any) {
        this.logger.error(`Unable to hash ${target}: ${error}`);
      }

      if (!actual?.equals(checksum)) {
        throw new InternalServerErrorException(
          `Checksum mismatch for the quarantine copy of ${originalPath}; expected ${checksum.toString('hex')}, got ${actual?.toString('hex') ?? 'no hash'}. Nothing was replaced.`,
        );
      }
    } catch (error) {
      await this.removeQuarantineCopy(target);
      throw error;
    }

    return target;
  }

  /** Returns false when the target name is taken. Never overwrites. */
  private async createExclusive(source: string, target: string): Promise<boolean> {
    try {
      try {
        await this.storageRepository.linkFile(source, target);
      } catch (error: Error | any) {
        if (!NO_LINK_ERRORS.has(error?.code)) {
          throw error;
        }
        await this.storageRepository.copyFileExclusive(source, target);
      }
      return true;
    } catch (error: Error | any) {
      if (error?.code === 'EEXIST') {
        return false;
      }
      throw error;
    }
  }

  /** The quarantine copy is a second name/copy of a file that still exists at its original path. */
  private async removeQuarantineCopy(path: string) {
    try {
      await this.storageRepository.unlink(path);
    } catch (error: Error | any) {
      this.logger.error(`Unable to remove quarantine copy ${path}: ${error}`);
    }
  }
}
