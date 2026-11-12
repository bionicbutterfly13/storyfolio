<script lang="ts">
  // fork: imports view - one import run: exactly the assets it created (New), updated in place (Updated) and held
  // (Held), each opening the normal asset viewer. The All / Journals only / Photos only switch does not apply here.
  import { afterNavigate, beforeNavigate } from '$app/navigation';
  import { page } from '$app/state';
  import UserPageLayout from '$lib/components/layouts/UserPageLayout.svelte';
  import GalleryViewer from '$lib/components/shared-components/gallery-viewer/GalleryViewer.svelte';
  import { assetMultiSelectManager } from '$lib/managers/asset-multi-select-manager.svelte';
  import type { Viewport } from '$lib/managers/timeline-manager/types';
  import { Route } from '$lib/route';
  import {
    IMPORT_GROUP_LABEL_KEYS,
    IMPORT_GROUPS,
    groupAssets,
    groupCount,
    heldWithoutAsset,
    importKindLabelKey,
    parseImportGroup,
    pickImportGroup,
    writtenTime,
  } from '$lib/utils/import-runs';
  import { isAssetViewerRoute } from '$lib/utils/navigation';
  import { AssetOrder } from '@immich/sdk';
  import { Icon, Text } from '@immich/ui';
  import { mdiAlertOutline, mdiArrowLeft, mdiImageOffOutline } from '@mdi/js';
  import { t } from 'svelte-i18n';
  import type { PageData } from './$types';

  type Props = {
    data: PageData;
  };

  let { data }: Props = $props();

  const run = $derived(data.run);
  const group = $derived(pickImportGroup(run, parseImportGroup(page.url.searchParams.get('group'))));
  const assets = $derived(groupAssets(run, group));
  const heldNames = $derived(heldWithoutAsset(run));

  const viewport: Viewport = $state({ width: 0, height: 0 });
  let scrollContainer: HTMLElement | undefined = $state();
  let savedScrollTop = 0;

  beforeNavigate(({ to }) => {
    if (isAssetViewerRoute(to)) {
      savedScrollTop = scrollContainer?.scrollTop ?? 0;
    }
  });

  afterNavigate(({ from }) => {
    assetMultiSelectManager.clear();
    if (isAssetViewerRoute(from) && scrollContainer) {
      scrollContainer.scrollTop = savedScrollTop;
    }
  });
</script>

<UserPageLayout title={data.meta.title}>
  <section
    class="h-[calc(100%-(--spacing(4)))] immich-scrollbar overflow-auto px-4 pb-12"
    bind:this={scrollContainer}
    data-testid="import-run-page"
    data-run-id={run.id}
  >
    <a href={Route.imports()} class="mb-2 inline-flex items-center gap-1 text-sm text-primary hover:underline">
      <Icon icon={mdiArrowLeft} size="16" />
      {$t('imports_all_runs')}
    </a>

    <div class="mb-3 flex flex-col gap-1">
      <Text size="small" color="muted">
        {$t(importKindLabelKey(run.kind))} · {run.startedAt.slice(0, 10)}
        {writtenTime(run.startedAt)}{#if run.finishedAt}–{writtenTime(run.finishedAt)}{/if} · {run.status}
      </Text>
      {#if run.source}
        <Text size="tiny" color="muted" class="font-mono break-all">{run.source}</Text>
      {/if}
      <Text size="small" color="muted">{$t('imports_filter_note')}</Text>
    </div>

    <nav class="mb-4 flex flex-wrap gap-2" aria-label={$t('imports_groups')}>
      {#each IMPORT_GROUPS as item (item)}
        <a
          href={Route.viewImportRun({ id: run.id }, { group: item })}
          class="rounded-full border px-4 py-1.5 text-sm {item === group
            ? 'border-primary bg-primary text-light'
            : 'border-gray-300 hover:bg-subtle dark:border-gray-600'}"
          aria-current={item === group ? 'page' : undefined}
          data-testid="import-group-tab"
          data-group={item}
        >
          {$t(IMPORT_GROUP_LABEL_KEYS[item])} ({groupCount(run, item)})
        </a>
      {/each}
      <span
        class="inline-flex items-center gap-1 px-2 py-1.5 text-sm {run.problems.length > 0 ? 'text-warning' : ''}"
        data-testid="import-problem-count"
      >
        {#if run.problems.length > 0}
          <Icon icon={mdiAlertOutline} size="16" />
        {/if}
        {$t('imports_count_problems', { values: { count: run.problems.length } })}
      </span>
    </nav>

    {#if assets.length > 0}
      <div bind:clientHeight={viewport.height} bind:clientWidth={viewport.width} data-testid="import-group-grid">
        {#key group}
          <GalleryViewer
            {assets}
            assetInteraction={assetMultiSelectManager}
            {viewport}
            showAssetName={true}
            dateOrder={AssetOrder.Asc}
            disableAssetSelect
          />
        {/key}
      </div>
    {:else if group !== 'held' || heldNames.length === 0}
      <div class="flex min-h-[20vh] w-full flex-col place-content-center items-center text-center">
        <Icon icon={mdiImageOffOutline} size="2.5em" />
        <p class="mt-3 text-lg">{$t('imports_group_empty')}</p>
      </div>
    {/if}

    {#if group === 'held' && run.held.length > 0}
      <div class="mt-6" data-testid="import-held-list">
        <h2 class="mb-2 font-medium">{$t('imports_held_pages')}</h2>
        <ul class="flex flex-col gap-1 text-sm">
          {#each run.held as item, index (item.name + index)}
            <li>
              {#if item.assetId}
                <a class="font-mono text-primary hover:underline" href={Route.viewAsset({ id: item.assetId })}
                  >{item.name}</a
                >
              {:else}
                <span class="font-mono">{item.name}</span>
              {/if}
              {#if item.reason}<span class="text-gray-500 dark:text-gray-400"> — {item.reason}</span>{/if}
            </li>
          {/each}
        </ul>
      </div>
    {/if}

    {#if run.problems.length > 0}
      <div class="mt-6" data-testid="import-problems">
        <h2 class="mb-2 font-medium">{$t('imports_problems')}</h2>
        <ul class="flex flex-col gap-1 font-mono text-sm">
          {#each run.problems as problem, index (index)}
            <li>{problem}</li>
          {/each}
        </ul>
      </div>
    {/if}

    {#if run.notes.length > 0}
      <div class="mt-6" data-testid="import-notes">
        <h2 class="mb-2 font-medium">{$t('imports_notes')}</h2>
        <ul class="flex flex-col gap-1 text-sm">
          {#each run.notes as note, index (index)}
            <li>{note}</li>
          {/each}
        </ul>
      </div>
    {/if}

    {#if run.missing > 0}
      <Text size="small" color="muted" class="mt-6" data-testid="import-missing">
        {$t('imports_missing', { values: { count: run.missing } })}
      </Text>
    {/if}
  </section>
</UserPageLayout>
