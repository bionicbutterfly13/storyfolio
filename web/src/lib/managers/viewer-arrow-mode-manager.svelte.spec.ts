import { AssetOrder } from '@immich/sdk';
import { flushSync } from 'svelte';
import {
  ArrowDirectionTracker,
  DEFAULT_VIEWER_ARROW_MODE,
  gridDirection,
  orientNeighbours,
  parseViewerArrowMode,
  pickRemovalTarget,
  removalOrder,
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
  });

  it('orientNeighbours swaps next and previous only when asked', () => {
    expect(orientNeighbours({ next: 'older', previous: 'newer' }, true)).toEqual({ next: 'newer', previous: 'older' });
    expect(orientNeighbours({ next: 'older', previous: 'newer' }, false)).toEqual({ next: 'older', previous: 'newer' });
  });

  it('a slideshow keeps the arrows oriented; the automatic advance undoes the swap', () => {
    const sut = new ViewerArrowModeManager();
    slideshowStore.slideshowState.set(SlideshowState.PlaySlideshow);
    flushSync();
    expect(sut.swapFor(AssetOrder.Desc)).toBe(true);
    slideshowStore.slideshowState.set(SlideshowState.None);
    expect(gridDirection('next', true)).toBe('previous');
    expect(gridDirection('previous', true)).toBe('next');
    expect(gridDirection('next', false)).toBe('next');
    expect(gridDirection('previous', undefined)).toBe('previous');
  });

  describe('removal target', () => {
    const cursor = { nextAsset: 'oriented-next', previousAsset: 'oriented-previous' };

    it('follows the grid (upstream: next, else previous) when the arrows are not swapped', () => {
      for (const last of [undefined, 'next', 'previous'] as const) {
        expect(removalOrder(false, last)).toEqual(['next', 'previous']);
        expect(pickRemovalTarget(cursor, false, last)).toEqual({ asset: 'oriented-next', direction: 'next' });
      }
      expect(pickRemovalTarget({ previousAsset: 'p' }, false, undefined)).toEqual({
        asset: 'p',
        direction: 'previous',
      });
      expect(pickRemovalTarget({}, false, undefined)).toBeUndefined();
    });

    it('swapped: keeps the last direction, else the next grid position (= oriented previous)', () => {
      expect(pickRemovalTarget(cursor, true, undefined)).toEqual({ asset: 'oriented-previous', direction: 'previous' });
      expect(pickRemovalTarget(cursor, true, 'previous')).toEqual({
        asset: 'oriented-previous',
        direction: 'previous',
      });
      expect(pickRemovalTarget(cursor, true, 'next')).toEqual({ asset: 'oriented-next', direction: 'next' });
      expect(pickRemovalTarget({ nextAsset: 'n' }, true, 'previous')).toEqual({ asset: 'n', direction: 'next' });
    });
  });

  describe('ArrowDirectionTracker', () => {
    const at = (current: string, next?: string, previous?: string) => ({
      current: { id: current },
      nextAsset: next ? { id: next } : undefined,
      previousAsset: previous ? { id: previous } : undefined,
    });

    it('records the oriented neighbour the viewer moved to', () => {
      const sut = new ArrowDirectionTracker();
      sut.observe(at('b', 'c', 'a'));
      expect(sut.last).toBeUndefined();
      sut.observe(at('c'));
      expect(sut.last).toBe('next');
      sut.observe(at('c', 'd', 'b'));
      expect(sut.last).toBe('next');
      sut.observe(at('b', 'c', 'a'));
      expect(sut.last).toBe('previous');
      sut.observe(at('x', 'y', 'z'));
      expect(sut.last).toBeUndefined();
    });

    it('uses the expected direction for a removal even if the neighbours changed meanwhile', () => {
      const sut = new ArrowDirectionTracker();
      sut.observe(at('b', 'c', 'a'));
      sut.expect('c', 'next');
      sut.observe(at('b')); // list spliced: neighbours gone
      sut.observe(at('c', 'd'));
      expect(sut.last).toBe('next');
    });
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
