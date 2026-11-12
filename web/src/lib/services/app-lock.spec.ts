import {
  AppLock,
  APP_LOCK_HEADER,
  APP_LOCK_SCREEN_ID,
  APP_LOCK_SHIELD_ID,
  isHeldWhileLocked,
} from '$lib/services/app-lock';

// fork: app-wide PIN lock
// The gate replaces the global fetch and reads the login cookie, so the test does both.
/* eslint-disable unicorn/no-global-object-property-assignment, unicorn/no-document-cookie */

type Route = (init?: RequestInit) => Response;
const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  Response.json(body, { status, headers: { 'Content-Type': 'application/json', ...headers } });

const PIN = '123456';
const T0 = new Date('2026-11-12T12:00:00Z').getTime();

const makeServer = () => {
  let grantUntil = 0;
  let pin = PIN;
  const routes: Record<string, Route> = {
    'GET /api/app-lock': () =>
      json({ enforced: true, unlocked: Date.now() < grantUntil, expiresAt: grantUntil ? new Date(grantUntil) : null }),
    'POST /api/app-lock/unlock': (init) => {
      const { pinCode } = JSON.parse(String(init?.body));
      if (pinCode !== pin) {
        grantUntil = 0;
        return json({ message: 'Wrong PIN code', attemptsRemaining: 9 }, 400);
      }
      grantUntil = Date.now() + 30_000;
      return json({ enforced: true, unlocked: true, expiresAt: new Date(grantUntil).toISOString() });
    },
    'POST /api/app-lock/reset': (init) => {
      const { password, newPinCode } = JSON.parse(String(init?.body));
      if (password !== 'pw') {
        grantUntil = 0;
        return json({ message: 'Wrong password', attemptsRemaining: 9 }, 400);
      }
      pin = newPinCode;
      grantUntil = Date.now() + 30_000;
      return json({ enforced: true, unlocked: true, expiresAt: new Date(grantUntil).toISOString() });
    },
    'POST /api/app-lock/activity': () => {
      if (Date.now() >= grantUntil) {
        return json({ message: 'locked' }, 423, { [APP_LOCK_HEADER]: 'locked' });
      }
      grantUntil = Date.now() + 30_000;
      return json({ enforced: true, unlocked: true, expiresAt: new Date(grantUntil).toISOString() });
    },
    'GET /api/albums': () =>
      Date.now() < grantUntil
        ? json([{ id: 'a1' }])
        : json({ message: 'locked' }, 423, { [APP_LOCK_HEADER]: 'locked' }),
  };
  const fetch = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(
      typeof input === 'string' ? input : input instanceof URL ? input.href : input.url,
      location.href,
    );
    const key = `${(init?.method ?? 'GET').toUpperCase()} ${url.pathname}`;
    const route = routes[key];
    return Promise.resolve(route ? route(init) : json({ message: 'not found' }, 404));
  });
  return { fetch, setGrant: (until: number) => (grantUntil = until) };
};

const setVisibility = (state: 'visible' | 'hidden') => {
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => state });
  document.dispatchEvent(new Event('visibilitychange'));
};

const flush = async () => {
  for (let index = 0; index < 10; index++) {
    await Promise.resolve();
  }
};

describe('AppLock', () => {
  let originalFetch: typeof fetch;
  let server: ReturnType<typeof makeServer>;
  let lock: AppLock;

  beforeEach(() => {
    vi.useFakeTimers({ now: T0, toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    originalFetch = fetch;
    server = makeServer();
    globalThis.fetch = server.fetch as unknown as typeof fetch;
    document.cookie = 'immich_is_authenticated=true';
    lock = new AppLock(server.fetch as unknown as typeof fetch);
  });

  afterEach(() => {
    lock.setOff();
    globalThis.fetch = originalFetch;
    document.cookie = 'immich_is_authenticated=; expires=Thu, 01 Jan 1970 00:00:00 GMT';
    setVisibility('visible');
    vi.useRealTimers();
  });

  const unlocked = async () => {
    await lock.start();
    await expect(lock.unlock(PIN)).resolves.toEqual({ ok: true });
    expect(lock.current).toBe('unlocked');
  };

  describe('locked on open', () => {
    it('starts locked even while the server still holds a grant from the previous document', async () => {
      server.setGrant(T0 + 20_000);
      await lock.start();
      expect(lock.current).toBe('locked');
      expect(document.querySelector(`#${APP_LOCK_SCREEN_ID}`)).not.toBeNull();
      expect(document.querySelector(`#${APP_LOCK_SHIELD_ID}`)?.textContent).toContain('visibility: hidden');
      expect(document.title).toBe('Immich');
    });

    it('focuses the PIN field so typing works at once', async () => {
      await lock.start();
      await flush();
      expect(document.activeElement?.closest(`#${APP_LOCK_SCREEN_ID}`)).not.toBeNull();
      expect(document.activeElement?.tagName).toBe('INPUT');
    });

    it('is off without a login cookie', async () => {
      document.cookie = 'immich_is_authenticated=; expires=Thu, 01 Jan 1970 00:00:00 GMT';
      await lock.start();
      expect(lock.current).toBe('off');
      expect(document.querySelector(`#${APP_LOCK_SCREEN_ID}`)).toBeNull();
    });

    it('fails closed when the status request errors', async () => {
      server.fetch.mockRejectedValueOnce(new TypeError('network'));
      await lock.start();
      expect(lock.current).toBe('locked');
    });

    it('locks again on a back/forward cache restore', async () => {
      await unlocked();
      const event = new Event('pageshow') as PageTransitionEvent;
      Object.defineProperty(event, 'persisted', { value: true });
      dispatchEvent(event);
      expect(lock.current).toBe('locked');
    });
  });

  describe('PIN', () => {
    it('stays locked on a wrong PIN and reports remaining attempts', async () => {
      await lock.start();
      await expect(lock.unlock('000000')).resolves.toEqual({ ok: false, attemptsRemaining: 9 });
      expect(lock.current).toBe('locked');
    });

    it('unlock removes the screen and the shield', async () => {
      await unlocked();
      expect(document.querySelector(`#${APP_LOCK_SCREEN_ID}`)).toBeNull();
      expect(document.querySelector(`#${APP_LOCK_SHIELD_ID}`)).toBeNull();
    });
  });

  // Lockout fix: the lock screen must always offer a way in for an owner who cannot produce the PIN.
  describe('forgot PIN (password recovery)', () => {
    it('the lock screen says which PIN it wants and offers the password path', async () => {
      await lock.start();
      await flush();
      const screen = document.querySelector(`#${APP_LOCK_SCREEN_ID}`)!;
      expect(screen.textContent).toContain('Locked Folder');
      const forgot = screen.querySelector<HTMLButtonElement>('[data-testid="app-lock-forgot"]');
      expect(forgot).not.toBeNull();
      forgot!.click();
      await flush();
      expect(screen.querySelector('input[type="password"][data-testid="app-lock-password"]')).not.toBeNull();
    });

    it('the login password plus a new PIN unlocks, and the new PIN works next time', async () => {
      await lock.start();
      await expect(lock.resetPin('pw', '654321')).resolves.toEqual({ ok: true });
      expect(lock.current).toBe('unlocked');
      expect(document.querySelector(`#${APP_LOCK_SCREEN_ID}`)).toBeNull();
      lock.lock('idle');
      await expect(lock.unlock('654321')).resolves.toEqual({ ok: true });
    });

    it('a wrong password stays locked and reports remaining attempts', async () => {
      await lock.start();
      await expect(lock.resetPin('nope', '654321')).resolves.toEqual({ ok: false, attemptsRemaining: 9 });
      expect(lock.current).toBe('locked');
    });
  });

  describe('30s idle', () => {
    it('locks exactly 30s after unlock without input', async () => {
      await unlocked();
      vi.advanceTimersByTime(29_999);
      expect(lock.current).toBe('unlocked');
      vi.advanceTimersByTime(1);
      expect(lock.current).toBe('locked');
      expect(document.querySelector(`#${APP_LOCK_SCREEN_ID}`)).not.toBeNull();
    });

    it('trusted input extends the window and renews the server grant', async () => {
      await unlocked();
      vi.advanceTimersByTime(20_000);
      lock.activity({ isTrusted: true });
      vi.advanceTimersByTime(1000);
      await flush();
      expect(server.fetch).toHaveBeenCalledWith('/api/app-lock/activity', expect.objectContaining({ method: 'POST' }));
      vi.advanceTimersByTime(28_000);
      expect(lock.current).toBe('unlocked');
      vi.advanceTimersByTime(1000);
      expect(lock.current).toBe('locked');
    });

    it('ignores untrusted (scripted) events', async () => {
      await unlocked();
      vi.advanceTimersByTime(20_000);
      lock.activity({ isTrusted: false });
      vi.advanceTimersByTime(10_000);
      expect(lock.current).toBe('locked');
    });

    it('once locked, input does nothing until the PIN is entered again', async () => {
      await unlocked();
      vi.advanceTimersByTime(30_000);
      lock.activity({ isTrusted: true });
      vi.advanceTimersByTime(1000);
      await flush();
      expect(lock.current).toBe('locked');
      expect(server.fetch).not.toHaveBeenCalledWith('/api/app-lock/activity', expect.anything());
    });
  });

  describe('30s hidden', () => {
    it('locks on return after 30s hidden even when background timers never fired', async () => {
      await unlocked();
      setVisibility('hidden');
      // Background tabs throttle timers: move the clock without running them.
      vi.setSystemTime(T0 + 31_000);
      setVisibility('visible');
      expect(lock.current).toBe('locked');
    });

    it('stays unlocked after a short hide', async () => {
      await unlocked();
      vi.advanceTimersByTime(5000);
      lock.activity({ isTrusted: true });
      setVisibility('hidden');
      vi.setSystemTime(T0 + 15_000);
      setVisibility('visible');
      expect(lock.current).toBe('unlocked');
    });
  });

  describe('request gate', () => {
    it('holds API data requests while locked and releases them after the PIN', async () => {
      await lock.start();
      const gated = lock.wrapFetch(server.fetch as unknown as typeof fetch);
      let settled = false;
      const pending = gated('/api/albums').then((response) => {
        settled = true;
        return response;
      });
      await flush();
      expect(settled).toBe(false);
      expect(server.fetch).not.toHaveBeenCalledWith('/api/albums', undefined);
      await lock.unlock(PIN);
      const response = await pending;
      expect(response.status).toBe(200);
    });

    it('locks on a server 423 and retries the request after the PIN', async () => {
      await unlocked();
      server.setGrant(0);
      const gated = lock.wrapFetch(server.fetch as unknown as typeof fetch);
      const pending = gated('/api/albums');
      await flush();
      expect(lock.current).toBe('locked');
      await lock.unlock(PIN);
      await expect(pending.then((response) => response.status)).resolves.toBe(200);
    });

    it('rejects held requests when their signal aborts', async () => {
      await lock.start();
      const gated = lock.wrapFetch(server.fetch as unknown as typeof fetch);
      const controller = new AbortController();
      const pending = gated('/api/albums', { signal: controller.signal });
      controller.abort();
      await expect(pending).rejects.toBeDefined();
    });

    it('only holds same-origin API data routes', () => {
      const origin = 'http://localhost:2283';
      const url = (path: string) => new URL(path, origin);
      expect(isHeldWhileLocked(url('/api/albums'), 'GET', origin)).toBe(true);
      expect(isHeldWhileLocked(url('/api/assets/x/thumbnail'), 'GET', origin)).toBe(true);
      expect(isHeldWhileLocked(url('/api/search/metadata'), 'POST', origin)).toBe(true);
      expect(isHeldWhileLocked(url('/api/app-lock/unlock'), 'POST', origin)).toBe(false);
      expect(isHeldWhileLocked(url('/api/users/me'), 'GET', origin)).toBe(false);
      expect(isHeldWhileLocked(url('/api/server/config'), 'GET', origin)).toBe(false);
      expect(isHeldWhileLocked(url('/_app/immutable/x.js'), 'GET', origin)).toBe(false);
      expect(isHeldWhileLocked(new URL('https://example.com/api/albums'), 'GET', origin)).toBe(false);
    });
  });
});
