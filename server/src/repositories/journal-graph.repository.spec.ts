// fork: journal graph - the queries keep the vault boundary of the all-text search (compiled, no database)
import { DummyDriver, Kysely, PostgresAdapter, PostgresIntrospector, PostgresQueryCompiler } from 'kysely';
import { ClsServiceManager } from 'nestjs-cls';
import { JournalGraphRepository } from 'src/repositories/journal-graph.repository.js';
import { DB } from 'src/schema/index.js';
import { setVaultAccessContext } from 'src/utils/vault-access.js';
import { AuthFactory } from 'test/factories/auth.factory.js';

describe(JournalGraphRepository.name, () => {
  let db: Kysely<DB>;
  let sut: JournalGraphRepository;
  let queries: Array<{ sql: string; parameters: readonly unknown[] }>;
  const auth = AuthFactory.from().session().build();
  const id = '00000000-0000-4000-8000-000000000001';
  const scope = { userId: auth.user.id, withLocked: false };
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
        if (event.level === 'query') {
          queries.push(event.query);
        }
      },
    });
    sut = new JournalGraphRepository(db);
  });
  afterEach(async () => db.destroy());

  it('reads a page through the owner, trash, visibility and vault filters', async () => {
    await inVaultContext(() => sut.getAssetGraph(id, scope));
    expect(queries).toHaveLength(2);
    for (const query of queries) {
      expect(query.sql).toContain('"asset"."ownerId" = any(');
      expect(query.sql).toContain('"asset"."deletedAt" is null');
      expect(query.sql).toContain('"asset"."visibility" != $');
      expect(query.sql).toContain('public.user_hidden_album');
      expect(query.parameters).toContain('locked');
    }
  });

  it('shows locked pages only with locked access', async () => {
    await inVaultContext(() => sut.getEntityPages(1, { ...scope, withLocked: true }, { page: 1, size: 10 }));
    for (const query of queries) {
      expect(query.sql).not.toContain('"asset"."visibility" != $');
      expect(query.sql).toContain('public.user_hidden_album');
    }
  });

  it('aggregates the relation types of the connections once, not per connection', async () => {
    await sut.getConnections(1, scope);
    const [query] = queries;
    expect(query.sql).toMatch(/jsonb_agg\(.*\) as "types".* group by "relation_page"\."otherId"/s);
    expect(query.sql).not.toContain('where relation_page."otherId" = entity.id');
  });

  it('restricts to an album the way the album grid shows it', async () => {
    await inVaultContext(() => sut.searchPages([1], { ...scope, albumId: id }, { page: 1, size: 10 }));
    for (const query of queries) {
      expect(query.sql).toContain('"album_asset"');
      expect(query.sql).toContain(`"asset"."visibility" in ('archive', 'timeline')`);
    }
  });
});
