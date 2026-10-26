// fork: filtered-upload. Reserved 'fork:' asset_metadata keys (e.g. the replace history guard) are server-owned.
import { BadRequestException } from '@nestjs/common';
import { AssetService } from 'src/services/asset.service.js';
import { ASSET_REPLACE_HISTORY_KEY } from 'src/utils/asset-replace.js';
import { AuthFactory } from 'test/factories/auth.factory.js';
import { ServiceMocks, newTestService } from 'test/utils.js';

describe('AssetService fork: reserved metadata keys', () => {
  let sut: AssetService;
  let mocks: ServiceMocks;

  const auth = AuthFactory.create();
  const assetId = '00000000-0000-4000-8000-0000000000aa';

  beforeEach(() => {
    ({ sut, mocks } = newTestService(AssetService));
    mocks.access.asset.checkOwnerAccess.mockResolvedValue(new Set([assetId]));
    mocks.asset.upsertMetadata.mockResolvedValue([]);
    mocks.asset.upsertBulkMetadata.mockResolvedValue([]);
    mocks.asset.deleteMetadataByKey.mockResolvedValue();
    mocks.asset.deleteBulkMetadata.mockResolvedValue();
  });

  it.each([ASSET_REPLACE_HISTORY_KEY, 'fork:anything'])('rejects upserting %s', async (key) => {
    await expect(sut.upsertMetadata(auth, assetId, { items: [{ key, value: {} }] })).rejects.toBeInstanceOf(
      BadRequestException,
    );
    expect(mocks.asset.upsertMetadata).not.toHaveBeenCalled();
  });

  it('rejects bulk upserting a fork key', async () => {
    await expect(
      sut.upsertBulkMetadata(auth, {
        items: [
          { assetId, key: 'mobile-app', value: {} },
          { assetId, key: ASSET_REPLACE_HISTORY_KEY, value: {} },
        ],
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(mocks.asset.upsertBulkMetadata).not.toHaveBeenCalled();
  });

  it('rejects deleting a fork key', async () => {
    await expect(sut.deleteMetadataByKey(auth, assetId, ASSET_REPLACE_HISTORY_KEY)).rejects.toBeInstanceOf(
      BadRequestException,
    );
    expect(mocks.asset.deleteMetadataByKey).not.toHaveBeenCalled();
  });

  it('rejects bulk deleting a fork key', async () => {
    await expect(
      sut.deleteBulkMetadata(auth, { items: [{ assetId, key: ASSET_REPLACE_HISTORY_KEY }] }),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(mocks.asset.deleteBulkMetadata).not.toHaveBeenCalled();
  });

  it('still allows other keys', async () => {
    await sut.upsertMetadata(auth, assetId, { items: [{ key: 'mobile-app', value: { a: 1 } }] });
    await sut.deleteMetadataByKey(auth, assetId, 'mobile-app');
    expect(mocks.asset.upsertMetadata).toHaveBeenCalled();
    expect(mocks.asset.deleteMetadataByKey).toHaveBeenCalledWith(assetId, 'mobile-app');
  });
});
