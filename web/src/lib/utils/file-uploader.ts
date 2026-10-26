import {
  AssetMediaStatus,
  AssetUploadAction,
  AssetVisibility,
  checkBulkUpload,
  classifyAssetUpload,
  getBaseUrl,
  replaceAssetFile,
  updateAsset,
  type AssetMediaResponseDto,
} from '@immich/sdk';
import { modalManager, toastManager } from '@immich/ui';
import { tick } from 'svelte';
import { t } from 'svelte-i18n';
import { get } from 'svelte/store';
import { authManager } from '$lib/managers/auth-manager.svelte';
import { uploadManager } from '$lib/managers/upload-manager.svelte';
import FilteredUploadReviewModal from '$lib/modals/FilteredUploadReviewModal.svelte';
import { addAssetsToAlbums } from '$lib/services/album.service';
import { filteredUploadEnabled } from '$lib/stores/filtered-upload.store';
import { uploadAssetsStore } from '$lib/stores/upload';
import { UploadState } from '$lib/types';
import { uploadRequest } from '$lib/utils';
import { ExecutorQueue } from '$lib/utils/executor-queue';
import {
  createFilteredUploadSession,
  FilteredUploadAction,
  FilteredUploadReviewChoice,
  formatFileNames,
  getFilteredUploadAction,
  getUnresolvedMotionMissing,
  type FilteredUploadReviewDecision,
  type FilteredUploadSession,
} from '$lib/utils/filtered-upload';
import { asQueryString } from '$lib/utils/shared-links';
import { handleError } from './handle-error';

export const uploadExecutionQueue = new ExecutorQueue({ concurrency: 2 });

type FilePickerParam = { multiple?: boolean; extensions?: string[] };
type FileUploadParam = { multiple?: boolean; albumId?: string };

export const openFilePicker = async (options: FilePickerParam = {}) => {
  const { multiple = true, extensions } = options;

  return new Promise<File[]>((resolve, reject) => {
    try {
      const fileSelector = document.createElement('input');

      fileSelector.type = 'file';
      fileSelector.multiple = multiple;

      if (extensions) {
        fileSelector.accept = extensions.join(',');
      }

      fileSelector.addEventListener(
        'change',
        (e: Event) => {
          fileSelector.remove();

          const target = e.target as HTMLInputElement;
          if (!target.files) {
            return;
          }

          const files = Array.from(target.files);
          resolve(files);
        },
        { passive: true },
      );

      fileSelector.addEventListener('cancel', () => fileSelector.remove(), { passive: true });

      // Safari requires the file selector to be mounted
      fileSelector.hidden = true;
      document.body.append(fileSelector);
      fileSelector.click();
    } catch (error) {
      console.log('Error selecting file', error);
      reject(error);
    }
  });
};

export const openFileUploadDialog = async (options: FileUploadParam = {}) => {
  const { albumId, multiple = true } = options;
  const extensions = uploadManager.getExtensions();
  const files = await openFilePicker({
    multiple,
    extensions,
  });

  return fileUploadHandler({ files, albumId });
};

type FileUploadHandlerParams = Omit<FileUploaderParams, 'deviceAssetId' | 'assetFile'> & {
  files: File[];
};

export const fileUploadHandler = async ({
  files,
  albumId,
  isLockedAssets = false,
}: FileUploadHandlerParams): Promise<string[]> => {
  const extensions = uploadManager.getExtensions();
  // Fork: filtered upload. Off (default) keeps the upstream flow untouched.
  const session = get(filteredUploadEnabled) && !authManager.isSharedLink ? createFilteredUploadSession() : undefined;
  const promises = [];
  for (const file of files) {
    const name = file.name.toLowerCase();
    if (extensions.some((extension) => name.endsWith(extension))) {
      const deviceAssetId = getDeviceAssetId(file);
      uploadAssetsStore.addItem({ id: deviceAssetId, file, albumId });
      promises.push(
        uploadExecutionQueue.addTask(() =>
          session
            ? filteredFileUploader({ deviceAssetId, assetFile: file, albumId, isLockedAssets, session })
            : fileUploader({ deviceAssetId, assetFile: file, albumId, isLockedAssets }),
        ),
      );
    } else {
      toastManager.warning(get(t)('unsupported_file_type', { values: { file: file.name, type: file.type } }), {
        timeout: 10_000,
      });
    }
  }

  const results = await Promise.all(promises);
  if (session) {
    results.push(...(await finishFilteredUpload(session, { albumId, isLockedAssets })));
  }
  return results.filter((result): result is string => !!result);
};

function getDeviceAssetId(asset: File) {
  return 'web-' + asset.name + '-' + asset.lastModified;
}

function hashFile(file: File): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    const worker = new Worker(new URL('$lib/workers/hash-file.ts', import.meta.url), { type: 'module' });

    worker.addEventListener('message', ({ data }: MessageEvent<{ result?: string; error?: string }>) => {
      worker.terminate();

      if (data.error) {
        reject(new Error(data.error));
      } else {
        resolve(data.result!);
      }
    });

    worker.addEventListener('error', (event) => {
      worker.terminate();

      reject(new Error(event.message));
    });

    worker.postMessage(file);
  });
}

type FileUploaderParams = {
  assetFile: File;
  albumId?: string;
  replaceAssetId?: string;
  isLockedAssets?: boolean;
  // TODO rework the asset uploader and remove this
  deviceAssetId: string;
};

// TODO: should probably use the @api SDK
async function fileUploader({
  assetFile,
  deviceAssetId,
  albumId,
  isLockedAssets = false,
}: FileUploaderParams): Promise<string | undefined> {
  const fileCreatedAt = new Date(assetFile.lastModified).toISOString();
  const $t = get(t);
  const wasInitiallyLoggedIn = !!authManager.authenticated;

  uploadAssetsStore.markStarted(deviceAssetId);

  try {
    const formData = new FormData();
    for (const [key, value] of Object.entries({
      fileCreatedAt,
      fileModifiedAt: new Date(assetFile.lastModified).toISOString(),
      isFavorite: 'false',
      assetData: new File([assetFile], assetFile.name),
    })) {
      formData.append(key, value);
    }

    if (isLockedAssets) {
      formData.append('visibility', AssetVisibility.Locked);
    }

    let responseData: { id: string; status: AssetMediaStatus; isTrashed?: boolean } | undefined;
    if (!authManager.isSharedLink) {
      uploadAssetsStore.updateItem(deviceAssetId, { message: $t('asset_hashing') });
      await tick();
      try {
        const checksum = await hashFile(assetFile);

        const {
          results: [checkUploadResult],
        } = await checkBulkUpload({ assetBulkUploadCheckDto: { assets: [{ id: assetFile.name, checksum }] } });
        if (checkUploadResult.action === AssetUploadAction.Reject && checkUploadResult.assetId) {
          responseData = {
            status: AssetMediaStatus.Duplicate,
            id: checkUploadResult.assetId,
            isTrashed: checkUploadResult.isTrashed,
          };
        }
      } catch (error) {
        console.error(`Error calculating sha1 file=${assetFile.name})`, error);
      }
    }

    if (!responseData) {
      const queryParams = asQueryString(authManager.params);

      uploadAssetsStore.updateItem(deviceAssetId, { message: $t('asset_uploading') });
      const response = await uploadRequest<AssetMediaResponseDto>({
        url: getBaseUrl() + '/assets' + (queryParams ? `?${queryParams}` : ''),
        data: formData,
        onUploadProgress: (event) => uploadAssetsStore.updateProgress(deviceAssetId, event.loaded, event.total),
      });

      if (![200, 201].includes(response.status)) {
        throw new Error($t('errors.unable_to_upload_file'));
      }

      responseData = response.data;
    }

    if (responseData.status === AssetMediaStatus.Duplicate) {
      uploadAssetsStore.track('duplicate');
    } else {
      uploadAssetsStore.track('success');
    }

    if (albumId && !authManager.isSharedLink) {
      uploadAssetsStore.updateItem(deviceAssetId, { message: $t('asset_adding_to_album') });
      await addAssetsToAlbums([albumId], [responseData.id], { notify: false });
      uploadAssetsStore.updateItem(deviceAssetId, { message: $t('asset_added_to_album') });
    }

    uploadAssetsStore.updateItem(deviceAssetId, {
      state: responseData.status === AssetMediaStatus.Duplicate ? UploadState.DUPLICATED : UploadState.DONE,
      assetId: responseData.id,
      isTrashed: responseData.isTrashed,
    });

    if (responseData.status !== AssetMediaStatus.Duplicate) {
      setTimeout(() => {
        uploadAssetsStore.removeItem(deviceAssetId);
      }, 1000);
    }

    return responseData.id;
  } catch (error) {
    // If the user store no longer holds a user, it means they have logged out
    // In this case don't bother reporting any errors.
    if (wasInitiallyLoggedIn && !authManager.authenticated) {
      return;
    }

    const errorMessage = handleError(error, $t('errors.unable_to_upload_file'));
    uploadAssetsStore.track('error');
    uploadAssetsStore.updateItem(deviceAssetId, { state: UploadState.ERROR, error: errorMessage });
    return;
  }
}

// Fork: filtered upload (see .planning/specs/filtered-upload-SPEC.md)
type FilteredFileUploaderParams = FileUploaderParams & { session: FilteredUploadSession };

const finishFilteredItem = (deviceAssetId: string, message: string, { keep = false }: { keep?: boolean } = {}) => {
  uploadAssetsStore.updateItem(deviceAssetId, { state: UploadState.DONE, message });
  if (!keep) {
    setTimeout(() => uploadAssetsStore.removeItem(deviceAssetId), 1000);
  }
};

// A reviewed item stays in the panel until it is decided, so Keep both / Replace reuse its row
// (re-adding a removed row would count the same file twice in the panel total).
const requeueReviewedItem = (deviceAssetId: string, file: File, albumId?: string) => {
  uploadAssetsStore.addItem({ id: deviceAssetId, file, albumId });
  uploadAssetsStore.updateItem(deviceAssetId, { state: UploadState.PENDING, message: undefined });
};

const linkLivePhoto = async (session: FilteredUploadSession, name: string, stillAssetId: string, videoId: string) => {
  try {
    await updateAsset({ id: stillAssetId, updateAssetDto: { livePhotoVideoId: videoId } });
    session.livePhotosLinked.push({ name, stillAssetId });
  } catch (error) {
    handleError(error, get(t)('errors.unable_to_link_motion_video'));
  }
};

async function filteredFileUploader({
  assetFile,
  deviceAssetId,
  albumId,
  isLockedAssets = false,
  session,
}: FilteredFileUploaderParams): Promise<string | undefined> {
  const $t = get(t);
  const wasInitiallyLoggedIn = !!authManager.authenticated;

  uploadAssetsStore.markStarted(deviceAssetId);

  try {
    uploadAssetsStore.updateItem(deviceAssetId, { message: $t('filtered_upload_checking') });
    const result = await classifyAssetUpload({
      assetUploadClassifyDto: { assetData: assetFile, filename: assetFile.name },
    });
    const stillAssetId = result.livePhotoStillAssetId;

    switch (getFilteredUploadAction(result)) {
      case FilteredUploadAction.Skip: {
        // Rule 1/2: not uploaded and NOT added to the target album.
        session.skipped.push({ name: assetFile.name, classification: result.classification });
        if (result.livePhotoMotionMissing) {
          session.livePhotosMotionMissing.push({ name: assetFile.name, assetId: result.assetId });
        }
        if (stillAssetId && result.assetId && result.isOwner !== false) {
          // The motion clip is already in the library but detached: attach it to its still.
          await linkLivePhoto(session, assetFile.name, stillAssetId, result.assetId);
        }
        finishFilteredItem(deviceAssetId, $t('filtered_upload_skipped'));
        return;
      }

      case FilteredUploadAction.Replace: {
        // Rule 3: swap the file of the matched asset; album membership is left unchanged.
        uploadAssetsStore.updateItem(deviceAssetId, { message: $t('filtered_upload_replacing') });
        await replaceAssetFile({
          id: result.assetId!,
          assetReplaceDto: { assetData: assetFile, filename: assetFile.name },
        });
        session.replaced.push(assetFile.name);
        uploadAssetsStore.track('success');
        finishFilteredItem(deviceAssetId, $t('filtered_upload_replaced_item'));
        return result.assetId;
      }

      case FilteredUploadAction.Review: {
        session.deferred.push({ id: deviceAssetId, file: assetFile, result });
        finishFilteredItem(deviceAssetId, $t('filtered_upload_waiting_review'), { keep: true });
        return;
      }

      default: {
        // Rule 5: new. A live photo clip for an existing still is attached instead of added to the album.
        const id = await fileUploader({
          assetFile,
          deviceAssetId,
          albumId: stillAssetId ? undefined : albumId,
          isLockedAssets,
        });
        if (id && stillAssetId) {
          await linkLivePhoto(session, assetFile.name, stillAssetId, id);
        }
        return id;
      }
    }
  } catch (error) {
    if (wasInitiallyLoggedIn && !authManager.authenticated) {
      return;
    }

    const errorMessage = handleError(error, $t('errors.unable_to_upload_file'));
    uploadAssetsStore.track('error');
    uploadAssetsStore.updateItem(deviceAssetId, { state: UploadState.ERROR, error: errorMessage });
    return;
  }
}

async function replaceUploader(deviceAssetId: string, assetFile: File, assetId: string) {
  const $t = get(t);
  uploadAssetsStore.markStarted(deviceAssetId);
  try {
    uploadAssetsStore.updateItem(deviceAssetId, { message: $t('filtered_upload_replacing') });
    await replaceAssetFile({ id: assetId, assetReplaceDto: { assetData: assetFile, filename: assetFile.name } });
    uploadAssetsStore.track('success');
    finishFilteredItem(deviceAssetId, $t('filtered_upload_replaced_item'));
    return assetId;
  } catch (error) {
    const errorMessage = handleError(error, $t('errors.unable_to_upload_file'));
    uploadAssetsStore.track('error');
    uploadAssetsStore.updateItem(deviceAssetId, { state: UploadState.ERROR, error: errorMessage });
  }
}

export const notifyFilteredUploadSummary = (session: FilteredUploadSession) => {
  const $t = get(t);
  const more = (count: number) => $t('filtered_upload_and_more', { values: { count } });
  const motionMissing = getUnresolvedMotionMissing(session);

  const lines: string[] = [];
  if (session.skipped.length > 0) {
    lines.push(
      formatFileNames(
        session.skipped.map(({ name }) => name),
        more,
      ),
    );
  }
  if (session.replaced.length > 0) {
    lines.push($t('filtered_upload_replaced', { values: { count: session.replaced.length } }));
  }
  if (session.livePhotosLinked.length > 0) {
    lines.push($t('filtered_upload_live_photo_linked', { values: { count: session.livePhotosLinked.length } }));
  }
  if (motionMissing.length > 0) {
    lines.push(
      $t('filtered_upload_live_photo_motion_missing', {
        values: {
          names: formatFileNames(
            motionMissing.map(({ name }) => name),
            more,
          ),
        },
      }),
    );
  }

  if (lines.length === 0) {
    return;
  }

  toastManager.warning(
    {
      // Nothing skipped (only replaced / live photo notes): "Skipped 0 items" would be misleading.
      title:
        session.skipped.length > 0
          ? $t('filtered_upload_skipped_title', { values: { count: session.skipped.length } })
          : $t('filtered_upload'),
      description: lines.join('. '),
    },
    { timeout: 30_000 },
  );
};

export const applyFilteredUploadDecisions = async (
  decisions: FilteredUploadReviewDecision[],
  { albumId, isLockedAssets = false }: { albumId?: string; isLockedAssets?: boolean },
) => {
  const promises: Promise<string | undefined>[] = [];
  const requeued = new Set<string>();
  for (const { item, choice } of decisions) {
    const { id: deviceAssetId, file, result } = item;
    switch (choice) {
      case FilteredUploadReviewChoice.KeepBoth: {
        requeueReviewedItem(deviceAssetId, file, albumId);
        requeued.add(deviceAssetId);
        promises.push(
          uploadExecutionQueue.addTask(() => fileUploader({ deviceAssetId, assetFile: file, albumId, isLockedAssets })),
        );
        break;
      }

      case FilteredUploadReviewChoice.Replace: {
        if (!result.canReplace || !result.assetId) {
          break;
        }
        const assetId = result.assetId;
        requeueReviewedItem(deviceAssetId, file, albumId);
        requeued.add(deviceAssetId);
        promises.push(uploadExecutionQueue.addTask(() => replaceUploader(deviceAssetId, file, assetId)));
        break;
      }

      default: {
        // Cancel: dropped silently, nothing stored, no notification.
        break;
      }
    }
  }

  // cancelled (or not replaceable) rows leave the panel
  for (const { item } of decisions) {
    if (!requeued.has(item.id)) {
      uploadAssetsStore.removeItem(item.id);
    }
  }

  const results = await Promise.all(promises);
  return results.filter((result): result is string => !!result);
};

async function finishFilteredUpload(
  session: FilteredUploadSession,
  options: { albumId?: string; isLockedAssets?: boolean },
): Promise<string[]> {
  notifyFilteredUploadSummary(session);

  if (session.deferred.length === 0) {
    return [];
  }

  const decisions = await modalManager.show(FilteredUploadReviewModal, { items: session.deferred });
  // items without a decision (modal closed) count as cancelled
  const decided = new Set((decisions ?? []).map(({ item }) => item.id));
  for (const item of session.deferred) {
    if (!decided.has(item.id)) {
      uploadAssetsStore.removeItem(item.id);
    }
  }
  return applyFilteredUploadDecisions(decisions ?? [], options);
}
