import { Kysely, sql } from 'kysely';

export async function up(db: Kysely<any>): Promise<void> {
  await sql`
    ALTER INDEX "IDX_user_hidden_album_albumId" RENAME TO "user_hidden_album_albumId_idx";
    CREATE INDEX "user_hidden_album_userId_idx" ON user_hidden_album("userId");
  `.execute(db);
}

export async function down(db: Kysely<any>): Promise<void> {
  await sql`
    DROP INDEX "user_hidden_album_userId_idx";
    ALTER INDEX "user_hidden_album_albumId_idx" RENAME TO "IDX_user_hidden_album_albumId";
  `.execute(db);
}
