// fork: search expand - whether the all-text search adds, after the whole-word matches, the pages that hold a term
// only inside a longer word (fork: search groups). "expanded" (default) lists that group; "exact" is whole words
// only. The pages close in meaning have their own switch since 2026-12-01 (meaning-search-manager).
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
