import { Kysely, sql } from 'kysely';

// fork: journal graph. Entities named on journal pages, the pages that name them, relations between entities and the
// pages that are evidence for each relation. Loaded from an outside store that owns the integer ids; dropping the
// tables loses nothing the store cannot load again.
// IF NOT EXISTS: rollback to the previous image only deletes this migration's kysely_migrations row and leaves the
// tables, so a later re-deploy must re-run this cleanly over the existing tables.
export async function up(db: Kysely<any>): Promise<void> {
  await sql`CREATE TABLE IF NOT EXISTS "journal_graph_entity" (
  "id" integer NOT NULL,
  "type" text NOT NULL,
  "name" text NOT NULL,
  "kind" text,
  "note" text,
  "aliases" text[] NOT NULL DEFAULT '{}',
  CONSTRAINT "journal_graph_entity_pkey" PRIMARY KEY ("id")
);`.execute(db);
  await sql`CREATE TABLE IF NOT EXISTS "journal_graph_mention" (
  "entityId" integer NOT NULL,
  "assetId" uuid NOT NULL,
  "name" text NOT NULL,
  "kind" text,
  "unsure" boolean NOT NULL DEFAULT false,
  CONSTRAINT "journal_graph_mention_entityId_fkey" FOREIGN KEY ("entityId") REFERENCES "journal_graph_entity" ("id") ON UPDATE NO ACTION ON DELETE CASCADE,
  CONSTRAINT "journal_graph_mention_assetId_fkey" FOREIGN KEY ("assetId") REFERENCES "asset" ("id") ON UPDATE NO ACTION ON DELETE CASCADE,
  CONSTRAINT "journal_graph_mention_pkey" PRIMARY KEY ("entityId", "assetId")
);`.execute(db);
  await sql`CREATE INDEX IF NOT EXISTS "journal_graph_mention_assetId_idx" ON "journal_graph_mention" ("assetId");`.execute(
    db,
  );
  await sql`CREATE TABLE IF NOT EXISTS "journal_graph_relation" (
  "id" integer NOT NULL,
  "srcId" integer NOT NULL,
  "dstId" integer NOT NULL,
  "type" text NOT NULL,
  "start" text,
  "end" text,
  CONSTRAINT "journal_graph_relation_srcId_fkey" FOREIGN KEY ("srcId") REFERENCES "journal_graph_entity" ("id") ON UPDATE NO ACTION ON DELETE CASCADE,
  CONSTRAINT "journal_graph_relation_dstId_fkey" FOREIGN KEY ("dstId") REFERENCES "journal_graph_entity" ("id") ON UPDATE NO ACTION ON DELETE CASCADE,
  CONSTRAINT "journal_graph_relation_pkey" PRIMARY KEY ("id")
);`.execute(db);
  await sql`CREATE INDEX IF NOT EXISTS "journal_graph_relation_srcId_idx" ON "journal_graph_relation" ("srcId");`.execute(
    db,
  );
  await sql`CREATE INDEX IF NOT EXISTS "journal_graph_relation_dstId_idx" ON "journal_graph_relation" ("dstId");`.execute(
    db,
  );
  await sql`CREATE TABLE IF NOT EXISTS "journal_graph_evidence" (
  "relationId" integer NOT NULL,
  "assetId" uuid NOT NULL,
  "whenText" text,
  "unsure" boolean NOT NULL DEFAULT false,
  CONSTRAINT "journal_graph_evidence_relationId_fkey" FOREIGN KEY ("relationId") REFERENCES "journal_graph_relation" ("id") ON UPDATE NO ACTION ON DELETE CASCADE,
  CONSTRAINT "journal_graph_evidence_assetId_fkey" FOREIGN KEY ("assetId") REFERENCES "asset" ("id") ON UPDATE NO ACTION ON DELETE CASCADE,
  CONSTRAINT "journal_graph_evidence_pkey" PRIMARY KEY ("relationId", "assetId")
);`.execute(db);
  await sql`CREATE INDEX IF NOT EXISTS "journal_graph_evidence_assetId_idx" ON "journal_graph_evidence" ("assetId");`.execute(
    db,
  );
}

export async function down(db: Kysely<any>): Promise<void> {
  await sql`DROP TABLE "journal_graph_evidence";`.execute(db);
  await sql`DROP TABLE "journal_graph_relation";`.execute(db);
  await sql`DROP TABLE "journal_graph_mention";`.execute(db);
  await sql`DROP TABLE "journal_graph_entity";`.execute(db);
}
