// fork: journal graph - what one page names, for the "On this page" section of the viewer (made-up names only)
import { getJournalGraphAsset, type JournalGraphAssetResponseDto } from '@immich/sdk';
import { JournalGraphPageManager } from '$lib/managers/journal-graph-page-manager.svelte';

vi.mock('@immich/sdk', async () => {
  const sdk = await vi.importActual<typeof import('@immich/sdk')>('@immich/sdk');
  return { ...sdk, getJournalGraphAsset: vi.fn() };
});

const graph = (name: string, relations = 0): JournalGraphAssetResponseDto => ({
  entities: [{ id: 1, type: 'person', name, nameOnPage: name, kind: null, note: null, pageCount: 2, unsure: false }],
  relations: Array.from({ length: relations }, (_, index) => ({
    id: index + 1,
    type: 'knows',
    src: { id: 1, name, type: 'person' },
    dst: { id: 2, name: 'Bob Sample', type: 'person' },
    start: null,
    end: null,
    whenText: null,
    unsure: false,
  })),
});

const deferred = () => {
  let resolve!: (value: JournalGraphAssetResponseDto) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<JournalGraphAssetResponseDto>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
};

describe(JournalGraphPageManager.name, () => {
  let sut: JournalGraphPageManager;

  beforeEach(() => {
    vi.clearAllMocks();
    sut = new JournalGraphPageManager();
  });

  it('asks once per page and groups what it names', async () => {
    vi.mocked(getJournalGraphAsset).mockResolvedValue(graph('Ann Example'));
    await sut.load('asset-1', true);
    await sut.load('asset-1', true);
    expect(getJournalGraphAsset).toHaveBeenCalledExactlyOnceWith({ id: 'asset-1' });
    expect(sut.groups.map(({ type }) => type)).toEqual(['person']);
    expect(sut.hasContent).toBe(true);
  });

  it('asks nothing and shows nothing when the user has no graph', async () => {
    vi.mocked(getJournalGraphAsset).mockResolvedValue(graph('Ann Example'));
    await sut.load('asset-1', true);
    await sut.load('asset-1', false);
    expect(getJournalGraphAsset).toHaveBeenCalledOnce();
    expect(sut.hasContent).toBe(false);
    expect(sut.groups).toEqual([]);
  });

  it('ignores an answer that arrives after the viewer moved to another page', async () => {
    const first = deferred();
    const second = deferred();
    vi.mocked(getJournalGraphAsset).mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    const loadFirst = sut.load('asset-1', true);
    const loadSecond = sut.load('asset-2', true);
    second.resolve(graph('Bob Sample'));
    await loadSecond;
    first.resolve(graph('Ann Example'));
    await loadFirst;
    expect(sut.groups[0].entities[0].name).toBe('Bob Sample');
  });

  it('shows nothing for a page that names nothing', async () => {
    vi.mocked(getJournalGraphAsset).mockResolvedValue({ entities: [], relations: [] });
    await sut.load('asset-1', true);
    expect(sut.hasContent).toBe(false);
  });

  it('shows a page that names no entity but is evidence for a relation', async () => {
    const { relations } = graph('Ann Example', 1);
    vi.mocked(getJournalGraphAsset).mockResolvedValue({ entities: [], relations });
    await sut.load('asset-1', true);
    expect(sut.hasContent).toBe(true);
    expect(sut.groups).toEqual([]);
  });

  it('shows nothing when the request fails, and only logs it', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.mocked(getJournalGraphAsset).mockRejectedValue(new Error('graph down'));
    await sut.load('asset-1', true);
    expect(sut.hasContent).toBe(false);
    expect(log).toHaveBeenCalledOnce();
    log.mockRestore();
  });

  it('lists 12 relations, all of them on request; a new page starts short again', async () => {
    vi.mocked(getJournalGraphAsset).mockResolvedValue(graph('Ann Example', 15));
    await sut.load('asset-1', true);
    expect(sut.relations.shown).toHaveLength(12);
    expect(sut.relations.hidden).toBe(3);
    sut.showAllRelations = true;
    expect(sut.relations.shown).toHaveLength(15);
    await sut.load('asset-2', true);
    expect(sut.relations.shown).toHaveLength(12);
  });
});
