// fork: filtered-upload replace mechanism (real Postgres, real files in a temp media folder, real exiftool)
import { Kysely } from 'kysely';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import sharp from 'sharp';
import { vi } from 'vitest';
import type { UploadFile } from 'src/types.js';
import { StorageCore } from 'src/cores/storage.core.js';
import { AssetEditAction } from 'src/dtos/editing.dto.js';
import { JobName } from 'src/enum.js';
import { AccessRepository } from 'src/repositories/access.repository.js';
import { AssetEditRepository } from 'src/repositories/asset-edit.repository.js';
import { AssetJobRepository } from 'src/repositories/asset-job.repository.js';
import { AssetRepository } from 'src/repositories/asset.repository.js';
import { ConfigRepository } from 'src/repositories/config.repository.js';
import { CryptoRepository } from 'src/repositories/crypto.repository.js';
import { EventRepository } from 'src/repositories/event.repository.js';
import { JobRepository } from 'src/repositories/job.repository.js';
import { LoggingRepository } from 'src/repositories/logging.repository.js';
import { MapRepository } from 'src/repositories/map.repository.js';
import { MetadataRepository } from 'src/repositories/metadata.repository.js';
import { StorageRepository } from 'src/repositories/storage.repository.js';
import { SystemMetadataRepository } from 'src/repositories/system-metadata.repository.js';
import { TagRepository } from 'src/repositories/tag.repository.js';
import { UserRepository } from 'src/repositories/user.repository.js';
import { DB } from 'src/schema/index.js';
import { AssetReplaceService } from 'src/services/asset-replace.service.js';
import { MetadataService } from 'src/services/metadata.service.js';
import { ASSET_REPLACE_HISTORY_KEY } from 'src/utils/asset-replace.js';
import { newMediumService } from 'test/medium.factory.js';
import { factory } from 'test/small.factory.js';
import { getKyselyDB } from 'test/utils.js';

let defaultDatabase: Kysely<DB>;
let mediaLocation: string;
let previousMediaLocation: string | undefined;
const tagWriter = new MetadataRepository(LoggingRepository.create());

const sha1 = (data: Buffer) => createHash('sha1').update(data).digest();

const setupReplace = () => {
  const { sut, ctx } = newMediumService(AssetReplaceService, {
    database: defaultDatabase,
    real: [AccessRepository, AssetRepository, AssetEditRepository, CryptoRepository, StorageRepository, UserRepository],
    mock: [EventRepository, JobRepository, LoggingRepository],
  });
  ctx.getMock(JobRepository).queue.mockResolvedValue();
  return { sut, ctx };
};

const setupMetadata = () => {
  const { sut, ctx } = newMediumService(MetadataService, {
    database: defaultDatabase,
    real: [
      AssetRepository,
      AssetEditRepository,
      AssetJobRepository,
      ConfigRepository,
      MetadataRepository,
      StorageRepository,
      SystemMetadataRepository,
      TagRepository,
    ],
    mock: [EventRepository, JobRepository, LoggingRepository, MapRepository],
  });
  ctx.getMock(EventRepository).emit.mockResolvedValue();
  ctx.getMock(JobRepository).queue.mockResolvedValue();
  ctx.getMock(MapRepository).reverseGeocode.mockResolvedValue({
    country: 'Replacement Country',
    state: 'Replacement State',
    city: 'Replacement City',
  });
  return { sut, ctx };
};

const writeImage = async (path: string, width: number, height: number, format: 'jpeg' | 'png') => {
  await mkdir(dirname(path), { recursive: true });
  const image = sharp({ create: { width, height, channels: 3, background: { r: 200, g: 120, b: 40 } } });
  await writeFile(path, await (format === 'jpeg' ? image.jpeg() : image.png()).toBuffer());
};

/** The replacement file disagrees with the library photo on every field it carries. */
const replacementTags = {
  Make: 'ReplacementMake',
  Model: 'ReplacementModel',
  LensModel: 'ReplacementLens',
  ISO: 3200,
  FNumber: 2.8,
  FocalLength: '35',
  ExposureTime: '1/250',
  DateTimeOriginal: '2024:06:01 12:00:00+02:00',
  GPSLatitude: 40.7128,
  GPSLatitudeRef: 'N',
  GPSLongitude: 74.006,
  GPSLongitudeRef: 'W',
  ImageDescription: 'Replacement description',
  Rating: 1,
};

const originalDate = new Date('2001-02-03T04:05:06.000Z');
const originalLocalDate = new Date('2001-02-03T05:05:06.000Z');
const originalModifyDate = new Date('2001-02-03T06:00:00.000Z');

/** Library photo: every preserved value is set, except fNumber/focalLength/exposureTime (to be filled). */
const originalExif = {
  make: 'Canon',
  model: 'EOS 5D',
  lensModel: 'EF 50mm f/1.8',
  iso: 100,
  fNumber: null,
  focalLength: null,
  exposureTime: null,
  dateTimeOriginal: originalDate,
  timeZone: 'Europe/Paris',
  modifyDate: originalModifyDate,
  latitude: 48.8584,
  longitude: 2.2945,
  city: 'Paris',
  state: 'Ile-de-France',
  country: 'France',
  description: 'Grandma at the tower',
  rating: 5,
};

const createLibraryPhoto = async ({ withEdits = true }: { withEdits?: boolean } = {}) => {
  const { ctx } = setupReplace();
  const { user } = await ctx.newUser();

  const originalPath = join(mediaLocation, 'library', user.id, '2001', `IMG_0001-${factory.uuid()}.jpg`);
  await writeImage(originalPath, 100, 75, 'jpeg');
  const originalData = await readFile(originalPath);

  const { asset } = await ctx.newAsset({
    ownerId: user.id,
    originalPath,
    originalFileName: 'IMG_0001.jpg',
    checksum: sha1(originalData),
    isFavorite: true,
    width: 100,
    height: 75,
    fileCreatedAt: originalDate,
    fileModifiedAt: originalModifyDate,
    localDateTime: originalLocalDate,
  });
  await ctx.newExif({
    assetId: asset.id,
    ...originalExif,
    exifImageWidth: 100,
    exifImageHeight: 75,
    fileSizeInByte: originalData.length,
  });

  const { album } = await ctx.newAlbum({ ownerId: user.id, albumName: 'Family' }, [asset.id]);
  const { tag } = await ctx.newTag({ userId: user.id, value: 'family' });
  await ctx.newTagAsset({ tagIds: [tag.id], assetIds: [asset.id] });
  const { person } = await ctx.newPerson({ ownerId: user.id, name: 'Grandma' });
  const { assetFace } = await ctx.newAssetFace({
    assetId: asset.id,
    personGroupId: person.personGroupId,
    imageWidth: 100,
    imageHeight: 75,
    boundingBoxX1: 10,
    boundingBoxY1: 15,
    boundingBoxX2: 30,
    boundingBoxY2: 45,
  });
  const { asset: other } = await ctx.newAsset({ ownerId: user.id });
  const { stack } = await ctx.newStack({ ownerId: user.id }, [asset.id, other.id]);
  await ctx.newMetadata({ assetId: asset.id, key: 'some-other-key', value: { keep: 'me' } });
  if (withEdits) {
    await ctx.newEdits(asset.id, {
      edits: [
        { action: AssetEditAction.Crop, parameters: { x: 10, y: 15, width: 50, height: 40 } },
        { action: AssetEditAction.Rotate, parameters: { angle: 90 } },
      ],
    });
  }

  const auth = factory.auth({ user: { id: user.id } });
  return { user, auth, asset, originalPath, originalData, album, tag, person, assetFace, stack };
};

const createUpload = async (
  userId: string,
  extraTags: Record<string, unknown> = {},
): Promise<{ file: UploadFile; data: Buffer }> => {
  const uuid = factory.uuid();
  const path = join(mediaLocation, 'upload', userId, uuid.slice(0, 2), uuid.slice(2, 4), `${uuid}.png`);
  await writeImage(path, 400, 300, 'png');
  await tagWriter.writeTags(path, { ...replacementTags, ...extraTags });
  const data = await readFile(path);
  return {
    data,
    file: { uuid, checksum: sha1(data), originalPath: path, originalName: 'IMG_0001-large.png', size: data.length },
  };
};

const getTagValues = (assetId: string) =>
  defaultDatabase
    .selectFrom('tag_asset')
    .innerJoin('tag', 'tag.id', 'tag_asset.tagId')
    .select('tag.value')
    .where('tag_asset.assetId', '=', assetId)
    .execute()
    .then((rows) => rows.map(({ value }) => value).toSorted());

const getExif = (assetId: string) =>
  defaultDatabase.selectFrom('asset_exif').selectAll().where('assetId', '=', assetId).executeTakeFirstOrThrow();
const getAsset = (assetId: string) =>
  defaultDatabase.selectFrom('asset').selectAll().where('id', '=', assetId).executeTakeFirstOrThrow();

const expectOriginalDataUnchanged = async (assetId: string) => {
  const exif = await getExif(assetId);
  expect(exif).toMatchObject({
    make: 'Canon',
    model: 'EOS 5D',
    lensModel: 'EF 50mm f/1.8',
    iso: 100,
    dateTimeOriginal: originalDate,
    timeZone: 'Europe/Paris',
    modifyDate: originalModifyDate,
    latitude: 48.8584,
    longitude: 2.2945,
    city: 'Paris',
    state: 'Ile-de-France',
    country: 'France',
    description: 'Grandma at the tower',
    rating: 5,
  });

  const asset = await getAsset(assetId);
  expect(asset).toMatchObject({
    originalFileName: 'IMG_0001.jpg',
    isFavorite: true,
    fileCreatedAt: originalDate,
    fileModifiedAt: originalModifyDate,
    localDateTime: originalLocalDate,
  });
};

beforeAll(async () => {
  defaultDatabase = await getKyselyDB();
  try {
    previousMediaLocation = StorageCore.getMediaLocation();
  } catch {
    previousMediaLocation = undefined;
  }
  mediaLocation = await mkdtemp(join(tmpdir(), 'immich-replace-'));
  StorageCore.setMediaLocation(mediaLocation);
});

afterAll(async () => {
  await tagWriter.teardown();
  if (previousMediaLocation !== undefined) {
    StorageCore.setMediaLocation(previousMediaLocation);
  }
  // synthetic files only, created by this test in its own temp folder
  if (mediaLocation) {
    await rm(mediaLocation, { recursive: true, force: true });
  }
});

// exiftool and sharp are slow on this machine
describe(AssetReplaceService.name, { timeout: 120_000 }, () => {
  it('swaps only the file: same id and name, old file quarantined with a verified hash, history recorded', async () => {
    const { sut, ctx } = setupReplace();
    const { auth, user, asset, originalPath, originalData } = await createLibraryPhoto();
    const { file } = await createUpload(user.id);

    const response = await sut.replaceAsset(auth, asset.id, {}, file);
    expect(response).toMatchObject({ id: asset.id, status: 'replaced' });

    const updated = await getAsset(asset.id);
    expect(updated.id).toBe(asset.id);
    expect(updated.originalFileName).toBe('IMG_0001.jpg');
    expect(updated.originalPath).toBe(file.originalPath);
    expect(updated.originalPath.endsWith('.png')).toBe(true);
    expect(updated.checksum.equals(file.checksum)).toBe(true);

    const quarantined = join(mediaLocation, 'quarantine', user.id, `${sha1(originalData).toString('hex')}.jpg`);
    expect(existsSync(originalPath)).toBe(false);
    expect(sha1(await readFile(quarantined)).equals(sha1(originalData))).toBe(true);

    const history = await ctx.get(AssetRepository).getMetadataByKey(asset.id, ASSET_REPLACE_HISTORY_KEY);
    expect(history?.value).toEqual({
      rescalePending: true,
      replacements: [
        {
          replacedAt: expect.any(String),
          previousChecksum: sha1(originalData).toString('base64'),
          previousWidth: 100,
          previousHeight: 75,
          previousFileSize: originalData.length,
          previousMimeType: 'image/jpeg',
        },
      ],
    });
    expect(JSON.stringify(history?.value)).not.toContain('quarantine');
    const exifAfter = await getExif(asset.id);
    expect(exifAfter.fileSizeInByte).toBe(file.size);

    // quota usage follows the size difference, like an upload
    const owner = await defaultDatabase
      .selectFrom('user')
      .select('quotaUsageInBytes')
      .where('id', '=', user.id)
      .executeTakeFirstOrThrow();
    expect(Number(owner.quotaUsageInBytes)).toBe(file.size - originalData.length);

    expect(ctx.getMock(JobRepository).queue).toHaveBeenCalledWith({
      name: JobName.AssetExtractMetadata,
      data: { id: asset.id, source: 'replace' },
    });
  });

  it('original data wins: after replace + metadata extraction no existing value changed, empty ones filled', async () => {
    const { sut } = setupReplace();
    const metadata = setupMetadata();
    const { auth, user, asset } = await createLibraryPhoto();
    const { file } = await createUpload(user.id);

    await sut.replaceAsset(auth, asset.id, {}, file);
    await metadata.sut.handleMetadataExtraction({ id: asset.id, source: 'replace' });

    await expectOriginalDataUnchanged(asset.id);

    const exif = await getExif(asset.id);
    // filled from the new file because they were empty
    expect(exif).toMatchObject({ fNumber: 2.8, focalLength: 35, exposureTime: '1/250' });
    // file properties follow the new file
    expect(exif).toMatchObject({ exifImageWidth: 400, exifImageHeight: 300, fileSizeInByte: file.size });

    // the chain continues with the storage template, without the generic "metadata extracted" event
    expect(metadata.ctx.getMock(JobRepository).queue).toHaveBeenCalledWith({
      name: JobName.StorageTemplateMigrationSingle,
      data: { id: asset.id, source: 'replace' },
    });
    expect(metadata.ctx.getMock(EventRepository).emit).not.toHaveBeenCalledWith(
      'AssetMetadataExtracted',
      expect.anything(),
    );
  });

  it('original data wins: a later plain metadata re-extraction does not clobber existing values', async () => {
    const { sut } = setupReplace();
    const metadata = setupMetadata();
    const { auth, user, asset } = await createLibraryPhoto();
    const { file } = await createUpload(user.id);

    await sut.replaceAsset(auth, asset.id, {}, file);
    await metadata.sut.handleMetadataExtraction({ id: asset.id, source: 'replace' });
    // e.g. "Refresh metadata" or the admin "extract all" job
    await metadata.sut.handleMetadataExtraction({ id: asset.id });
    await metadata.sut.handleMetadataExtraction({ id: asset.id, source: 'upload' });

    await expectOriginalDataUnchanged(asset.id);
    expect(await getExif(asset.id)).toMatchObject({ fNumber: 2.8, focalLength: 35, exposureTime: '1/250' });
  });

  it('original data wins: a user edit after replace still applies', async () => {
    const { sut } = setupReplace();
    const metadata = setupMetadata();
    const { auth, user, asset } = await createLibraryPhoto();
    const { file } = await createUpload(user.id);

    await sut.replaceAsset(auth, asset.id, {}, file);
    await metadata.sut.handleMetadataExtraction({ id: asset.id, source: 'replace' });

    const userDate = new Date('2002-03-04T05:06:07.000Z');
    await metadata.ctx
      .get(AssetRepository)
      .updateAllExif([asset.id], { description: 'Edited by me', dateTimeOriginal: userDate });
    await metadata.sut.handleMetadataExtraction({ id: asset.id, source: 'sidecar-write' });

    expect(await getExif(asset.id)).toMatchObject({
      description: 'Edited by me',
      dateTimeOriginal: userDate,
      make: 'Canon',
    });
    const assetAfter = await getAsset(asset.id);
    expect(assetAfter.fileCreatedAt).toEqual(userDate);
  });

  it('keeps albums, tags, people, stack, favorite and other metadata; rescales faces and crops', async () => {
    const { sut } = setupReplace();
    const metadata = setupMetadata();
    const { auth, user, asset, album, tag, person, assetFace, stack } = await createLibraryPhoto();
    const { file } = await createUpload(user.id);

    await sut.replaceAsset(auth, asset.id, {}, file);
    await metadata.sut.handleMetadataExtraction({ id: asset.id, source: 'replace' });

    const albumAsset = await defaultDatabase
      .selectFrom('album_asset')
      .selectAll()
      .where('assetId', '=', asset.id)
      .execute();
    expect(albumAsset.map(({ albumId }) => albumId)).toEqual([album.id]);

    const tags = await defaultDatabase.selectFrom('tag_asset').selectAll().where('assetId', '=', asset.id).execute();
    expect(tags.map(({ tagId }) => tagId)).toEqual([tag.id]);

    const updated = await getAsset(asset.id);
    expect(updated).toMatchObject({ stackId: stack.id, isFavorite: true, visibility: asset.visibility });

    const other = await metadata.ctx.get(AssetRepository).getMetadataByKey(asset.id, 'some-other-key');
    expect(other?.value).toEqual({ keep: 'me' });

    const faces = await defaultDatabase.selectFrom('asset_face').selectAll().where('assetId', '=', asset.id).execute();
    expect(faces).toHaveLength(1);
    expect(faces[0]).toMatchObject({
      id: assetFace.id,
      personGroupId: person.personGroupId,
      imageWidth: 400,
      imageHeight: 300,
      boundingBoxX1: 40,
      boundingBoxY1: 60,
      boundingBoxX2: 120,
      boundingBoxY2: 180,
    });

    const edits = await metadata.ctx.get(AssetEditRepository).getAll(asset.id);
    expect(edits).toEqual([
      expect.objectContaining({ action: 'crop', parameters: { x: 40, y: 60, width: 200, height: 160 } }),
      expect.objectContaining({ action: 'rotate', parameters: { angle: 90 } }),
    ]);
    expect(updated.isEdited).toBe(true);
  });

  it('updates width/height of an unedited asset to the new file', async () => {
    const { sut } = setupReplace();
    const metadata = setupMetadata();
    const { auth, user, asset } = await createLibraryPhoto({ withEdits: false });
    const { file } = await createUpload(user.id);

    await sut.replaceAsset(auth, asset.id, {}, file);
    await metadata.sut.handleMetadataExtraction({ id: asset.id, source: 'replace' });

    expect(await getAsset(asset.id)).toMatchObject({ width: 400, height: 300 });
  });

  it('does not let a partner replace the file', async () => {
    const { sut, ctx } = setupReplace();
    const { user, asset, originalPath } = await createLibraryPhoto();
    const { user: partner } = await ctx.newUser();
    await ctx.newPartner({ sharedById: user.id, sharedWithId: partner.id });
    const { file } = await createUpload(partner.id);

    await expect(sut.replaceAsset(factory.auth({ user: { id: partner.id } }), asset.id, {}, file)).rejects.toThrow(
      'Not found or no asset.update access',
    );

    expect(existsSync(originalPath)).toBe(true);
    const assetAfter = await getAsset(asset.id);
    expect(assetAfter.originalPath).toBe(originalPath);
    expect(ctx.getMock(JobRepository).queue).toHaveBeenCalledWith({
      name: JobName.FileDelete,
      data: { files: [file.originalPath] },
    });
  });
  it('original data wins: tags set in the UI (tag_asset) survive when exif.tags is NULL and the new file has keywords', async () => {
    const { sut } = setupReplace();
    const metadata = setupMetadata();
    const { auth, user, asset } = await createLibraryPhoto();
    // assets tagged before tags were mirrored into asset_exif have tag_asset rows and a NULL exif.tags
    const exifBefore = await getExif(asset.id);
    expect(exifBefore.tags).toBeNull();
    expect(await getTagValues(asset.id)).toEqual(['family']);
    const { file } = await createUpload(user.id, { TagsList: ['from-file'] });

    await sut.replaceAsset(auth, asset.id, {}, file);
    await metadata.sut.handleMetadataExtraction({ id: asset.id, source: 'replace' });
    await metadata.sut.handleMetadataExtraction({ id: asset.id });

    expect(await getTagValues(asset.id)).toEqual(['family']);
  });

  it('fills tags from the new file only when the asset has none (add only)', async () => {
    const { sut } = setupReplace();
    const metadata = setupMetadata();
    const { auth, user, asset } = await createLibraryPhoto();
    await defaultDatabase.deleteFrom('tag_asset').where('assetId', '=', asset.id).execute();
    const { file } = await createUpload(user.id, { TagsList: ['from-file'] });

    await sut.replaceAsset(auth, asset.id, {}, file);
    await metadata.sut.handleMetadataExtraction({ id: asset.id, source: 'replace' });

    expect(await getTagValues(asset.id)).toEqual(['from-file']);
  });

  it('rescales crops and faces exactly once even when a plain extraction runs before the replace job', async () => {
    const { sut, ctx } = setupReplace();
    const metadata = setupMetadata();
    const { auth, user, asset } = await createLibraryPhoto();
    const { file } = await createUpload(user.id);

    await sut.replaceAsset(auth, asset.id, {}, file);
    // e.g. a "Refresh metadata" racing the replace chain: it already updates exif dimensions to the new file
    await metadata.sut.handleMetadataExtraction({ id: asset.id });
    await metadata.sut.handleMetadataExtraction({ id: asset.id, source: 'replace' });
    await metadata.sut.handleMetadataExtraction({ id: asset.id });

    const edits = await metadata.ctx.get(AssetEditRepository).getAll(asset.id);
    expect(edits[0]).toMatchObject({ action: 'crop', parameters: { x: 40, y: 60, width: 200, height: 160 } });
    const [face] = await defaultDatabase.selectFrom('asset_face').selectAll().where('assetId', '=', asset.id).execute();
    expect(face).toMatchObject({ imageWidth: 400, imageHeight: 300, boundingBoxX1: 40, boundingBoxX2: 120 });

    const history = await ctx.get(AssetRepository).getMetadataByKey(asset.id, ASSET_REPLACE_HISTORY_KEY);
    expect(history?.value).not.toHaveProperty('rescalePending');
  });

  it('a stale extraction that read the old file never writes old-file facts back', async () => {
    const { sut } = setupReplace();
    const metadata = setupMetadata();
    const { auth, user, asset, originalPath, originalData } = await createLibraryPhoto({ withEdits: false });
    const { file } = await createUpload(user.id);
    const assetJobRepository = metadata.ctx.get(AssetJobRepository);
    // job snapshot taken before the swap
    const stale = await assetJobRepository.getForMetadataExtraction(asset.id);

    await sut.replaceAsset(auth, asset.id, {}, file);
    await metadata.sut.handleMetadataExtraction({ id: asset.id, source: 'replace' });
    expect(await getExif(asset.id)).toMatchObject({ exifImageWidth: 400, exifImageHeight: 300 });

    // the stale job still reads the old bytes (synthetic copy at the old path)
    await writeFile(originalPath, originalData);
    vi.spyOn(assetJobRepository, 'getForMetadataExtraction').mockResolvedValueOnce(stale);
    await metadata.sut.handleMetadataExtraction({ id: asset.id });

    expect(await getExif(asset.id)).toMatchObject({
      exifImageWidth: 400,
      exifImageHeight: 300,
      fileSizeInByte: file.size,
    });
    expect(await getAsset(asset.id)).toMatchObject({ width: 400, height: 300, originalPath: file.originalPath });
  });

  it('never overwrites an existing quarantine file and removes the old path only after the swap', async () => {
    const { sut } = setupReplace();
    const { auth, user, asset, originalPath, originalData } = await createLibraryPhoto();
    const { file } = await createUpload(user.id);
    const folder = join(mediaLocation, 'quarantine', user.id);
    const occupied = join(folder, `${sha1(originalData).toString('hex')}.jpg`);
    await mkdir(folder, { recursive: true });
    await writeFile(occupied, 'someone else');

    await sut.replaceAsset(auth, asset.id, {}, file);

    const occupiedData = await readFile(occupied);
    expect(occupiedData.toString()).toBe('someone else');
    const second = join(folder, `${sha1(originalData).toString('hex')}+1.jpg`);
    expect(sha1(await readFile(second)).equals(sha1(originalData))).toBe(true);
    expect(existsSync(originalPath)).toBe(false);
  });

  it('keeps the original in place and deletes only the quarantine copy when the database swap fails', async () => {
    const { sut, ctx } = setupReplace();
    const { auth, user, asset, originalPath, originalData } = await createLibraryPhoto();
    const { file } = await createUpload(user.id);
    vi.spyOn(ctx.get(AssetRepository), 'replaceOriginal').mockRejectedValueOnce(new Error('db down'));

    await expect(sut.replaceAsset(auth, asset.id, {}, file)).rejects.toThrow('db down');

    expect(sha1(await readFile(originalPath)).equals(sha1(originalData))).toBe(true);
    expect(existsSync(join(mediaLocation, 'quarantine', user.id, `${sha1(originalData).toString('hex')}.jpg`))).toBe(
      false,
    );
    const assetAfter = await getAsset(asset.id);
    expect(assetAfter.originalPath).toBe(originalPath);
  });

  it('replace history lookup matches base64 (current) and hex (legacy) previous checksums', async () => {
    const { ctx } = setupReplace();
    const { user } = await ctx.newUser();
    const { asset: current } = await ctx.newAsset({ ownerId: user.id });
    const { asset: legacy } = await ctx.newAsset({ ownerId: user.id });
    const a = sha1(Buffer.from('previous-a'));
    const b = sha1(Buffer.from('previous-b'));
    await ctx.newMetadata({
      assetId: current.id,
      key: ASSET_REPLACE_HISTORY_KEY,
      value: { replacements: [{ previousChecksum: a.toString('base64') }] },
    });
    await ctx.newMetadata({
      assetId: legacy.id,
      key: ASSET_REPLACE_HISTORY_KEY,
      value: { replacements: [{ previousChecksum: b.toString('hex') }] },
    });

    const matches = await ctx.get(AssetRepository).getReplacedChecksumMatches(user.id, [a, b]);
    const found = Object.fromEntries(matches.map(({ assetId, previousChecksum }) => [assetId, previousChecksum]));
    expect(Object.keys(found)).toHaveLength(2);
    expect(found[current.id].equals(a)).toBe(true);
    expect(found[legacy.id].equals(b)).toBe(true);
  });
});
