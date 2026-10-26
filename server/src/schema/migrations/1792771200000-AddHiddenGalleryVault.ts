import { Kysely, sql } from 'kysely';

export async function up(db: Kysely<any>): Promise<void> {
  await sql`
    CREATE TABLE "user_vault" (
      "userId" uuid PRIMARY KEY REFERENCES "user"(id) ON DELETE CASCADE ON UPDATE CASCADE,
      "pinHash" character varying NULL,
      revision bigint NOT NULL DEFAULT 0,
      "failedAttempts" integer NOT NULL DEFAULT 0,
      "cooldownUntil" timestamptz NULL
    );
    CREATE TABLE "user_hidden_album" (
      "userId" uuid NOT NULL REFERENCES "user"(id) ON DELETE CASCADE ON UPDATE CASCADE,
      "albumId" uuid NOT NULL REFERENCES album(id) ON DELETE CASCADE ON UPDATE CASCADE,
      PRIMARY KEY ("userId", "albumId")
    );
    CREATE INDEX "IDX_user_hidden_album_albumId" ON user_hidden_album("albumId");
    ALTER TABLE session ADD COLUMN "vaultExpiresAt" timestamptz NULL;
    ALTER TABLE session ADD COLUMN "vaultRevision" bigint NULL;
    ALTER TABLE person ADD COLUMN "thumbnailSourceAssetId" uuid NULL;
  `.execute(db);
}

export async function down(db: Kysely<any>): Promise<void> {
  await sql`
    ALTER TABLE person DROP COLUMN "thumbnailSourceAssetId";
    ALTER TABLE session DROP COLUMN "vaultRevision", DROP COLUMN "vaultExpiresAt";
    DROP TABLE user_hidden_album;
    DROP TABLE user_vault;
  `.execute(db);
}
