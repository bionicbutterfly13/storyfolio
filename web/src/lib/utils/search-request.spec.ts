// fork: all text
import {
  AssetOrder,
  AssetTypeEnum,
  AssetVisibility,
  searchAllText,
  searchAssets,
  searchDescriptionSemantic,
  searchJournalGraph,
  searchSmart,
} from '@immich/sdk';
import { JournalFilter } from '$lib/managers/journal-filter-manager.svelte';
import { albumSearchFetchers } from '$lib/utils/album-search';
import { handleError } from '$lib/utils/handle-error';
import { connectedFitsSearch } from '$lib/utils/journal-graph';
import {
  allTextFetchers,
  isDateOrderedSearch,
  isExpandedAllText,
  runSearch,
  SearchPageLoader,
  type SearchResult,
} from '$lib/utils/search-request';

vi.mock('@immich/sdk', async () => {
  const sdk = await vi.importActual<typeof import('@immich/sdk')>('@immich/sdk');
  const empty = { albums: { items: [] }, assets: { items: [], nextPage: null } };
  return {
    ...sdk,
    searchAllText: vi.fn().mockResolvedValue(empty),
    searchAssets: vi.fn().mockResolvedValue(empty),
    searchDescriptionSemantic: vi.fn().mockResolvedValue(empty),
    searchSmart: vi.fn().mockResolvedValue(empty),
    searchJournalGraph: vi.fn().mockResolvedValue({ entities: [], assets: { items: [], nextPage: null }, total: 0 }),
  };
});

vi.mock('$lib/utils/handle-error', () => ({ handleError: vi.fn() }));

const context = { smartSearchEnabled: true, language: 'en', order: AssetOrder.Asc };
const calls = () => ({
  allText: vi.mocked(searchAllText).mock.calls,
  metadata: vi.mocked(searchAssets).mock.calls,
  pageText: vi.mocked(searchDescriptionSemantic).mock.calls,
  smart: vi.mocked(searchSmart).mock.calls,
});

describe('runSearch', () => {
  beforeEach(() => vi.clearAllMocks());

  // fork: search expand - the global all-text search adds related pages with the same filters; no word forms
  // ("carol" never lists "Carolina" among the exact words); fork: search groups - the words that
  // contain a term are a group of their own between them
  it('expanded all-text: whole words, then words containing a term, then related by meaning, same filters', async () => {
    const fetchers = allTextFetchers(
      { allText: 'zest', city: 'Boston', withExif: true },
      { ...context, journal: JournalFilter.Only },
    );
    expect(fetchers.forms).toBeUndefined();
    await fetchers.word(1);
    await fetchers.partial!(2);
    await fetchers.related!(1);
    const base = { visibility: 'timeline', city: 'Boston', withExif: true, query: 'zest', journal: JournalFilter.Only };
    expect(calls().allText).toEqual([
      [{ allTextSearchDto: { ...base, order: 'asc', page: 1 } }],
      [{ allTextSearchDto: { ...base, order: 'asc', page: 2, partialWords: true } }],
    ]);
    expect(calls().allText[0][0].allTextSearchDto).not.toHaveProperty('partialWords');
    expect(calls().pageText).toEqual([[{ descriptionSemanticSearchDto: { ...base, page: 1, size: 5 } }]]);
  });

  // fork: meaning search - each group has its own switch: "longer words too" (expanded) and "meaning search"
  it('leaves out the group whose switch is off', () => {
    const terms = { allText: 'zest' };
    const exactAndMeaning = allTextFetchers(terms, { ...context, expanded: false });
    expect(exactAndMeaning.partial).toBeUndefined();
    expect(exactAndMeaning.related).toBeDefined();
    const wordsOnly = allTextFetchers(terms, { ...context, meaning: false });
    expect(wordsOnly.partial).toBeDefined();
    expect(wordsOnly.related).toBeUndefined();
  });

  it('sends all text to the all-text endpoint, oldest first', async () => {
    await runSearch({ allText: 'river mother', city: 'Boston', page: 1 }, context);
    expect(calls().allText).toEqual([
      [{ allTextSearchDto: { visibility: 'timeline', city: 'Boston', page: 1, query: 'river mother', order: 'asc' } }],
    ]);
    expect(calls().metadata).toHaveLength(0);
    expect(calls().smart).toHaveLength(0);
  });

  it('passes the newest-first choice through', async () => {
    await runSearch({ allText: 'river' }, { ...context, order: AssetOrder.Desc });
    await runSearch({ description: 'river' }, { ...context, order: AssetOrder.Desc });
    expect(calls().allText[0][0].allTextSearchDto.order).toBe('desc');
    expect(calls().metadata[0][0].metadataSearchDto.order).toBe('desc');
  });

  it.each([{ originalFileName: 'IMG_1' }, { description: 'river' }, { originalPath: '/2024' }, { ocr: 'EXIT' }])(
    'keeps text-match type %o on the metadata endpoint, ordered by date',
    async (terms) => {
      await runSearch(terms, context);
      expect(calls().metadata).toEqual([[{ metadataSearchDto: { visibility: 'timeline', ...terms, order: 'asc' } }]]);
      expect(calls().allText).toHaveLength(0);
    },
  );

  it('keeps smart search relevance-ranked on the smart endpoint', async () => {
    await runSearch({ query: 'beach at sunset' }, context);
    expect(calls().smart).toEqual([
      [{ smartSearchDto: { visibility: 'timeline', query: 'beach at sunset', language: 'en' } }],
    ]);
  });

  it('falls back to metadata search when smart search is disabled', async () => {
    await runSearch({ query: 'beach' }, { ...context, smartSearchEnabled: false });
    expect(calls().smart).toHaveLength(0);
    expect(calls().metadata).toHaveLength(1);
  });

  it('keeps page text relevance-ranked on the semantic endpoint', async () => {
    await runSearch({ pageText: 'lecture notes', isFavorite: true }, context);
    expect(calls().pageText).toEqual([
      [{ descriptionSemanticSearchDto: { visibility: 'timeline', isFavorite: true, query: 'lecture notes' } }],
    ]);
  });
});

// fork: journal filter
describe('runSearch journal filter', () => {
  beforeEach(() => vi.clearAllMocks());

  const everyEndpoint = async (journal?: JournalFilter) => {
    const extra = journal === undefined ? {} : { journal };
    await runSearch({ allText: 'river' }, { ...context, ...extra });
    await runSearch({ description: 'river' }, { ...context, ...extra });
    await runSearch({ query: 'river' }, { ...context, ...extra });
    await runSearch({ pageText: 'river' }, { ...context, ...extra });
    return [
      calls().allText[0][0].allTextSearchDto,
      calls().metadata[0][0].metadataSearchDto,
      calls().smart[0][0].smartSearchDto,
      calls().pageText[0][0].descriptionSemanticSearchDto,
    ] as Array<Record<string, unknown>>;
  };

  it.each([undefined, JournalFilter.All])(
    'CRITICAL: filter %s sends no journal key to any endpoint (requests identical to today)',
    async (journal) => {
      for (const dto of await everyEndpoint(journal)) {
        expect(Object.keys(dto)).not.toContain('journal');
      }
    },
  );

  it.each([JournalFilter.Only, JournalFilter.Exclude])('filter %s is sent to every endpoint', async (journal) => {
    for (const dto of await everyEndpoint(journal)) {
      expect(dto.journal).toBe(journal);
    }
  });
});

// fork: journal graph - the connected group: pages that involve a person, place, event, group or thing the query
// names, from POST journal-graph/search; only in the all-text search, only when the user has a graph
describe('connected group requests', () => {
  beforeEach(() => vi.clearAllMocks());

  const entity = { id: 7, name: 'Ann Example', type: 'person', kind: null, note: null, pageCount: 3 };
  const graphCalls = () =>
    vi.mocked(searchJournalGraph).mock.calls.map(([{ journalGraphSearchDto }]) => journalGraphSearchDto);

  it('asks the graph for the query, with the page text', async () => {
    vi.mocked(searchJournalGraph).mockResolvedValueOnce({
      entities: [entity],
      assets: { items: [], nextPage: '2' },
      total: 1,
    });
    const onEntities = vi.fn();
    const fetchers = allTextFetchers({ allText: 'ann', withExif: true }, { ...context, connected: true, onEntities });
    expect(await fetchers.connected!(1)).toEqual({ items: [], nextPage: '2' });
    await fetchers.connected!(2);
    expect(graphCalls()).toEqual([
      { query: 'ann', page: 1, withExif: true, order: 'asc' },
      { query: 'ann', page: 2, withExif: true, order: 'asc' },
    ]);
    // the entities the query names come with the first page
    expect(onEntities).toHaveBeenCalledExactlyOnceWith([entity]);
  });

  // a newest-first list loads the newest connected pages first, not only sorts the ones loaded
  it('asks for the pages in the order of the list', async () => {
    await allTextFetchers({ allText: 'ann' }, { ...context, order: AssetOrder.Desc, connected: true }).connected!(1);
    await albumSearchFetchers('album-1', 'ann', {
      order: AssetOrder.Desc,
      journal: JournalFilter.All,
      meaning: false,
      connected: true,
    }).connected!(1);
    expect(graphCalls().map(({ order }) => order)).toEqual(['desc', 'desc']);
  });

  it('has no connected group without a graph (default), and never in the other searches', async () => {
    expect(allTextFetchers({ allText: 'ann' }, context).connected).toBeUndefined();
    expect(allTextFetchers({ allText: 'ann' }, { ...context, connected: false }).connected).toBeUndefined();
    for (const terms of [{ allText: 'ann' }, { description: 'ann' }, { query: 'ann' }, { pageText: 'ann' }]) {
      await runSearch(terms, { ...context, connected: true });
    }
    expect(searchJournalGraph).not.toHaveBeenCalled();
  });

  // the graph request takes no filters: with any filter besides the text the group is absent, never unfiltered
  it.each([
    { isFavorite: true },
    { visibility: AssetVisibility.Archive },
    { takenAfter: '1990-01-01T00:00:00.000Z' },
    { personIds: ['person-1'] },
    { city: 'Springfield' },
    { make: 'Acme' },
    { type: AssetTypeEnum.Image },
  ])('has no connected group with the filter %o', (filter) => {
    expect(
      allTextFetchers({ allText: 'ann', withExif: true, ...filter }, { ...context, connected: true }).connected,
    ).toBeUndefined();
    expect(connectedFitsSearch({ allText: 'ann', ...filter }, undefined)).toBe(false);
  });

  it('has no connected group with any journal filter (Journals only, Photos only, messages hidden)', () => {
    for (const journal of [
      JournalFilter.Only,
      JournalFilter.OnlyWithMessages,
      JournalFilter.Exclude,
      JournalFilter.ExcludeNoMessages,
      JournalFilter.AllNoMessages,
    ]) {
      expect(allTextFetchers({ allText: 'ann' }, { ...context, journal, connected: true }).connected).toBeUndefined();
    }
    for (const journal of [undefined, JournalFilter.All]) {
      expect(allTextFetchers({ allText: 'ann' }, { ...context, journal, connected: true }).connected).toBeDefined();
    }
  });

  // the graph takes queries of at most 200 characters (the text search up to 1,000)
  it('has no connected group for a query longer than 200 characters', () => {
    const long = 'a'.repeat(201);
    expect(allTextFetchers({ allText: long }, { ...context, connected: true }).connected).toBeUndefined();
    expect(
      allTextFetchers({ allText: ` ${'a'.repeat(200)} ` }, { ...context, connected: true }).connected,
    ).toBeDefined();
    const album = { order: AssetOrder.Asc, journal: JournalFilter.All, meaning: false, connected: true };
    expect(albumSearchFetchers('album-1', long, album).connected).toBeUndefined();
    expect(connectedFitsSearch({ allText: long }, undefined)).toBe(false);
  });

  it('counts only the text, the page and the page text request as no filter', () => {
    expect(connectedFitsSearch({ allText: 'ann', withExif: true, page: 2 }, JournalFilter.All)).toBe(true);
    expect(connectedFitsSearch({ allText: 'ann', city: undefined }, undefined)).toBe(true);
  });

  it('the grouped search runs for an all-text search when any later group is on; the feature adds one', () => {
    const off = { expanded: false, meaning: false, connected: false };
    expect(isExpandedAllText({ allText: 'ann' }, off)).toBe(false); // today's plain whole-word search
    expect(isExpandedAllText({ allText: 'ann' }, { ...off, connected: true })).toBe(true);
    expect(isExpandedAllText({ allText: 'ann' }, { ...off, expanded: true })).toBe(true);
    expect(isExpandedAllText({ allText: 'ann' }, { ...off, meaning: true })).toBe(true);
    for (const terms of [{ description: 'ann' }, { query: 'ann' }, { pageText: 'ann' }]) {
      expect(isExpandedAllText(terms, { expanded: true, meaning: true, connected: true })).toBe(false);
    }
  });

  it('the album search scopes the graph request to the album', async () => {
    const journal = JournalFilter.All;
    const onEntities = vi.fn();
    const fetchers = albumSearchFetchers('album-1', 'ann', {
      order: AssetOrder.Asc,
      journal,
      meaning: false,
      connected: true,
      onEntities,
    });
    await fetchers.connected!(1);
    expect(graphCalls()).toEqual([{ query: 'ann', page: 1, withExif: true, order: 'asc', albumId: 'album-1' }]);
    expect(onEntities).toHaveBeenCalledOnce();
    expect(albumSearchFetchers('album-1', 'ann', { order: AssetOrder.Asc, journal, meaning: false }).connected).toBe(
      undefined,
    );
  });

  it('the album search has no connected group with a journal filter', () => {
    const fetchers = albumSearchFetchers('album-1', 'ann', {
      order: AssetOrder.Asc,
      journal: JournalFilter.Exclude,
      meaning: false,
      connected: true,
    });
    expect(fetchers.connected).toBeUndefined();
  });
});

describe('isDateOrderedSearch', () => {
  it('is true for text-match searches and false for semantic ones', () => {
    expect(isDateOrderedSearch({ allText: 'x' }, true)).toBe(true);
    expect(isDateOrderedSearch({ description: 'x' }, true)).toBe(true);
    expect(isDateOrderedSearch({ ocr: 'x' }, true)).toBe(true);
    expect(isDateOrderedSearch({ query: 'x' }, true)).toBe(false);
    expect(isDateOrderedSearch({ query: 'x' }, false)).toBe(true);
    expect(isDateOrderedSearch({ pageText: 'x' }, true)).toBe(false);
  });
});

describe('SearchPageLoader', () => {
  beforeEach(() => vi.clearAllMocks());

  const result = (id: string) =>
    ({ albums: { items: [] }, assets: { items: [{ id }], nextPage: null } }) as unknown as SearchResult;
  const deferred = () => {
    let resolve!: (value: SearchResult) => void;
    let reject!: (error: unknown) => void;
    const promise = new Promise<SearchResult>((res, rej) => {
      resolve = res;
      reject = rej;
    });
    return { promise, resolve, reject };
  };

  it('drops a slower earlier response so it is not appended to the newer results', async () => {
    const first = deferred();
    const second = deferred();
    vi.mocked(searchAllText)
      .mockReturnValueOnce(first.promise as never)
      .mockReturnValueOnce(second.promise as never);
    const loader = new SearchPageLoader();
    const landed: string[] = [];
    const onResult = (value: SearchResult) => {
      landed.push(value.assets.items[0].id);
    };

    const older = loader.load({ allText: 'old query', page: 2 }, context, onResult, 'failed');
    const newer = loader.load({ allText: 'new query', page: 1 }, context, onResult, 'failed');
    second.resolve(result('new'));
    first.resolve(result('old'));

    expect(await newer).toBe('done');
    expect(await older).toBe('stale');
    expect(landed).toEqual(['new']);
  });

  it('does not report an error from a superseded request', async () => {
    const first = deferred();
    vi.mocked(searchAllText)
      .mockReturnValueOnce(first.promise as never)
      .mockResolvedValueOnce(result('new') as never);
    const loader = new SearchPageLoader();
    const older = loader.load({ allText: 'old' }, context, vi.fn(), 'failed');
    expect(await loader.load({ allText: 'new' }, context, vi.fn(), 'failed')).toBe('done');
    first.reject(new Error('late failure'));
    expect(await older).toBe('stale');
    expect(handleError).not.toHaveBeenCalled();
  });

  it('shows the server error (e.g. 400 too many search terms) for the current request', async () => {
    const error = { status: 400, data: { message: 'Too many search terms (at most 20)' } };
    vi.mocked(searchAllText).mockRejectedValueOnce(error);
    const onResult = vi.fn();
    const outcome = await new SearchPageLoader().load(
      { allText: Array.from({ length: 21 }, (_, i) => `w${i}`).join(' ') },
      context,
      onResult,
      'Error loading search results',
    );
    expect(outcome).toBe('failed');
    expect(onResult).not.toHaveBeenCalled();
    expect(handleError).toHaveBeenCalledWith(error, 'Error loading search results');
  });
});
