<script lang="ts">
  import { assetViewerManager } from '$lib/managers/asset-viewer-manager.svelte';
  let { invisible = $bindable(false) }: { invisible?: boolean } = $props();
</script>

<button
  onclick={() => {
    invisible = true;
    assetViewerManager.gridScrollTarget = { at: assetViewerManager.asset!.id };
    assetViewerManager.showAssetViewer(false);
  }}>Close gallery test viewer</button
>
