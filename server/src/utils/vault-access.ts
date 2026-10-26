import { ForbiddenException } from '@nestjs/common';
import { sql } from 'kysely';
import { ClsServiceManager } from 'nestjs-cls';
import type { AuthDto } from 'src/dtos/auth.dto.js';

export type VaultAccessContext = { userId: string; sessionId?: string };
const contextKey = 'vaultAccess';

// A missing context means an internal worker. HTTP guards explicitly install even
// an anonymous context before authentication so authentication subqueries fail closed.
export const getVaultAccessContext = (): VaultAccessContext | undefined => {
  const cls = ClsServiceManager.getClsService();
  return cls.isActive() ? cls.get(contextKey) : undefined;
};
export const setVaultAccessContext = (auth?: AuthDto) => {
  const cls = ClsServiceManager.getClsService();
  if (cls.isActive()) {
    cls.set(contextKey, auth ? vaultContextFromAuth(auth) : { userId: '' });
  }
};
export const vaultContextFromAuth = (auth: AuthDto): VaultAccessContext => ({
  userId: auth.user.id,
  sessionId: !auth.apiKey && !auth.sharedLink ? auth.session?.id : undefined,
});
export const requireVaultSession = (auth: AuthDto) => {
  if (!auth.session || auth.apiKey || auth.sharedLink) {
    throw new ForbiddenException('A signed-in session is required');
  }
  return auth.session.id;
};

export const vaultGrantPredicate = (context: VaultAccessContext) =>
  context.sessionId
    ? sql<boolean>`EXISTS (
      SELECT 1 FROM public.session vs JOIN public.user_vault vv ON vv."userId" = vs."userId"
      WHERE vs.id = ${context.sessionId}::uuid AND vs."userId" = ${context.userId}::uuid
        AND (vs."expiresAt" IS NULL OR vs."expiresAt" > clock_timestamp())
        AND vs."vaultExpiresAt" > clock_timestamp() AND vs."vaultRevision" = vv.revision
        AND vv."pinHash" IS NOT NULL
    )`
    : sql<boolean>`false`;

// Include both directions of a motion-photo pair. Neither its still nor its video
// may become an alternate URL for media protected by any hidden album.
export const vaultProtectedAssetPredicate = (assetId: string, otherThanOwner?: string) => sql<boolean>`EXISTS (
  SELECT 1 FROM public.asset vp
  JOIN public.album_asset vpa ON vpa."assetId" = vp.id
  JOIN public.user_hidden_album vha ON vha."albumId" = vpa."albumId"
  WHERE (vp.id = ${sql.ref(assetId)} OR vp."livePhotoVideoId" = ${sql.ref(assetId)}
     OR vp.id = (SELECT vc."livePhotoVideoId" FROM public.asset vc WHERE vc.id = ${sql.ref(assetId)}))
    AND ${otherThanOwner === undefined ? sql`true` : sql`vha."userId"::text != ${otherThanOwner}`}
)`;

export const vaultAssetPredicate = (assetId = 'asset.id', context = getVaultAccessContext()) => {
  if (!context) return sql<boolean>`true`;
  const protectedAsset = vaultProtectedAssetPredicate(assetId);
  return sql<boolean>`(NOT (${protectedAsset}) OR (
    EXISTS (SELECT 1 FROM public.asset vo WHERE vo.id = ${sql.ref(assetId)} AND vo."ownerId"::text = ${context.userId})
    AND NOT (${vaultProtectedAssetPredicate(assetId, context.userId)})
    AND ${vaultGrantPredicate(context)}
  ))`;
};

export const vaultAlbumPredicate = (albumId = 'album.id', normalList = false, context = getVaultAccessContext()) => {
  if (!context) return sql<boolean>`true`;
  const hidden = sql<boolean>`EXISTS (SELECT 1 FROM public.user_hidden_album vh WHERE vh."albumId" = ${sql.ref(albumId)})`;
  if (normalList) return sql<boolean>`NOT (${hidden})`;
  return sql<boolean>`(NOT (${hidden}) OR (
    EXISTS (SELECT 1 FROM public.user_hidden_album vh WHERE vh."albumId" = ${sql.ref(albumId)} AND vh."userId"::text = ${context.userId})
    AND NOT EXISTS (SELECT 1 FROM public.user_hidden_album vh WHERE vh."albumId" = ${sql.ref(albumId)} AND vh."userId"::text != ${context.userId})
    AND ${vaultGrantPredicate(context)}
  ))`;
};

// Explicit query hooks preserve the caller's complete builder type and add the
// policy before that caller applies paging/counts. Internal worker SQL is unchanged.
export const vaultAssetFilter =
  (assetId = 'asset.id') =>
  <Q extends import('kysely').SelectQueryBuilder<any, any, any>>(query: Q): Q =>
    (getVaultAccessContext() ? query.where(vaultAssetPredicate(assetId)) : query) as Q;
export const vaultAlbumFilter =
  (albumId = 'album.id', normalList = false) =>
  <Q extends import('kysely').SelectQueryBuilder<any, any, any>>(query: Q): Q =>
    (getVaultAccessContext() ? query.where(vaultAlbumPredicate(albumId, normalList)) : query) as Q;

export const vaultAlbumCoverFilter =
  (alias = 'album') =>
  <Q extends import('kysely').SelectQueryBuilder<any, any, any>>(query: Q): Q =>
    (getVaultAccessContext()
      ? query.select(
          sql<
            string | null
          >`CASE WHEN ${vaultAssetPredicate(`${alias}.albumThumbnailAssetId`)} THEN ${sql.ref(`${alias}.albumThumbnailAssetId`)} ELSE NULL END`.as(
            'albumThumbnailAssetId',
          ),
        )
      : query) as Q;

export const vaultPersonFilter =
  (alias = 'person') =>
  <Q extends import('kysely').SelectQueryBuilder<any, any, any>>(query: Q): Q =>
    (getVaultAccessContext()
      ? query.where(sql<boolean>`(${sql.ref(`${alias}.faceAssetId`)} IS NULL OR EXISTS (
    SELECT 1 FROM asset_face vf WHERE vf.id = ${sql.ref(`${alias}.faceAssetId`)} AND ${vaultAssetPredicate('vf.assetId')}
  )) AND (${sql.ref(`${alias}.thumbnailPath`)} = '' OR ${vaultPersonThumbnailPredicate(alias)})`)
      : query) as Q;

export const withVaultAlbumMutation = async <T>(
  db: import('kysely').Kysely<import('src/schema/index.js').DB>,
  albumIds: string[] | ((tx: import('kysely').Kysely<import('src/schema/index.js').DB>) => Promise<string[]>),
  operation: (tx: import('kysely').Kysely<import('src/schema/index.js').DB>) => Promise<T>,
  addedAssetIds: string[] = [],
): Promise<T> => {
  const context = getVaultAccessContext();
  if (!context) return operation(db);
  return db.transaction().execute(async (tx) => {
    await lockVaultMutationContext(tx, context);
    const resolvedAlbumIds = typeof albumIds === 'function' ? await albumIds(tx) : albumIds;
    for (const id of [...new Set(resolvedAlbumIds)].sort()) {
      const album = await tx.selectFrom('album').select('id').where('id', '=', id).forUpdate().executeTakeFirst();
      if (!album) throw new ForbiddenException('Album is unavailable');
      const allowed = await tx
        .selectFrom('album')
        .select('id')
        .where('id', '=', id)
        .where(vaultAlbumPredicate('album.id', false, context))
        .executeTakeFirst();
      if (!allowed) throw new ForbiddenException('Album is unavailable');
      if (addedAssetIds.length === 0) continue;
      {
        const hidden = await tx
          .selectFrom('user_hidden_album')
          .select('albumId')
          .where('albumId', '=', id)
          .executeTakeFirst();
        if (hidden) {
          const foreign = await tx
            .selectFrom('asset')
            .select('id')
            .where('id', 'in', addedAssetIds)
            .where(
              sql<boolean>`("asset"."ownerId"::text != ${context.userId} OR EXISTS (
              SELECT 1 FROM public.asset companion WHERE (companion.id = "asset"."livePhotoVideoId" OR companion."livePhotoVideoId" = "asset".id)
                AND companion."ownerId"::text != ${context.userId}
            ))`,
            )
            .executeTakeFirst();
          if (foreign) throw new ForbiddenException('Only owned media can be added to a hidden album');
        }
      }
    }
    return operation(tx);
  });
};

export const vaultAssetMutationFilter =
  (assetId: string) =>
  <Q extends { where: (predicate: import('kysely').RawBuilder<boolean>) => unknown }>(query: Q): Q =>
    (getVaultAccessContext() ? query.where(vaultAssetPredicate(assetId)) : query) as Q;

export const vaultIntegrityFilter =
  (alias = 'integrity_report') =>
  <Q extends import('kysely').SelectQueryBuilder<any, any, any>>(query: Q): Q =>
    (getVaultAccessContext()
      ? query.where(sql<boolean>`(
    ${vaultAssetPredicate(`${alias}.assetId`)}
    AND NOT EXISTS (SELECT 1 FROM public.asset_file vif WHERE vif.id = ${sql.ref(`${alias}.fileAssetId`)} AND NOT (${vaultAssetPredicate('vif.assetId')}))
    AND NOT EXISTS (SELECT 1 FROM public.asset via WHERE via."originalPath" = ${sql.ref(`${alias}.path`)} AND NOT (${vaultAssetPredicate('via.id')}))
    AND NOT EXISTS (SELECT 1 FROM public.asset_file vif WHERE vif.path = ${sql.ref(`${alias}.path`)} AND NOT (${vaultAssetPredicate('vif.assetId')}))
    AND NOT EXISTS (SELECT 1 FROM public.person vip WHERE vip."thumbnailPath" = ${sql.ref(`${alias}.path`)} AND (
      NOT (${vaultPersonThumbnailPredicate('vip')})
    ))
  )`)
      : query) as Q;

export const vaultNotificationFilter =
  (alias = 'notification') =>
  <Q extends import('kysely').SelectQueryBuilder<any, any, any>>(query: Q): Q =>
    (getVaultAccessContext()
      ? query.where(sql<boolean>`NOT EXISTS (
    SELECT 1 FROM public.user_hidden_album vn WHERE ${sql.ref(`${alias}.data`)}::text LIKE '%' || vn."albumId"::text || '%'
      AND NOT (${vaultAlbumPredicate('vn.albumId')})
  )`)
      : query) as Q;

export const lockVaultMutationContext = async (
  tx: import('kysely').Kysely<import('src/schema/index.js').DB>,
  context: VaultAccessContext,
) => {
  // Serialize protection and relation mutations, including protection introduced
  // after an operation first enumerated an asset's memberships.
  await sql`SELECT pg_advisory_xact_lock(734013750217::bigint)`.execute(tx);
  await tx
    .selectFrom('user_vault')
    .select('userId')
    .where(sql<boolean>`"userId"::text = ${context.userId}`)
    .forUpdate()
    .execute();
  if (context.sessionId)
    await tx.selectFrom('session').select('id').where('id', '=', context.sessionId).forUpdate().execute();
};

export const withVaultStackMutation = async <T>(
  db: import('kysely').Kysely<import('src/schema/index.js').DB>,
  stackIds: string[],
  operation: (tx: import('kysely').Kysely<import('src/schema/index.js').DB>) => Promise<T>,
): Promise<T> => {
  const context = getVaultAccessContext();
  if (!context) return operation(db);
  return db.transaction().execute(async (tx) => {
    await lockVaultMutationContext(tx, context);
    const blocked = await tx
      .selectFrom('asset')
      .select('id')
      .where('stackId', 'in', stackIds)
      .where(sql<boolean>`NOT (${vaultAssetPredicate('asset.id', context)})`)
      .executeTakeFirst();
    if (blocked) throw new ForbiddenException('Stack contains unavailable media');
    return operation(tx);
  });
};

export const vaultAlbumCoverReturningFilter =
  (alias = 'album') =>
  <Q extends { returning: (selection: import('kysely').AliasedRawBuilder<string | null, string>) => unknown }>(
    query: Q,
  ): Q =>
    (getVaultAccessContext()
      ? query.returning(
          sql<
            string | null
          >`CASE WHEN ${vaultAssetPredicate(`${alias}.albumThumbnailAssetId`)} THEN ${sql.ref(`${alias}.albumThumbnailAssetId`)} ELSE NULL END`.as(
            'albumThumbnailAssetId',
          ),
        )
      : query) as Q;

export const vaultNotificationPredicate = (alias = 'notification', context = getVaultAccessContext()) =>
  context
    ? sql<boolean>`NOT EXISTS (SELECT 1 FROM public.user_hidden_album vn WHERE ${sql.ref(`${alias}.data`)}::text LIKE '%' || vn."albumId"::text || '%' AND NOT (${vaultAlbumPredicate('vn.albumId', false, context)}))`
    : sql<boolean>`true`;
export const vaultNotificationMutationFilter = <
  Q extends { where: (predicate: import('kysely').RawBuilder<boolean>) => unknown },
>(
  query: Q,
): Q => (getVaultAccessContext() ? query.where(vaultNotificationPredicate()) : query) as Q;

export const withVaultPersonMutation = async <T>(
  db: import('kysely').Kysely<import('src/schema/index.js').DB>,
  groupIds: string[],
  ownerId: string | undefined,
  operation: (tx: import('kysely').Kysely<import('src/schema/index.js').DB>) => Promise<T>,
): Promise<T> => {
  const context = getVaultAccessContext();
  if (!context) return operation(db);
  return db.transaction().execute(async (tx) => {
    await lockVaultMutationContext(tx, context);
    const blocked = await tx
      .selectFrom('asset_face')
      .innerJoin('asset', 'asset.id', 'asset_face.assetId')
      .select('asset_face.id')
      .where('asset_face.personGroupId', 'in', groupIds)
      .$if(!!ownerId, (qb) => qb.where('asset.ownerId', '=', ownerId!))
      .where(sql<boolean>`NOT (${vaultAssetPredicate('asset.id', context)})`)
      .executeTakeFirst();
    if (blocked) throw new ForbiddenException('Person contains unavailable media');
    return operation(tx);
  });
};

// Legacy cached crops have no proven source. Once this owner hides media, only
// regenerated crops with persisted source provenance may cross the HTTP boundary.
export const vaultPersonThumbnailPredicate = (alias = 'person') => sql<boolean>`(
  (${sql.ref(`${alias}.thumbnailSourceAssetId`)} IS NOT NULL AND ${vaultAssetPredicate(`${alias}.thumbnailSourceAssetId`)})
  OR (${sql.ref(`${alias}.thumbnailSourceAssetId`)} IS NULL AND NOT EXISTS (
    SELECT 1 FROM public.user_hidden_album vpt WHERE vpt."userId" = ${sql.ref(`${alias}.ownerId`)}
  ))
)`;
