import { AssetTypeEnum, getSequenceNeighbours, type SequenceNeighboursResponseDto } from '@immich/sdk';
import { toastManager } from '@immich/ui';
import { fireEvent, waitFor } from '@testing-library/svelte';
import { getAnimateMock } from '$lib/__mocks__/animate.mock';
import { getResizeObserverMock } from '$lib/__mocks__/resize-observer.mock';
import { authManager } from '$lib/managers/auth-manager.svelte';
import { navigate } from '$lib/utils/navigation';
import { SEQUENCE_LOOKUP_DELAY_MS } from '$lib/utils/sequence-navigation.svelte';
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
  return { ...sdk, getSequenceNeighbours: vi.fn() };
});

const settle = () => new Promise((resolve) => setTimeout(resolve, SEQUENCE_LOOKUP_DELAY_MS + 100));

const deferred = () => {
  let resolve!: (value: SequenceNeighboursResponseDto) => void;
  const promise = new Promise<SequenceNeighboursResponseDto>((r) => (resolve = r));
  return { promise, resolve };
};

describe('AssetViewer sequence navigation (fork)', () => {
  const image = { type: AssetTypeEnum.Image, livePhotoVideoId: null, hasMetadata: false, stack: null };
  const current = assetFactory.build(image);
  const other = assetFactory.build(image);
  // main Photos timeline is newest first: the result-set "next" (right) is OLDER than current
  const resultNext = assetFactory.build(image);
  const resultPrevious = assetFactory.build(image);
  const timelineLater = assetFactory.build(image);
  const timelineEarlier = assetFactory.build(image);
  const stepped = { current, nextAsset: resultNext, previousAsset: resultPrevious };

  beforeAll(() => {
    Element.prototype.animate = getAnimateMock();
    vi.stubGlobal('ResizeObserver', getResizeObserverMock());
  });

  beforeEach(() => {
    authManager.setUser(userAdminFactory.build({ id: current.ownerId }));
    authManager.setPreferences(preferencesFactory.build({ cast: { gCastEnabled: false } }));
    vi.mocked(getSequenceNeighbours).mockResolvedValue({ previous: timelineEarlier.id, next: timelineLater.id });
    vi.spyOn(toastManager, 'info');
  });

  afterEach(() => {
    authManager.reset();
    vi.clearAllMocks();
  });

  it('CRITICAL: plain click, ArrowRight and d go to the result-set next asset', async () => {
    const { getByLabelText } = renderWithTooltips(AssetViewer, { cursor: stepped, sequenceNavigation: true });

    for (const act of [
      () => fireEvent.click(getByLabelText('view_next_asset')),
      () => fireEvent.keyDown(document, { key: 'ArrowRight' }),
      () => fireEvent.keyDown(document, { key: 'd' }),
    ]) {
      vi.mocked(navigate).mockClear();
      await act();
      await waitFor(() => expect(navigate).toHaveBeenCalledWith({ targetRoute: 'current', assetId: resultNext.id }));
      expect(navigate).toHaveBeenCalledOnce();
    }
    expect(getSequenceNeighbours).not.toHaveBeenCalled();
  });

  it('CRITICAL: plain click, ArrowLeft and a go to the result-set previous asset', async () => {
    const { getByLabelText } = renderWithTooltips(AssetViewer, { cursor: stepped, sequenceNavigation: true });

    for (const act of [
      () => fireEvent.click(getByLabelText('view_previous_asset')),
      () => fireEvent.keyDown(document, { key: 'ArrowLeft' }),
      () => fireEvent.keyDown(document, { key: 'a' }),
    ]) {
      vi.mocked(navigate).mockClear();
      await act();
      await waitFor(() =>
        expect(navigate).toHaveBeenCalledWith({ targetRoute: 'current', assetId: resultPrevious.id }),
      );
      expect(navigate).toHaveBeenCalledOnce();
    }
    expect(getSequenceNeighbours).not.toHaveBeenCalled();
  });

  it('CRITICAL: plain navigation is not blocked while a Command-click lookup is pending', async () => {
    const lookup = deferred();
    vi.mocked(getSequenceNeighbours).mockReturnValue(lookup.promise);
    const { getByLabelText } = renderWithTooltips(AssetViewer, { cursor: stepped, sequenceNavigation: true });

    await fireEvent.click(getByLabelText('view_next_asset'), { metaKey: true });
    await fireEvent.keyDown(document, { key: 'ArrowLeft' });

    await waitFor(() => expect(navigate).toHaveBeenCalledWith({ targetRoute: 'current', assetId: resultPrevious.id }));
  });

  it('main timeline (newest first): Command-click › goes LATER in time and ‹ earlier, not the view order', async () => {
    const { getByLabelText } = renderWithTooltips(AssetViewer, { cursor: stepped, sequenceNavigation: true });

    await fireEvent.click(getByLabelText('view_next_asset'), { metaKey: true });
    await waitFor(() => expect(navigate).toHaveBeenCalledWith({ targetRoute: 'current', assetId: timelineLater.id }));
    expect(getSequenceNeighbours).toHaveBeenCalledWith({ id: current.id }, expect.anything());

    vi.mocked(navigate).mockClear();
    await fireEvent.click(getByLabelText('view_previous_asset'), { metaKey: true });
    await waitFor(() => expect(navigate).toHaveBeenCalledWith({ targetRoute: 'current', assetId: timelineEarlier.id }));
    expect(navigate).not.toHaveBeenCalledWith({ targetRoute: 'current', assetId: resultPrevious.id });
    expect(getSequenceNeighbours).toHaveBeenCalledOnce();
  });

  it('Ctrl-click on next keeps result-set navigation', async () => {
    const { getByLabelText } = renderWithTooltips(AssetViewer, { cursor: stepped, sequenceNavigation: true });

    await fireEvent.click(getByLabelText('view_next_asset'), { ctrlKey: true });

    await waitFor(() => expect(navigate).toHaveBeenCalledWith({ targetRoute: 'current', assetId: resultNext.id }));
    expect(getSequenceNeighbours).not.toHaveBeenCalled();
  });

  it('at the end of the result set shows a dimmed, aria-disabled next button that only Command-click uses', async () => {
    const { findByLabelText, queryByLabelText } = renderWithTooltips(AssetViewer, {
      cursor: { current, previousAsset: resultPrevious },
      sequenceNavigation: true,
    });

    const next = await findByLabelText('sequence_nav_next_hint', undefined, { timeout: 2000 });
    expect(queryByLabelText('view_next_asset')).toBeNull();
    expect(next.classList.contains('opacity-60')).toBe(true);
    expect(next.getAttribute('aria-disabled')).toBe('true');

    await fireEvent.keyDown(document, { key: 'ArrowRight' });
    await fireEvent.click(next);
    expect(navigate).not.toHaveBeenCalled();

    await fireEvent.click(next, { metaKey: true });
    await waitFor(() => expect(navigate).toHaveBeenCalledWith({ targetRoute: 'current', assetId: timelineLater.id }));
    expect(getSequenceNeighbours).toHaveBeenCalledOnce();
  });

  it('an empty cursor filled within 50ms sends no lookup', async () => {
    const { rerender } = renderWithTooltips(AssetViewer, { cursor: { current }, sequenceNavigation: true });
    await new Promise((resolve) => setTimeout(resolve, 50));
    // renderWithTooltips wraps the viewer, so its props live under componentProps
    await rerender({ componentProps: { cursor: stepped, sequenceNavigation: true } } as never);

    await settle();
    expect(getSequenceNeighbours).not.toHaveBeenCalled();
  });

  it('race: navigating away before the edge lookup resolves leaves no stale sequence button', async () => {
    const lookup = deferred();
    vi.mocked(getSequenceNeighbours).mockReturnValueOnce(lookup.promise);
    const { rerender, queryByLabelText } = renderWithTooltips(AssetViewer, {
      cursor: { current, previousAsset: resultPrevious },
      sequenceNavigation: true,
    });
    await settle();
    expect(getSequenceNeighbours).toHaveBeenCalledWith({ id: current.id }, expect.anything());

    await rerender({
      componentProps: { cursor: { current: other, previousAsset: resultPrevious }, sequenceNavigation: true },
    } as never);
    lookup.resolve({ next: timelineLater.id });
    await new Promise((resolve) => setTimeout(resolve, 20));

    expect(queryByLabelText('sequence_nav_next_hint')).toBeNull();
    expect(queryByLabelText('view_next_asset')).toBeNull();
  });

  it('closing the viewer aborts the in-flight lookup', async () => {
    vi.mocked(getSequenceNeighbours).mockReturnValue(deferred().promise);
    const { unmount } = renderWithTooltips(AssetViewer, {
      cursor: { current, previousAsset: resultPrevious },
      sequenceNavigation: true,
    });
    await settle();
    const [, options] = vi.mocked(getSequenceNeighbours).mock.calls[0];
    expect(options?.signal?.aborted).toBe(false);

    unmount();
    expect(options?.signal?.aborted).toBe(true);
  });

  it('without sequenceNavigation nothing changes at the result-set edge', async () => {
    const { queryByLabelText } = renderWithTooltips(AssetViewer, {
      cursor: { current, previousAsset: resultPrevious },
    });

    await settle();
    expect(queryByLabelText('view_next_asset')).toBeNull();
    expect(queryByLabelText('sequence_nav_next_hint')).toBeNull();
    expect(getSequenceNeighbours).not.toHaveBeenCalled();
  });

  it('shows a toast and stays put when there is no sequence neighbour', async () => {
    vi.mocked(getSequenceNeighbours).mockResolvedValue({});
    const { getByLabelText } = renderWithTooltips(AssetViewer, { cursor: stepped, sequenceNavigation: true });

    await fireEvent.click(getByLabelText('view_next_asset'), { metaKey: true });
    await waitFor(() => expect(toastManager.info).toHaveBeenCalledWith('sequence_nav_no_next'));
    expect(navigate).not.toHaveBeenCalled();
  });
});
