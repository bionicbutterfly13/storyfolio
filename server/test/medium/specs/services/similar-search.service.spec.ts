import { Kysely } from 'kysely';
import { SimilarSearchMode } from 'src/dtos/similar-search.dto.js';
import { AssetVisibility } from 'src/enum.js';
import { AccessRepository } from 'src/repositories/access.repository.js';
import { ConfigRepository } from 'src/repositories/config.repository.js';
import { DatabaseRepository } from 'src/repositories/database.repository.js';
import { LoggingRepository } from 'src/repositories/logging.repository.js';
import { SearchRepository } from 'src/repositories/search.repository.js';
import { SystemMetadataRepository } from 'src/repositories/system-metadata.repository.js';
import { DB } from 'src/schema/index.js';
import { SimilarSearchService } from 'src/services/similar-search.service.js';
import { newMediumService } from 'test/medium.factory.js';
import { factory } from 'test/small.factory.js';
import { getKyselyDB } from 'test/utils.js';

let defaultDatabase: Kysely<DB>;

/** 512-d vector with the given weights on the first dimensions */
const vector = (...weights: number[]) =>
  JSON.stringify(Array.from({ length: 512 }, (_, i) => (i < weights.length ? weights[i] : 0)));

const setup = (db?: Kysely<DB>) =>
  newMediumService(SimilarSearchService, {
    database: db || defaultDatabase,
    real: [AccessRepository, ConfigRepository, DatabaseRepository, SearchRepository, SystemMetadataRepository],
    mock: [LoggingRepository],
  });

beforeAll(async () => {
  defaultDatabase = await getKyselyDB();
});

describe(SimilarSearchService.name, () => {
  it('average mode ranks by the mean embedding, excludes references and searches every visibility', async () => {
    const { sut, ctx } = setup();
    const { user } = await ctx.newUser();
    const search = ctx.get(SearchRepository);
    const add = async (embedding: string, visibility = AssetVisibility.Timeline) => {
      const { asset } = await ctx.newAsset({ ownerId: user.id, visibility });
      await search.upsert(asset.id, embedding);
      return asset.id;
    };

    const refA = await add(vector(1, 0, 0));
    const refB = await add(vector(0, 1, 0));
    const middle = await add(vector(1, 1, 0), AssetVisibility.Archive);
    const hidden = await add(vector(1, 0.8, 0), AssetVisibility.Hidden);
    const locked = await add(vector(1, 1, 0), AssetVisibility.Locked);
    const unrelated = await add(vector(0, 0, 1));
    const { asset: trashed } = await ctx.newAsset({ ownerId: user.id, deletedAt: new Date() });
    await search.upsert(trashed.id, vector(1, 1, 0));
    const { user: other } = await ctx.newUser();
    const { asset: notMine } = await ctx.newAsset({ ownerId: other.id });
    await search.upsert(notMine.id, vector(1, 1, 0));

    const auth = factory.auth({ user: { id: user.id } });
    const result = await sut.searchSimilar(auth, {
      assetIds: [refA, refB],
      mode: SimilarSearchMode.Average,
      size: 10,
    });

    const ids = result.items.map(({ asset }) => asset.id);
    expect(ids).toEqual([middle, hidden, unrelated]);
    expect(ids).not.toContain(locked);
    expect(result.items[0].score).toBeCloseTo(1, 5);
    expect(result).toMatchObject({ referenceCount: 2, referencesUsed: 2, missingEmbeddingCount: 0 });

    const elevated = factory.auth({ user: { id: user.id }, session: { hasElevatedPermission: true } });
    const withLocked = await sut.searchSimilar(elevated, {
      assetIds: [refA, refB],
      mode: SimilarSearchMode.Average,
      size: 10,
    });
    expect(withLocked.items.map(({ asset }) => asset.id)).toContain(locked);
  });

  it('union mode from an album excludes album members and keeps each best match', async () => {
    const { sut, ctx } = setup();
    const { user } = await ctx.newUser();
    const search = ctx.get(SearchRepository);
    const add = async (embedding: string) => {
      const { asset } = await ctx.newAsset({ ownerId: user.id });
      await search.upsert(asset.id, embedding);
      return asset.id;
    };

    const red = await add(vector(1, 0, 0));
    const blue = await add(vector(0, 1, 0));
    const { album } = await ctx.newAlbum({ ownerId: user.id }, [red, blue]);

    const nearRed = await add(vector(1, 0.1, 0));
    const nearBlue = await add(vector(0.2, 1, 0));
    const between = await add(vector(1, 1, 0));

    const auth = factory.auth({ user: { id: user.id } });
    const union = await sut.searchSimilar(auth, { albumId: album.id, mode: SimilarSearchMode.Union, size: 10 });
    const unionIds = union.items.map(({ asset }) => asset.id);
    expect(unionIds.slice(0, 2)).toEqual([nearRed, nearBlue]);
    expect(unionIds).not.toContain(red);
    expect(unionIds).not.toContain(blue);
    expect(union).toMatchObject({ referenceCount: 2, referencesUsed: 2 });

    const average = await sut.searchSimilar(auth, { albumId: album.id, mode: SimilarSearchMode.Average, size: 10 });
    expect(average.items[0].asset.id).toBe(between);
  });

  it('reports references that have no embedding yet', async () => {
    const { sut, ctx } = setup();
    const { user } = await ctx.newUser();
    const search = ctx.get(SearchRepository);
    const { asset: withEmbedding } = await ctx.newAsset({ ownerId: user.id });
    await search.upsert(withEmbedding.id, vector(1));
    const { asset: without } = await ctx.newAsset({ ownerId: user.id });

    const auth = factory.auth({ user: { id: user.id } });
    const result = await sut.searchSimilar(auth, {
      assetIds: [withEmbedding.id, without.id],
      mode: SimilarSearchMode.Average,
      size: 10,
    });
    expect(result).toMatchObject({ referenceCount: 2, referencesUsed: 1, missingEmbeddingCount: 1 });
  });
});
