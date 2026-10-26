// fork: filtered-upload replace mechanism
import { BadRequestException, ConflictException, InternalServerErrorException } from '@nestjs/common';
import { join } from 'node:path';
import type { UploadFile } from 'src/types.js';
import { StorageCore } from 'src/cores/storage.core.js';
import { AssetReplaceStatus } from 'src/dtos/asset-replace.dto.js';
import { AssetType, ChecksumAlgorithm, JobName, JobStatus } from 'src/enum.js';
import { AssetReplaceService } from 'src/services/asset-replace.service.js';
import { ASSET_REPLACE_HISTORY_KEY } from 'src/utils/asset-replace.js';
import { AuthFactory } from 'test/factories/auth.factory.js';
import { ServiceMocks, newTestService } from 'test/utils.js';

const oldChecksum = Buffer.from('1111111111111111111111111111111111111111', 'hex');
const newChecksum = Buffer.from('2222222222222222222222222222222222222222', 'hex');

describe(AssetReplaceService.name, () => {
  let sut: AssetReplaceService;
  let mocks: ServiceMocks;

  const auth = AuthFactory.create();
  const assetId = '00000000-0000-4000-8000-0000000000aa';

  const makeAsset = (overrides: Record<string, unknown> = {}) =>
    ({
      id: assetId,
      ownerId: auth.user.id,
      type: AssetType.Image,
      libraryId: null,
      isExternal: false,
      deletedAt: null,
      checksum: oldChecksum,
      checksumAlgorithm: ChecksumAlgorithm.sha1File,
      originalPath: '/data/library/user/2001/IMG_0001.jpg',
      originalFileName: 'IMG_0001.jpg',
      width: 1000,
      height: 750,
      exifInfo: { exifImageWidth: 1000, exifImageHeight: 750, orientation: null, fileSizeInByte: 100_000 },
      ...overrides,
    }) as any;

  const file: UploadFile = {
    uuid: 'upload-uuid',
    checksum: newChecksum,
    originalPath: '/data/upload/user/up/lo/upload-uuid.heic',
    originalName: 'IMG_0001-large.heic',
    size: 4_000_000,
  };

  const quarantinePath = () =>
    join(StorageCore.getMediaLocation(), 'quarantine', auth.user.id, `${oldChecksum.toString('hex')}.jpg`);

  beforeEach(() => {
    ({ sut, mocks } = newTestService(AssetReplaceService));
    mocks.access.asset.checkOwnerAccess.mockResolvedValue(new Set([assetId]));
    mocks.asset.getById.mockResolvedValue(makeAsset());
    mocks.asset.getUploadAssetIdByChecksum.mockResolvedValue(undefined);
    mocks.asset.getMetadataByKey.mockResolvedValue(undefined);
    mocks.asset.replaceOriginal.mockResolvedValue(true);
    mocks.storage.checkFileExists.mockResolvedValue(false);
    mocks.storage.rename.mockResolvedValue();
    mocks.crypto.hashFile.mockResolvedValue(oldChecksum);
  });

  it('should be defined', () => {
    expect(sut).toBeDefined();
  });

  describe('replaceAsset', () => {
    it('swaps the file, quarantines the old one and records history', async () => {
      await expect(sut.replaceAsset(auth, assetId, {}, file)).resolves.toEqual({
        id: assetId,
        status: AssetReplaceStatus.Replaced,
        checksum: newChecksum.toString('base64'),
        previousChecksum: oldChecksum.toString('base64'),
      });

      expect(mocks.storage.rename).toHaveBeenCalledWith('/data/library/user/2001/IMG_0001.jpg', quarantinePath());
      expect(mocks.crypto.hashFile).toHaveBeenCalledWith(quarantinePath());
      expect(mocks.asset.replaceOriginal).toHaveBeenCalledWith({
        id: assetId,
        originalPath: file.originalPath,
        checksum: newChecksum,
        fileSizeInByte: 4_000_000,
        history: {
          replacements: [
            {
              replacedAt: expect.any(String),
              previousChecksum: oldChecksum.toString('hex'),
              previousWidth: 1000,
              previousHeight: 750,
              previousFileSize: 100_000,
              previousMimeType: 'image/jpeg',
            },
          ],
        },
      });
      expect(mocks.job.queue).toHaveBeenCalledWith({
        name: JobName.AssetExtractMetadata,
        data: { id: assetId, source: 'replace' },
      });
      // the uploaded file is now the original: never cleaned up
      expect(mocks.job.queue).not.toHaveBeenCalledWith(expect.objectContaining({ name: JobName.FileDelete }));
      // never deletes media
      expect(mocks.storage.unlink).not.toHaveBeenCalled();
    });

    it('never changes the display name or other asset fields', async () => {
      await sut.replaceAsset(auth, assetId, { filename: 'other-name.heic' }, file);
      const [call] = mocks.asset.replaceOriginal.mock.calls[0];
      expect(Object.keys(call).toSorted()).toEqual(
        ['checksum', 'fileSizeInByte', 'history', 'id', 'originalPath'].toSorted(),
      );
      expect(mocks.asset.update).not.toHaveBeenCalled();
    });

    it('appends to an existing history', async () => {
      mocks.asset.getMetadataByKey.mockResolvedValue({
        key: ASSET_REPLACE_HISTORY_KEY,
        value: { replacements: [{ previousChecksum: 'aa' }] },
        updatedAt: new Date(),
      });
      await sut.replaceAsset(auth, assetId, {}, file);
      const [{ history }] = mocks.asset.replaceOriginal.mock.calls[0];
      expect((history as any).replacements).toHaveLength(2);
      expect((history as any).replacements[0]).toEqual({ previousChecksum: 'aa' });
    });

    it('uses a suffix instead of overwriting an existing quarantine file', async () => {
      mocks.storage.checkFileExists.mockResolvedValueOnce(true).mockResolvedValueOnce(false);
      await sut.replaceAsset(auth, assetId, {}, file);
      expect(mocks.storage.rename).toHaveBeenCalledWith(expect.any(String), quarantinePath().replace('.jpg', '+1.jpg'));
    });

    it('requires owner access (partner-owned assets cannot be replaced)', async () => {
      mocks.access.asset.checkOwnerAccess.mockResolvedValue(new Set());
      await expect(sut.replaceAsset(auth, assetId, {}, file)).rejects.toBeInstanceOf(BadRequestException);
      expect(mocks.access.asset.checkPartnerAccess).not.toHaveBeenCalled();
      expect(mocks.storage.rename).not.toHaveBeenCalled();
      expect(mocks.job.queue).toHaveBeenCalledWith({ name: JobName.FileDelete, data: { files: [file.originalPath] } });
    });

    it('rejects an asset owned by someone else', async () => {
      mocks.asset.getById.mockResolvedValue(makeAsset({ ownerId: 'someone-else' }));
      await expect(sut.replaceAsset(auth, assetId, {}, file)).rejects.toThrow('Only the owner');
      expect(mocks.storage.rename).not.toHaveBeenCalled();
    });

    it.each([
      ['external library assets', { libraryId: 'library-1', isExternal: true }, 'External library'],
      ['trashed assets', { deletedAt: new Date() }, 'Trashed'],
      ['a different media type', { type: AssetType.Video }, 'same type'],
      ['an identical file', { checksum: newChecksum }, 'identical'],
    ])('rejects %s', async (_, overrides, message) => {
      mocks.asset.getById.mockResolvedValue(makeAsset(overrides));
      await expect(sut.replaceAsset(auth, assetId, {}, file)).rejects.toThrow(message);
      expect(mocks.storage.rename).not.toHaveBeenCalled();
      expect(mocks.asset.replaceOriginal).not.toHaveBeenCalled();
      expect(mocks.job.queue).toHaveBeenCalledWith({ name: JobName.FileDelete, data: { files: [file.originalPath] } });
    });

    it('rejects a file that already exists as another asset', async () => {
      mocks.asset.getUploadAssetIdByChecksum.mockResolvedValue('other-asset');
      await expect(sut.replaceAsset(auth, assetId, {}, file)).rejects.toBeInstanceOf(ConflictException);
      expect(mocks.storage.rename).not.toHaveBeenCalled();
    });

    it('enforces the quota on the size increase', async () => {
      const limited = AuthFactory.create({ quotaSizeInBytes: 1_000_000, quotaUsageInBytes: 900_000 });
      mocks.asset.getById.mockResolvedValue(makeAsset({ ownerId: limited.user.id }));
      await expect(sut.replaceAsset(limited, assetId, {}, file)).rejects.toThrow('Quota');
    });

    it('moves the original back and aborts when the quarantined hash does not match', async () => {
      mocks.crypto.hashFile.mockResolvedValue(Buffer.from('3333333333333333333333333333333333333333', 'hex'));
      await expect(sut.replaceAsset(auth, assetId, {}, file)).rejects.toBeInstanceOf(InternalServerErrorException);
      expect(mocks.storage.rename).toHaveBeenNthCalledWith(1, '/data/library/user/2001/IMG_0001.jpg', quarantinePath());
      expect(mocks.storage.rename).toHaveBeenNthCalledWith(2, quarantinePath(), '/data/library/user/2001/IMG_0001.jpg');
      expect(mocks.asset.replaceOriginal).not.toHaveBeenCalled();
      expect(mocks.storage.unlink).not.toHaveBeenCalled();
    });

    it('moves the original back when the quarantined file cannot be hashed', async () => {
      mocks.crypto.hashFile.mockRejectedValue(new Error('EIO'));
      await expect(sut.replaceAsset(auth, assetId, {}, file)).rejects.toBeInstanceOf(InternalServerErrorException);
      expect(mocks.storage.rename).toHaveBeenNthCalledWith(2, quarantinePath(), '/data/library/user/2001/IMG_0001.jpg');
      expect(mocks.asset.replaceOriginal).not.toHaveBeenCalled();
    });

    it('copies, verifies and only then removes the source across devices', async () => {
      mocks.storage.rename.mockRejectedValueOnce(Object.assign(new Error('cross-device'), { code: 'EXDEV' }));
      mocks.storage.copyFile.mockResolvedValue();
      mocks.storage.unlink.mockResolvedValue();
      await sut.replaceAsset(auth, assetId, {}, file);
      expect(mocks.storage.copyFile).toHaveBeenCalledWith('/data/library/user/2001/IMG_0001.jpg', quarantinePath());
      expect(mocks.crypto.hashFile).toHaveBeenCalledWith(quarantinePath());
      expect(mocks.storage.unlink).toHaveBeenCalledWith('/data/library/user/2001/IMG_0001.jpg');
    });

    it('keeps the source when a cross-device copy is corrupt', async () => {
      mocks.storage.rename.mockRejectedValueOnce(Object.assign(new Error('cross-device'), { code: 'EXDEV' }));
      mocks.storage.copyFile.mockResolvedValue();
      mocks.storage.unlink.mockResolvedValue();
      mocks.crypto.hashFile.mockResolvedValue(Buffer.from('3333333333333333333333333333333333333333', 'hex'));
      await expect(sut.replaceAsset(auth, assetId, {}, file)).rejects.toBeInstanceOf(InternalServerErrorException);
      expect(mocks.storage.unlink).toHaveBeenCalledTimes(1);
      expect(mocks.storage.unlink).toHaveBeenCalledWith(quarantinePath());
    });

    it('restores the original from quarantine when the database update fails', async () => {
      mocks.asset.replaceOriginal.mockRejectedValue(new Error('db down'));
      await expect(sut.replaceAsset(auth, assetId, {}, file)).rejects.toThrow('db down');
      expect(mocks.storage.rename).toHaveBeenNthCalledWith(2, quarantinePath(), '/data/library/user/2001/IMG_0001.jpg');
      expect(mocks.job.queue).toHaveBeenCalledWith({ name: JobName.FileDelete, data: { files: [file.originalPath] } });
      expect(mocks.job.queue).not.toHaveBeenCalledWith(expect.objectContaining({ name: JobName.AssetExtractMetadata }));
    });
  });

  describe('onJobSuccess (replace chain)', () => {
    it('queues thumbnails after the storage template step', async () => {
      await sut.onJobSuccess({
        job: { name: JobName.StorageTemplateMigrationSingle, data: { id: assetId, source: 'replace' } },
        response: JobStatus.Skipped,
      });
      expect(mocks.job.queue).toHaveBeenCalledWith({
        name: JobName.AssetGenerateThumbnails,
        data: { id: assetId, source: 'replace' },
      });
    });

    it('queues smart search, OCR and transcoding after thumbnails, but no face detection', async () => {
      mocks.asset.getById.mockResolvedValue(makeAsset({ type: AssetType.Video, isEdited: false }));
      await sut.onJobSuccess({
        job: { name: JobName.AssetGenerateThumbnails, data: { id: assetId, source: 'replace' } },
        response: JobStatus.Success,
      });
      const [jobs] = mocks.job.queueAll.mock.calls[0];
      expect(jobs.map(({ name }) => name)).toEqual([JobName.SmartSearch, JobName.Ocr, JobName.AssetEncodeVideo]);
    });

    it('regenerates edited thumbnails for edited assets', async () => {
      mocks.asset.getById.mockResolvedValue(makeAsset({ isEdited: true }));
      await sut.onJobSuccess({
        job: { name: JobName.AssetGenerateThumbnails, data: { id: assetId, source: 'replace' } },
        response: JobStatus.Success,
      });
      const [jobs] = mocks.job.queueAll.mock.calls[0];
      expect(jobs.map(({ name }) => name)).toEqual([
        JobName.SmartSearch,
        JobName.Ocr,
        JobName.AssetEditThumbnailGeneration,
      ]);
    });

    it('ignores other sources and failures', async () => {
      await sut.onJobSuccess({
        job: { name: JobName.StorageTemplateMigrationSingle, data: { id: assetId, source: 'upload' } },
        response: JobStatus.Success,
      });
      await sut.onJobSuccess({
        job: { name: JobName.StorageTemplateMigrationSingle, data: { id: assetId, source: 'replace' } },
        response: JobStatus.Failed,
      });
      expect(mocks.job.queue).not.toHaveBeenCalled();
      expect(mocks.job.queueAll).not.toHaveBeenCalled();
    });
  });
});
