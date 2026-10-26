import { ForbiddenException, Injectable } from '@nestjs/common';
import { Kysely, sql } from 'kysely';
import { InjectKysely } from 'nestjs-kysely';
import { AuthDto } from 'src/dtos/auth.dto.js';
import { VaultStatusDto } from 'src/dtos/vault.dto.js';
import { AlbumUserRole } from 'src/enum.js';
import { CryptoRepository } from 'src/repositories/crypto.repository.js';
import { DB } from 'src/schema/index.js';
import {
  requireVaultSession,
  vaultContextFromAuth,
  vaultGrantPredicate,
  vaultProtectedAssetPredicate,
} from 'src/utils/vault-access.js';

export type VaultAttemptResult =
  { kind: 'ok' | 'invalid' | 'configured' | 'unconfigured' } | { kind: 'throttled'; retryAfter: number };
export type VaultAttempt = {
  operation: 'setup' | 'reset' | 'unlock';
  pin: string;
  password?: string;
  nativePin?: string;
};

@Injectable()
export class VaultRepository {
  constructor(
    @InjectKysely() private db: Kysely<DB>,
    private crypto: CryptoRepository,
  ) {}

  async hasAffectedHiddenAlbums(room?: string): Promise<boolean> {
    let query = this.db.selectFrom('user_hidden_album as vh').select('vh.albumId');
    if (room)
      query = query.where(sql<boolean>`(
      vh."userId"::text = ${room}
      OR EXISTS (SELECT 1 FROM session vs WHERE vs.id::text = ${room} AND vs."userId" = vh."userId")
      OR EXISTS (SELECT 1 FROM partner vp WHERE vp."sharedById" = vh."userId" AND (vp."sharedWithId"::text = ${room} OR EXISTS (SELECT 1 FROM session vs WHERE vs.id::text = ${room} AND vs."userId" = vp."sharedWithId")))
      OR EXISTS (SELECT 1 FROM album_user vau WHERE vau."albumId" = vh."albumId" AND (vau."userId"::text = ${room} OR EXISTS (SELECT 1 FROM session vs WHERE vs.id::text = ${room} AND vs."userId" = vau."userId")))
      OR EXISTS (SELECT 1 FROM album_asset hidden JOIN asset hidden_asset ON hidden_asset.id = hidden."assetId"
        JOIN asset related ON related.id = hidden_asset.id OR related.id = hidden_asset."livePhotoVideoId" OR related."livePhotoVideoId" = hidden_asset.id
        JOIN album_asset overlap ON overlap."assetId" = related.id
        JOIN album_user vau ON vau."albumId" = overlap."albumId"
        WHERE hidden."albumId" = vh."albumId" AND (vau."userId"::text = ${room} OR EXISTS (SELECT 1 FROM session vs WHERE vs.id::text = ${room} AND vs."userId" = vau."userId")))
    )`);
    return !!(await query.limit(1).executeTakeFirst());
  }

  async isAssetProtected(assetId: string): Promise<boolean> {
    return !!(await this.db
      .selectFrom('asset')
      .select('id')
      .where('id', '=', assetId)
      .where(vaultProtectedAssetPredicate('asset.id'))
      .executeTakeFirst());
  }

  async isAlbumProtected(albumId: string): Promise<boolean> {
    return !!(await this.db
      .selectFrom('user_hidden_album')
      .select('albumId')
      .where('albumId', '=', albumId)
      .executeTakeFirst());
  }

  async hasProtectedAttachment(paths: string[]): Promise<boolean> {
    if (paths.length === 0) return false;
    const crop = await this.db
      .selectFrom('person')
      .select('personGroupId')
      .where('thumbnailPath', 'in', paths)
      .where(
        sql<boolean>`(("thumbnailSourceAssetId" IS NOT NULL AND ${vaultProtectedAssetPredicate('person.thumbnailSourceAssetId')}) OR ("thumbnailSourceAssetId" IS NULL AND EXISTS (SELECT 1 FROM user_hidden_album vpa WHERE vpa."userId" = person."ownerId")))`,
      )
      .executeTakeFirst();
    if (crop) return true;
    return !!(await this.db
      .selectFrom('asset')
      .select('asset.id')
      .where((eb) =>
        eb.or([
          eb('asset.originalPath', 'in', paths),
          eb.exists(
            eb
              .selectFrom('asset_file')
              .select('id')
              .whereRef('asset_file.assetId', '=', 'asset.id')
              .where('asset_file.path', 'in', paths),
          ),
        ]),
      )
      .where(vaultProtectedAssetPredicate('asset.id'))
      .limit(1)
      .executeTakeFirst());
  }

  async invalidationAudience(ownerId: string, albumId: string): Promise<string[]> {
    const { rows } = await sql<{ userId: string }>`
      SELECT ${ownerId}::uuid AS "userId"
      UNION SELECT "sharedWithId" FROM partner WHERE "sharedById" = ${ownerId}::uuid
      UNION SELECT au."userId" FROM album_user au WHERE au."albumId" = ${albumId}::uuid
        OR au."albumId" IN (
          SELECT overlap."albumId" FROM album_asset source
          JOIN asset source_asset ON source_asset.id = source."assetId"
          JOIN asset related ON related.id = source_asset.id OR related.id = source_asset."livePhotoVideoId" OR related."livePhotoVideoId" = source_asset.id
          JOIN album_asset overlap ON overlap."assetId" = related.id WHERE source."albumId" = ${albumId}::uuid
        )
    `.execute(this.db);
    return rows.map(({ userId }) => userId);
  }

  private async requireLiveSession(auth: AuthDto, db = this.db) {
    const id = requireVaultSession(auth);
    const session = await db
      .selectFrom('session')
      .select('id')
      .where('id', '=', id)
      .where('userId', '=', auth.user.id)
      .where((eb) => eb.or([eb('expiresAt', 'is', null), eb('expiresAt', '>', sql<Date>`clock_timestamp()`)]))
      .executeTakeFirst();
    if (!session) throw new ForbiddenException('An active session is required');
    return id;
  }

  async status(auth: AuthDto): Promise<VaultStatusDto> {
    await this.requireLiveSession(auth);
    const row = await this.db
      .selectFrom('user_vault')
      .select(['pinHash'])
      .select(vaultGrantPredicate(vaultContextFromAuth(auth)).as('unlocked'))
      .select(
        sql<Date | null>`(SELECT "vaultExpiresAt" FROM session WHERE id = ${auth.session!.id}::uuid)`.as('expiresAt'),
      )
      .where('userId', '=', auth.user.id)
      .executeTakeFirst();
    return {
      configured: !!row?.pinHash,
      unlocked: !!row?.unlocked,
      expiresAt: row?.unlocked ? new Date(row.expiresAt!).toISOString() : null,
    };
  }

  async attempt(auth: AuthDto, attempt: VaultAttempt): Promise<VaultAttemptResult> {
    const sessionId = requireVaultSession(auth);
    return this.db.transaction().execute(async (tx): Promise<VaultAttemptResult> => {
      await tx
        .insertInto('user_vault')
        .values({ userId: auth.user.id, pinHash: null, cooldownUntil: null })
        .onConflict((oc) => oc.column('userId').doNothing())
        .execute();
      const vault = await tx
        .selectFrom('user_vault')
        .selectAll()
        .select(sql<Date>`clock_timestamp()`.as('now'))
        .where('userId', '=', auth.user.id)
        .forUpdate()
        .executeTakeFirstOrThrow();
      await tx
        .selectFrom('session')
        .select('id')
        .where('id', '=', sessionId)
        .where('userId', '=', auth.user.id)
        .forUpdate()
        .execute();
      await this.requireLiveSession(auth, tx);
      if (vault.cooldownUntil && vault.cooldownUntil > vault.now) {
        return {
          kind: 'throttled',
          retryAfter: Math.max(1, Math.ceil((vault.cooldownUntil.getTime() - vault.now.getTime()) / 1000)),
        };
      }
      const user = await tx
        .selectFrom('user')
        .select(['password', 'pinCode'])
        .where('id', '=', auth.user.id)
        .where('deletedAt', 'is', null)
        .executeTakeFirst();
      const valid =
        attempt.operation === 'unlock'
          ? !!vault.pinHash && this.crypto.compareBcrypt(attempt.pin, vault.pinHash)
          : !!user &&
            (attempt.password !== undefined) !== (attempt.nativePin !== undefined) &&
            (attempt.password === undefined
              ? !!user.pinCode && this.crypto.compareBcrypt(attempt.nativePin!, user.pinCode)
              : !!user.password && this.crypto.compareBcrypt(attempt.password, user.password));
      if (!valid) {
        const failures = vault.cooldownUntil ? 1 : vault.failedAttempts + 1;
        await tx
          .updateTable('user_vault')
          .set({
            failedAttempts: failures,
            cooldownUntil: failures >= 5 ? sql`clock_timestamp() + interval '15 minutes'` : null,
          })
          .where('userId', '=', auth.user.id)
          .execute();
        // Return instead of throwing: rejection must commit the persisted counter.
        return failures >= 5 ? { kind: 'throttled', retryAfter: 900 } : { kind: 'invalid' };
      }
      if (attempt.operation === 'setup' && vault.pinHash) return { kind: 'configured' };
      if (attempt.operation === 'reset' && !vault.pinHash) return { kind: 'unconfigured' };
      if (attempt.operation === 'unlock') {
        await tx
          .updateTable('session')
          .set({ vaultExpiresAt: sql`clock_timestamp() + interval '30 seconds'`, vaultRevision: vault.revision })
          .where('id', '=', sessionId)
          .where('userId', '=', auth.user.id)
          .where((eb) => eb.or([eb('expiresAt', 'is', null), eb('expiresAt', '>', sql<Date>`clock_timestamp()`)]))
          .returning('id')
          .executeTakeFirstOrThrow();
      } else {
        const hash = await this.crypto.hashBcrypt(attempt.pin, 10);
        await tx
          .updateTable('user_vault')
          .set({ pinHash: hash, revision: sql`revision + 1` })
          .where('userId', '=', auth.user.id)
          .execute();
        await tx
          .updateTable('session')
          .set({ vaultExpiresAt: null, vaultRevision: null })
          .where('userId', '=', auth.user.id)
          .execute();
      }
      await tx
        .updateTable('user_vault')
        .set({ failedAttempts: 0, cooldownUntil: null })
        .where('userId', '=', auth.user.id)
        .execute();
      return { kind: 'ok' };
    });
  }

  async activity(auth: AuthDto): Promise<boolean> {
    const sessionId = requireVaultSession(auth);
    return this.db.transaction().execute(async (tx) => {
      // Reset uses the same vault/session lock order. Lock clears this same
      // session row. Evaluate the grant in a fresh statement AFTER any wait,
      // so activity never revives a lease that expired or was revoked meanwhile.
      await tx.selectFrom('user_vault').select('userId').where('userId', '=', auth.user.id).forUpdate().execute();
      await tx
        .selectFrom('session')
        .select('id')
        .where('id', '=', sessionId)
        .where('userId', '=', auth.user.id)
        .forUpdate()
        .execute();
      await this.requireLiveSession(auth, tx);
      const renewed = await tx
        .updateTable('session')
        .set({ vaultExpiresAt: sql`clock_timestamp() + interval '30 seconds'` })
        .where('id', '=', sessionId)
        .where('userId', '=', auth.user.id)
        .where(vaultGrantPredicate(vaultContextFromAuth(auth)))
        .returning('id')
        .executeTakeFirst();
      return !!renewed;
    });
  }

  async lock(auth: AuthDto) {
    const id = await this.requireLiveSession(auth);
    const cleared = await this.db
      .updateTable('session')
      .set({ vaultExpiresAt: null, vaultRevision: null })
      .where('id', '=', id)
      .where('userId', '=', auth.user.id)
      .where((eb) => eb.or([eb('vaultExpiresAt', 'is not', null), eb('vaultRevision', 'is not', null)]))
      .returning('id')
      .executeTakeFirst();
    return !!cleared;
  }

  async hiddenAlbumIds(auth: AuthDto) {
    requireVaultSession(auth);
    return this.db
      .selectFrom('user_hidden_album')
      .select('albumId')
      .where('userId', '=', auth.user.id)
      .where(vaultGrantPredicate(vaultContextFromAuth(auth)))
      .execute();
  }

  async setHidden(auth: AuthDto, albumId: string, hidden: boolean): Promise<boolean> {
    requireVaultSession(auth);
    return this.db.transaction().execute(async (tx) => {
      await sql`SELECT pg_advisory_xact_lock(734013750217::bigint)`.execute(tx);
      // Consistent order with credential reset and membership mutations: vault,
      // session, then album. Re-evaluate the grant after all lock waits.
      await tx
        .selectFrom('user_vault')
        .select('userId')
        .where('userId', '=', auth.user.id)
        .forUpdate()
        .executeTakeFirstOrThrow();
      await tx
        .selectFrom('session')
        .select('id')
        .where('id', '=', auth.session!.id)
        .where('userId', '=', auth.user.id)
        .forUpdate()
        .executeTakeFirstOrThrow();
      const album = await tx
        .selectFrom('album')
        .select('id')
        .where('id', '=', albumId)
        .where('deletedAt', 'is', null)
        .where(vaultGrantPredicate(vaultContextFromAuth(auth)))
        .forUpdate()
        .executeTakeFirst();
      if (!album) return false;
      const owner = await tx
        .selectFrom('album_user')
        .select('userId')
        .where('albumId', '=', albumId)
        .where('userId', '=', auth.user.id)
        .where('role', '=', AlbumUserRole.Owner)
        .executeTakeFirst();
      if (!owner) return false;
      const currentGrant = await tx
        .selectNoFrom(vaultGrantPredicate(vaultContextFromAuth(auth)).as('allowed'))
        .executeTakeFirstOrThrow();
      if (!currentGrant.allowed) return false;
      if (hidden) {
        const foreign = await tx
          .selectFrom('album_asset')
          .innerJoin('asset', 'asset.id', 'album_asset.assetId')
          .select('asset.id')
          .where('album_asset.albumId', '=', albumId)
          .where((eb) =>
            eb.or([
              eb('asset.ownerId', '!=', auth.user.id),
              eb.exists(
                eb
                  .selectFrom('asset as companion')
                  .select('companion.id')
                  .where((eb) =>
                    eb.or([
                      eb('companion.id', '=', eb.ref('asset.livePhotoVideoId')),
                      eb('companion.livePhotoVideoId', '=', eb.ref('asset.id')),
                    ]),
                  )
                  .where('companion.ownerId', '!=', auth.user.id),
              ),
            ]),
          )
          .executeTakeFirst();
        if (foreign) return false;
        await tx
          .insertInto('user_hidden_album')
          .values({ userId: auth.user.id, albumId })
          .onConflict((oc) => oc.doNothing())
          .execute();
      } else {
        await tx
          .deleteFrom('user_hidden_album')
          .where('userId', '=', auth.user.id)
          .where('albumId', '=', albumId)
          .execute();
      }
      return true;
    });
  }
}
