<script lang="ts">
  // fork: album search - this album's page-text matches as the dated list (page text on the right, mention counter
  // with previous/next). The server scopes the search to the album; the hidden GalleryViewer provides the asset viewer
  // for these results, as on the search page and the tag page.
  // fork: search expand, meaning search - with the meaning search on (default; the switch above the list) the list
  // has two labelled groups: whole-word matches in date order, then the pages closest in meaning under a red line.
  // The viewer arrows follow the list as shown.
  // fork: journal graph - when the user has a graph (GET journal-graph/status) the album's pages connected through
  // the people, places and events the query names come between them.
  import DatedResults from '$lib/components/dated-results/DatedResults.svelte';
  import MeaningSearchToggle from '$lib/components/dated-results/MeaningSearchToggle.svelte';
  import GalleryViewer from '$lib/components/shared-components/gallery-viewer/GalleryViewer.svelte';
  import { assetMultiSelectManager } from '$lib/managers/asset-multi-select-manager.svelte';
  import { assetViewerManager } from '$lib/managers/asset-viewer-manager.svelte';
  import { journalFilterManager } from '$lib/managers/journal-filter-manager.svelte';
  import { journalGraphManager } from '$lib/managers/journal-graph-manager.svelte';
  import { meaningSearchManager } from '$lib/managers/meaning-search-manager.svelte';
  import type { Viewport } from '$lib/managers/timeline-manager/types';
  import { albumSearchFetchers } from '$lib/utils/album-search';
  import { navigateToAsset } from '$lib/utils/asset-utils';
  import { ExpandingSearch } from '$lib/utils/expanding-search';
  import { handleError } from '$lib/utils/handle-error';
  import { queryTerms } from '$lib/utils/mentions';
  import { AssetOrder, type AssetResponseDto, type JournalGraphSearchEntityDto } from '@immich/sdk';
  import { Icon, LoadingSpinner } from '@immich/ui';
  import { mdiImageOffOutline } from '@mdi/js';
  import { untrack } from 'svelte';
  import { t } from 'svelte-i18n';

  interface Props {
    albumId: string;
    query: string;
    order: AssetOrder;
    stickyClass?: string;
  }

  let { albumId, query, order, stickyClass = 'top-0' }: Props = $props();

  let assets = $state<AssetResponseDto[]>([]);
  let isLoading = $state(false);
  let loaded = $state(false);
  let canLoadMoreRelated = $state(false);
  // fork: journal graph
  let graphSearch = $derived(journalGraphManager.available);
  let connectedEntities = $state<JournalGraphSearchEntityDto[]>([]);
  let connectedFailed = $state(false);
  // the search of the current query; a newer one replaces it, and a reply for the old one is dropped
  let search: ExpandingSearch | undefined;
  const viewport: Viewport = $state({ width: 0, height: 0 });

  /**
   * `request`: the "more related pages" button (fork: journal graph - or the graph's "Retry"); otherwise a scroll to
   * the end (never loads past the first related batch).
   */
  const load = async (reset: boolean, { request = false } = {}) => {
    if (reset) {
      const connected = await journalGraphManager.ensure(); // fork: journal graph - asked once
      const fresh: ExpandingSearch = new ExpandingSearch(
        albumSearchFetchers(albumId, query, {
          order,
          journal: journalFilterManager.requestFilter,
          meaning: meaningSearchManager.enabled,
          connected,
          onEntities: (entities) => {
            if (search === fresh) {
              connectedEntities = entities;
            }
          },
        }),
        { descending: order === AssetOrder.Desc },
      );
      search = fresh;
      assets = [];
      loaded = false;
      canLoadMoreRelated = false;
      connectedEntities = [];
      connectedFailed = false;
    } else if (
      !search ||
      isLoading ||
      (request ? search.stage !== 'related' && search.failed === undefined : !search.canAutoLoad)
    ) {
      return;
    }
    const current = search;
    isLoading = true;
    try {
      await current.next();
      if (current !== search) {
        return;
      }
      assets = current.items;
      canLoadMoreRelated = current.stage === 'related' && !current.canAutoLoad;
      connectedFailed = current.failed === 'connected';
      loaded = true;
    } catch (error) {
      if (current === search) {
        handleError(error, $t('loading_search_results_failed'));
      }
    } finally {
      if (current === search) {
        isLoading = false;
      }
    }
  };

  $effect(() => {
    void albumId;
    void query;
    void order;
    void journalFilterManager.requestFilter;
    void meaningSearchManager.enabled;
    untrack(() => void load(true));
  });

  const terms = $derived(queryTerms(query));
  const sectionOf = (asset: AssetResponseDto) => search?.sectionOf(asset);
</script>

<div class="pt-2" data-testid="album-search-results">
  <div class="mb-2 flex justify-center">
    <MeaningSearchToggle />
  </div>
  {#if assets.length > 0}
    <DatedResults
      {assets}
      {terms}
      queryKey={`album:${albumId}|${query}|${journalFilterManager.requestFilter}|${meaningSearchManager.enabled ? 'meaning' : 'words'}`}
      descending={order === AssetOrder.Desc}
      keys={!assetViewerManager.isViewing}
      {stickyClass}
      sectionOf={meaningSearchManager.enabled || graphSearch ? sectionOf : undefined}
      onOpen={(asset) => void navigateToAsset(asset)}
      onEndReached={() => void load(false)}
      onMoreRelated={canLoadMoreRelated ? () => void load(false, { request: true }) : undefined}
      {connectedEntities}
      onRetryConnected={connectedFailed ? () => void load(false, { request: true }) : undefined}
    />
  {:else if loaded && !isLoading}
    <div
      class="flex min-h-[40vh] w-full place-content-center items-center dark:text-white"
      data-testid="album-search-empty"
    >
      <div class="flex flex-col content-center items-center text-center">
        <Icon icon={mdiImageOffOutline} size="3.5em" />
        <p class="mt-5 text-2xl font-medium">{$t('no_results')}</p>
        <p class="text-base font-normal">{$t('album_search_no_match', { values: { query } })}</p>
      </div>
    </div>
  {/if}
  {#if isLoading}
    <div class="flex justify-center py-8"><LoadingSpinner size="large" /></div>
  {/if}
  <div class="hidden">
    <GalleryViewer {assets} assetInteraction={assetMultiSelectManager} {viewport} dateOrder={order} />
  </div>
</div>
