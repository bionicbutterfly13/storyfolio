import { ExifResponseSchema, mapExif } from 'src/dtos/exif.dto.js';
import { AssetExifFactory } from 'test/factories/asset-exif.factory.js';

// Fork: the web viewer steps videos frame by frame from exifInfo.fps.
describe('mapExif', () => {
  it('returns the video frame rate', () => {
    const dto = mapExif(AssetExifFactory.create({ fps: 29.97 }));
    expect(dto.fps).toBe(29.97);
    expect(ExifResponseSchema.parse(dto).fps).toBe(29.97);
  });

  it('returns null when the frame rate is unknown', () => {
    expect(mapExif(AssetExifFactory.create({ fps: null })).fps).toBeNull();
  });
});
