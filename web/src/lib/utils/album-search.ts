// fork: album search - page-text search scoped to one album. The album filter is applied by the server
// (albumIds on POST /search/all-text), never by filtering a global result page here.
import { AssetOrder, type AssetResponseDto, searchAllText, searchDescriptionSemantic } from '@immich/sdk';
import { type JournalFilter, journalParams } from '$lib/managers/journal-filter-manager.svelte';
import { RELATED_PAGE_SIZE, type SectionFetchers } from '$lib/utils/expanding-search';
// fork: journal graph
import { type ConnectedOptions, connectedFetcher, connectedFitsSearch } from '$lib/utils/journal-graph';

// fork: search expand

/** URL parameter of the album page's search, e.g. /albums/<id>?q=Rex */
export const ALBUM_SEARCH_PARAM = 'q';

export const ALBUM_SEARCH_PAGE_SIZE = 100;

/** The trimmed query of an album page URL, or '' when there is none. */
export const getAlbumSearchQuery = (url: URL) => url.searchParams.get(ALBUM_SEARCH_PARAM)?.trim() ?? '';

/** The same URL with the album search set to `query`, or removed when it is blank. Other parameters are kept. */
export const withAlbumSearchQuery = (url: URL, query: string) => {
  const next = new URL(url);
  const value = query.trim();
  if (value) {
    next.searchParams.set(ALBUM_SEARCH_PARAM, value);
  } else {
    next.searchParams.delete(ALBUM_SEARCH_PARAM);
  }
  // a grid scroll target makes no sense across the switch between grid and results
  next.searchParams.delete('at');
  return next;
};

type AlbumSearchOptions = {
  page: number;
  order?: AssetOrder;
  journal: JournalFilter;
  size?: number;
  /** fork: search expand - words that start with a term too (zest -> zestful) */
  wordForms?: boolean;
};

/**
 * One page of the album's page-text matches (description and OCR, whole-word rules of the all-text search).
 * No visibility is sent, so the server returns what the album grid shows (timeline and archived assets).
 */
export const searchAlbumPageText = (
  albumId: string,
  query: string,
  { page, order = AssetOrder.Asc, journal, size = ALBUM_SEARCH_PAGE_SIZE, wordForms }: AlbumSearchOptions,
) =>
  searchAllText({
    allTextSearchDto: {
      query,
      albumIds: [albumId],
      pageTextOnly: true,
      withExif: true,
      order,
      page,
      size,
      ...(wordForms && { wordForms: true }),
      ...journalParams(journal),
    },
  });

/** fork: search expand - one page of this album's pages ranked by meaning (page-text embeddings). */
export const searchAlbumRelated = (albumId: string, query: string, { page, journal }: AlbumSearchOptions) =>
  searchDescriptionSemantic({
    descriptionSemanticSearchDto: {
      query,
      albumIds: [albumId],
      withExif: true,
      page,
      size: RELATED_PAGE_SIZE,
      ...journalParams(journal),
    },
  });

/**
 * fork: search expand - the album search as groups: whole words, then the pages closest in meaning.
 * `meaning` false (fork: meaning search - the top-bar switch) is the earlier search: whole words only.
 * fork: journal graph - with `connected` (the user has a graph) the album's pages that involve an entity
 * the query names come between them.
 */
export const albumSearchFetchers = (
  albumId: string,
  query: string,
  {
    order,
    journal,
    meaning,
    connected = false,
    onEntities,
  }: { order: AssetOrder; journal: JournalFilter; meaning: boolean; connected?: boolean } & Pick<
    ConnectedOptions,
    'onEntities'
  >,
): SectionFetchers => {
  const pageOf = async (request: Promise<{ assets: { items: AssetResponseDto[]; nextPage: string | null } }>) => {
    const { assets } = await request;
    return { items: assets.items, nextPage: assets.nextPage };
  };
  return {
    word: (page) => pageOf(searchAlbumPageText(albumId, query, { page, order, journal })),
    // fork: exact words - no word-forms group
    ...(connected &&
      connectedFitsSearch({ allText: query }, journal) && {
        connected: connectedFetcher(query, { albumId, order, onEntities }),
      }),
    ...(meaning && {
      related: (page: number) => pageOf(searchAlbumRelated(albumId, query, { page, journal })),
    }),
  };
};
