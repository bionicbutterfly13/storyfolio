<script lang="ts">
  import { TooltipProvider } from '@immich/ui';
  import type { Snippet } from 'svelte';
  let { children }: { children?: Snippet } = $props();
</script>

<TooltipProvider>{@render children?.()}</TooltipProvider>
