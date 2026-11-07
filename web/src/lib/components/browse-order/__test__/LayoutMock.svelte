<script lang="ts" module>
  export const headerId = 'user-page-header';
</script>

<script lang="ts">
  import { TooltipProvider } from '@immich/ui';
  import type { Snippet } from 'svelte';
  let { buttons, trailing, children }: { buttons?: Snippet; trailing?: Snippet; children?: Snippet } = $props();
</script>

<TooltipProvider>
  {@render buttons?.()}
  {@render trailing?.()}
  {@render children?.()}
</TooltipProvider>
