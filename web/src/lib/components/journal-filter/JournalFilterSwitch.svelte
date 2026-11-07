<script lang="ts">
  // fork: journal filter - compact segmented switch All / Journals only / Photos only (top bar and asset viewer).
  // A radio group: one tab stop (the checked choice); arrow keys / Home / End move the choice.
  import { JournalFilter, journalFilterManager } from '$lib/managers/journal-filter-manager.svelte';
  import { Icon } from '@immich/ui';
  import { mdiImageMultipleOutline, mdiImageOutline, mdiNotebookOutline } from '@mdi/js';
  import { t } from 'svelte-i18n';

  type Props = {
    /** show the text label of the active choice next to the icons (wide screens only) */
    showLabel?: boolean;
    /** drop focus after a click, so the asset viewer's keyboard shortcuts (← →) keep working */
    blurOnSelect?: boolean;
    class?: string;
  };

  let { showLabel = false, blurOnSelect = false, class: className = '' }: Props = $props();

  const choices = $derived([
    { value: JournalFilter.All, icon: mdiImageMultipleOutline, label: $t('journal_filter_all') },
    { value: JournalFilter.Only, icon: mdiNotebookOutline, label: $t('journal_filter_only') },
    { value: JournalFilter.Exclude, icon: mdiImageOutline, label: $t('journal_filter_exclude') },
  ]);

  let group: HTMLElement | undefined = $state();

  const select = (value: JournalFilter) => (journalFilterManager.filter = value);

  const handleClick = (event: MouseEvent, value: JournalFilter) => {
    select(value);
    if (blurOnSelect) {
      (event.currentTarget as HTMLElement).blur();
    }
  };

  const keyTargets: Record<string, (index: number, count: number) => number> = {
    ArrowRight: (index, count) => (index + 1) % count,
    ArrowDown: (index, count) => (index + 1) % count,
    ArrowLeft: (index, count) => (index - 1 + count) % count,
    ArrowUp: (index, count) => (index - 1 + count) % count,
    Home: () => 0,
    End: (_, count) => count - 1,
  };

  const handleKeydown = (event: KeyboardEvent) => {
    const target = keyTargets[event.key];
    if (!target) {
      return;
    }
    // the switch handles the key: it must not also page the viewer
    event.preventDefault();
    event.stopPropagation();
    const index = choices.findIndex(({ value }) => value === journalFilterManager.filter);
    const { value } = choices[target(index, choices.length)];
    select(value);
    group
      ?.querySelectorAll<HTMLElement>('[role="radio"]')
      [choices.findIndex((choice) => choice.value === value)]?.focus();
  };
</script>

<div
  bind:this={group}
  role="radiogroup"
  tabindex="-1"
  aria-label={$t('journal_filter')}
  data-testid="journal-filter-switch"
  data-filter={journalFilterManager.filter}
  class="flex shrink-0 items-center rounded-full border border-gray-300 p-0.5 dark:border-gray-600 {className}"
  onkeydown={handleKeydown}
>
  {#each choices as choice (choice.value)}
    {@const active = journalFilterManager.filter === choice.value}
    <button
      type="button"
      role="radio"
      aria-checked={active}
      aria-label={choice.label}
      title={choice.label}
      tabindex={active ? 0 : -1}
      data-value={choice.value}
      class="flex h-7 items-center gap-1 rounded-full px-1.5 text-xs font-medium transition-colors sm:h-8 sm:px-2 {active
        ? 'bg-primary text-light'
        : 'text-gray-700 hover:bg-gray-200 dark:text-gray-200 dark:hover:bg-gray-700'}"
      onclick={(event) => handleClick(event, choice.value)}
    >
      <Icon icon={choice.icon} size="16" />
      {#if showLabel && active}
        <span class="hidden whitespace-nowrap lg:inline">{choice.label}</span>
      {/if}
    </button>
  {/each}
</div>
