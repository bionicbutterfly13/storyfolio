<script lang="ts">
  // fork: journal graph - the people, places, events, groups and things a search names, under the heading of the
  // connected group: at most 8, then "+N more" shows the rest
  import EntityChip from '$lib/components/journal-graph/EntityChip.svelte';
  import { capList, QUERY_ENTITIES_SHOWN } from '$lib/utils/journal-graph';
  import type { JournalGraphSearchEntityDto } from '@immich/sdk';
  import { t } from 'svelte-i18n';

  interface Props {
    entities: JournalGraphSearchEntityDto[];
  }

  let { entities }: Props = $props();

  let showAll = $state(false);
  const list = $derived(capList(entities, QUERY_ENTITIES_SHOWN, showAll));
</script>

{#if entities.length > 0}
  <div class="mb-4 flex flex-wrap items-center gap-2" data-testid="query-entities">
    {#each list.shown as entity (entity.id)}
      <EntityChip
        id={entity.id}
        name={entity.name}
        type={entity.type}
        kind={entity.kind}
        pageCount={entity.pageCount}
      />
    {/each}
    {#if list.hidden > 0}
      <button
        type="button"
        class="rounded-full px-3 py-1 text-sm text-gray-600 hover:underline dark:text-gray-300"
        data-testid="query-entities-more"
        onclick={() => (showAll = true)}
      >
        {$t('journal_graph_more', { values: { count: list.hidden } })}
      </button>
    {/if}
  </div>
{/if}
