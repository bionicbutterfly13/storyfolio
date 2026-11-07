// fork: chronological viewer arrows. "By date" (default): ‹ / ArrowLeft / previous always goes to an EARLIER date and
// › / ArrowRight / next to a LATER date, whatever the grid order. "Follow grid order" keeps upstream behaviour (arrows
// step through the grid position). Slideshows always follow grid order (unchanged).
import { AssetOrder } from '@immich/sdk';
import { fromStore } from 'svelte/store';
import { SlideshowState, slideshowStore } from '$lib/stores/slideshow.store';

export enum ViewerArrowMode {
  ByDate = 'by-date',
  GridOrder = 'grid-order',
}

export const VIEWER_ARROW_MODE_STORAGE_KEY = 'viewer-arrow-mode';
export const DEFAULT_VIEWER_ARROW_MODE = ViewerArrowMode.ByDate;

export const parseViewerArrowMode = (value: unknown): ViewerArrowMode =>
  value === ViewerArrowMode.ByDate || value === ViewerArrowMode.GridOrder ? value : DEFAULT_VIEWER_ARROW_MODE;

const readStoredMode = (): ViewerArrowMode => {
  try {
    return parseViewerArrowMode(globalThis.localStorage?.getItem(VIEWER_ARROW_MODE_STORAGE_KEY));
  } catch {
    return DEFAULT_VIEWER_ARROW_MODE;
  }
};

/**
 * Whether the viewer must swap the grid's next/previous neighbours. Only a newest-first (descending date) list is
 * swapped, and only in "By date" mode outside a slideshow. `order` undefined means the list has no date direction
 * (relevance-ranked search, filename-ordered folder): grid order is kept.
 */
export const shouldSwapArrows = (
  order: AssetOrder | undefined,
  mode: ViewerArrowMode,
  slideshowPlaying = false,
): boolean => mode === ViewerArrowMode.ByDate && order === AssetOrder.Desc && !slideshowPlaying;

/** Orient grid neighbours (`next` = following grid position) to the arrows: returns what › and ‹ should open. */
export const orientNeighbours = <T>(grid: { next: T; previous: T }, swap: boolean): { next: T; previous: T } =>
  swap ? { next: grid.previous, previous: grid.next } : grid;

const slideshowState = fromStore(slideshowStore.slideshowState);

export class ViewerArrowModeManager {
  #mode = $state<ViewerArrowMode>(readStoredMode());

  get mode() {
    return this.#mode;
  }

  set mode(value: ViewerArrowMode) {
    this.#mode = parseViewerArrowMode(value);
    try {
      globalThis.localStorage?.setItem(VIEWER_ARROW_MODE_STORAGE_KEY, this.#mode);
    } catch {
      // storage unavailable: keep the in-memory choice
    }
  }

  toggle() {
    this.mode = this.#mode === ViewerArrowMode.ByDate ? ViewerArrowMode.GridOrder : ViewerArrowMode.ByDate;
  }

  reload() {
    this.#mode = readStoredMode();
  }

  /** Reactive: re-evaluates when the mode or the slideshow state changes. */
  swapFor(order: AssetOrder | undefined) {
    return shouldSwapArrows(order, this.#mode, slideshowState.current === SlideshowState.PlaySlideshow);
  }
}

export const viewerArrowModeManager = new ViewerArrowModeManager();
