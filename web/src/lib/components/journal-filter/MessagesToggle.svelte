<script lang="ts">
  // fork: messages toggle - compact on/off button next to the journal switch: shows or hides message items (assets
  // tagged `Messages` / `Messages/...`). Combined with the switch into one request value (journalFilterManager).
  import { journalFilterManager } from '$lib/managers/journal-filter-manager.svelte';
  import { Icon } from '@immich/ui';
  import { mdiMessageOffOutline, mdiMessageTextOutline } from '@mdi/js';
  import { t } from 'svelte-i18n';

  type Props = {
    /** drop focus after a click, so the asset viewer's keyboard shortcuts (← →) keep working */
    blurOnSelect?: boolean;
    class?: string;
  };

  let { blurOnSelect = false, class: className = '' }: Props = $props();

  const shown = $derived(journalFilterManager.showMessages);
  const label = $derived(shown ? $t('journal_filter_messages_hide') : $t('journal_filter_messages_show'));

  const handleClick = (event: MouseEvent) => {
    journalFilterManager.showMessages = !journalFilterManager.showMessages;
    if (blurOnSelect) {
      (event.currentTarget as HTMLElement).blur();
    }
  };
</script>

<button
  type="button"
  aria-pressed={shown}
  aria-label={label}
  title={label}
  data-testid="messages-toggle"
  data-show-messages={shown}
  class="flex h-8 shrink-0 items-center rounded-full border px-1.5 transition-colors sm:h-9 sm:px-2 {shown
    ? 'border-gray-300 text-gray-700 hover:bg-gray-200 dark:border-gray-600 dark:text-gray-200 dark:hover:bg-gray-700'
    : 'border-primary bg-primary text-light'} {className}"
  onclick={handleClick}
>
  <Icon icon={shown ? mdiMessageTextOutline : mdiMessageOffOutline} size="16" />
</button>
