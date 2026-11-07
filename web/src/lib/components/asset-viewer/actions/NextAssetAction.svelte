<script lang="ts">
  import { shortcuts } from '$lib/actions/shortcut';
  import { Icon } from '@immich/ui';
  import { mdiChevronRight, mdiChevronLeft } from '@mdi/js';
  import { t } from 'svelte-i18n';
  import NavigationArea from '../NavigationArea.svelte';
  import { languageManager } from '$lib/managers/language-manager.svelte';

  interface Props {
    onNextAsset: () => void;
    // fork: Command-click jumps to the timeline-sequence neighbour
    onNextInSequence?: () => void;
    sequenceOnly?: boolean;
  }

  let { onNextAsset, onNextInSequence, sequenceOnly = false }: Props = $props();
</script>

<svelte:document
  use:shortcuts={sequenceOnly
    ? []
    : [
        { shortcut: { key: 'ArrowRight' }, onShortcut: onNextAsset },
        { shortcut: { key: 'd' }, onShortcut: onNextAsset },
      ]}
/>

<NavigationArea
  onClick={onNextAsset}
  onSequenceClick={onNextInSequence}
  {sequenceOnly}
  title={onNextInSequence ? $t('sequence_nav_next_hint') : undefined}
  label={$t('view_next_asset')}
>
  <Icon icon={languageManager.rtl ? mdiChevronLeft : mdiChevronRight} size="36" aria-hidden />
</NavigationArea>
