import { AssetTypeEnum, searchAssets, type SearchResponseDto } from '@immich/sdk';
import { fireEvent, waitFor } from '@testing-library/svelte';
import { getAnimateMock } from '$lib/__mocks__/animate.mock';
import { getResizeObserverMock } from '$lib/__mocks__/resize-observer.mock';
import { authManager } from '$lib/managers/auth-manager.svelte';
import { navigate } from '$lib/utils/navigation';
import { renderWithTooltips } from '$tests/helpers';
import { assetFactory } from '@test-data/factories/asset-factory';
import { preferencesFactory } from '@test-data/factories/preferences-factory';
import { userAdminFactory } from '@test-data/factories/user-factory';
import AssetViewer from './AssetViewer.svelte';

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
  return { ...sdk, searchAssets: vi.fn() };
});

const T = '2024-05-01T10:00:00.000Z';

describe('AssetViewer sequence navigation (fork)', () => {
  const image = { type: AssetTypeEnum.Image, livePhotoVideoId: null, hasMetadata: false, stack: null };
  const current = assetFactory.build({ ...image, fileCreatedAt: T });
  const resultNext = assetFactory.build(image);
  const resultPrevious = assetFactory.build(image);
  const timelineNext = assetFactory.build({ ...image, fileCreatedAt: '2024-05-01T10:00:09.000Z' });

  beforeAll(() => {
    Element.prototype.animate = getAnimateMock();
    vi.stubGlobal('ResizeObserver', getResizeObserverMock());
  });

  beforeEach(() => {
    authManager.setUser(userAdminFactory.build({ id: current.ownerId }));
    authManager.setPreferences(preferencesFactory.build({ cast: { gCastEnabled: false } }));
    vi.mocked(searchAssets).mockResolvedValue({
      assets: { items: [current, timelineNext], nextCursor: null },
    } as unknown as SearchResponseDto);
  });

  afterEach(() => {
    authManager.reset();
    vi.clearAllMocks();
  });

  it('CRITICAL: plain click and plain ArrowRight go to the result-set next asset', async () => {
    const { getByLabelText } = renderWithTooltips(AssetViewer, {
      cursor: { current, nextAsset: resultNext, previousAsset: resultPrevious },
      sequenceNavigation: true,
    });

    await fireEvent.click(getByLabelText('view_next_asset'));
    await waitFor(() => expect(navigate).toHaveBeenCalledWith({ targetRoute: 'current', assetId: resultNext.id }));

    vi.mocked(navigate).mockClear();
    await fireEvent.keyDown(document, { key: 'ArrowRight' });
    await waitFor(() => expect(navigate).toHaveBeenCalledWith({ targetRoute: 'current', assetId: resultNext.id }));
    expect(searchAssets).not.toHaveBeenCalled();
  });

  it('Command-click on next goes to the timeline-sequence neighbour', async () => {
    const { getByLabelText } = renderWithTooltips(AssetViewer, {
      cursor: { current, nextAsset: resultNext, previousAsset: resultPrevious },
      sequenceNavigation: true,
    });

    await fireEvent.click(getByLabelText('view_next_asset'), { metaKey: true });

    await waitFor(() => expect(navigate).toHaveBeenCalledWith({ targetRoute: 'current', assetId: timelineNext.id }));
    expect(navigate).not.toHaveBeenCalledWith({ targetRoute: 'current', assetId: resultNext.id });
  });

  it('Ctrl-click on next keeps result-set navigation', async () => {
    const { getByLabelText } = renderWithTooltips(AssetViewer, {
      cursor: { current, nextAsset: resultNext, previousAsset: resultPrevious },
      sequenceNavigation: true,
    });

    await fireEvent.click(getByLabelText('view_next_asset'), { ctrlKey: true });

    await waitFor(() => expect(navigate).toHaveBeenCalledWith({ targetRoute: 'current', assetId: resultNext.id }));
    expect(searchAssets).not.toHaveBeenCalled();
  });

  it('at the end of the result set shows a dimmed next button that only Command-click uses', async () => {
    const { findByLabelText } = renderWithTooltips(AssetViewer, {
      cursor: { current, previousAsset: resultPrevious },
      sequenceNavigation: true,
    });

    const next = await findByLabelText('view_next_asset');
    expect(next.classList.contains('opacity-40')).toBe(true);

    await fireEvent.keyDown(document, { key: 'ArrowRight' });
    await fireEvent.click(next);
    expect(navigate).not.toHaveBeenCalled();

    await fireEvent.click(next, { metaKey: true });
    await waitFor(() => expect(navigate).toHaveBeenCalledWith({ targetRoute: 'current', assetId: timelineNext.id }));
  });

  it('without sequenceNavigation nothing changes at the result-set edge', async () => {
    const { queryByLabelText } = renderWithTooltips(AssetViewer, {
      cursor: { current, previousAsset: resultPrevious },
    });

    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(queryByLabelText('view_next_asset')).toBeNull();
    expect(searchAssets).not.toHaveBeenCalled();
  });

  it('does nothing when there is no sequence neighbour', async () => {
    vi.mocked(searchAssets).mockResolvedValue({
      assets: { items: [current], nextCursor: null },
    } as unknown as SearchResponseDto);
    const { getByLabelText } = renderWithTooltips(AssetViewer, {
      cursor: { current, nextAsset: resultNext, previousAsset: resultPrevious },
      sequenceNavigation: true,
    });

    await fireEvent.click(getByLabelText('view_next_asset'), { metaKey: true });
    await waitFor(() => expect(searchAssets).toHaveBeenCalled());
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(navigate).not.toHaveBeenCalled();
  });
});
