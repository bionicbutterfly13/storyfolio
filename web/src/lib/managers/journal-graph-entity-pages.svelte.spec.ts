// fork: journal graph - the pages of an entity view, by date, a page of results at a time (made-up data only)
import { AssetOrder, getJournalGraphEntityPages, type JournalGraphPagesResponseDto } from '@immich/sdk';
import { ENTITY_PAGE_SIZE, JournalGraphEntityPages } from '$lib/managers/journal-graph-entity-pages.svelte';
import { handleError } from '$lib/utils/handle-error';
import { assetFactory } from '@test-data/factories/asset-factory';

vi.mock('@immich/sdk', async () => {
  const sdk = await vi.importActual<typeof import('@immich/sdk')>('@immich/sdk');
  return { ...sdk, getJournalGraphEntityPages: vi.fn() };
});
vi.mock('$lib/utils/handle-error', () => ({ handleError: vi.fn() }));

const reply = (ids: string[], nextPage: string | null, total = 3): JournalGraphPagesResponseDto => ({
  assets: { items: ids.map((id) => assetFactory.build({ id })), nextPage },
  total,
});

const bodies = () => vi.mocked(getJournalGraphEntityPages).mock.calls.map(([call]) => call);

describe(JournalGraphEntityPages.name, () => {
  let sut: JournalGraphEntityPages;

  beforeEach(() => {
    vi.clearAllMocks();
    sut = new JournalGraphEntityPages(() => 'failed');
  });

  it('loads the pages by date with their text, then the next ones until there are none', async () => {
    vi.mocked(getJournalGraphEntityPages)
      .mockResolvedValueOnce(reply(['a', 'b'], '2'))
      .mockResolvedValueOnce(reply(['c'], null));
    await sut.reset({ id: 7, order: AssetOrder.Asc });
    expect(sut.assets.map(({ id }) => id)).toEqual(['a', 'b']);
    expect(sut.total).toBe(3);
    expect(sut.hasMore).toBe(true);
    await sut.loadMore();
    await sut.loadMore();
    expect(sut.assets.map(({ id }) => id)).toEqual(['a', 'b', 'c']);
    expect(sut.hasMore).toBe(false);
    expect(bodies()).toEqual([
      { id: 7, journalGraphEntityPagesDto: { page: 1, size: ENTITY_PAGE_SIZE, order: AssetOrder.Asc, withExif: true } },
      { id: 7, journalGraphEntityPagesDto: { page: 2, size: ENTITY_PAGE_SIZE, order: AssetOrder.Asc, withExif: true } },
    ]);
  });

  it('asks for the pages of both entities with `with`, newest first when asked', async () => {
    vi.mocked(getJournalGraphEntityPages).mockResolvedValue(reply(['a'], null));
    await sut.reset({ id: 7, withId: 9, order: AssetOrder.Desc });
    expect(bodies()[0].journalGraphEntityPagesDto).toMatchObject({ withEntityId: 9, order: AssetOrder.Desc });
  });

  it('drops the answer of an earlier list', async () => {
    let finishOld!: (value: JournalGraphPagesResponseDto) => void;
    vi.mocked(getJournalGraphEntityPages)
      .mockReturnValueOnce(new Promise((resolve) => (finishOld = resolve)))
      .mockResolvedValueOnce(reply(['new'], null));
    const old = sut.reset({ id: 7, order: AssetOrder.Asc });
    await sut.reset({ id: 8, order: AssetOrder.Asc });
    finishOld(reply(['old'], '2'));
    await old;
    expect(sut.assets.map(({ id }) => id)).toEqual(['new']);
    expect(sut.hasMore).toBe(false);
  });

  it('shows a failure and lets the next scroll try again', async () => {
    const error = new Error('server down');
    vi.mocked(getJournalGraphEntityPages)
      .mockRejectedValueOnce(error)
      .mockResolvedValueOnce(reply(['a'], null));
    await sut.reset({ id: 7, order: AssetOrder.Asc });
    expect(handleError).toHaveBeenCalledWith(error, 'failed');
    expect(sut.isLoading).toBe(false);
    expect(sut.failed).toBe(true);
    await sut.loadMore();
    expect(sut.failed).toBe(false);
    expect(sut.assets.map(({ id }) => id)).toEqual(['a']);
  });
});
