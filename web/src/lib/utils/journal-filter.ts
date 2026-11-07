// fork: journal filter - pure helpers (no state): which pages are filtered and what makes an asset a journal page.
import { JournalFilter } from '@immich/sdk';

/** The marker tag value (compared case-insensitively, exact: a nested `Journal/x` tag does not count). */
export const JOURNAL_TAG_VALUE = 'journal';

/**
 * Whether `tags` holds the `Journal` marker. Only used for live (websocket) inserts and updates; the server's
 * owner-tag check decides what the filtered queries return. Tagging needs edit access, so in practice an asset only
 * carries its owner's tags.
 */
export const hasJournalTag = (tags: ReadonlyArray<{ value: string }>) =>
  tags.some(({ value }) => value.toLowerCase() === JOURNAL_TAG_VALUE);

// The pages the All / Journals only / Photos only switch filters. The switch is shown only
// there; everywhere else (trash, locked folder, shared links, map, utilities, settings, admin, ...) nothing is
// filtered and the switch is hidden.
const FILTERED_ROUTES: readonly RegExp[] = [
  /^\/photos(\/|$)/,
  /^\/albums\/[^/]+/, // one album (the album list itself shows no assets)
  /^\/tags(\/|$)/,
  /^\/people\/[^/]+/, // one person
  /^\/favorites(\/|$)/,
  /^\/archive(\/|$)/,
  /^\/partners\/[^/]+/,
  /^\/recently-added(\/|$)/,
  /^\/search(\/|$)/,
  /^\/folders(\/|$)/,
];

/** Whether the journal filter applies on the page at `pathname`. */
export const journalFilterAppliesTo = (pathname: string | undefined) =>
  !!pathname && FILTERED_ROUTES.some((route) => route.test(pathname));

/**
 * Client-side check for assets that did not come from a filtered server query (live inserts/updates, album gallery
 * hydration): Journals only keeps only assets known to be journal pages; Photos only drops only known journal pages.
 */
export const isJournalExcluded = (filter: JournalFilter | undefined, asset: { isJournal?: boolean }) => {
  if (filter === JournalFilter.Only) {
    return asset.isJournal !== true;
  }
  if (filter === JournalFilter.Exclude) {
    return asset.isJournal === true;
  }
  return false;
};

/** What a bucket loaded under `filter` says about its assets (the server already filtered them). */
export const journalMarkFor = (filter: JournalFilter | undefined): { isJournal?: boolean } => {
  if (filter === JournalFilter.Only) {
    return { isJournal: true };
  }
  if (filter === JournalFilter.Exclude) {
    return { isJournal: false };
  }
  return {};
};
