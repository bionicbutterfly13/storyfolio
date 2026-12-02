// fork: journal graph - the pages of an entity view (or of two entities together, `with`) by date, with their text,
// one page of results per scroll to the end. Only the newest list lands: a late answer for an earlier entity, order or
// `with` is dropped. The list is the array the hidden gallery holds too, so a page removed in the viewer (trashed,
// archived) leaves it as on the search page.
import { AssetOrder, type AssetResponseDto, getJournalGraphEntityPages } from '@immich/sdk';
import { handleError } from '$lib/utils/handle-error';

/** Pages per request (the tag page's dated list loads 100 at a time too). */
export const ENTITY_PAGE_SIZE = 100;

export type EntityPagesQuery = { id: number; withId?: number; order: AssetOrder };

export class JournalGraphEntityPages {
  assets = $state<AssetResponseDto[]>([]);
  isLoading = $state(false);
  /** the last load failed: the list offers "Retry" (loadMore) */
  failed = $state(false);
  /** pages in all, once the first answer came */
  total = $state<number>();
  #query: EntityPagesQuery | undefined;
  #nextPage = 0;
  #request = 0;
  readonly #errorMessage: () => string;

  constructor(errorMessage: () => string) {
    this.#errorMessage = errorMessage;
  }

  get hasMore() {
    return this.#nextPage > 0;
  }

  /** Start the list over (another entity, order or `with`) and load its first page. */
  reset(query: EntityPagesQuery) {
    this.#query = query;
    this.#request++;
    this.#nextPage = 1;
    this.assets = [];
    this.total = undefined;
    this.isLoading = false;
    this.failed = false;
    return this.loadMore();
  }

  /** The next page of results (a scroll to the end); nothing while one is on its way or after the last. */
  async loadMore() {
    const query = this.#query;
    if (!query || !this.#nextPage || this.isLoading) {
      return;
    }
    const request = this.#request;
    this.isLoading = true;
    this.failed = false;
    try {
      const { assets, total } = await getJournalGraphEntityPages({
        id: query.id,
        journalGraphEntityPagesDto: {
          page: this.#nextPage,
          size: ENTITY_PAGE_SIZE,
          order: query.order,
          ...(query.withId !== undefined && { withEntityId: query.withId }),
          withExif: true,
        },
      });
      if (request !== this.#request) {
        return;
      }
      // eslint-disable-next-line svelte/prefer-svelte-reactivity -- a lookup for this load, never rendered
      const known = new Set(this.assets.map(({ id }) => id));
      this.assets.push(...assets.items.filter(({ id }) => !known.has(id)));
      this.total = total;
      this.#nextPage = Number(assets.nextPage) || 0;
    } catch (error) {
      if (request === this.#request) {
        this.failed = true;
        handleError(error, this.#errorMessage());
      }
    } finally {
      if (request === this.#request) {
        this.isLoading = false;
      }
    }
  }
}
