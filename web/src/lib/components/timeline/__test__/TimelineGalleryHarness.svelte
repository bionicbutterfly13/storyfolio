<script lang="ts">
  import { assetViewerManager } from '$lib/managers/asset-viewer-manager.svelte';
  import Timeline from '$lib/components/timeline/Timeline.svelte';
  import type { AssetMultiSelectManager } from '$lib/managers/asset-multi-select-manager.svelte';
  import type { TimelineManager } from '$lib/managers/timeline-manager/timeline-manager.svelte';
  import type { TimelineManagerOptions } from '$lib/managers/timeline-manager/types';

  let {
    galleryAlbumId,
    options,
    assetInteraction,
  }: {
    galleryAlbumId?: string;
    options: TimelineManagerOptions;
    assetInteraction: AssetMultiSelectManager;
  } = $props();
  let timelineManager = $state<TimelineManager>();
  let timeline: Timeline;
  export const setViewport = (width: number, height: number) => {
    if (timelineManager) {
      timelineManager.viewportWidth = width;
      timelineManager.viewportHeight = height;
    }
  };
  export const setHeaderHeight = (height: number) => {
    if (timelineManager) timelineManager.topSectionHeight = height;
  };
  export const restoreScroll = () => timeline.scrollAfterNavigate();
</script>

<div style:display={assetViewerManager.isViewing ? 'none' : undefined}>
  <Timeline
    bind:this={timeline}
    enableRouting={false}
    bind:timelineManager
    {options}
    {assetInteraction}
    {galleryAlbumId}
  />
</div>
