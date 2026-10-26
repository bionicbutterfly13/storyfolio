import { Kysely } from 'kysely';
import { ClsServiceManager } from 'nestjs-cls';
import type { AuthDto } from 'src/dtos/auth.dto.js';
import type { DB } from 'src/schema/index.js';
import { AlbumUserRole, AssetType, AssetVisibility, Permission, SharedLinkType } from 'src/enum.js';
import { AccessRepository } from 'src/repositories/access.repository.js';
import { AlbumRepository } from 'src/repositories/album.repository.js';
import { AssetRepository } from 'src/repositories/asset.repository.js';
import { CryptoRepository } from 'src/repositories/crypto.repository.js';
import { LoggingRepository } from 'src/repositories/logging.repository.js';
import { PersonRepository } from 'src/repositories/person.repository.js';
import { SearchRepository } from 'src/repositories/search.repository.js';
import { VaultRepository } from 'src/repositories/vault.repository.js';
import { BaseService } from 'src/services/base.service.js';
import { checkAccess } from 'src/utils/access.js';
import {
  type VaultAccessContext,
  setVaultAccessContext,
  vaultAlbumPredicate,
  vaultAssetPredicate,
  vaultContextFromAuth,
} from 'src/utils/vault-access.js';
import { newMediumService } from 'test/medium.factory.js';
import { factory } from 'test/small.factory.js';
import { getKyselyDB } from 'test/utils.js';

// These are synthetic credentials in an isolated Testcontainers database.
const password = 'fixture-account-password';
const nativePin = '123456';
const pin = '654321';
let db: Kysely<DB>;
const crypto = new CryptoRepository();
beforeAll(async () => {
  db = await getKyselyDB();
});

const setup = () => {
  const { ctx } = newMediumService(BaseService, { database: db, real: [], mock: [LoggingRepository] });
  const vault = new VaultRepository(db, crypto);
  const actor = async (configured = true) => {
    const { user } = await ctx.newUser({
      password: await crypto.hashBcrypt(password, 4),
      pinCode: await crypto.hashBcrypt(nativePin, 4),
    });
    const { result: session } = await ctx.newSession({ userId: user.id });
    const auth = factory.auth({ user: { id: user.id }, session: { id: session.id } });
    if (configured) expect(await vault.attempt(auth, { operation: 'setup', pin, password })).toEqual({ kind: 'ok' });
    return { user, session, auth, context: vaultContextFromAuth(auth) };
  };
  const unlock = async (auth: Parameters<VaultRepository['status']>[0], value = pin) => {
    expect(await vault.attempt(auth, { operation: 'unlock', pin: value })).toEqual({ kind: 'ok' });
  };
  const visible = async (ids: string[], context: VaultAccessContext) => {
    const rows = await db
      .selectFrom('asset')
      .select('id')
      .where('id', 'in', ids)
      .where(vaultAssetPredicate('asset.id', context))
      .orderBy('id')
      .execute();
    return rows.map((a) => a.id);
  };
  return { ctx, vault, actor, unlock, visible };
};

it('keeps native PIN and elevation unchanged through separate vault setup, unlock, lock and reset', async () => {
  const { vault, actor, unlock } = setup();
  const a = await actor(false);
  const originalUser = await db
    .selectFrom('user')
    .select(['password', 'pinCode'])
    .where('id', '=', a.user.id)
    .executeTakeFirstOrThrow();
  const nativeExpiry = new Date(Date.now() + 3_600_000);
  await db.updateTable('session').set({ pinExpiresAt: nativeExpiry }).where('id', '=', a.session.id).execute();
  expect(await vault.attempt(a.auth, { operation: 'setup', pin, nativePin })).toEqual({ kind: 'ok' });
  expect(await vault.status(a.auth)).toEqual({ configured: true, unlocked: false, expiresAt: null });
  await unlock(a.auth);
  await expect(vault.status(a.auth)).resolves.toMatchObject({ unlocked: true });
  await vault.lock(a.auth);
  await expect(vault.status(a.auth)).resolves.toMatchObject({ unlocked: false });
  expect(await vault.attempt(a.auth, { operation: 'reset', pin: '111111', password })).toEqual({ kind: 'ok' });
  expect(
    await db.selectFrom('user').select(['password', 'pinCode']).where('id', '=', a.user.id).executeTakeFirstOrThrow(),
  ).toEqual(originalUser);
  await expect(
    db.selectFrom('session').select('pinExpiresAt').where('id', '=', a.session.id).executeTakeFirstOrThrow(),
  ).resolves.toEqual({ pinExpiresAt: nativeExpiry });
});

it('persists and serializes invalid setup proof attempts before a vault is configured', async () => {
  const { vault, actor } = setup();
  const a = await actor(false);
  const results = await Promise.all(
    Array.from({ length: 8 }, () =>
      vault.attempt(a.auth, { operation: 'setup', pin, password: 'wrong-fixture-password' }),
    ),
  );
  expect(results.filter((r) => r.kind === 'invalid')).toHaveLength(4);
  expect(results.filter((r) => r.kind === 'throttled')).toHaveLength(4);
  const row = await db.selectFrom('user_vault').selectAll().where('userId', '=', a.user.id).executeTakeFirstOrThrow();
  expect(row.pinHash).toBeNull();
  expect(row.failedAttempts).toBe(5);
  expect(row.cooldownUntil!.getTime()).toBeGreaterThan(Date.now());
  const freshRepository = new VaultRepository(db, crypto);
  await expect(freshRepository.attempt(a.auth, { operation: 'setup', pin, password })).resolves.toMatchObject({
    kind: 'throttled',
  });
});

it('preserves memberships and visibility, denies locked/sessionless/foreign reads, and keeps overlap protected', async () => {
  const { ctx, vault, actor, unlock, visible } = setup();
  const a = await actor(),
    other = await actor();
  const media = await Promise.all(
    Array.from({ length: 3 }, () =>
      ctx.newAsset({ ownerId: a.user.id, type: AssetType.Image, visibility: AssetVisibility.Timeline }),
    ),
  );
  const [x, y, z] = media.map((a) => a.asset.id);
  const { album: first } = await ctx.newAlbum({ ownerId: a.user.id }, [x, y]);
  const { album: second } = await ctx.newAlbum({ ownerId: a.user.id }, [x]);
  await ctx.newAlbum({ ownerId: a.user.id }, [x, y, z]);
  const snapshot = () =>
    db
      .selectFrom('album_asset')
      .select(['albumId', 'assetId'])
      .where('assetId', 'in', [x, y, z])
      .orderBy('albumId')
      .orderBy('assetId')
      .execute();
  const original = await snapshot();
  await unlock(a.auth);
  expect(await vault.setHidden(a.auth, first.id, true)).toBe(true);
  expect(await vault.setHidden(a.auth, second.id, true)).toBe(true);
  expect(await snapshot()).toEqual(original);
  expect(await visible([x, y, z], a.context)).toEqual([x, y, z].sort());
  await vault.lock(a.auth);
  expect(await visible([x, y, z], a.context)).toEqual([z]);
  expect(await visible([x, y, z], { userId: a.user.id })).toEqual([z]);
  await unlock(other.auth);
  expect(await visible([x, y, z], other.context)).toEqual([z]);
  await db
    .updateTable('session')
    .set({ pinExpiresAt: new Date(Date.now() + 60_000) })
    .where('id', '=', a.session.id)
    .execute();
  expect(await visible([x, y, z], a.context)).toEqual([z]);
  await unlock(a.auth);
  expect(await vault.setHidden(a.auth, first.id, false)).toBe(true);
  await vault.lock(a.auth);
  expect(await visible([x, y, z], a.context)).toEqual([y, z].sort());
  await unlock(a.auth);
  expect(await vault.setHidden(a.auth, second.id, false)).toBe(true);
  await vault.lock(a.auth);
  expect(await visible([x, y, z], a.context)).toEqual([x, y, z].sort());
  expect(await snapshot()).toEqual(original);
  const visibilityRows = await db.selectFrom('asset').select('visibility').where('id', 'in', [x, y, z]).execute();
  expect(visibilityRows.every((a) => a.visibility === AssetVisibility.Timeline)).toBe(true);
});

it('checks live session expiry and credential revision rather than a previously captured auth object', async () => {
  const { ctx, vault, actor, unlock, visible } = setup();
  const a = await actor();
  const { asset } = await ctx.newAsset({ ownerId: a.user.id });
  const { album } = await ctx.newAlbum({ ownerId: a.user.id }, [asset.id]);
  await unlock(a.auth);
  expect(await vault.setHidden(a.auth, album.id, true)).toBe(true);
  const { revision } = await db
    .selectFrom('user_vault')
    .select('revision')
    .where('userId', '=', a.user.id)
    .executeTakeFirstOrThrow();
  await db
    .updateTable('session')
    .set({ vaultExpiresAt: new Date(Date.now() - 1000) })
    .where('id', '=', a.session.id)
    .execute();
  expect(await visible([asset.id], a.context)).toEqual([]);
  await unlock(a.auth);
  expect(await visible([asset.id], a.context)).toEqual([asset.id]);
  expect(await vault.attempt(a.auth, { operation: 'reset', pin: '222222', password })).toEqual({ kind: 'ok' });
  // Even a stale/replayed grant from before reset cannot pass the current DB revision.
  await db
    .updateTable('session')
    .set({ vaultExpiresAt: new Date(Date.now() + 60_000), vaultRevision: revision })
    .where('id', '=', a.session.id)
    .execute();
  expect(await visible([asset.id], a.context)).toEqual([]);
  await expect(vault.status(a.auth)).resolves.toMatchObject({ unlocked: false });
});

it('keeps hidden album names out of normal lists even while unlocked, and gates dedicated list policy', async () => {
  const { ctx, vault, actor, unlock } = setup();
  const a = await actor();
  const { album } = await ctx.newAlbum({ ownerId: a.user.id });
  await unlock(a.auth);
  expect(await vault.setHidden(a.auth, album.id, true)).toBe(true);
  const list = (normal: boolean, context = a.context) =>
    db
      .selectFrom('album')
      .select('id')
      .where('id', '=', album.id)
      .where(vaultAlbumPredicate('album.id', normal, context))
      .execute();
  expect(await list(true)).toEqual([]);
  expect(await list(false)).toEqual([{ id: album.id }]);
  await vault.lock(a.auth);
  expect(await list(false)).toEqual([]);
  expect(await list(false, { userId: a.user.id })).toEqual([]);
});

it('protects both directions of motion-photo companions and refuses foreign-owned members', async () => {
  const { ctx, vault, actor, unlock, visible } = setup();
  const a = await actor(),
    other = await actor();
  const { asset: video } = await ctx.newAsset({ ownerId: a.user.id, type: AssetType.Video });
  const { asset: still } = await ctx.newAsset({
    ownerId: a.user.id,
    type: AssetType.Image,
    livePhotoVideoId: video.id,
  });
  const { album: stillAlbum } = await ctx.newAlbum({ ownerId: a.user.id }, [still.id]);
  const { album: videoAlbum } = await ctx.newAlbum({ ownerId: a.user.id }, [video.id]);
  await unlock(a.auth);
  expect(await vault.setHidden(a.auth, stillAlbum.id, true)).toBe(true);
  await vault.lock(a.auth);
  expect(await visible([still.id, video.id], a.context)).toEqual([]);
  await unlock(a.auth);
  expect(await vault.setHidden(a.auth, stillAlbum.id, false)).toBe(true);
  expect(await vault.setHidden(a.auth, videoAlbum.id, true)).toBe(true);
  await vault.lock(a.auth);
  expect(await visible([still.id, video.id], a.context)).toEqual([]);
  const { asset: foreign } = await ctx.newAsset({ ownerId: other.user.id });
  const { album: mixed } = await ctx.newAlbum({ ownerId: a.user.id }, [still.id, foreign.id]);
  await unlock(a.auth);
  expect(await vault.setHidden(a.auth, mixed.id, true)).toBe(false);
  expect(await db.selectFrom('user_hidden_album').select('albumId').where('albumId', '=', mixed.id).execute()).toEqual(
    [],
  );
  expect(await db.selectFrom('album_asset').select('assetId').where('albumId', '=', mixed.id).execute()).toHaveLength(
    2,
  );
});

it('filters real timeline counts and metadata pagination under HTTP-style CLS context', async () => {
  const { ctx, vault, actor, unlock } = setup();
  const a = await actor();
  const media = await Promise.all(
    Array.from({ length: 4 }, (_, i) =>
      ctx.newAsset({
        ownerId: a.user.id,
        type: AssetType.Image,
        visibility: AssetVisibility.Timeline,
        fileCreatedAt: new Date(Date.UTC(2024, 1, 20 + i)),
        localDateTime: new Date(Date.UTC(2024, 1, 20 + i)),
      }),
    ),
  );
  for (const { asset } of media) await ctx.newExif({ assetId: asset.id, timeZone: 'UTC' });
  const { album } = await ctx.newAlbum(
    { ownerId: a.user.id },
    media.slice(1).map((m) => m.asset.id),
  );
  await unlock(a.auth);
  expect(await vault.setHidden(a.auth, album.id, true)).toBe(true);
  await vault.lock(a.auth);
  const inRequest = <T>(read: () => Promise<T>) =>
    ClsServiceManager.getClsService().run(async () => {
      setVaultAccessContext(a.auth);
      return read();
    });
  const assets = ctx.get(AssetRepository),
    search = ctx.get(SearchRepository);
  const options = { userIds: [a.user.id], visibility: AssetVisibility.Timeline };
  const buckets = await inRequest(() => assets.getTimeBuckets(options, a.auth));
  expect(buckets.reduce((n, b) => n + Number(b.count), 0)).toBe(1);
  const bucket = await inRequest(() => assets.getTimeBucket('2024-02-01', options, a.auth));
  expect(JSON.parse(bucket.assets).id).toEqual([media[0].asset.id]);
  const page = await inRequest(() =>
    search.searchMetadata({ page: 1, size: 1 }, { ...options, withExif: true, withStacked: true }),
  );
  expect(page.items.map((a) => a.id)).toEqual([media[0].asset.id]);
  expect(page.hasNextPage).toBe(false);
  const statistics = await inRequest(() => search.searchStatistics(options));
  expect(Number(statistics.total)).toBe(1);
  await unlock(a.auth);
  const openBuckets = await inRequest(() => assets.getTimeBuckets(options, a.auth));
  expect(openBuckets.reduce((n, b) => n + Number(b.count), 0)).toBe(4);
});

it('redacts protected covers in responses without rewriting stored native album covers', async () => {
  const { ctx, vault, actor, unlock } = setup();
  const a = await actor();
  const { asset: secret } = await ctx.newAsset({ ownerId: a.user.id, type: AssetType.Image });
  const { asset: publicPhoto } = await ctx.newAsset({ ownerId: a.user.id, type: AssetType.Image });
  const { album: hidden } = await ctx.newAlbum({ ownerId: a.user.id }, [secret.id]);
  const { album: ordinary } = await ctx.newAlbum({ ownerId: a.user.id }, [secret.id, publicPhoto.id]);
  await db
    .updateTable('album')
    .set({ albumThumbnailAssetId: secret.id })
    .where('id', 'in', [hidden.id, ordinary.id])
    .execute();
  await unlock(a.auth);
  expect(await vault.setHidden(a.auth, hidden.id, true)).toBe(true);
  await vault.lock(a.auth);
  const albums = ctx.get(AlbumRepository);
  const inRequest = <T>(read: () => Promise<T>) =>
    ClsServiceManager.getClsService().run(async () => {
      setVaultAccessContext(a.auth);
      return read();
    });
  await inRequest(() => albums.updateThumbnails());
  expect(
    await db.selectFrom('album').select('albumThumbnailAssetId').where('id', 'in', [hidden.id, ordinary.id]).execute(),
  ).toEqual([{ albumThumbnailAssetId: secret.id }, { albumThumbnailAssetId: secret.id }]);
  const response = await inRequest(() => albums.getById(ordinary.id, { withAssets: false }, a.user.id));
  expect(response?.albumThumbnailAssetId).toBeNull();
  expect(await inRequest(() => albums.getById(hidden.id, { withAssets: false }, a.user.id))).toBeUndefined();
  await unlock(a.auth);
  await expect(inRequest(() => albums.getById(ordinary.id, { withAssets: false }, a.user.id))).resolves.toMatchObject({
    albumThumbnailAssetId: secret.id,
  });
});

it.each([Permission.AssetRead, Permission.AssetView, Permission.AssetDownload])(
  'applies real owner, album, partner, API-key and shared-link grants before the vault boundary for %s',
  async (permission) => {
    const { ctx, vault, actor, unlock } = setup();
    const viewer = await actor();
    const albumOwner = await actor();
    const partnerOwner = await actor();
    const pair = async (ownerId: string) => {
      const { asset: ordinary } = await ctx.newAsset({ ownerId, type: AssetType.Image });
      const { asset: secret } = await ctx.newAsset({ ownerId, type: AssetType.Image });
      const { album: hidden } = await ctx.newAlbum({ ownerId }, [secret.id]);
      return { ordinary, secret, hidden };
    };
    const own = await pair(viewer.user.id);
    const shared = await pair(albumOwner.user.id);
    const partner = await pair(partnerOwner.user.id);
    const { album: sharedAlbum } = await ctx.newAlbum({ ownerId: albumOwner.user.id }, [
      shared.ordinary.id,
      shared.secret.id,
    ]);
    await ctx.newAlbumUser({ albumId: sharedAlbum.id, userId: viewer.user.id, role: AlbumUserRole.Viewer });
    await ctx.newPartner({ sharedById: partnerOwner.user.id, sharedWithId: viewer.user.id });
    const ids = [
      own.ordinary.id,
      own.secret.id,
      shared.ordinary.id,
      shared.secret.id,
      partner.ordinary.id,
      partner.secret.id,
    ];
    const access = new AccessRepository(db);
    const read = (auth: AuthDto, requested = ids) =>
      ClsServiceManager.getClsService().run(async () => {
        setVaultAccessContext(auth);
        return checkAccess(access, { auth, permission, ids: requested });
      });

    // Positive controls prove the actual native owner/album/partner relationships exist.
    expect(await read(viewer.auth)).toEqual(new Set(ids));
    for (const [owner, media] of [
      [viewer, own],
      [albumOwner, shared],
      [partnerOwner, partner],
    ] as const) {
      await unlock(owner.auth);
      expect(await vault.setHidden(owner.auth, media.hidden.id, true)).toBe(true);
    }
    await vault.lock(viewer.auth);
    const ordinaryIds = [own.ordinary.id, shared.ordinary.id, partner.ordinary.id];
    expect(await read(viewer.auth)).toEqual(new Set(ordinaryIds));
    const elevated = factory.auth({
      user: { id: viewer.user.id, isAdmin: true },
      session: { id: viewer.session.id, hasElevatedPermission: true },
    });
    expect(await read(elevated)).toEqual(new Set(ordinaryIds));
    await unlock(viewer.auth);
    expect(await read(viewer.auth)).toEqual(new Set([...ordinaryIds, own.secret.id]));

    // A credential carrying both an API key and an unlocked session must remain key-scoped.
    const keyAuth = factory.auth({
      user: { id: viewer.user.id },
      session: { id: viewer.session.id, hasElevatedPermission: true },
      apiKey: { permissions: [Permission.All] },
    });
    expect(await read(keyAuth)).toEqual(new Set(ordinaryIds));

    for (const type of [SharedLinkType.Individual, SharedLinkType.Album]) {
      const link = await db
        .insertInto('shared_link')
        .values({
          userId: albumOwner.user.id,
          key: Buffer.from(factory.uuid()),
          type,
          albumId: type === SharedLinkType.Album ? sharedAlbum.id : null,
          allowUpload: false,
          allowDownload: true,
          showExif: true,
        })
        .returning('id')
        .executeTakeFirstOrThrow();
      if (type === SharedLinkType.Individual) {
        await db
          .insertInto('shared_link_asset')
          .values([
            { sharedLinkId: link.id, assetId: shared.ordinary.id },
            { sharedLinkId: link.id, assetId: shared.secret.id },
          ])
          .execute();
      }
      const linkAuth = factory.auth({
        user: { id: albumOwner.user.id },
        session: { id: albumOwner.session.id, hasElevatedPermission: true },
        sharedLink: {
          id: link.id,
          albumId: type === SharedLinkType.Album ? sharedAlbum.id : null,
          allowDownload: true,
        },
      });
      expect(await read(linkAuth, [shared.ordinary.id, shared.secret.id])).toEqual(new Set([shared.ordinary.id]));
    }
  },
  30_000,
);

it('denies mixed stacks and memories through real access checks while preserving ordinary controls', async () => {
  const { ctx, vault, actor, unlock } = setup();
  const owner = await actor();
  const { asset: secret } = await ctx.newAsset({ ownerId: owner.user.id, type: AssetType.Image });
  const ordinary = await Promise.all(
    Array.from({ length: 3 }, () => ctx.newAsset({ ownerId: owner.user.id, type: AssetType.Image })),
  );
  const { stack: mixedStack } = await ctx.newStack({ ownerId: owner.user.id }, [ordinary[0].asset.id, secret.id]);
  const { stack: ordinaryStack } = await ctx.newStack(
    { ownerId: owner.user.id },
    ordinary.slice(1).map(({ asset }) => asset.id),
  );
  const { memory: mixedMemory } = await ctx.newMemory({ ownerId: owner.user.id });
  const { memory: ordinaryMemory } = await ctx.newMemory({ ownerId: owner.user.id });
  await ctx.newMemoryAsset({ memoryId: mixedMemory.id, assetId: ordinary[0].asset.id });
  await ctx.newMemoryAsset({ memoryId: mixedMemory.id, assetId: secret.id });
  await ctx.newMemoryAsset({ memoryId: ordinaryMemory.id, assetId: ordinary[1].asset.id });
  const { album } = await ctx.newAlbum({ ownerId: owner.user.id }, [secret.id]);
  const access = new AccessRepository(db);
  const assertGroups = async (auth: AuthDto, unlocked: boolean) => {
    await ClsServiceManager.getClsService().run(async () => {
      setVaultAccessContext(auth);
      for (const [permissions, ids] of [
        [
          [Permission.StackRead, Permission.StackUpdate, Permission.StackDelete],
          [ordinaryStack.id, mixedStack.id],
        ],
        [
          [Permission.MemoryRead, Permission.MemoryUpdate, Permission.MemoryDelete],
          [ordinaryMemory.id, mixedMemory.id],
        ],
      ] as const) {
        const expected = new Set(unlocked ? ids : [ids[0]]);
        for (const permission of permissions) {
          expect(await checkAccess(access, { auth, permission, ids: [...ids] })).toEqual(expected);
          // Feed native candidate grants directly into the final gate too: a hidden child
          // must remain detectable inside its NOT EXISTS policy scan under active CLS.
          expect(await access.filterVaultAccess(auth, permission, new Set(ids))).toEqual(expected);
        }
      }
    });
  };
  await assertGroups(owner.auth, true);
  await unlock(owner.auth);
  expect(await vault.setHidden(owner.auth, album.id, true)).toBe(true);
  await vault.lock(owner.auth);
  await assertGroups(owner.auth, false);
  await unlock(owner.auth);
  await assertGroups(owner.auth, true);
  await assertGroups(
    factory.auth({ user: { id: owner.user.id }, session: { id: owner.session.id }, apiKey: {} }),
    false,
  );
  const members = await db
    .selectFrom('asset')
    .select('stackId')
    .where('id', 'in', [ordinary[0].asset.id, secret.id])
    .execute();
  expect(members.every(({ stackId }) => stackId === mixedStack.id)).toBe(true);
  expect(
    await db.selectFrom('memory_asset').select('assetId').where('memoriesId', '=', mixedMemory.id).execute(),
  ).toHaveLength(2);
}, 30_000);

it('denies a protected motion companion through a shared album and marks both recipient rooms affected', async () => {
  const { ctx, vault, actor, unlock } = setup();
  const owner = await actor();
  const viewer = await actor();
  const { asset: video } = await ctx.newAsset({ ownerId: owner.user.id, type: AssetType.Video });
  const { asset: still } = await ctx.newAsset({
    ownerId: owner.user.id,
    type: AssetType.Image,
    livePhotoVideoId: video.id,
  });
  const { asset: ordinary } = await ctx.newAsset({ ownerId: owner.user.id, type: AssetType.Image });
  const { album: hidden } = await ctx.newAlbum({ ownerId: owner.user.id }, [still.id]);
  const { album: shared } = await ctx.newAlbum({ ownerId: owner.user.id }, [video.id, ordinary.id]);
  await ctx.newAlbumUser({ albumId: shared.id, userId: viewer.user.id, role: AlbumUserRole.Viewer });
  const access = new AccessRepository(db);
  const read = () =>
    ClsServiceManager.getClsService().run(async () => {
      setVaultAccessContext(viewer.auth);
      return checkAccess(access, { auth: viewer.auth, permission: Permission.AssetView, ids: [video.id, ordinary.id] });
    });
  expect(await read()).toEqual(new Set([video.id, ordinary.id]));
  await unlock(owner.auth);
  await unlock(viewer.auth);
  expect(await vault.setHidden(owner.auth, hidden.id, true)).toBe(true);
  expect(await read()).toEqual(new Set([ordinary.id]));
  expect(await vault.hasAffectedHiddenAlbums(viewer.user.id)).toBe(true);
  expect(await vault.hasAffectedHiddenAlbums(viewer.session.id)).toBe(true);
  expect(await vault.invalidationAudience(owner.user.id, hidden.id)).toContain(viewer.user.id);
});

it('does not rank people by similarity to a protected person or face while locked', async () => {
  const { ctx, vault, actor, unlock } = setup();
  const a = await actor();
  // alphabetical order is the reverse of the order by similarity to Zed
  const axes = { Zed: [1, 0], Mid: [1, 1], Abe: [0, 1] };
  const people: Record<string, { personGroupId: string; faceId: string; assetId: string }> = {};
  for (const [name, [x, y]] of Object.entries(axes)) {
    const { result: person } = await ctx.newPerson({ ownerId: a.user.id, name });
    const { asset } = await ctx.newAsset({ ownerId: a.user.id, type: AssetType.Image });
    const { assetFace } = await ctx.newAssetFace({ assetId: asset.id, personGroupId: person.personGroupId });
    const embedding = `[${[x, y, ...Array.from({ length: 510 }, () => 0)]}]`;
    await db.insertInto('face_search').values({ faceId: assetFace.id, embedding }).execute();
    await db
      .updateTable('person')
      .set({ faceAssetId: assetFace.id, thumbnailSourceAssetId: asset.id })
      .where('personGroupId', '=', person.personGroupId)
      .execute();
    people[name] = { personGroupId: person.personGroupId, faceId: assetFace.id, assetId: asset.id };
  }
  const { album } = await ctx.newAlbum({ ownerId: a.user.id }, [people.Zed.assetId]);
  await unlock(a.auth);
  expect(await vault.setHidden(a.auth, album.id, true)).toBe(true);
  await vault.lock(a.auth);

  const sut = ctx.get(PersonRepository);
  const names = (closest: { closestPersonId?: string; closestFaceAssetId?: string }) =>
    ClsServiceManager.getClsService().run(async () => {
      setVaultAccessContext(a.auth);
      const { items } = await sut.getAllForUser({ take: 10, skip: 0 }, a.user.id, {
        withHidden: false,
        partnerIds: [],
        ...closest,
      });
      return items.map(({ name }) => name);
    });

  expect(await names({})).toEqual(['Abe', 'Mid']);
  // Similarity to the protected Zed would order Mid before Abe; the default order is alphabetical
  await expect(names({ closestPersonId: people.Zed.personGroupId })).resolves.toEqual(['Abe', 'Mid']);
  await expect(names({ closestFaceAssetId: people.Zed.faceId })).resolves.toEqual(['Abe', 'Mid']);
  // A visible reference person still orders by similarity
  await expect(names({ closestPersonId: people.Abe.personGroupId })).resolves.toEqual(['Abe', 'Mid']);
  await expect(names({ closestPersonId: people.Mid.personGroupId })).resolves.toEqual(['Mid', 'Abe']);
});
