// fork: search results view - how search and tag results are shown: "dated" (date headers, page image with its page
// text on the right) or "grid" (the upstream thumbnail grid / timeline, unchanged). Dated is the default.
const STORAGE_KEY = 'results-view';

export type ResultsView = 'dated' | 'grid';

const read = (): ResultsView => {
  try {
    return globalThis.localStorage?.getItem(STORAGE_KEY) === 'grid' ? 'grid' : 'dated';
  } catch {
    return 'dated';
  }
};

class ResultsViewManager {
  #view = $state<ResultsView>(read());

  get view() {
    return this.#view;
  }

  set view(value: ResultsView) {
    this.#view = value === 'grid' ? 'grid' : 'dated';
    try {
      globalThis.localStorage?.setItem(STORAGE_KEY, this.#view);
    } catch {
      // storage unavailable: keep the in-memory choice
    }
  }

  toggle() {
    this.view = this.#view === 'dated' ? 'grid' : 'dated';
  }

  /** Re-read the stored choice (tests). */
  reload() {
    this.#view = read();
  }
}

export const resultsViewManager = new ResultsViewManager();
