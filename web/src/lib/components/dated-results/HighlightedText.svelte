<script lang="ts">
  // fork: search results view - text with its mentions marked; the current one is emphasised.
  // fork: meaning highlight - a related-by-meaning page also marks its passage closest in meaning to the query.
  import { splitByMentions, type MentionRange } from '$lib/utils/mentions';

  interface Props {
    text: string;
    mentions: MentionRange[];
    /** global index of this text's first mention */
    firstMention?: number;
    /** global index of the current mention, -1 for none */
    current?: number;
    /** fork: meaning highlight - the passage that carries the related meaning */
    passage?: MentionRange;
    class?: string;
  }

  let { text, mentions, firstMention = 0, current = -1, passage, class: className = '' }: Props = $props();

  const segments = $derived(splitByMentions(text, mentions, passage));
</script>

<p class="wrap-break-word whitespace-pre-line {className}" data-testid="mention-text">
  {#each segments as segment, index (index)}
    {#if segment.mention === undefined}{#if segment.passage}<mark
          data-passage="true"
          class="rounded-sm bg-sky-200 text-black ring-1 ring-sky-400 dark:bg-sky-800 dark:text-white dark:ring-sky-500"
          >{segment.text}</mark
        >{:else}{segment.text}{/if}{:else}{@const global = firstMention + segment.mention}<mark
        data-mention={global}
        data-passage={segment.passage ? 'true' : undefined}
        aria-current={global === current ? 'true' : undefined}
        class={global === current
          ? 'rounded-sm bg-orange-400 px-0.5 text-black ring-2 ring-orange-600 dark:bg-orange-500'
          : 'rounded-sm bg-yellow-200 px-0.5 text-black dark:bg-yellow-600 dark:text-white'}>{segment.text}</mark
      >{/if}
  {/each}
</p>
