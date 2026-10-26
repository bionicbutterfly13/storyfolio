<script lang="ts">
  import type { AssetResponseDto } from '@immich/sdk';
  import type { AssetMultiSelectManager } from '$lib/managers/asset-multi-select-manager.svelte';
  import { toTimelineAsset } from '$lib/utils/timeline-util';
  let {
    assets,
    assetInteraction,
    showSelectCheckbox,
  }: {
    assets: AssetResponseDto[];
    assetInteraction: AssetMultiSelectManager;
    showSelectCheckbox?: boolean;
  } = $props();
</script>

<div data-testid="results" data-checkboxes={showSelectCheckbox}>
  {#each assets as asset (asset.id)}
    <button onclick={() => assetInteraction.selectAsset(toTimelineAsset(asset))}>{asset.id}</button>
  {/each}
</div>
