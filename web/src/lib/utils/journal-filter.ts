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

/** fork: messages toggle - the message marker: `Messages` or `Messages/...` (case-insensitive); `MessagesX` is not. */
export const MESSAGES_TAG_VALUE = 'messages';

/** fork: messages toggle - whether `tags` holds a message tag (live inserts/updates only, like `hasJournalTag`). */
export const hasMessageTag = (tags: ReadonlyArray<{ value: string }>) =>
  tags.some(({ value }) => {
    const lower = value.toLowerCase();
    return lower === MESSAGES_TAG_VALUE || lower.startsWith(`${MESSAGES_TAG_VALUE}/`);
  });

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
 * fork: messages toggle - the *-messages wire values the same way with `isMessage`; an asset loaded from a bucket under
 * `filter` itself (`journalFilterMatch`) always passes.
 */
export const isJournalExcluded = (
  filter: JournalFilter | undefined,
  asset: { isJournal?: boolean; isMessage?: boolean; journalFilterMatch?: JournalFilter },
) => {
  if (filter && filter !== JournalFilter.All && asset.journalFilterMatch === filter) {
    return false;
  }
  switch (filter) {
    case JournalFilter.Only: {
      return asset.isJournal !== true;
    }
    case JournalFilter.Exclude: {
      return asset.isJournal === true;
    }
    case JournalFilter.AllNoMessages: {
      return asset.isMessage === true;
    }
    case JournalFilter.OnlyWithMessages: {
      return asset.isJournal !== true && asset.isMessage !== true;
    }
    case JournalFilter.ExcludeNoMessages: {
      return asset.isJournal === true || asset.isMessage === true;
    }
    default: {
      return false;
    }
  }
};

/** What a bucket loaded under `filter` says about its assets (the server already filtered them). */
export const journalMarkFor = (
  filter: JournalFilter | undefined,
): { isJournal?: boolean; isMessage?: boolean; journalFilterMatch?: JournalFilter } => {
  switch (filter) {
    case JournalFilter.Only: {
      return { isJournal: true };
    }
    case JournalFilter.Exclude: {
      return { isJournal: false };
    }
    // fork: messages toggle
    case JournalFilter.AllNoMessages: {
      return { isMessage: false };
    }
    case JournalFilter.OnlyWithMessages: {
      // a journal page or a message item: which one is unknown, so the asset is marked as matching this filter
      return { journalFilterMatch: filter };
    }
    case JournalFilter.ExcludeNoMessages: {
      return { isJournal: false, isMessage: false };
    }
    default: {
      return {};
    }
  }
};
