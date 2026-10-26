<script lang="ts">
  // Fork: filtered upload on/off switch (see .planning/specs/filtered-upload-SPEC.md)
  import { filteredUploadEnabled } from '$lib/stores/filtered-upload.store';
  import { Switch } from '@immich/ui';
  import { t } from 'svelte-i18n';

  type Props = {
    showLabel?: boolean;
    class?: string;
  };

  let { showLabel = true, class: className = '' }: Props = $props();
</script>

<label class="flex cursor-pointer items-center gap-2 text-sm {className}" title={$t('filtered_upload_description')}>
  <Switch
    checked={$filteredUploadEnabled}
    onCheckedChange={(checked: boolean) => filteredUploadEnabled.set(checked)}
    aria-label={$t('filtered_upload')}
  />
  {#if showLabel}
    <span class="whitespace-nowrap">{$t('filtered_upload')}</span>
  {/if}
</label>
