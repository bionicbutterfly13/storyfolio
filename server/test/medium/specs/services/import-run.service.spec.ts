// fork: imports view
import { BadRequestException, NotFoundException } from '@nestjs/common';
import { Kysely } from 'kysely';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AssetVisibility } from 'src/enum.js';
import { AssetRepository } from 'src/repositories/asset.repository.js';
import { LoggingRepository } from 'src/repositories/logging.repository.js';
import { StorageRepository } from 'src/repositories/storage.repository.js';
import { DB } from 'src/schema/index.js';
import { ImportRunService } from 'src/services/import-run.service.js';
import { newMediumService } from 'test/medium.factory.js';
import { factory } from 'test/small.factory.js';
import { getKyselyDB } from 'test/utils.js';

let defaultDatabase: Kysely<DB>;
let dir: string;
const previousDir = process.env.IMMICH_IMPORT_RUNS_DIR;

beforeAll(async () => {
  defaultDatabase = await getKyselyDB();
});

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'import-runs-'));
  process.env.IMMICH_IMPORT_RUNS_DIR = dir;
});

afterAll(() => {
  if (previousDir === undefined) {
    delete process.env.IMMICH_IMPORT_RUNS_DIR;
  } else {
    process.env.IMMICH_IMPORT_RUNS_DIR = previousDir;
  }
});

const write = (name: string, body: unknown) =>
  writeFile(join(dir, name), typeof body === 'string' ? body : JSON.stringify(body));

const fixture = async () => {
  const { sut, ctx } = newMediumService(ImportRunService, {
    database: defaultDatabase,
    real: [AssetRepository, StorageRepository],
    mock: [LoggingRepository],
  });
  const { user } = await ctx.newUser();
  const { user: other } = await ctx.newUser();
  const page = async (ownerId: string, date: string, name: string, extra: Record<string, unknown> = {}) => {
    const { asset } = await ctx.newAsset({
      ownerId,
      originalFileName: name,
      originalPath: `/upload/${ownerId}/${name}`,
      localDateTime: new Date(`${date}T12:00:00.000Z`),
      fileCreatedAt: new Date(`${date}T12:00:00.000Z`),
      ...extra,
    });
    await ctx.newExif({ assetId: asset.id, description: name });
    return asset;
  };
  return { sut, ctx, user, other, page };
};

const record = (id: string, extra: Record<string, unknown> = {}) => ({
  version: 1,
  id,
  kind: 'journal',
  name: id,
  startedAt: '2030-01-02T03:12:53-05:00',
  finishedAt: '2030-01-02T03:25:00-05:00',
  status: 'ok',
  ...extra,
});

describe(ImportRunService.name, () => {
  it('lists every valid record newest first with its counts and skips unreadable files', async () => {
    const { sut, user, page } = await fixture();
    const a = await page(user.id, '2001-03-07', 'IMG_1.HEIC');
    const b = await page(user.id, '2001-03-08', 'IMG_2.HEIC');
    await write(
      'run-early.json',
      record('run-early', {
        new: [a.id],
        updated: [b.id],
        held: [{ name: 'IMG_3' }, { name: 'IMG_4', assetId: b.id }],
        problems: ['x'],
      }),
    );
    await write(
      'run-late.json',
      record('run-late', { kind: 'messages', startedAt: '2030-01-02T04:00:00-05:00', new: [a.id] }),
    );
    await write('broken.json', '{not json');
    await write('wrong-id.json', record('another-id', { new: [a.id] }));
    await write('notes.txt', 'ignored');

    const auth = factory.auth({ user: { id: user.id, isAdmin: true } });
    const result = await sut.getAll(auth);

    expect(result.items.map(({ id }) => id)).toEqual(['run-late', 'run-early']);
    expect(result.items[1].counts).toEqual({ new: 1, updated: 1, held: 2, problems: 1 });
    expect(result.items[0].kind).toBe('messages');
    expect(result.unreadable).toBe(2);
    // a file whose record names another id is not that run
    await expect(sut.get(auth, 'wrong-id')).rejects.toBeInstanceOf(NotFoundException);
  });

  it('returns an empty list when the records folder does not exist', async () => {
    const { sut, user } = await fixture();
    process.env.IMMICH_IMPORT_RUNS_DIR = join(dir, 'missing');
    await expect(sut.getAll(factory.auth({ user: { id: user.id, isAdmin: true } }))).resolves.toEqual({
      items: [],
      unreadable: 0,
    });
  });

  it('shows a non-admin only the runs that touched their own assets', async () => {
    const { sut, user, other, page } = await fixture();
    const mine = await page(user.id, '2001-03-07', 'IMG_1.HEIC');
    const theirs = await page(other.id, '2001-03-07', 'IMG_9.HEIC');
    await write('mine.json', record('mine', { new: [mine.id] }));
    await write('theirs.json', record('theirs', { new: [theirs.id] }));

    const auth = factory.auth({ user: { id: user.id } });
    const result = await sut.getAll(auth);
    expect(result.items.map(({ id }) => id)).toEqual(['mine']);
    await expect(sut.get(auth, 'theirs')).rejects.toBeInstanceOf(NotFoundException);
  });

  it('groups exactly the listed assets, oldest first, and counts the ones it cannot show', async () => {
    const { sut, user, other, page } = await fixture();
    const late = await page(user.id, '2001-09-30', 'IMG_5001.HEIC');
    const early = await page(user.id, '2000-08-28', 'IMG_5002.HEIC');
    const updated = await page(user.id, '2001-03-17', 'IMG_5003.HEIC');
    const held = await page(user.id, '2001-03-18', 'IMG_5004.HEIC');
    const trashed = await page(user.id, '2001-01-01', 'IMG_0001.HEIC', { deletedAt: new Date() });
    const locked = await page(user.id, '2001-01-02', 'IMG_0002.HEIC', { visibility: AssetVisibility.Locked });
    const theirs = await page(other.id, '2001-01-03', 'IMG_0003.HEIC');
    const unlisted = await page(user.id, '2001-03-19', 'IMG_9999.HEIC');
    await write(
      'run.json',
      record('run', {
        new: [late.id, early.id, trashed.id, theirs.id],
        updated: [updated.id, locked.id],
        held: [
          { name: 'IMG_5004', assetId: held.id, reason: 'description no longer matches this page' },
          { name: 'IMG_5005', reason: 'not imported (review/conflict)' },
        ],
        problems: ['IMG_5006: 0 active assets carry this file'],
      }),
    );

    const auth = factory.auth({ user: { id: user.id, isAdmin: true } });
    const result = await sut.get(auth, 'run');

    expect(result.assets.new.map(({ id }) => id)).toEqual([early.id, late.id]);
    expect(result.assets.updated.map(({ id }) => id)).toEqual([updated.id]);
    expect(result.assets.held.map(({ id }) => id)).toEqual([held.id]);
    expect(result.held).toEqual([
      { name: 'IMG_5004', assetId: held.id, reason: 'description no longer matches this page' },
      { name: 'IMG_5005', assetId: null, reason: 'not imported (review/conflict)' },
    ]);
    expect(result.counts).toEqual({ new: 4, updated: 2, held: 2, problems: 1 });
    expect(result.missing).toBe(3);
    const shown = [...result.assets.new, ...result.assets.updated, ...result.assets.held].map(({ id }) => id);
    expect(shown).not.toContain(unlisted.id);

    // the locked folder's asset shows once the session is elevated (PIN entered)
    const elevated = factory.auth({ user: { id: user.id, isAdmin: true }, session: { hasElevatedPermission: true } });
    const unlocked = await sut.get(elevated, 'run');
    expect(unlocked.assets.updated.map(({ id }) => id)).toEqual([locked.id, updated.id]);
  });

  it('refuses ids that could leave the records folder and reports unknown runs as not found', async () => {
    const { sut, user } = await fixture();
    const auth = factory.auth({ user: { id: user.id, isAdmin: true } });
    await expect(sut.get(auth, '../etc/passwd')).rejects.toBeInstanceOf(BadRequestException);
    await expect(sut.get(auth, '.hidden')).rejects.toBeInstanceOf(BadRequestException);
    await expect(sut.get(auth, 'nope')).rejects.toBeInstanceOf(NotFoundException);
  });
});
