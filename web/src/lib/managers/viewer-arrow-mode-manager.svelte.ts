// fork: chronological viewer arrows. "By date" (default): ‹ / ArrowLeft / previous always goes to an EARLIER date and
// › / ArrowRight / next to a LATER date, whatever the grid order. "Follow grid order" keeps upstream behaviour (arrows
// step through the grid position). In a slideshow the manual ‹ / › follow the arrows too; the automatic advance keeps
// grid order (see gridDirection).
import { AssetOrder } from '@immich/sdk';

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
 * swapped, and only in "By date" mode. `order` undefined means the list has no date direction (relevance-ranked
 * search, filename-ordered folder): grid order is kept.
 */
export const shouldSwapArrows = (order: AssetOrder | undefined, mode: ViewerArrowMode): boolean =>
  mode === ViewerArrowMode.ByDate && order === AssetOrder.Desc;

/** Orient grid neighbours (`next` = following grid position) to the arrows: returns what › and ‹ should open. */
export const orientNeighbours = <T>(grid: { next: T; previous: T }, swap: boolean): { next: T; previous: T } =>
  swap ? { next: grid.previous, previous: grid.next } : grid;

export type ArrowDirection = 'next' | 'previous';

/** Automatic advance (slideshow timer, video end) keeps grid order: undo the swap of the oriented arrows. */
export const gridDirection = (direction: ArrowDirection, swapped: boolean | undefined): ArrowDirection =>
  swapped ? (direction === 'next' ? 'previous' : 'next') : direction;

/**
 * Oriented directions to try, in order, when the viewed asset is removed (trash, delete, archive, visibility, restore,
 * remove from album). Upstream opens the next grid position, else the previous one; that is kept whenever the arrows
 * follow the grid. When they are swapped (By date on a newest-first list) the viewer keeps going the way the user was
 * going: the oriented neighbour in `lastDirection` first; opened from the grid (no direction), the next grid position.
 */
export const removalOrder = (swap: boolean, lastDirection: ArrowDirection | undefined): ArrowDirection[] => {
  if (swap && lastDirection !== 'next') {
    return ['previous', 'next'];
  }
  return ['next', 'previous'];
};

/** The neighbour to open after a removal (see removalOrder), with the oriented direction it lies in. */
export const pickRemovalTarget = <T>(
  cursor: { nextAsset?: T; previousAsset?: T },
  swap: boolean,
  lastDirection: ArrowDirection | undefined,
): { asset: T; direction: ArrowDirection } | undefined => {
  for (const direction of removalOrder(swap, lastDirection)) {
    const asset = direction === 'next' ? cursor.nextAsset : cursor.previousAsset;
    if (asset) {
      return { asset, direction };
    }
  }
};

type IdCursor = { current?: { id: string }; nextAsset?: { id: string }; previousAsset?: { id: string } };

/** Remembers which oriented neighbour (› next / ‹ previous) the viewer last moved to; undefined = opened from the grid. */
export class ArrowDirectionTracker {
  #seen: { current?: string; next?: string; previous?: string } = {};
  #expected: { id: string; direction: ArrowDirection } | undefined;
  last: ArrowDirection | undefined;

  /** The viewer is about to open `id`, which lies in `direction` (used for removals: the list changes meanwhile). */
  expect(id: string, direction: ArrowDirection) {
    this.#expected = { id, direction };
  }

  /** Call with every oriented cursor. */
  observe(cursor: IdCursor) {
    const id = cursor.current?.id;
    if (id !== this.#seen.current) {
      if (id && this.#expected?.id === id) {
        this.last = this.#expected.direction;
      } else if (id && id === this.#seen.next) {
        this.last = 'next';
      } else if (id && id === this.#seen.previous) {
        this.last = 'previous';
      } else {
        this.last = undefined;
      }
      this.#expected = undefined;
    }
    this.#seen = { current: id, next: cursor.nextAsset?.id, previous: cursor.previousAsset?.id };
  }
}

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

  /** Reactive: re-evaluates when the mode changes. */
  swapFor(order: AssetOrder | undefined) {
    return shouldSwapArrows(order, this.#mode);
  }
}

export const viewerArrowModeManager = new ViewerArrowModeManager();
