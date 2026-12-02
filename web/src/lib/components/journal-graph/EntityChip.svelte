<script lang="ts">
  // fork: journal graph - one person, place, event, group or thing as a chip that opens its entity view
  import { Route } from '$lib/route';
  import { entityLabel, isEntityType } from '$lib/utils/journal-graph';
  import { t } from 'svelte-i18n';

  interface Props {
    id: number;
    name: string;
    type: string;
    /** the type as a small label after the name */
    showType?: boolean;
    pageCount?: number;
    /** the name as the page writes it, when it differs */
    nameOnPage?: string;
    /** the page may not name this entity: a trailing "?" */
    unsure?: boolean;
    kind?: string | null;
  }

  let { id, name, type, showType = true, pageCount, nameOnPage, unsure = false, kind }: Props = $props();

  const label = $derived(entityLabel({ name, type }, $t));

  const writtenAs = $derived(nameOnPage && nameOnPage !== name ? nameOnPage : undefined);
  const title = $derived(
    [writtenAs, unsure ? $t('journal_graph_not_certain') : undefined].filter(Boolean).join(' · ') || undefined,
  );
</script>

<a
  href={Route.journalGraphEntity({ id })}
  class="inline-flex max-w-full items-baseline gap-1.5 rounded-full bg-primary/10 px-3 py-1 text-sm text-primary ring-1 ring-primary/15 transition-shadow hover:ring-primary/35 dark:bg-immich-dark-primary/15 dark:text-immich-dark-primary dark:ring-immich-dark-primary/20"
  {title}
  data-testid="entity-chip"
  data-entity-id={id}
>
  <span class="truncate font-medium">{label}{unsure ? '?' : ''}</span>
  {#if writtenAs}
    <span class="truncate text-xs text-gray-600 dark:text-gray-300" data-testid="entity-name-on-page">{writtenAs}</span>
  {/if}
  {#if showType}
    <span class="text-xs text-gray-500 dark:text-gray-400" data-testid="entity-type"
      >{isEntityType(type) ? $t(`journal_graph_type_${type}`) : type}</span
    >
  {/if}
  {#if kind === 'fictional'}
    <span
      class="rounded-full bg-amber-100 px-1.5 text-xs text-amber-800 dark:bg-amber-900/40 dark:text-amber-200"
      data-testid="entity-fictional">{$t('journal_graph_fictional')}</span
    >
  {/if}
  {#if pageCount !== undefined}
    <span class="text-xs text-gray-500 dark:text-gray-400" data-testid="entity-page-count"
      >{$t('date_group_page_count', { values: { count: pageCount } })}</span
    >
  {/if}
</a>
