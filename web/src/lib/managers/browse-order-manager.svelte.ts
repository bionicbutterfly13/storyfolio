// fork: shared oldest/newest-first setting for the tag, person, favorites, archive and folder pages.
import { AssetOrder, type AssetResponseDto } from '@immich/sdk';

export const BROWSE_ORDER_STORAGE_KEY = 'browse-asset-order';
export const DEFAULT_BROWSE_ORDER = AssetOrder.Asc;

export const parseBrowseOrder = (value: unknown): AssetOrder =>
  value === AssetOrder.Asc || value === AssetOrder.Desc ? value : DEFAULT_BROWSE_ORDER;

const readStoredOrder = (): AssetOrder => {
  try {
    return parseBrowseOrder(globalThis.localStorage?.getItem(BROWSE_ORDER_STORAGE_KEY));
  } catch {
    return DEFAULT_BROWSE_ORDER;
  }
};

/**
 * Folder assets arrive in the server's filename order (today's behaviour). Newest first keeps that order
 * untouched; oldest first sorts by capture date (localDateTime, as the timeline does), stable for ties.
 */
export const orderFolderAssets = <T extends Pick<AssetResponseDto, 'localDateTime'>>(
  assets: T[],
  order: AssetOrder,
): T[] => {
  if (order !== AssetOrder.Asc) {
    return assets;
  }
  const time = (asset: T) => {
    const value = Date.parse(asset.localDateTime);
    return Number.isNaN(value) ? Infinity : value;
  };
  return assets
    .map((asset, index) => ({ asset, index, time: time(asset) }))
    .sort((a, b) => (a.time === b.time ? a.index - b.index : a.time < b.time ? -1 : 1))
    .map(({ asset }) => asset);
};

export class BrowseOrderManager {
  #order = $state<AssetOrder>(readStoredOrder());

  get order() {
    return this.#order;
  }

  set order(value: AssetOrder) {
    this.#order = parseBrowseOrder(value);
    try {
      globalThis.localStorage?.setItem(BROWSE_ORDER_STORAGE_KEY, this.#order);
    } catch {
      // storage unavailable: keep the in-memory choice
    }
  }

  toggle() {
    this.order = this.#order === AssetOrder.Asc ? AssetOrder.Desc : AssetOrder.Asc;
  }

  reload() {
    this.#order = readStoredOrder();
  }
}

export const browseOrderManager = new BrowseOrderManager();
