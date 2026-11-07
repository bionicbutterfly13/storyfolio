import { AssetOrder } from '@immich/sdk';
import { flushSync } from 'svelte';
import {
  DEFAULT_VIEWER_ARROW_MODE,
  orientNeighbours,
  parseViewerArrowMode,
  shouldSwapArrows,
  VIEWER_ARROW_MODE_STORAGE_KEY,
  ViewerArrowMode,
  ViewerArrowModeManager,
} from '$lib/managers/viewer-arrow-mode-manager.svelte';
import { SlideshowState, slideshowStore } from '$lib/stores/slideshow.store';
import { getResultsDateOrder } from '$lib/utils/search-request';

describe('ViewerArrowModeManager (fork: chrono arrows)', () => {
  beforeEach(() => localStorage.clear());

  it('defaults to By date', () => {
    expect(DEFAULT_VIEWER_ARROW_MODE).toBe(ViewerArrowMode.ByDate);
    expect(new ViewerArrowModeManager().mode).toBe(ViewerArrowMode.ByDate);
  });

  it('honours a persisted Follow grid order choice', () => {
    localStorage.setItem(VIEWER_ARROW_MODE_STORAGE_KEY, ViewerArrowMode.GridOrder);
    expect(new ViewerArrowModeManager().mode).toBe(ViewerArrowMode.GridOrder);
  });

  it.each(['', 'grid', 'BY-DATE', '{}', 'null'])('falls back to By date for invalid stored value %j', (value) => {
    localStorage.setItem(VIEWER_ARROW_MODE_STORAGE_KEY, value);
    expect(new ViewerArrowModeManager().mode).toBe(ViewerArrowMode.ByDate);
  });

  it('parseViewerArrowMode rejects non-mode values', () => {
    expect(parseViewerArrowMode(null)).toBe(ViewerArrowMode.ByDate);
    expect(parseViewerArrowMode(undefined)).toBe(ViewerArrowMode.ByDate);
    expect(parseViewerArrowMode(ViewerArrowMode.GridOrder)).toBe(ViewerArrowMode.GridOrder);
  });

  it('toggles between the two modes and persists the choice', () => {
    const sut = new ViewerArrowModeManager();
    sut.toggle();
    expect(sut.mode).toBe(ViewerArrowMode.GridOrder);
    expect(localStorage.getItem(VIEWER_ARROW_MODE_STORAGE_KEY)).toBe(ViewerArrowMode.GridOrder);
    expect(new ViewerArrowModeManager().mode).toBe(ViewerArrowMode.GridOrder);
    sut.toggle();
    expect(sut.mode).toBe(ViewerArrowMode.ByDate);
    expect(new ViewerArrowModeManager().mode).toBe(ViewerArrowMode.ByDate);
  });

  it('keeps working when storage throws', () => {
    const spy = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('quota');
    });
    const sut = new ViewerArrowModeManager();
    sut.toggle();
    expect(sut.mode).toBe(ViewerArrowMode.GridOrder);
    spy.mockRestore();
  });

  it('swaps only newest-first lists in By date mode', () => {
    expect(shouldSwapArrows(AssetOrder.Desc, ViewerArrowMode.ByDate)).toBe(true);
    expect(shouldSwapArrows(AssetOrder.Asc, ViewerArrowMode.ByDate)).toBe(false);
    expect(shouldSwapArrows(undefined, ViewerArrowMode.ByDate)).toBe(false);
    expect(shouldSwapArrows(AssetOrder.Desc, ViewerArrowMode.GridOrder)).toBe(false);
    expect(shouldSwapArrows(AssetOrder.Asc, ViewerArrowMode.GridOrder)).toBe(false);
    expect(shouldSwapArrows(AssetOrder.Desc, ViewerArrowMode.ByDate, true)).toBe(false);
  });

  it('orientNeighbours swaps next and previous only when asked', () => {
    expect(orientNeighbours({ next: 'older', previous: 'newer' }, true)).toEqual({ next: 'newer', previous: 'older' });
    expect(orientNeighbours({ next: 'older', previous: 'newer' }, false)).toEqual({ next: 'older', previous: 'newer' });
  });

  it('slideshow keeps grid order', () => {
    const sut = new ViewerArrowModeManager();
    expect(sut.swapFor(AssetOrder.Desc)).toBe(true);
    slideshowStore.slideshowState.set(SlideshowState.PlaySlideshow);
    flushSync();
    expect(sut.swapFor(AssetOrder.Desc)).toBe(false);
    slideshowStore.slideshowState.set(SlideshowState.None);
    flushSync();
    expect(sut.swapFor(AssetOrder.Desc)).toBe(true);
  });

  describe('search results date order', () => {
    it.each([AssetOrder.Asc, AssetOrder.Desc])('text-match searches report the toggle order %s', (order) => {
      expect(getResultsDateOrder({ originalFileName: 'x' }, true, order)).toBe(order);
      expect(getResultsDateOrder({ allText: 'x' }, true, order)).toBe(order);
      expect(getResultsDateOrder({ query: 'x' }, false, order)).toBe(order);
    });

    it('relevance-ranked searches (smart, page text) have no date order', () => {
      expect(getResultsDateOrder({ query: 'x' }, true, AssetOrder.Desc)).toBeUndefined();
      expect(getResultsDateOrder({ queryAssetId: 'a' }, true, AssetOrder.Desc)).toBeUndefined();
      expect(getResultsDateOrder({ pageText: 'x' }, true, AssetOrder.Desc)).toBeUndefined();
      expect(getResultsDateOrder({ pageText: 'x' }, false, AssetOrder.Desc)).toBeUndefined();
    });
  });
});
