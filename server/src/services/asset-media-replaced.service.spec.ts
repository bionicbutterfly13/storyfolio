// fork: filtered-upload. Previous checksums of replaced assets are duplicates in the existing dedupe paths.
import { AssetMediaStatus, AssetRejectReason, AssetUploadAction } from 'src/dtos/asset-media-response.dto.js';
import { JobName } from 'src/enum.js';
import { AssetMediaService } from 'src/services/asset-media.service.js';
import { AuthFactory } from 'test/factories/auth.factory.js';
import { ServiceMocks, newTestService } from 'test/utils.js';

describe(`${AssetMediaService.name} (fork: replace history dedupe)`, () => {
  let sut: AssetMediaService;
  let mocks: ServiceMocks;

  const auth = AuthFactory.create();
  const current = Buffer.from('1111111111111111111111111111111111111111', 'hex');
  const previous = Buffer.from('2222222222222222222222222222222222222222', 'hex');
  const unrelated = Buffer.from('3333333333333333333333333333333333333333', 'hex');
  const assetId = '00000000-0000-4000-8000-0000000000aa';

  beforeEach(() => {
    ({ sut, mocks } = newTestService(AssetMediaService));
    mocks.asset.getReplacedChecksumMatches.mockImplementation((_ownerId, hexes) =>
      Promise.resolve(
        hexes.includes(previous.toString('hex'))
          ? [{ assetId, deletedAt: null, previousChecksum: previous.toString('hex') }]
          : [],
      ),
    );
  });

  it('bulkUploadCheck rejects a previous checksum as a duplicate of the replaced asset', async () => {
    mocks.asset.getByChecksums.mockResolvedValue([{ id: 'current-asset', checksum: current, deletedAt: null }]);

    await expect(
      sut.bulkUploadCheck(auth, {
        assets: [
          { id: '1', checksum: current.toString('hex') },
          { id: '2', checksum: previous.toString('base64') },
          { id: '3', checksum: unrelated.toString('hex') },
        ],
      }),
    ).resolves.toEqual({
      results: [
        {
          id: '1',
          assetId: 'current-asset',
          action: AssetUploadAction.REJECT,
          reason: AssetRejectReason.DUPLICATE,
          isTrashed: false,
        },
        { id: '2', assetId, action: AssetUploadAction.REJECT, reason: AssetRejectReason.DUPLICATE, isTrashed: false },
        { id: '3', action: AssetUploadAction.ACCEPT },
      ],
    });

    // only checksums without a current match are looked up in the history
    expect(mocks.asset.getReplacedChecksumMatches).toHaveBeenCalledWith(auth.user.id, [
      previous.toString('hex'),
      unrelated.toString('hex'),
    ]);
  });

  it('bulkUploadCheck skips the history lookup when everything matched', async () => {
    mocks.asset.getByChecksums.mockResolvedValue([{ id: 'current-asset', checksum: current, deletedAt: null }]);
    await sut.bulkUploadCheck(auth, { assets: [{ id: '1', checksum: current.toString('hex') }] });
    expect(mocks.asset.getReplacedChecksumMatches).not.toHaveBeenCalled();
  });

  it('checksum header: a previous checksum is a duplicate', async () => {
    mocks.asset.getUploadAssetIdByChecksum.mockResolvedValue(undefined);
    await expect(sut.getUploadAssetIdByChecksum(auth, previous.toString('base64'))).resolves.toEqual({
      id: assetId,
      status: AssetMediaStatus.DUPLICATE,
    });
    await expect(sut.getUploadAssetIdByChecksum(auth, unrelated.toString('base64'))).resolves.toBeUndefined();
  });

  it('uploadAsset: a previous version is not stored again', async () => {
    const file = {
      uuid: 'u',
      checksum: previous,
      originalPath: '/data/upload/u.jpg',
      originalName: 'IMG_0001.jpg',
      size: 100,
    };

    await expect(
      sut.uploadAsset(
        auth,
        { fileCreatedAt: new Date(), fileModifiedAt: new Date(), assetData: Buffer.from('') } as any,
        file,
      ),
    ).resolves.toEqual({ status: AssetMediaStatus.DUPLICATE, id: assetId });

    expect(mocks.asset.create).not.toHaveBeenCalled();
    expect(mocks.job.queue).toHaveBeenCalledWith({
      name: JobName.FileDelete,
      data: { files: [file.originalPath, undefined] },
    });
  });
});
