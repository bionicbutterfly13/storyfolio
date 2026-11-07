// fork: all text - picks the search endpoint for the results page
import {
  type AssetOrder,
  AssetVisibility,
  type MetadataSearchDto,
  searchAllText,
  searchAssets,
  searchDescriptionSemantic,
  searchSmart,
  type SmartSearchDto,
} from '@immich/sdk';
import { type JournalFilter, journalParams } from '$lib/managers/journal-filter-manager.svelte';
import { handleError } from '$lib/utils/handle-error';

// fork: journal filter

export type SearchTerms = MetadataSearchDto &
  Pick<SmartSearchDto, 'query' | 'queryAssetId'> & { pageText?: string; allText?: string };

// fork: journal filter - `journal` All (or absent) adds nothing to the request
type SearchContext = { smartSearchEnabled: boolean; language?: string; order: AssetOrder; journal?: JournalFilter };

const isSmart = (terms: SearchTerms, smartSearchEnabled: boolean) =>
  ('query' in terms || 'queryAssetId' in terms) && smartSearchEnabled;

/** Text-match searches are ordered by date; semantic ones (smart, page text) stay relevance-ranked. */
export const isDateOrderedSearch = (terms: SearchTerms, smartSearchEnabled: boolean) =>
  terms.pageText === undefined && !isSmart(terms, smartSearchEnabled);

// fork: chrono arrows - date direction of the results for the viewer arrows; relevance-ranked searches have none
export const getResultsDateOrder = (terms: SearchTerms, smartSearchEnabled: boolean, order: AssetOrder) =>
  isDateOrderedSearch(terms, smartSearchEnabled) ? order : undefined;

export const runSearch = (searchDto: SearchTerms, { smartSearchEnabled, language, order, journal }: SearchContext) => {
  const { pageText, allText, ...otherFilters } = searchDto;
  const journalFilter = journal ? journalParams(journal) : {}; // fork: journal filter

  if (pageText !== undefined) {
    return searchDescriptionSemantic({
      descriptionSemanticSearchDto: {
        visibility: AssetVisibility.Timeline,
        ...otherFilters,
        query: pageText,
        ...journalFilter,
      },
    });
  }

  if (allText !== undefined) {
    return searchAllText({
      allTextSearchDto: {
        visibility: AssetVisibility.Timeline,
        ...otherFilters,
        query: allText,
        order,
        ...journalFilter,
      },
    });
  }

  if (isSmart(searchDto, smartSearchEnabled)) {
    return searchSmart({
      smartSearchDto: { visibility: AssetVisibility.Timeline, ...searchDto, language, ...journalFilter },
    });
  }

  // fork: date order for every metadata-endpoint search (filename, description, path, OCR, filters), oldest first by
  // default. This relies on MetadataSearchDto's flat `order` field; upstream v4 deprecates the flat fields in favour
  // of `orderBy`, so re-check this line (and searchOrderManager) when merging v4.
  return searchAssets({
    metadataSearchDto: { visibility: AssetVisibility.Timeline, ...searchDto, order, ...journalFilter },
  });
};

export type SearchResult = Awaited<ReturnType<typeof runSearch>>;
export type SearchPageOutcome = 'done' | 'failed' | 'stale';

/**
 * Runs the results page's searches so only the newest request lands: a slow response for an earlier query, order or
 * page is dropped instead of being appended to the current results, and its errors are not shown.
 */
export class SearchPageLoader {
  #latest = 0;

  async load(
    searchDto: SearchTerms,
    context: SearchContext,
    onResult: (result: SearchResult) => void,
    errorMessage: string,
  ): Promise<SearchPageOutcome> {
    const request = ++this.#latest;
    try {
      const result = await runSearch(searchDto, context);
      if (request !== this.#latest) {
        return 'stale';
      }
      onResult(result);
      return 'done';
    } catch (error) {
      if (request !== this.#latest) {
        return 'stale';
      }
      handleError(error, errorMessage);
      return 'failed';
    }
  }
}
