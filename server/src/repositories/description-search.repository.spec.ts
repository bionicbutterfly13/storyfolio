import { DummyDriver, Kysely, PostgresAdapter, PostgresIntrospector, PostgresQueryCompiler } from 'kysely';
import { ClsServiceManager } from 'nestjs-cls';
import { AssetJobRepository } from 'src/repositories/asset-job.repository.js';
import { DescriptionSearchRepository } from 'src/repositories/description-search.repository.js';
import { DB } from 'src/schema/index.js';
import { setVaultAccessContext } from 'src/utils/vault-access.js';
import { AuthFactory } from 'test/factories/auth.factory.js';

// Compile the actual repository queries without contacting a database.
describe(DescriptionSearchRepository.name, () => {
  let db: Kysely<DB>;
  let sut: DescriptionSearchRepository;
  let assets: AssetJobRepository;
  let queries: Array<{ sql: string; parameters: readonly unknown[] }>;
  const auth = AuthFactory.from().session().build();
  const id = '00000000-0000-4000-8000-000000000001';
  const inVaultContext = <T>(callback: () => Promise<T>) =>
    ClsServiceManager.getClsService().run(async () => {
      setVaultAccessContext(auth);
      return callback();
    });

  beforeEach(() => {
    queries = [];
    db = new Kysely<DB>({
      dialect: {
        createAdapter: () => new PostgresAdapter(),
        createDriver: () => new DummyDriver(),
        createIntrospector: (db) => new PostgresIntrospector(db),
        createQueryCompiler: () => new PostgresQueryCompiler(),
      },
      log(event) {
        if (event.level === 'query') queries.push(event.query);
      },
    });
    sut = new DescriptionSearchRepository(db);
    assets = new AssetJobRepository(db);
  });
  afterEach(async () => db.destroy());

  it('applies vault, owner, and visibility filters before distance ordering and pagination', async () => {
    await inVaultContext(() =>
      sut.search(
        { page: 2, size: 2 },
        {
          userIds: [auth.user.id],
          viewingUserId: auth.user.id,
          embedding: '[1,2,3]',
          visibility: 'not-locked',
        },
      ),
    );
    expect(queries[0].sql).toBe('set local vchordrq.probes = 1');
    const query = queries[1];
    expect(query.sql).toContain('inner join "description_search" on "asset"."id" = "description_search"."assetId"');
    expect(query.sql).toContain('public.user_hidden_album');
    expect(query.sql).toContain('vs."vaultRevision" = vv.revision');
    expect(query.sql).toContain('vp.id = "description_search"."assetId"');
    expect(query.sql).toContain('vp.id = "asset"."id"');
    expect(query.sql).toMatch(
      /order by description_search\.embedding <=> \$\d+, "asset"\."id" asc limit \$\d+ offset \$\d+$/,
    );
    expect(query.parameters).toContain('[1,2,3]');
    expect(query.parameters).toContain(auth.user.id);
    expect(query.parameters.slice(-2)).toEqual([3, 2]);
  });

  it('never returns another owner\'s locked assets, even with no visibility filter', async () => {
    await inVaultContext(() =>
      sut.search({ page: 1, size: 10 }, { userIds: [auth.user.id, 'partner'], viewingUserId: auth.user.id, embedding: '[1,2,3]' }),
    );
    const query = queries[1];
    expect(query.sql).toMatch(/\("asset"\."visibility" != \$\d+ or "asset"\."ownerId" = \$\d+\)/);
    expect(query.parameters).toContain('locked');
  });

  // fork: meaning highlight
  it.each([false, true])('reads page texts through the vault boundary (withLocked %s)', async (withLocked) => {
    await inVaultContext(() => sut.getPageTexts([id], { withLocked }));
    const query = queries[0];
    expect(query.sql).toContain('inner join "asset_exif" on "asset_exif"."assetId" = "asset"."id"');
    expect(query.sql).toContain('vp.id = "asset"."id"');
    expect(query.sql).toContain('"asset"."deletedAt" is null');
    expect(query.sql.includes('"asset"."visibility" !=')).toBe(!withLocked);
    expect(query.parameters).toContain(id);
  });

  it('reads nothing for no assets', async () => {
    await expect(sut.getPageTexts([], { withLocked: false })).resolves.toEqual([]);
    expect(queries).toHaveLength(0);
  });

  it('filters description reads through the vault boundary', async () => {
    await inVaultContext(() => assets.getForDescriptionEmbedding(id));
    expect(queries[0].sql).toContain('vp.id = "asset"."id"');
    expect(queries[0].sql).toContain('vp.id = "asset_exif"."assetId"');
    expect(queries[0].sql).not.toContain('"asset"."visibility"');
    expect(queries[0].parameters).toContain(id);
  });

  it.each([false, true])('streams eligible descriptions with force=%s', async (force) => {
    await inVaultContext(async () => {
      for await (const _ of assets.streamForDescriptionEmbedding(force)) {
        // The dummy driver returns no rows.
      }
    });
    const query = queries[0];
    expect(query.sql).toContain('trim(asset_exif.description)');
    expect(query.sql).toContain('"asset"."deletedAt" is null');
    expect(query.sql).toContain('vp.id = "asset_exif"."assetId"');
    expect(query.sql.includes('not exists')).toBe(!force);
    if (!force) expect(query.sql).toContain('vp.id = "description_search"."assetId"');
    expect(query.sql).not.toContain('asset_file');
  });

  it('limits deletion to the requested asset and applies the vault filter', async () => {
    await inVaultContext(() => sut.delete(id));
    expect(queries[0].sql).toContain('delete from "description_search"');
    expect(queries[0].sql).toContain('vp.id = "asset"."id"');
    expect(queries[0].parameters).toContain(id);
  });
});
