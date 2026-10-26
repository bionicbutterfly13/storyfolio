// Fork: filtered upload decision logic (see .planning/specs/filtered-upload-SPEC.md)
import { AssetUploadClassification, type AssetUploadClassifyResponseDto } from '@immich/sdk';

export enum FilteredUploadAction {
  Skip = 'skip',
  Replace = 'replace',
  Review = 'review',
  Upload = 'upload',
}

export enum FilteredUploadReviewChoice {
  KeepBoth = 'keep-both',
  Replace = 'replace',
  Cancel = 'cancel',
}

export type FilteredUploadReviewItem = {
  id: string;
  file: File;
  result: AssetUploadClassifyResponseDto;
};

export type FilteredUploadReviewDecision = {
  item: FilteredUploadReviewItem;
  choice: FilteredUploadReviewChoice;
};

export type FilteredUploadSession = {
  skipped: { name: string; classification: AssetUploadClassification }[];
  replaced: string[];
  deferred: FilteredUploadReviewItem[];
  livePhotosLinked: { name: string; stillAssetId: string }[];
  livePhotosMotionMissing: { name: string; assetId?: string }[];
};

export const createFilteredUploadSession = (): FilteredUploadSession => ({
  skipped: [],
  replaced: [],
  deferred: [],
  livePhotosLinked: [],
  livePhotosMotionMissing: [],
});

export const getFilteredUploadAction = (result: AssetUploadClassifyResponseDto): FilteredUploadAction => {
  switch (result.classification) {
    case AssetUploadClassification.Exact:
    case AssetUploadClassification.SmallerOrSame: {
      return FilteredUploadAction.Skip;
    }

    case AssetUploadClassification.LargerOriginal: {
      return result.canReplace && result.assetId ? FilteredUploadAction.Replace : FilteredUploadAction.Review;
    }

    case AssetUploadClassification.LargerOther:
    case AssetUploadClassification.Edited: {
      return result.assetId ? FilteredUploadAction.Review : FilteredUploadAction.Upload;
    }

    default: {
      return FilteredUploadAction.Upload;
    }
  }
};

/** Review choices offered for a deferred item: Replace only when the matched asset can be replaced */
export const getReviewChoices = (item: FilteredUploadReviewItem) =>
  item.result.canReplace && item.result.assetId
    ? [FilteredUploadReviewChoice.KeepBoth, FilteredUploadReviewChoice.Replace, FilteredUploadReviewChoice.Cancel]
    : [FilteredUploadReviewChoice.KeepBoth, FilteredUploadReviewChoice.Cancel];

const MAX_LISTED_NAMES = 10;

export const formatFileNames = (names: string[], more: (count: number) => string) => {
  const listed = names.slice(0, MAX_LISTED_NAMES).join(', ');
  const remaining = names.length - MAX_LISTED_NAMES;
  return remaining > 0 ? `${listed} ${more(remaining)}` : listed;
};

/** Live photo stills whose motion clip is still missing after this batch */
export const getUnresolvedMotionMissing = (session: FilteredUploadSession) => {
  const linked = new Set(session.livePhotosLinked.map(({ stillAssetId }) => stillAssetId));
  return session.livePhotosMotionMissing.filter(({ assetId }) => !assetId || !linked.has(assetId));
};
