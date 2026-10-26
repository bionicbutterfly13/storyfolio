<script lang="ts">
  import AlbumCard from '$lib/components/album-page/AlbumCard.svelte';
  import {
    continueVault,
    getHiddenAlbums,
    getVaultStatus,
    leaveVault,
    lockVault,
    resetVault,
    setupVault,
    unhideAlbum,
    unlockVault,
    vaultInvalidated,
    vaultStatus,
    VaultError,
  } from '$lib/services/vault.service';
  import type { AlbumResponseDto } from '@immich/sdk';
  import { Button } from '@immich/ui';
  import { onMount } from 'svelte';
  import { t } from 'svelte-i18n';

  let ready = $state(false);
  let lockUnconfirmed = $state(false);
  let busy = $state(false);
  let error = $state<
    '' | 'vault.unavailable' | 'vault.invalid_pin' | 'vault.cooldown' | 'vault.request_failed' | 'vault.lock_failed'
  >('');
  let albums = $state<AlbumResponseDto[]>([]);
  let pin = $state('');
  let confirmation = $state('');
  let proof = $state('');
  let proofType = $state<'password' | 'nativePin'>('password');
  let resetting = $state(false);
  let requestVersion = 0;
  const clearCredentials = () => {
    pin = '';
    confirmation = '';
    proof = '';
  };
  onMount(() => {
    lockUnconfirmed = new URL(location.href).searchParams.get('lock') === 'failed';
    if (lockUnconfirmed) {
      error = 'vault.lock_failed';
    }
    let disposed = false;
    const unsubscribe = vaultInvalidated.subscribe(() => {
      requestVersion++;
      albums = [];
      clearCredentials();
    });
    const load = async () => {
      const version = requestVersion;
      try {
        const status = await getVaultStatus();
        if (disposed || version !== requestVersion) {
          return;
        }
        ready = true;
        // Never create album requests, covers, or counts before a server-confirmed grant.
        if (status.unlocked && !lockUnconfirmed) {
          const result = await getHiddenAlbums(status);
          if (!disposed && version === requestVersion) {
            albums = result;
          }
        }
      } catch {
        albums = [];
        error = 'vault.unavailable';
      }
    };
    void load();
    return () => {
      disposed = true;
      requestVersion++;
      unsubscribe();
      clearCredentials();
      albums = [];
    };
  });
  const submit = async (event: SubmitEvent) => {
    event.preventDefault();
    error = '';
    const status = $vaultStatus;
    const creating = !status || !status.configured;
    if (!/^[0-9]{6}$/.test(pin) || ((creating || resetting) && (pin !== confirmation || !proof))) {
      error = 'vault.invalid_pin';
      return;
    }
    busy = true;
    // Clear credential fields before awaiting network I/O. They never enter persistent stores.
    const typedPin = pin;
    const credential = proofType === 'password' ? { password: proof } : { nativePin: proof };
    clearCredentials();
    try {
      if (resetting) {
        await resetVault(typedPin, credential);
        leaveVault('/photos');
      } else if (creating) {
        await setupVault(typedPin, credential);
        leaveVault('/hidden-galleries');
      } else {
        await unlockVault(typedPin);
        await continueVault('/hidden-galleries');
      }
    } catch (error_) {
      error = error_ instanceof VaultError && error_.status === 429 ? 'vault.cooldown' : 'vault.request_failed';
      albums = [];
      busy = false;
    }
  };
  const lock = async () => {
    busy = true;
    albums = [];
    try {
      await lockVault();
      leaveVault('/photos');
    } catch {
      // A failed request may leave the server grant active: clear caches into a metadata-free retry page.
      leaveVault('/hidden-galleries?lock=failed');
    }
  };
  const unhide = async (albumId: string) => {
    busy = true;
    error = '';
    try {
      await unhideAlbum(albumId);
      await continueVault('/hidden-galleries');
    } catch {
      albums = [];
      error = 'vault.request_failed';
      busy = false;
    }
  };
</script>

<div class="mx-auto flex w-full max-w-6xl flex-col gap-5 p-4 md:p-8">
  <h1 class="text-2xl font-semibold">{$t('vault.title')}</h1>
  {#if error}<p role="alert">{$t(error)}</p>{/if}
  {#if !ready}
    <p role="status">{$t('vault.checking')}</p>
  {:else if lockUnconfirmed}
    <Button onclick={lock} disabled={busy}>{$t('vault.lock')}</Button>
  {:else if $vaultStatus && $vaultStatus.unlocked && !resetting}
    <div class="flex flex-wrap gap-3">
      <Button onclick={lock} disabled={busy}>{$t('vault.lock')}</Button>
      <Button
        onclick={() => {
          albums = [];
          resetting = true;
        }}
        disabled={busy}>{$t('vault.reset')}</Button
      >
    </div>
    {#if albums.length === 0 && !error}<p>{$t('vault.empty')}</p>{/if}
    <ul class="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
      {#each albums as album (album.id)}
        <li>
          <a href={`/albums/${album.id}`} data-sveltekit-preload-data="off"><AlbumCard {album} showItemCount /></a>
          <Button onclick={() => unhide(album.id)} disabled={busy}>{$t('vault.unhide')}</Button>
        </li>
      {/each}
    </ul>
  {:else if $vaultStatus}
    <p>
      {$t(
        $vaultStatus.configured
          ? resetting
            ? 'vault.reset_description'
            : 'vault.unlock_description'
          : 'vault.setup_description',
      )}
    </p>
    <form onsubmit={submit} class="flex max-w-md flex-col gap-4">
      <label class="flex flex-col gap-2">
        <span>{$t(resetting || !$vaultStatus.configured ? 'vault.new_pin' : 'vault.pin')}</span>
        <input
          class="rounded-lg border p-3"
          type="password"
          inputmode="numeric"
          pattern={'[0-9]{6}'}
          minlength="6"
          maxlength="6"
          autocomplete="off"
          required
          bind:value={pin}
          disabled={busy}
        />
      </label>
      {#if !$vaultStatus.configured || resetting}
        <label class="flex flex-col gap-2">
          <span>{$t('vault.confirm_pin')}</span>
          <input
            class="rounded-lg border p-3"
            type="password"
            inputmode="numeric"
            pattern={'[0-9]{6}'}
            minlength="6"
            maxlength="6"
            autocomplete="off"
            required
            bind:value={confirmation}
            disabled={busy}
          />
        </label>
        <label class="flex flex-col gap-2">
          <span>{$t('vault.verify_with')}</span>
          <select class="rounded-lg border p-3" bind:value={proofType} onchange={() => (proof = '')} disabled={busy}>
            <option value="password">{$t('vault.account_password')}</option>
            <option value="nativePin">{$t('vault.existing_native_pin')}</option>
          </select>
        </label>
        <label class="flex flex-col gap-2">
          <span>{$t(proofType === 'password' ? 'vault.account_password' : 'vault.existing_native_pin')}</span>
          <input
            class="rounded-lg border p-3"
            type="password"
            autocomplete="off"
            required
            bind:value={proof}
            disabled={busy}
          />
        </label>
      {/if}
      <Button type="submit" disabled={busy}
        >{$t(resetting ? 'vault.reset' : $vaultStatus.configured ? 'vault.unlock' : 'vault.setup')}</Button
      >
    </form>
    {#if $vaultStatus.configured && !resetting}
      <button
        type="button"
        class="w-fit underline"
        onclick={() => {
          clearCredentials();
          resetting = true;
        }}>{$t('vault.forgot_pin')}</button
      >
    {:else if resetting}
      <button
        type="button"
        class="w-fit underline"
        onclick={() => {
          clearCredentials();
          resetting = false;
        }}>{$t('cancel')}</button
      >
    {/if}
  {/if}
</div>
