<script lang="ts">
  // fork: chrono arrows - one overflow-menu item that flips the viewer arrow mode; the label names the alternative
  import ActionMenuItem from '$lib/components/ActionMenuItem.svelte';
  import { ViewerArrowMode, viewerArrowModeManager } from '$lib/managers/viewer-arrow-mode-manager.svelte';
  import type { ActionItem } from '@immich/ui';
  import { mdiSortCalendarAscending, mdiViewGridOutline } from '@mdi/js';
  import { t } from 'svelte-i18n';

  const byDate = $derived(viewerArrowModeManager.mode === ViewerArrowMode.ByDate);

  const ToggleArrowMode: ActionItem = $derived({
    title: byDate ? $t('viewer_arrows_follow_grid_order') : $t('viewer_arrows_by_date'),
    icon: byDate ? mdiViewGridOutline : mdiSortCalendarAscending,
    onAction: () => viewerArrowModeManager.toggle(),
  });
</script>

<ActionMenuItem action={ToggleArrowMode} />
