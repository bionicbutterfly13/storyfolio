<script lang="ts">
  // fork: album search - this album's page-text matches as the dated list (page text on the right, mention counter
  // with previous/next). The server scopes the search to the album; the hidden GalleryViewer provides the asset viewer
  // for these results, as on the search page and the tag page.
  import DatedResults from '$lib/components/dated-results/DatedResults.svelte';
  import GalleryViewer from '$lib/components/shared-components/gallery-viewer/GalleryViewer.svelte';
  import { assetMultiSelectManager } from '$lib/managers/asset-multi-select-manager.svelte';
  import { assetViewerManager } from '$lib/managers/asset-viewer-manager.svelte';
  import { journalFilterManager } from '$lib/managers/journal-filter-manager.svelte';
  import type { Viewport } from '$lib/managers/timeline-manager/types';
  import { searchAlbumPageText } from '$lib/utils/album-search';
  import { navigateToAsset } from '$lib/utils/asset-utils';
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
  let nextPage = $state(1);
  let isLoading = $state(false);
  let loaded = $state(false);
  let request = 0;
  const viewport: Viewport = $state({ width: 0, height: 0 });

  const loadPage = async (reset: boolean) => {
    if (reset) {
      assets = [];
      nextPage = 1;
      loaded = false;
    } else if (!nextPage || isLoading) {
      return;
    }
    const current = ++request;
    isLoading = true;
    try {
      const { assets: result } = await searchAlbumPageText(albumId, query, {
        page: nextPage,
        order,
        journal: journalFilterManager.filter,
      });
      if (current !== request) {
        return;
      }
      assets.push(...result.items);
      nextPage = Number(result.nextPage) || 0;
      loaded = true;
    } catch (error) {
      if (current === request) {
        handleError(error, $t('loading_search_results_failed'));
      }
    } finally {
      if (current === request) {
        isLoading = false;
      }
    }
  };

  $effect(() => {
    void albumId;
    void query;
    void order;
    void journalFilterManager.filter;
    untrack(() => void loadPage(true));
  });

  const terms = $derived(queryTerms(query));
</script>

<div class="pt-2" data-testid="album-search-results">
  {#if assets.length > 0}
    <DatedResults
      {assets}
      {terms}
      queryKey={`album:${albumId}|${query}|${journalFilterManager.filter}`}
      descending={order === AssetOrder.Desc}
      keys={!assetViewerManager.isViewing}
      {stickyClass}
      onOpen={(asset) => void navigateToAsset(asset)}
      onEndReached={() => void loadPage(false)}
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
