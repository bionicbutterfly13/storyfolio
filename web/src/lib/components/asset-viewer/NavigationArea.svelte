<script lang="ts">
  import { isSequenceClick } from '$lib/utils/sequence-navigation.svelte';
  import type { Snippet } from 'svelte';

  interface Props {
    onClick: (e: MouseEvent) => void;
    // fork: Command-click jumps to the timeline-sequence neighbour
    onSequenceClick?: () => void;
    // fork: no result-set neighbour, the button is there only for Command-click (dimmed, aria-disabled)
    sequenceOnly?: boolean;
    sequenceHint?: string;
    label: string;
    children?: Snippet;
  }

  let { onClick, onSequenceClick, sequenceOnly = false, sequenceHint, label, children }: Props = $props();

  const handleClick = (event: MouseEvent) => {
    if (onSequenceClick && isSequenceClick(event)) {
      event.preventDefault();
      event.stopPropagation();
      onSequenceClick();
      return;
    }
    if (sequenceOnly) {
      return;
    }
    onClick(event);
  };
</script>

<button
  type="button"
  class="mx-4 my-auto rounded-full p-3 text-gray-500 transition hover:bg-gray-500 hover:text-white"
  class:opacity-60={sequenceOnly}
  aria-label={sequenceOnly && sequenceHint ? sequenceHint : label}
  aria-disabled={sequenceOnly || undefined}
  title={sequenceOnly ? sequenceHint : undefined}
  onclick={handleClick}
>
  {@render children?.()}
</button>
