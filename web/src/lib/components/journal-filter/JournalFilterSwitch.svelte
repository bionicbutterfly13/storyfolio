<script lang="ts">
  // fork: journal filter - compact segmented switch All / Journals only / Photos only (top bar and asset viewer)
  import { JournalFilter, journalFilterManager } from '$lib/managers/journal-filter-manager.svelte';
  import { Icon } from '@immich/ui';
  import { mdiImageMultipleOutline, mdiImageOutline, mdiNotebookOutline } from '@mdi/js';
  import { t } from 'svelte-i18n';

  type Props = {
    /** show the text label of the active choice next to the icons */
    showLabel?: boolean;
    class?: string;
  };

  let { showLabel = false, class: className = '' }: Props = $props();

  const choices = $derived([
    { value: JournalFilter.All, icon: mdiImageMultipleOutline, label: $t('journal_filter_all') },
    { value: JournalFilter.Only, icon: mdiNotebookOutline, label: $t('journal_filter_only') },
    { value: JournalFilter.Exclude, icon: mdiImageOutline, label: $t('journal_filter_exclude') },
  ]);
</script>

<div
  role="group"
  aria-label={$t('journal_filter')}
  data-testid="journal-filter-switch"
  data-filter={journalFilterManager.filter}
  class="flex shrink-0 items-center rounded-full border border-gray-300 p-0.5 dark:border-gray-600 {className}"
>
  {#each choices as choice (choice.value)}
    {@const active = journalFilterManager.filter === choice.value}
    <button
      type="button"
      aria-pressed={active}
      aria-label={choice.label}
      title={choice.label}
      data-value={choice.value}
      class="flex h-8 items-center gap-1 rounded-full px-2 text-xs font-medium transition-colors {active
        ? 'bg-primary text-light'
        : 'text-gray-700 hover:bg-gray-200 dark:text-gray-200 dark:hover:bg-gray-700'}"
      onclick={() => (journalFilterManager.filter = choice.value)}
    >
      <Icon icon={choice.icon} size="18" />
      {#if showLabel && active}
        <span class="whitespace-nowrap">{choice.label}</span>
      {/if}
    </button>
  {/each}
</div>
