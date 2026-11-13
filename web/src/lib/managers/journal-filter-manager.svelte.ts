// fork: journal filter - one global 3-state switch: All (default, today's behaviour) / Journals only / Photos only.
// A journal page is an asset carrying its owner's `Journal` tag; the server does the filtering. The default sends no
// `journal` parameter at all, so every request stays identical to upstream.
// fork: messages toggle - plus a Messages on/off toggle (default on). Switch + toggle combine into ONE wire value of the
// same `journal` parameter (`requestFilter`), so (All, on) still sends nothing.
import { JournalFilter } from '@immich/sdk';

export { JournalFilter } from '@immich/sdk';

export const JOURNAL_FILTER_STORAGE_KEY = 'journal-filter';
/** fork: messages toggle - 'true' / 'false' */
export const JOURNAL_FILTER_MESSAGES_STORAGE_KEY = 'journal-filter-messages';
/** SvelteKit `depends()` key of loads that read the filter (folders) */
export const JOURNAL_FILTER_DEPENDENCY = 'app:journal-filter';
export const DEFAULT_JOURNAL_FILTER = JournalFilter.All;
export const DEFAULT_SHOW_MESSAGES = true;

/** The values of the 3-state switch (the other enum values are only wire values). */
export type JournalSwitchValue = JournalFilter.All | JournalFilter.Only | JournalFilter.Exclude;
const SWITCH_VALUES: ReadonlySet<string> = new Set([JournalFilter.All, JournalFilter.Only, JournalFilter.Exclude]);

export const parseJournalFilter = (value: unknown): JournalSwitchValue =>
  typeof value === 'string' && SWITCH_VALUES.has(value) ? (value as JournalSwitchValue) : DEFAULT_JOURNAL_FILTER;

/** fork: messages toggle - only the exact strings 'true' / 'false' count; anything else is the default (on). */
export const parseShowMessages = (value: unknown): boolean => {
  if (value === 'false') {
    return false;
  }
  if (value === 'true') {
    return true;
  }
  return DEFAULT_SHOW_MESSAGES;
};

/**
 * fork: messages toggle - the wire value of (switch, messages):
 * (All, on) all = nothing sent | (All, off) all-no-messages
 * (Journals only, on) only-with-messages | (Journals only, off) only (today's Journals only)
 * (Photos only, on) exclude (today's Photos only) | (Photos only, off) exclude-no-messages
 */
export const requestFilterFor = (filter: JournalFilter, showMessages: boolean): JournalFilter => {
  switch (parseJournalFilter(filter)) {
    case JournalFilter.Only: {
      return showMessages ? JournalFilter.OnlyWithMessages : JournalFilter.Only;
    }
    case JournalFilter.Exclude: {
      return showMessages ? JournalFilter.Exclude : JournalFilter.ExcludeNoMessages;
    }
    default: {
      return showMessages ? JournalFilter.All : JournalFilter.AllNoMessages;
    }
  }
};

const readStored = <T>(key: string, parse: (value: unknown) => T, fallback: T): T => {
  try {
    return parse(globalThis.localStorage?.getItem(key));
  } catch {
    return fallback;
  }
};
const readStoredFilter = () => readStored(JOURNAL_FILTER_STORAGE_KEY, parseJournalFilter, DEFAULT_JOURNAL_FILTER);
const readStoredShowMessages = () =>
  readStored(JOURNAL_FILTER_MESSAGES_STORAGE_KEY, parseShowMessages, DEFAULT_SHOW_MESSAGES);

const store = (key: string, value: string) => {
  try {
    globalThis.localStorage?.setItem(key, value);
  } catch {
    // storage unavailable: keep the in-memory choice
  }
};

/** The `journal` request parameter for `filter` (a wire value): nothing at all for All. */
export const journalParams = (filter: JournalFilter): { journal?: JournalFilter } =>
  filter === JournalFilter.All ? {} : { journal: filter };

/** `options` with the journal parameter; for All the very same object comes back (no new key, no copy). */
export const withJournalParam = <T extends object>(
  options: T,
  filter: JournalFilter,
): T | (T & { journal: JournalFilter }) => (filter === JournalFilter.All ? options : { ...options, journal: filter });

export class JournalFilterManager {
  #filter = $state<JournalSwitchValue>(readStoredFilter());
  #showMessages = $state<boolean>(readStoredShowMessages());

  /** The 3-state switch value (All / Journals only / Photos only). */
  get filter(): JournalSwitchValue {
    return this.#filter;
  }

  set filter(value: JournalFilter) {
    this.#filter = parseJournalFilter(value);
    store(JOURNAL_FILTER_STORAGE_KEY, this.#filter);
  }

  /** fork: messages toggle - whether message items (`Messages`, `Messages/...` tags) are shown. */
  get showMessages() {
    return this.#showMessages;
  }

  set showMessages(value: boolean) {
    this.#showMessages = value;
    store(JOURNAL_FILTER_MESSAGES_STORAGE_KEY, String(this.#showMessages));
  }

  /** fork: messages toggle - the wire value sent to the server (and used in cache/query keys). */
  get requestFilter(): JournalFilter {
    return requestFilterFor(this.#filter, this.#showMessages);
  }

  get isActive() {
    return this.requestFilter !== JournalFilter.All;
  }

  /** Reactive: the request parameters for the current filter (`{}` for All with messages shown). */
  get params() {
    return journalParams(this.requestFilter);
  }

  apply<T extends object>(options: T) {
    return withJournalParam(options, this.requestFilter);
  }

  reload() {
    this.#filter = readStoredFilter();
    this.#showMessages = readStoredShowMessages();
  }
}

export const journalFilterManager = new JournalFilterManager();
