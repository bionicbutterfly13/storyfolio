// fork: search groups, meaning highlight - what the search results page knows about each result, for the asset viewer
// opened from it: the group the result is in (the partial-words group highlights terms inside longer words) and, for
// the pages that want one (wantsPassage), the passage closest in meaning to the query
// (POST /search/description-semantic/passages, asked only for the pages that come into view, a few at a time).
import { searchDescriptionPassages } from '@immich/sdk';
import { SvelteMap } from 'svelte/reactivity';
import type { ResultSection } from '$lib/utils/expanding-search';
import type { MentionRange } from '$lib/utils/mentions';

export type Passage = MentionRange & { text: string };

/** Pages per passages request: the first highlights come quickly, and ~7 passages a page fit one TEI batch (32). */
export const PASSAGE_BATCH_SIZE = 4;
/** Requests for pages that come into view within this time go out together. */
const PASSAGE_BATCH_DELAY_MS = 50;

/**
 * Whether a result page marks its passage closest in meaning to the query: every page found by meaning, and a page
 * of the other groups whose text holds none of the search words (found by a tag or a file name).
 * fork: journal graph - not the connected group: its pages name an entity of the query and seldom the word itself,
 * so every one of them would cost a passage request.
 */
export const wantsPassage = (section: ResultSection | undefined, mentionCount: number) =>
  section === 'related' || (section !== undefined && section !== 'connected' && mentionCount === 0);

export class SearchHighlightManager {
  #query: string | undefined;
  #passagesOn = true;
  #sectionOf: ((asset: { id: string }) => ResultSection | undefined) | undefined;
  #passages = new SvelteMap<string, Passage>();
  // eslint-disable-next-line svelte/prefer-svelte-reactivity -- bookkeeping only, never rendered
  #requested = new Set<string>();
  #queue: string[] = [];
  #timer: ReturnType<typeof setTimeout> | undefined;
  #running = false;
  #generation = 0;

  /** The all-text query the highlights belong to, or undefined when none (not an expanded all-text search). */
  get query() {
    return this.#query;
  }

  /** A new search: drop every passage and pending request. `passages` off (meaning search off): none is asked. */
  begin(
    query: string | undefined,
    sectionOf?: (asset: { id: string }) => ResultSection | undefined,
    { passages = true }: { passages?: boolean } = {},
  ) {
    this.#generation++;
    this.#query = query;
    this.#passagesOn = passages;
    this.#sectionOf = sectionOf;
    this.#passages.clear();
    this.#requested.clear();
    this.#queue = [];
    clearTimeout(this.#timer);
    this.#timer = undefined;
  }

  /** Whether `url` is the search these highlights belong to (the viewer opened from it keeps the search's URL). */
  isFor(url: URL | null | undefined) {
    if (this.#query === undefined || !url || !/^\/search(\/|$)/.test(url.pathname)) {
      return false;
    }
    try {
      const terms = JSON.parse(url.searchParams.get('query') ?? '') as { allText?: unknown };
      return terms.allText === this.#query;
    } catch {
      return false;
    }
  }

  sectionOf(assetId: string): ResultSection | undefined {
    return this.#query === undefined ? undefined : this.#sectionOf?.({ id: assetId });
  }

  /** Whether the page with `mentionCount` search words in its text marks a passage in this search (wantsPassage). */
  wantsPassage(assetId: string, mentionCount: number) {
    return this.#query !== undefined && this.#passagesOn && wantsPassage(this.sectionOf(assetId), mentionCount);
  }

  /** Ask for the passage of a page (once per page and search). */
  request(assetId: string) {
    if (this.#query === undefined || !this.#passagesOn || this.#requested.has(assetId)) {
      return;
    }
    this.#requested.add(assetId);
    this.#queue.push(assetId);
    if (this.#timer === undefined) {
      this.#timer = setTimeout(() => {
        this.#timer = undefined;
        void this.#flush();
      }, PASSAGE_BATCH_DELAY_MS);
    }
  }

  async #flush() {
    if (this.#running) {
      return;
    }
    this.#running = true;
    try {
      while (this.#queue.length > 0 && this.#query !== undefined) {
        const generation = this.#generation;
        const assetIds = this.#queue.splice(0, PASSAGE_BATCH_SIZE);
        try {
          const { items } = await searchDescriptionPassages({
            descriptionPassagesDto: { query: this.#query, assetIds },
          });
          if (generation !== this.#generation) {
            continue; // a newer search started meanwhile
          }
          for (const { assetId, start, end, text } of items) {
            this.#passages.set(assetId, { start, end, text });
          }
        } catch {
          // the highlight is an extra: on an error those pages simply show no passage
        }
      }
    } finally {
      this.#running = false;
    }
  }

  /** The passage of a page, only while `text` is still the text it was found in (an edit drops it). */
  passageFor(assetId: string, text: string | null | undefined): MentionRange | undefined {
    const passage = this.#passages.get(assetId);
    if (!passage || !text || text.slice(passage.start, passage.end) !== passage.text) {
      return undefined;
    }
    return { start: passage.start, end: passage.end };
  }
}

export const searchHighlightManager = new SearchHighlightManager();
