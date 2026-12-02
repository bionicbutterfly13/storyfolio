<script lang="ts">
  // fork: journal graph - the hidden gallery owns the viewer; like the real one, removing the shown page (trash,
  // archive in the viewer) takes it out of the array it was given
  import type { AssetResponseDto } from '@immich/sdk';
  let { assets }: { assets: AssetResponseDto[] } = $props();
</script>

<div data-testid="gallery" data-count={assets.length}>
  <button type="button" data-testid="viewer-remove-first" onclick={() => assets.shift()}>remove</button>
</div>
