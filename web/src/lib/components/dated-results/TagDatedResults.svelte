<script lang="ts">
  // fork: search results view - a tag's assets as the dated list (page text on the right, mentions of the tag name).
  // Loads through the metadata search (tagIds) with exif so the page text is present; the hidden GalleryViewer
  // provides the asset viewer for these results.
  import DatedResults from '$lib/components/dated-results/DatedResults.svelte';
  import GalleryViewer from '$lib/components/shared-components/gallery-viewer/GalleryViewer.svelte';
  import { assetMultiSelectManager } from '$lib/managers/asset-multi-select-manager.svelte';
  import { assetViewerManager } from '$lib/managers/asset-viewer-manager.svelte';
  import { journalFilterManager } from '$lib/managers/journal-filter-manager.svelte';
  import type { Viewport } from '$lib/managers/timeline-manager/types';
  import { navigateToAsset } from '$lib/utils/asset-utils';
  import { handleError } from '$lib/utils/handle-error';
  import { mentionTermsForTagPath } from '$lib/utils/mentions';
  import { AssetOrder, type AssetResponseDto, AssetVisibility, searchAssets } from '@immich/sdk';
  import { LoadingSpinner } from '@immich/ui';
  import { untrack } from 'svelte';
  import { t } from 'svelte-i18n';

  interface Props {
    tagId: string;
    path: string;
    order: AssetOrder;
  }

  let { tagId, path, order }: Props = $props();

  const PAGE_SIZE = 100;

  let assets = $state<AssetResponseDto[]>([]);
  let nextPage = $state(1);
  let isLoading = $state(false);
  let request = 0;
  const viewport: Viewport = $state({ width: 0, height: 0 });

  const loadPage = async (reset: boolean) => {
    if (reset) {
      assets = [];
      nextPage = 1;
    } else if (!nextPage || isLoading) {
      return;
    }
    const current = ++request;
    isLoading = true;
    try {
      const { assets: result } = await searchAssets({
        metadataSearchDto: {
          tagIds: [tagId],
          withExif: true,
          visibility: AssetVisibility.Timeline,
          order,
          page: nextPage,
          size: PAGE_SIZE,
          ...journalFilterManager.params,
        },
      });
      if (current !== request) {
        return;
      }
      assets.push(...result.items);
      nextPage = Number(result.nextPage) || 0;
    } catch (error) {
      if (current === request) {
        handleError(error, $t('errors.failed_to_load_assets'));
      }
    } finally {
      if (current === request) {
        isLoading = false;
      }
    }
  };

  $effect(() => {
    void tagId;
    void order;
    void journalFilterManager.requestFilter;
    untrack(() => void loadPage(true));
  });
</script>

<div class="px-2 pt-2">
  <DatedResults
    {assets}
    terms={mentionTermsForTagPath(path)}
    queryKey={`tag:${path}|${journalFilterManager.requestFilter}`}
    descending={order === AssetOrder.Desc}
    keys={!assetViewerManager.isViewing}
    onOpen={(asset) => void navigateToAsset(asset)}
    onEndReached={() => void loadPage(false)}
  />
  {#if isLoading}
    <div class="flex justify-center py-8"><LoadingSpinner size="large" /></div>
  {/if}
  <div class="hidden">
    <GalleryViewer {assets} assetInteraction={assetMultiSelectManager} {viewport} />
  </div>
</div>
