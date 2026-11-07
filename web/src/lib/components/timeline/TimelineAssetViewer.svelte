<script lang="ts">
  import type { Action } from '$lib/components/asset-viewer/actions/action';
  import type { AssetCursor } from '$lib/components/asset-viewer/AssetViewer.svelte';
  import OnEvents from '$lib/components/OnEvents.svelte';
  import { AssetAction } from '$lib/constants';
  import { assetViewerManager } from '$lib/managers/asset-viewer-manager.svelte';
  import { assetCacheManager } from '$lib/managers/AssetCacheManager.svelte';
  import { authManager } from '$lib/managers/auth-manager.svelte';
  import { TimelineManager } from '$lib/managers/timeline-manager/timeline-manager.svelte';
  // fork: chrono arrows
  import {
    ArrowDirectionTracker,
    orientNeighbours,
    pickRemovalTarget,
    viewerArrowModeManager,
  } from '$lib/managers/viewer-arrow-mode-manager.svelte';
  import type { TimelineAsset } from '$lib/managers/timeline-manager/types';
  // fork: journal filter
  import { findTimelineMonthForAsset } from '$lib/managers/timeline-manager/internal/search-support.svelte';
  import { timelineNeighboursByDate } from '$lib/utils/journal-filter-neighbours';
  import { isJournalExcluded } from '$lib/utils/journal-filter';
  import { websocketEvents } from '$lib/stores/websocket';
  import { handlePromiseError } from '$lib/utils';
  import { navigateToAsset } from '$lib/utils/asset-utils';
  import { handleErrorAsync } from '$lib/utils/handle-error';
  import { navigate } from '$lib/utils/navigation';
  import { toTimelineAsset } from '$lib/utils/timeline-util';
  import { type AlbumResponseDto, type AssetResponseDto, type PersonResponseDto, getAssetInfo } from '@immich/sdk';
  import { onDestroy, onMount, untrack } from 'svelte';
  import { t } from 'svelte-i18n';

  interface Props {
    timelineManager: TimelineManager;
    invisible: boolean;
    withStacked?: boolean;
    isShared?: boolean;
    album?: AlbumResponseDto;
    person?: PersonResponseDto;
    removeAction?: AssetAction.UNARCHIVE | AssetAction.ARCHIVE | AssetAction.SET_VISIBILITY_TIMELINE | null;
  }

  let {
    timelineManager,
    // eslint-disable-next-line no-useless-assignment
    invisible = $bindable(false),
    removeAction,
    withStacked = false,
    isShared = false,
    album,
    person,
  }: Props = $props();

  const getAsset = (id: string) => {
    return handleErrorAsync(
      () => assetCacheManager.getAsset({ ...authManager.params, id }),
      $t('error_retrieving_asset_information'),
    );
  };

  const getNextAsset = async (currentAsset: AssetResponseDto) => {
    const earlierTimelineAsset = await timelineManager.getEarlierAsset(currentAsset);
    if (!earlierTimelineAsset) {
      return;
    }
    return getAsset(earlierTimelineAsset.id);
  };

  const getPreviousAsset = async (currentAsset: AssetResponseDto) => {
    const laterTimelineAsset = await timelineManager.getLaterAsset(currentAsset);
    if (!laterTimelineAsset) {
      return;
    }
    return getAsset(laterTimelineAsset.id);
  };

  // fork: chrono arrows - the grid neighbours are fetched once per asset (token-guarded: a slow load for an earlier
  // asset can't overwrite a later one) and oriented synchronously, so a mode toggle re-orients without a refetch.
  let grid = $state<{ current: AssetResponseDto; next?: AssetResponseDto; previous?: AssetResponseDto }>({
    current: assetViewerManager.asset!,
  });
  let loadToken = 0;
  const swapArrows = $derived(viewerArrowModeManager.swapFor(timelineManager.getAssetOrder()));
  const assetCursor: AssetCursor = $derived.by(() => {
    const { next, previous } = orientNeighbours({ next: grid.next, previous: grid.previous }, swapArrows);
    return {
      // AssetViewer updates `cursor.current` in place (stack navigation, rating): keep that write reactive
      get current() {
        return grid.current;
      },
      set current(asset: AssetResponseDto) {
        grid.current = asset;
      },
      nextAsset: next,
      previousAsset: previous,
      swapped: swapArrows,
    };
  });
  const directionTracker = new ArrowDirectionTracker();
  $effect(() => directionTracker.observe(assetCursor));

  /** fork: chrono arrows - open the neighbour in the direction the user was going (see removalOrder). */
  const navigateAfterRemoval = async () => {
    const target = pickRemovalTarget(assetCursor, swapArrows, directionTracker.last);
    if (target) {
      directionTracker.expect(target.asset.id, target.direction);
    }
    return navigateToAsset(target?.asset);
  };

  /** fork: journal filter - the shown asset is filtered out: its neighbours are the nearest assets by date */
  const getFilteredOutNeighbours = async (currentAsset: AssetResponseDto) => {
    const { next, previous } = await timelineNeighboursByDate(timelineManager, currentAsset);
    return Promise.all([next && getAsset(next.id), previous && getAsset(previous.id)]);
  };

  const loadCloseAssets = async (currentAsset: AssetResponseDto) => {
    const token = ++loadToken;
    // fork: journal filter - an asset the filter hid is in no loaded month: skip the grid lookups (they would fetch
    // its month for nothing) and go straight to the nearest listed assets by date
    // (reads isInitialized, tracked, so a filter switch re-runs this; the month scan itself is untracked)
    const filteredOut =
      !!timelineManager.journalFilter &&
      timelineManager.isInitialized &&
      untrack(
        () =>
          !findTimelineMonthForAsset(timelineManager, currentAsset.id) &&
          isJournalExcluded(timelineManager.journalFilter, toTimelineAsset(currentAsset)),
      );
    let [next, previous] = filteredOut
      ? await getFilteredOutNeighbours(currentAsset)
      : await Promise.all([getNextAsset(currentAsset), getPreviousAsset(currentAsset)]);
    if (
      !filteredOut &&
      !next &&
      !previous &&
      timelineManager.journalFilter &&
      !findTimelineMonthForAsset(timelineManager, currentAsset.id)
    ) {
      // not known to be filtered out (no tags in the payload), but the filtered timeline does not hold it either
      [next, previous] = await getFilteredOutNeighbours(currentAsset);
    }
    if (token !== loadToken) {
      return;
    }
    grid = { current: currentAsset, next, previous };
  };

  //TODO: replace this with async derived in svelte 6
  // fork: journal filter - this also re-runs when the timeline reloads (the neighbour lookup reads isInitialized), so a
  // filter switch re-computes the arrows while the viewer stays on the current asset
  $effect(() => {
    const asset = assetViewerManager.asset;
    if (asset) {
      handlePromiseError(loadCloseAssets(asset));
    }
  });

  const handleRandom = async () => {
    const randomAsset = await timelineManager.getRandomAsset();
    if (!randomAsset) {
      return;
    }

    await navigate({ targetRoute: 'current', assetId: randomAsset.id });
    return { id: randomAsset.id };
  };

  const handleClose = async (assetId: string) => {
    invisible = true;
    assetViewerManager.gridScrollTarget = { at: assetId };
    await navigate({
      targetRoute: 'current',
      assetId: null,
      assetGridRouteSearchParams: assetViewerManager.gridScrollTarget,
    });
  };

  const onAlbumRemoveAssets = async ({ assetIds, albumIds }: { assetIds: string[]; albumIds: string[] }) => {
    if (!!album && albumIds.includes(album.id) && assetIds.includes(assetCursor.current.id)) {
      // eslint-disable-next-line @typescript-eslint/no-unused-expressions
      (await navigateAfterRemoval()) || (await handleClose(assetCursor.current.id)); // fork: chrono arrows
    }
  };

  const handlePreAction = async (action: Action) => {
    switch (action.type) {
      case removeAction:
      case AssetAction.TRASH:
      case AssetAction.RESTORE:
      case AssetAction.DELETE:
      case AssetAction.ARCHIVE:
      case AssetAction.SET_VISIBILITY_LOCKED:
      case AssetAction.SET_VISIBILITY_TIMELINE: {
        // must update manager before performing any navigation
        timelineManager.removeAssets([action.asset.id]);

        // find the next asset to show or close the viewer
        // eslint-disable-next-line @typescript-eslint/no-unused-expressions
        (await navigateAfterRemoval()) || (await handleClose(action.asset.id)); // fork: chrono arrows

        break;
      }
      // no default
    }
  };
  const handleAction = (action: Action) => {
    switch (action.type) {
      case AssetAction.ARCHIVE:
      case AssetAction.UNARCHIVE: {
        timelineManager.upsertAssets([action.asset]);
        break;
      }
      // no default
    }
  };
  const handleUndoDelete = async (assets: TimelineAsset[]) => {
    timelineManager.upsertAssets(assets);
    if (assets.length === 0) {
      return;
    }

    const restoredAsset = assets[0];
    const asset = await getAssetInfo({ ...authManager.params, id: restoredAsset.id });
    assetViewerManager.setAsset(asset);
    await navigate({ targetRoute: 'current', assetId: restoredAsset.id });
  };

  const handleUpdateOrUpload = (asset: AssetResponseDto) => {
    if (asset.id === assetCursor.current.id) {
      void loadCloseAssets(asset);
    }
  };

  onMount(() => {
    const unsubscribes = [
      websocketEvents.on('on_upload_success', (asset: AssetResponseDto) => handleUpdateOrUpload(asset)),
      websocketEvents.on('on_asset_update', (asset: AssetResponseDto) => handleUpdateOrUpload(asset)),
    ];
    return () => {
      for (const unsubscribe of unsubscribes) {
        unsubscribe();
      }
    };
  });

  onDestroy(() => {
    assetCacheManager.invalidate();
  });
</script>

<OnEvents {onAlbumRemoveAssets} />

{#await import('$lib/components/asset-viewer/AssetViewer.svelte') then { default: AssetViewer }}
  <AssetViewer
    {withStacked}
    cursor={assetCursor}
    sequenceNavigation
    {isShared}
    {album}
    {person}
    onAssetChange={(asset) => {
      timelineManager?.upsertAssets([toTimelineAsset(asset)]);
    }}
    preAction={handlePreAction}
    onAction={(action) => {
      handleAction(action);
      assetCacheManager.invalidate();
    }}
    onUndoDelete={handleUndoDelete}
    onRandom={handleRandom}
    onClose={handleClose}
  />
{/await}
