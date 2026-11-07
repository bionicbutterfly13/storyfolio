<script lang="ts">
  let { assets }: { assets: { id: string }[] } = $props();
</script>

<ol data-testid="gallery">
  {#each assets as asset (asset.id)}
    <li>{asset.id}</li>
  {/each}
</ol>
