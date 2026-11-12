// fork: search expand - whether text searches (album search, all-text search) add word forms and related pages
// after the whole-word matches. "expanded" (default) lists three labelled groups: whole word, word forms (zest ->
// zestful, zesty), related by meaning (page-text embeddings). "exact" is the earlier behaviour: whole words only.
const STORAGE_KEY = 'search-expand';

export type SearchExpandMode = 'expanded' | 'exact';

const read = (): SearchExpandMode => {
  try {
    return globalThis.localStorage?.getItem(STORAGE_KEY) === 'exact' ? 'exact' : 'expanded';
  } catch {
    return 'expanded';
  }
};

class SearchExpandManager {
  #mode = $state<SearchExpandMode>(read());

  get mode() {
    return this.#mode;
  }

  get expanded() {
    return this.#mode === 'expanded';
  }

  set mode(value: SearchExpandMode) {
    this.#mode = value === 'exact' ? 'exact' : 'expanded';
    try {
      globalThis.localStorage?.setItem(STORAGE_KEY, this.#mode);
    } catch {
      // storage unavailable: keep the in-memory choice
    }
  }

  toggle() {
    this.mode = this.#mode === 'expanded' ? 'exact' : 'expanded';
  }

  /** Re-read the stored choice (tests). */
  reload() {
    this.#mode = read();
  }
}

export const searchExpandManager = new SearchExpandManager();
