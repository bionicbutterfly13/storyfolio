import { Kysely, sql } from 'kysely';
import type { DB } from 'src/schema/index.js';
import { LoggingRepository } from 'src/repositories/logging.repository.js';
import { down, up } from 'src/schema/migrations/1792771200001-AlignHiddenGalleryIndexes.js';
import { BaseService } from 'src/services/base.service.js';
import { newMediumService } from 'test/medium.factory.js';
import { getKyselyDB } from 'test/utils.js';

let db: Kysely<DB>;
beforeAll(async () => {
  db = await getKyselyDB();
});

const indexes = async () => {
  const { rows } = await sql<{ indexname: string; indexdef: string }>`
    SELECT indexname, indexdef FROM pg_indexes
    WHERE schemaname = 'public' AND tablename = 'user_hidden_album'
    ORDER BY indexname
  `.execute(db);
  return rows;
};

it('fresh migrations create both schema-expected indexes', async () => {
  const rows = await indexes();
  expect(rows.map((row) => row.indexname)).toEqual([
    'user_hidden_album_albumId_idx',
    'user_hidden_album_pkey',
    'user_hidden_album_userId_idx',
  ]);
  expect(rows.find((row) => row.indexname === 'user_hidden_album_albumId_idx')?.indexdef).toContain('("albumId")');
  expect(rows.find((row) => row.indexname === 'user_hidden_album_userId_idx')?.indexdef).toContain('("userId")');
});

it('upgrades the deployed legacy indexes and rolls back without changing hidden membership', async () => {
  const { ctx } = newMediumService(BaseService, { database: db, real: [], mock: [LoggingRepository] });
  const { user } = await ctx.newUser();
  const { album } = await ctx.newAlbum({ ownerId: user.id });
  const membership = { userId: user.id, albumId: album.id };
  await db.insertInto('user_hidden_album').values(membership).execute();
  await down(db);
  const legacy = await indexes();
  expect(legacy.map((row) => row.indexname)).toEqual(['IDX_user_hidden_album_albumId', 'user_hidden_album_pkey']);
  const original = await sql<{ oid: number }>`SELECT '"IDX_user_hidden_album_albumId"'::regclass::oid AS oid`.execute(
    db,
  );
  await up(db);
  const renamed = await sql<{ oid: number }>`SELECT '"user_hidden_album_albumId_idx"'::regclass::oid AS oid`.execute(
    db,
  );
  expect(renamed.rows[0].oid).toBe(original.rows[0].oid);
  expect(await db.selectFrom('user_hidden_album').selectAll().where('userId', '=', user.id).execute()).toEqual([
    membership,
  ]);
});
