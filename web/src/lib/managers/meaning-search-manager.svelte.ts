// fork: meaning search - whether text searches (all-text search, album search) add the pages closest in meaning
// (page-text embeddings) under the word matches. The switch sits in the top bar of the results; the pages load by
// themselves at the bottom, under a red line that says "Meaning search". On by default; the
// choice is kept per browser.
const STORAGE_KEY = 'meaning-search';

const read = (): boolean => {
  try {
    return globalThis.localStorage?.getItem(STORAGE_KEY) !== 'off';
  } catch {
    return true;
  }
};

class MeaningSearchManager {
  #enabled = $state<boolean>(read());

  get enabled() {
    return this.#enabled;
  }

  set enabled(value: boolean) {
    this.#enabled = value;
    try {
      globalThis.localStorage?.setItem(STORAGE_KEY, value ? 'on' : 'off');
    } catch {
      // storage unavailable: keep the in-memory choice
    }
  }

  toggle() {
    this.enabled = !this.#enabled;
  }

  /** Re-read the stored choice (tests). */
  reload() {
    this.#enabled = read();
  }
}

export const meaningSearchManager = new MeaningSearchManager();
