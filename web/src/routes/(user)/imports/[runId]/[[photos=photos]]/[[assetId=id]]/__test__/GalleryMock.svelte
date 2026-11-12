<script lang="ts">
  // fork: imports view - GalleryViewer stand-in: one link per asset, in the order given
  import type { AssetResponseDto } from '@immich/sdk';
  let { assets }: { assets: AssetResponseDto[] } = $props();
</script>

<div data-testid="gallery">
  {#each assets as asset (asset.id)}
    <span data-testid="gallery-asset">{asset.id}</span>
  {/each}
</div>
