// fork: sequence navigation — Command-click on the viewer's ‹ › buttons jumps to the asset's
// neighbour in the main Photos timeline order instead of the current result set. Plain clicks and
// arrow keys never come through here.
import { getSequenceNeighbours, type SequenceNeighboursResponseDto } from '@immich/sdk';
import { toastManager } from '@immich/ui';
import { t } from 'svelte-i18n';
import { get } from 'svelte/store';
import { JournalFilter, journalFilterManager, journalParams } from '$lib/managers/journal-filter-manager.svelte';
// fork: journal filter
import { handleError } from '$lib/utils/handle-error';
import { journalFilterAppliesTo } from '$lib/utils/journal-filter';
// fork: journal filter
import { navigate } from '$lib/utils/navigation';

/** › = later in time, ‹ = earlier, whatever order the current view is sorted in. */
export type SequenceDirection = 'next' | 'previous';

/** Only Command-click (metaKey) triggers sequence navigation; Ctrl-click keeps its default behaviour. */
export const isSequenceClick = (event: MouseEvent) => event.metaKey;

/** The viewer's cursor must stay on an asset this long before an edge lookup is sent. */
export const SEQUENCE_LOOKUP_DELAY_MS = 250;

const isAbortError = (error: unknown) => error instanceof DOMException && error.name === 'AbortError';

/** fork: journal filter - the filter for the page the viewer is on: All where the switch does not apply (trash, ...) */
const effectiveJournalFilter = () =>
  journalFilterAppliesTo(globalThis.location?.pathname) ? journalFilterManager.requestFilter : JournalFilter.All;

export class SequenceNavigation {
  /** neighbours of the asset the viewer settled on, used to show the dimmed sequence-only ‹ › */
  #settled = $state<{ id: string; neighbours: SequenceNeighboursResponseDto; filter: string }>();
  /** one request per asset; a click awaits the pending lookup instead of starting another */
  // eslint-disable-next-line svelte/prefer-svelte-reactivity -- request cache, not rendered state
  #lookups = new Map<string, Promise<SequenceNeighboursResponseDto>>();
  #abort = new AbortController();
  #timer: ReturnType<typeof setTimeout> | undefined;
  #currentId: string | undefined;

  /**
   * The viewer's cursor moved (or finished loading). At a result-set edge, look up the sequence
   * neighbours once the cursor has stayed on `assetId` for SEQUENCE_LOOKUP_DELAY_MS.
   */
  track(assetId: string, edges: { next: boolean; previous: boolean }) {
    // fork: journal filter - read synchronously, so the caller's effect re-tracks when the filter changes
    const filter = effectiveJournalFilter();
    clearTimeout(this.#timer);
    this.#timer = undefined;
    if (this.#currentId !== assetId) {
      this.#currentId = assetId;
      for (const id of this.#lookups.keys()) {
        if (id !== assetId && !id.startsWith(`${assetId}:`)) {
          this.#lookups.delete(id);
        }
      }
    }
    if (!edges.next && !edges.previous) {
      return;
    }
    this.#timer = setTimeout(() => {
      this.#timer = undefined;
      if (this.#currentId !== assetId) {
        return;
      }
      this.lookup(assetId)
        .then((neighbours) => {
          if (this.#currentId === assetId) {
            this.#settled = { id: assetId, neighbours, filter };
          }
        })
        .catch(() => {});
    }, SEQUENCE_LOOKUP_DELAY_MS);
  }

  /** The settled lookup's neighbour of `assetId`, if any (never another asset's). */
  neighbour(assetId: string, direction: SequenceDirection) {
    // fork: journal filter - a lookup made under another filter is stale
    return this.#settled?.id === assetId && this.#settled.filter === effectiveJournalFilter()
      ? this.#settled.neighbours[direction]
      : undefined;
  }

  lookup(assetId: string) {
    // fork: journal filter - neighbours depend on the filter, so it is part of the cache key; All sends no parameter
    const params = journalParams(effectiveJournalFilter());
    const key = params.journal ? `${assetId}:${params.journal}` : assetId;
    let lookup = this.#lookups.get(key);
    if (!lookup) {
      lookup = getSequenceNeighbours({ id: assetId, ...params }, { signal: this.#abort.signal });
      lookup.catch(() => this.#lookups.delete(key));
      this.#lookups.set(key, lookup);
    }
    return lookup;
  }

  /** Command-click: go to the timeline neighbour of `assetId`, unless the viewer has moved on meanwhile. */
  async navigate(assetId: string, direction: SequenceDirection) {
    try {
      const neighbours = await this.lookup(assetId);
      if (this.#currentId !== undefined && this.#currentId !== assetId) {
        return;
      }
      const targetId = neighbours[direction];
      if (!targetId) {
        toastManager.info(get(t)(direction === 'next' ? 'sequence_nav_no_next' : 'sequence_nav_no_previous'));
        return;
      }
      await navigate({ targetRoute: 'current', assetId: targetId });
    } catch (error) {
      if (!isAbortError(error) && !this.#abort.signal.aborted) {
        handleError(error, get(t)('error_while_navigating'));
      }
    }
  }

  /** Viewer closed: cancel the pending timer and abort in-flight requests. */
  destroy() {
    clearTimeout(this.#timer);
    this.#abort.abort();
    this.#lookups.clear();
  }
}
