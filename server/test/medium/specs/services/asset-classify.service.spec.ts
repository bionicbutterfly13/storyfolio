// fork: filtered-upload duplicate detection. Acceptance eval: real Postgres, real files, real sharp/exiftool,
// synthetic fixtures generated in code (never real photos).
import { Kysely } from 'kysely';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import sharp from 'sharp';
import type { UploadFile } from 'src/types.js';
import { StorageCore } from 'src/cores/storage.core.js';
import { AssetMediaStatus, AssetRejectReason, AssetUploadAction } from 'src/dtos/asset-media-response.dto.js';
import { AssetType, AssetVisibility } from 'src/enum.js';
import { AccessRepository } from 'src/repositories/access.repository.js';
import { AssetEditRepository } from 'src/repositories/asset-edit.repository.js';
import { AssetRepository } from 'src/repositories/asset.repository.js';
import { ConfigRepository } from 'src/repositories/config.repository.js';
import { CryptoRepository } from 'src/repositories/crypto.repository.js';
import { EventRepository } from 'src/repositories/event.repository.js';
import { JobRepository } from 'src/repositories/job.repository.js';
import { LoggingRepository } from 'src/repositories/logging.repository.js';
import { MachineLearningRepository } from 'src/repositories/machine-learning.repository.js';
import { MetadataRepository } from 'src/repositories/metadata.repository.js';
import { PartnerRepository } from 'src/repositories/partner.repository.js';
import { StorageRepository } from 'src/repositories/storage.repository.js';
import { SystemMetadataRepository } from 'src/repositories/system-metadata.repository.js';
import { UserRepository } from 'src/repositories/user.repository.js';
import { DB } from 'src/schema/index.js';
import { AssetClassifyService } from 'src/services/asset-classify.service.js';
import { AssetMediaService } from 'src/services/asset-media.service.js';
import { AssetReplaceService } from 'src/services/asset-replace.service.js';
import {
  AssetUploadClassification,
  AssetUploadMatchSource,
  getImageDimensions,
  loadImageSignature,
  thumbhashFromSignature,
} from 'src/utils/asset-classify.js';
import { ClassifyFixtures, makeClassifyFixtures, renderScene } from 'test/fixtures/classify-fixtures.js';
import { newMediumService } from 'test/medium.factory.js';
import { factory } from 'test/small.factory.js';
import { getKyselyDB } from 'test/utils.js';

let defaultDatabase: Kysely<DB>;
let mediaLocation: string;
let previousMediaLocation: string | undefined;
let fixtures: ClassifyFixtures;
const tagWriter = new MetadataRepository(LoggingRepository.create());

const sha1 = (data: Buffer) => createHash('sha1').update(data).digest();

const cameraTags = {
  Make: 'Canon',
  Model: 'EOS R5',
  DateTimeOriginal: '2024:05:06 07:08:09',
  ExposureTime: '1/250',
  FNumber: 4,
  ISO: 200,
};
const captureDate = new Date('2024-05-06T07:08:09.000Z');

const embedding = (seed: number) => {
  const values = Array.from({ length: 512 }, (_, i) => Math.sin(seed * 1000 + i * 7.3));
  const norm = Math.hypot(...values);
  return `[${values.map((v) => v / norm).join(',')}]`;
};

const setupClassify = () => {
  const { sut, ctx } = newMediumService(AssetClassifyService, {
    database: defaultDatabase,
    real: [
      AccessRepository,
      AssetRepository,
      ConfigRepository,
      MetadataRepository,
      PartnerRepository,
      StorageRepository,
      SystemMetadataRepository,
    ],
    mock: [EventRepository, JobRepository, LoggingRepository, MachineLearningRepository],
  });
  ctx.getMock(MachineLearningRepository).encodeImage.mockRejectedValue(new Error('machine learning offline'));
  return { sut, ctx };
};

const setupMedia = () => {
  const { sut: media, ctx: mediaCtx } = newMediumService(AssetMediaService, {
    database: defaultDatabase,
    real: [AccessRepository, AssetRepository, UserRepository],
    mock: [EventRepository, JobRepository, LoggingRepository, StorageRepository],
  });
  mediaCtx.getMock(JobRepository).queue.mockResolvedValue();
  return { media, mediaCtx };
};

const withTags = async (data: Buffer, tags: Record<string, unknown>) => {
  const path = join(mediaLocation, 'tmp', `${randomUUID()}.jpg`);
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, data);
  await tagWriter.writeTags(path, tags);
  return readFile(path);
};

type LibraryOptions = {
  name?: string;
  date?: Date | null;
  deletedAt?: Date | null;
  visibility?: AssetVisibility;
  exif?: Record<string, unknown>;
};

const addLibraryPhoto = async (
  ctx: ReturnType<typeof setupClassify>['ctx'],
  ownerId: string,
  data: Buffer,
  {
    name = 'IMG_0001.jpg',
    date = null,
    deletedAt = null,
    visibility = AssetVisibility.Timeline,
    exif = {},
  }: LibraryOptions = {},
) => {
  const originalPath = join(mediaLocation, 'library', ownerId, `${randomUUID()}.jpg`);
  await mkdir(dirname(originalPath), { recursive: true });
  await writeFile(originalPath, data);
  const { width, height } = await getImageDimensions(data);
  const { asset } = await ctx.newAsset({
    ownerId,
    originalPath,
    originalFileName: name,
    checksum: sha1(data),
    type: AssetType.Image,
    width,
    height,
    // Immich derives the thumbhash from the decoded image; same pipeline input here
    thumbhash: await thumbhashFromSignature(await loadImageSignature(data)),
    deletedAt,
    visibility,
    ...(date && { localDateTime: date, fileCreatedAt: date }),
  });
  await ctx.newExif({
    assetId: asset.id,
    fileSizeInByte: data.length,
    exifImageWidth: width,
    exifImageHeight: height,
    dateTimeOriginal: date,
    ...exif,
  });
  return asset;
};

const toUpload = async (ownerId: string, data: Buffer, originalName = 'upload.jpg'): Promise<UploadFile> => {
  const uuid = randomUUID();
  const originalPath = join(mediaLocation, 'upload', ownerId, uuid.slice(0, 2), uuid.slice(2, 4), `${uuid}.jpg`);
  await mkdir(dirname(originalPath), { recursive: true });
  await writeFile(originalPath, data);
  return { uuid, checksum: sha1(data), originalPath, originalName, size: data.length };
};

beforeAll(async () => {
  defaultDatabase = await getKyselyDB();
  try {
    previousMediaLocation = StorageCore.getMediaLocation();
  } catch {
    previousMediaLocation = undefined;
  }
  mediaLocation = await mkdtemp(join(tmpdir(), 'immich-classify-'));
  StorageCore.setMediaLocation(mediaLocation);
  fixtures = await makeClassifyFixtures();
}, 300_000);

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
describe(`${AssetClassifyService.name} acceptance eval`, { timeout: 300_000 }, () => {
  let sut: AssetClassifyService;
  let ctx: ReturnType<typeof setupClassify>['ctx'];
  let userId: string;
  let auth: ReturnType<typeof factory.auth>;
  let libraryId: string;
  let originalWithExif: Buffer;

  beforeAll(async () => {
    ({ sut, ctx } = setupClassify());
    const { user } = await ctx.newUser();
    userId = user.id;
    auth = factory.auth({ user: { id: user.id } });
    originalWithExif = await withTags(fixtures.original, cameraTags);
    const asset = await addLibraryPhoto(ctx, userId, originalWithExif, {
      date: captureDate,
      exif: { make: 'Canon', model: 'EOS R5' },
    });
    libraryId = asset.id;
  }, 300_000);

  afterAll(async () => {
    await ctx.get(MetadataRepository).teardown();
  });

  const classify = async (data: Buffer, name = 'upload.jpg') => {
    const file = await toUpload(userId, data, name);
    const result = await sut.classifyUpload(auth, {}, file);
    // the candidate is never stored
    expect(existsSync(file.originalPath)).toBe(false);
    return result;
  };

  it('exact copy -> exact (skip)', async () => {
    await expect(classify(originalWithExif)).resolves.toMatchObject({
      classification: AssetUploadClassification.Exact,
      assetId: libraryId,
      matchedBy: AssetUploadMatchSource.Checksum,
    });
  });

  it('downscaled copy, EXIF stripped and renamed -> smaller_or_same (found by thumbhash)', async () => {
    await expect(classify(fixtures.downscaled, 'resized.jpg')).resolves.toMatchObject({
      classification: AssetUploadClassification.SmallerOrSame,
      assetId: libraryId,
      matchedBy: AssetUploadMatchSource.Visual,
    });
  });

  it('upscaled copy (more pixels, no camera EXIF) -> larger_other (review)', async () => {
    await expect(classify(fixtures.upscaled, 'upscaled.jpg')).resolves.toMatchObject({
      classification: AssetUploadClassification.LargerOther,
      assetId: libraryId,
      isOriginalLike: false,
    });
  });

  it('cropped copy that kept its EXIF date -> edited (found by capture date)', async () => {
    const cropped = await withTags(fixtures.cropped, { DateTimeOriginal: cameraTags.DateTimeOriginal });
    await expect(classify(cropped, 'crop.jpg')).resolves.toMatchObject({
      classification: AssetUploadClassification.Edited,
      assetId: libraryId,
    });
  });

  it('cropped copy found by file name -> edited', async () => {
    await expect(classify(fixtures.croppedColorEdited, 'IMG_0001-edited.jpg')).resolves.toMatchObject({
      classification: AssetUploadClassification.Edited,
      assetId: libraryId,
    });
  });

  it('colour-edited copy, EXIF stripped and renamed -> edited (found by thumbhash)', async () => {
    await expect(classify(fixtures.colorEdited, 'warm.jpg')).resolves.toMatchObject({
      classification: AssetUploadClassification.Edited,
      assetId: libraryId,
    });
  });

  it('unrelated photo -> new', async () => {
    const result = await classify(fixtures.unrelated, 'other.jpg');
    expect(result).toMatchObject({ classification: AssetUploadClassification.New });
    expect(result.assetId).toBeUndefined();
  });

  it('known limitation: a crop with no EXIF, a new name and no CLIP is not found -> new', async () => {
    await expect(classify(fixtures.cropped, 'zzzz.jpg')).resolves.toMatchObject({
      classification: AssetUploadClassification.New,
    });
  });

  it('CLIP neighbours find a crop with no EXIF and a new name when smart search is available', async () => {
    await defaultDatabase
      .insertInto('smart_search')
      .values({ assetId: libraryId, embedding: embedding(1) })
      .execute();
    ctx.getMock(MachineLearningRepository).encodeImage.mockResolvedValueOnce(embedding(1));
    try {
      await expect(classify(fixtures.cropped, 'zzzz.jpg')).resolves.toMatchObject({
        classification: AssetUploadClassification.Edited,
        assetId: libraryId,
      });
    } finally {
      await defaultDatabase.deleteFrom('smart_search').where('assetId', '=', libraryId).execute();
    }
  });

  it('higher-res camera original of a stripped low-res library copy -> larger_original (auto-replace)', async () => {
    const scene = await renderScene(3, 1200, 900).jpeg({ quality: 92 }).toBuffer();
    const lowRes = await sharp(scene).resize(600, 450).jpeg({ quality: 75 }).toBuffer();
    const asset = await addLibraryPhoto(ctx, userId, lowRes, { name: 'received.jpg' });
    const cameraOriginal = await withTags(scene, { ...cameraTags, DateTimeOriginal: '2019:01:01 10:00:00' });

    await expect(classify(cameraOriginal, 'DSC_9000.JPG')).resolves.toMatchObject({
      classification: AssetUploadClassification.LargerOriginal,
      assetId: asset.id,
      isOriginalLike: true,
      canReplace: true,
      candidate: { width: 1200, height: 900 },
      match: { width: 600, height: 450 },
    });
  });

  it('trashed own photo: exact copy is still a duplicate, flagged as trashed', async () => {
    const scene = await renderScene(5, 800, 600).jpeg().toBuffer();
    const asset = await addLibraryPhoto(ctx, userId, scene, { deletedAt: new Date() });
    await expect(classify(scene)).resolves.toMatchObject({
      classification: AssetUploadClassification.Exact,
      assetId: asset.id,
      isTrashed: true,
      canReplace: false,
    });
  });

  it('locked-folder photo: smaller copy is skipped and flagged as requiring unlock', async () => {
    const scene = await renderScene(6, 1000, 750).jpeg().toBuffer();
    const asset = await addLibraryPhoto(ctx, userId, scene, { visibility: AssetVisibility.Locked });
    const smaller = await sharp(scene).resize(500).jpeg().toBuffer();
    await expect(classify(smaller, 'x1.jpg')).resolves.toMatchObject({
      classification: AssetUploadClassification.SmallerOrSame,
      assetId: asset.id,
      visibility: AssetVisibility.Locked,
      requiresUnlock: true,
    });
  });

  it('archived and hidden photos count too', async () => {
    for (const [seed, visibility] of [
      [9, AssetVisibility.Archive],
      [10, AssetVisibility.Hidden],
    ] as const) {
      const scene = await renderScene(seed, 1000, 750).jpeg().toBuffer();
      const asset = await addLibraryPhoto(ctx, userId, scene, { visibility });
      await expect(classify(await sharp(scene).resize(400).jpeg().toBuffer(), 'x2.jpg')).resolves.toMatchObject({
        classification: AssetUploadClassification.SmallerOrSame,
        assetId: asset.id,
      });
    }
  });

  describe('partners and other users', () => {
    let partnerAssetId: string;
    let partnerScene: Buffer;

    beforeAll(async () => {
      const { user: partner } = await ctx.newUser();
      await ctx.newPartner({ sharedById: partner.id, sharedWithId: userId });
      partnerScene = await renderScene(4, 1200, 900).jpeg().toBuffer();
      const lowRes = await sharp(partnerScene).resize(600).jpeg().toBuffer();
      const partnerAsset = await addLibraryPhoto(ctx, partner.id, lowRes);
      partnerAssetId = partnerAsset.id;
    }, 300_000);

    it('a same-or-smaller copy of a partner photo is skipped', async () => {
      await expect(classify(await sharp(partnerScene).resize(500).jpeg().toBuffer(), 'p.jpg')).resolves.toMatchObject({
        classification: AssetUploadClassification.SmallerOrSame,
        assetId: partnerAssetId,
        isOwner: false,
        canReplace: false,
      });
    });

    it('a higher-res camera original of a partner photo is never a replace or new -> skip', async () => {
      const cameraOriginal = await withTags(partnerScene, { ...cameraTags, DateTimeOriginal: '2018:01:01 10:00:00' });
      await expect(classify(cameraOriginal, 'p2.jpg')).resolves.toMatchObject({
        classification: AssetUploadClassification.SmallerOrSame,
        assetId: partnerAssetId,
        isOwner: false,
        canReplace: false,
      });
    });

    it('a trashed partner photo is not visible -> new', async () => {
      const { user: partner } = await ctx.newUser();
      await ctx.newPartner({ sharedById: partner.id, sharedWithId: userId });
      const scene = await renderScene(11, 800, 600).jpeg().toBuffer();
      await addLibraryPhoto(ctx, partner.id, scene, { deletedAt: new Date() });
      await expect(classify(scene, 'p3.jpg')).resolves.toMatchObject({ classification: AssetUploadClassification.New });
    });

    it('a photo of a user who is not a partner is not visible -> new', async () => {
      const { user: stranger } = await ctx.newUser();
      const scene = await renderScene(8, 800, 600).jpeg().toBuffer();
      await addLibraryPhoto(ctx, stranger.id, scene);
      await expect(classify(scene, 'p4.jpg')).resolves.toMatchObject({ classification: AssetUploadClassification.New });
    });
  });

  describe('replace history (old low-res file uploaded again after a replace)', () => {
    let assetId: string;
    let lowRes: Buffer;

    beforeAll(async () => {
      const scene = await renderScene(7, 1200, 900).jpeg({ quality: 92 }).toBuffer();
      lowRes = await sharp(scene).resize(600, 450).jpeg({ quality: 70 }).toBuffer();
      const replaced = await addLibraryPhoto(ctx, userId, lowRes, { name: 'IMG_7777.jpg' });
      assetId = replaced.id;

      // piece 1: replace the low-res file with the better one
      const { sut: replace, ctx: replaceCtx } = newMediumService(AssetReplaceService, {
        database: defaultDatabase,
        real: [
          AccessRepository,
          AssetRepository,
          AssetEditRepository,
          CryptoRepository,
          StorageRepository,
          UserRepository,
        ],
        mock: [EventRepository, JobRepository, LoggingRepository],
      });
      replaceCtx.getMock(JobRepository).queue.mockResolvedValue();
      const better = await withTags(scene, cameraTags);
      await replace.replaceAsset(auth, assetId, {}, await toUpload(userId, better, 'IMG_7777.jpg'));
    }, 300_000);

    it('classify: the old file is a skip of the replaced asset', async () => {
      await expect(classify(lowRes, 'IMG_7777.jpg')).resolves.toMatchObject({
        classification: AssetUploadClassification.SmallerOrSame,
        assetId,
        matchedBy: AssetUploadMatchSource.ReplaceHistory,
      });
    });

    it('bulk upload check (mobile backup): the old checksum is rejected as a duplicate', async () => {
      const { media } = setupMedia();
      await expect(
        media.bulkUploadCheck(auth, {
          assets: [
            { id: 'old', checksum: sha1(lowRes).toString('base64') },
            { id: 'other', checksum: sha1(Buffer.from('something else')).toString('hex') },
          ],
        }),
      ).resolves.toEqual({
        results: [
          {
            id: 'old',
            action: AssetUploadAction.REJECT,
            reason: AssetRejectReason.DUPLICATE,
            assetId,
            isTrashed: false,
          },
          { id: 'other', action: AssetUploadAction.ACCEPT },
        ],
      });
    });

    it('upload: the old file is not stored again', async () => {
      const { media } = setupMedia();
      const file = await toUpload(userId, lowRes, 'IMG_7777.jpg');
      await expect(
        media.uploadAsset(
          auth,
          { fileCreatedAt: new Date(), fileModifiedAt: new Date(), assetData: Buffer.from('') } as any,
          file,
        ),
      ).resolves.toEqual({ status: AssetMediaStatus.DUPLICATE, id: assetId });
      const count = await defaultDatabase
        .selectFrom('asset')
        .select((eb) => eb.fn.countAll<number>().as('count'))
        .where('ownerId', '=', userId)
        .where('checksum', '=', sha1(lowRes))
        .executeTakeFirstOrThrow();
      expect(Number(count.count)).toBe(0);
    });

    it('checksum header (upload interceptor): the old checksum is a duplicate', async () => {
      const { media } = setupMedia();
      await expect(media.getUploadAssetIdByChecksum(auth, sha1(lowRes).toString('base64'))).resolves.toEqual({
        id: assetId,
        status: AssetMediaStatus.DUPLICATE,
      });
    });
  });

  describe('repository queries', () => {
    it('live photo stills without a motion clip are found by content identifier', async () => {
      const repo = ctx.get(AssetRepository);
      const scene = await renderScene(12, 400, 300).jpeg().toBuffer();
      const still = await addLibraryPhoto(ctx, userId, scene, { exif: { livePhotoCID: 'cid-live-1' } });
      await expect(repo.getClassifyLivePhotoStills(userId, 'cid-live-1')).resolves.toEqual([still.id]);
      await expect(repo.getClassifyLivePhotoStills(userId, 'cid-other')).resolves.toEqual([]);
    });

    it('file name lookup escapes LIKE wildcards', async () => {
      const repo = ctx.get(AssetRepository);
      const scene = await renderScene(13, 400, 300).jpeg().toBuffer();
      const asset = await addLibraryPhoto(ctx, userId, scene, { name: 'WEIRD_100%.jpg' });
      const scope = { ownerId: userId, partnerIds: [] };
      await expect(
        repo.getClassifyIdsByFileName(scope, { type: AssetType.Image, stem: 'WEIRD_100%', limit: 5 }),
      ).resolves.toEqual([asset.id]);
      await expect(
        repo.getClassifyIdsByFileName(scope, { type: AssetType.Image, stem: 'WEIRD%', limit: 5 }),
      ).resolves.toEqual([]);
    });
  });
});
