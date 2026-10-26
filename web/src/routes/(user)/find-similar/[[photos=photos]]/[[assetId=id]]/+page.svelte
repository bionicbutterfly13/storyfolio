<script lang="ts">
  // fork: find similar (set-based CLIP search)
  import { page } from '$app/state';
  import UserPageLayout from '$lib/components/layouts/UserPageLayout.svelte';
  import GalleryViewer from '$lib/components/shared-components/gallery-viewer/GalleryViewer.svelte';
  import AssetSelectControlBar from '$lib/components/timeline/AssetSelectControlBar.svelte';
  import { assetMultiSelectManager } from '$lib/managers/asset-multi-select-manager.svelte';
  import type { Viewport } from '$lib/managers/timeline-manager/types';
  import { addAssetsToAlbums } from '$lib/services/album.service';
  import { getAssetBulkActions } from '$lib/services/asset.service';
  import { getFindSimilarReference } from '$lib/utils/find-similar';
  import RotateAction from '$lib/components/timeline/actions/RotateAction.svelte';
  import { handleError } from '$lib/utils/handle-error';
  import { toTimelineAsset } from '$lib/utils/timeline-util';
  import {
    type AlbumResponseDto,
    type AssetResponseDto,
    AssetTypeEnum,
    getAlbumInfo,
    searchSimilar,
    SimilarSearchMode,
    type SimilarSearchResponseDto,
  } from '@immich/sdk';
  import {
    ActionButton,
    Button,
    CommandPaletteDefaultProvider,
    Field,
    Icon,
    IconButton,
    LoadingSpinner,
    Select,
    Text,
  } from '@immich/ui';
  import { mdiImageOffOutline, mdiPlus, mdiSelectAll } from '@mdi/js';
  import { t } from 'svelte-i18n';
  import { onDestroy, untrack } from 'svelte';
  import type { PageData } from './$types';

  type Props = {
    data: PageData;
  };

  let { data }: Props = $props();

  const viewport: Viewport = $state({ width: 0, height: 0 });

  let mode = $state<SimilarSearchMode>(SimilarSearchMode.Average);
  let type = $state<AssetTypeEnum | 'all'>('all');
  let size = $state('100');

  let album = $state<AlbumResponseDto>();
  let response = $state<SimilarSearchResponseDto>();
  let assets = $state<AssetResponseDto[]>([]);
  let isLoading = $state(false);
  let referenceLost = $state(false);
  let isAddingToAlbum = $state(false);
  let requestId = 0;

  onDestroy(() => {
    requestId++;
    assetMultiSelectManager.clear();
  });

  const albumId = $derived(page.url.searchParams.get('albumId') ?? undefined);
  const ref = $derived(page.url.searchParams.get('ref') ?? undefined);
  const assetIds = $derived(ref ? getFindSimilarReference(ref) : undefined);

  const load = async () => {
    const currentRequest = ++requestId;
    assetMultiSelectManager.clear();
    response = undefined;
    assets = [];
    referenceLost = !albumId && !assetIds;
    if (referenceLost) {
      response = undefined;
      assets = [];
      isLoading = false;
      return;
    }

    isLoading = true;
    try {
      const result = await searchSimilar({
        similarSearchDto: {
          ...(albumId ? { albumId } : { assetIds }),
          mode,
          size: Number(size),
          type: type === 'all' ? undefined : type,
        },
      });
      if (currentRequest !== requestId) {
        return;
      }
      response = result;
      assets = result.items.map(({ asset }) => asset);
    } catch (error) {
      if (currentRequest === requestId) {
        handleError(error, $t('errors.something_went_wrong'));
      }
    } finally {
      if (currentRequest === requestId) {
        isLoading = false;
      }
    }
  };

  // re-run when the reference set or any option changes (not when the asset viewer opens)
  $effect(() => {
    void [albumId, ref, mode, type, size];
    void untrack(load);
  });

  $effect(() => {
    const id = albumId;
    let cancelled = false;
    album = undefined;
    if (id) {
      getAlbumInfo({ id })
        .then((result) => {
          if (!cancelled) {
            album = result;
          }
        })
        .catch((error) => {
          if (!cancelled) {
            handleError(error, $t('errors.something_went_wrong'));
          }
        });
    }
    return () => {
      cancelled = true;
    };
  });

  const handleSelectAll = () => {
    assetMultiSelectManager.selectAssets(assets.map((asset) => toTimelineAsset(asset)));
  };

  const handleAddToSourceAlbum = async () => {
    if (!album || isAddingToAlbum || !assetMultiSelectManager.selectionActive) {
      return;
    }
    isAddingToAlbum = true;
    try {
      await addAssetsToAlbums(
        [album.id],
        assetMultiSelectManager.assets.map(({ id }) => id),
        { notify: true },
      );
    } finally {
      isAddingToAlbum = false;
    }
  };
</script>

<UserPageLayout title={data.meta.title}>
  <section class="flex flex-col gap-3 px-4 pt-2 pb-4">
    <Text color="muted">
      {#if album}
        {$t('find_similar_based_on_album', { values: { album: album.albumName } })}
      {:else if assetIds}
        {$t('find_similar_based_on_selection', { values: { count: assetIds.length } })}
      {/if}
    </Text>

    <div class="flex flex-wrap items-end gap-4">
      <Field label={$t('find_similar_match')} class="w-64">
        <Select
          bind:value={mode}
          options={[
            { label: $t('find_similar_match_average'), value: SimilarSearchMode.Average },
            { label: $t('find_similar_match_union'), value: SimilarSearchMode.Union },
          ]}
        />
      </Field>
      <Field label={$t('type')} class="w-40">
        <Select
          bind:value={type}
          options={[
            { label: $t('all'), value: 'all' },
            { label: $t('photos'), value: AssetTypeEnum.Image },
            { label: $t('videos'), value: AssetTypeEnum.Video },
          ]}
        />
      </Field>
      <Field label={$t('find_similar_result_limit')} class="w-32">
        <Select bind:value={size} options={['50', '100', '200', '500']} />
      </Field>
    </div>

    {#if response}
      <Text size="small" color="muted">
        {$t('find_similar_results', { values: { count: assets.length } })}
        {#if response.referencesUsed < response.referenceCount - response.missingEmbeddingCount}
          · {$t('find_similar_sampled', {
            values: { used: response.referencesUsed, total: response.referenceCount - response.missingEmbeddingCount },
          })}
        {/if}
        {#if response.missingEmbeddingCount > 0}
          · {$t('find_similar_missing_embeddings', { values: { count: response.missingEmbeddingCount } })}
        {/if}
      </Text>
    {/if}
  </section>

  <section class="px-4" bind:clientHeight={viewport.height} bind:clientWidth={viewport.width}>
    {#if referenceLost}
      <Text>{$t('find_similar_reference_lost')}</Text>
    {:else if isLoading}
      <div class="flex items-center justify-center py-16">
        <LoadingSpinner size="giant" />
      </div>
    {:else if assets.length > 0}
      <GalleryViewer
        {assets}
        assetInteraction={assetMultiSelectManager}
        {viewport}
        showArchiveIcon={true}
        showSelectCheckbox={true}
      />
    {:else if response}
      <div class="flex min-h-[40vh] w-full flex-col place-content-center items-center text-center">
        <Icon icon={mdiImageOffOutline} size="3.5em" />
        <p class="mt-5 text-3xl font-medium">{$t('no_results')}</p>
      </div>
    {/if}
  </section>
</UserPageLayout>

{#if assetMultiSelectManager.selectionActive}
  <div class="fixed inset-s-0 top-0 z-2 w-full">
    <AssetSelectControlBar>
      {@const Actions = getAssetBulkActions($t)}
      <CommandPaletteDefaultProvider name={$t('assets')} actions={Object.values(Actions)} />
      <IconButton
        shape="round"
        color="secondary"
        variant="ghost"
        aria-label={$t('select_all')}
        icon={mdiSelectAll}
        onclick={handleSelectAll}
      />
      {#if album}
        <Button size="small" leadingIcon={mdiPlus} disabled={isAddingToAlbum} onclick={handleAddToSourceAlbum}>
          {$t('find_similar_add_to_album', { values: { album: album.albumName } })}
        </Button>
      {/if}
      <ActionButton action={Actions.AddToAlbum} />
      <RotateAction />
    </AssetSelectControlBar>
  </div>
{/if}
