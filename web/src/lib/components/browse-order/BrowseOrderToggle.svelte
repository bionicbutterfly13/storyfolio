<script lang="ts">
  // fork: oldest/newest-first toggle shared by the tag, person, favorites, archive and folder pages.
  import { browseOrderManager } from '$lib/managers/browse-order-manager.svelte';
  import { AssetOrder } from '@immich/sdk';
  import { Button } from '@immich/ui';
  import { mdiSortCalendarAscending, mdiSortCalendarDescending } from '@mdi/js';
  import { t } from 'svelte-i18n';

  type Props = {
    /** Label for the non-default (desc) choice when it is not "Newest first", e.g. folders' filename order. */
    altLabel?: string;
    altIcon?: string;
  };

  let { altLabel, altIcon }: Props = $props();

  const isAsc = $derived(browseOrderManager.order === AssetOrder.Asc);
  const ascLabel = $derived($t('oldest_first'));
  const descLabel = $derived(altLabel ?? $t('newest_first'));
  const label = $derived(isAsc ? ascLabel : descLabel);
  const action = $derived($t('switch_to_order', { values: { order: isAsc ? descLabel : ascLabel } }));
</script>

<Button
  variant="ghost"
  size="small"
  color="secondary"
  leadingIcon={isAsc ? mdiSortCalendarAscending : (altIcon ?? mdiSortCalendarDescending)}
  data-testid="browse-order-toggle"
  data-order={browseOrderManager.order}
  title={action}
  aria-label={action}
  onclick={() => browseOrderManager.toggle()}
>
  {label}
</Button>
