<script lang="ts">
  import { continueVault, hideAlbum, vaultStatus } from '$lib/services/vault.service';
  import { Button } from '@immich/ui';
  import { t } from 'svelte-i18n';

  const { albumId }: { albumId: string } = $props();
  let confirming = $state(false);
  let busy = $state(false);
  let failed = $state(false);
  const hide = async () => {
    busy = true;
    failed = false;
    try {
      await hideAlbum(albumId);
      await continueVault('/albums');
    } catch {
      failed = true;
      busy = false;
    }
  };
</script>

{#if $vaultStatus}
  <div class="flex flex-col gap-3">
    {#if !$vaultStatus.unlocked}
      <a class="underline" href="/hidden-galleries" data-sveltekit-preload-data="off">{$t('vault.unlock_to_hide')}</a>
    {:else if confirming}
      <p>{$t('vault.hide_confirmation')}</p>
      {#if failed}<p role="alert">{$t('vault.hide_failed')}</p>{/if}
      <div class="flex gap-2">
        <Button onclick={hide} disabled={busy}>{$t('vault.hide_gallery')}</Button>
        <Button onclick={() => (confirming = false)} disabled={busy}>{$t('cancel')}</Button>
      </div>
    {:else}
      <Button onclick={() => (confirming = true)}>{$t('vault.hide_gallery')}</Button>
    {/if}
  </div>
{/if}
