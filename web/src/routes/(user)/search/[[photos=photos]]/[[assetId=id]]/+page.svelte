<script lang="ts">
  import { afterNavigate, goto } from '$app/navigation';
  import { page } from '$app/state';
  import ActionMenuItem from '$lib/components/ActionMenuItem.svelte';
  import OnEvents from '$lib/components/OnEvents.svelte';
  import ButtonContextMenu from '$lib/components/shared-components/context-menu/ButtonContextMenu.svelte';
  import ControlAppBar from '$lib/components/shared-components/ControlAppBar.svelte';
  import GalleryViewer from '$lib/components/shared-components/gallery-viewer/GalleryViewer.svelte';
  import SearchBar from '$lib/components/shared-components/search-bar/SearchBar.svelte';
  import ArchiveAction from '$lib/components/timeline/actions/ArchiveAction.svelte';
  import ChangeDate from '$lib/components/timeline/actions/ChangeDateAction.svelte';
  import ChangeDescription from '$lib/components/timeline/actions/ChangeDescriptionAction.svelte';
  import ChangeLocation from '$lib/components/timeline/actions/ChangeLocationAction.svelte';
  import DeleteAssets from '$lib/components/timeline/actions/DeleteAssetsAction.svelte';
  import DownloadAction from '$lib/components/timeline/actions/DownloadAction.svelte';
  import FavoriteAction from '$lib/components/timeline/actions/FavoriteAction.svelte';
  import SetVisibilityAction from '$lib/components/timeline/actions/SetVisibilityAction.svelte';
  import RotateAction from '$lib/components/timeline/actions/RotateAction.svelte';
  import AssetSelectControlBar from '$lib/components/timeline/AssetSelectControlBar.svelte';
  import { QueryParameter } from '$lib/constants';
  import { assetMultiSelectManager } from '$lib/managers/asset-multi-select-manager.svelte';
  import { featureFlagsManager } from '$lib/managers/feature-flags-manager.svelte';
  import { journalGraphManager } from '$lib/managers/journal-graph-manager.svelte'; // fork: journal graph
  import { connectedFitsSearch } from '$lib/utils/journal-graph'; // fork: journal graph
  import { searchManager } from '$lib/managers/search-manager.svelte';
  import type { Viewport } from '$lib/managers/timeline-manager/types';
  import { Route } from '$lib/route';
  import { getAssetBulkActions } from '$lib/services/asset.service';
  import { lang, locale } from '$lib/stores/preferences.store';
  import { handlePromiseError } from '$lib/utils';
  import { parseUtcDate } from '$lib/utils/date-time';
  import { isAlbumsRoute, isPeopleRoute } from '$lib/utils/navigation';
  import { toTimelineAsset } from '$lib/utils/timeline-util';
  import {
    type AlbumResponseDto,
    type AssetResponseDto,
    type JournalGraphSearchEntityDto, // fork: journal graph
    getPerson,
    getTagById,
    AssetOrder, // fork: all text
  } from '@immich/sdk';
  import { ActionButton, Button, CommandPaletteDefaultProvider, Icon, IconButton, LoadingSpinner } from '@immich/ui';
  import {
    mdiArrowLeft,
    mdiClose,
    mdiDotsVertical,
    mdiImageOffOutline,
    mdiSelectAll,
    mdiSortCalendarAscending, // fork: all text
    mdiSortCalendarDescending, // fork: all text
  } from '@mdi/js';
  // fork: all text
  import { searchOrderManager } from '$lib/managers/search-order-manager.svelte';
  import { journalFilterManager } from '$lib/managers/journal-filter-manager.svelte'; // fork: journal filter
  import JournalFilterSwitch from '$lib/components/journal-filter/JournalFilterSwitch.svelte'; // fork: journal filter
  import MessagesToggle from '$lib/components/journal-filter/MessagesToggle.svelte'; // fork: messages toggle
  import EntryDateSearchLink from '$lib/components/entry-dates/EntryDateSearchLink.svelte'; // fork: entry dates
  import {
    allTextFetchers, // fork: search expand
    getResultsDateOrder, // fork: chrono arrows
    isDateOrderedSearch,
    isExpandedAllText, // fork: journal graph
    SearchPageLoader,
    type SearchTerms,
  } from '$lib/utils/search-request';
  // fork: search results view
  import DatedResults from '$lib/components/dated-results/DatedResults.svelte';
  import { assetViewerManager } from '$lib/managers/asset-viewer-manager.svelte';
  import { resultsViewManager } from '$lib/managers/results-view-manager.svelte';
  import { navigateToAsset } from '$lib/utils/asset-utils';
  import { mentionTermsForSearch } from '$lib/utils/mentions';
  // fork: search expand
  import SearchExpandToggle from '$lib/components/dated-results/SearchExpandToggle.svelte';
  // fork: meaning search
  import MeaningSearchToggle from '$lib/components/dated-results/MeaningSearchToggle.svelte';
  import { meaningSearchManager } from '$lib/managers/meaning-search-manager.svelte';
  import { searchExpandManager } from '$lib/managers/search-expand-manager.svelte';
  import { searchHighlightManager } from '$lib/managers/search-highlight-manager.svelte'; // fork: meaning highlight
  import { ExpandingSearch } from '$lib/utils/expanding-search';
  import { mdiViewAgendaOutline, mdiViewGridOutline } from '@mdi/js';
  import { onMount, tick, untrack } from 'svelte';
  import { t } from 'svelte-i18n';

  const viewport: Viewport = $state({ width: 0, height: 0 });
  let searchResultsElement: HTMLElement | undefined = $state();

  // The GalleryViewer pushes it's own history state, which causes weird
  // behavior for history.back(). To prevent that we store the previous page
  // manually and navigate back to that.
  let previousRoute = $state<string>(Route.explore());

  let nextPage = $state(1);
  let searchResultAlbums: AlbumResponseDto[] = $state([]);
  let searchResultAssets: AssetResponseDto[] = $state([]);
  let isLoading = $state(true);
  let scrollY = $state(0);
  let scrollYHistory = 0;

  let searchQuery = $derived(page.url.searchParams.get(QueryParameter.QUERY));
  let smartSearchEnabled = $derived(featureFlagsManager.value.smartSearch);
  let terms = $derived<SearchTerms>(searchQuery ? JSON.parse(searchQuery) : {});
  let searchTermKeys = $derived(getObjectKeys(terms));
  // fork: all text
  const searchPageLoader = new SearchPageLoader();
  let dateOrdered = $derived(isDateOrderedSearch(terms, smartSearchEnabled));
  // fork: search results view
  let datedView = $derived(resultsViewManager.view === 'dated');
  let mentionTerms = $derived(mentionTermsForSearch(terms));

  // fork: all text
  const toggleOrder = () => {
    searchOrderManager.toggle();
    handlePromiseError(onSearchQueryUpdate());
  };

  $effect(() => {
    // we want this to *only* be reactive on `terms` (fork: and the journal filter)
    // eslint-disable-next-line @typescript-eslint/no-unused-expressions
    terms;
    // eslint-disable-next-line @typescript-eslint/no-unused-expressions
    journalFilterManager.requestFilter;
    // eslint-disable-next-line @typescript-eslint/no-unused-expressions
    searchExpandManager.mode; // fork: search expand
    // eslint-disable-next-line @typescript-eslint/no-unused-expressions
    meaningSearchManager.enabled; // fork: meaning search
    untrack(() => handlePromiseError(onSearchQueryUpdate()));
  });

  $effect(() => {
    if (scrollY) {
      scrollYHistory = scrollY;
    }
  });

  afterNavigate(({ from }) => {
    // Prevent setting previousRoute to the current page.
    if (from?.url && from.route.id !== page.route.id) {
      previousRoute = from.url.href;
    }
    const route = from?.route?.id;

    if (isPeopleRoute(route)) {
      previousRoute = Route.photos();
    }

    if (isAlbumsRoute(route)) {
      previousRoute = Route.explore();
    }

    tick()
      .then(() => {
        window.scrollTo(0, scrollYHistory);
      })
      .catch(() => {
        // do nothing
      });
  });

  const onAssetDelete = (assetIds: string[]) => {
    const assetIdSet = new Set(assetIds);
    expandingSearch?.remove(assetIds); // fork: search expand
    searchResultAssets = searchResultAssets.filter((asset: AssetResponseDto) => !assetIdSet.has(asset.id));
  };

  const handleSetVisibility = (assetIds: string[]) => {
    assetMultiSelectManager.clear();
    onAssetDelete(assetIds);
  };

  const handleSelectAll = () => {
    assetMultiSelectManager.selectAssets(searchResultAssets.map((asset) => toTimelineAsset(asset)));
  };

  async function onSearchQueryUpdate() {
    // fork: journal graph - whether the user has a graph decides the groups of an all-text search (asked once)
    if (terms.allText !== undefined) {
      await journalGraphManager.ensure();
    }
    nextPage = 1;
    searchResultAssets = [];
    searchResultAlbums = [];
    expandingSearch = undefined; // fork: search expand
    canLoadMoreRelated = false;
    connectedEntities = []; // fork: journal graph
    connectedFailed = false;
    // fork: search groups, meaning highlight - the viewer opened from these results reads their groups and passages
    // (passages belong to the meaning search: with its switch off, or without text embedding on the server, none
    // is asked)
    searchHighlightManager.begin(
      expandedAllText ? terms.allText : undefined,
      (asset) => expandingSearch?.sectionOf(asset),
      { passages: meaningSearchManager.enabled && featureFlagsManager.value.textEmbedding },
    );
    await loadNextPage(true);
  }

  // fork: search expand - an all-text search lists whole-word matches, then the words that contain a term, then
  // the pages closest in meaning (labelled groups). Each later group has its own top-bar switch (fork: meaning
  // search); with both off it is the plain whole-word search. fork: journal graph - when the user has a graph (GET
  // journal-graph/status) the pages connected through the people, places and events the query names come before the
  // related ones
  let expandingSearch: ExpandingSearch | undefined;
  let canLoadMoreRelated = $state(false);
  // the graph takes no filter: its group only for a search narrowed by nothing but its text
  let graphSearch = $derived(
    journalGraphManager.available && connectedFitsSearch(terms, journalFilterManager.requestFilter),
  );
  let connectedEntities = $state<JournalGraphSearchEntityDto[]>([]);
  let connectedFailed = $state(false);
  let expandedAllText = $derived(
    isExpandedAllText(terms, {
      expanded: searchExpandManager.expanded,
      meaning: meaningSearchManager.enabled,
      connected: graphSearch,
    }),
  );
  const sectionOf = (asset: AssetResponseDto) => expandingSearch?.sectionOf(asset);

  /** `request`: a button under the list ("more related pages"; fork: journal graph - the graph's "Retry"). */
  const loadExpanded = async ({ request = false } = {}) => {
    if (!expandingSearch) {
      const search: ExpandingSearch = new ExpandingSearch(
        allTextFetchers(
          { withExif: true, ...terms },
          {
            smartSearchEnabled,
            order: searchOrderManager.order,
            journal: journalFilterManager.requestFilter,
            expanded: searchExpandManager.expanded,
            meaning: meaningSearchManager.enabled,
            connected: graphSearch, // fork: journal graph
            onEntities: (entities) => {
              if (expandingSearch === search) {
                connectedEntities = entities;
              }
            },
          },
        ),
        { descending: searchOrderManager.order === AssetOrder.Desc },
      );
      expandingSearch = search;
    } else if (
      request
        ? expandingSearch.stage !== 'related' && expandingSearch.failed === undefined
        : !expandingSearch.canAutoLoad
    ) {
      nextPage = 0;
      return;
    }
    const current = expandingSearch;
    isLoading = true;
    const outcome = await searchPageLoader.run(
      () => current.next(),
      () => {
        searchResultAssets = current.items;
        nextPage = current.canAutoLoad ? 1 : 0;
        canLoadMoreRelated = current.stage === 'related' && !current.canAutoLoad;
        connectedFailed = current.failed === 'connected'; // fork: journal graph
      },
      $t('loading_search_results_failed'),
    );
    if (outcome !== 'stale') {
      isLoading = false;
    }
  };

  // eslint-disable-next-line svelte/valid-prop-names-in-kit-pages
  export const loadNextPage = async (force?: boolean) => {
    if (!nextPage || (isLoading && !force)) {
      return;
    }
    // fork: search expand
    if (expandedAllText) {
      await loadExpanded();
      return;
    }
    isLoading = true;

    const searchDto: SearchTerms = {
      page: nextPage,
      withExif: true,
      ...terms,
    };

    // fork: page text, all text - only the newest request lands (see SearchPageLoader)
    const outcome = await searchPageLoader.load(
      searchDto,
      {
        smartSearchEnabled,
        language: $lang,
        order: searchOrderManager.order,
        journal: journalFilterManager.requestFilter,
      },
      ({ albums, assets }) => {
        searchResultAlbums.push(...albums.items);
        searchResultAssets.push(...assets.items);
        nextPage = Number(assets.nextPage) || 0;
      },
      $t('loading_search_results_failed'),
    );
    // a stale request leaves isLoading to the newer one still in flight
    if (outcome !== 'stale') {
      isLoading = false;
    }
  };

  function getHumanReadableDate(dateString: string) {
    const date = parseUtcDate(dateString).startOf('day');
    return date.toLocaleString(
      {
        year: 'numeric',
        month: 'long',
        day: 'numeric',
      },
      { locale: $locale },
    );
  }

  function getHumanReadableSearchKey(key: keyof SearchTerms): string {
    const keyMap: Partial<Record<keyof SearchTerms, string>> = {
      takenAfter: $t('start_date'),
      takenBefore: $t('end_date'),
      visibility: $t('in_archive'),
      isFavorite: $t('favorite'),
      isNotInAlbum: $t('not_in_any_album'),
      type: $t('media_type'),
      query: $t('context'),
      city: $t('city'),
      country: $t('country'),
      state: $t('state'),
      make: $t('camera_brand'),
      model: $t('camera_model'),
      lensModel: $t('lens_model'),
      personIds: $t('people'),
      tagIds: $t('tags'),
      originalFileName: $t('file_name_text'),
      originalPath: $t('full_path_or_folder'),
      description: $t('description'),
      queryAssetId: $t('query_asset_id'),
      ocr: $t('ocr'),
      // fork: page text
      pageText: $t('page_text'),
      // fork: all text
      allText: $t('all_text'),
    };
    return keyMap[key] || key;
  }

  async function getPersonName(personIds: string[]) {
    const personNames = await Promise.all(
      personIds.map(async (personId) => {
        const person = await getPerson({ id: personId });

        if (person.name === '') {
          return $t('no_name');
        }

        return person.name;
      }),
    );

    return personNames.join(', ');
  }

  async function getTagNames(tagIds: string[] | null) {
    if (tagIds === null) {
      return $t('untagged');
    }
    const tagNames = await Promise.all(
      tagIds.map(async (tagId) => {
        const tag = await getTagById({ id: tagId });

        return tag.value;
      }),
    );

    return tagNames.join(', ');
  }

  const onAlbumAddAssets = ({ assetIds }: { assetIds: string[] }) => {
    assetMultiSelectManager.clear();

    if (terms.isNotInAlbum) {
      const assetIdSet = new Set(assetIds);
      searchResultAssets = searchResultAssets.filter((asset) => !assetIdSet.has(asset.id));
    }
  };

  function getObjectKeys<T extends object>(obj: T): (keyof T)[] {
    return Object.keys(obj) as (keyof T)[];
  }

  function removeFilter(key: keyof SearchTerms) {
    delete terms[key];
    assetMultiSelectManager.clear();
    void goto(Route.search(terms));
    searchManager.setQuery(terms);
  }

  onMount(() => searchManager.setQuery(terms));
</script>

<svelte:window bind:scrollY />

<OnEvents {onAlbumAddAssets} />

{#if searchTermKeys.length > 0}
  <section id="search-chips" class="mx-auto mt-24 w-full max-w-7xl px-4 sm:px-8 lg:px-12">
    <div class="flex w-full flex-wrap place-content-center place-items-center gap-2.5 sm:gap-3">
      {#each searchTermKeys as searchKey (searchKey)}
        {@const value = terms[searchKey]}
        <div
          class="inline-flex max-w-full items-center rounded-full bg-primary/10 py-1 ps-1 pe-1 text-xs text-primary ring-1 ring-primary/15 transition-shadow hover:ring-primary/25 dark:bg-immich-dark-primary/15 dark:text-immich-dark-primary dark:ring-immich-dark-primary/20 dark:hover:ring-immich-dark-primary/30"
        >
          <span
            class="shrink-0 rounded-full bg-primary px-3 py-1.5 font-medium text-light dark:bg-immich-dark-primary dark:text-immich-dark-gray"
          >
            {getHumanReadableSearchKey(searchKey as keyof SearchTerms)}
          </span>

          {#if value !== true}
            <span class="max-w-[min(36rem,55vw)] min-w-0 truncate px-3 py-1.5 text-immich-fg dark:text-immich-dark-fg">
              {#if (searchKey === 'takenAfter' || searchKey === 'takenBefore') && typeof value === 'string'}
                {getHumanReadableDate(value)}
              {:else if searchKey === 'personIds' && Array.isArray(value)}
                {#await getPersonName(value) then personName}
                  {personName}
                {/await}
              {:else if searchKey === 'tagIds' && (Array.isArray(value) || value === null)}
                {#await getTagNames(value) then tagNames}
                  {tagNames}
                {/await}
              {:else if searchKey === 'rating'}
                {$t('rating_count', { values: { count: value ?? 0 } })}
              {:else if value === null || value === ''}
                {$t('unknown')}
              {:else}
                {value}
              {/if}
            </span>
          {/if}

          <button
            type="button"
            class="ms-0.5 flex size-7 shrink-0 items-center justify-center rounded-full text-primary outline-offset-2 outline-immich-primary transition-colors hover:bg-primary/15 focus-visible:outline-2 dark:text-immich-dark-primary dark:outline-immich-dark-primary dark:hover:bg-immich-dark-primary/20"
            aria-label={$t('remove_filter')}
            title={$t('remove_filter')}
            onclick={() => removeFilter(searchKey)}
          >
            <Icon icon={mdiClose} size="14" />
          </button>
        </div>
      {/each}
    </div>
    <!-- fork: all text - date order for text-match results; fork: journal filter switch beside it -->
    <div class="mt-3 flex flex-wrap items-center justify-center gap-2">
      <JournalFilterSwitch showLabel />
      <MessagesToggle /><!-- fork: messages toggle -->
      <!-- fork: search expand -->
      {#if terms.allText !== undefined}
        <SearchExpandToggle />
        <MeaningSearchToggle /><!-- fork: meaning search -->
      {/if}
      <EntryDateSearchLink query={terms.allText ?? terms.description ?? terms.query} />
      {#if dateOrdered}
        <Button
          size="small"
          variant="ghost"
          color="secondary"
          leadingIcon={searchOrderManager.order === AssetOrder.Asc
            ? mdiSortCalendarAscending
            : mdiSortCalendarDescending}
          data-testid="search-order-toggle"
          onclick={toggleOrder}
        >
          {searchOrderManager.order === AssetOrder.Asc ? $t('oldest_first') : $t('newest_first')}
        </Button>
      {/if}
      <!-- fork: search results view -->
      <Button
        size="small"
        variant="ghost"
        color="secondary"
        leadingIcon={datedView ? mdiViewAgendaOutline : mdiViewGridOutline}
        data-testid="results-view-toggle"
        onclick={() => resultsViewManager.toggle()}
      >
        {datedView ? $t('results_view_dated') : $t('results_view_grid')}
      </Button>
    </div>
  </section>
{/if}

<section
  class="m-4 mb-12 {datedView ? '' : 'max-h-screen'} bg-immich-bg dark:bg-immich-dark-bg"
  bind:clientHeight={viewport.height}
  bind:clientWidth={viewport.width}
  bind:this={searchResultsElement}
>
  <section id="search-content">
    {#if searchResultAssets.length > 0}
      <!-- fork: search results view - dated list; the grid stays mounted (hidden) because it owns the viewer -->
      {#if datedView}
        <DatedResults
          assets={searchResultAssets}
          terms={mentionTerms}
          queryKey={`${searchQuery ?? ''}|${journalFilterManager.requestFilter}`}
          descending={dateOrdered && searchOrderManager.order === AssetOrder.Desc}
          keys={!assetViewerManager.isViewing}
          stickyClass="top-18"
          sectionOf={expandedAllText ? sectionOf : undefined}
          onOpen={(asset) => void navigateToAsset(asset)}
          onEndReached={() => void loadNextPage()}
          onMoreRelated={expandedAllText && canLoadMoreRelated ? () => void loadExpanded({ request: true }) : undefined}
          {connectedEntities}
          onRetryConnected={expandedAllText && connectedFailed ? () => void loadExpanded({ request: true }) : undefined}
          passageOf={expandedAllText
            ? (asset) => searchHighlightManager.passageFor(asset.id, asset.exifInfo?.description)
            : undefined}
          onPassageWanted={expandedAllText ? (asset) => searchHighlightManager.request(asset.id) : undefined}
        />
      {/if}
      <div class:hidden={datedView}>
        <GalleryViewer
          assets={searchResultAssets}
          assetInteraction={assetMultiSelectManager}
          onEndReached={datedView ? undefined : loadNextPage}
          showArchiveIcon={true}
          viewport={datedView ? { width: viewport.width, height: 0 } : viewport}
          onReload={onSearchQueryUpdate}
          slidingWindowOffset={searchResultsElement.offsetTop}
          dateOrder={getResultsDateOrder(terms, smartSearchEnabled, searchOrderManager.order)}
        />
      </div>
    {:else if !isLoading}
      <div class="flex min-h-[calc(66vh-11rem)] w-full place-content-center items-center dark:text-white">
        <div class="flex flex-col content-center items-center text-center">
          <Icon icon={mdiImageOffOutline} size="3.5em" />
          <p class="mt-5 text-3xl font-medium">{$t('no_results')}</p>
          <p class="text-base font-normal">{$t('no_results_description')}</p>
        </div>
      </div>
    {/if}

    {#if isLoading}
      <div class="flex items-center justify-center py-16">
        <LoadingSpinner size="giant" />
      </div>
    {/if}
  </section>

  <section>
    {#if assetMultiSelectManager.selectionActive}
      <div class="fixed inset-s-0 top-0 z-2 w-full">
        <AssetSelectControlBar>
          {@const Actions = getAssetBulkActions($t)}
          <CommandPaletteDefaultProvider name={$t('assets')} actions={Object.values(Actions)} />

          <ActionButton action={Actions.CreateSharedLink} />
          <IconButton
            shape="round"
            color="secondary"
            variant="ghost"
            aria-label={$t('select_all')}
            icon={mdiSelectAll}
            onclick={handleSelectAll}
          />
          <ActionButton action={Actions.AddToAlbum} />
          <ActionButton action={Actions.FindSimilar} />
          {#if assetMultiSelectManager.isAllUserOwned}
            <FavoriteAction
              removeFavorite={assetMultiSelectManager.isAllFavorite}
              onFavorite={(ids, isFavorite) => {
                for (const id of ids) {
                  const asset = searchResultAssets.find((asset) => asset.id === id);
                  if (asset) {
                    asset.isFavorite = isFavorite;
                  }
                }
              }}
            />

            <RotateAction />
            <ButtonContextMenu icon={mdiDotsVertical} title={$t('menu')}>
              <ActionMenuItem action={Actions.AddToAlbum} />
              <DownloadAction menuItem />
              <ChangeDate menuItem />
              <ChangeDescription menuItem />
              <ChangeLocation menuItem />
              <ArchiveAction menuItem unarchive={assetMultiSelectManager.isAllArchived} />
              <SetVisibilityAction menuItem onVisibilitySet={handleSetVisibility} />
              <ActionMenuItem action={Actions.Tag} />
              <DeleteAssets menuItem {onAssetDelete} onUndoDelete={onSearchQueryUpdate} />
              <hr />
              <ActionMenuItem action={Actions.RegenerateThumbnailJob} />
              <ActionMenuItem action={Actions.RefreshMetadataJob} />
              <ActionMenuItem action={Actions.TranscodeVideoJob} />
            </ButtonContextMenu>
          {:else}
            <DownloadAction />
          {/if}
        </AssetSelectControlBar>
      </div>
    {:else}
      <div class="fixed inset-s-0 top-0 z-2 w-full">
        <ControlAppBar onClose={() => goto(previousRoute)} backIcon={mdiArrowLeft}>
          <div class="mx-auto w-full max-w-2xl pe-2">
            <SearchBar grayTheme={false} />
          </div>
        </ControlAppBar>
      </div>
    {/if}
  </section>
</section>
