// fork: all text
import { AssetOrder, searchAllText, searchAssets, searchDescriptionSemantic, searchSmart } from '@immich/sdk';
import { isDateOrderedSearch, runSearch } from '$lib/utils/search-request';

vi.mock('@immich/sdk', async () => {
  const sdk = await vi.importActual<typeof import('@immich/sdk')>('@immich/sdk');
  const empty = { albums: { items: [] }, assets: { items: [], nextPage: null } };
  return {
    ...sdk,
    searchAllText: vi.fn().mockResolvedValue(empty),
    searchAssets: vi.fn().mockResolvedValue(empty),
    searchDescriptionSemantic: vi.fn().mockResolvedValue(empty),
    searchSmart: vi.fn().mockResolvedValue(empty),
  };
});

const context = { smartSearchEnabled: true, language: 'en', order: AssetOrder.Asc };
const calls = () => ({
  allText: vi.mocked(searchAllText).mock.calls,
  metadata: vi.mocked(searchAssets).mock.calls,
  pageText: vi.mocked(searchDescriptionSemantic).mock.calls,
  smart: vi.mocked(searchSmart).mock.calls,
});

describe('runSearch', () => {
  beforeEach(() => vi.clearAllMocks());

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
