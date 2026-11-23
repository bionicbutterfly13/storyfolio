// fork: search text - the SQL side of transcription-marker cleaning and the trigram indexes, on a real Postgres
import { schemaDiff, schemaFromCode, schemaFromDatabase } from '@immich/sql-tools';
import { CompiledQuery, Kysely, sql } from 'kysely';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { LoggingRepository } from 'src/repositories/logging.repository.js';
import { immich_uuid_v7 } from 'src/schema/functions.js';
import { DB } from 'src/schema/index.js';
import * as migration from 'src/schema/migrations/1792771200004-AddDescriptionSearchText.js';
import { BaseService } from 'src/services/base.service.js';
import { allTextTermPredicate } from 'src/utils/all-text-search.js';
import { stripPageMarkers } from 'src/utils/page-text-markers.js';
import { newMediumService } from 'test/medium.factory.js';
import { getKyselyDB } from 'test/utils.js';

type MarkerCase = { name: string; text: string; keep: string; drop: string };
const { cases } = JSON.parse(
  readFileSync(join(import.meta.dirname, '../../../fixtures/page-text-marker-cases.json'), 'utf8'),
) as { cases: MarkerCase[] };

const DATABASE_NAME = 'immich_search_text';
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

const explain = async (query: CompiledQuery) => {
  return defaultDatabase.connection().execute(async (connection) => {
    await sql`set enable_seqscan = off`.execute(connection);
    try {
      const { rows } = await connection.executeQuery<{ 'QUERY PLAN': string }>(
        CompiledQuery.raw(`explain ${query.sql}`, [...query.parameters]),
      );
      return rows.map((row) => row['QUERY PLAN']).join('\n');
    } finally {
      await sql`reset enable_seqscan`.execute(connection);
    }
  });
};

const searchText = (assetId: string) =>
  defaultDatabase
    .selectFrom('description_search_text')
    .select('text')
    .where('assetId', '=', assetId)
    .executeTakeFirst()
    .then((row) => row?.text);

beforeAll(async () => {
  defaultDatabase = await getKyselyDB(DATABASE_NAME.replace('immich_', ''));
});

describe('search text', () => {
  it('leaves no schema drift (functions, table, triggers, indexes and overrides all registered)', async () => {
    const drift = await getDrift();
    expect(drift.items.map((item) => item.type)).toEqual([]);
  });

  it('f_strip_page_markers gives the same text as the TypeScript rules for every shared case', async () => {
    const texts = cases.map(({ text }) => text);
    const { rows } = await sql<{ keep: string; drop: string }>`
      select f_strip_page_markers(t, false) as keep, f_strip_page_markers(t, true) as drop
      from unnest(${texts}::text[]) with ordinality as u(t, n) order by n
    `.execute(defaultDatabase);
    expect(rows).toHaveLength(cases.length);
    for (const [index, { name, text, keep, drop }] of cases.entries()) {
      expect(rows[index], name).toEqual({ keep, drop });
      expect(stripPageMarkers(text, { dropStruck: false }), name).toBe(keep);
    }
  });

  it('f_search_text unaccents (ligatures and combining marks too) and drops abbreviation dots', async () => {
    const { rows } = await sql<{ value: string }>`
      select f_search_text(t) as value from unnest(${['ﬁne Æsop', 'café', 'met U.N. today', 'Ray—Ban']}::text[])
      with ordinality as u(t, n) order by n
    `.execute(defaultDatabase);
    expect(rows.map(({ value }) => value)).toEqual(['fine AEsop', 'cafe', 'met UN today', 'Ray-Ban']);
  });

  it('keeps description_search_text in step with the description', async () => {
    const { ctx } = setup();
    const { user } = await ctx.newUser();
    const { asset } = await ctx.newAsset({ ownerId: user.id });

    await ctx.newExif({ assetId: asset.id, make: 'Canon' });
    await expect(searchText(asset.id)).resolves.toBeUndefined();

    await ctx.newExif({ assetId: asset.id, description: 'he turned [?] on the [crossed out] light at U.N.' });
    await expect(searchText(asset.id)).resolves.toBe('he turned on the \u{2} light at UN');

    await ctx.database
      .updateTable('asset_exif')
      .set({ description: 'went [strike]to the[/strike] café' })
      .where('assetId', '=', asset.id)
      .execute();
    await expect(searchText(asset.id)).resolves.toBe('went to the cafe');

    await ctx.database.updateTable('asset_exif').set({ description: '' }).where('assetId', '=', asset.id).execute();
    await expect(searchText(asset.id)).resolves.toBeUndefined();

    await ctx.newExif({ assetId: asset.id, description: 'back again' });
    await ctx.database.deleteFrom('asset').where('id', '=', asset.id).execute();
    await expect(searchText(asset.id)).resolves.toBeUndefined();
  });

  it('matches through the stored text: phrases across a marker, never marker words', async () => {
    const { ctx } = setup();
    const { user } = await ctx.newUser();
    const { asset } = await ctx.newAsset({ ownerId: user.id });
    await ctx.newExif({
      assetId: asset.id,
      description: 'he turned [?]\non the light [crossed out] and [illegible] left',
    });

    const find = async (term: string, pageTextOnly: boolean) => {
      const rows = await ctx.database
        .selectFrom('asset')
        .select('asset.id')
        .where('asset.id', '=', asset.id)
        .where(allTextTermPredicate(term, { viewingUserId: user.id, mediaLocation: '/data', pageTextOnly }))
        .execute();
      return rows.length > 0;
    };

    for (const pageTextOnly of [false, true]) {
      await expect(find('turned on', pageTextOnly)).resolves.toBe(true);
      await expect(find('the light', pageTextOnly)).resolves.toBe(true);
      // omission and unpaired struck markers are phrase barriers
      await expect(find('light and', pageTextOnly)).resolves.toBe(false);
      await expect(find('and left', pageTextOnly)).resolves.toBe(false);
      await expect(find('left', pageTextOnly)).resolves.toBe(true);
      await expect(find('crossed', pageTextOnly)).resolves.toBe(false);
      await expect(find('illegible', pageTextOnly)).resolves.toBe(false);
    }
  });

  it('cleans adversarial pages in linear time', async () => {
    const pages = [
      ' '.repeat(200_000) + 'x',
      '['.repeat(50_000),
      'lorem ipsum dolor sit amet, consectetur.\n'.repeat(25_000),
      '[strike] word '.repeat(20_000),
      '[strike]'.repeat(20_000) + 'x' + '[/strike]'.repeat(20_000),
      ' '.repeat(200_000) + 'x [illegible] y',
      (' '.repeat(1000) + 'x [illegible] ').repeat(2000),
      (' '.repeat(100) + 'x [crossed out] ').repeat(20_000),
      'a\u{2} b '.repeat(250_000),
    ];
    for (const page of pages) {
      const start = performance.now();
      await sql`select f_strip_page_markers(${page}, false), f_strip_page_markers(${page}, true)`.execute(
        defaultDatabase,
      );
      // generous: a few seconds at most on a loaded machine
      expect(performance.now() - start).toBeLessThan(30_000);
    }
  }, 300_000);

  it('lets the ILIKE pre-filters use the trigram indexes', async () => {
    const description = defaultDatabase
      .selectFrom('description_search_text')
      .select('assetId')
      .where(sql<boolean>`"text" ilike ${'%turned%on%'}`)
      .compile();
    expect(await explain(description)).toContain('description_search_text_trgm_idx');

    const ocr = defaultDatabase
      .selectFrom('ocr_search')
      .select('assetId')
      .where(sql<boolean>`f_search_text("text") ilike ${'%turned%on%'}`)
      .compile();
    expect(await explain(ocr)).toContain('idx_ocr_search_search_text');
  });

  it('migrates down cleanly and back up, refilling the search text', async () => {
    const { ctx } = setup();
    const { user } = await ctx.newUser();
    const { asset } = await ctx.newAsset({ ownerId: user.id });
    await ctx.newExif({ assetId: asset.id, description: 'one [?] two' });

    await migration.down(defaultDatabase);
    const { rows: leftover } = await sql<{ name: string }>`
      select proname as name from pg_proc
      where proname in ('f_search_text', 'f_strip_page_markers', 'description_search_text_sync')
      union all select tgname from pg_trigger where tgname like 'asset_exif_description_search_text_%'
      union all select relname from pg_class
      where relname in ('description_search_text', 'description_search_text_trgm_idx', 'idx_ocr_search_search_text')
      union all select name from migration_overrides
      where name in (
        'function_f_search_text', 'function_f_strip_page_markers', 'function_description_search_text_sync',
        'trigger_asset_exif_description_search_text_insert', 'trigger_asset_exif_description_search_text_update',
        'index_description_search_text_trgm_idx', 'index_idx_ocr_search_search_text'
      )
    `.execute(defaultDatabase);
    expect(leftover).toEqual([]);

    await migration.up(defaultDatabase);
    await expect(searchText(asset.id)).resolves.toBe('one two');
    const drift = await getDrift();
    expect(drift.items).toEqual([]);
  });
});
