<script lang="ts">
  import { Icon, PinInput } from '@immich/ui';
  import { mdiLockOutline } from '@mdi/js';
  import { onMount, tick } from 'svelte';
  import type { UnlockResult } from '$lib/services/app-lock';

  // fork: app-wide PIN lock screen. Mounted straight into <body> by the app-lock service, outside the
  // SvelteKit tree, so it shows even while the first route load is still waiting for the PIN.
  // Plain English text: translations may not be loaded yet when a document opens locked.
  // "Forgot your PIN" re-authenticates with the login password and sets a new PIN, so the lock can
  // never shut the owner out of their own library.

  interface Props {
    id: string;
    unlock: (pinCode: string) => Promise<UnlockResult>;
    resetPin: (password: string, newPinCode: string) => Promise<UnlockResult>;
    signOut: () => Promise<void>;
  }

  let { id, unlock, resetPin, signOut }: Props = $props();

  let mode = $state<'pin' | 'reset'>('pin');
  let pinCode = $state('');
  let isBadPinCode = $state(false);
  let attemptsRemaining = $state<number | undefined>();
  let busy = $state(false);

  let password = $state('');
  let newPin = $state('');
  let confirmPin = $state('');
  let resetError = $state('');

  const attemptsText = (remaining: number | undefined) =>
    remaining === undefined
      ? '.'
      : `. ${remaining} ${remaining === 1 ? 'attempt' : 'attempts'} left before you are signed out.`;

  const handleUnlock = async (code: string) => {
    if (busy) {
      return;
    }
    busy = true;
    try {
      const result = await unlock(code);
      if (result.ok) {
        return;
      }
      if (result.loggedOut) {
        location.assign('/auth/login');
        return;
      }
      isBadPinCode = true;
      attemptsRemaining = result.attemptsRemaining;
      pinCode = '';
      await tick();
      focusPin();
    } finally {
      busy = false;
    }
  };

  const showReset = async () => {
    mode = 'reset';
    resetError = '';
    await tick();
    document.querySelector<HTMLInputElement>(`#${id} [data-testid="app-lock-password"]`)?.focus();
  };

  const showPin = async () => {
    mode = 'pin';
    password = '';
    newPin = '';
    confirmPin = '';
    resetError = '';
    await tick();
    focusPin();
  };

  const handleReset = async (event: SubmitEvent) => {
    event.preventDefault();
    if (busy) {
      return;
    }
    if (!password) {
      resetError = 'Enter your Immich login password.';
      return;
    }
    if (!/^\d{6}$/.test(newPin)) {
      resetError = 'Choose a new 6-digit PIN.';
      return;
    }
    if (newPin !== confirmPin) {
      resetError = 'The two new PINs do not match.';
      return;
    }
    busy = true;
    try {
      const result = await resetPin(password, newPin);
      password = '';
      if (result.ok) {
        return;
      }
      if (result.loggedOut) {
        location.assign('/auth/login');
        return;
      }
      resetError = `Wrong password${attemptsText(result.attemptsRemaining)}`;
    } finally {
      busy = false;
    }
  };

  // Keys typed here must never reach page shortcuts underneath.
  const stop = (event: Event) => event.stopPropagation();

  // Ready to type the PIN at once: on mount, when the tab returns, and after a wrong PIN.
  const focusPin = () => {
    if (mode === 'pin') {
      document.querySelector<HTMLInputElement>(`#${id} input`)?.focus();
    }
  };
  onMount(() => {
    focusPin();
    const onVisible = () => document.visibilityState === 'visible' && focusPin();
    document.addEventListener('visibilitychange', onVisible);
    addEventListener('focus', focusPin);
    return () => {
      document.removeEventListener('visibilitychange', onVisible);
      removeEventListener('focus', focusPin);
    };
  });
</script>

<div
  {id}
  class="bg-light text-dark"
  style="position: fixed; inset: 0; z-index: 2147483647; display: flex; align-items: center; justify-content: center;"
  role="dialog"
  aria-modal="true"
  aria-label="Immich is locked"
  tabindex="-1"
  onkeydown={stop}
  onkeyup={stop}
  onkeypress={stop}
>
  <div style="display: flex; width: 24rem; flex-direction: column; align-items: center; gap: 1.5rem;">
    <div class:text-danger={isBadPinCode || !!resetError} class:text-primary={!isBadPinCode && !resetError}>
      <Icon icon={mdiLockOutline} size="64" />
    </div>
    {#if mode === 'pin'}
      <p class="text-center text-sm">
        Immich is locked. Enter your Immich PIN code (the same PIN as your Locked Folder).
      </p>
      <PinInput password autofocus bind:value={pinCode} onComplete={handleUnlock} />
      {#if isBadPinCode}
        <p class="text-center text-sm text-danger" data-testid="app-lock-error">
          Wrong PIN code{attemptsText(attemptsRemaining)}
        </p>
      {/if}
      <button type="button" class="text-sm underline" data-testid="app-lock-forgot" onclick={() => void showReset()}>
        Forgot your PIN? Use your password
      </button>
    {:else}
      <form
        style="display: flex; width: 100%; flex-direction: column; align-items: center; gap: 1rem;"
        onsubmit={handleReset}
        data-testid="app-lock-reset-form"
      >
        <p class="text-center text-sm">Enter your Immich login password, then choose a new PIN.</p>
        <input
          type="password"
          autocomplete="off"
          data-testid="app-lock-password"
          aria-label="Login password"
          placeholder="Login password"
          class="w-full rounded-xl border-2 bg-gray-100 px-3 py-2 dark:border-gray-700 dark:bg-gray-800"
          bind:value={password}
        />
        <p class="text-sm">New PIN</p>
        <PinInput password bind:value={newPin} />
        <p class="text-sm">New PIN again</p>
        <PinInput password bind:value={confirmPin} />
        {#if resetError}
          <p class="text-center text-sm text-danger" data-testid="app-lock-reset-error">{resetError}</p>
        {/if}
        <button
          type="submit"
          class="rounded-xl bg-primary px-4 py-2 text-sm text-light"
          data-testid="app-lock-reset-submit"
          disabled={busy}
        >
          Set new PIN and unlock
        </button>
        <button type="button" class="text-sm underline" onclick={() => void showPin()}>Back to PIN</button>
      </form>
    {/if}
    <button type="button" class="text-sm underline" onclick={() => void signOut()}>Sign out</button>
  </div>
</div>
