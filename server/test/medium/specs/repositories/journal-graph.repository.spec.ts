// fork: journal graph - the graph tables and their read-only queries on a real Postgres. All names are made up.
import { schemaDiff, schemaFromCode, schemaFromDatabase } from '@immich/sql-tools';
import { Kysely } from 'kysely';
import { AssetVisibility } from 'src/enum.js';
import { JournalGraphRepository, JournalGraphScope } from 'src/repositories/journal-graph.repository.js';
import { LoggingRepository } from 'src/repositories/logging.repository.js';
import { immich_uuid_v7 } from 'src/schema/functions.js';
import { DB } from 'src/schema/index.js';
import { BaseService } from 'src/services/base.service.js';
import { newMediumService } from 'test/medium.factory.js';
import { getKyselyDB } from 'test/utils.js';

const DATABASE_NAME = 'immich_journal_graph';
const ids = (items: Array<{ id: string }>) => items.map((item) => item.id);
const mention = (entityId: number, name: string, assetId: string, unsure = false) => ({
  entityId,
  assetId,
  name,
  unsure,
});
const nameAndCount = (entities: Array<{ name: string; pageCount: number }>) =>
  entities.map(({ name, pageCount }) => [name, pageCount]);
let defaultDatabase: Kysely<DB>;

const setup = () => {
  const { ctx } = newMediumService(BaseService, { database: defaultDatabase, real: [], mock: [LoggingRepository] });
  return { ctx };
};

const getDrift = async () => {
  const url = new URL(process.env.IMMICH_TEST_POSTGRES_URL!);
  url.pathname = `/${DATABASE_NAME}`;
  // same options as DatabaseRepository.getSchemaDrift
  const source = schemaFromCode({
    overrides: true,
    namingStrategy: 'default',
    uuidFunction: (version) => (version === 7 ? `${immich_uuid_v7.name}()` : 'uuid_generate_v4()'),
  });
  const target = await schemaFromDatabase({ connection: { connectionType: 'url', url: url.href } as never });
  return schemaDiff(source, target, {
    tables: { ignoreExtra: true },
    constraints: { ignoreExtra: false },
    indexes: { ignoreExtra: true },
    triggers: { ignoreExtra: true },
    columns: { ignoreExtra: true },
    functions: { ignoreExtra: false },
    parameters: { ignoreExtra: true },
    extensions: { ignoreExtra: true },
  });
};

beforeAll(async () => {
  defaultDatabase = await getKyselyDB(DATABASE_NAME.replace('immich_', ''));
});

describe('journal graph tables', () => {
  it('leave no schema drift', async () => {
    const drift = await getDrift();
    expect(drift.items).toEqual([]);
  });

  it('cascade from assets and entities', async () => {
    const { ctx } = setup();
    const { user } = await ctx.newUser();
    const { asset } = await ctx.newAsset({ ownerId: user.id });
    await defaultDatabase
      .insertInto('journal_graph_entity')
      .values([
        { id: 1, type: 'person', name: 'Ann Example' },
        { id: 2, type: 'place', name: 'Sample Town' },
      ])
      .execute();
    await defaultDatabase
      .insertInto('journal_graph_mention')
      .values({ entityId: 1, assetId: asset.id, name: 'Ann' })
      .execute();
    await defaultDatabase
      .insertInto('journal_graph_relation')
      .values({ id: 1, srcId: 1, dstId: 2, type: 'lived_in' })
      .execute();
    await defaultDatabase.insertInto('journal_graph_evidence').values({ relationId: 1, assetId: asset.id }).execute();

    const entity = await defaultDatabase
      .selectFrom('journal_graph_entity')
      .selectAll()
      .where('id', '=', 1)
      .executeTakeFirstOrThrow();
    expect(entity.aliases).toEqual([]);

    await defaultDatabase.deleteFrom('asset').where('id', '=', asset.id).execute();
    await expect(defaultDatabase.selectFrom('journal_graph_mention').selectAll().execute()).resolves.toEqual([]);
    await expect(defaultDatabase.selectFrom('journal_graph_evidence').selectAll().execute()).resolves.toEqual([]);

    await defaultDatabase.deleteFrom('journal_graph_entity').where('id', '=', 2).execute();
    await expect(defaultDatabase.selectFrom('journal_graph_relation').selectAll().execute()).resolves.toEqual([]);
    await defaultDatabase.deleteFrom('journal_graph_entity').execute();
    await expect(new JournalGraphRepository(defaultDatabase).hasEntities()).resolves.toBe(false);
  });
});

describe(JournalGraphRepository.name, () => {
  let sut: JournalGraphRepository;
  let owner: string;
  let other: string;
  let albumId: string;
  let otherAlbumId: string;
  // p1..p3 timeline, p4 trashed, p5 archived, p6 locked: the owner's pages; q1 is another user's page
  const page: Record<string, string> = {};
  const scope = (overrides: Partial<JournalGraphScope> = {}): JournalGraphScope => ({
    userId: owner,
    withLocked: false,
    ...overrides,
  });
  const names = (query: string, overrides?: Partial<JournalGraphScope>) =>
    sut.findEntities(query, scope(overrides)).then(nameAndCount);

  beforeAll(async () => {
    sut = new JournalGraphRepository(defaultDatabase);
    const { ctx } = setup();
    ({
      user: { id: owner },
    } = await ctx.newUser());
    ({
      user: { id: other },
    } = await ctx.newUser());
    const newPage = async (
      name: string,
      date: string,
      dto: {
        ownerId?: string;
        visibility?: AssetVisibility;
        deletedAt?: Date;
        description?: string;
        withoutExif?: boolean;
      } = {},
    ) => {
      const { description, withoutExif, ...rest } = dto;
      const { asset } = await ctx.newAsset({
        ownerId: owner,
        localDateTime: new Date(`${date}T10:00:00.000Z`),
        fileCreatedAt: new Date(`${date}T10:00:00.000Z`),
        ...rest,
      });
      if (!withoutExif) {
        await ctx.newExif({ assetId: asset.id, description: description ?? '' });
      }
      page[name] = asset.id;
    };
    // created out of date order, so ordering is by page date and not by insertion
    await newPage('p3', '2001-03-01', { description: 'Joanne and the red kite.' });
    await newPage('p1', '2001-01-01', { description: 'Met Ann at the station.' });
    await newPage('p2', '2001-02-01', { description: 'Annie came by before the fair.' });
    await newPage('p4', '2001-04-01', { deletedAt: new Date('2002-01-01T00:00:00.000Z') });
    await newPage('p5', '2001-05-01', { visibility: AssetVisibility.Archive });
    await newPage('p6', '2001-06-01', { visibility: AssetVisibility.Locked });
    await newPage('q1', '2001-01-15', { ownerId: other });
    await newPage('p7', '2001-07-01', { withoutExif: true });
    await newPage('q2', '2001-08-01', { ownerId: other, visibility: AssetVisibility.Locked });
    ({
      album: { id: albumId },
    } = await ctx.newAlbum({ ownerId: owner, albumName: 'Example album' }, [page.p2, page.p5]));
    ({
      album: { id: otherAlbumId },
    } = await ctx.newAlbum({ ownerId: other, albumName: 'Shared example album' }, [page.q1]));

    await defaultDatabase
      .insertInto('journal_graph_entity')
      .values([
        { id: 1, type: 'person', name: 'Ann Example', aliases: ['Annie'], kind: 'friend', note: 'a made-up person' },
        { id: 2, type: 'person', name: 'Joanne Sample' },
        { id: 3, type: 'place', name: 'Sample Town', kind: 'town' },
        { id: 4, type: 'event', name: 'Spring Fair' },
        { id: 5, type: 'person', name: 'Bob Hidden' },
        { id: 6, type: 'group', name: 'Test Club' },
        { id: 7, type: 'thing', name: 'Red Kite (toy)' },
        { id: 8, type: 'person', name: 'Zoë Placeholder' },
        { id: 9, type: 'thing', name: 'Blue Notebook' },
      ])
      .execute();
    await defaultDatabase
      .insertInto('journal_graph_mention')
      .values([
        mention(1, 'Ann', page.p1),
        mention(2, 'Joanne', page.p1),
        mention(3, 'the town', page.p1),
        mention(1, 'Annie', page.p2, true),
        mention(4, 'the fair', page.p2),
        mention(2, 'Joanne', page.p3),
        mention(7, 'kite', page.p3),
        mention(1, 'Ann', page.p4),
        mention(5, 'Bob', page.p4),
        mention(1, 'Ann', page.p5),
        mention(8, 'Zoë', page.p5),
        mention(1, 'Ann', page.p6),
        mention(1, 'Ann', page.q1),
        mention(5, 'Bob', page.q1),
        mention(9, 'notebook', page.p1),
        mention(9, 'notebook', page.p7),
        mention(5, 'Bob', page.q2),
      ])
      .execute();
    await defaultDatabase
      .insertInto('journal_graph_relation')
      .values([
        { id: 1, srcId: 1, dstId: 3, type: 'lived_in', start: '2000', end: null },
        { id: 2, srcId: 2, dstId: 1, type: 'friend_of', start: '1999-05', end: '2003-01-02' },
        { id: 3, srcId: 1, dstId: 5, type: 'knows' },
        { id: 4, srcId: 1, dstId: 3, type: 'visited' },
        { id: 5, srcId: 3, dstId: 6, type: 'home_of' },
      ])
      .execute();
    await defaultDatabase
      .insertInto('journal_graph_evidence')
      .values([
        { relationId: 1, assetId: page.p1, whenText: 'that winter' },
        { relationId: 1, assetId: page.p3 },
        { relationId: 2, assetId: page.p2, unsure: true },
        { relationId: 3, assetId: page.q1 },
        { relationId: 3, assetId: page.p4 },
        { relationId: 4, assetId: page.p2 },
        { relationId: 5, assetId: page.p3 },
      ])
      .execute();
  });

  it('knows when there are entities', async () => {
    await expect(sut.hasEntities()).resolves.toBe(true);
  });

  describe('getAssetGraph', () => {
    it('lists the entities and relations of a page, people first, with visible page counts', async () => {
      const { entities, relations } = await sut.getAssetGraph(page.p1, scope());
      expect(entities).toEqual([
        {
          id: 1,
          type: 'person',
          name: 'Ann Example',
          kind: 'friend',
          note: 'a made-up person',
          nameOnPage: 'Ann',
          unsure: false,
          pageCount: 4,
        },
        {
          id: 2,
          type: 'person',
          name: 'Joanne Sample',
          kind: null,
          note: null,
          nameOnPage: 'Joanne',
          unsure: false,
          pageCount: 3,
        },
        {
          id: 3,
          type: 'place',
          name: 'Sample Town',
          kind: 'town',
          note: null,
          nameOnPage: 'the town',
          unsure: false,
          pageCount: 3,
        },
        {
          id: 9,
          type: 'thing',
          name: 'Blue Notebook',
          kind: null,
          note: null,
          nameOnPage: 'notebook',
          unsure: false,
          pageCount: 2,
        },
      ]);
      expect(relations).toEqual([
        {
          id: 1,
          type: 'lived_in',
          start: '2000',
          end: null,
          whenText: 'that winter',
          unsure: false,
          srcId: 1,
          srcType: 'person',
          srcName: 'Ann Example',
          dstId: 3,
          dstType: 'place',
          dstName: 'Sample Town',
        },
      ]);
    });

    it('orders entities person, place, event, group, thing and keeps the unsure flags', async () => {
      const { entities, relations } = await sut.getAssetGraph(page.p2, scope());
      expect(entities.map(({ name, unsure }) => [name, unsure])).toEqual([
        ['Ann Example', true],
        ['Spring Fair', false],
      ]);
      expect(relations.map(({ id, unsure }) => [id, unsure])).toEqual([
        [4, false],
        [2, true],
      ]);
    });

    // the caller has checked read access to the page (requireAccess); counts stay over the listed pages
    it('shows a page the caller may read through sharing, counting only the pages the lists show', async () => {
      const { entities, relations } = await sut.getAssetGraph(page.q1, scope());
      expect(nameAndCount(entities)).toEqual([
        ['Ann Example', 4],
        ['Bob Hidden', 0],
      ]);
      expect(relations.map(({ id }) => id)).toEqual([3]);
    });

    it('counts locked pages only with locked access', async () => {
      const { entities } = await sut.getAssetGraph(page.p6, scope());
      expect(nameAndCount(entities)).toEqual([['Ann Example', 4]]);
      const locked = await sut.getAssetGraph(page.p6, scope({ withLocked: true }));
      expect(nameAndCount(locked.entities)).toEqual([['Ann Example', 5]]);
    });
  });

  describe('getEntity', () => {
    it('counts and dates the visible pages only', async () => {
      await expect(sut.getEntity(1, scope())).resolves.toEqual({
        id: 1,
        type: 'person',
        name: 'Ann Example',
        kind: 'friend',
        note: 'a made-up person',
        aliases: ['Annie'],
        pageCount: 4,
        firstDate: '2001-01-01',
        lastDate: '2001-05-01',
      });
      await expect(sut.getEntity(1, scope({ withLocked: true }))).resolves.toEqual(
        expect.objectContaining({ pageCount: 5, lastDate: '2001-06-01' }),
      );
    });

    it('does not find an entity whose pages are all invisible', async () => {
      await expect(sut.getEntity(5, scope())).resolves.toBeUndefined();
      await expect(sut.getEntity(5, scope({ userId: other }))).resolves.toEqual(
        expect.objectContaining({ name: 'Bob Hidden', pageCount: 1, firstDate: '2001-01-15' }),
      );
      await expect(sut.getEntity(999, scope())).resolves.toBeUndefined();
    });

    it("counts a partner's pages, as the text search does, but never a partner's locked page", async () => {
      const partners = scope({ userIds: [owner, other], withLocked: true });
      await expect(sut.getEntity(5, partners)).resolves.toEqual(
        expect.objectContaining({ pageCount: 1, firstDate: '2001-01-15' }),
      );
      await expect(sut.getEntity(1, partners)).resolves.toEqual(expect.objectContaining({ pageCount: 6 }));
    });

    it('counts every page of the album, whoever owns it', async () => {
      await expect(sut.getEntity(5, scope({ albumId: otherAlbumId }))).resolves.toEqual(
        expect.objectContaining({ pageCount: 1 }),
      );
    });
  });

  describe('getConnections', () => {
    it('lists entities linked by a relation with visible evidence, most pages first', async () => {
      const connections = await sut.getConnections(1, scope());
      expect(connections).toEqual([
        {
          id: 3,
          type: 'place',
          name: 'Sample Town',
          kind: 'town',
          pageCount: 3,
          firstDate: '2001-01-01',
          lastDate: '2001-03-01',
          types: expect.arrayContaining([
            { type: 'lived_in', outgoing: true },
            { type: 'visited', outgoing: true },
          ]),
        },
        {
          id: 2,
          type: 'person',
          name: 'Joanne Sample',
          kind: null,
          pageCount: 2,
          firstDate: '2001-01-01',
          lastDate: '2001-02-01',
          types: [{ type: 'friend_of', outgoing: false }],
        },
      ]);
      expect(connections[0].types).toHaveLength(2);
    });

    it('caps the list', async () => {
      await expect(sut.getConnections(1, scope(), 1)).resolves.toHaveLength(1);
    });

    it('shows a connection only through visible evidence', async () => {
      await expect(sut.getConnections(5, scope())).resolves.toEqual([]);
      const connections = await sut.getConnections(5, scope({ userId: other }));
      expect(connections.map(({ name, pageCount }) => [name, pageCount])).toEqual([['Ann Example', 1]]);
    });
  });

  describe('getEntityPages', () => {
    it('lists the visible pages by page date with a total', async () => {
      const result = await sut.getEntityPages(1, scope(), { page: 1, size: 100 });
      expect(ids(result.items)).toEqual([page.p1, page.p2, page.p3, page.p5]);
      expect(result).toEqual(expect.objectContaining({ hasNextPage: false, total: 4 }));
    });

    it('pages and orders newest first on request', async () => {
      const first = await sut.getEntityPages(1, scope(), { page: 1, size: 3, order: 'desc' });
      expect(ids(first.items)).toEqual([page.p5, page.p3, page.p2]);
      expect(first).toEqual(expect.objectContaining({ hasNextPage: true, total: 4 }));
      const second = await sut.getEntityPages(1, scope(), { page: 2, size: 3, order: 'desc' });
      expect(ids(second.items)).toEqual([page.p1]);
      expect(second).toEqual(expect.objectContaining({ hasNextPage: false, total: 4 }));
    });

    it('includes the exif data on request', async () => {
      const { items } = await sut.getEntityPages(1, scope(), { page: 1, size: 1, withExif: true });
      expect(items[0]).toEqual(
        expect.objectContaining({ exifInfo: expect.objectContaining({ description: 'Met Ann at the station.' }) }),
      );
    });

    it('keeps pages without exif data, so the items agree with the total', async () => {
      const result = await sut.getEntityPages(9, scope(), { page: 1, size: 100, withExif: true });
      expect(ids(result.items)).toEqual([page.p1, page.p7]);
      expect(result.total).toBe(2);
      expect(result.items[1]).toEqual(expect.objectContaining({ exifInfo: null }));
    });

    it('with another entity, lists the pages that name both or are evidence between them', async () => {
      const both = await sut.getEntityPages(1, scope(), { page: 1, size: 100 }, 2);
      expect(ids(both.items)).toEqual([page.p1, page.p2]);
      expect(both.total).toBe(2);
      const reversed = await sut.getEntityPages(2, scope(), { page: 1, size: 100 }, 1);
      expect(ids(reversed.items)).toEqual([page.p1, page.p2]);
      const fair = await sut.getEntityPages(1, scope(), { page: 1, size: 100 }, 4);
      expect(ids(fair.items)).toEqual([page.p2]);
      const hidden = await sut.getEntityPages(1, scope(), { page: 1, size: 100 }, 5);
      expect(hidden).toEqual({ items: [], hasNextPage: false, total: 0 });
    });
  });

  describe('findEntities', () => {
    it('matches whole words of a name, not inside a longer word', async () => {
      await expect(names('ann')).resolves.toEqual([['Ann Example', 4]]);
      await expect(names('jo')).resolves.toEqual([]);
      await expect(names('Example')).resolves.toEqual([['Ann Example', 4]]);
    });

    it('matches the full name and aliases, case- and accent-insensitively', async () => {
      await expect(names('ANN example')).resolves.toEqual([['Ann Example', 4]]);
      await expect(names('annie')).resolves.toEqual([['Ann Example', 4]]);
      await expect(names('zoe')).resolves.toEqual([['Zoë Placeholder', 1]]);
    });

    it('lists the most pages first, then by name', async () => {
      await expect(names('sample')).resolves.toEqual([
        ['Joanne Sample', 3],
        ['Sample Town', 3],
      ]);
      await expect(sut.findEntities('sample', scope(), 1)).resolves.toHaveLength(1);
    });

    it('takes regex characters literally', async () => {
      await expect(names('Kite (toy)')).resolves.toEqual([['Red Kite (toy)', 1]]);
      await expect(names('.*')).resolves.toEqual([]);
      await expect(names('(')).resolves.toEqual([]);
      await expect(names('[a-z]+')).resolves.toEqual([]);
    });

    it('leaves out entities with no visible page', async () => {
      await expect(names('bob')).resolves.toEqual([]);
      await expect(names('bob', { userId: other })).resolves.toEqual([['Bob Hidden', 1]]);
    });

    it('counts only the pages in the album', async () => {
      await expect(names('ann', { albumId })).resolves.toEqual([['Ann Example', 2]]);
      await expect(names('joanne', { albumId })).resolves.toEqual([['Joanne Sample', 1]]);
      await expect(names('town', { albumId })).resolves.toEqual([['Sample Town', 1]]);
      await expect(names('kite', { albumId })).resolves.toEqual([]);
    });
  });

  describe('searchPages', () => {
    it('lists the pages of all the entities once each, by page date', async () => {
      const result = await sut.searchPages([2, 3], scope(), { page: 1, size: 100 });
      expect(ids(result.items)).toEqual([page.p1, page.p2, page.p3]);
      expect(result.total).toBe(3);
    });

    it('pages the results', async () => {
      const first = await sut.searchPages([1], scope(), { page: 1, size: 2 });
      expect(ids(first.items)).toEqual([page.p1, page.p2]);
      expect(first).toEqual(expect.objectContaining({ hasNextPage: true, total: 4 }));
      const second = await sut.searchPages([1], scope(), { page: 2, size: 2 });
      expect(ids(second.items)).toEqual([page.p3, page.p5]);
      expect(second.hasNextPage).toBe(false);
    });

    it('restricts to the album', async () => {
      const result = await sut.searchPages([1], scope({ albumId }), { page: 1, size: 100 });
      expect(ids(result.items)).toEqual([page.p2, page.p5]);
      expect(result.total).toBe(2);
    });

    it('finds nothing for no entities', async () => {
      await expect(sut.searchPages([], scope(), { page: 1, size: 100 })).resolves.toEqual({
        items: [],
        hasNextPage: false,
        total: 0,
      });
    });
  });
});
