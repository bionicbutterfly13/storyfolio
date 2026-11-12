import { mount, unmount } from 'svelte';
import { writable, get } from 'svelte/store';
import AppLockScreen from '$lib/components/app-lock/AppLockScreen.svelte';
import { VaultIdleController } from '$lib/services/vault-idle';
import { pauseVaultMedia } from '$lib/services/vault.service';

// fork: app-wide PIN lock.
// Every document starts locked. A PIN unlock gives this document 30 s; real input (pointer, key,
// wheel, touch) renews it locally and on the server. 30 s without input, or 30 s hidden, locks again.
// While locked the server answers data routes with 423, and this module holds same-origin /api
// requests until the PIN is entered, so nothing loads or renders behind the lock screen.

export const APP_LOCK_IDLE_MS = 30_000;
export const APP_LOCK_HIDDEN_MS = 30_000;
export const APP_LOCK_HEADER = 'x-immich-app-lock';
export const APP_LOCK_SHIELD_ID = 'app-lock-privacy-shield';
export const APP_LOCK_SCREEN_ID = 'app-lock-screen';

export type AppLockState = 'checking' | 'locked' | 'unlocked' | 'off';
export type AppLockStatus = { enforced: boolean; unlocked: boolean; expiresAt: string | null };
export type AppLockReason = 'open' | 'idle' | 'hidden' | 'server' | 'restore';
export type UnlockResult = { ok: true } | { ok: false; attemptsRemaining?: number; loggedOut?: boolean };

export class AppLockError extends Error {
  constructor(
    public readonly status: number,
    public readonly body?: { attemptsRemaining?: number; message?: string },
  ) {
    super(`App lock request failed (${status})`);
  }
}

const allowedWhileLocked: Array<{ method?: string; path: RegExp }> = [
  { path: /^\/api\/auth(?:\/|$)/i },
  { path: /^\/api\/app-lock(?:\/|$)/i },
  { method: 'GET', path: /^\/api\/server(?:\/|$)/i },
  { method: 'GET', path: /^\/api\/users\/me(?:\/preferences)?\/?$/i },
  { method: 'GET', path: /^\/api\/vault\/?$/i },
  { method: 'POST', path: /^\/api\/vault\/lock\/?$/i },
];

/** Same-origin API data requests wait for the PIN; everything else passes through. */
export const isHeldWhileLocked = (url: URL, method: string, origin: string) => {
  if (url.origin !== origin || !/^\/api(?:\/|$)/i.test(url.pathname)) {
    return false;
  }
  const upper = method.toUpperCase();
  return allowedWhileLocked.every(
    (route) => !((!route.method || route.method === upper) && route.path.test(url.pathname)),
  );
};

const hasAuthCookie = () =>
  typeof document !== 'undefined' &&
  document.cookie.split(';').some((cookie) => cookie.trimStart().startsWith('immich_is_authenticated=true'));

type Waiter = { resolve: () => void; reject: (error: unknown) => void; signal?: AbortSignal; onAbort?: () => void };

export class AppLock {
  readonly state = writable<AppLockState>('checking');
  private waiters = new Set<Waiter>();
  private idle: VaultIdleController;
  private hiddenAt: number | null = null;
  private started = false;
  private screen?: ReturnType<typeof mount>;
  private nativeFetch: typeof fetch;

  constructor(nativeFetch: typeof fetch = fetch.bind(globalThis)) {
    this.nativeFetch = nativeFetch;
    this.idle = new VaultIdleController(
      async () => ({ configured: true, ...(await this.request<AppLockStatus>('/activity', 'POST')) }),
      () => this.lock('idle'),
    );
  }

  get current() {
    return get(this.state);
  }

  /** ClientInit: install the fetch gate and listeners, then decide whether this document is locked. */
  async start() {
    if (this.started) {
      return;
    }
    this.started = true;
    // The gate must see every same-origin request, including SvelteKit loaders and the SDK.
    // eslint-disable-next-line unicorn/no-global-object-property-assignment
    globalThis.fetch = this.wrapFetch(fetch.bind(globalThis));
    const onActivity = (event: Event) => this.activity(event);
    for (const name of ['pointerdown', 'pointermove', 'keydown', 'wheel', 'touchstart'] as const) {
      document.addEventListener(name, onActivity, { capture: true, passive: true });
    }
    document.addEventListener('visibilitychange', () => this.onVisibilityChange());
    window.addEventListener('focus', () => this.recheck());
    window.addEventListener('pageshow', (event) => {
      // A back/forward-cache restore is a new visit: never show the previous view.
      if ((event as PageTransitionEvent).persisted) {
        this.lock('restore');
      }
    });
    await this.refresh();
  }

  /** Re-reads the server status. A document never inherits an unlock: enforced means locked. */
  async refresh() {
    if (!hasAuthCookie()) {
      this.setOff();
      return;
    }
    try {
      const status = await this.request<AppLockStatus>('', 'GET');
      if (status.enforced) {
        this.lock('open');
      } else {
        this.setOff();
      }
    } catch (error) {
      if (error instanceof AppLockError && (error.status === 401 || error.status === 404)) {
        this.setOff();
      } else {
        // Unknown state fails closed.
        this.lock('open');
      }
    }
  }

  lock(reason: AppLockReason) {
    // With the lock off (logged out, no PIN) only a server status can switch it on, e.g. right after a login.
    if (this.current === 'off' && reason !== 'server' && reason !== 'open') {
      return;
    }
    this.idle.stop();
    this.hiddenAt = null;
    if (this.current === 'locked') {
      return;
    }
    this.state.set('locked');
    this.applyShield();
  }

  async unlock(pinCode: string): Promise<UnlockResult> {
    return this.grantFrom(() => this.request<AppLockStatus>('/unlock', 'POST', { pinCode }));
  }

  /** Forgot PIN: the login password sets a new PIN and unlocks, so the lock can never shut the owner out. */
  async resetPin(password: string, newPinCode: string): Promise<UnlockResult> {
    return this.grantFrom(() => this.request<AppLockStatus>('/reset', 'POST', { password, newPinCode }));
  }

  private async grantFrom(send: () => Promise<AppLockStatus>): Promise<UnlockResult> {
    try {
      const status = await send();
      if (!status.unlocked || !status.expiresAt) {
        return { ok: false };
      }
      this.idle.stop();
      this.state.set('unlocked');
      this.idle.status({ configured: true, unlocked: true, expiresAt: status.expiresAt });
      this.removeShield();
      this.release();
      return { ok: true };
    } catch (error) {
      if (error instanceof AppLockError && error.status === 401) {
        return { ok: false, loggedOut: true };
      }
      if (error instanceof AppLockError) {
        return { ok: false, attemptsRemaining: error.body?.attemptsRemaining };
      }
      return { ok: false };
    }
  }

  /** Sign out from the lock screen (the routed /auth/logout page is not mounted while locked). */
  async signOut() {
    try {
      await this.nativeFetch('/api/auth/logout', { method: 'POST', credentials: 'same-origin', cache: 'no-store' });
    } finally {
      location.assign('/auth/login');
    }
  }

  /** Logout or no PIN: the lock does not apply to this document. */
  setOff() {
    this.idle.stop();
    this.hiddenAt = null;
    this.state.set('off');
    this.removeShield();
    this.release();
  }

  /** Real (trusted) pointer, key, wheel or touch input renews the 30 s window. */
  activity(event: Pick<Event, 'isTrusted'>) {
    if (this.current === 'unlocked') {
      this.idle.activity(event);
    }
  }

  private onVisibilityChange() {
    if (document.visibilityState === 'hidden') {
      this.hiddenAt = Date.now();
      return;
    }
    const hiddenFor = this.hiddenAt === null ? 0 : Date.now() - this.hiddenAt;
    this.hiddenAt = null;
    if (this.current === 'unlocked' && hiddenFor >= APP_LOCK_HIDDEN_MS) {
      this.lock('hidden');
      return;
    }
    this.recheck();
  }

  private recheck() {
    if (this.current === 'unlocked') {
      // Locks at once if the idle deadline passed while timers were throttled in the background.
      this.idle.check();
    }
  }

  whenUnlocked(signal?: AbortSignal | null): Promise<void> {
    const state = this.current;
    // Before start() (only outside a browser document, e.g. unit tests) there is no gate.
    if (!this.started || state === 'unlocked' || state === 'off') {
      return Promise.resolve();
    }
    if (signal?.aborted) {
      return Promise.reject(signal.reason ?? new DOMException('Aborted', 'AbortError'));
    }
    return new Promise<void>((resolve, reject) => {
      const waiter: Waiter = { resolve, reject, signal: signal ?? undefined };
      if (signal) {
        waiter.onAbort = () => {
          this.waiters.delete(waiter);
          reject(signal.reason ?? new DOMException('Aborted', 'AbortError'));
        };
        signal.addEventListener('abort', waiter.onAbort, { once: true });
      }
      this.waiters.add(waiter);
    });
  }

  wrapFetch(original: typeof fetch): typeof fetch {
    return async (input: RequestInfo | URL, init?: RequestInit) => {
      const isRequest = typeof Request !== 'undefined' && input instanceof Request;
      const rawUrl = typeof input === 'string' ? input : input instanceof URL ? input.href : (input as Request).url;
      const url = new URL(rawUrl, location.href);
      const method = init?.method ?? (isRequest ? (input as Request).method : 'GET');
      if (!isHeldWhileLocked(url, method, location.origin)) {
        return original(input, init);
      }
      const signal = init?.signal ?? (isRequest ? (input as Request).signal : undefined);
      const retryInput = isRequest ? (input as Request).clone() : input;
      await this.whenUnlocked(signal);
      const response = await original(input, init);
      if (response.status !== 423 || response.headers.get(APP_LOCK_HEADER) !== 'locked') {
        return response;
      }
      // The server lock is authoritative (grant expired, server restarted, fresh login).
      // The guard rejected before the handler ran, so retrying after the PIN is safe.
      this.lock('server');
      await this.whenUnlocked(signal);
      return original(retryInput, init);
    };
  }

  private release() {
    for (const waiter of this.waiters) {
      if (waiter.signal && waiter.onAbort) {
        waiter.signal.removeEventListener('abort', waiter.onAbort);
      }
      waiter.resolve();
    }
    this.waiters.clear();
  }

  private applyShield() {
    if (typeof document === 'undefined') {
      return;
    }
    pauseVaultMedia();
    if (!document.querySelector(`#${APP_LOCK_SHIELD_ID}`)) {
      const style = document.createElement('style');
      style.id = APP_LOCK_SHIELD_ID;
      // Body portals (modals, menus, toasts) mount outside the routed tree; hide all but the lock screen.
      style.textContent =
        `body * { visibility: hidden !important; } ` +
        `#${APP_LOCK_SCREEN_ID}, #${APP_LOCK_SCREEN_ID} * { visibility: visible !important; }`;
      document.head.append(style);
    }
    document.title = 'Immich';
    if (!this.screen) {
      // Outside the SvelteKit tree: the first route load may be waiting for this very PIN.
      this.screen = mount(AppLockScreen, {
        target: document.body,
        props: {
          id: APP_LOCK_SCREEN_ID,
          unlock: (pinCode: string) => this.unlock(pinCode),
          resetPin: (password: string, newPinCode: string) => this.resetPin(password, newPinCode),
          signOut: () => this.signOut(),
        },
      });
    }
  }

  private removeShield() {
    if (typeof document === 'undefined') {
      return;
    }
    if (this.screen) {
      void unmount(this.screen);
      this.screen = undefined;
    }
    document.querySelector(`#${APP_LOCK_SHIELD_ID}`)?.remove();
  }

  private async request<T>(path: string, method: 'GET' | 'POST', body?: object): Promise<T> {
    const response = await this.nativeFetch(`/api/app-lock${path}`, {
      method,

      credentials: 'same-origin',
      cache: 'no-store',
      headers: { 'Content-Type': 'application/json' },
      body: method === 'POST' ? JSON.stringify(body ?? {}) : undefined,
    });
    if (!response.ok) {
      let data: AppLockError['body'];
      try {
        data = (await response.json()) as AppLockError['body'];
      } catch {
        data = undefined;
      }
      throw new AppLockError(response.status, data);
    }
    return (await response.json()) as T;
  }
}

export const appLock = new AppLock();
export const appLockState = appLock.state;
export const initializeAppLockDocument = () => appLock.start();
