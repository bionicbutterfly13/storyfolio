// fork: filtered-upload duplicate detection (service rules with mocked repositories, synthetic images on disk)
import { ExifDateTime } from 'exiftool-vendored';
import { createHash } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { UploadFile } from 'src/types.js';
import { AssetType, AssetVisibility } from 'src/enum.js';
import { AssetClassifyService } from 'src/services/asset-classify.service.js';
import {
  AssetUploadClassification,
  AssetUploadMatchSource,
  loadImageSignature,
  thumbhashFromSignature,
} from 'src/utils/asset-classify.js';
import { AuthFactory } from 'test/factories/auth.factory.js';
import { ClassifyFixtures, makeClassifyFixtures } from 'test/fixtures/classify-fixtures.js';
import { ServiceMocks, newTestService } from 'test/utils.js';

const sha1 = (data: Buffer) => createHash('sha1').update(data).digest();

const camera = {
  Make: 'Canon',
  Model: 'EOS R5',
  DateTimeOriginal: ExifDateTime.fromEXIF('2024:05:06 07:08:09')!,
  ExposureTime: '1/250',
  FNumber: 4,
  ISO: 200,
};

describe(AssetClassifyService.name, { timeout: 300_000 }, () => {
  let sut: AssetClassifyService;
  let mocks: ServiceMocks;
  let folder: string;
  let fixtures: ClassifyFixtures;
  const paths: Record<string, string> = {};

  const auth = AuthFactory.create();
  const partnerId = '00000000-0000-4000-8000-0000000000bb';
  const assetId = '00000000-0000-4000-8000-0000000000aa';

  const row = (overrides: Record<string, unknown> = {}) =>
    ({
      id: assetId,
      ownerId: auth.user.id,
      type: AssetType.Image,
      deletedAt: null,
      visibility: AssetVisibility.Timeline,
      libraryId: null,
      isExternal: false,
      originalPath: paths.original,
      originalFileName: 'IMG_0001.jpg',
      width: 1200,
      height: 900,
      duration: null,
      livePhotoVideoId: null,
      fileSizeInByte: fixtures.original.length,
      exifImageWidth: 1200,
      exifImageHeight: 900,
      orientation: null,
      livePhotoCID: null,
      previewPath: null,
      isVaultProtected: false,
      ...overrides,
    }) as any;

  const upload = (name: keyof ClassifyFixtures, originalName = 'upload.jpg'): UploadFile => ({
    uuid: name,
    checksum: sha1(fixtures[name]),
    originalPath: paths[name],
    originalName,
    size: fixtures[name].length,
  });

  /** the library asset is found by date (stands in for any candidate source) */
  const libraryHas = (...rows: any[]) => {
    mocks.asset.getClassifyIdsByDate.mockResolvedValue(rows.map((r) => r.id));
    mocks.asset.getClassifyCandidates.mockImplementation((_scope, ids) =>
      Promise.resolve(rows.filter((r) => ids.includes(r.id))),
    );
  };

  beforeAll(async () => {
    fixtures = await makeClassifyFixtures();
    folder = await mkdtemp(join(tmpdir(), 'classify-unit-'));
    for (const [name, data] of Object.entries(fixtures)) {
      paths[name] = join(folder, `${name}.jpg`);
      await writeFile(paths[name], data);
    }
  }, 300_000);

  afterAll(async () => {
    await rm(folder, { recursive: true, force: true });
  });

  beforeEach(() => {
    ({ sut, mocks } = newTestService(AssetClassifyService));
    mocks.partner.getAll.mockResolvedValue([]);
    mocks.metadata.readTags.mockResolvedValue({});
    mocks.storage.unlink.mockResolvedValue();
    mocks.machineLearning.encodeImage.mockRejectedValue(new Error('machine learning offline'));
    mocks.asset.getClassifyIdsByChecksum.mockResolvedValue([]);
    mocks.asset.getReplacedChecksumMatches.mockResolvedValue([]);
    mocks.asset.getClassifyIdsByDate.mockResolvedValue([]);
    mocks.asset.getClassifyIdsByFileName.mockResolvedValue([]);
    mocks.asset.getClassifyThumbhashes.mockResolvedValue([]);
    mocks.asset.getClassifyIdsByEmbedding.mockResolvedValue([]);
    mocks.asset.getClassifyLivePhotoStills.mockResolvedValue([]);
    mocks.asset.getClassifyCandidates.mockResolvedValue([]);
  });

  it('exact: same checksum as an own asset', async () => {
    mocks.asset.getClassifyIdsByChecksum.mockResolvedValue([assetId]);
    mocks.asset.getClassifyCandidates.mockResolvedValue([row()]);

    const result = await sut.classifyUpload(auth, {}, upload('original'));

    expect(result).toMatchObject({
      classification: AssetUploadClassification.Exact,
      assetId,
      matchedBy: AssetUploadMatchSource.Checksum,
      isOwner: true,
      canReplace: true,
    });
  });

  it('exact: prefers the own asset over a partner asset with the same checksum', async () => {
    const partnerRow = row({ id: '00000000-0000-4000-8000-0000000000cc', ownerId: partnerId });
    mocks.asset.getClassifyIdsByChecksum.mockResolvedValue([partnerRow.id, assetId]);
    mocks.asset.getClassifyCandidates.mockResolvedValue([partnerRow, row()]);

    const result = await sut.classifyUpload(auth, {}, upload('original'));
    expect(result).toMatchObject({ classification: AssetUploadClassification.Exact, assetId, isOwner: true });
  });

  it('exact: a trashed or locked own asset still counts, flagged', async () => {
    mocks.asset.getClassifyIdsByChecksum.mockResolvedValue([assetId]);
    mocks.asset.getClassifyCandidates.mockResolvedValue([
      row({ deletedAt: new Date(), visibility: AssetVisibility.Locked }),
    ]);

    const result = await sut.classifyUpload(auth, {}, upload('original'));
    expect(result).toMatchObject({
      classification: AssetUploadClassification.Exact,
      isTrashed: true,
      requiresUnlock: true,
      canReplace: false,
    });
  });

  it('replace history: a previous version of a replaced asset is skipped', async () => {
    const file = upload('downscaled');
    mocks.asset.getReplacedChecksumMatches.mockResolvedValue([
      { assetId, deletedAt: null, previousChecksum: file.checksum },
    ]);
    mocks.asset.getClassifyCandidates.mockImplementation((_scope, ids) =>
      Promise.resolve(ids.includes(assetId) ? [row()] : []),
    );

    const result = await sut.classifyUpload(auth, {}, file);

    expect(mocks.asset.getReplacedChecksumMatches).toHaveBeenCalledWith(auth.user.id, [file.checksum]);
    expect(result).toMatchObject({
      classification: AssetUploadClassification.SmallerOrSame,
      assetId,
      matchedBy: AssetUploadMatchSource.ReplaceHistory,
    });
  });

  it('smaller_or_same: downscaled copy', async () => {
    libraryHas(row());
    const result = await sut.classifyUpload(auth, {}, upload('downscaled'));
    expect(result).toMatchObject({
      classification: AssetUploadClassification.SmallerOrSame,
      assetId,
      matchedBy: AssetUploadMatchSource.Visual,
      candidate: { width: 600, height: 450 },
    });
  });

  it('larger_other: upscaled copy without camera EXIF', async () => {
    libraryHas(row());
    const result = await sut.classifyUpload(auth, {}, upload('upscaled'));
    expect(result).toMatchObject({
      classification: AssetUploadClassification.LargerOther,
      assetId,
      isOriginalLike: false,
    });
  });

  it('larger_original: higher resolution camera original with a larger file', async () => {
    libraryHas(
      row({ originalPath: paths.downscaled, width: 600, height: 450, fileSizeInByte: fixtures.downscaled.length }),
    );
    mocks.metadata.readTags.mockResolvedValue(camera);

    const result = await sut.classifyUpload(auth, {}, upload('original'));
    expect(result).toMatchObject({
      classification: AssetUploadClassification.LargerOriginal,
      assetId,
      canReplace: true,
    });
  });

  it('larger_other: original-looking but the library asset is trashed (cannot be replaced)', async () => {
    libraryHas(
      row({
        originalPath: paths.downscaled,
        width: 600,
        height: 450,
        fileSizeInByte: fixtures.downscaled.length,
        deletedAt: new Date(),
      }),
    );
    mocks.metadata.readTags.mockResolvedValue(camera);

    const result = await sut.classifyUpload(auth, {}, upload('original'));
    expect(result).toMatchObject({ classification: AssetUploadClassification.LargerOther, canReplace: false });
  });

  // fork: rotation — replacement cannot transform existing face boxes or crop coordinates.
  it.each([
    ['rotated90', 270],
    ['rotated180', 180],
  ] as const)('larger_other: larger camera original %s requires review', async (name, matchedRotation) => {
    libraryHas(
      row({ originalPath: paths.downscaled, width: 600, height: 450, fileSizeInByte: fixtures.downscaled.length }),
    );
    mocks.metadata.readTags.mockResolvedValue(camera);
    expect(fixtures[name].length).toBeGreaterThan(fixtures.downscaled.length);

    expect(await sut.classifyUpload(auth, {}, upload(name))).toMatchObject({
      classification: AssetUploadClassification.LargerOther,
      assetId,
      matchedRotation,
      isOriginalLike: true,
      canReplace: true,
    });
  });

  it.each([
    ['rotated90', 270],
    ['rotated180', 180],
  ] as const)('thumbhash alone finds %s and skips the same-size copy', async (name, matchedRotation) => {
    const thumbhash = await thumbhashFromSignature(await loadImageSignature(fixtures.original));
    mocks.asset.getClassifyThumbhashes.mockResolvedValue([{ id: assetId, thumbhash, width: 1200, height: 900 }]);
    mocks.asset.getClassifyCandidates.mockImplementation((_scope, ids) =>
      Promise.resolve(ids.includes(assetId) ? [row()] : []),
    );

    expect(await sut.classifyUpload(auth, {}, upload(name))).toMatchObject({
      classification: AssetUploadClassification.SmallerOrSame,
      assetId,
      matchedBy: AssetUploadMatchSource.Visual,
      matchedRotation,
    });
  });

  it.each(['cropped', 'colorEdited'] as const)('edited: %s copy', async (name) => {
    libraryHas(row());
    const result = await sut.classifyUpload(auth, {}, upload(name));
    expect(result).toMatchObject({ classification: AssetUploadClassification.Edited, assetId });
  });

  it('new: unrelated photo', async () => {
    libraryHas(row());
    const result = await sut.classifyUpload(auth, {}, upload('unrelated'));
    expect(result).toMatchObject({ classification: AssetUploadClassification.New, canReplace: false });
    expect(result.assetId).toBeUndefined();
  });

  it('partner: a smaller copy of a partner photo is skipped', async () => {
    mocks.partner.getAll.mockResolvedValue([
      { sharedById: partnerId, sharedWithId: auth.user.id, sharedBy: {}, sharedWith: {}, inTimeline: true } as any,
    ]);
    libraryHas(row({ ownerId: partnerId }));

    const result = await sut.classifyUpload(auth, {}, upload('downscaled'));

    expect(mocks.asset.getClassifyIdsByDate).toHaveBeenCalledWith(
      { ownerId: auth.user.id, partnerIds: [partnerId] },
      expect.anything(),
    );
    expect(result).toMatchObject({
      classification: AssetUploadClassification.SmallerOrSame,
      isOwner: false,
      canReplace: false,
    });
  });

  it.each(['upscaled', 'cropped'] as const)(
    'partner: a %s match is a skip (never new, replace or review)',
    async (name) => {
      mocks.partner.getAll.mockResolvedValue([
        { sharedById: partnerId, sharedWithId: auth.user.id, sharedBy: {}, sharedWith: {}, inTimeline: true } as any,
      ]);
      libraryHas(row({ ownerId: partnerId }));
      mocks.metadata.readTags.mockResolvedValue(camera);

      const result = await sut.classifyUpload(auth, {}, upload(name));
      // spec: partner photos can only cause a skip, never a duplicate upload
      expect(result).toMatchObject({
        classification: AssetUploadClassification.SmallerOrSame,
        isOwner: false,
        canReplace: false,
      });
    },
  );

  it('prefers an own skip over an own replace when the library holds both sizes', async () => {
    const small = row({
      id: '00000000-0000-4000-8000-0000000000d1',
      originalPath: paths.downscaled,
      width: 600,
      height: 450,
    });
    const large = row({
      id: '00000000-0000-4000-8000-0000000000d2',
      originalPath: paths.upscaled,
      width: 1800,
      height: 1350,
    });
    libraryHas(small, large);

    const result = await sut.classifyUpload(auth, {}, upload('original'));
    expect(result).toMatchObject({ classification: AssetUploadClassification.SmallerOrSame, assetId: large.id });
  });

  it('live photo: flags a still whose library photo has no motion clip', async () => {
    libraryHas(row());
    mocks.metadata.readTags.mockResolvedValue({ ContentIdentifier: 'cid-1' });

    const result = await sut.classifyUpload(auth, {}, upload('downscaled', 'IMG_0001.HEIC'));
    expect(result).toMatchObject({
      classification: AssetUploadClassification.SmallerOrSame,
      livePhotoMotionMissing: true,
    });
  });

  it('live photo: no flag when the library photo already has its clip', async () => {
    libraryHas(row({ livePhotoVideoId: '00000000-0000-4000-8000-0000000000ee' }));
    mocks.metadata.readTags.mockResolvedValue({ ContentIdentifier: 'cid-1' });

    const result = await sut.classifyUpload(auth, {}, upload('downscaled'));
    expect(result.livePhotoMotionMissing).toBe(false);
  });

  it('live photo: a motion clip points at the still that lacks it', async () => {
    const videoPath = join(folder, 'IMG_0001.MOV');
    await writeFile(videoPath, Buffer.from('not really a video'));
    mocks.metadata.readTags.mockResolvedValue({ ContentIdentifier: 'cid-1' });
    mocks.media.probe.mockResolvedValue({
      format: { duration: 2.5, bitrate: 0 },
      videoStreams: [{ width: 1920, height: 1080, rotation: 0 }],
      audioStreams: [],
    } as any);
    mocks.asset.getClassifyLivePhotoStills.mockResolvedValue([assetId]);

    const result = await sut.classifyUpload(
      auth,
      {},
      {
        uuid: 'video',
        checksum: sha1(Buffer.from('video')),
        originalPath: videoPath,
        originalName: 'IMG_0001.MOV',
        size: 18,
      },
    );

    expect(mocks.asset.getClassifyLivePhotoStills).toHaveBeenCalledWith(auth.user.id, 'cid-1');
    expect(result).toMatchObject({ classification: AssetUploadClassification.New, livePhotoStillAssetId: assetId });
  });

  it('video: same recording at a lower resolution is skipped, a trimmed one is an edit', async () => {
    const videoPath = join(folder, 'clip.mp4');
    await writeFile(videoPath, Buffer.from('not really a video'));
    const video = row({ type: AssetType.Video, width: 3840, height: 2160, duration: 10_000 });
    libraryHas(video);
    const file = {
      uuid: 'v',
      checksum: sha1(Buffer.from('v')),
      originalPath: videoPath,
      originalName: 'clip.mp4',
      size: 18,
    };

    mocks.media.probe.mockResolvedValue({
      format: { duration: 10.02, bitrate: 0 },
      videoStreams: [{ width: 1920, height: 1080, rotation: 0 }],
      audioStreams: [],
    } as any);
    await expect(sut.classifyUpload(auth, {}, file)).resolves.toMatchObject({
      classification: AssetUploadClassification.SmallerOrSame,
      matchedBy: AssetUploadMatchSource.Metadata,
    });

    mocks.media.probe.mockResolvedValue({
      format: { duration: 4, bitrate: 0 },
      videoStreams: [{ width: 3840, height: 2160, rotation: 0 }],
      audioStreams: [],
    } as any);
    await expect(sut.classifyUpload(auth, {}, file)).resolves.toMatchObject({
      classification: AssetUploadClassification.Edited,
    });
  });

  it('always deletes the candidate file, also on failure', async () => {
    mocks.asset.getClassifyIdsByChecksum.mockRejectedValue(new Error('db down'));
    const file = upload('original');
    await expect(sut.classifyUpload(auth, {}, file)).rejects.toThrow('db down');
    expect(mocks.storage.unlink).toHaveBeenCalledWith(file.originalPath);
  });

  it('requires upload access (shared link without upload) and still deletes the file', async () => {
    const linkAuth = AuthFactory.from().sharedLink({ allowUpload: false }).build();
    const file = upload('original');
    await expect(sut.classifyUpload(linkAuth, {}, file)).rejects.toThrow();
    expect(mocks.storage.unlink).toHaveBeenCalledWith(file.originalPath);
    expect(mocks.asset.getClassifyIdsByChecksum).not.toHaveBeenCalled();
  });
});
