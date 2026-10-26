import type { AlbumResponseDto } from '@immich/sdk';
import { writable } from 'svelte/store';

export type VaultStatus = { configured: boolean; unlocked: boolean; expiresAt: string | null };
export type VaultProof = { password: string; nativePin?: never } | { nativePin: string; password?: never };
export const vaultStatus = writable<VaultStatus | null>(null);
export const vaultInvalidated = writable(0);
export const vaultContentBlocked = writable(false);
export const blockVaultContent = () => {
  pauseVaultMedia();
  // Native modals mount under body, outside the routed subtree. Hide every existing and
  // subsequently mounted portal/panel synchronously until a fresh document replaces it.
  if (!document.querySelector('#vault-privacy-shield')) {
    const style = document.createElement('style');
    style.id = 'vault-privacy-shield';
    style.textContent = 'body, body * { visibility: hidden !important; }';
    document.head.append(style);
  }
  document.body.inert = true;
  document.title = 'Immich';
  for (const metadata of document.querySelectorAll('meta[name="description"], meta[property^="og:"]')) {
    metadata.setAttribute('content', '');
  }
  vaultContentBlocked.set(true);
};
const controllers = new Set<AbortController>();
let generation = 0;
let mutations = 0;
export const isVaultMutationInProgress = () => mutations > 0;

export class VaultError extends Error {
  constructor(public readonly status: number) {
    super('Hidden galleries request failed');
  }
}

// Discard responses that finish after a lock, expiry, or another tab's invalidation.
export const invalidateVaultReads = () => {
  generation++;
  for (const controller of controllers) {
    controller.abort();
  }
  controllers.clear();
  vaultInvalidated.update((value) => value + 1);
};
export const clearVault = () => {
  invalidateVaultReads();
  vaultStatus.set(null);
};

const request = async <T>(path = '', method = 'GET', body?: object): Promise<T> => {
  const controller = new AbortController();
  const started = generation;
  const isRead = method === 'GET' || path === '/activity';
  if (isRead) {
    controllers.add(controller);
  } else {
    mutations++;
  }
  try {
    const response = await fetch(`/api/vault${path}`, {
      method,
      // Explicitly retain native session cookies for the separate vault contract.
      // eslint-disable-next-line unicorn/no-unnecessary-fetch-options
      credentials: 'same-origin',
      cache: 'no-store',
      signal: controller.signal,
      headers: body ? { 'Content-Type': 'application/json' } : undefined,
      body: body ? JSON.stringify(body) : undefined,
    });
    if (isRead && generation !== started) {
      throw new DOMException('Vault invalidated', 'AbortError');
    }
    if (!response.ok) {
      throw new VaultError(response.status);
    }
    const result = response.status === 204 ? (undefined as T) : ((await response.json()) as T);
    if (isRead && generation !== started) {
      throw new DOMException('Vault invalidated', 'AbortError');
    }
    return result;
  } finally {
    controllers.delete(controller);
    if (!isRead) {
      mutations--;
    }
  }
};

export const getVaultStatus = async () => {
  const started = generation;
  const status = await request<VaultStatus>();
  if (started !== generation) {
    throw new DOMException('Vault invalidated', 'AbortError');
  }
  // An expired or malformed grant is never accepted as unlocked by the UI.
  if (
    !status.expiresAt ||
    Date.parse(status.expiresAt) <= Date.now() ||
    !Number.isFinite(Date.parse(status.expiresAt))
  ) {
    status.unlocked = false;
  }
  vaultStatus.set(status);
  return status;
};
export const setupVault = (pin: string, proof: VaultProof) => request<VaultStatus>('/setup', 'POST', { pin, ...proof });
export const unlockVault = async (pin: string) => {
  const started = generation;
  const status = await request<VaultStatus>('/unlock', 'POST', { pin });
  if (started !== generation) {
    throw new DOMException('Vault invalidated', 'AbortError');
  }
  vaultStatus.set(status);
  return status;
};
export const renewVaultActivity = () => request<VaultStatus>('/activity', 'POST', {});
export const resetVault = (newPin: string, proof: VaultProof) =>
  request<VaultStatus>('/reset', 'POST', { newPin, ...proof });
export const lockVault = () => request<VaultStatus>('/lock', 'POST', {});
export const getHiddenAlbums = (status: VaultStatus) => {
  if (
    !status.unlocked ||
    !status.expiresAt ||
    !Number.isFinite(Date.parse(status.expiresAt)) ||
    Date.parse(status.expiresAt) <= Date.now()
  ) {
    return Promise.reject(new VaultError(423));
  }
  return request<AlbumResponseDto[]>('/albums');
};
export const hideAlbum = (albumId: string) => request<void>(`/albums/${encodeURIComponent(albumId)}`, 'PUT', {});
export const unhideAlbum = (albumId: string) => request<void>(`/albums/${encodeURIComponent(albumId)}`, 'DELETE');

export const vaultChannel = 'immich-vault-invalidation';
export let vaultNavigationInProgress = false;
export let vaultContinuationVersion = 0;
export const leaveVault = (
  destination: '/photos' | '/albums' | '/hidden-galleries' | '/hidden-galleries?lock=failed',
) => {
  vaultNavigationInProgress = true;
  blockVaultContent();
  clearVault();
  if (typeof BroadcastChannel !== 'undefined') {
    const channel = new BroadcastChannel(vaultChannel);
    channel.postMessage('invalidate');
    channel.close();
  }
  // A document navigation also discards native timeline, search, selection and viewer caches.
  location.assign(destination);
};

export const pauseVaultMedia = () => {
  for (const element of document.querySelectorAll('video,audio,hls-video')) {
    (element as HTMLElement & { pause?: () => void }).pause?.();
  }
};
export const lockVaultOnExit = () => {
  vaultNavigationInProgress = true;
  blockVaultContent();
  clearVault();
  // pagehide cannot await a response. The server still enforces its short idle expiry.
  void fetch('/api/vault/lock', {
    method: 'POST',
    credentials: 'same-origin',
    cache: 'no-store',
    keepalive: true,
    headers: { 'Content-Type': 'application/json' },
    body: '{}',
  }).catch(() => {});
};
let startup: Promise<void> | undefined;
export const initializeVaultDocument = () => {
  startup ??= (async () => {
    window.addEventListener('pagehide', lockVaultOnExit);
    const { trackVaultModals } = await import('$lib/utils/vault-cache');
    trackVaultModals();
    try {
      // ClientInit runs before route loaders. A new/reloaded document never inherits a grant.
      const status = await lockVault();
      if (status.unlocked) {
        throw new Error('Vault startup lock was not confirmed');
      }
      vaultStatus.set(status);
    } catch (error_) {
      if (error_ instanceof VaultError && (error_.status === 401 || error_.status === 404)) {
        return;
      }
      blockVaultContent();
      throw new Error('Unable to confirm hidden gallery lock');
    }
  })();
  return startup;
};

export const continueVault = async (destination: '/photos' | '/albums' | '/hidden-galleries') => {
  vaultNavigationInProgress = true;
  blockVaultContent();
  invalidateVaultReads();
  const transition = generation;
  try {
    const [{ goto }, { tick }, { purgeVaultCaches }] = await Promise.all([
      import('$app/navigation'),
      import('svelte'),
      import('$lib/utils/vault-cache'),
    ]);
    // Destroy native route instances and close body portals before rebuilding fresh data.
    await tick();
    await purgeVaultCaches();
    await getVaultStatus();
    await goto(destination, { invalidateAll: true });
    await tick();
    await purgeVaultCaches();
    if (transition !== generation) {
      throw new Error('Vault transition invalidated');
    }
    vaultContinuationVersion++;
    vaultContentBlocked.set(false);
    document.querySelector('#vault-privacy-shield')?.remove();
    document.body.inert = false;
  } catch {
    // An uncertain cache/navigation boundary fails closed and asks for the separate PIN again.
    lockVaultOnExit();
    location.assign('/hidden-galleries');
  } finally {
    vaultNavigationInProgress = false;
  }
};
