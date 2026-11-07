// fork: journal filter - in a gallery (search results, folders) an asset hidden by the filter stays open, and the
// arrows go to the nearest listed asset by date.
import { AssetOrder, AssetTypeEnum } from '@immich/sdk';
import { fireEvent, waitFor } from '@testing-library/svelte';
import { getAnimateMock } from '$lib/__mocks__/animate.mock';
import { getResizeObserverMock } from '$lib/__mocks__/resize-observer.mock';
import { AssetMultiSelectManager } from '$lib/managers/asset-multi-select-manager.svelte';
import { assetViewerManager } from '$lib/managers/asset-viewer-manager.svelte';
import { authManager } from '$lib/managers/auth-manager.svelte';
import { JournalFilter, journalFilterManager } from '$lib/managers/journal-filter-manager.svelte';
import { viewerArrowModeManager } from '$lib/managers/viewer-arrow-mode-manager.svelte';
import { navigate } from '$lib/utils/navigation';
import { renderWithTooltips } from '$tests/helpers';
import { assetFactory } from '@test-data/factories/asset-factory';
import { preferencesFactory } from '@test-data/factories/preferences-factory';
import { userAdminFactory } from '@test-data/factories/user-factory';
import GalleryViewer from './GalleryViewer.svelte';

vi.mock('$lib/managers/feature-flags-manager.svelte', () => ({
  featureFlagsManager: {
    init: vi.fn(),
    loadFeatureFlags: vi.fn(),
    value: { smartSearch: true, trash: true },
  } as never,
}));
vi.mock('$lib/stores/ocr.svelte', () => ({
  ocrManager: { clear: vi.fn(), getAssetOcr: vi.fn(), hasOcrData: false, showOverlay: false },
}));
vi.mock('$lib/stores/face.svelte', () => ({
  faceManager: { clear: vi.fn(), getAssetFaces: vi.fn(), data: [] },
}));
vi.mock('$lib/utils/navigation', async () => {
  const actual = await vi.importActual<typeof import('$lib/utils/navigation')>('$lib/utils/navigation');
  return { ...actual, navigate: vi.fn() };
});
vi.mock('@immich/sdk', async () => {
  const sdk = await vi.importActual<typeof import('@immich/sdk')>('@immich/sdk');
  return { ...sdk, getSequenceNeighbours: vi.fn().mockResolvedValue({}) };
});

// the filter applies on the search page (and nowhere it is not offered)
const location = vi.hoisted(() => ({ url: new URL('http://localhost/search') }));
vi.mock('$app/state', async () => {
  const actual = await vi.importActual<typeof import('$app/state')>('$app/state');
  return {
    ...actual,
    page: new Proxy(actual.page, {
      get: (target, key) => (key === 'url' ? location.url : Reflect.get(target, key)),
    }),
  };
});

vi.setConfig({ testTimeout: 60_000 });

describe('GalleryViewer journal filter (fork)', () => {
  const ownerId = '00000000-0000-4000-8000-000000000001';
  const at = (iso: string) =>
    assetFactory.build({
      type: AssetTypeEnum.Image,
      livePhotoVideoId: null,
      hasMetadata: false,
      stack: null,
      isTrashed: false,
      ownerId,
      localDateTime: iso,
      fileCreatedAt: iso,
    });
  const j1 = at('2019-06-01T00:00:00.000Z');
  const hiddenPhoto = at('2020-06-01T00:00:00.000Z');
  const j2 = at('2021-06-01T00:00:00.000Z');

  const press = async (key: string, expectedId: string) => {
    vi.mocked(navigate).mockClear();
    await fireEvent.keyDown(document, { key });
    await waitFor(() => expect(navigate).toHaveBeenCalledWith({ targetRoute: 'current', assetId: expectedId }));
    expect(navigate).toHaveBeenCalledOnce();
  };

  beforeAll(() => {
    Element.prototype.animate = getAnimateMock();
    vi.stubGlobal('ResizeObserver', getResizeObserverMock());
  });

  beforeEach(() => {
    localStorage.clear();
    viewerArrowModeManager.reload();
    journalFilterManager.reload();
    authManager.setUser(userAdminFactory.build({ id: ownerId }));
    authManager.setPreferences(preferencesFactory.build({ cast: { gCastEnabled: false } }));
  });

  afterEach(() => {
    journalFilterManager.filter = JournalFilter.All;
    assetViewerManager.showAssetViewer(false);
    authManager.reset();
    vi.clearAllMocks();
    vi.mocked(navigate).mockReset();
  });

  it.each([AssetOrder.Asc, AssetOrder.Desc])(
    'Journals only, %s results without the open photo: › goes to the later journal, ‹ to the earlier one',
    async (order) => {
      journalFilterManager.filter = JournalFilter.Only;
      assetViewerManager.setAsset(hiddenPhoto);
      assetViewerManager.showAssetViewer(true);
      const result = renderWithTooltips(GalleryViewer, {
        assets: order === AssetOrder.Asc ? [j1, j2] : [j2, j1],
        assetInteraction: new AssetMultiSelectManager(),
        viewport: { width: 1000, height: 800 },
        dateOrder: order,
      });
      await waitFor(() => expect(result.getByLabelText('view_next_asset')).toBeTruthy(), { timeout: 30_000 });
      await press('ArrowRight', j2.id);
      await press('ArrowLeft', j1.id);
    },
  );

  it('relevance-ranked results (no date order): arrows go to the listed neighbours of the spot it held', async () => {
    // ranked list (not by date): j2, the photo, j1; under Journals only the photo drops out
    assetViewerManager.setAsset(hiddenPhoto);
    assetViewerManager.showAssetViewer(true);
    const props = {
      assetInteraction: new AssetMultiSelectManager(),
      viewport: { width: 1000, height: 800 },
      dateOrder: undefined,
    };
    const result = renderWithTooltips(GalleryViewer, { ...props, assets: [j2, hiddenPhoto, j1] });
    await waitFor(() => expect(result.getByLabelText('view_next_asset')).toBeTruthy(), { timeout: 30_000 });

    journalFilterManager.filter = JournalFilter.Only;
    await result.rerender({ componentProps: { ...props, assets: [j2, j1] } } as never);
    await press('ArrowRight', j1.id);
    await press('ArrowLeft', j2.id);
  });

  it('no fallback where the filter does not apply (e.g. a shared link): the hidden asset has no arrows', async () => {
    location.url = new URL('http://localhost/share/key');
    try {
      journalFilterManager.filter = JournalFilter.Only;
      assetViewerManager.setAsset(hiddenPhoto);
      assetViewerManager.showAssetViewer(true);
      const result = renderWithTooltips(GalleryViewer, {
        assets: [j1, j2],
        assetInteraction: new AssetMultiSelectManager(),
        viewport: { width: 1000, height: 800 },
        dateOrder: AssetOrder.Asc,
      });
      await waitFor(() => expect(document.querySelector('#immich-asset-viewer')).toBeTruthy(), { timeout: 30_000 });
      await new Promise((resolve) => setTimeout(resolve, 500));
      expect(result.queryByLabelText('view_next_asset')).toBeNull();
    } finally {
      location.url = new URL('http://localhost/search');
    }
  });
});
