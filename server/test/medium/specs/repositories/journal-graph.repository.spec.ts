// fork: journal graph - the graph tables and their read-only queries on a real Postgres. All names are made up.
import { schemaDiff, schemaFromCode, schemaFromDatabase } from '@immich/sql-tools';
import { Kysely } from 'kysely';
import { LoggingRepository } from 'src/repositories/logging.repository.js';
import { immich_uuid_v7 } from 'src/schema/functions.js';
import { DB } from 'src/schema/index.js';
import { BaseService } from 'src/services/base.service.js';
import { newMediumService } from 'test/medium.factory.js';
import { getKyselyDB } from 'test/utils.js';

const DATABASE_NAME = 'immich_journal_graph';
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
    await defaultDatabase.insertInto('journal_graph_mention').values({ entityId: 1, assetId: asset.id, name: 'Ann' }).execute();
    await defaultDatabase.insertInto('journal_graph_relation').values({ id: 1, srcId: 1, dstId: 2, type: 'lived_in' }).execute();
    await defaultDatabase.insertInto('journal_graph_evidence').values({ relationId: 1, assetId: asset.id }).execute();

    const entity = await defaultDatabase.selectFrom('journal_graph_entity').selectAll().where('id', '=', 1).executeTakeFirstOrThrow();
    expect(entity.aliases).toEqual([]);

    await defaultDatabase.deleteFrom('asset').where('id', '=', asset.id).execute();
    await expect(defaultDatabase.selectFrom('journal_graph_mention').selectAll().execute()).resolves.toEqual([]);
    await expect(defaultDatabase.selectFrom('journal_graph_evidence').selectAll().execute()).resolves.toEqual([]);

    await defaultDatabase.deleteFrom('journal_graph_entity').where('id', '=', 2).execute();
    await expect(defaultDatabase.selectFrom('journal_graph_relation').selectAll().execute()).resolves.toEqual([]);
    await defaultDatabase.deleteFrom('journal_graph_entity').execute();
  });
});
