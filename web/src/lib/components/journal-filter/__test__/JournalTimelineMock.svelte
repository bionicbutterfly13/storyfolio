<script lang="ts">
  // fork: journal filter - Timeline stand-in that shows whether the page opted in and which filter it would apply.
  import { journalFilterManager } from '$lib/managers/journal-filter-manager.svelte';
  let { journalFilter = false }: { journalFilter?: boolean } = $props();
</script>

<div data-testid="timeline" data-journal-filter={String(journalFilter)} data-active={journalFilterManager.filter}></div>
