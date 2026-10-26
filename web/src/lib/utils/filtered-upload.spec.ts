import { AssetUploadClassification, type AssetUploadClassifyResponseDto } from '@immich/sdk';
import {
  createFilteredUploadSession,
  FilteredUploadAction,
  FilteredUploadReviewChoice,
  formatFileNames,
  getFilteredUploadAction,
  getReviewChoices,
  getUnresolvedMotionMissing,
} from './filtered-upload';

const classify = (overrides: Partial<AssetUploadClassifyResponseDto> = {}): AssetUploadClassifyResponseDto => ({
  classification: AssetUploadClassification.New,
  canReplace: false,
  candidate: { width: 100, height: 100, fileSize: 1000 },
  checksum: 'checksum',
  isOriginalLike: false,
  livePhotoMotionMissing: false,
  reason: 'test',
  ...overrides,
});

describe('getFilteredUploadAction', () => {
  it.each([
    [AssetUploadClassification.Exact, FilteredUploadAction.Skip],
    [AssetUploadClassification.SmallerOrSame, FilteredUploadAction.Skip],
    [AssetUploadClassification.LargerOriginal, FilteredUploadAction.Replace],
    [AssetUploadClassification.LargerOther, FilteredUploadAction.Review],
    [AssetUploadClassification.Edited, FilteredUploadAction.Review],
    [AssetUploadClassification.New, FilteredUploadAction.Upload],
  ])('maps %s to %s', (classification, action) => {
    expect(getFilteredUploadAction(classify({ classification, assetId: 'asset-1', canReplace: true }))).toBe(action);
  });

  it('skips exact partner matches', () => {
    expect(
      getFilteredUploadAction(
        classify({ classification: AssetUploadClassification.Exact, assetId: 'p', isOwner: false, canReplace: false }),
      ),
    ).toBe(FilteredUploadAction.Skip);
  });

  it('defers a larger original to review when it cannot be replaced', () => {
    expect(
      getFilteredUploadAction(
        classify({ classification: AssetUploadClassification.LargerOriginal, assetId: 'a', canReplace: false }),
      ),
    ).toBe(FilteredUploadAction.Review);
  });
});

describe('getReviewChoices', () => {
  const file = new File(['x'], 'a.jpg');

  it('offers replace only when the match can be replaced', () => {
    expect(getReviewChoices({ id: '1', file, result: classify({ assetId: 'a', canReplace: true }) })).toEqual([
      FilteredUploadReviewChoice.KeepBoth,
      FilteredUploadReviewChoice.Replace,
      FilteredUploadReviewChoice.Cancel,
    ]);
    expect(getReviewChoices({ id: '1', file, result: classify({ assetId: 'a', canReplace: false }) })).toEqual([
      FilteredUploadReviewChoice.KeepBoth,
      FilteredUploadReviewChoice.Cancel,
    ]);
  });
});

describe('formatFileNames', () => {
  it('lists up to ten names and counts the rest', () => {
    const names = Array.from({ length: 12 }, (_, index) => `${index}.jpg`);
    expect(formatFileNames(names.slice(0, 2), (count) => `+${count}`)).toBe('0.jpg, 1.jpg');
    expect(formatFileNames(names, (count) => `+${count}`)).toBe(`${names.slice(0, 10).join(', ')} +2`);
  });
});

describe('getUnresolvedMotionMissing', () => {
  it('drops stills whose clip was attached in the same batch', () => {
    const session = createFilteredUploadSession();
    session.livePhotosMotionMissing.push(
      { name: 'a.heic', assetId: 'still-a' },
      { name: 'b.heic', assetId: 'still-b' },
    );
    session.livePhotosLinked.push({ name: 'a.mov', stillAssetId: 'still-a' });
    expect(getUnresolvedMotionMissing(session)).toEqual([{ name: 'b.heic', assetId: 'still-b' }]);
  });
});
