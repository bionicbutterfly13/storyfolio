// fork: search expand - a text search that, after its whole-word matches, adds the pages that hold a search term
// only inside a longer word (fork: search groups - bump -> bumping, speedbumper) and then the pages closest in
// meaning (page-text embeddings). Each asset is listed once, in the first group that found it; the groups follow each
// other, the first two in date order, the related pages by relevance. ('forms', words that start with a term, is the
// earlier middle group; no search uses it since 2026-11-22.) A search without a `related` fetcher has no related
// pages (fork: meaning search - the top-bar switch). fork: journal graph - a `connected` group between the contains
// group and the related pages: the pages that involve a person, place, event, group or thing the query names.
import type { AssetResponseDto } from '@immich/sdk';
import { groupByDay } from '$lib/utils/dated-results.svelte';

export type ResultSection = 'word' | 'forms' | 'partial' | 'connected' | 'related';

/** Display order of the groups. */
export const RESULT_SECTIONS: readonly ResultSection[] = ['word', 'forms', 'partial', 'connected', 'related'];

/**
 * How many related-by-meaning pages one load adds (the first batch loads on its own, later ones on request): 5 at a
 * time (20 before).
 */
export const RELATED_PAGE_SIZE = 5;

export type SearchPage = { items: AssetResponseDto[]; nextPage: string | null };

/** One page of a group's results; `page` starts at 1. A missing fetcher skips that group. */
export type SectionFetchers = {
  word: (page: number) => Promise<SearchPage>;
  forms?: (page: number) => Promise<SearchPage>;
  /** fork: search groups - terms inside longer words, whole-word matches left out (server: partialWords) */
  partial?: (page: number) => Promise<SearchPage>;
  /** fork: journal graph - pages involving an entity the query names (POST journal-graph/search) */
  connected?: (page: number) => Promise<SearchPage>;
  related?: (page: number) => Promise<SearchPage>;
};

type Sectioned = { id: string; localDateTime: string; fileCreatedAt?: string; originalFileName?: string };

/** Assets in display order: group by group, each group by date (oldest first unless `descending`). */
export const orderBySection = <T extends Sectioned>(
  assets: T[],
  sectionOf: (asset: T) => ResultSection | undefined,
  descending = false,
): T[] =>
  RESULT_SECTIONS.flatMap((section) =>
    groupByDay(
      assets.filter((asset) => (sectionOf(asset) ?? 'word') === section),
      descending,
    ).flatMap((group) => group.items),
  );

// A load that adds nothing new (e.g. a word-forms page that only repeats whole-word matches) moves on by itself,
// so the list never waits on a scroll that cannot happen; this caps the requests one load may make.
const MAX_REQUESTS_PER_LOAD = 10;

export class ExpandingSearch {
  readonly #stages: ResultSection[];
  readonly #fetchers: SectionFetchers;
  readonly #descending: boolean;
  #stage = 0;
  #page = 1;
  #items: AssetResponseDto[] = [];
  #relatedBatches = 0;
  /** the related group failed in a load that kept earlier pages; only a request tries it again */
  #failed = false;
  readonly #sections = new Map<string, ResultSection>();

  constructor(fetchers: SectionFetchers, { descending = false }: { descending?: boolean } = {}) {
    this.#fetchers = fetchers;
    this.#descending = descending;
    this.#stages = RESULT_SECTIONS.filter((section) => section === 'word' || fetchers[section] !== undefined);
  }

  /** Every group is exhausted. */
  get done() {
    return this.#stage >= this.#stages.length;
  }

  /** The group the next load reads from, or undefined when done. */
  get stage(): ResultSection | undefined {
    return this.#stages[this.#stage];
  }

  /**
   * Whether scrolling to the end may load more. Related pages are a ranked list without an end that matters: the
   * first batch comes on its own, more only through an explicit request (a "more related pages" button calling next).
   */
  get canAutoLoad() {
    // fork: meaning search - related pages sit apart under a divider; their first batch loads by itself, because the
    // top-bar switch is the request (before that only on a button under the list)
    return !this.done && !this.#failed && (this.stage !== 'related' || this.#relatedBatches === 0);
  }

  /** The group whose load failed while earlier pages stayed (the related group); only a request tries it again. */
  get failed(): ResultSection | undefined {
    return this.#failed ? this.stage : undefined;
  }

  /** All results so far in display order. */
  get items(): AssetResponseDto[] {
    return orderBySection(this.#items, (asset) => this.#sections.get(asset.id), this.#descending);
  }

  sectionOf = (asset: { id: string }): ResultSection | undefined => this.#sections.get(asset.id);

  count(section: ResultSection) {
    let total = 0;
    for (const value of this.#sections.values()) {
      if (value === section) {
        total++;
      }
    }
    return total;
  }

  /** Drop assets (deleted, archived) from the results. */
  remove(ids: Iterable<string>) {
    const gone = new Set(ids);
    this.#items = this.#items.filter((asset) => !gone.has(asset.id));
    for (const id of gone) {
      this.#sections.delete(id);
    }
  }

  /**
   * Load the next page of the current group; returns how many new assets it added. A group that ends here goes on to
   * the next one in the same load, so a short whole-word list shows its word forms and the first related pages at
   * once; a group with more pages waits for the next load (a scroll to the end). Related pages come one batch per
   * load, and only the first batch may share a load with the groups before it.
   */
  async next(): Promise<number> {
    let added = 0;
    for (let request = 0; request < MAX_REQUESTS_PER_LOAD && !this.done; request++) {
      const section = this.#stages[this.#stage];
      if (section === 'related' && request > 0 && this.#relatedBatches > 0) {
        break; // more related pages only on request (a load that starts in the related group)
      }
      let fetched: SearchPage;
      try {
        fetched = await this.#fetchers[section]!(this.#page);
      } catch (error) {
        // fork: journal graph - a failed graph request never blocks the groups after it: the connected group is left
        // out of this search (the console says why) and the load goes on to the related pages
        if (section === 'connected') {
          console.error('Journal graph search failed; its group is left out of this search', error);
          this.#stage++;
          this.#page = 1;
          continue;
        }
        // fork: meaning search - the first related batch shares a load with the word matches: when it fails (text
        // embedding off or down) the matches already found still show, and no scroll tries again; an explicit
        // request does, and shows the failure. With nothing else to show the failure is reported at once.
        if (section === 'related' && request > 0 && this.#items.length > 0) {
          this.#failed = true;
          break;
        }
        throw error;
      }
      const { items, nextPage } = fetched;
      this.#failed = false;
      if (section === 'related') {
        this.#relatedBatches++;
      }
      const hasMore = !!nextPage && items.length > 0;
      if (hasMore) {
        this.#page++;
      } else {
        this.#stage++;
        this.#page = 1;
      }
      for (const asset of items) {
        if (this.#sections.has(asset.id)) {
          continue;
        }
        this.#sections.set(asset.id, section);
        this.#items.push(asset);
        added++;
      }
      // a page with new results and more pages behind it waits for the next scroll (a page that only repeated
      // earlier groups goes on, or the list would wait for a scroll that adds nothing)
      if (section === 'related' || (hasMore && added > 0)) {
        break;
      }
    }
    return added;
  }
}
