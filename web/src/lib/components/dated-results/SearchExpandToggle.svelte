<script lang="ts">
  // fork: search expand - switch between whole words plus the words that contain a term ("longer words too") and
  // whole words only. The pages close in meaning have their own switch (fork: meaning search, MeaningSearchToggle).
  // The choice is kept per browser.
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
