// fork: filtered-upload replace mechanism
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  InternalServerErrorException,
} from '@nestjs/common';
import { join } from 'node:path';
import type { UploadFile } from 'src/types.js';
import { StorageCore } from 'src/cores/storage.core.js';
import { AssetReplaceStatus } from 'src/dtos/asset-replace.dto.js';
import { AssetType, ChecksumAlgorithm, JobName, JobStatus, Permission } from 'src/enum.js';
import { AssetReplaceService } from 'src/services/asset-replace.service.js';
import { ASSET_REPLACE_HISTORY_KEY } from 'src/utils/asset-replace.js';
import { AuthFactory } from 'test/factories/auth.factory.js';
import { ServiceMocks, newTestService } from 'test/utils.js';

const oldChecksum = Buffer.from('1111111111111111111111111111111111111111', 'hex');
const newChecksum = Buffer.from('2222222222222222222222222222222222222222', 'hex');

const exdev = () => Object.assign(new Error('cross-device'), { code: 'EXDEV' });
const eexist = () => Object.assign(new Error('exists'), { code: 'EEXIST' });
const replaceJob = (name: JobName) =>
  ({ name, data: { id: '00000000-0000-4000-8000-0000000000aa', source: 'replace' } }) as any;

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
    mocks.storage.linkFile.mockResolvedValue();
    mocks.storage.copyFileExclusive.mockResolvedValue();
    mocks.storage.fsync.mockResolvedValue();
    mocks.storage.unlink.mockResolvedValue();
    mocks.crypto.hashFile.mockResolvedValue(oldChecksum);
    mocks.user.updateUsage.mockResolvedValue();
  });

  const original = '/data/library/user/2001/IMG_0001.jpg';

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

      expect(mocks.storage.linkFile).toHaveBeenCalledWith(original, quarantinePath());
      expect(mocks.crypto.hashFile).toHaveBeenCalledWith(quarantinePath());
      expect(mocks.asset.replaceOriginal).toHaveBeenCalledWith({
        id: assetId,
        originalPath: file.originalPath,
        checksum: newChecksum,
        fileSizeInByte: 4_000_000,
        history: {
          rescalePending: true,
          replacements: [
            {
              replacedAt: expect.any(String),
              // same encoding as the API response
              previousChecksum: oldChecksum.toString('base64'),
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
      // the old path is released only after the database points to the new file
      expect(mocks.storage.unlink).toHaveBeenCalledTimes(1);
      expect(mocks.storage.unlink).toHaveBeenCalledWith(original);
      // a rename could overwrite an existing file; it is never used
      expect(mocks.storage.rename).not.toHaveBeenCalled();
    });

    it('commits the database swap only after the quarantine copy is durable and verified', async () => {
      const order: string[] = [];
      mocks.storage.linkFile.mockImplementation(() => {
        order.push('link');
        return Promise.resolve();
      });
      mocks.storage.fsync.mockImplementation((path: string) => {
        order.push(`fsync ${path === quarantinePath() ? 'file' : 'folder'}`);
        return Promise.resolve();
      });
      mocks.crypto.hashFile.mockImplementation(() => {
        order.push('hash');
        return Promise.resolve(oldChecksum);
      });
      mocks.asset.replaceOriginal.mockImplementation(() => {
        order.push('commit');
        return Promise.resolve(true);
      });
      mocks.storage.unlink.mockImplementation((path: string) => {
        order.push(`unlink ${path}`);
        return Promise.resolve();
      });

      await sut.replaceAsset(auth, assetId, {}, file);
      expect(order).toEqual(['link', 'fsync file', 'fsync folder', 'hash', 'commit', `unlink ${original}`]);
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

    it('picks a new name instead of overwriting an existing quarantine file', async () => {
      mocks.storage.linkFile.mockRejectedValueOnce(eexist()).mockResolvedValueOnce();
      await sut.replaceAsset(auth, assetId, {}, file);
      expect(mocks.storage.linkFile).toHaveBeenNthCalledWith(1, original, quarantinePath());
      expect(mocks.storage.linkFile).toHaveBeenNthCalledWith(2, original, quarantinePath().replace('.jpg', '+1.jpg'));
      expect(mocks.crypto.hashFile).toHaveBeenCalledWith(quarantinePath().replace('.jpg', '+1.jpg'));
    });

    it('copies exclusively (never overwriting) across devices', async () => {
      mocks.storage.linkFile.mockRejectedValue(exdev());
      mocks.storage.copyFileExclusive.mockRejectedValueOnce(eexist()).mockResolvedValueOnce();
      await sut.replaceAsset(auth, assetId, {}, file);
      expect(mocks.storage.copyFileExclusive).toHaveBeenNthCalledWith(1, original, quarantinePath());
      expect(mocks.storage.copyFileExclusive).toHaveBeenNthCalledWith(
        2,
        original,
        quarantinePath().replace('.jpg', '+1.jpg'),
      );
      expect(mocks.storage.fsync).toHaveBeenCalledWith(quarantinePath().replace('.jpg', '+1.jpg'));
      expect(mocks.storage.unlink).toHaveBeenCalledWith(original);
    });

    it('requires owner access (partner-owned assets cannot be replaced)', async () => {
      mocks.access.asset.checkOwnerAccess.mockResolvedValue(new Set());
      await expect(sut.replaceAsset(auth, assetId, {}, file)).rejects.toBeInstanceOf(BadRequestException);
      expect(mocks.access.asset.checkPartnerAccess).not.toHaveBeenCalled();
      expect(mocks.storage.linkFile).not.toHaveBeenCalled();
      expect(mocks.job.queue).toHaveBeenCalledWith({ name: JobName.FileDelete, data: { files: [file.originalPath] } });
    });

    it('requires the asset.upload permission in addition to asset.update for API keys', async () => {
      const keyAuth = AuthFactory.from({ id: auth.user.id })
        .apiKey({ permissions: [Permission.AssetUpdate] })
        .build();
      await expect(sut.replaceAsset(keyAuth, assetId, {}, file)).rejects.toBeInstanceOf(ForbiddenException);
      expect(mocks.storage.linkFile).not.toHaveBeenCalled();
      expect(mocks.asset.replaceOriginal).not.toHaveBeenCalled();

      const fullKey = AuthFactory.from({ id: auth.user.id })
        .apiKey({ permissions: [Permission.AssetUpdate, Permission.AssetUpload] })
        .build();
      await expect(sut.replaceAsset(fullKey, assetId, {}, file)).resolves.toMatchObject({ id: assetId });
    });

    it('rejects an asset owned by someone else', async () => {
      mocks.asset.getById.mockResolvedValue(makeAsset({ ownerId: 'someone-else' }));
      await expect(sut.replaceAsset(auth, assetId, {}, file)).rejects.toThrow('Only the owner');
      expect(mocks.storage.linkFile).not.toHaveBeenCalled();
    });

    it.each([
      ['external library assets', { libraryId: 'library-1', isExternal: true }, 'External library'],
      ['trashed assets', { deletedAt: new Date() }, 'Trashed'],
      ['a different media type', { type: AssetType.Video }, 'same type'],
      ['an identical file', { checksum: newChecksum }, 'identical'],
    ])('rejects %s', async (_, overrides, message) => {
      mocks.asset.getById.mockResolvedValue(makeAsset(overrides));
      await expect(sut.replaceAsset(auth, assetId, {}, file)).rejects.toThrow(message);
      expect(mocks.storage.linkFile).not.toHaveBeenCalled();
      expect(mocks.asset.replaceOriginal).not.toHaveBeenCalled();
      expect(mocks.job.queue).toHaveBeenCalledWith({ name: JobName.FileDelete, data: { files: [file.originalPath] } });
    });

    it('honors dto.filename: accepted when it names the uploaded file type', async () => {
      await expect(sut.replaceAsset(auth, assetId, { filename: 'IMG_0001-large.HEIC' }, file)).resolves.toMatchObject({
        id: assetId,
      });
    });

    it.each(['other-name.jpg', 'clip.mp4', 'no-extension'])(
      'honors dto.filename: rejects %s when it does not match the uploaded file',
      async (filename) => {
        await expect(sut.replaceAsset(auth, assetId, { filename }, file)).rejects.toThrow('filename');
        expect(mocks.storage.linkFile).not.toHaveBeenCalled();
        expect(mocks.asset.replaceOriginal).not.toHaveBeenCalled();
      },
    );

    it('rejects a file that already exists as another asset', async () => {
      mocks.asset.getUploadAssetIdByChecksum.mockResolvedValue('other-asset');
      await expect(sut.replaceAsset(auth, assetId, {}, file)).rejects.toBeInstanceOf(ConflictException);
      expect(mocks.storage.linkFile).not.toHaveBeenCalled();
    });

    it('enforces the quota on the size increase', async () => {
      const limited = AuthFactory.create({ quotaSizeInBytes: 1_000_000, quotaUsageInBytes: 900_000 });
      mocks.asset.getById.mockResolvedValue(makeAsset({ ownerId: limited.user.id }));
      await expect(sut.replaceAsset(limited, assetId, {}, file)).rejects.toThrow('Quota');
      expect(mocks.user.updateUsage).not.toHaveBeenCalled();
    });

    it('updates the quota usage by the size difference after the swap', async () => {
      await sut.replaceAsset(auth, assetId, {}, file);
      expect(mocks.user.updateUsage).toHaveBeenCalledWith(auth.user.id, 4_000_000 - 100_000);
    });

    it('removes the quarantine copy and keeps the original when the hash does not match', async () => {
      mocks.crypto.hashFile.mockResolvedValue(Buffer.from('3333333333333333333333333333333333333333', 'hex'));
      await expect(sut.replaceAsset(auth, assetId, {}, file)).rejects.toBeInstanceOf(InternalServerErrorException);
      expect(mocks.asset.replaceOriginal).not.toHaveBeenCalled();
      expect(mocks.storage.unlink).toHaveBeenCalledTimes(1);
      expect(mocks.storage.unlink).toHaveBeenCalledWith(quarantinePath());
      expect(mocks.storage.rename).not.toHaveBeenCalled();
    });

    it('removes the quarantine copy when it cannot be hashed', async () => {
      mocks.crypto.hashFile.mockRejectedValue(new Error('EIO'));
      await expect(sut.replaceAsset(auth, assetId, {}, file)).rejects.toBeInstanceOf(InternalServerErrorException);
      expect(mocks.asset.replaceOriginal).not.toHaveBeenCalled();
      expect(mocks.storage.unlink).toHaveBeenCalledWith(quarantinePath());
      expect(mocks.storage.unlink).not.toHaveBeenCalledWith(original);
    });

    it('deletes only the quarantine copy when the database update fails (the original never moved)', async () => {
      mocks.asset.replaceOriginal.mockRejectedValue(new Error('db down'));
      await expect(sut.replaceAsset(auth, assetId, {}, file)).rejects.toThrow('db down');
      expect(mocks.storage.unlink).toHaveBeenCalledTimes(1);
      expect(mocks.storage.unlink).toHaveBeenCalledWith(quarantinePath());
      expect(mocks.storage.rename).not.toHaveBeenCalled();
      expect(mocks.job.queue).toHaveBeenCalledWith({ name: JobName.FileDelete, data: { files: [file.originalPath] } });
      expect(mocks.job.queue).not.toHaveBeenCalledWith(expect.objectContaining({ name: JobName.AssetExtractMetadata }));
      expect(mocks.user.updateUsage).not.toHaveBeenCalled();
    });

    it('cleans up an uploaded sidecar part (sidecars are not used by a replace)', async () => {
      const sidecar: UploadFile = { ...file, uuid: 'sidecar', originalPath: '/data/upload/user/si/de/sidecar.xmp' };
      await sut.replaceAsset(auth, assetId, {}, file, sidecar);
      expect(mocks.job.queue).toHaveBeenCalledWith({
        name: JobName.FileDelete,
        data: { files: [sidecar.originalPath] },
      });
    });
  });

  describe('replace chain', () => {
    it('queues thumbnails after the storage template step', async () => {
      await sut.onJobSuccess({ job: replaceJob(JobName.StorageTemplateMigrationSingle), response: JobStatus.Skipped });
      expect(mocks.job.queue).toHaveBeenCalledWith({
        name: JobName.AssetGenerateThumbnails,
        data: { id: assetId, source: 'replace' },
      });
    });

    it('queues thumbnails even when the storage template step fails', async () => {
      await sut.onJobSuccess({ job: replaceJob(JobName.StorageTemplateMigrationSingle), response: JobStatus.Failed });
      await sut.onJobError({ job: replaceJob(JobName.StorageTemplateMigrationSingle), error: new Error('boom') });
      expect(mocks.job.queue).toHaveBeenCalledTimes(2);
      expect(mocks.job.queue).toHaveBeenCalledWith({
        name: JobName.AssetGenerateThumbnails,
        data: { id: assetId, source: 'replace' },
      });
    });

    it('continues the chain when the metadata step fails', async () => {
      await sut.onJobError({ job: replaceJob(JobName.AssetExtractMetadata), error: new Error('exiftool') });
      expect(mocks.job.queue).toHaveBeenCalledWith({
        name: JobName.StorageTemplateMigrationSingle,
        data: { id: assetId, source: 'replace' },
      });
    });

    it('queues smart search, OCR and transcoding after thumbnails, but no face detection; notifies clients', async () => {
      mocks.asset.getByIdsWithAllRelationsButStacks.mockResolvedValue([
        makeAsset({ type: AssetType.Video, isEdited: false }),
      ]);
      await sut.onJobSuccess({ job: replaceJob(JobName.AssetGenerateThumbnails), response: JobStatus.Success });
      const [jobs] = mocks.job.queueAll.mock.calls[0];
      expect(jobs.map(({ name }) => name)).toEqual([JobName.SmartSearch, JobName.Ocr, JobName.AssetEncodeVideo]);
      expect(mocks.websocket.clientSend).toHaveBeenCalledWith(
        'on_asset_update',
        auth.user.id,
        expect.objectContaining({ id: assetId }),
      );
    });

    it('notifies clients even when thumbnail generation fails', async () => {
      mocks.asset.getByIdsWithAllRelationsButStacks.mockResolvedValue([makeAsset()]);
      await sut.onJobError({ job: replaceJob(JobName.AssetGenerateThumbnails), error: new Error('sharp') });
      expect(mocks.websocket.clientSend).toHaveBeenCalledWith(
        'on_asset_update',
        auth.user.id,
        expect.objectContaining({ id: assetId }),
      );
    });

    it('regenerates edited thumbnails for edited assets', async () => {
      mocks.asset.getByIdsWithAllRelationsButStacks.mockResolvedValue([makeAsset({ isEdited: true })]);
      await sut.onJobSuccess({ job: replaceJob(JobName.AssetGenerateThumbnails), response: JobStatus.Success });
      const [jobs] = mocks.job.queueAll.mock.calls[0];
      expect(jobs.map(({ name }) => name)).toEqual([
        JobName.SmartSearch,
        JobName.Ocr,
        JobName.AssetEditThumbnailGeneration,
      ]);
    });

    it('ignores other sources', async () => {
      const upload = { name: JobName.StorageTemplateMigrationSingle, data: { id: assetId, source: 'upload' } } as any;
      await sut.onJobSuccess({ job: upload, response: JobStatus.Success });
      await sut.onJobError({ job: upload, error: new Error('boom') });
      expect(mocks.job.queue).not.toHaveBeenCalled();
      expect(mocks.job.queueAll).not.toHaveBeenCalled();
    });
  });
});
