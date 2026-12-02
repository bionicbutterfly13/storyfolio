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
import { RELATED_PAGE_SIZE, type SectionFetchers } from '$lib/utils/expanding-search';
// fork: search expand
import { handleError } from '$lib/utils/handle-error';
// fork: journal graph
import { type ConnectedOptions, connectedFetcher, connectedFitsSearch } from '$lib/utils/journal-graph';

// fork: journal filter

export type SearchTerms = MetadataSearchDto &
  Pick<SmartSearchDto, 'query' | 'queryAssetId'> & { pageText?: string; allText?: string };

// fork: journal filter - `journal` All (or absent) adds nothing to the request
export type SearchContext = {
  smartSearchEnabled: boolean;
  language?: string;
  order: AssetOrder;
  journal?: JournalFilter;
  /** fork: search groups - the "contains the word" group of an all-text search (default on) */
  expanded?: boolean;
  /** fork: meaning search - the related-by-meaning group of an all-text search (default on) */
  meaning?: boolean;
  /** fork: journal graph - the connected group of an all-text search (the user has a graph; default off) */
  connected?: boolean;
  /** fork: journal graph - receives the entities the query names */
  onEntities?: ConnectedOptions['onEntities'];
};

const isSmart = (terms: SearchTerms, smartSearchEnabled: boolean) =>
  ('query' in terms || 'queryAssetId' in terms) && smartSearchEnabled;

/**
 * fork: search expand - an all-text search runs as groups (ExpandingSearch) when any group after the whole words is
 * on; with none it is the plain whole-word search. fork: journal graph - the connected group counts as one.
 */
export const isExpandedAllText = (
  terms: SearchTerms,
  { expanded, meaning, connected }: { expanded: boolean; meaning: boolean; connected: boolean },
) => terms.allText !== undefined && (expanded || meaning || connected);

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
 * fork: search expand - an all-text search as groups: whole words (the plain all-text search), then (fork: search
 * groups) the pages that hold a term only inside a longer word, then the pages closest in meaning (page-text
 * embeddings), with the same filters. Each of the two later groups has its own switch (`expanded`, `meaning`).
 */
export const allTextFetchers = (
  searchDto: SearchTerms,
  { order, journal, expanded = true, meaning = true, connected = false, onEntities }: SearchContext,
): SectionFetchers => {
  const { allText = '', ...otherFilters } = searchDto;
  const journalFilter = journal ? journalParams(journal) : {};
  const pageOf = async (request: Promise<SearchResult>) => {
    const { assets } = await request;
    return { items: assets.items, nextPage: assets.nextPage };
  };
  const allTextPage = (page: number, partialWords: boolean) =>
    pageOf(
      searchAllText({
        allTextSearchDto: {
          visibility: AssetVisibility.Timeline,
          ...otherFilters,
          query: allText,
          order,
          page,
          ...(partialWords && { partialWords: true }),
          ...journalFilter,
        },
      }),
    );
  return {
    // fork: exact words - whole words only: "carol" never lists "Carolina" here
    word: (page) => allTextPage(page, false),
    // fork: search groups - "Carolina" for "carol", "speedbumper" for "bump": a group of its own
    ...(expanded && { partial: (page: number) => allTextPage(page, true) }),
    // fork: journal graph - the pages that involve a person, place, event, group or thing the query names
    // only for a search narrowed by nothing but its text (connectedFitsSearch)
    ...(connected &&
      connectedFitsSearch(searchDto, journal) && { connected: connectedFetcher(allText, { order, onEntities }) }),
    // fork: meaning search - only with the top-bar switch on
    ...(meaning && {
      related: (page: number) =>
        pageOf(
          searchDescriptionSemantic({
            descriptionSemanticSearchDto: {
              visibility: AssetVisibility.Timeline,
              ...otherFilters,
              query: allText,
              page,
              size: RELATED_PAGE_SIZE,
              ...journalFilter,
            },
          }),
        ),
    }),
  };
};

/**
 * Runs the results page's searches so only the newest request lands: a slow response for an earlier query, order or
 * page is dropped instead of being appended to the current results, and its errors are not shown.
 */
export class SearchPageLoader {
  #latest = 0;

  load(
    searchDto: SearchTerms,
    context: SearchContext,
    onResult: (result: SearchResult) => void,
    errorMessage: string,
  ): Promise<SearchPageOutcome> {
    return this.run(() => runSearch(searchDto, context), onResult, errorMessage);
  }

  /** fork: search expand - the same newest-request-wins rule for any search task. */
  async run<T>(
    task: () => Promise<T>,
    onResult: (result: T) => void,
    errorMessage: string,
  ): Promise<SearchPageOutcome> {
    const request = ++this.#latest;
    try {
      const result = await task();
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
