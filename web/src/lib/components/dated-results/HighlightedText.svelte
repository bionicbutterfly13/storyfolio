<script lang="ts">
  // fork: search results view - text with its mentions marked; the current one is emphasised.
  import { splitByMentions, type MentionRange } from '$lib/utils/mentions';

  interface Props {
    text: string;
    mentions: MentionRange[];
    /** global index of this text's first mention */
    firstMention?: number;
    /** global index of the current mention, -1 for none */
    current?: number;
    class?: string;
  }

  let { text, mentions, firstMention = 0, current = -1, class: className = '' }: Props = $props();

  const segments = $derived(splitByMentions(text, mentions));
</script>

<p class="wrap-break-word whitespace-pre-line {className}" data-testid="mention-text">
  {#each segments as segment, index (index)}
    {#if segment.mention === undefined}{segment.text}{:else}{@const global = firstMention + segment.mention}<mark
        data-mention={global}
        aria-current={global === current ? 'true' : undefined}
        class={global === current
          ? 'rounded-sm bg-orange-400 px-0.5 text-black ring-2 ring-orange-600 dark:bg-orange-500'
          : 'rounded-sm bg-yellow-200 px-0.5 text-black dark:bg-yellow-600 dark:text-white'}>{segment.text}</mark
      >{/if}
  {/each}
</p>
