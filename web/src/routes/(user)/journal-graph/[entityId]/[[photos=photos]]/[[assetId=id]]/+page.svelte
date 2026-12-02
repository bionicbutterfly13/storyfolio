<script lang="ts">
  // fork: journal graph - the entity view: a person, place, event, group or thing of the journal graph, its other
  // names, the entities it connects to, and the pages that name it (or, with `?with=`, the pages of both) in the
  // dated list the search page uses. A page opens in the viewer at /journal-graph/<id>/photos/<assetId>; the hidden
  // GalleryViewer owns the viewer, and closing it returns to the list.
  import DatedResults from '$lib/components/dated-results/DatedResults.svelte';
  import UserPageLayout from '$lib/components/layouts/UserPageLayout.svelte';
  import GalleryViewer from '$lib/components/shared-components/gallery-viewer/GalleryViewer.svelte';
  import { assetMultiSelectManager } from '$lib/managers/asset-multi-select-manager.svelte';
  import { assetViewerManager } from '$lib/managers/asset-viewer-manager.svelte';
  import { JournalGraphEntityPages } from '$lib/managers/journal-graph-entity-pages.svelte';
  import { searchOrderManager } from '$lib/managers/search-order-manager.svelte';
  import type { Viewport } from '$lib/managers/timeline-manager/types';
  import { Route } from '$lib/route';
  import { locale } from '$lib/stores/preferences.store';
  import { navigateToAsset } from '$lib/utils/asset-utils';
  import {
    ALIASES_SHOWN,
    capList,
    connectionTypeTexts,
    CONNECTIONS_SHOWN,
    entityLabel,
    entityPageSummary,
    isEntityType,
  } from '$lib/utils/journal-graph';
  import { AssetOrder } from '@immich/sdk';
  import { Button, Icon, LoadingSpinner, Text } from '@immich/ui';
  import { mdiImageOffOutline, mdiSortCalendarAscending, mdiSortCalendarDescending } from '@mdi/js';
  import { untrack } from 'svelte';
  import { t } from 'svelte-i18n';
  import type { PageData } from './$types';

  type Props = {
    data: PageData;
  };

  let { data }: Props = $props();

  // `?with=` names an entity that is not there: the pair is not found, never the first entity's whole list
  const entity = $derived(data.withMissing ? undefined : data.entity);
  const withEntity = $derived(data.withEntity);
  // primitives: the layout data changes when the viewer opens a page, the list must not start over then
  const entityId = $derived(entity?.id);
  const withId = $derived(data.withEntity?.id);

  const viewport: Viewport = $state({ width: 0, height: 0 });
  const pages = new JournalGraphEntityPages(() => $t('errors.failed_to_load_assets'));

  let showAllAliases = $state(false);
  let showAllConnections = $state(false);
  const aliases = $derived(capList(entity?.aliases ?? [], ALIASES_SHOWN, showAllAliases));
  const connections = $derived(capList(entity?.connections ?? [], CONNECTIONS_SHOWN, showAllConnections));
  const summary = $derived(entity ? entityPageSummary(entity, $locale) : undefined);
  const typeLabel = (type: string) => (isEntityType(type) ? $t(`journal_graph_type_${type}`) : type);

  $effect(() => {
    const id = entityId;
    const other = withId;
    const order = searchOrderManager.order;
    untrack(() => {
      showAllAliases = false;
      showAllConnections = false;
      if (id !== undefined) {
        void pages.reset({ id, withId: other, order });
      }
    });
  });
</script>

<UserPageLayout title={data.meta.title}>
  {#if entity}
    <section class="mx-auto flex w-full max-w-6xl flex-col gap-2 px-4 pt-2 pb-4" data-testid="entity-header">
      <h1 class="text-2xl font-semibold text-black dark:text-white">{entityLabel(entity, $t)}</h1>
      <Text color="muted" data-testid="entity-type-kind">
        {typeLabel(entity.type)}{entity.kind ? ` · ${entity.kind}` : ''}
      </Text>
      {#if entity.aliases.length > 0}
        <p class="text-sm text-immich-fg dark:text-immich-dark-fg" data-testid="entity-aliases">
          {$t('journal_graph_also_written_as', { values: { names: aliases.shown.join(', ') } })}
          {#if aliases.hidden > 0}
            <button type="button" class="ms-1 text-primary hover:underline" onclick={() => (showAllAliases = true)}>
              {$t('journal_graph_more', { values: { count: aliases.hidden } })}
            </button>
          {/if}
        </p>
      {/if}
      {#if entity.note}
        <p class="text-base text-immich-fg dark:text-immich-dark-fg" data-testid="entity-note">{entity.note}</p>
      {/if}
      {#if summary}
        <Text size="small" color="muted" data-testid="entity-pages">
          {#if summary.first && summary.last}
            {$t('journal_graph_page_range', {
              values: { count: summary.count, first: summary.first, last: summary.last },
            })}
          {:else if summary.first}
            {$t('journal_graph_page_day', { values: { count: summary.count, date: summary.first } })}
          {:else}
            {$t('date_group_page_count', { values: { count: summary.count } })}
          {/if}
        </Text>
      {/if}

      {#if connections.shown.length > 0}
        <h2 class="mt-4 text-lg font-semibold text-black dark:text-white">{$t('journal_graph_connections')}</h2>
        <ul class="flex flex-col gap-1.5 text-sm text-immich-fg dark:text-immich-dark-fg">
          {#each connections.shown as connection (connection.entity.id)}
            <li class="flex flex-wrap items-baseline gap-x-3 gap-y-0.5" data-testid="entity-connection">
              <a
                class="font-medium text-primary hover:underline"
                href={Route.journalGraphEntity({ id: connection.entity.id })}>{entityLabel(connection.entity, $t)}</a
              >
              <span class="text-xs text-gray-500 dark:text-gray-400">{typeLabel(connection.entity.type)}</span>
              <span>{connectionTypeTexts(connection, entityLabel(connection.entity, $t)).join(', ')}</span>
              <span class="text-xs text-gray-500 dark:text-gray-400"
                >{$t('journal_graph_shared_pages', { values: { count: connection.pageCount } })}</span
              >
              <a
                class="text-xs text-primary hover:underline"
                href={Route.journalGraphEntity({ id: entity.id, with: connection.entity.id })}
                >{$t('journal_graph_together')}</a
              >
            </li>
          {/each}
        </ul>
        {#if connections.hidden > 0}
          <button
            type="button"
            class="self-start text-sm text-primary hover:underline"
            data-testid="entity-connections-all"
            onclick={() => (showAllConnections = true)}
          >
            {$t('journal_graph_show_all')}
          </button>
        {/if}
      {/if}

      {#if withEntity}
        <p class="mt-4 flex flex-wrap items-baseline gap-x-3 text-base font-medium" data-testid="entity-with">
          {$t('journal_graph_pages_with_both', {
            values: { first: entityLabel(entity, $t), second: entityLabel(withEntity, $t) },
          })}
          <a class="text-sm font-normal text-primary hover:underline" href={Route.journalGraphEntity({ id: entity.id })}
            >{$t('journal_graph_clear_with')}</a
          >
        </p>
      {/if}

      <!-- the search page's date-order switch (the same stored choice) -->
      <div class="mt-2 flex justify-end">
        <Button
          size="small"
          variant="ghost"
          color="secondary"
          leadingIcon={searchOrderManager.order === AssetOrder.Asc
            ? mdiSortCalendarAscending
            : mdiSortCalendarDescending}
          data-testid="entity-order-toggle"
          onclick={() => searchOrderManager.toggle()}
        >
          {searchOrderManager.order === AssetOrder.Asc ? $t('oldest_first') : $t('newest_first')}
        </Button>
      </div>
    </section>

    <section class="px-2" bind:clientHeight={viewport.height} bind:clientWidth={viewport.width}>
      {#if pages.assets.length > 0}
        <DatedResults
          assets={pages.assets}
          terms={[]}
          queryKey={`journal-graph:${entity.id}|${withEntity?.id ?? ''}`}
          descending={searchOrderManager.order === AssetOrder.Desc}
          keys={!assetViewerManager.isViewing}
          onOpen={(asset) => void navigateToAsset(asset)}
          onEndReached={() => void pages.loadMore()}
        />
      {/if}
      {#if pages.isLoading}
        <div class="flex justify-center py-8"><LoadingSpinner size="large" /></div>
      {:else if pages.failed}
        <div class="flex flex-col items-center gap-2 py-8" data-testid="entity-pages-failed">
          <p class="text-sm text-gray-500 dark:text-gray-400">{$t('errors.failed_to_load_assets')}</p>
          <Button size="small" variant="ghost" color="secondary" onclick={() => void pages.loadMore()}>
            {$t('retry')}
          </Button>
        </div>
      {/if}
      <div class="hidden">
        <GalleryViewer
          assets={pages.assets}
          assetInteraction={assetMultiSelectManager}
          {viewport}
          dateOrder={searchOrderManager.order}
          onReload={() => void pages.reset({ id: entity.id, withId: withEntity?.id, order: searchOrderManager.order })}
        />
      </div>
    </section>
  {:else if data.entity && data.withMissing}
    <div
      class="flex min-h-[calc(66vh-11rem)] w-full place-content-center items-center dark:text-white"
      data-testid="entity-with-missing"
    >
      <div class="flex flex-col content-center items-center text-center">
        <Icon icon={mdiImageOffOutline} size="3.5em" />
        <p class="mt-5 text-3xl font-medium">{$t('journal_graph_entity_not_found')}</p>
        <p class="text-base font-normal">{$t('journal_graph_pair_not_found_description')}</p>
        <a class="mt-2 text-base text-primary hover:underline" href={Route.journalGraphEntity({ id: data.entity.id })}
          >{entityLabel(data.entity, $t)}</a
        >
      </div>
    </div>
  {:else}
    <div
      class="flex min-h-[calc(66vh-11rem)] w-full place-content-center items-center dark:text-white"
      data-testid="entity-not-found"
    >
      <div class="flex flex-col content-center items-center text-center">
        <Icon icon={mdiImageOffOutline} size="3.5em" />
        <p class="mt-5 text-3xl font-medium">{$t('journal_graph_entity_not_found')}</p>
        <p class="text-base font-normal">{$t('journal_graph_entity_not_found_description')}</p>
      </div>
    </div>
  {/if}
</UserPageLayout>
