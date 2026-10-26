import { Kysely } from 'kysely';
import { ClsServiceManager } from 'nestjs-cls';
import type { AuthDto } from 'src/dtos/auth.dto.js';
import type { DB } from 'src/schema/index.js';
import { Permission, SharedLinkType } from 'src/enum.js';
import { AccessRepository } from 'src/repositories/access.repository.js';
import { AlbumRepository } from 'src/repositories/album.repository.js';
import { CryptoRepository } from 'src/repositories/crypto.repository.js';
import { LoggingRepository } from 'src/repositories/logging.repository.js';
import { VaultRepository } from 'src/repositories/vault.repository.js';
import { BaseService } from 'src/services/base.service.js';
import { checkAccess } from 'src/utils/access.js';
import { setVaultAccessContext } from 'src/utils/vault-access.js';
import { newMediumService } from 'test/medium.factory.js';
import { factory } from 'test/small.factory.js';
import { getKyselyDB } from 'test/utils.js';

let db: Kysely<DB>;
beforeAll(async () => {
  db = await getKyselyDB();
});
const run = <T>(auth: AuthDto, fn: () => Promise<T>) =>
  ClsServiceManager.getClsService().run(async () => {
    setVaultAccessContext(auth);
    return fn();
  });
it('preserves native upload user-ID authorization for a fresh account with no asset rows', async () => {
  const { ctx } = newMediumService(BaseService, { database: db, real: [], mock: [LoggingRepository] });
  const { user } = await ctx.newUser();
  const { result: session } = await ctx.newSession({ userId: user.id });
  const auth = factory.auth({ user: { id: user.id }, session: { id: session.id } });
  const access = new AccessRepository(db);
  await run(auth, async () => {
    expect(
      await checkAccess(access, { auth, permission: Permission.AssetUpload, ids: [user.id, factory.uuid()] }),
    ).toEqual(new Set([user.id]));
    expect(await checkAccess(access, { auth, permission: Permission.AssetRead, ids: [user.id] })).toEqual(new Set());
  });
});

it('keeps shared-link upload opt-in without granting access or association to a hidden album', async () => {
  const crypto = new CryptoRepository();
  const { ctx } = newMediumService(BaseService, { database: db, real: [], mock: [LoggingRepository] });
  const password = 'synthetic-proof';
  const { user } = await ctx.newUser({ password: await crypto.hashBcrypt(password, 4) });
  const { result: session } = await ctx.newSession({ userId: user.id });
  const owner = factory.auth({ user: { id: user.id }, session: { id: session.id } });
  const { asset } = await ctx.newAsset({ ownerId: user.id });
  const { asset: incoming } = await ctx.newAsset({ ownerId: user.id });
  const { album } = await ctx.newAlbum({ ownerId: user.id }, [asset.id]);
  const { album: ordinary } = await ctx.newAlbum({ ownerId: user.id });
  const vault = new VaultRepository(db, crypto);
  await vault.attempt(owner, { operation: 'setup', pin: '654987', password });
  await vault.attempt(owner, { operation: 'unlock', pin: '654987' });
  expect(await vault.setHidden(owner, album.id, true)).toBe(true);
  const access = new AccessRepository(db);
  for (const target of [ordinary, album]) {
    const link = await db
      .insertInto('shared_link')
      .values({
        userId: user.id,
        key: Buffer.from(factory.uuid()),
        type: SharedLinkType.Album,
        albumId: target.id,
        allowUpload: true,
      })
      .returningAll()
      .executeTakeFirstOrThrow();
    const auth = { ...owner, session: undefined, sharedLink: link } as AuthDto;
    await run(auth, async () => {
      expect(await checkAccess(access, { auth, permission: Permission.AssetUpload, ids: [user.id] })).toEqual(
        new Set([user.id]),
      );
      const denied = { ...auth, sharedLink: { ...link, allowUpload: false } } as AuthDto;
      expect(await checkAccess(access, { auth: denied, permission: Permission.AssetUpload, ids: [user.id] })).toEqual(
        new Set(),
      );
      expect(await checkAccess(access, { auth, permission: Permission.AssetRead, ids: [asset.id] })).toEqual(new Set());
      const association = await checkAccess(access, {
        auth,
        permission: Permission.AlbumAssetCreate,
        ids: [target.id],
      });
      expect(association).toEqual(new Set(target.id === album.id ? [] : [ordinary.id]));
      if (target.id === album.id)
        await expect(new AlbumRepository(db).addAssetIds(album.id, [incoming.id])).rejects.toThrow('unavailable');
    });
  }
  expect(
    await db
      .selectFrom('album_asset')
      .select('assetId')
      .where('albumId', '=', album.id)
      .where('assetId', '=', incoming.id)
      .execute(),
  ).toEqual([]);
});
