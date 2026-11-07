<script lang="ts">
  import { shortcuts } from '$lib/actions/shortcut';
  import { Icon } from '@immich/ui';
  import { mdiChevronLeft, mdiChevronRight } from '@mdi/js';
  import { t } from 'svelte-i18n';
  import NavigationArea from '../NavigationArea.svelte';
  import { languageManager } from '$lib/managers/language-manager.svelte';

  interface Props {
    onPreviousAsset: () => void;
    // fork: Command-click jumps to the timeline-sequence neighbour
    onPreviousInSequence?: () => void;
    sequenceOnly?: boolean;
  }

  let { onPreviousAsset, onPreviousInSequence, sequenceOnly = false }: Props = $props();
</script>

<svelte:document
  use:shortcuts={sequenceOnly
    ? []
    : [
        { shortcut: { key: 'ArrowLeft' }, onShortcut: onPreviousAsset },
        { shortcut: { key: 'a' }, onShortcut: onPreviousAsset },
      ]}
/>

<NavigationArea
  onClick={onPreviousAsset}
  onSequenceClick={onPreviousInSequence}
  {sequenceOnly}
  title={onPreviousInSequence ? $t('sequence_nav_previous_hint') : undefined}
  label={$t('view_previous_asset')}
>
  <Icon icon={languageManager.rtl ? mdiChevronRight : mdiChevronLeft} size="36" aria-hidden />
</NavigationArea>
