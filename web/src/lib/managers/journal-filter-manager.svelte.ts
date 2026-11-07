// fork: journal filter - one global 3-state switch: All (default, today's behaviour) / Journals only / Photos only.
// A journal page is an asset carrying its owner's `Journal` tag; the server does the filtering. The default sends no
// `journal` parameter at all, so every request stays identical to upstream.
import { JournalFilter } from '@immich/sdk';

export { JournalFilter } from '@immich/sdk';

export const JOURNAL_FILTER_STORAGE_KEY = 'journal-filter';
/** SvelteKit `depends()` key of loads that read the filter (folders) */
export const JOURNAL_FILTER_DEPENDENCY = 'app:journal-filter';
export const DEFAULT_JOURNAL_FILTER = JournalFilter.All;

const FILTERS: readonly string[] = Object.values(JournalFilter);

export const parseJournalFilter = (value: unknown): JournalFilter =>
  typeof value === 'string' && FILTERS.includes(value) ? (value as JournalFilter) : DEFAULT_JOURNAL_FILTER;

const readStoredFilter = (): JournalFilter => {
  try {
    return parseJournalFilter(globalThis.localStorage?.getItem(JOURNAL_FILTER_STORAGE_KEY));
  } catch {
    return DEFAULT_JOURNAL_FILTER;
  }
};

/** The `journal` request parameter for `filter`: nothing at all for All. */
export const journalParams = (filter: JournalFilter): { journal?: JournalFilter } =>
  filter === JournalFilter.All ? {} : { journal: filter };

/** `options` with the journal parameter; for All the very same object comes back (no new key, no copy). */
export const withJournalParam = <T extends object>(
  options: T,
  filter: JournalFilter,
): T | (T & { journal: JournalFilter }) => (filter === JournalFilter.All ? options : { ...options, journal: filter });

export class JournalFilterManager {
  #filter = $state<JournalFilter>(readStoredFilter());

  get filter() {
    return this.#filter;
  }

  set filter(value: JournalFilter) {
    this.#filter = parseJournalFilter(value);
    try {
      globalThis.localStorage?.setItem(JOURNAL_FILTER_STORAGE_KEY, this.#filter);
    } catch {
      // storage unavailable: keep the in-memory choice
    }
  }

  get isActive() {
    return this.#filter !== JournalFilter.All;
  }

  /** Reactive: the request parameters for the current filter (`{}` for All). */
  get params() {
    return journalParams(this.#filter);
  }

  apply<T extends object>(options: T) {
    return withJournalParam(options, this.#filter);
  }

  reload() {
    this.#filter = readStoredFilter();
  }
}

export const journalFilterManager = new JournalFilterManager();
