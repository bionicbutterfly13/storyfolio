<script lang="ts">
  // fork: journal graph - "On this page": the people, places, events, groups and things the page names (chips to
  // their entity views) and the relations it is evidence for, in plain words. Only when the signed-in user has a
  // graph (GET journal-graph/status, asked once); nothing shows for a page that names nothing and holds no relation.
  import EntityChip from '$lib/components/journal-graph/EntityChip.svelte';
  import { authManager } from '$lib/managers/auth-manager.svelte';
  import { journalGraphManager } from '$lib/managers/journal-graph-manager.svelte';
  import { JournalGraphPageManager } from '$lib/managers/journal-graph-page-manager.svelte';
  import { Route } from '$lib/route';
  import { locale } from '$lib/stores/preferences.store';
  import { entityLabel, relationLabel, relationWhen } from '$lib/utils/journal-graph';
  import type { AssetResponseDto, JournalGraphEntityRefDto } from '@immich/sdk';
  import { Text } from '@immich/ui';
  import { onMount, untrack } from 'svelte';
  import { t } from 'svelte-i18n';

  interface Props {
    asset: AssetResponseDto;
  }

  let { asset }: Props = $props();

  const graph = new JournalGraphPageManager();
  const enabled = $derived(journalGraphManager.available && !authManager.isSharedLink);

  onMount(() => void journalGraphManager.ensure());

  $effect(() => {
    const id = asset.id;
    const on = enabled;
    untrack(() => void graph.load(id, on));
  });
</script>

{#snippet entityLink(entity: JournalGraphEntityRefDto)}
  <a class="font-medium text-primary hover:underline" href={Route.journalGraphEntity({ id: entity.id })}
    >{entityLabel(entity, $t)}</a
  >
{/snippet}

{#if graph.hasContent}
  <section class="px-4 pt-4 text-sm" data-testid="journal-graph-panel">
    <div class="flex h-10 w-full items-center">
      <Text size="small" color="muted">{$t('journal_graph_on_this_page')}</Text>
    </div>
    {#each graph.groups as group (group.type)}
      <div class="mb-3" data-testid="journal-graph-group" data-type={group.type}>
        <p class="mb-1 text-xs text-gray-500 dark:text-gray-400">{$t(`journal_graph_types_${group.type}`)}</p>
        <div class="flex flex-wrap gap-1.5">
          {#each group.entities as entity (entity.id)}
            <EntityChip
              id={entity.id}
              name={entity.name}
              type={entity.type}
              showType={false}
              nameOnPage={entity.nameOnPage}
              unsure={entity.unsure}
              kind={entity.kind}
            />
          {/each}
        </div>
      </div>
    {/each}
    {#if graph.relations.shown.length > 0}
      <ul class="mt-2 flex flex-col gap-1 text-immich-fg dark:text-immich-dark-fg">
        {#each graph.relations.shown as relation (relation.id)}
          {@const when = relationWhen(relation, $locale)}
          <li data-testid="journal-graph-relation">
            {@render entityLink(relation.src)}
            — {relationLabel(relation.type)} →
            {@render entityLink(relation.dst)}
            {#if relation.unsure}
              <span title={$t('journal_graph_not_certain')} data-testid="journal-graph-relation-unsure">?</span>
            {/if}
            {#if when}
              <span class="text-xs text-gray-500 dark:text-gray-400" data-testid="journal-graph-relation-when"
                >{when}</span
              >
            {/if}
          </li>
        {/each}
      </ul>
      {#if graph.relations.hidden > 0}
        <button
          type="button"
          class="mt-1 text-sm text-primary hover:underline"
          data-testid="journal-graph-relations-all"
          onclick={() => (graph.showAllRelations = true)}
        >
          {$t('journal_graph_show_all')}
        </button>
      {/if}
    {/if}
  </section>
{/if}
