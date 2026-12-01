<script lang="ts">
  // fork: meaning search - switch the meaning search on or off: on, the pages closest in meaning to the search load
  // by themselves under the word matches, below a red line. The choice is kept per browser.
  import { meaningSearchManager } from '$lib/managers/meaning-search-manager.svelte';
  import { Button } from '@immich/ui';
  import { mdiHeadLightbulbOutline, mdiHeadOutline } from '@mdi/js';
  import { t } from 'svelte-i18n';
</script>

<Button
  size="small"
  variant="ghost"
  color="secondary"
  leadingIcon={meaningSearchManager.enabled ? mdiHeadLightbulbOutline : mdiHeadOutline}
  data-testid="meaning-search-toggle"
  aria-pressed={meaningSearchManager.enabled}
  onclick={() => meaningSearchManager.toggle()}
>
  {meaningSearchManager.enabled ? $t('meaning_search_on') : $t('meaning_search_off')}
</Button>
