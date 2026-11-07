import { AssetOrder, AssetVisibility, searchAssets, SearchOrderField, type SearchResponseDto } from '@immich/sdk';
import { assetFactory } from '@test-data/factories/asset-factory';
import { getSequenceNeighbour, isSequenceClick } from './sequence-navigation';

vi.mock('@immich/sdk', async () => {
  const sdk = await vi.importActual<typeof import('@immich/sdk')>('@immich/sdk');
  return { ...sdk, searchAssets: vi.fn() };
});

const T = '2024-05-01T10:00:00.000Z';
const at = (id: string, fileCreatedAt: string) => assetFactory.build({ id, fileCreatedAt });
const page = (items: ReturnType<typeof at>[], nextCursor: string | null = null) =>
  ({ assets: { items, nextCursor } }) as unknown as SearchResponseDto;

const ID = {
  a: '00000000-0000-4000-8000-00000000000a',
  b: '00000000-0000-4000-8000-00000000000b',
  c: '00000000-0000-4000-8000-00000000000c',
  d: '00000000-0000-4000-8000-00000000000d',
};

describe('getSequenceNeighbour', () => {
  beforeEach(() => vi.mocked(searchAssets).mockReset());

  it('asks for later non-trashed timeline assets in ascending taken-at order for next', async () => {
    const current = at(ID.b, T);
    const later = at(ID.a, '2024-05-01T10:00:05.000Z');
    vi.mocked(searchAssets).mockResolvedValue(page([current, later]));

    await expect(getSequenceNeighbour(current, 'next')).resolves.toEqual(later);
    expect(searchAssets).toHaveBeenCalledWith({
      metadataSearchDto: {
        filter: { takenAt: { gte: T }, visibility: { eq: AssetVisibility.Timeline }, trashedAt: { eq: null } },
        orderBy: { field: SearchOrderField.FileCreatedAt, direction: AssetOrder.Asc },
        size: 25,
        cursor: undefined,
      },
    });
  });

  it('asks for earlier assets in descending order for previous, including the current millisecond', async () => {
    const current = at(ID.b, T);
    const earlier = at(ID.c, '2024-04-30T09:00:00.000Z');
    vi.mocked(searchAssets).mockResolvedValue(page([current, earlier]));

    await expect(getSequenceNeighbour(current, 'previous')).resolves.toEqual(earlier);
    expect(vi.mocked(searchAssets).mock.calls[0][0].metadataSearchDto).toMatchObject({
      filter: { takenAt: { lt: '2024-05-01T10:00:00.001Z' } },
      orderBy: { direction: AssetOrder.Desc },
    });
  });

  it('tie-breaks identical timestamps by the server order (id) without skipping or looping', async () => {
    // server order for equal fileCreatedAt is by id: a, b (current), c, then d later
    const [a, b, c, d] = [at(ID.a, T), at(ID.b, T), at(ID.c, T), at(ID.d, '2024-05-01T10:00:01.000Z')];
    vi.mocked(searchAssets).mockResolvedValue(page([a, b, c, d]));
    await expect(getSequenceNeighbour(b, 'next')).resolves.toEqual(c);

    vi.mocked(searchAssets).mockResolvedValue(page([c, d]));
    await expect(getSequenceNeighbour(c, 'next')).resolves.toEqual(d);

    // previous from c in descending order: c, b, a
    vi.mocked(searchAssets).mockResolvedValue(page([c, b, a]));
    await expect(getSequenceNeighbour(c, 'previous')).resolves.toEqual(b);
  });

  it('follows the cursor when the current asset or its neighbour is on a later page', async () => {
    const [a, b, c] = [at(ID.a, T), at(ID.b, T), at(ID.c, T)];
    vi.mocked(searchAssets)
      .mockResolvedValueOnce(page([a], 'p2'))
      .mockResolvedValueOnce(page([b], 'p3'))
      .mockResolvedValueOnce(page([c]));

    await expect(getSequenceNeighbour(b, 'next')).resolves.toEqual(c);
    expect(searchAssets).toHaveBeenCalledTimes(3);
    expect(vi.mocked(searchAssets).mock.calls[2][0].metadataSearchDto.cursor).toBe('p3');
  });

  it('returns nothing at the end of the library (no navigation)', async () => {
    const current = at(ID.b, T);
    vi.mocked(searchAssets).mockResolvedValue(page([current]));
    await expect(getSequenceNeighbour(current, 'next')).resolves.toBeUndefined();
  });

  it('returns nothing (and stops paging) when the asset is outside the timeline scope', async () => {
    const current = at(ID.b, T);
    vi.mocked(searchAssets).mockResolvedValue(page([at(ID.a, '2024-05-01T10:00:02.000Z')], 'more'));
    await expect(getSequenceNeighbour(current, 'next')).resolves.toBeUndefined();
    expect(searchAssets).toHaveBeenCalledTimes(1);
  });
});

describe('isSequenceClick', () => {
  it('is true only for Command (meta) clicks', () => {
    expect(isSequenceClick(new MouseEvent('click', { metaKey: true }))).toBe(true);
    expect(isSequenceClick(new MouseEvent('click', { ctrlKey: true }))).toBe(false);
    expect(isSequenceClick(new MouseEvent('click', { altKey: true }))).toBe(false);
    expect(isSequenceClick(new MouseEvent('click'))).toBe(false);
  });
});
