import { Controller, Get, Next, Res, UseGuards } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import { Kysely } from 'kysely';
import { ClsModule, ClsServiceManager } from 'nestjs-cls';
import { ZodValidationPipe } from 'nestjs-zod';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import request from 'supertest';
import type { NextFunction, Response } from 'express';
import type { AuthDto } from 'src/dtos/auth.dto.js';
import type { DB } from 'src/schema/index.js';
import { VaultController } from 'src/controllers/vault.controller.js';
import { StorageCore } from 'src/cores/storage.core.js';
import { AssetFileType, Permission } from 'src/enum.js';
import { Auth, AuthGuard, Authenticated } from 'src/middleware/auth.guard.js';
import { GlobalExceptionFilter } from 'src/middleware/global-exception.filter.js';
import { AccessRepository } from 'src/repositories/access.repository.js';
import { AssetFileRepository } from 'src/repositories/asset-file.repository.js';
import { AssetRepository } from 'src/repositories/asset.repository.js';
import { CryptoRepository } from 'src/repositories/crypto.repository.js';
import { DownloadRepository } from 'src/repositories/download.repository.js';
import { LoggingRepository } from 'src/repositories/logging.repository.js';
import { StorageRepository } from 'src/repositories/storage.repository.js';
import { VaultRepository } from 'src/repositories/vault.repository.js';
import { VideoStreamRepository } from 'src/repositories/video-stream.repository.js';
import { ViewRepository } from 'src/repositories/view-repository.js';
import { WebsocketRepository } from 'src/repositories/websocket.repository.js';
import { AlbumService } from 'src/services/album.service.js';
import { AssetMediaService } from 'src/services/asset-media.service.js';
import { AuthService } from 'src/services/auth.service.js';
import { BaseService } from 'src/services/base.service.js';
import { HlsService } from 'src/services/hls.service.js';
import { VaultService } from 'src/services/vault.service.js';
import { ImmichFileResponse, sendFile } from 'src/utils/file.js';
import { setVaultAccessContext } from 'src/utils/vault-access.js';
import { newMediumService } from 'test/medium.factory.js';
import { factory } from 'test/small.factory.js';
import { getKyselyDB } from 'test/utils.js';

let db: Kysely<DB>;
const crypto = new CryptoRepository();
const password = 'synthetic-account-proof';
const pin = '456789';
beforeAll(async () => {
  db = await getKyselyDB();
});

const setup = async () => {
  const { ctx } = newMediumService(BaseService, { database: db, real: [], mock: [LoggingRepository] });
  const vault = new VaultRepository(db, crypto);
  const { user } = await ctx.newUser({ password: await crypto.hashBcrypt(password, 4) });
  const { result: session } = await ctx.newSession({ userId: user.id });
  const auth = factory.auth({ user: { id: user.id }, session: { id: session.id } });
  await vault.attempt(auth, { operation: 'setup', pin, password });
  await vault.attempt(auth, { operation: 'unlock', pin });
  const { asset: hidden } = await ctx.newAsset({ ownerId: user.id, originalPath: '/synthetic/private/hidden.jpg' });
  const { asset: ordinary } = await ctx.newAsset({ ownerId: user.id, originalPath: '/synthetic/ordinary/visible.jpg' });
  await ctx.newExif({ assetId: hidden.id, fileSizeInByte: 1 });
  await ctx.newExif({ assetId: ordinary.id, fileSizeInByte: 1 });
  await ctx.newAssetFile({ assetId: hidden.id, type: AssetFileType.Thumbnail, path: '/synthetic/private/thumb.jpg' });
  const { album } = await ctx.newAlbum({ ownerId: user.id }, [hidden.id]);
  expect(await vault.setHidden(auth, album.id, true)).toBe(true);
  await vault.lock(auth);
  return { ctx, vault, auth, hidden, ordinary, album, user };
};

it('filters folder paths, actual file metadata, and download streams under active locked CLS', async () => {
  const { vault, auth, hidden, ordinary, user, album } = await setup();
  const files = new AssetFileRepository(db);
  const views = new ViewRepository(db);
  const downloads = new DownloadRepository(db);
  const run = <T>(fn: () => Promise<T>) =>
    ClsServiceManager.getClsService().run(async () => {
      setVaultAccessContext(auth);
      return fn();
    });
  await run(async () => {
    expect(await files.search({ assetId: hidden.id })).toEqual([]);
    const albumIds = [];
    for await (const row of downloads.downloadAlbumId(album.id)) albumIds.push(row.id);
    expect(albumIds).toEqual([]);
    const motionIds = [];
    for await (const row of downloads.downloadMotionAssetIds([hidden.id])) motionIds.push(row.id);
    expect(motionIds).toEqual([]);
    expect(await views.getUniqueOriginalPaths(user.id)).toEqual(['/synthetic/ordinary']);
    expect(await views.getAssetsByOriginalPath(user.id, '/synthetic/private')).toEqual([]);
    const ids = [];
    for await (const row of downloads.downloadUserId(user.id)) ids.push(row.id);
    expect(ids).toEqual([ordinary.id]);
    expect(await vault.attempt(auth, { operation: 'unlock', pin })).toEqual({ kind: 'ok' });
    expect(await files.search({ assetId: hidden.id })).toHaveLength(1);
    const unlockedIds = [];
    for await (const row of downloads.downloadUserId(user.id)) unlockedIds.push(row.id);
    expect(unlockedIds.sort()).toEqual([hidden.id, ordinary.id].sort());
  });
});

it('uses the real HTTP AuthGuard CLS boundary and returns no-store, 423, 403 and actual Retry-After headers', async () => {
  const { vault, auth, hidden } = await setup();
  const scratch = await mkdtemp(join(tmpdir(), 'immich-vault-http-'));
  const originalPath = join(scratch, 'original.jpg');
  const thumbnailPath = join(scratch, 'thumb.jpg');
  await writeFile(originalPath, 'synthetic-media-original');
  await writeFile(thumbnailPath, 'synthetic-media-thumbnail');
  await writeFile(join(scratch, 'init.mp4'), 'synthetic-HLS-segment');
  const { sut: hls, ctx: hlsContext } = newMediumService(HlsService, {
    database: db,
    real: [AccessRepository, VideoStreamRepository],
    mock: [LoggingRepository, StorageRepository, WebsocketRepository],
  });
  const hlsSession = await hlsContext
    .get(VideoStreamRepository)
    .createSession({ assetId: hidden.id, expiresAt: new Date(Date.now() + 60_000) });
  hlsContext.getMock(StorageRepository).checkFileExists.mockResolvedValue(true);
  hlsContext.getMock(WebsocketRepository).serverSend.mockImplementation(() => {});
  const hlsPath = vi.spyOn(StorageCore, 'getHlsVariantFolder').mockReturnValue(scratch);
  await db.updateTable('asset').set({ originalPath }).where('id', '=', hidden.id).execute();
  await db.updateTable('asset_file').set({ path: thumbnailPath }).where('assetId', '=', hidden.id).execute();
  const { sut: media } = newMediumService(AssetMediaService, {
    database: db,
    real: [AccessRepository, AssetRepository],
    mock: [LoggingRepository],
  });
  const files = new AssetFileRepository(db);
  const syncWrites = vi.fn();
  @Controller('sync')
  class SyncProbeController {
    @Get('vault-fixture')
    @Authenticated({ permission: false })
    stream() {
      syncWrites();
      return {};
    }
  }
  @Controller('vault-boundary-probe')
  @UseGuards(AuthGuard)
  class ProbeController {
    @Get('files')
    @Authenticated({ permission: false })
    getFiles() {
      return files.search({ assetId: hidden.id });
    }
    @Get('segment')
    @Authenticated({ permission: false })
    segment(@Auth() requestAuth: AuthDto, @Res() response: Response, @Next() next: NextFunction) {
      return sendFile(
        response,
        next,
        () => hls.getSegment(requestAuth, hidden.id, hlsSession.id, 0, 'init.mp4'),
        logger as unknown as LoggingRepository,
      );
    }
    @Get('original')
    @Authenticated({ permission: false })
    original(@Auth() requestAuth: AuthDto, @Res() response: Response, @Next() next: NextFunction) {
      return sendFile(
        response,
        next,
        () => media.downloadOriginal(requestAuth, hidden.id, {}),
        logger as unknown as LoggingRepository,
      );
    }
    @Get('thumbnail')
    @Authenticated({ permission: false })
    thumbnail(@Auth() requestAuth: AuthDto, @Res() response: Response, @Next() next: NextFunction) {
      return sendFile(
        response,
        next,
        async () => (await media.viewThumbnail(requestAuth, hidden.id, {})) as ImmichFileResponse,
        logger as unknown as LoggingRepository,
      );
    }
  }
  const logger = { setContext: vi.fn(), debug: vi.fn(), verbose: vi.fn(), log: vi.fn(), warn: vi.fn(), error: vi.fn() };
  const service = new VaultService(vault, {} as AlbumService);
  const module = await Test.createTestingModule({
    imports: [ClsModule.forRoot({ global: true, middleware: { mount: true } })],
    controllers: [VaultController, ProbeController, SyncProbeController],
    providers: [
      Reflector,
      AuthGuard,
      GlobalExceptionFilter,
      { provide: LoggingRepository, useValue: logger },
      { provide: VaultRepository, useValue: vault },
      { provide: VaultService, useValue: service },
      {
        provide: AuthService,
        useValue: {
          authenticate: vi.fn(({ headers }) =>
            headers['x-fixture-api-key']
              ? { ...auth, session: undefined, apiKey: { id: 'synthetic', permissions: [Permission.All] } }
              : auth,
          ),
        },
      },
    ],
  }).compile();
  const app = module.createNestApplication();
  app.useGlobalGuards(module.get(AuthGuard));
  app.useGlobalFilters(module.get(GlobalExceptionFilter));
  app.useGlobalPipes(new ZodValidationPipe());
  await app.init();
  try {
    const http = request(app.getHttpServer());
    const status = await http.get('/vault').expect(200);
    expect(status.body).toEqual({ configured: true, unlocked: false, expiresAt: null });
    expect(status.headers['cache-control']).toBe('private, no-store');
    await http.get('/vault/albums').expect(423);
    await http.get('/vault-boundary-probe/original').expect(404);
    await http.get('/vault-boundary-probe/segment').expect(404);
    await http.get('/vault-boundary-probe/thumbnail').set('Range', 'bytes=0-3').expect(404);
    await http.get('/sync/vault-fixture').expect(423);
    await http.get('/SyNc/vault-fixture').expect(423);
    expect(syncWrites).not.toHaveBeenCalled();
    await http.get('/vault').set('x-fixture-api-key', 'true').expect(403);
    await http.get('/vault-boundary-probe/files').expect(200, []);
    await http.post('/vault/unlock').send({ pin, userId: auth.user.id, unlocked: true }).expect(400);
    await http.post('/vault/unlock').send({ pin }).expect(200);
    await http.post('/vault/activity').send({ expiresAt: '2099-01-01', unlocked: true }).expect(400);
    const renewedStatus = await http.post('/vault/activity').send({}).expect(200);
    expect(renewedStatus.body.unlocked).toBe(true);
    expect(renewedStatus.headers['cache-control']).toBe('private, no-store');
    await http.post('/vault/activity').set('x-fixture-api-key', 'true').send({}).expect(403);
    const bytes = await http.get('/vault-boundary-probe/original').expect(200);
    const segment = await ClsServiceManager.getClsService().run(async () => {
      setVaultAccessContext(auth);
      return hls.getSegment(auth, hidden.id, hlsSession.id, 0, 'init.mp4');
    });
    expect(segment.path).toBe(join(scratch, 'init.mp4'));
    await http.get('/vault-boundary-probe/segment').expect(200);
    await http.get('/vault-boundary-probe/original').set('x-fixture-api-key', 'true').expect(404);
    expect(bytes.headers['cache-control']).toBe('private, no-store');
    const ranged = await http.get('/vault-boundary-probe/thumbnail').set('Range', 'bytes=0-3').expect(206);
    expect(ranged.headers['cache-control']).toBe('private, no-store');
    await http.get('/sync/vault-fixture').expect(423);
    await http.get('/SyNc/vault-fixture').expect(423);
    expect(syncWrites).not.toHaveBeenCalled();
    const filesResponse = await http.get('/vault-boundary-probe/files').expect(200);
    expect(filesResponse.body).toHaveLength(1);
    await http.post('/vault/lock').send({}).expect(200);
    await http.post('/vault/activity').send({}).expect(423);
    await http.get('/vault-boundary-probe/segment').expect(404);
    await http.get('/vault-boundary-probe/original').set('If-None-Match', bytes.headers.etag).expect(404);
    await http.get('/vault-boundary-probe/files').expect(200, []);
    for (let i = 0; i < 4; i++) await http.post('/vault/unlock').send({ pin: '000000' }).expect(401);
    const throttled = await http.post('/vault/unlock').send({ pin: '000000' }).expect(429);
    expect(throttled.headers['retry-after']).toBe('900');
    expect(throttled.headers['cache-control']).toBe('private, no-store');
    expect(throttled.body).toEqual({ message: 'Please try again later' });
    // A cached AuthDto is not authority after server-side session revocation.
    await db.deleteFrom('session').where('id', '=', auth.session!.id).execute();
    await http.get('/vault').expect(403);
    await http.post('/vault/reset').send({ newPin: pin, password }).expect(403);
  } finally {
    hlsPath.mockRestore();
    await app.close();
    await rm(scratch, { recursive: true, force: true });
  }
}, 30_000);
