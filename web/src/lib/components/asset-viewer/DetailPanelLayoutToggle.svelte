<script lang="ts">
  // fork: small "Tags | Classic" switch in the info panel header; choice persists per browser (localStorage).
  import { DetailPanelLayout, detailPanelLayoutManager } from '$lib/managers/detail-panel-layout-manager.svelte';
  import { t } from 'svelte-i18n';

  const choices = $derived([
    { layout: DetailPanelLayout.Tags, label: $t('tags') },
    { layout: DetailPanelLayout.Classic, label: $t('info_panel_layout_classic') },
  ]);
</script>

<div
  role="group"
  aria-label={$t('info_panel_layout')}
  class="ms-auto flex overflow-hidden rounded-full border border-gray-300 text-xs dark:border-gray-700"
  data-testid="detail-panel-layout-toggle"
>
  {#each choices as choice (choice.layout)}
    {@const active = detailPanelLayoutManager.layout === choice.layout}
    <button
      type="button"
      aria-pressed={active}
      class="px-3 py-1 transition-colors {active
        ? 'bg-primary text-light'
        : 'text-gray-600 hover:bg-gray-200 dark:text-gray-300 dark:hover:bg-gray-700'}"
      onclick={() => (detailPanelLayoutManager.layout = choice.layout)}
    >
      {choice.label}
    </button>
  {/each}
</div>
