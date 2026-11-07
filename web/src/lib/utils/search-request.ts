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

export type SearchTerms = MetadataSearchDto &
  Pick<SmartSearchDto, 'query' | 'queryAssetId'> & { pageText?: string; allText?: string };

type SearchContext = { smartSearchEnabled: boolean; language?: string; order: AssetOrder };

const isSmart = (terms: SearchTerms, smartSearchEnabled: boolean) =>
  ('query' in terms || 'queryAssetId' in terms) && smartSearchEnabled;

/** Text-match searches are ordered by date; semantic ones (smart, page text) stay relevance-ranked. */
export const isDateOrderedSearch = (terms: SearchTerms, smartSearchEnabled: boolean) =>
  terms.pageText === undefined && !isSmart(terms, smartSearchEnabled);

export const runSearch = (searchDto: SearchTerms, { smartSearchEnabled, language, order }: SearchContext) => {
  const { pageText, allText, ...otherFilters } = searchDto;

  if (pageText !== undefined) {
    return searchDescriptionSemantic({
      descriptionSemanticSearchDto: { visibility: AssetVisibility.Timeline, ...otherFilters, query: pageText },
    });
  }

  if (allText !== undefined) {
    return searchAllText({
      allTextSearchDto: { visibility: AssetVisibility.Timeline, ...otherFilters, query: allText, order },
    });
  }

  if (isSmart(searchDto, smartSearchEnabled)) {
    return searchSmart({ smartSearchDto: { visibility: AssetVisibility.Timeline, ...searchDto, language } });
  }

  return searchAssets({ metadataSearchDto: { visibility: AssetVisibility.Timeline, ...searchDto, order } });
};
