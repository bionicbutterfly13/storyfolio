<script lang="ts">
  // fork: search expand - switch between the expanded text search (whole words, then word forms, then related pages)
  // and whole words only (the earlier behaviour). The choice is kept per browser.
  import { searchExpandManager } from '$lib/managers/search-expand-manager.svelte';
  import { Button } from '@immich/ui';
  import { mdiFormatLetterMatches, mdiTextSearchVariant } from '@mdi/js';
  import { t } from 'svelte-i18n';
</script>

<Button
  size="small"
  variant="ghost"
  color="secondary"
  leadingIcon={searchExpandManager.expanded ? mdiTextSearchVariant : mdiFormatLetterMatches}
  data-testid="search-expand-toggle"
  aria-pressed={searchExpandManager.expanded}
  onclick={() => searchExpandManager.toggle()}
>
  {searchExpandManager.expanded ? $t('search_expand_on') : $t('search_expand_off')}
</Button>
