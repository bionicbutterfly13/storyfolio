import {
  AssetMediaStatus,
  AssetUploadClassification,
  type AssetMediaResponseDto,
  type AssetUploadClassifyResponseDto,
  type UserAdminResponseDto,
} from '@immich/sdk';
import { modalManager, toastManager } from '@immich/ui';
import { init, register, waitLocale } from 'svelte-i18n';
import { get } from 'svelte/store';
import { getAnimateMock } from '$lib/__mocks__/animate.mock';
import { sdkMock } from '$lib/__mocks__/sdk.mock';
import { authManager } from '$lib/managers/auth-manager.svelte';
import { uploadManager } from '$lib/managers/upload-manager.svelte';
import * as albumService from '$lib/services/album.service';
import { filteredUploadEnabled } from '$lib/stores/filtered-upload.store';
import { uploadAssetsStore } from '$lib/stores/upload';
import { UploadState } from '$lib/types';
import * as utils from '$lib/utils';
import { fileUploadHandler } from './file-uploader';
import { FilteredUploadReviewChoice, type FilteredUploadReviewDecision } from './filtered-upload';

const classify = (overrides: Partial<AssetUploadClassifyResponseDto> = {}): AssetUploadClassifyResponseDto => ({
  classification: AssetUploadClassification.New,
  canReplace: false,
  candidate: { width: 200, height: 200, fileSize: 2000 },
  checksum: 'checksum',
  isOriginalLike: false,
  livePhotoMotionMissing: false,
  reason: 'test',
  ...overrides,
});

describe('filtered upload', () => {
  const albumId = 'album-1';
  const user = { id: 'user-123', email: 'test@example.com' } as UserAdminResponseDto;
  const created = { id: 'new-asset', status: AssetMediaStatus.Created } as AssetMediaResponseDto;
  const file = (name: string) => new File(['content'], name, { type: 'image/jpeg' });

  let uploadRequest: ReturnType<typeof vi.spyOn>;
  let addToAlbums: ReturnType<typeof vi.spyOn>;
  let showModal: ReturnType<typeof vi.spyOn>;
  let warning: ReturnType<typeof vi.spyOn>;

  beforeAll(async () => {
    await init({ fallbackLocale: 'en-US' });
    register('en-US', () => import('$i18n/en.json'));
    await waitLocale('en-US');
  });

  beforeEach(() => {
    vi.resetAllMocks();
    Element.prototype.animate = getAnimateMock();
    vi.spyOn(uploadManager, 'getExtensions').mockReturnValue(['.jpg', '.mov']);
    uploadAssetsStore.reset();
    authManager.reset();
    authManager.setUser(user);
    uploadRequest = vi.spyOn(utils, 'uploadRequest').mockResolvedValue({ status: 201, data: created });
    addToAlbums = vi.spyOn(albumService, 'addAssetsToAlbums').mockResolvedValue(undefined as never);
    showModal = vi.spyOn(modalManager, 'show').mockResolvedValue(undefined as never);
    warning = vi.spyOn(toastManager, 'warning').mockImplementation(() => {});
    sdkMock.replaceAssetFile.mockResolvedValue({ id: 'match', checksum: 'new', previousChecksum: 'old' } as never);
    sdkMock.updateAsset.mockResolvedValue({} as never);
    filteredUploadEnabled.set(true);
  });

  afterEach(() => {
    filteredUploadEnabled.set(false);
  });

  describe('switch off', () => {
    beforeEach(() => filteredUploadEnabled.set(false));

    it('does not classify and adds a duplicate to the album as before', async () => {
      uploadRequest.mockResolvedValue({ status: 200, data: { id: 'existing', status: AssetMediaStatus.Duplicate } });

      const ids = await fileUploadHandler({ files: [file('dupe.jpg')], albumId });

      expect(sdkMock.classifyAssetUpload).not.toHaveBeenCalled();
      expect(addToAlbums).toHaveBeenCalledWith([albumId], ['existing'], { notify: false });
      expect(ids).toEqual(['existing']);
      expect(warning).not.toHaveBeenCalled();
      expect(showModal).not.toHaveBeenCalled();
    });
  });

  it.each([AssetUploadClassification.Exact, AssetUploadClassification.SmallerOrSame])(
    'skips %s without uploading or adding to the album and lists it',
    async (classification) => {
      sdkMock.classifyAssetUpload.mockResolvedValue(classify({ classification, assetId: 'match' }));

      const ids = await fileUploadHandler({ files: [file('copy.jpg')], albumId });

      expect(sdkMock.classifyAssetUpload).toHaveBeenCalledTimes(1);
      expect(uploadRequest).not.toHaveBeenCalled();
      expect(addToAlbums).not.toHaveBeenCalled();
      expect(sdkMock.replaceAssetFile).not.toHaveBeenCalled();
      expect(ids).toEqual([]);
      expect(warning).toHaveBeenCalledTimes(1);
      expect(warning.mock.calls[0][0]).toMatchObject({
        title: 'Skipped 1 item already in your library',
        description: expect.stringContaining('copy.jpg'),
      });
      expect(get(uploadAssetsStore)[0].state).toBe(UploadState.DONE);
    },
  );

  it('shows one notification for all skipped items in a batch', async () => {
    sdkMock.classifyAssetUpload.mockResolvedValue(
      classify({ classification: AssetUploadClassification.Exact, assetId: 'match' }),
    );

    await fileUploadHandler({ files: [file('a.jpg'), file('b.jpg'), file('c.jpg')], albumId });

    expect(warning).toHaveBeenCalledTimes(1);
    const { title, description } = warning.mock.calls[0][0] as { title: string; description: string };
    expect(title).toBe('Skipped 3 items already in your library');
    expect(description).toContain('a.jpg');
    expect(description).toContain('b.jpg');
    expect(description).toContain('c.jpg');
  });

  it('replaces a larger original in place without touching album membership', async () => {
    sdkMock.classifyAssetUpload.mockResolvedValue(
      classify({ classification: AssetUploadClassification.LargerOriginal, assetId: 'match', canReplace: true }),
    );
    const upload = file('bigger.jpg');

    const ids = await fileUploadHandler({ files: [upload], albumId });

    expect(sdkMock.replaceAssetFile).toHaveBeenCalledWith({
      id: 'match',
      assetReplaceDto: { assetData: upload, filename: 'bigger.jpg' },
    });
    expect(uploadRequest).not.toHaveBeenCalled();
    expect(addToAlbums).not.toHaveBeenCalled();
    expect(ids).toEqual(['match']);
  });

  it('does not title a replace-only summary as "Skipped 0 items"', async () => {
    sdkMock.classifyAssetUpload.mockResolvedValue(
      classify({ classification: AssetUploadClassification.LargerOriginal, assetId: 'match', canReplace: true }),
    );

    await fileUploadHandler({ files: [file('bigger.jpg')], albumId });

    expect(warning).toHaveBeenCalledTimes(1);
    const { title, description } = warning.mock.calls[0][0] as { title: string; description: string };
    expect(title).toBe('Filtered upload');
    expect(description).toBe('Replaced 1 library file with a better version');
  });

  it('uploads a new file and adds it to the album', async () => {
    sdkMock.classifyAssetUpload.mockResolvedValue(classify());

    const ids = await fileUploadHandler({ files: [file('new.jpg')], albumId });

    expect(uploadRequest).toHaveBeenCalledTimes(1);
    expect(addToAlbums).toHaveBeenCalledWith([albumId], ['new-asset'], { notify: false });
    expect(ids).toEqual(['new-asset']);
    expect(warning).not.toHaveBeenCalled();
    expect(showModal).not.toHaveBeenCalled();
  });

  it.each([AssetUploadClassification.LargerOther, AssetUploadClassification.Edited])(
    'defers %s to the review screen',
    async (classification) => {
      sdkMock.classifyAssetUpload.mockResolvedValue(classify({ classification, assetId: 'match', canReplace: true }));

      const ids = await fileUploadHandler({ files: [file('edit.jpg')], albumId });

      expect(showModal).toHaveBeenCalledTimes(1);
      const { items } = showModal.mock.calls[0][1] as { items: { file: File }[] };
      expect(items.map((item) => item.file.name)).toEqual(['edit.jpg']);
      expect(uploadRequest).not.toHaveBeenCalled();
      expect(sdkMock.replaceAssetFile).not.toHaveBeenCalled();
      expect(addToAlbums).not.toHaveBeenCalled();
      expect(ids).toEqual([]);
    },
  );

  const reviewWith = (choice: FilteredUploadReviewChoice) => {
    showModal.mockImplementation(((_component: unknown, props: { items: FilteredUploadReviewDecision['item'][] }) =>
      Promise.resolve(props.items.map((item) => ({ item, choice })))) as never);
  };

  it('review: keep both uploads as new and adds to the album', async () => {
    sdkMock.classifyAssetUpload.mockResolvedValue(
      classify({ classification: AssetUploadClassification.Edited, assetId: 'match', canReplace: true }),
    );
    reviewWith(FilteredUploadReviewChoice.KeepBoth);

    const ids = await fileUploadHandler({ files: [file('edit.jpg')], albumId });

    expect(uploadRequest).toHaveBeenCalledTimes(1);
    expect(addToAlbums).toHaveBeenCalledWith([albumId], ['new-asset'], { notify: false });
    expect(sdkMock.replaceAssetFile).not.toHaveBeenCalled();
    expect(ids).toEqual(['new-asset']);
  });

  it.each([FilteredUploadReviewChoice.KeepBoth, FilteredUploadReviewChoice.Replace])(
    'review: %s counts a reviewed file once in the upload panel total',
    async (choice) => {
      sdkMock.classifyAssetUpload.mockResolvedValue(
        classify({ classification: AssetUploadClassification.Edited, assetId: 'match', canReplace: true }),
      );
      // the user takes longer than the 1 s auto-removal of finished panel rows to decide
      showModal.mockImplementation(
        ((_component: unknown, props: { items: FilteredUploadReviewDecision['item'][] }) =>
          new Promise((resolve) =>
            setTimeout(() => resolve(props.items.map((item) => ({ item, choice }))), 1200),
          )) as never,
      );

      await fileUploadHandler({ files: [file('edit.jpg')], albumId });

      expect(get(uploadAssetsStore.stats).total).toBe(1);
    },
  );

  it('review: cancelled files are removed from the upload panel', async () => {
    vi.useFakeTimers();
    try {
      sdkMock.classifyAssetUpload.mockResolvedValue(
        classify({ classification: AssetUploadClassification.Edited, assetId: 'match', canReplace: true }),
      );
      reviewWith(FilteredUploadReviewChoice.Cancel);

      await fileUploadHandler({ files: [file('edit.jpg')], albumId });
      await vi.advanceTimersByTimeAsync(1500);

      expect(get(uploadAssetsStore)).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('review: replace swaps the matched asset file', async () => {
    sdkMock.classifyAssetUpload.mockResolvedValue(
      classify({ classification: AssetUploadClassification.Edited, assetId: 'match', canReplace: true }),
    );
    reviewWith(FilteredUploadReviewChoice.Replace);

    const ids = await fileUploadHandler({ files: [file('edit.jpg')], albumId });

    expect(sdkMock.replaceAssetFile).toHaveBeenCalledWith(expect.objectContaining({ id: 'match' }));
    expect(uploadRequest).not.toHaveBeenCalled();
    expect(addToAlbums).not.toHaveBeenCalled();
    expect(ids).toEqual(['match']);
  });

  it('review: replace is ignored when the match cannot be replaced', async () => {
    sdkMock.classifyAssetUpload.mockResolvedValue(
      classify({ classification: AssetUploadClassification.Edited, assetId: 'match', canReplace: false }),
    );
    reviewWith(FilteredUploadReviewChoice.Replace);

    await fileUploadHandler({ files: [file('edit.jpg')], albumId });

    expect(sdkMock.replaceAssetFile).not.toHaveBeenCalled();
  });

  it('review: cancel drops the item silently', async () => {
    sdkMock.classifyAssetUpload.mockResolvedValue(
      classify({ classification: AssetUploadClassification.Edited, assetId: 'match', canReplace: true }),
    );
    reviewWith(FilteredUploadReviewChoice.Cancel);

    const ids = await fileUploadHandler({ files: [file('edit.jpg')], albumId });

    expect(uploadRequest).not.toHaveBeenCalled();
    expect(sdkMock.replaceAssetFile).not.toHaveBeenCalled();
    expect(addToAlbums).not.toHaveBeenCalled();
    expect(warning).not.toHaveBeenCalled();
    expect(ids).toEqual([]);
  });

  it('closing the review modal cancels everything silently', async () => {
    sdkMock.classifyAssetUpload.mockResolvedValue(
      classify({ classification: AssetUploadClassification.LargerOther, assetId: 'match', canReplace: true }),
    );

    await fileUploadHandler({ files: [file('edit.jpg')], albumId });

    expect(uploadRequest).not.toHaveBeenCalled();
    expect(warning).not.toHaveBeenCalled();
    expect(get(uploadAssetsStore)).toEqual([]);
  });

  it('attaches a live photo clip to its still instead of adding it to the album', async () => {
    sdkMock.classifyAssetUpload.mockImplementation(({ assetUploadClassifyDto }) =>
      Promise.resolve(
        assetUploadClassifyDto.filename === 'live.jpg'
          ? classify({
              classification: AssetUploadClassification.Exact,
              assetId: 'still',
              isOwner: true,
              livePhotoMotionMissing: true,
            })
          : classify({ livePhotoStillAssetId: 'still' }),
      ),
    );

    await fileUploadHandler({ files: [file('live.jpg'), file('live.mov')], albumId });

    expect(uploadRequest).toHaveBeenCalledTimes(1);
    expect(addToAlbums).not.toHaveBeenCalled();
    expect(sdkMock.updateAsset).toHaveBeenCalledWith({
      id: 'still',
      updateAssetDto: { livePhotoVideoId: 'new-asset' },
    });
    const { description } = warning.mock.calls[0][0] as { description: string };
    expect(description).toContain('Attached 1 live photo clip');
    expect(description).not.toContain('Live photo clip missing');
  });

  it('notes a still whose motion clip is missing', async () => {
    sdkMock.classifyAssetUpload.mockResolvedValue(
      classify({ classification: AssetUploadClassification.Exact, assetId: 'still', livePhotoMotionMissing: true }),
    );

    await fileUploadHandler({ files: [file('live.jpg')], albumId });

    const { description } = warning.mock.calls[0][0] as { description: string };
    expect(description).toContain('Live photo clip missing in the library for live.jpg');
  });

  it('marks the item as an error and does not upload when classification fails', async () => {
    sdkMock.classifyAssetUpload.mockRejectedValue(new Error('boom'));

    await fileUploadHandler({ files: [file('a.jpg')], albumId });

    expect(uploadRequest).not.toHaveBeenCalled();
    expect(addToAlbums).not.toHaveBeenCalled();
    expect(get(uploadAssetsStore)[0].state).toBe(UploadState.ERROR);
  });
});
