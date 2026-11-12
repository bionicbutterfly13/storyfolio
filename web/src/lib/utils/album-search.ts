// fork: album search - page-text search scoped to one album. The album filter is applied by the server
// (albumIds on POST /search/all-text), never by filtering a global result page here.
import { AssetOrder, searchAllText } from '@immich/sdk';
import { type JournalFilter, journalParams } from '$lib/managers/journal-filter-manager.svelte';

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

type AlbumSearchOptions = { page: number; order?: AssetOrder; journal: JournalFilter; size?: number };

/**
 * One page of the album's page-text matches (description and OCR, whole-word rules of the all-text search).
 * No visibility is sent, so the server returns what the album grid shows (timeline and archived assets).
 */
export const searchAlbumPageText = (
  albumId: string,
  query: string,
  { page, order = AssetOrder.Asc, journal, size = ALBUM_SEARCH_PAGE_SIZE }: AlbumSearchOptions,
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
      ...journalParams(journal),
    },
  });
