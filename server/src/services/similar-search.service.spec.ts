import { BadRequestException } from '@nestjs/common';
import { SimilarSearchMode } from 'src/dtos/similar-search.dto.js';
import { AssetVisibility } from 'src/enum.js';
import { SimilarSearchService, sampleEvenly } from 'src/services/similar-search.service.js';
import { AssetFactory } from 'test/factories/asset.factory.js';
import { AuthFactory } from 'test/factories/auth.factory.js';
import { getForAsset } from 'test/mappers.js';
import { newUuid } from 'test/small.factory.js';
import { ServiceMocks, newTestService } from 'test/utils.js';

const row = (distance: number) => ({ ...getForAsset(AssetFactory.create()), distance }) as any;

describe(SimilarSearchService.name, () => {
  let sut: SimilarSearchService;
  let mocks: ServiceMocks;

  beforeEach(() => {
    ({ sut, mocks } = newTestService(SimilarSearchService));
  });

  describe(sampleEvenly.name, () => {
    it('returns the input when within the limit', () => {
      expect(sampleEvenly([1, 2, 3], 5)).toEqual([1, 2, 3]);
    });

    it('samples evenly and deterministically', () => {
      const items = Array.from({ length: 10 }, (_, i) => i);
      expect(sampleEvenly(items, 5)).toEqual([0, 2, 4, 6, 8]);
      expect(sampleEvenly(items, 5)).toEqual(sampleEvenly(items, 5));
    });
  });

  describe('searchSimilar', () => {
    it('rejects when smart search is disabled', async () => {
      mocks.systemMetadata.get.mockResolvedValue({ machineLearning: { clip: { enabled: false } } });
      await expect(
        sut.searchSimilar(AuthFactory.create(), { assetIds: [newUuid()], mode: SimilarSearchMode.Average, size: 10 }),
      ).rejects.toBeInstanceOf(BadRequestException);
    });

    it('requires read access to the reference assets', async () => {
      const auth = AuthFactory.create();
      mocks.access.asset.checkOwnerAccess.mockResolvedValue(new Set());
      await expect(
        sut.searchSimilar(auth, { assetIds: [newUuid()], mode: SimilarSearchMode.Average, size: 10 }),
      ).rejects.toThrow();
      expect(mocks.search.getReferenceEmbeddings).not.toHaveBeenCalled();
    });

    it('rejects when no reference has an embedding', async () => {
      const auth = AuthFactory.create();
      const id = newUuid();
      mocks.access.asset.checkOwnerAccess.mockResolvedValue(new Set([id]));
      mocks.search.getReferenceEmbeddings.mockResolvedValue([]);
      await expect(
        sut.searchSimilar(auth, { assetIds: [id], mode: SimilarSearchMode.Average, size: 10 }),
      ).rejects.toThrow('None of the selected assets have a smart search embedding yet');
    });

    it('average mode searches once with the mean embedding across all visibilities except locked', async () => {
      const auth = AuthFactory.create();
      const [a, b, c] = [newUuid(), newUuid(), newUuid()];
      mocks.access.asset.checkOwnerAccess.mockResolvedValue(new Set([a, b, c]));
      mocks.search.getReferenceEmbeddings.mockResolvedValue([
        { assetId: a, embedding: '[1,0]' },
        { assetId: b, embedding: '[0,1]' },
      ]);
      mocks.search.getAverageEmbedding.mockResolvedValue('[0.5,0.5]');
      const hit = row(0.25);
      mocks.search.searchNearestToEmbeddings.mockResolvedValue([[hit]]);

      const result = await sut.searchSimilar(auth, { assetIds: [a, b, c], mode: SimilarSearchMode.Average, size: 10 });

      expect(mocks.search.getAverageEmbedding).toHaveBeenCalledWith([a, b]);
      expect(mocks.search.searchNearestToEmbeddings).toHaveBeenCalledWith({
        ownerId: auth.user.id,
        visibilities: [AssetVisibility.Timeline, AssetVisibility.Archive, AssetVisibility.Hidden],
        type: undefined,
        embeddings: ['[0.5,0.5]'],
        excludeAssetIds: [a, b, c],
        excludeAlbumId: undefined,
        take: 10,
      });
      expect(result).toMatchObject({ referenceCount: 3, referencesUsed: 2, missingEmbeddingCount: 1 });
      expect(result.items).toHaveLength(1);
      expect(result.items[0].asset.id).toBe(hit.id);
      expect(result.items[0].score).toBeCloseTo(0.75);
    });

    it('includes locked assets only for a PIN-unlocked session', async () => {
      const auth = AuthFactory.from().session({ hasElevatedPermission: true }).build();
      const id = newUuid();
      mocks.access.asset.checkOwnerAccess.mockResolvedValue(new Set([id]));
      mocks.search.getReferenceEmbeddings.mockResolvedValue([{ assetId: id, embedding: '[1,0]' }]);
      mocks.search.getAverageEmbedding.mockResolvedValue('[1,0]');
      mocks.search.searchNearestToEmbeddings.mockResolvedValue([[]]);

      await sut.searchSimilar(auth, { assetIds: [id], mode: SimilarSearchMode.Average, size: 5 });

      expect(mocks.search.searchNearestToEmbeddings).toHaveBeenCalledWith(
        expect.objectContaining({
          visibilities: [
            AssetVisibility.Timeline,
            AssetVisibility.Archive,
            AssetVisibility.Hidden,
            AssetVisibility.Locked,
          ],
        }),
      );
    });

    it('union mode merges per-reference results by best match and trims to size', async () => {
      const auth = AuthFactory.create();
      const albumId = newUuid();
      const [r1, r2] = [newUuid(), newUuid()];
      mocks.access.album.checkOwnerAccess.mockResolvedValue(new Set([albumId]));
      mocks.search.getReferenceEmbeddings.mockResolvedValue([
        { assetId: r1, embedding: '[1,0]' },
        { assetId: r2, embedding: '[0,1]' },
      ]);
      const shared = row(0.4);
      const near = row(0.1);
      const far = row(0.9);
      mocks.search.searchNearestToEmbeddings.mockResolvedValue([
        [near, shared],
        [{ ...shared, distance: 0.2 }, far],
      ]);

      const result = await sut.searchSimilar(auth, { albumId, mode: SimilarSearchMode.Union, size: 2 });

      expect(mocks.search.getAverageEmbedding).not.toHaveBeenCalled();
      expect(mocks.search.searchNearestToEmbeddings).toHaveBeenCalledWith(
        expect.objectContaining({ embeddings: ['[1,0]', '[0,1]'], excludeAssetIds: [r1, r2], excludeAlbumId: albumId }),
      );
      expect(result.items.map(({ asset }) => asset.id)).toEqual([near.id, shared.id]);
      expect(result.items[1].score).toBeCloseTo(0.8);
      expect(result).toMatchObject({ referenceCount: 2, referencesUsed: 2, missingEmbeddingCount: 0 });
    });
  });
});
