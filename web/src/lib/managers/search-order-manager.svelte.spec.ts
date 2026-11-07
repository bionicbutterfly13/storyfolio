// fork: all text
import { AssetOrder } from '@immich/sdk';
import { searchOrderManager } from '$lib/managers/search-order-manager.svelte';

describe('searchOrderManager', () => {
  beforeEach(() => {
    localStorage.clear();
    searchOrderManager.reset();
  });

  it('defaults to oldest first', () => {
    expect(searchOrderManager.order).toBe(AssetOrder.Asc);
  });

  it('toggles to newest first and remembers it', () => {
    searchOrderManager.toggle();
    expect(searchOrderManager.order).toBe(AssetOrder.Desc);
    expect(localStorage.getItem('searchResultOrder')).toBe('desc');

    searchOrderManager.reset();
    expect(searchOrderManager.order).toBe(AssetOrder.Desc);

    searchOrderManager.toggle();
    expect(searchOrderManager.order).toBe(AssetOrder.Asc);
  });

  it('ignores an invalid stored order', () => {
    localStorage.setItem('searchResultOrder', 'sideways');
    searchOrderManager.reset();
    expect(searchOrderManager.order).toBe(AssetOrder.Asc);
  });
});
