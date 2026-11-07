// fork: journal filter - neighbour helpers for an asset the filter hid.
import { AssetOrder } from '@immich/sdk';
import { compareDated, listNeighboursByDate, listNeighboursByPosition } from './journal-filter-neighbours';

const at = (id: string, localDateTime: string, fileCreatedAt = localDateTime, originalFileName?: string) => ({
  id,
  localDateTime,
  fileCreatedAt,
  originalFileName,
});

describe('compareDated (the timeline order: day, fileCreatedAt, file name)', () => {
  it('the local day decides first, then fileCreatedAt', () => {
    // same day: the later local time but earlier capture time comes first
    const a = at('a', '2024-01-05T22:00:00.000Z', '2024-01-05T08:00:00.000Z');
    const b = at('b', '2024-01-05T09:00:00.000Z', '2024-01-05T09:00:00.000Z');
    expect(compareDated(a, b)).toBeLessThan(0);
    // another day wins over capture time
    const c = at('c', '2024-01-04T23:00:00.000Z', '2024-01-06T00:00:00.000Z');
    expect(compareDated(c, b)).toBeLessThan(0);
  });

  it('ties break on the file name when both are known', () => {
    const t = '2024-01-05T10:00:00.000Z';
    expect(compareDated(at('a', t, t, 'IMG_2.jpg'), at('b', t, t, 'IMG_1.jpg'))).toBeGreaterThan(0);
    expect(compareDated(at('a', t, t, 'IMG_1.jpg'), at('b', t, t, 'IMG_2.jpg'))).toBeLessThan(0);
    expect(compareDated(at('a', t, t), at('b', t, t, 'IMG_1.jpg'))).toBe(0);
  });

  it('listNeighboursByDate places a same-time asset by its file name', () => {
    const t = '2024-01-05T10:00:00.000Z';
    const list = [at('p1', t, t, 'p1.jpg'), at('p3', t, t, 'p3.jpg')];
    const { next, previous } = listNeighboursByDate(list, at('p2', t, t, 'p2.jpg'), AssetOrder.Asc);
    expect([previous?.id, next?.id]).toEqual(['p1', 'p3']);
  });
});

describe('listNeighboursByPosition', () => {
  const list = [{ id: 'a' }, { id: 'c' }, { id: 'e' }];

  it('the next still-listed entry after the old spot, and the one before it', () => {
    expect(listNeighboursByPosition(['a', 'b', 'c', 'd', 'e'], 1, list)).toEqual({
      next: { id: 'c' },
      previous: { id: 'a' },
    });
    expect(listNeighboursByPosition(['a', 'b', 'x', 'c'], 1, list)).toEqual({
      next: { id: 'c' },
      previous: { id: 'a' },
    });
  });

  it('at the end of the old list: the last still-listed entry before it', () => {
    expect(listNeighboursByPosition(['c', 'e', 'z'], 2, list)).toEqual({ previous: { id: 'e' }, next: undefined });
  });

  it('at the start: the first still-listed entry', () => {
    expect(listNeighboursByPosition(['z', 'a'], 0, list)).toEqual({ next: { id: 'a' }, previous: undefined });
  });

  it('nothing in common: undefined (the caller falls back to dates)', () => {
    expect(listNeighboursByPosition(['x', 'y', 'z'], 1, list)).toBeUndefined();
  });
});
