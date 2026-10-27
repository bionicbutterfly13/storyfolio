import { Kysely, sql } from 'kysely';
import { getVectorExtension } from 'src/repositories/database.repository.js';
import { vectorIndexQuery } from 'src/utils/database.js';

export async function up(db: Kysely<any>): Promise<void> {
  const vectorExtension = await getVectorExtension(db);

  await sql`CREATE TABLE "description_search" ("assetId" uuid NOT NULL, "embedding" vector(768) NOT NULL);`.execute(
    db,
  );
  await sql`ALTER TABLE "description_search" ALTER COLUMN "embedding" SET STORAGE EXTERNAL;`.execute(db);
  await sql`ALTER TABLE "description_search" ADD CONSTRAINT "description_search_pkey" PRIMARY KEY ("assetId");`.execute(
    db,
  );
  await sql`ALTER TABLE "description_search" ADD CONSTRAINT "description_search_assetId_fkey" FOREIGN KEY ("assetId") REFERENCES "asset" ("id") ON UPDATE NO ACTION ON DELETE CASCADE;`.execute(
    db,
  );

  const indexSql = vectorIndexQuery({ vectorExtension, table: 'description_search', indexName: 'description_index' });
  await sql.raw(indexSql).execute(db);
  // No migration_overrides row: the index is synchronize: false on the table (same as clip_index), so the schema check ignores it.
}

export async function down(db: Kysely<any>): Promise<void> {
  await sql`DROP TABLE "description_search";`.execute(db);
}
