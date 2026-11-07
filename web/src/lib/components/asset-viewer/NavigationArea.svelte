<script lang="ts">
  import { isSequenceClick } from '$lib/utils/sequence-navigation';
  import type { Snippet } from 'svelte';

  interface Props {
    onClick: (e: MouseEvent) => void;
    // fork: Command-click jumps to the timeline-sequence neighbour
    onSequenceClick?: () => void;
    // fork: shown only for Command-click (no result-set neighbour), so it is dimmed
    sequenceOnly?: boolean;
    title?: string;
    label: string;
    children?: Snippet;
  }

  let { onClick, onSequenceClick, sequenceOnly = false, title, label, children }: Props = $props();

  const handleClick = (event: MouseEvent) => {
    if (onSequenceClick && isSequenceClick(event)) {
      event.preventDefault();
      event.stopPropagation();
      onSequenceClick();
      return;
    }
    onClick(event);
  };
</script>

<button
  type="button"
  class="mx-4 my-auto rounded-full p-3 text-gray-500 transition hover:bg-gray-500 hover:text-white"
  class:opacity-40={sequenceOnly}
  aria-label={label}
  {title}
  onclick={handleClick}
>
  {@render children?.()}
</button>
