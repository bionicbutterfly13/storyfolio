import { Kysely, sql } from 'kysely';

// fork: entry dates. Derived table (rebuilt by POST /entry-dates/sync); dropping it loses nothing.
// IF NOT EXISTS: rollback to the previous image only deletes this migration's kysely_migrations row and
// leaves the table, so a later re-deploy must re-run this cleanly over the existing table.
export async function up(db: Kysely<any>): Promise<void> {
  await sql`CREATE TABLE IF NOT EXISTS "asset_entry_date" (
  "assetId" uuid NOT NULL,
  "line" integer NOT NULL,
  "date" date NOT NULL,
  "source" character varying NOT NULL,
  "confidence" real NOT NULL,
  "text" character varying NOT NULL DEFAULT '',
  CONSTRAINT "asset_entry_date_assetId_fkey" FOREIGN KEY ("assetId") REFERENCES "asset" ("id") ON UPDATE NO ACTION ON DELETE CASCADE,
  CONSTRAINT "asset_entry_date_pkey" PRIMARY KEY ("assetId", "line", "date")
);`.execute(db);
  await sql`CREATE INDEX IF NOT EXISTS "asset_entry_date_date_idx" ON "asset_entry_date" ("date");`.execute(db);
}

export async function down(db: Kysely<any>): Promise<void> {
  await sql`DROP TABLE "asset_entry_date";`.execute(db);
}
