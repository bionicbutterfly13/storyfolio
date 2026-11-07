<script lang="ts">
  import type { TimelineManagerOptions } from '$lib/managers/timeline-manager/types';
  let { options }: { options?: TimelineManagerOptions } = $props();
</script>

<div data-testid="timeline" data-order={options?.order ?? 'unset'} data-options={JSON.stringify(options ?? {})}></div>
