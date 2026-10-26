<script lang="ts">
  import { eventManager } from '$lib/managers/event-manager.svelte';
  import { VaultIdleController } from '$lib/services/vault-idle';
  import OnEvents from '$lib/components/OnEvents.svelte';
  import {
    clearVault,
    invalidateVaultReads,
    lockVaultOnExit,
    renewVaultActivity,
    blockVaultContent,
    getVaultStatus,
    isVaultMutationInProgress,
    leaveVault,
    vaultChannel,
    vaultNavigationInProgress,
    vaultContinuationVersion,
    vaultStatus,
  } from '$lib/services/vault.service';
  import { onMount } from 'svelte';

  onMount(() => {
    let disposed = false;
    let previouslyUnlocked = false;
    let invalidationVersion = vaultContinuationVersion;
    let invalidationTimer: ReturnType<typeof setTimeout> | undefined;
    const idle = new VaultIdleController(
      renewVaultActivity,
      () => {
        lockVaultOnExit();
        leaveVault('/photos');
      },
      (status) => vaultStatus.set(status),
    );
    const unsubscribe = vaultStatus.subscribe((status) => {
      if (status?.unlocked) {
        previouslyUnlocked = true;
      }
      idle.status(status);
    });
    const refresh = async () => {
      if (previouslyUnlocked && !idle.check()) {
        return;
      }
      try {
        const status = await getVaultStatus();
        if (!disposed && previouslyUnlocked && !status.unlocked) {
          leaveVault('/photos');
        }
      } catch (error_) {
        if (error_ instanceof DOMException && error_.name === 'AbortError') {
          return;
        }
        if (!disposed && previouslyUnlocked) {
          leaveVault('/photos');
        } else if (!disposed) {
          clearVault();
        }
      }
    };
    const onVisibility = () => {
      if (document.visibilityState === 'visible') {
        void refresh();
      }
    };
    const navigateAfterMutation = () => {
      if (disposed || vaultNavigationInProgress || invalidationVersion !== vaultContinuationVersion) {
        return;
      }
      if (isVaultMutationInProgress()) {
        invalidationTimer = setTimeout(navigateAfterMutation, 100);
      } else {
        leaveVault('/photos');
      }
    };
    const invalidate = () => {
      // Never drop revocation during an in-app transition: invalidate its generation too.
      blockVaultContent();
      invalidateVaultReads();
      if (vaultNavigationInProgress) {
        return;
      }
      invalidationVersion = vaultContinuationVersion;
      // Remote events clear even locked sessions: their ordinary Photos view can contain stale media.
      // Let an initiating mutation receive its response before its own document navigation.
      navigateAfterMutation();
    };
    const unsubscribeRemote = eventManager.on({ VaultInvalidate: invalidate });
    const channel = typeof BroadcastChannel === 'undefined' ? undefined : new BroadcastChannel(vaultChannel);
    if (channel) {
      channel.addEventListener('message', invalidate);
    }
    const onActivity = (event: Event) => idle.activity(event);
    const activityEvents = ['pointerdown', 'pointermove', 'keydown', 'wheel', 'touchstart'] as const;
    for (const name of activityEvents) {
      document.addEventListener(name, onActivity, { capture: true, passive: true });
    }
    void refresh();
    const onPageShow = (event: PageTransitionEvent) => {
      // Never restore previously rendered protected content from browser history snapshots.
      if (event.persisted) {
        lockVaultOnExit();
        leaveVault('/photos');
      }
    };
    window.addEventListener('pageshow', onPageShow);
    const onFocus = () => {
      void refresh();
    };
    window.addEventListener('focus', onFocus);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      disposed = true;
      idle.stop();
      for (const name of activityEvents) {
        document.removeEventListener(name, onActivity, { capture: true });
      }
      clearTimeout(invalidationTimer);
      unsubscribeRemote();
      unsubscribe();
      channel?.close();
      window.removeEventListener('focus', onFocus);
      window.removeEventListener('pageshow', onPageShow);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  });
</script>

<OnEvents onAuthLogout={() => clearVault()} />
