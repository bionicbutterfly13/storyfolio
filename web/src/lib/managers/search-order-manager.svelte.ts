// fork: all text - date order of text-match search results (oldest first by default)
import { AssetOrder } from '@immich/sdk';

const SEARCH_ORDER_STORAGE_KEY = 'searchResultOrder';

class SearchOrderManager {
  #order = $state<AssetOrder>(this.#stored());

  get order() {
    return this.#order;
  }

  setOrder(order: AssetOrder) {
    this.#order = order;
    localStorage.setItem(SEARCH_ORDER_STORAGE_KEY, order);
  }

  toggle() {
    this.setOrder(this.#order === AssetOrder.Asc ? AssetOrder.Desc : AssetOrder.Asc);
  }

  /** Re-read the stored choice (used by tests). */
  reset() {
    this.#order = this.#stored();
  }

  #stored(): AssetOrder {
    const stored = globalThis.localStorage?.getItem(SEARCH_ORDER_STORAGE_KEY);
    return stored === AssetOrder.Asc || stored === AssetOrder.Desc ? stored : AssetOrder.Asc;
  }
}

export const searchOrderManager = new SearchOrderManager();
