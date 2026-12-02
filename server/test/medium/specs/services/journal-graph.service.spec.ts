// fork: journal graph - locked pages follow the session's PIN elevation as the database holds it when the request
// reads, not the elevation cached at authentication. All names are made up.
import { Kysely } from 'kysely';
import { AssetVisibility } from 'src/enum.js';
import { AccessRepository } from 'src/repositories/access.repository.js';
import { JournalGraphRepository } from 'src/repositories/journal-graph.repository.js';
import { LoggingRepository } from 'src/repositories/logging.repository.js';
import { DB } from 'src/schema/index.js';
import { JournalGraphService } from 'src/services/journal-graph.service.js';
import { newMediumService } from 'test/medium.factory.js';
import { factory } from 'test/small.factory.js';
import { getKyselyDB } from 'test/utils.js';

let defaultDatabase: Kysely<DB>;

beforeAll(async () => {
  defaultDatabase = await getKyselyDB();
});

describe(JournalGraphService.name, () => {
  it('shows locked pages only while the session row is elevated, whatever the authentication says', async () => {
    const { sut, ctx } = newMediumService(JournalGraphService, {
      database: defaultDatabase,
      real: [AccessRepository, JournalGraphRepository],
      mock: [LoggingRepository],
    });
    const { user } = await ctx.newUser();
    const { result: session } = await ctx.newSession({
      userId: user.id,
      pinExpiresAt: new Date(Date.now() - 60_000).toISOString(),
    });
    // authenticated while elevated, relocked since
    const auth = factory.auth({ user: { id: user.id }, session: { id: session.id, hasElevatedPermission: true } });
    const { asset: locked } = await ctx.newAsset({ ownerId: user.id, visibility: AssetVisibility.Locked });
    const { asset: open } = await ctx.newAsset({ ownerId: user.id });
    await defaultDatabase
      .insertInto('journal_graph_entity')
      .values([
        { id: 3001, type: 'person', name: 'entity 3001' },
        { id: 3002, type: 'person', name: 'entity 3002' },
      ])
      .execute();
    await defaultDatabase
      .insertInto('journal_graph_mention')
      .values([
        { entityId: 3001, assetId: locked.id, name: 'Locked Name' },
        { entityId: 3002, assetId: locked.id, name: 'Open Alias' },
        { entityId: 3002, assetId: open.id, name: 'Open Name' },
      ])
      .execute();
    await defaultDatabase
      .insertInto('journal_graph_relation')
      .values({ id: 3001, srcId: 3002, dstId: 3001, type: 'met' })
      .execute();
    await defaultDatabase
      .insertInto('journal_graph_evidence')
      .values({ relationId: 3001, assetId: locked.id })
      .execute();

    const read = async () => ({
      lockedEntity: await sut.getEntity(auth, 3001).catch(() => {}),
      openEntity: await sut.getEntity(auth, 3002),
      search: await sut.search(auth, { query: 'locked name', size: 10 }),
      page: await sut.getAsset(auth, locked.id),
    });

    const relocked = await read();
    expect(relocked.lockedEntity).toBeUndefined();
    expect(relocked.openEntity).toEqual(
      expect.objectContaining({ name: 'Open Name', aliases: [], pageCount: 1, connections: [] }),
    );
    expect(relocked.search.entities).toEqual([]);
    expect(relocked.page).toEqual({ entities: [], relations: [] });

    await defaultDatabase
      .updateTable('session')
      .set({ pinExpiresAt: new Date(Date.now() + 15 * 60_000).toISOString() })
      .where('id', '=', session.id)
      .execute();
    const elevated = await read();
    expect(elevated.lockedEntity).toEqual(expect.objectContaining({ name: 'Locked Name', pageCount: 1 }));
    expect(elevated.openEntity).toEqual(
      // equal counts: the first by alphabet
      expect.objectContaining({
        name: 'Open Alias',
        aliases: ['Open Name'],
        pageCount: 2,
        connections: [expect.anything()],
      }),
    );
    expect(elevated.search.entities.map(({ id }) => id)).toEqual([3001]);
    expect(elevated.page.entities.map(({ name }) => name)).toEqual(['Locked Name', 'Open Alias']);
  });
});
