<script lang="ts">
  // fork: search results view - "N mentions on M pages · k of N" with previous/next; keys n (next) and Shift+N
  // (previous) when `keys` is on.
  import type { MentionCursor } from '$lib/utils/dated-results.svelte';
  import { IconButton } from '@immich/ui';
  import { mdiChevronDown, mdiChevronUp } from '@mdi/js';
  import { t } from 'svelte-i18n';

  interface Props {
    cursor: MentionCursor;
    /** pages with at least one mention; omitted in the viewer (one page) */
    pages?: number;
    /** results loaded, to show "on M of R pages" */
    results?: number;
    keys?: boolean;
    onStep?: (index: number) => void;
  }

  let { cursor, pages, results, keys = true, onStep }: Props = $props();

  const step = (direction: 'next' | 'previous') => {
    const index = direction === 'next' ? cursor.next() : cursor.previous();
    if (index >= 0) {
      onStep?.(index);
    }
  };

  const isTyping = (target: EventTarget | null) =>
    target instanceof HTMLElement &&
    (target.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName));

  const onkeydown = (event: KeyboardEvent) => {
    if (!keys || event.ctrlKey || event.metaKey || event.altKey || isTyping(event.target)) {
      return;
    }
    if (event.key === 'n' && !event.shiftKey) {
      event.preventDefault();
      step('next');
    } else if (event.key === 'N' && event.shiftKey) {
      event.preventDefault();
      step('previous');
    }
  };
</script>

<svelte:document {onkeydown} />

<div class="flex flex-wrap items-center gap-2 text-sm" data-testid="mention-bar">
  <span class="font-medium" data-testid="mention-count">
    {$t('mention_count', { values: { count: cursor.total } })}{#if pages !== undefined}
      {' '}{$t('mention_pages', { values: { pages, results: results ?? pages } })}{/if}
  </span>
  {#if cursor.total > 0}
    <span class="text-gray-600 dark:text-gray-300" data-testid="mention-position">
      {cursor.current >= 0
        ? $t('mention_position', { values: { current: cursor.current + 1, total: cursor.total } })
        : $t('mention_position_none')}
    </span>
    <IconButton
      size="small"
      shape="round"
      variant="ghost"
      color="secondary"
      icon={mdiChevronUp}
      aria-label={$t('previous_mention')}
      data-testid="mention-previous"
      onclick={() => step('previous')}
    />
    <IconButton
      size="small"
      shape="round"
      variant="ghost"
      color="secondary"
      icon={mdiChevronDown}
      aria-label={$t('next_mention')}
      data-testid="mention-next"
      onclick={() => step('next')}
    />
  {/if}
</div>
