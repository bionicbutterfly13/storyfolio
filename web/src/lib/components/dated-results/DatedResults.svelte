<script lang="ts">
  // fork: search results view - results grouped under date headers (journal date = localDateTime), each page image
  // with its full page text on the right, a mention counter with previous/next, and an on-demand narrative summary.
  import HighlightedText from '$lib/components/dated-results/HighlightedText.svelte';
  import MentionBar from '$lib/components/dated-results/MentionBar.svelte';
  import QueryEntityChips from '$lib/components/journal-graph/QueryEntityChips.svelte'; // fork: journal graph
  import { wantsPassage } from '$lib/managers/search-highlight-manager.svelte'; // fork: meaning highlight
  import { locale } from '$lib/stores/preferences.store';
  import { getAssetMediaUrl } from '$lib/utils';
  import { collectMentions, groupByDay, journalDay, MentionCursor } from '$lib/utils/dated-results.svelte';
  import { RESULT_SECTIONS, type ResultSection } from '$lib/utils/expanding-search'; // fork: search expand
  import type { MentionRange, MentionTerm } from '$lib/utils/mentions'; // fork: search text
  import { getNarrativeSummary, type SummaryLine } from '$lib/utils/narrative-summary';
  import { AssetMediaSize, type AssetResponseDto, type JournalGraphSearchEntityDto } from '@immich/sdk';
  import { Button } from '@immich/ui';
  import { mdiTextBoxOutline } from '@mdi/js';
  import { DateTime } from 'luxon';
  import { tick, untrack } from 'svelte';
  import { t } from 'svelte-i18n';

  interface Props {
    assets: AssetResponseDto[];
    /** terms whose mentions are counted and highlighted; empty for none (fork: search text - `{ raw }` = legacy filter) */
    terms: MentionTerm[];
    /** cache key of the summary (the query or tag path) */
    queryKey: string;
    descending?: boolean;
    /** listen for n / Shift+N (off while the viewer is open) */
    keys?: boolean;
    stickyClass?: string;
    onOpen: (asset: AssetResponseDto) => void;
    onEndReached?: () => void;
    /** fork: search expand - the result group of each asset; given, the list shows labelled groups in order */
    sectionOf?: (asset: AssetResponseDto) => ResultSection | undefined;
    /** fork: search expand - count and highlight word forms too ("zestful" for "zest") */
    wordForms?: boolean;
    /** fork: search expand - shows a "more related pages" button under the related group (the first batch needs none) */
    onMoreRelated?: () => void;
    /** fork: meaning highlight - the passage of a page that carries the meaning of the search (wantsPassage) */
    passageOf?: (asset: AssetResponseDto) => MentionRange | undefined;
    /** fork: meaning highlight - a page that marks a passage came into view (or near it): its passage is wanted */
    onPassageWanted?: (asset: AssetResponseDto) => void;
    /** fork: journal graph - the entities the query names, as chips under the heading of the connected group */
    connectedEntities?: JournalGraphSearchEntityDto[];
    /** fork: journal graph - the graph request failed while other results stayed: a "Retry" button */
    onRetryConnected?: () => void;
  }

  let {
    assets,
    terms,
    queryKey,
    descending = false,
    keys = true,
    stickyClass = 'top-0',
    onOpen,
    onEndReached,
    sectionOf,
    wordForms = false,
    onMoreRelated,
    passageOf,
    onPassageWanted,
    connectedEntities = [],
    onRetryConnected,
  }: Props = $props();

  // fork: search expand - one block per result group (a single unlabelled block without sectionOf)
  const sections = $derived(
    sectionOf
      ? RESULT_SECTIONS.map((section) => {
          const items = assets.filter((asset) => (sectionOf(asset) ?? 'word') === section);
          return {
            section: section as ResultSection | undefined,
            count: items.length,
            groups: groupByDay(items, descending),
          };
          // fork: journal graph - the connected heading carries the entities the query names, even when every page
          // of theirs is listed in an earlier group
        }).filter(({ section, count }) => count > 0 || (section === 'connected' && connectedEntities.length > 0))
      : [
          {
            section: undefined as ResultSection | undefined,
            count: assets.length,
            groups: groupByDay(assets, descending),
          },
        ],
  );
  const ordered = $derived(sections.flatMap(({ groups }) => groups.flatMap((group) => group.items)));
  const mentions = $derived(
    collectMentions(ordered, (asset) => asset.exifInfo?.description ?? '', terms, {
      wordForms,
      // fork: search groups - the partial-words group counts and marks the terms inside longer words
      optionsOf: (asset) => (sectionOf?.(asset) === 'partial' ? { partialWords: true } : {}),
    }),
  );
  const byId = $derived(new Map(mentions.items.map((item) => [item.asset.id, item])));

  let summary = $state<SummaryLine[] | undefined>();

  const cursor = new MentionCursor();
  // untrack: the cursor reads its own state; only the total (more pages loaded) and the query may re-run these
  $effect(() => {
    const total = mentions.total;
    untrack(() => cursor.setTotal(total));
  });
  // a derived only signals a real change of the key (props passed by spread re-fire on every update)
  const currentQueryKey = $derived(queryKey);
  $effect(() => {
    // a new query starts on its first mention
    void currentQueryKey;
    untrack(() => {
      cursor.reset();
      summary = undefined;
    });
  });

  const formatDay = (day: string) =>
    DateTime.fromISO(day, { zone: 'UTC' }).toLocaleString(DateTime.DATE_HUGE, { locale: $locale });

  const scrollToMention = async (index: number) => {
    await tick();
    const element = document.querySelector(`[data-mention="${CSS.escape(String(index))}"]`);
    element?.scrollIntoView?.({ block: 'center', behavior: 'smooth' });
  };

  const scrollToAsset = (id: string) =>
    document.querySelector(`#dated-result-${CSS.escape(id)}`)?.scrollIntoView?.({ block: 'start', behavior: 'smooth' });

  const showSummary = () => {
    summary = getNarrativeSummary(
      queryKey,
      mentions.items.map((item) => ({
        assetId: item.asset.id,
        day: journalDay(item.asset),
        text: item.text,
        mentions: item.mentions,
      })),
    );
  };

  // fork: meaning highlight - the pages that mark a passage (wantsPassage) ask for it when they come near the screen,
  // so only the pages actually looked at are embedded; without IntersectionObserver (tests, old browsers) each asks
  // at once
  let passageObserver: IntersectionObserver | undefined;
  // not reactive on purpose: only the observer callback reads it
  // eslint-disable-next-line svelte/prefer-svelte-reactivity
  const passageById = new Map<string, AssetResponseDto>();
  const watchPassage = (asset: AssetResponseDto) => (element: HTMLElement) => {
    if (!onPassageWanted) {
      return;
    }
    if (typeof IntersectionObserver === 'undefined') {
      onPassageWanted(asset);
      return;
    }
    passageObserver ??= new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          const id = (entry.target as HTMLElement).dataset.assetId;
          const visible = id && entry.isIntersecting ? passageById.get(id) : undefined;
          if (!visible) {
            continue;
          }
          onPassageWanted?.(visible);
          passageObserver?.unobserve(entry.target);
        }
      },
      { rootMargin: '600px 0px' },
    );
    passageById.set(asset.id, asset);
    passageObserver.observe(element);
    return () => {
      passageObserver?.unobserve(element);
      passageById.delete(asset.id);
    };
  };
  $effect(() => () => passageObserver?.disconnect());

  let sentinel = $state<HTMLElement>();
  $effect(() => {
    // fork: search expand - re-observe after every load: observe() reports a sentinel that is still on screen, so a
    // short page (a few whole-word hits) goes on to the next group without waiting for a scroll that cannot happen
    void assets.length;
    if (!sentinel || !onEndReached || typeof IntersectionObserver === 'undefined') {
      return;
    }
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) {
        onEndReached?.();
      }
    });
    observer.observe(sentinel);
    return () => observer.disconnect();
  });
</script>

<!-- fork: search groups - a bright blue 4px line between the result groups -->
{#snippet divider(testId: string)}
  <hr class="my-8 h-1 rounded-full border-0 bg-blue-500 dark:bg-blue-400" data-testid={testId} />
{/snippet}

<!-- fork: meaning search - a red 4px line that carries the words "Meaning search" -->
{#snippet meaningDivider()}
  <div class="my-8 flex items-center gap-3" data-testid="related-divider">
    <hr class="h-1 flex-1 rounded-full border-0 bg-red-500 dark:bg-red-400" />
    <span class="text-base font-semibold text-red-600 dark:text-red-400">{$t('search_section_related')}</span>
    <hr class="h-1 flex-1 rounded-full border-0 bg-red-500 dark:bg-red-400" />
  </div>
{/snippet}

<div class="mx-auto w-full max-w-6xl" data-testid="dated-results">
  {#if terms.length > 0}
    <div
      class="sticky z-1 mb-4 flex flex-col gap-2 rounded-xl border border-gray-200 bg-immich-bg/95 px-4 py-2 backdrop-blur-sm dark:border-gray-700 dark:bg-immich-dark-bg/95 {stickyClass}"
    >
      <div class="flex flex-wrap items-center justify-between gap-2">
        <MentionBar
          {cursor}
          {keys}
          pages={mentions.pages}
          results={assets.length}
          onStep={(index) => void scrollToMention(index)}
        />
        <Button
          size="small"
          variant="ghost"
          color="secondary"
          leadingIcon={mdiTextBoxOutline}
          data-testid="summary-button"
          onclick={() => (summary ? (summary = undefined) : showSummary())}
        >
          {summary ? $t('hide_summary') : $t('narrative_summary')}
        </Button>
      </div>
      {#if summary}
        <ol class="max-h-[40vh] list-none overflow-auto pb-1 text-sm" data-testid="summary-panel">
          {#if summary.length === 0}
            <li class="text-gray-600 dark:text-gray-300">{$t('no_mentions')}</li>
          {/if}
          {#each summary as line (line.assetId)}
            <li class="py-0.5">
              <button
                type="button"
                class="text-start hover:underline"
                data-testid="summary-line"
                onclick={() => scrollToAsset(line.assetId)}
              >
                <span class="font-semibold">{formatDay(line.day)}:</span>
                <span>“{line.sentence}”</span>
              </button>
            </li>
          {/each}
        </ol>
        <p class="text-xs text-gray-500">{$t('narrative_summary_note')}</p>
      {/if}
    </div>
  {/if}

  {#each sections as block, blockIndex (block.section ?? 'all')}
    <!-- fork: search expand - a labelled block per result group -->
    {#if block.section === 'related'}
      <!-- fork: search expand - related pages sit apart: they may not contain the word -->
      {@render meaningDivider()}
    {:else if block.section === 'partial' && blockIndex > 0}
      <!-- fork: search groups - words that only contain the term sit apart from the exact word -->
      {@render divider('partial-divider')}
    {:else if block.section === 'connected' && blockIndex > 0}
      <!-- fork: journal graph - pages found through the people, places and events the query names -->
      {@render divider('connected-divider')}
    {/if}
    {#if block.section}
      <h2
        class="mt-2 mb-3 flex flex-wrap items-baseline gap-x-2 text-xl font-semibold text-black dark:text-white"
        data-testid="result-section-header"
        data-section={block.section}
      >
        {$t(`search_section_${block.section}`)}
        <span class="text-sm font-normal text-gray-500 dark:text-gray-400"
          >{$t('date_group_page_count', { values: { count: block.count } })} · {$t(
            `search_section_${block.section}_note`,
          )}</span
        >
      </h2>
      {#if block.section === 'connected'}
        <QueryEntityChips entities={connectedEntities} /><!-- fork: journal graph -->
      {/if}
    {/if}
    {#each block.groups as group (group.day)}
      <section class="mb-6" data-testid="date-group" data-day={group.day} data-section={block.section}>
        <h2
          class="mb-2 border-b border-gray-200 pb-1 text-lg font-semibold text-immich-primary dark:border-gray-700 dark:text-immich-dark-primary"
          data-testid="date-header"
        >
          {formatDay(group.day)}
          <!-- fork: album search - one header per day; say when the day holds several pages, so the page counter adds up -->
          {#if group.items.length > 1}
            <span class="ms-2 text-sm font-normal text-gray-500 dark:text-gray-400" data-testid="date-page-count"
              >{$t('date_group_page_count', { values: { count: group.items.length } })}</span
            >
          {/if}
        </h2>
        {#each group.items as asset (asset.id)}
          {@const item = byId.get(asset.id)}
          {@const marksPassage = !!item?.text && wantsPassage(block.section, item.mentions.length)}
          <article
            id="dated-result-{asset.id}"
            class="mb-4 grid grid-cols-1 gap-4 md:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]"
            data-testid="dated-result"
            data-asset-id={asset.id}
            {@attach marksPassage ? watchPassage(asset) : undefined}
          >
            <button
              type="button"
              class="block self-start overflow-hidden rounded-lg bg-gray-100 dark:bg-gray-800"
              aria-label={asset.originalFileName}
              onclick={() => onOpen(asset)}
            >
              <img
                src={getAssetMediaUrl({ id: asset.id, size: AssetMediaSize.Preview, cacheKey: asset.thumbhash })}
                alt={asset.originalFileName}
                loading="lazy"
                width={asset.width ?? undefined}
                height={asset.height ?? undefined}
                class="max-h-[70vh] w-full object-contain"
                style:aspect-ratio={asset.width && asset.height ? `${asset.width} / ${asset.height}` : undefined}
              />
            </button>
            <div class="min-w-0 text-base/relaxed text-black dark:text-white">
              <div class="mb-1 flex flex-wrap items-baseline gap-x-3 text-xs text-gray-500 dark:text-gray-400">
                <span class="font-mono">{asset.originalFileName}</span>
                {#if terms.length > 0 && item}
                  <span data-testid="page-mention-count"
                    >{$t('mention_count', { values: { count: item.mentions.length } })}</span
                  >
                {/if}
              </div>
              {#if item?.text}
                <HighlightedText
                  text={item.text}
                  mentions={item.mentions}
                  firstMention={item.firstMention}
                  current={cursor.current}
                  passage={marksPassage ? passageOf?.(asset) : undefined}
                />
              {:else}
                <p class="text-sm text-gray-500 italic">{$t('no_page_text')}</p>
              {/if}
            </div>
          </article>
        {/each}
      </section>
    {/each}
    {#if block.section === 'related' && onMoreRelated}
      <div class="mb-6 flex justify-center">
        <Button size="small" variant="ghost" color="secondary" data-testid="more-related" onclick={onMoreRelated}>
          {$t('search_more_related')}
        </Button>
      </div>
    {/if}
  {/each}
  {#if onRetryConnected}
    <!-- fork: journal graph - the graph request failed; the pages above stay, a retry asks again -->
    {@render divider('connected-divider')}
    <div class="mb-6 flex flex-col items-center gap-2" data-testid="connected-failed">
      <p class="text-sm text-gray-500 dark:text-gray-400">{$t('journal_graph_connected_failed')}</p>
      <Button size="small" variant="ghost" color="secondary" data-testid="connected-retry" onclick={onRetryConnected}>
        {$t('retry')}
      </Button>
    </div>
  {/if}
  {#if onMoreRelated && sections.every((block) => block.section !== 'related')}
    <!-- fork: meaning search - the first batch only repeated pages already listed above: more on request -->
    {@render meaningDivider()}
    <div class="mb-6 flex flex-col items-center gap-2">
      <p class="text-sm text-gray-500 dark:text-gray-400">{$t('search_section_related_note')}</p>
      <Button size="small" variant="ghost" color="secondary" data-testid="more-related" onclick={onMoreRelated}>
        {$t('search_more_related')}
      </Button>
    </div>
  {/if}
  <div bind:this={sentinel} class="h-1"></div>
</div>
