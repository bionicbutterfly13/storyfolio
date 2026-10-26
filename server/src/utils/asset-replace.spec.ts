// fork: filtered-upload replace mechanism
import { AssetEditAction, MirrorAxis } from 'src/dtos/editing.dto.js';
import {
  REPLACE_BINARY_EXIF_FIELDS,
  REPLACE_DATE_GROUP,
  REPLACE_GEO_GROUP,
  REPLACE_PRESERVED_EXIF_FIELDS,
  mergeReplacedExif,
  rescaleEdits,
  rescaleFace,
  toReplaceHistory,
} from 'src/utils/asset-replace.js';

const assetId = '00000000-0000-4000-8000-000000000001';

/** A fully populated library row: every preserved value is set. */
const fullExisting = () => ({
  assetId,
  make: 'Canon',
  model: 'EOS 5D',
  exifImageWidth: 1000,
  exifImageHeight: 750,
  fileSizeInByte: 100_000,
  orientation: '1',
  dateTimeOriginal: new Date('2001-02-03T04:05:06.000Z'),
  modifyDate: new Date('2001-02-03T05:00:00.000Z'),
  lensModel: 'EF 50mm',
  fNumber: 1.8,
  focalLength: 50,
  iso: 100,
  latitude: 48.8584,
  longitude: 2.2945,
  city: 'Paris',
  state: 'Ile-de-France',
  country: 'France',
  description: 'Family trip',
  fps: null,
  exposureTime: '1/125',
  livePhotoCID: 'cid-original',
  timeZone: 'Europe/Paris',
  projectionType: null,
  profileDescription: 'sRGB',
  colorspace: 'sRGB',
  bitsPerSample: 8,
  autoStackId: 'stack-original',
  rating: 4,
  tags: ['family'],
  updatedAt: new Date(),
  updateId: 'update-id',
  lockedProperties: null,
});

/** What a different (better) file would report: every field differs from the library row. */
const incomingFile = () => ({
  assetId,
  make: 'Apple',
  model: 'iPhone 15',
  exifImageWidth: 4000,
  exifImageHeight: 3000,
  fileSizeInByte: 4_000_000,
  orientation: '6',
  dateTimeOriginal: new Date('2024-01-01T00:00:00.000Z'),
  modifyDate: new Date('2024-01-01T00:00:00.000Z'),
  lensModel: 'iPhone lens',
  fNumber: 2.2,
  focalLength: 6,
  iso: 800,
  latitude: 40.7128,
  longitude: -74.006,
  city: 'New York',
  state: 'New York',
  country: 'United States',
  description: 'Exported from editor',
  fps: 30,
  exposureTime: '1/60',
  livePhotoCID: 'cid-new',
  timeZone: 'America/New_York',
  projectionType: 'EQUIRECTANGULAR',
  profileDescription: 'Display P3',
  colorspace: 'Uncalibrated',
  bitsPerSample: 10,
  autoStackId: 'stack-new',
  rating: 1,
  tags: ['export'],
});

describe('asset-replace utils', () => {
  describe('mergeReplacedExif (original data wins)', () => {
    it('never changes any existing non-empty value, even when the new file disagrees on every field', () => {
      const existing = fullExisting();
      const { exif, filled } = mergeReplacedExif(existing, incomingFile());

      for (const field of [...REPLACE_PRESERVED_EXIF_FIELDS, ...REPLACE_GEO_GROUP, ...REPLACE_DATE_GROUP]) {
        if (existing[field] === null) {
          continue;
        }
        expect({ field, value: exif[field] }).toEqual({ field, value: existing[field] });
      }
      expect(filled).toEqual(['projectionType']);
    });

    it('fills only the fields that are empty (null or blank string)', () => {
      const existing = {
        ...fullExisting(),
        make: null,
        model: '',
        lensModel: null,
        iso: null,
        tags: null,
      };
      const incoming = incomingFile();
      const { exif, filled } = mergeReplacedExif(existing, incoming);

      expect(exif).toMatchObject({
        make: 'Apple',
        model: 'iPhone 15',
        lensModel: 'iPhone lens',
        iso: 800,
        tags: ['export'],
        // still the originals
        fNumber: 1.8,
        focalLength: 50,
        exposureTime: '1/125',
        dateTimeOriginal: existing.dateTimeOriginal,
        latitude: existing.latitude,
        city: 'Paris',
      });
      expect(filled.toSorted()).toEqual(['make', 'model', 'lensModel', 'iso', 'tags', 'projectionType'].toSorted());
    });

    it('never fills description or rating (an empty value may have been cleared by the user)', () => {
      const existing = { ...fullExisting(), description: '', rating: null };
      const { exif, filled } = mergeReplacedExif(existing, incomingFile());
      expect(exif).toMatchObject({ description: '', rating: null });
      expect(filled).not.toContain('description');
      expect(filled).not.toContain('rating');

      const { exif: fromNull } = mergeReplacedExif({ ...fullExisting(), description: null as any }, incomingFile());
      expect(fromNull.description).toBeNull();
    });

    it('does not fill tags when the asset already has tags (tag_asset) but exif.tags is empty', () => {
      const existing = { ...fullExisting(), tags: null };
      const { exif, filled } = mergeReplacedExif(existing, incomingFile(), { hasAssetTags: true });
      expect(exif.tags).toBeNull();
      expect(filled).not.toContain('tags');
    });

    it('does not fill tags the user deliberately cleared (empty list, not null)', () => {
      const { exif, filled } = mergeReplacedExif({ ...fullExisting(), tags: [] }, incomingFile());
      expect(exif.tags).toEqual([]);
      expect(filled).not.toContain('tags');
    });

    it('never overwrites an existing time zone, even without a date (date and zone are one group)', () => {
      const existing = { ...fullExisting(), dateTimeOriginal: null };
      const { exif, filled } = mergeReplacedExif(existing, incomingFile());
      expect(exif.timeZone).toBe('Europe/Paris');
      expect(exif.dateTimeOriginal).toBeNull();
      expect(filled).not.toContain('timeZone');
    });

    it('never overwrites an existing city when coordinates are missing (geo is one group)', () => {
      const existing = { ...fullExisting(), latitude: null, longitude: null };
      const { exif } = mergeReplacedExif(existing, incomingFile());
      expect(exif).toMatchObject({ latitude: null, longitude: null, city: 'Paris', state: 'Ile-de-France' });
    });

    it('keeps an empty value when the new file has nothing either', () => {
      const existing = { ...fullExisting(), description: '', make: null };
      const { exif, filled } = mergeReplacedExif(existing, { ...incomingFile(), description: '', make: null });
      expect(exif.description).toBe('');
      expect(exif.make).toBeNull();
      expect(filled).not.toContain('description');
      expect(filled).not.toContain('make');
    });

    it('keeps the whole GPS group when a location exists (no city from a different point)', () => {
      const existing = { ...fullExisting(), city: null, state: null, country: null };
      const { exif } = mergeReplacedExif(existing, incomingFile());
      expect(exif).toMatchObject({ latitude: 48.8584, longitude: 2.2945, city: null, state: null, country: null });
    });

    it('fills the whole GPS group when no location exists', () => {
      const existing = { ...fullExisting(), latitude: null, longitude: null, city: null, state: null, country: null };
      const { exif, filled } = mergeReplacedExif(existing, incomingFile());
      expect(exif).toMatchObject({
        latitude: 40.7128,
        longitude: -74.006,
        city: 'New York',
        state: 'New York',
        country: 'United States',
      });
      expect(filled).toEqual(expect.arrayContaining(['latitude', 'longitude', 'city', 'state', 'country']));
    });

    it('keeps the date and its time zone together (a kept date is not reinterpreted)', () => {
      const existing = { ...fullExisting(), timeZone: null };
      const { exif } = mergeReplacedExif(existing, incomingFile());
      expect(exif.dateTimeOriginal).toEqual(existing.dateTimeOriginal);
      expect(exif.timeZone).toBeNull();
    });

    it('fills date and time zone when there is no date', () => {
      const existing = { ...fullExisting(), dateTimeOriginal: null, timeZone: null };
      const incoming = incomingFile();
      const { exif } = mergeReplacedExif(existing, incoming);
      expect(exif.dateTimeOriginal).toEqual(incoming.dateTimeOriginal);
      expect(exif.timeZone).toBe('America/New_York');
    });

    it('never fills a locked (user-edited) property, even when it is empty', () => {
      const existing = {
        ...fullExisting(),
        description: '',
        rating: null,
        latitude: null,
        longitude: null,
        city: null,
        state: null,
        country: null,
        lockedProperties: ['description', 'rating', 'latitude'] as any,
      };
      const { exif, filled } = mergeReplacedExif(existing, incomingFile());
      expect(exif).toMatchObject({ description: '', rating: null, latitude: null, longitude: null, city: null });
      expect(filled).not.toContain('description');
      expect(filled).not.toContain('latitude');
    });

    it('takes file properties (size, dimensions, orientation, color) from the new file', () => {
      const incoming = incomingFile();
      const { exif } = mergeReplacedExif(fullExisting(), incoming);
      for (const field of REPLACE_BINARY_EXIF_FIELDS) {
        expect({ field, value: exif[field] }).toEqual({ field, value: incoming[field] });
      }
    });

    it('does not blank dimensions or size when the new file could not report them', () => {
      const { exif } = mergeReplacedExif(fullExisting(), {
        ...incomingFile(),
        exifImageWidth: null,
        exifImageHeight: null,
        fileSizeInByte: null,
        orientation: null,
      });
      expect(exif).toMatchObject({ exifImageWidth: 1000, exifImageHeight: 750, fileSizeInByte: 100_000 });
      expect(exif.orientation).toBeNull();
    });

    it('does not touch lockedProperties', () => {
      const { exif } = mergeReplacedExif(
        { ...fullExisting(), lockedProperties: ['description'] as any },
        incomingFile(),
      );
      expect(exif).not.toHaveProperty('lockedProperties');
    });
  });

  describe('rescaleFace', () => {
    const face = {
      id: 'face-1',
      imageWidth: 1000,
      imageHeight: 750,
      boundingBoxX1: 100,
      boundingBoxY1: 150,
      boundingBoxX2: 300,
      boundingBoxY2: 450,
    };

    it('scales the box to the new dimensions', () => {
      expect(rescaleFace(face, { width: 4000, height: 3000 })).toEqual({
        id: 'face-1',
        imageWidth: 4000,
        imageHeight: 3000,
        boundingBoxX1: 400,
        boundingBoxY1: 600,
        boundingBoxX2: 1200,
        boundingBoxY2: 1800,
      });
    });

    it('is idempotent', () => {
      const once = rescaleFace(face, { width: 4000, height: 3000 })!;
      expect(rescaleFace(once, { width: 4000, height: 3000 })).toBeNull();
    });

    it('skips faces without reference dimensions', () => {
      expect(rescaleFace({ ...face, imageWidth: 0 }, { width: 4000, height: 3000 })).toBeNull();
    });
  });

  describe('rescaleEdits', () => {
    const edits = [
      { id: 'e1', action: AssetEditAction.Crop, parameters: { x: 100, y: 75, width: 500, height: 375 } },
      { id: 'e2', action: AssetEditAction.Rotate, parameters: { angle: 90 } },
      { id: 'e3', action: AssetEditAction.Mirror, parameters: { axis: MirrorAxis.Horizontal } },
    ] as any;

    it('scales crops and leaves rotations and mirrors alone', () => {
      expect(rescaleEdits(edits, { width: 1000, height: 750 }, { width: 4000, height: 3000 })).toEqual([
        { id: 'e1', action: AssetEditAction.Crop, parameters: { x: 400, y: 300, width: 2000, height: 1500 } },
      ]);
    });

    it('keeps the crop inside the new image', () => {
      const [crop] = rescaleEdits(
        [{ id: 'e1', action: AssetEditAction.Crop, parameters: { x: 0, y: 0, width: 1000, height: 750 } }] as any,
        { width: 1000, height: 750 },
        { width: 1333, height: 1000 },
      );
      const { x, y, width, height } = crop.parameters as any;
      expect(x + width).toBeLessThanOrEqual(1333);
      expect(y + height).toBeLessThanOrEqual(1000);
    });

    it('does nothing when the dimensions are unchanged', () => {
      expect(rescaleEdits(edits, { width: 1000, height: 750 }, { width: 1000, height: 750 })).toEqual([]);
    });
  });

  describe('toReplaceHistory', () => {
    it('handles missing and malformed values', () => {
      expect(toReplaceHistory(undefined)).toEqual({ replacements: [] });
      expect(toReplaceHistory({ replacements: 'nope' })).toEqual({ replacements: [] });
      expect(toReplaceHistory({ replacements: [{ previousChecksum: 'a' }] })).toEqual({
        replacements: [{ previousChecksum: 'a' }],
      });
    });
  });
});
