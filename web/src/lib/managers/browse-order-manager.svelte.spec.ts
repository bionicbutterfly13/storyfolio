import { AssetOrder } from '@immich/sdk';
import {
  BROWSE_ORDER_STORAGE_KEY,
  BrowseOrderManager,
  DEFAULT_BROWSE_ORDER,
  orderFolderAssets,
  parseBrowseOrder,
} from '$lib/managers/browse-order-manager.svelte';

describe('BrowseOrderManager', () => {
  beforeEach(() => localStorage.clear());

  it('defaults to oldest first', () => {
    expect(DEFAULT_BROWSE_ORDER).toBe(AssetOrder.Asc);
    expect(new BrowseOrderManager().order).toBe(AssetOrder.Asc);
  });

  it('honours a persisted newest-first choice', () => {
    localStorage.setItem(BROWSE_ORDER_STORAGE_KEY, AssetOrder.Desc);
    expect(new BrowseOrderManager().order).toBe(AssetOrder.Desc);
  });

  it('honours a persisted oldest-first choice', () => {
    localStorage.setItem(BROWSE_ORDER_STORAGE_KEY, AssetOrder.Asc);
    expect(new BrowseOrderManager().order).toBe(AssetOrder.Asc);
  });

  it.each(['', 'DESC', 'newest', '{}'])('falls back to oldest first for invalid stored value %j', (value) => {
    localStorage.setItem(BROWSE_ORDER_STORAGE_KEY, value);
    expect(new BrowseOrderManager().order).toBe(AssetOrder.Asc);
  });

  it('parseBrowseOrder rejects non-order values', () => {
    expect(parseBrowseOrder(null)).toBe(AssetOrder.Asc);
    expect(parseBrowseOrder(undefined)).toBe(AssetOrder.Asc);
    expect(parseBrowseOrder(AssetOrder.Desc)).toBe(AssetOrder.Desc);
  });

  it('toggles between the two orders and persists the choice', () => {
    const sut = new BrowseOrderManager();
    sut.toggle();
    expect(sut.order).toBe(AssetOrder.Desc);
    expect(localStorage.getItem(BROWSE_ORDER_STORAGE_KEY)).toBe(AssetOrder.Desc);
    expect(new BrowseOrderManager().order).toBe(AssetOrder.Desc);
    sut.toggle();
    expect(sut.order).toBe(AssetOrder.Asc);
    expect(localStorage.getItem(BROWSE_ORDER_STORAGE_KEY)).toBe(AssetOrder.Asc);
  });

  it('keeps working when storage throws', () => {
    const get = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('blocked');
    });
    const set = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('blocked');
    });
    const sut = new BrowseOrderManager();
    expect(sut.order).toBe(AssetOrder.Asc);
    sut.toggle();
    expect(sut.order).toBe(AssetOrder.Desc);
    get.mockRestore();
    set.mockRestore();
  });
});

describe('orderFolderAssets', () => {
  const assets = [
    { id: 'a.jpg', localDateTime: '2020-05-01T00:00:00.000Z' },
    { id: 'b.jpg', localDateTime: '2019-01-01T00:00:00.000Z' },
    { id: 'c.jpg', localDateTime: '2020-05-01T00:00:00.000Z' },
    { id: 'd.jpg', localDateTime: 'not-a-date' },
    { id: 'e.jpg', localDateTime: '2018-03-01T00:00:00.000Z' },
  ];

  it('oldest first sorts by capture date, stable for ties, unparseable dates last', () => {
    expect(orderFolderAssets(assets, AssetOrder.Asc).map(({ id }) => id)).toEqual([
      'e.jpg',
      'b.jpg',
      'a.jpg',
      'c.jpg',
      'd.jpg',
    ]);
  });

  it("newest first returns today's order untouched", () => {
    const result = orderFolderAssets(assets, AssetOrder.Desc);
    expect(result).toBe(assets);
    expect(result.map(({ id }) => id)).toEqual(['a.jpg', 'b.jpg', 'c.jpg', 'd.jpg', 'e.jpg']);
  });

  it('does not mutate the input', () => {
    const copy = [...assets];
    orderFolderAssets(assets, AssetOrder.Asc);
    expect(assets).toEqual(copy);
  });
});
