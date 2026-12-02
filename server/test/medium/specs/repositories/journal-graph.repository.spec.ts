// fork: journal graph - the graph tables and their read-only queries on a real Postgres. All names are made up.
import { schemaDiff, schemaFromCode, schemaFromDatabase } from '@immich/sql-tools';
import { Kysely } from 'kysely';
import { ClsServiceManager } from 'nestjs-cls';
import { AuthDto } from 'src/dtos/auth.dto.js';
import { AssetVisibility } from 'src/enum.js';
import { CryptoRepository } from 'src/repositories/crypto.repository.js';
import {
  JournalGraphReader,
  JournalGraphRepository,
  JournalGraphScope,
} from 'src/repositories/journal-graph.repository.js';
import { LoggingRepository } from 'src/repositories/logging.repository.js';
import { VaultRepository } from 'src/repositories/vault.repository.js';
import { immich_uuid_v7 } from 'src/schema/functions.js';
import { DB } from 'src/schema/index.js';
import { BaseService } from 'src/services/base.service.js';
import { setVaultAccessContext } from 'src/utils/vault-access.js';
import { newMediumService } from 'test/medium.factory.js';
import { factory } from 'test/small.factory.js';
import { getKyselyDB } from 'test/utils.js';

const DATABASE_NAME = 'immich_journal_graph';
const ids = (items: Array<{ id: string }>) => items.map((item) => item.id);
const mention = (entityId: number, name: string, assetId: string, unsure = false, kind: string | null = null) => ({
  entityId,
  assetId,
  name,
  unsure,
  kind,
});
const nameAndCount = (entities: Array<{ name: string; pageCount: number }>) =>
  entities.map(({ name, pageCount }) => [name, pageCount]);
let defaultDatabase: Kysely<DB>;

type Reader = { [K in keyof JournalGraphReader]: JournalGraphReader[K] };
/** Each call is its own request: its own read-only snapshot (JournalGraphRepository.read). */
const requests = (repository: JournalGraphRepository) =>
  new Proxy({} as Reader, {
    get:
      (_, name: keyof JournalGraphReader) =>
      (...args: unknown[]) =>
        repository.read((reader) => (reader[name] as (...values: unknown[]) => Promise<unknown>)(...args)),
  });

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
    await expect(
      requests(new JournalGraphRepository(defaultDatabase)).hasVisibleGraph({ userId: user.id, withLocked: false }),
    ).resolves.toBe(false);
  });
});

describe(JournalGraphRepository.name, () => {
  let sut: Reader;
  let repository: JournalGraphRepository;
  let owner: string;
  let other: string;
  let third: string;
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
    repository = new JournalGraphRepository(defaultDatabase);
    sut = requests(repository);
    const { ctx } = setup();
    ({
      user: { id: owner },
    } = await ctx.newUser());
    ({
      user: { id: third },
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
    // a timeline partner's archived page: partners share only their timeline
    await newPage('r1', '2001-09-01', { ownerId: third, visibility: AssetVisibility.Archive });
    await newPage('r2', '2001-10-01', { ownerId: third });
    // the third user shares their timeline with the owner
    await ctx.newPartner({ sharedById: third, sharedWithId: owner, inTimeline: true });
    ({
      album: { id: albumId },
    } = await ctx.newAlbum({ ownerId: owner, albumName: 'Example album' }, [page.p2, page.p5]));
    ({
      album: { id: otherAlbumId },
    } = await ctx.newAlbum({ ownerId: other, albumName: 'Shared example album' }, [page.q1]));
    // the owner may read the other user's page q1 through this shared album
    await ctx.newAlbumUser({ albumId: otherAlbumId, userId: owner });

    await defaultDatabase
      .insertInto('journal_graph_entity')
      .values([
        // the loader keeps no page text on entity rows: the name is a placeholder, kind and note are empty
        { id: 1, type: 'person', name: 'entity 1' },
        { id: 2, type: 'person', name: 'entity 2' },
        { id: 3, type: 'place', name: 'entity 3' },
        { id: 4, type: 'event', name: 'entity 4' },
        { id: 5, type: 'person', name: 'entity 5' },
        // row text is never shown: an entity seen only through evidence is called by its id
        { id: 6, type: 'group', name: 'Row Text Not Shown' },
        { id: 7, type: 'thing', name: 'entity 7' },
        { id: 8, type: 'person', name: 'entity 8' },
        { id: 9, type: 'thing', name: 'entity 9' },
        { id: 10, type: 'person', name: 'entity 10' },
        // the one fixed name the server keeps from a row: the journal's author, reached only through relations
        { id: 11, type: 'person', name: 'the author' },
        { id: 12, type: 'person', name: 'entity 12' },
        { id: 13, type: 'person', name: 'entity 13' },
      ])
      .execute();
    await defaultDatabase
      .insertInto('journal_graph_mention')
      .values([
        mention(1, 'Ann', page.p1, false, 'friend'),
        mention(2, 'Joanne', page.p1),
        mention(3, 'the town', page.p1, false, 'town'),
        mention(1, 'Annie', page.p2, true),
        mention(4, 'the fair', page.p2),
        mention(2, 'Joanne', page.p3),
        mention(7, 'Red Kite (toy)', page.p3),
        // equal counts: the first by alphabet, case-insensitive
        mention(3, 'Sample Town', page.p3, false, 'town'),
        mention(4, 'the spring fair', page.p3),
        // a pronoun is never a name
        mention(2, 'she', page.p2),
        // a one-letter name is never matched
        mention(10, 'J', page.p5),
        // only a pronoun is written for it, so the pronoun is its name
        mention(13, 'he', page.p7),
        mention(1, 'Annette', page.r1),
        mention(12, 'Archived Secret', page.r1),
        mention(8, 'Zoë', page.r2),
        mention(1, 'Ann', page.p4),
        // the kind is read per page: this one is on a trashed page
        mention(5, 'Bob', page.p4, false, 'fictional'),
        mention(1, 'Ann', page.p5),
        mention(8, 'Zoë', page.p5, false, 'fictional'),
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
        { id: 6, srcId: 11, dstId: 3, type: 'wrote_about' },
        { id: 7, srcId: 1, dstId: 12, type: 'met' },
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
        { relationId: 6, assetId: page.p3 },
        { relationId: 7, assetId: page.r1 },
      ])
      .execute();
  });

  it("knows whether the caller's visible pages hold any of the graph", async () => {
    await expect(sut.hasVisibleGraph(scope())).resolves.toBe(true);
    await expect(sut.hasVisibleGraph(scope({ userId: other }))).resolves.toBe(true);
    const { ctx } = setup();
    const { user: stranger } = await ctx.newUser();
    await expect(sut.hasVisibleGraph(scope({ userId: stranger.id }))).resolves.toBe(false);
  });

  describe('one snapshot per request', () => {
    it('answers the whole request from the snapshot its first query saw, while a new request sees changes', async () => {
      const partners = scope({ userIds: [owner, third] });
      const seen = await repository.read(async (graph) => {
        const first = await graph.getEntity(8, partners);
        const partnerIds = await graph.timelinePartnerIds(owner);
        // a second connection, in the middle of the request: the page is trashed and the partner revoked
        await defaultDatabase.updateTable('asset').set({ deletedAt: new Date() }).where('id', '=', page.p5).execute();
        await defaultDatabase.deleteFrom('partner').where('sharedById', '=', third).execute();
        return {
          first,
          partnerIds,
          later: await graph.getEntity(8, partners),
          partnerIdsLater: await graph.timelinePartnerIds(owner),
          pages: await graph.getEntityPages(8, partners, { page: 1, size: 10 }),
          labels: await graph.entityLabels([8], partners),
        };
      });
      try {
        expect(seen.first).toEqual(expect.objectContaining({ name: 'Zoë', pageCount: 2 }));
        expect(seen.later).toEqual(seen.first);
        expect(seen.partnerIds).toEqual([third]);
        expect(seen.partnerIdsLater).toEqual([third]);
        expect(seen.pages.total).toBe(2);
        expect(seen.labels.get(8)).toEqual({ name: 'Zoë', aliases: [], kind: 'fictional' });

        // a new request sees the change
        await expect(sut.getEntity(8, partners)).resolves.toEqual(expect.objectContaining({ pageCount: 1 }));
        await expect(sut.timelinePartnerIds(owner)).resolves.toEqual([]);
      } finally {
        await defaultDatabase.updateTable('asset').set({ deletedAt: null }).where('id', '=', page.p5).execute();
        const { ctx } = setup();
        await ctx.newPartner({ sharedById: third, sharedWithId: owner, inTimeline: true });
      }
    });

    it('checks album membership inside the snapshot', async () => {
      await expect(sut.getEntity(5, scope({ albumId: otherAlbumId, userId: third }))).resolves.toBeUndefined();
      await expect(sut.getEntity(5, scope({ albumId: otherAlbumId }))).resolves.toEqual(
        expect.objectContaining({ pageCount: 1 }),
      );
    });
  });

  describe('getAssetGraph', () => {
    it('lists the entities and relations of a page, people first, named from the visible pages', async () => {
      const { entities, relations } = await sut.getAssetGraph(page.p1, scope());
      expect(entities).toEqual([
        {
          id: 1,
          type: 'person',
          name: 'Ann',
          kind: 'friend',
          note: null,
          nameOnPage: 'Ann',
          unsure: false,
          pageCount: 4,
        },
        {
          id: 2,
          type: 'person',
          name: 'Joanne',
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
          name: 'notebook',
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
          srcName: 'Ann',
          dstId: 3,
          dstType: 'place',
          dstName: 'Sample Town',
        },
      ]);
    });

    it('orders entities person, place, event, group, thing and keeps the unsure flags', async () => {
      const { entities, relations } = await sut.getAssetGraph(page.p2, scope());
      expect(entities.map(({ name, nameOnPage, unsure }) => [name, nameOnPage, unsure])).toEqual([
        ['Ann', 'Annie', true],
        ['Joanne', 'she', false],
        ['the fair', 'the fair', false],
      ]);
      expect(relations.map(({ id, unsure }) => [id, unsure])).toEqual([
        [4, false],
        [2, true],
      ]);
    });

    // the caller has checked read access to the page (requireAccess); counts stay over the listed pages
    it('shows a page the caller may read through sharing, counting only the pages the lists show', async () => {
      const { entities, relations } = await sut.getAssetGraph(page.q1, scope());
      // named from this page too, which the caller may read
      expect(nameAndCount(entities)).toEqual([
        ['Ann', 4],
        ['Bob', 0],
      ]);
      expect(relations.map(({ id }) => id)).toEqual([3]);
    });

    it("shows a partner's timeline page, never a partner's archived page, even when asked directly", async () => {
      const partners = scope({ userIds: [owner, third] });
      const shared = await sut.getAssetGraph(page.r2, partners);
      expect(shared.entities.map(({ name }) => name)).toEqual(['Zoë']);
      await expect(sut.getAssetGraph(page.r1, partners)).resolves.toEqual({ entities: [], relations: [] });
      await expect(sut.getAssetGraph(page.r1, scope())).resolves.toEqual({ entities: [], relations: [] });
    });

    it('shows nothing of a page the caller has no way to read', async () => {
      await expect(sut.getAssetGraph(page.q1, scope({ userId: third }))).resolves.toEqual({
        entities: [],
        relations: [],
      });
    });

    it('shows a locked page only to its owner with locked access', async () => {
      await expect(sut.getAssetGraph(page.p6, scope())).resolves.toEqual({ entities: [], relations: [] });
      const locked = await sut.getAssetGraph(page.p6, scope({ withLocked: true }));
      expect(nameAndCount(locked.entities)).toEqual([['Ann', 5]]);
      // another user's locked page, even with locked access of one's own
      await expect(sut.getAssetGraph(page.q2, scope({ userIds: [owner, other], withLocked: true }))).resolves.toEqual({
        entities: [],
        relations: [],
      });
    });

    it('never shows a trashed page, whatever access let the caller ask', async () => {
      await expect(sut.getAssetGraph(page.p4, scope())).resolves.toEqual({ entities: [], relations: [] });
      await expect(sut.getAssetGraph(page.p4, scope({ withLocked: true }))).resolves.toEqual({
        entities: [],
        relations: [],
      });
    });
  });

  describe('getEntity', () => {
    it('counts and dates the visible pages only', async () => {
      await expect(sut.getEntity(1, scope())).resolves.toEqual({
        id: 1,
        type: 'person',
        name: 'Ann',
        kind: 'friend',
        note: null,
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
        expect.objectContaining({ name: 'Bob', pageCount: 1, firstDate: '2001-01-15' }),
      );
      await expect(sut.getEntity(999, scope())).resolves.toBeUndefined();
    });

    it('names an entity only from the pages the caller may see', async () => {
      // the other user sees one page that names Ann: none of the owner's names, aliases or the note
      await expect(sut.getEntity(1, scope({ userId: other }))).resolves.toEqual(
        expect.objectContaining({ name: 'Ann', aliases: [], note: null, pageCount: 1 }),
      );
      // a pronoun is never a name or an alias while another name is written
      await expect(sut.getEntity(2, scope())).resolves.toEqual(
        expect.objectContaining({ name: 'Joanne', aliases: [], note: null }),
      );
      await expect(sut.getEntity(13, scope())).resolves.toEqual(expect.objectContaining({ name: 'he', aliases: [] }));
      await expect(sut.getEntity(3, scope())).resolves.toEqual(
        expect.objectContaining({ name: 'Sample Town', aliases: ['the town'] }),
      );
      await expect(sut.getEntity(4, scope())).resolves.toEqual(
        expect.objectContaining({ name: 'the fair', aliases: ['the spring fair'] }),
      );
    });

    it('never shows the placeholder name of an entity with a visible written name', async () => {
      const graphs = await Promise.all([page.p1, page.p2, page.p3].map((id) => sut.getAssetGraph(id, scope())));
      const shown = [
        ...graphs.flatMap(({ entities }) => entities),
        ...(await sut.getConnections(1, scope())),
        ...(await sut.findEntities('the', scope())),
      ];
      expect(shown.length).toBeGreaterThan(5);
      for (const { name } of shown) {
        expect(name).not.toMatch(/^entity \d+$/);
      }
      // an entity seen only through relation evidence is called by its id, never by its row text; the author is
      // the one fixed name
      const connections = await sut.getConnections(3, scope());
      expect(connections.map(({ id, name }) => [id, name])).toEqual(
        expect.arrayContaining([
          [6, 'entity 6'],
          [11, 'the author'],
        ]),
      );
      const { relations } = await sut.getAssetGraph(page.p3, scope());
      expect(relations.map(({ srcName, dstName }) => [srcName, dstName])).toEqual(
        expect.arrayContaining([
          ['Sample Town', 'entity 6'],
          ['the author', 'Sample Town'],
        ]),
      );
      await expect(sut.getEntity(6, scope())).resolves.toEqual(expect.objectContaining({ name: 'entity 6' }));
    });

    it('takes the kind from the visible pages only', async () => {
      await expect(sut.getEntity(8, scope())).resolves.toEqual(expect.objectContaining({ kind: 'fictional' }));
      await expect(sut.getEntity(3, scope())).resolves.toEqual(expect.objectContaining({ kind: 'town' }));
      await expect(sut.getEntity(2, scope())).resolves.toEqual(expect.objectContaining({ kind: null }));
      // its only fictional mention is on a page the other user cannot see
      await expect(sut.getEntity(5, scope({ userId: other }))).resolves.toEqual(
        expect.objectContaining({ name: 'Bob', kind: null }),
      );
      const { entities } = await sut.getAssetGraph(page.q1, scope({ userId: other }));
      expect(entities.map(({ name, kind }) => [name, kind])).toEqual([
        ['Ann', null],
        ['Bob', null],
      ]);
    });

    it("counts a partner's pages, as the text search does, but never a partner's locked page", async () => {
      const partners = scope({ userIds: [owner, other], withLocked: true });
      await expect(sut.getEntity(5, partners)).resolves.toEqual(
        expect.objectContaining({ pageCount: 1, firstDate: '2001-01-15' }),
      );
      await expect(sut.getEntity(1, partners)).resolves.toEqual(expect.objectContaining({ pageCount: 6 }));
    });

    it("never shows a partner's archived page: partners share their timeline only", async () => {
      const partners = scope({ userIds: [owner, third] });
      await expect(sut.getEntity(12, partners)).resolves.toBeUndefined();
      await expect(sut.getEntity(1, partners)).resolves.toEqual(
        expect.objectContaining({ aliases: ['Annie'], pageCount: 4 }),
      );
      const connections = await sut.getConnections(1, partners);
      expect(connections.map(({ id }) => id)).not.toContain(12);
      await expect(names('annette', { userIds: [owner, third] })).resolves.toEqual([]);
      await expect(names('archived secret', { userIds: [owner, third] })).resolves.toEqual([]);
      const pages = await sut.getEntityPages(1, partners, { page: 1, size: 100, withExif: true });
      expect(ids(pages.items)).not.toContain(page.r1);
      expect(pages.total).toBe(4);
      // the owner of the archived page sees it
      await expect(sut.getEntity(12, scope({ userId: third }))).resolves.toEqual(
        expect.objectContaining({ name: 'Archived Secret' }),
      );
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
          name: 'Joanne',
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
      expect(connections.map(({ name, pageCount }) => [name, pageCount])).toEqual([['Ann', 1]]);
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
    it('matches whole words of a name written on a visible page, not inside a longer word', async () => {
      await expect(names('ann')).resolves.toEqual([['Ann', 4]]);
      await expect(names('jo')).resolves.toEqual([]);
      // never the entity row
      await expect(names('entity')).resolves.toEqual([]);
      await expect(names('author')).resolves.toEqual([]);
    });

    it('matches every written name, case- and accent-insensitively', async () => {
      await expect(names('ANN')).resolves.toEqual([['Ann', 4]]);
      await expect(names('annie')).resolves.toEqual([['Ann', 4]]);
      await expect(names('zoe')).resolves.toEqual([['Zoë', 1]]);
    });

    it('lists the most pages first, then by name', async () => {
      await expect(names('the')).resolves.toEqual([
        ['Sample Town', 3],
        ['the fair', 2],
      ]);
      await expect(sut.findEntities('the', scope(), 1)).resolves.toHaveLength(1);
    });

    it('takes regex characters literally', async () => {
      await expect(names('Kite (toy)')).resolves.toEqual([['Red Kite (toy)', 1]]);
      await expect(names('.*')).resolves.toEqual([]);
      await expect(names('(')).resolves.toEqual([]);
      await expect(names('[a-z]+')).resolves.toEqual([]);
    });

    it('never matches a pronoun', async () => {
      await expect(names('she')).resolves.toEqual([]);
      await expect(names('he')).resolves.toEqual([]);
      await expect(names('i')).resolves.toEqual([]);
    });

    it('matches a one-letter query only to a name written as that letter standing alone', async () => {
      await defaultDatabase
        .insertInto('journal_graph_entity')
        .values([
          { id: 14, type: 'person', name: 'entity 14' },
          { id: 15, type: 'person', name: 'entity 15' },
          { id: 16, type: 'person', name: 'entity 16' },
          { id: 17, type: 'thing', name: 'entity 17' },
        ])
        .execute();
      await defaultDatabase
        .insertInto('journal_graph_mention')
        .values([
          // the letter as one word of a longer name is not the letter standing alone
          mention(14, 'Kay J Doe', page.p1),
          // an initial written with its dot is
          mention(15, 'j.', page.p1),
          // only a pronoun is written for it
          mention(16, 'I', page.p1),
          // a digit is not a letter
          mention(17, '7', page.p1),
        ])
        .execute();
      try {
        await expect(names('j')).resolves.toEqual([
          ['J', 1],
          ['j.', 1],
        ]);
        await expect(names(' J ')).resolves.toEqual([
          ['J', 1],
          ['j.', 1],
        ]);
        await expect(names('kay')).resolves.toEqual([['Kay J Doe', 1]]);
        // no name is written as these letters alone
        await expect(names('a')).resolves.toEqual([]);
        await expect(names('k')).resolves.toEqual([]);
        // a pronoun stays a pronoun; punctuation alone names nothing
        await expect(names('i')).resolves.toEqual([]);
        await expect(names('.')).resolves.toEqual([]);
        await expect(names('7')).resolves.toEqual([]);
        // only on the caller's visible pages
        await expect(names('j', { userId: other })).resolves.toEqual([]);
      } finally {
        await defaultDatabase.deleteFrom('journal_graph_entity').where('id', 'in', [14, 15, 16, 17]).execute();
      }
    });

    it("matches only the names on the caller's visible pages", async () => {
      await expect(names('bob')).resolves.toEqual([]);
      await expect(names('bob', { userId: other })).resolves.toEqual([['Bob', 1]]);
      await expect(names('annie', { userId: other })).resolves.toEqual([]);
      await expect(names('ann', { userId: other })).resolves.toEqual([['Ann', 1]]);
    });

    it('counts and names from the pages in the album only', async () => {
      await expect(names('ann', { albumId })).resolves.toEqual([['Ann', 2]]);
      await expect(names('joanne', { albumId })).resolves.toEqual([]);
      await expect(names('town', { albumId })).resolves.toEqual([]);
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

    it('orders by page date, newest first on request, and pages in that order', async () => {
      const ascending = await sut.searchPages([1], scope(), { page: 1, size: 100, order: 'asc' });
      expect(ids(ascending.items)).toEqual([page.p1, page.p2, page.p3, page.p5]);
      const first = await sut.searchPages([1], scope(), { page: 1, size: 3, order: 'desc' });
      expect(ids(first.items)).toEqual([page.p5, page.p3, page.p2]);
      expect(first).toEqual(expect.objectContaining({ hasNextPage: true, total: 4 }));
      const second = await sut.searchPages([1], scope(), { page: 2, size: 3, order: 'desc' });
      expect(ids(second.items)).toEqual([page.p1]);
      expect(second).toEqual(expect.objectContaining({ hasNextPage: false, total: 4 }));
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

// the same hidden gallery (vault) fixture as the all-text search spec
describe('journal graph in the hidden gallery (vault)', () => {
  const crypto = new CryptoRepository();
  const pin = '654321';

  it('shows no name, relation or page that exists only on a page in a hidden album while it is locked', async () => {
    const sut = requests(new JournalGraphRepository(defaultDatabase));
    const { ctx } = setup();
    const { user } = await ctx.newUser();
    await ctx.database
      .updateTable('user')
      .set({ password: await crypto.hashBcrypt('fixture-account-password', 4) })
      .where('id', '=', user.id)
      .execute();
    const { result: session } = await ctx.newSession({ userId: user.id });
    const auth = factory.auth({ user: { id: user.id }, session: { id: session.id } });
    const vault = new VaultRepository(ctx.database, crypto);
    expect(await vault.attempt(auth, { operation: 'setup', pin, password: 'fixture-account-password' })).toEqual({
      kind: 'ok',
    });
    const inRequest = <T>(read: () => Promise<T>, as: AuthDto = auth) =>
      ClsServiceManager.getClsService().run(async () => {
        setVaultAccessContext(as);
        return read();
      });

    const { asset: open } = await ctx.newAsset({ ownerId: user.id });
    const { asset: secret } = await ctx.newAsset({ ownerId: user.id });
    const { album } = await ctx.newAlbum({ ownerId: user.id, albumName: 'Private' }, [secret.id]);
    expect(await vault.attempt(auth, { operation: 'unlock', pin })).toEqual({ kind: 'ok' });
    expect(await vault.setHidden(auth, album.id, true)).toBe(true);
    await vault.lock(auth);

    await defaultDatabase
      .insertInto('journal_graph_entity')
      .values([
        { id: 101, type: 'person', name: 'entity 101' },
        { id: 102, type: 'person', name: 'entity 102' },
      ])
      .execute();
    await defaultDatabase
      .insertInto('journal_graph_mention')
      .values([
        mention(101, 'Open Name', open.id),
        mention(101, 'Secret Alias', secret.id),
        mention(102, 'Hidden One', secret.id),
      ])
      .execute();
    await defaultDatabase
      .insertInto('journal_graph_relation')
      .values({ id: 101, srcId: 101, dstId: 102, type: 'met' })
      .execute();
    await defaultDatabase
      .insertInto('journal_graph_evidence')
      .values({ relationId: 101, assetId: secret.id })
      .execute();

    const scope = { userId: user.id, withLocked: false };
    const read = () =>
      inRequest(async () => ({
        open: await sut.getEntity(101, scope),
        hidden: await sut.getEntity(102, scope),
        connections: await sut.getConnections(101, scope),
        secretPage: await sut.getAssetGraph(secret.id, scope),
        openPage: await sut.getAssetGraph(open.id, scope),
        pages: await sut.getEntityPages(101, scope, { page: 1, size: 10 }).then(({ items }) => ids(items)),
        bySecretName: await sut.findEntities('secret alias', scope),
        byHiddenName: await sut.findEntities('hidden', scope),
      }));

    const locked = await read();
    expect(locked.open).toEqual(expect.objectContaining({ name: 'Open Name', aliases: [], pageCount: 1 }));
    expect(locked.hidden).toBeUndefined();
    expect(locked.connections).toEqual([]);
    expect(locked.secretPage).toEqual({ entities: [], relations: [] });
    expect(locked.openPage.entities.map(({ name }) => name)).toEqual(['Open Name']);
    expect(locked.pages).toEqual([open.id]);
    expect(locked.bySecretName).toEqual([]);
    expect(locked.byHiddenName).toEqual([]);

    // unlocking the hidden gallery shows it again
    expect(await vault.attempt(auth, { operation: 'unlock', pin })).toEqual({ kind: 'ok' });
    const unlocked = await read();
    expect(unlocked.open).toEqual(expect.objectContaining({ aliases: ['Secret Alias'], pageCount: 2 }));
    expect(unlocked.hidden).toEqual(expect.objectContaining({ name: 'Hidden One' }));
    expect(unlocked.connections.map(({ name }) => name)).toEqual(['Hidden One']);
    expect(unlocked.secretPage.relations.map(({ srcName, dstName }) => [srcName, dstName])).toEqual([
      ['Open Name', 'Hidden One'],
    ]);
    expect(unlocked.bySecretName.map(({ id }) => id)).toEqual([101]);
  });
});

describe('journal graph entity with many connections', () => {
  it('caps the connections at 200 in the database, most pages first, then by name', async () => {
    const sut = requests(new JournalGraphRepository(defaultDatabase));
    const { ctx } = setup();
    const { user } = await ctx.newUser();
    const pages: string[] = [];
    for (let index = 0; index < 10; index++) {
      const { asset } = await ctx.newAsset({ ownerId: user.id });
      pages.push(asset.id);
    }
    const author = 2000;
    const count = 300;
    await defaultDatabase
      .insertInto('journal_graph_entity')
      .values([
        { id: author, type: 'person', name: 'the author' },
        ...Array.from({ length: count }, (_, index) => ({ id: author + 1 + index, type: 'person', name: 'x' })),
      ])
      .execute();
    await defaultDatabase
      .insertInto('journal_graph_relation')
      .values(
        Array.from({ length: count }, (_, index) => ({
          id: author + index,
          srcId: author,
          dstId: author + 1 + index,
          type: 'knows',
        })),
      )
      .execute();
    // entity k is evidenced on 1, 2 or 3 pages (k % 3 + 1): 100 of each
    await defaultDatabase
      .insertInto('journal_graph_evidence')
      .values(
        Array.from({ length: count }, (_, index) =>
          Array.from({ length: (index % 3) + 1 }, (_, step) => ({
            relationId: author + index,
            assetId: pages[(index + step) % pages.length],
          })),
        ).flat(),
      )
      .execute();
    // every connection named on a page, so names, not ids, order each page count
    await defaultDatabase
      .insertInto('journal_graph_mention')
      .values(
        Array.from({ length: count }, (_, index) => ({
          entityId: author + 1 + index,
          assetId: pages[index % pages.length],
          name: `Name ${String(count - index).padStart(3, '0')}`,
        })),
      )
      .execute();

    const scope = { userId: user.id, withLocked: false };
    const started = Date.now();
    const connections = await sut.getConnections(author, scope);
    const elapsed = Date.now() - started;

    expect(connections).toHaveLength(200);
    expect(connections.slice(0, 100).every(({ pageCount }) => pageCount === 3)).toBe(true);
    expect(connections.slice(100).every(({ pageCount }) => pageCount === 2)).toBe(true);
    for (const part of [connections.slice(0, 100), connections.slice(100)]) {
      const shown = part.map(({ name }) => name);
      expect(shown).toEqual(shown.toSorted());
    }
    expect(elapsed).toBeLessThan(5000);
    // the author is reached only through relations: its fixed name, and labels for any number of entities
    await expect(sut.getEntity(author, scope)).resolves.toEqual(expect.objectContaining({ name: 'the author' }));
    const labels = await sut.entityLabels(
      Array.from({ length: 70_000 }, (_, index) => author + 1 + index),
      scope,
    );
    expect(labels.size).toBe(count);
  });
});
