<script lang="ts">
  // fork: album search - this album's page-text matches as the dated list (page text on the right, mention counter
  // with previous/next). The server scopes the search to the album; the hidden GalleryViewer provides the asset viewer
  // for these results, as on the search page and the tag page.
  // fork: search expand - with the expanded search on (default) the list has three labelled groups: whole-word
  // matches, word forms (zest -> zestful, zesty), then the pages closest in meaning; each group in date order. The
  // viewer arrows follow the list as shown.
  import DatedResults from '$lib/components/dated-results/DatedResults.svelte';
  import SearchExpandToggle from '$lib/components/dated-results/SearchExpandToggle.svelte';
  import GalleryViewer from '$lib/components/shared-components/gallery-viewer/GalleryViewer.svelte';
  import { assetMultiSelectManager } from '$lib/managers/asset-multi-select-manager.svelte';
  import { assetViewerManager } from '$lib/managers/asset-viewer-manager.svelte';
  import { journalFilterManager } from '$lib/managers/journal-filter-manager.svelte';
  import { searchExpandManager } from '$lib/managers/search-expand-manager.svelte';
  import type { Viewport } from '$lib/managers/timeline-manager/types';
  import { albumSearchFetchers } from '$lib/utils/album-search';
  import { navigateToAsset } from '$lib/utils/asset-utils';
  import { ExpandingSearch } from '$lib/utils/expanding-search';
  import { handleError } from '$lib/utils/handle-error';
  import { queryTerms } from '$lib/utils/mentions';
  import { AssetOrder, type AssetResponseDto } from '@immich/sdk';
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
  // the search of the current query; a newer one replaces it, and a reply for the old one is dropped
  let search: ExpandingSearch | undefined;
  const viewport: Viewport = $state({ width: 0, height: 0 });

  /** `related`: the "more related pages" button; otherwise a scroll to the end (never loads past the first batch). */
  const load = async (reset: boolean, { related = false } = {}) => {
    if (reset) {
      search = new ExpandingSearch(
        albumSearchFetchers(albumId, query, {
          order,
          journal: journalFilterManager.requestFilter,
          expanded: searchExpandManager.expanded,
        }),
        { descending: order === AssetOrder.Desc },
      );
      assets = [];
      loaded = false;
      canLoadMoreRelated = false;
    } else if (!search || isLoading || (related ? search.stage !== 'related' : !search.canAutoLoad)) {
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
    void searchExpandManager.mode;
    untrack(() => void load(true));
  });

  const terms = $derived(queryTerms(query));
  const sectionOf = (asset: AssetResponseDto) => search?.sectionOf(asset);
</script>

<div class="pt-2" data-testid="album-search-results">
  <div class="mb-2 flex justify-center">
    <SearchExpandToggle />
  </div>
  {#if assets.length > 0}
    <DatedResults
      {assets}
      {terms}
      queryKey={`album:${albumId}|${query}|${journalFilterManager.requestFilter}|${searchExpandManager.mode}`}
      descending={order === AssetOrder.Desc}
      keys={!assetViewerManager.isViewing}
      {stickyClass}
      sectionOf={searchExpandManager.expanded ? sectionOf : undefined}
      wordForms={searchExpandManager.expanded}
      onOpen={(asset) => void navigateToAsset(asset)}
      onEndReached={() => void load(false)}
      onMoreRelated={canLoadMoreRelated ? () => void load(false, { related: true }) : undefined}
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
