// fork: filtered-upload duplicate detection (pure helpers + in-memory synthetic image eval)
import { ExifDateTime } from 'exiftool-vendored';
import sharp from 'sharp';
import {
  AssetUploadClassification,
  CLASSIFY_THRESHOLDS,
  ImageSignature,
  compareFrames,
  compareImages,
  compareVideos,
  decideClassification,
  frameRotations,
  getEditorSoftware,
  getFileNameStem,
  isOriginalLike,
  loadImageSignature,
  ncc,
  rotateSignature,
  signatureFromThumbhash,
  thumbhashFromSignature,
  thumbhashSimilarity,
} from 'src/utils/asset-classify.js';
import { ClassifyFixtures, makeClassifyFixtures } from 'test/fixtures/classify-fixtures.js';

const camera = {
  Make: 'Canon',
  Model: 'EOS R5',
  DateTimeOriginal: ExifDateTime.fromEXIF('2024:05:06 07:08:09')!,
  ExposureTime: '1/250',
  FNumber: 4,
  ISO: 200,
};

describe('asset-classify', () => {
  describe(decideClassification.name, () => {
    const base = {
      relation: 'same' as const,
      isOwner: true,
      canReplace: true,
      candidate: { pixels: 4000, fileSize: 2000, originalLike: true },
      library: { pixels: 1000, fileSize: 500 },
    };

    it('same photo, fewer pixels: smaller_or_same', () => {
      expect(decideClassification({ ...base, candidate: { ...base.candidate, pixels: 500 } })).toBe(
        AssetUploadClassification.SmallerOrSame,
      );
    });

    it('same photo, same pixels (even with a bigger file): smaller_or_same', () => {
      expect(decideClassification({ ...base, candidate: { ...base.candidate, pixels: 1000, fileSize: 9000 } })).toBe(
        AssetUploadClassification.SmallerOrSame,
      );
    });

    it('within the 1% pixel tolerance: smaller_or_same', () => {
      expect(decideClassification({ ...base, candidate: { ...base.candidate, pixels: 1010 } })).toBe(
        AssetUploadClassification.SmallerOrSame,
      );
    });

    it('more pixels, original-looking, larger file: larger_original', () => {
      expect(decideClassification(base)).toBe(AssetUploadClassification.LargerOriginal);
    });

    it('more pixels, not original-looking: larger_other', () => {
      expect(decideClassification({ ...base, candidate: { ...base.candidate, originalLike: false } })).toBe(
        AssetUploadClassification.LargerOther,
      );
    });

    it('more pixels, original-looking but a smaller file: larger_other', () => {
      expect(decideClassification({ ...base, candidate: { ...base.candidate, fileSize: 400 } })).toBe(
        AssetUploadClassification.LargerOther,
      );
    });

    it('more pixels but the library file cannot be replaced: larger_other', () => {
      expect(decideClassification({ ...base, canReplace: false })).toBe(AssetUploadClassification.LargerOther);
    });

    it('unknown library dimensions never auto-replace', () => {
      expect(decideClassification({ ...base, library: { pixels: null, fileSize: 500 } })).toBe(
        AssetUploadClassification.LargerOther,
      );
    });

    it('edited: edited', () => {
      expect(decideClassification({ ...base, relation: 'edited' })).toBe(AssetUploadClassification.Edited);
    });

    it('partner: a same-or-smaller copy is skipped', () => {
      expect(decideClassification({ ...base, isOwner: false, candidate: { ...base.candidate, pixels: 1000 } })).toBe(
        AssetUploadClassification.SmallerOrSame,
      );
    });

    it('partner: larger or edited matches are a skip too (never new, replace or review)', () => {
      expect(decideClassification({ ...base, isOwner: false })).toBe(AssetUploadClassification.SmallerOrSame);
      expect(decideClassification({ ...base, isOwner: false, relation: 'edited' })).toBe(
        AssetUploadClassification.SmallerOrSame,
      );
      expect(decideClassification({ ...base, isOwner: false, library: { pixels: null, fileSize: null } })).toBe(
        AssetUploadClassification.SmallerOrSame,
      );
    });
  });

  describe(isOriginalLike.name, () => {
    it('accepts full camera EXIF', () => {
      expect(isOriginalLike(camera, false)).toBe(true);
    });

    it.each(['Make', 'Model', 'DateTimeOriginal'] as const)('rejects a photo without %s', (key) => {
      expect(isOriginalLike({ ...camera, [key]: undefined }, false)).toBe(false);
    });

    it('rejects a photo without any exposure value', () => {
      expect(isOriginalLike({ ...camera, ExposureTime: undefined, FNumber: undefined, ISO: undefined }, false)).toBe(
        false,
      );
    });

    it('rejects editor and upscaler software', () => {
      expect(isOriginalLike({ ...camera, Software: 'Adobe Photoshop 25.0' }, false)).toBe(false);
      expect(isOriginalLike({ ...camera, Software: 'Topaz Gigapixel AI' }, false)).toBe(false);
      expect(getEditorSoftware({ Software: 'Upscayl' })).toBe('Upscayl');
    });

    it('accepts camera firmware as software', () => {
      expect(isOriginalLike({ ...camera, Software: '17.5.1' }, false)).toBe(true);
    });

    it('videos need make, model and a creation date', () => {
      expect(isOriginalLike({ Make: 'Apple', Model: 'iPhone 15', CreateDate: camera.DateTimeOriginal }, true)).toBe(
        true,
      );
      expect(isOriginalLike({ CreateDate: camera.DateTimeOriginal }, true)).toBe(false);
    });
  });

  describe(getFileNameStem.name, () => {
    it.each([
      ['IMG_1234.JPG', 'IMG_1234'],
      ['IMG_1234 (1).jpg', 'IMG_1234'],
      ['IMG_1234-edited.jpg', 'IMG_1234'],
      ['IMG_1234_2.heic', 'IMG_1234'],
      ['IMG_1234 copy.png', 'IMG_1234'],
      ['a.jpg', null],
    ])('%s -> %s', (name, stem) => {
      expect(getFileNameStem(name)).toBe(stem);
    });
  });

  describe(compareVideos.name, () => {
    const library = { width: 1920, height: 1080, durationMs: 10_000 };

    it('same shape and duration: same', () => {
      expect(compareVideos({ width: 1280, height: 720, durationMs: 10_040 }, library, false)?.relation).toBe('same');
    });

    it('same date, shorter: edited (trim)', () => {
      expect(compareVideos({ width: 1920, height: 1080, durationMs: 6000 }, library, true)?.relation).toBe('edited');
    });

    it('same date, other frame: edited (crop)', () => {
      expect(compareVideos({ width: 1080, height: 1080, durationMs: 10_000 }, library, true)?.relation).toBe('edited');
    });

    it('name-only match with another duration: no match', () => {
      expect(compareVideos({ width: 1920, height: 1080, durationMs: 4000 }, library, false)).toBeNull();
    });
  });

  describe('ncc', () => {
    it('is invariant to brightness and contrast', () => {
      const a = Float32Array.from([1, 5, 3, 9, 2]);
      const b = a.map((v) => v * 2 + 30);
      expect(ncc(a, b)).toBeCloseTo(1, 6);
    });
  });

  describe('synthetic image eval', { timeout: 300_000 }, () => {
    let fixtures: ClassifyFixtures;
    let library: ImageSignature;
    const sig = (name: keyof ClassifyFixtures) => loadImageSignature(fixtures[name]);

    beforeAll(async () => {
      fixtures = await makeClassifyFixtures();
      library = await loadImageSignature(fixtures.original);
      // fork: rotation — opt-in measurements from the exact signatures exercised by this eval.
      if (process.env.CLASSIFY_MEASURE === '1') {
        for (const name of ['rotated90', 'rotated180', 'unrelated', 'burst'] as const) {
          const candidate = await sig(name);
          const frames = frameRotations(candidate, library, CLASSIFY_THRESHOLDS.sameFrameAspectTolerance)
            .map((rotation) => ({ rotation, ...compareFrames(rotateSignature(candidate, rotation), library) }))
            .toSorted((a, b) => b.ncc - a.ncc);
          console.info('rotation eval', name, JSON.stringify(frames[0]));
        }
      }
    }, 300_000);

    it('exact copy: same', async () => {
      expect(compareImages(await sig('original'), library)).toMatchObject({ relation: 'same', matchedRotation: 0 });
    });

    it('downscaled copy: same', async () => {
      const result = compareImages(await sig('downscaled'), library);
      expect(result?.relation).toBe('same');
      expect(result!.similarity).toBeGreaterThan(CLASSIFY_THRESHOLDS.sameNcc);
    });

    it('upscaled copy: same', async () => {
      expect(compareImages(await sig('upscaled'), library)?.relation).toBe('same');
    });

    // fork: rotation — report the clockwise correction applied to the candidate.
    it.each([
      ['rotated90', 270],
      ['rotated180', 180],
    ] as const)('%s: same with rotation %s', async (name, matchedRotation) => {
      expect(compareImages(await sig(name), library)).toMatchObject({ relation: 'same', matchedRotation });
    });

    it('pixel-rotated 270 degree copy: same with rotation 90', async () => {
      const rotated = await sharp(fixtures.original).rotate(270).jpeg({ quality: 92 }).toBuffer();
      expect(compareImages(await loadImageSignature(rotated), library)).toMatchObject({
        relation: 'same',
        matchedRotation: 90,
      });
    });

    it('rotated colour edit: edited with rotation 270', async () => {
      const rotated = await sharp(fixtures.colorEdited).rotate(90).jpeg({ quality: 92 }).toBuffer();
      expect(compareImages(await loadImageSignature(rotated), library)).toMatchObject({
        relation: 'edited',
        matchedRotation: 270,
      });
    });

    it.each(['cropped', 'colorEdited', 'croppedColorEdited', 'grayscale'] as const)('%s: edited', async (name) => {
      expect(compareImages(await sig(name), library)?.relation).toBe('edited');
    });

    it('library holds the crop, upload is the uncropped photo: edited', async () => {
      expect(compareImages(library, await sig('cropped'))?.relation).toBe('edited');
    });

    it('unrelated photo: no match', async () => {
      expect(compareImages(await sig('unrelated'), library)).toBeNull();
    });

    it('burst-like near miss (camera moved, subject moved) is never "same"', async () => {
      expect(compareImages(await sig('burst'), library)).toBeNull();
    });

    it('rotated EXIF orientation is honoured', async () => {
      // stored sideways (90 degrees counter-clockwise), EXIF orientation 6 turns it upright
      const rotated = await sharp(fixtures.original).rotate(270).withMetadata({ orientation: 6 }).jpeg().toBuffer();
      const result = compareImages(await loadImageSignature(rotated), library);
      expect(result?.relation).toBe('same');
      expect(result).toMatchObject({ matchedRotation: 0 });
    });

    it('thumbhash pre-filter keeps copies and edits of the same frame', async () => {
      const own = await signatureFromThumbhash(await thumbhashFromSignature(library));
      for (const name of ['downscaled', 'upscaled', 'colorEdited', 'grayscale'] as const) {
        const other = await signatureFromThumbhash(await thumbhashFromSignature(await sig(name)));
        expect(thumbhashSimilarity(own, other)).toBeGreaterThanOrEqual(CLASSIFY_THRESHOLDS.thumbhashPrefilterNcc);
      }
    });
  });
});
