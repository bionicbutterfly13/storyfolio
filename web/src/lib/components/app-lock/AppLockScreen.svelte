<script lang="ts">
  import { Icon, PinInput } from '@immich/ui';
  import { mdiLockOutline } from '@mdi/js';
  import { onMount, tick } from 'svelte';
  import type { UnlockResult } from '$lib/services/app-lock';

  // fork: app-wide PIN lock screen. Mounted straight into <body> by the app-lock service, outside the
  // SvelteKit tree, so it shows even while the first route load is still waiting for the PIN.
  // Plain English text: translations may not be loaded yet when a document opens locked.

  interface Props {
    id: string;
    unlock: (pinCode: string) => Promise<UnlockResult>;
    signOut: () => Promise<void>;
  }

  let { id, unlock, signOut }: Props = $props();

  let pinCode = $state('');
  let isBadPinCode = $state(false);
  let attemptsRemaining = $state<number | undefined>();
  let busy = $state(false);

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

  // Keys typed here must never reach page shortcuts underneath.
  const stop = (event: Event) => event.stopPropagation();

  // Ready to type the PIN at once: on mount, when the tab returns, and after a wrong PIN.
  const focusPin = () => document.querySelector<HTMLInputElement>(`#${id} input`)?.focus();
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
    <div class:text-danger={isBadPinCode} class:text-primary={!isBadPinCode}>
      <Icon icon={mdiLockOutline} size="64" />
    </div>
    <p class="text-center text-sm">Immich is locked. Enter your PIN code.</p>
    <PinInput password autofocus bind:value={pinCode} onComplete={handleUnlock} />
    {#if isBadPinCode}
      <p class="text-center text-sm text-danger" data-testid="app-lock-error">
        Wrong PIN code{attemptsRemaining === undefined
          ? '.'
          : `. ${attemptsRemaining} ${attemptsRemaining === 1 ? 'attempt' : 'attempts'} left before you are signed out.`}
      </p>
    {/if}
    <button type="button" class="text-sm underline" onclick={() => void signOut()}>Sign out</button>
  </div>
</div>
