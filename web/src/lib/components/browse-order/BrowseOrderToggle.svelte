<script lang="ts">
  // fork: oldest/newest-first toggle shared by the tag, person, favorites, archive and folder pages.
  import { browseOrderManager } from '$lib/managers/browse-order-manager.svelte';
  import { AssetOrder } from '@immich/sdk';
  import { Button } from '@immich/ui';
  import { mdiSortCalendarAscending, mdiSortCalendarDescending } from '@mdi/js';
  import { t } from 'svelte-i18n';

  const isAsc = $derived(browseOrderManager.order === AssetOrder.Asc);
</script>

<Button
  variant="ghost"
  size="small"
  color="secondary"
  leadingIcon={isAsc ? mdiSortCalendarAscending : mdiSortCalendarDescending}
  data-testid="browse-order-toggle"
  data-order={browseOrderManager.order}
  title={isAsc ? $t('newest_first') : $t('oldest_first')}
  onclick={() => browseOrderManager.toggle()}
>
  {isAsc ? $t('oldest_first') : $t('newest_first')}
</Button>
