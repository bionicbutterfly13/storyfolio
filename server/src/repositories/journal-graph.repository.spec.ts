// fork: journal graph - the queries keep the vault boundary of the all-text search (compiled, no database)
import { DummyDriver, Kysely, PostgresAdapter, PostgresIntrospector, PostgresQueryCompiler } from 'kysely';
import { ClsServiceManager } from 'nestjs-cls';
import {
  JournalGraphReader,
  JournalGraphRepository,
  kindFromMentions,
  labelFromNames,
} from 'src/repositories/journal-graph.repository.js';
import { DB } from 'src/schema/index.js';
import { setVaultAccessContext } from 'src/utils/vault-access.js';
import { AuthFactory } from 'test/factories/auth.factory.js';

describe(JournalGraphRepository.name, () => {
  let db: Kysely<DB>;
  let repository: JournalGraphRepository;
  // the reader exists only inside a request's snapshot: each test reads through it
  let sut: { [K in keyof JournalGraphReader]: JournalGraphReader[K] };
  let queries: Array<{ sql: string; parameters: readonly unknown[] }>;
  let allQueries: Array<{ sql: string; parameters: readonly unknown[] }>;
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
    allQueries = [];
    db = new Kysely<DB>({
      dialect: {
        createAdapter: () => new PostgresAdapter(),
        createDriver: () => new DummyDriver(),
        createIntrospector: (db) => new PostgresIntrospector(db),
        createQueryCompiler: () => new PostgresQueryCompiler(),
      },
      log(event) {
        if (event.level !== 'query') {
          return;
        }

        allQueries.push(event.query);
        if (event.query.sql !== 'set transaction read only') {
          queries.push(event.query);
        }
      },
    });
    repository = new JournalGraphRepository(db);
    sut = new Proxy({} as typeof sut, {
      get:
        (_, name: keyof JournalGraphReader) =>
        (...args: unknown[]) =>
          repository.read((reader) => (reader[name] as (...values: unknown[]) => Promise<unknown>)(...args)),
    });
  });

  it('opens every request as a read-only snapshot before its first query', async () => {
    await repository.read((reader) => reader.hasVisibleGraph(scope));
    expect(allQueries[0].sql).toBe('set transaction read only');
    expect(allQueries.length).toBeGreaterThan(1);
  });
  afterEach(async () => db.destroy());

  it('counts pages through the owner, trash, visibility and vault filters of the text search', async () => {
    await inVaultContext(() =>
      sut.getEntityPages(1, { ...scope, userIds: [auth.user.id, 'partner'] }, { page: 1, size: 10 }),
    );
    expect(queries).toHaveLength(2);
    for (const query of queries) {
      expect(query.sql).toContain('"asset"."ownerId" = any(');
      expect(query.sql).toContain('"asset"."deletedAt" is null');
      expect(query.sql).toContain('"asset"."visibility" != $');
      expect(query.sql).toMatch(/\("asset"\."visibility" != \$\d+ or "asset"\."ownerId" = \$\d+\)/);
      expect(query.sql).toContain('public.user_hidden_album');
      expect(query.parameters).toContain('locked');
      expect(query.parameters).toContain(`{${auth.user.id},partner}`);
    }
  });

  it("shows locked pages only with locked access, and only the viewer's own", async () => {
    await inVaultContext(() => sut.getEntityPages(1, { ...scope, withLocked: true }, { page: 1, size: 10 }));
    for (const query of queries) {
      expect(query.sql).not.toMatch(/where .*"asset"\."visibility" != \$\d+ and/s);
      expect(query.sql).toMatch(/\("asset"\."visibility" != \$\d+ or "asset"\."ownerId" = \$\d+\)/);
      expect(query.sql).toContain('public.user_hidden_album');
    }
  });

  it('passes the page behind every mention and evidence row of a page through the vault filter', async () => {
    await inVaultContext(() => sut.getAssetGraph(id, scope));
    const [entities, relations] = queries;
    expect(entities.sql).toContain('vp.id = "mention"."assetId"');
    expect(relations.sql).toContain('vp.id = "evidence"."assetId"');
  });

  it('limits connections and search hits in the database, and passes entity ids as one array', async () => {
    await sut.getConnections(1, scope);
    expect(queries[0].sql).toMatch(/order by "connection"\."pageCount" desc, "entity"\."id" asc limit \$\d+$/);
    queries = [];
    await sut.entityLabels([1, 2, 3], scope);
    expect(queries[0].sql).toContain('"mention"."entityId" = any($');
    expect(queries[0].parameters).toContainEqual([1, 2, 3]);
  });

  it('aggregates the relation types of the connections once, not per connection', async () => {
    await sut.getConnections(1, scope);
    const [query] = queries;
    expect(query.sql).toMatch(/jsonb_agg\(.*\) as "types".* group by relation_type\."otherId"/s);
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

describe(labelFromNames.name, () => {
  it('names an entity by its most frequent written name, the others as aliases, most frequent first', () => {
    expect(
      labelFromNames([
        { name: 'Annie', count: 1 },
        { name: 'Ann', count: 3 },
        { name: 'A. Example', count: 2 },
      ]),
    ).toEqual({ name: 'Ann', aliases: ['A. Example', 'Annie'] });
  });

  it('breaks ties by alphabet, case-insensitive', () => {
    expect(
      labelFromNames([
        { name: 'the town', count: 1 },
        { name: 'Sample Town', count: 1 },
        { name: 'sample', count: 1 },
      ]),
    ).toEqual({ name: 'sample', aliases: ['Sample Town', 'the town'] });
  });

  it('skips a pronoun unless nothing else is written', () => {
    expect(
      labelFromNames([
        { name: 'she', count: 9 },
        { name: 'Joanne', count: 1 },
        { name: 'Her', count: 4 },
      ]),
    ).toEqual({ name: 'Joanne', aliases: [] });
    expect(
      labelFromNames([
        { name: 'he', count: 2 },
        { name: ' Him ', count: 1 },
      ]),
    ).toEqual({ name: 'he', aliases: [' Him '] });
  });

  it('keeps at most 30 aliases and names nothing without a written name', () => {
    const names = Array.from({ length: 40 }, (_, index) => ({ name: `name ${index}`, count: 40 - index }));
    expect(labelFromNames(names)?.aliases).toHaveLength(30);
    expect(labelFromNames([])).toBeUndefined();
  });
});

describe(kindFromMentions.name, () => {
  it('takes the most frequent kind written, ties by alphabet, and none without one', () => {
    expect(
      kindFromMentions([
        { kind: 'home', count: 1 },
        { kind: 'town', count: 2 },
        { kind: null, count: 5 },
      ]),
    ).toBe('town');
    expect(
      kindFromMentions([
        { kind: 'town', count: 1 },
        { kind: 'Fictional', count: 1 },
      ]),
    ).toBe('Fictional');
    expect(kindFromMentions([{ kind: null, count: 3 }])).toBeNull();
  });
});
