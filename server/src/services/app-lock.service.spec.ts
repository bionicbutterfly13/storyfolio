import { HttpException } from '@nestjs/common';
import { AuthDto } from 'src/dtos/auth.dto.js';
import { LoggingRepository } from 'src/repositories/logging.repository.js';
import {
  APP_LOCK_GRANT_MS,
  APP_LOCK_MAX_FAILURES,
  AppLockRequest,
  AppLockService,
  isAppLockAllowedRoute,
} from 'src/services/app-lock.service.js';
import { AuthService } from 'src/services/auth.service.js';
import { ServiceMocks, newTestService } from 'test/utils.js';

// fork: app-wide PIN lock

const browser = (method: string, path: string): AppLockRequest => ({
  method,
  path,
  headers: { 'user-agent': 'Mozilla/5.0 (Macintosh) Chrome/140', cookie: 'immich_access_token=t' },
  query: {},
});
const sessionAuth = (sessionId = 'session-1') =>
  ({ user: { id: 'user-1' }, session: { id: sessionId, hasElevatedPermission: false } }) as unknown as AuthDto;

const statusOf = (error: unknown) => (error instanceof HttpException ? error.getStatus() : undefined);

describe(AppLockService.name, () => {
  let sut: AppLockService;
  let mocks: ServiceMocks;

  beforeEach(() => {
    vi.useFakeTimers({ now: new Date('2026-11-12T12:00:00Z') });
    ({ mocks } = newTestService(AuthService));
    mocks.user.getForPinCode.mockResolvedValue({ pinCode: 'hashed-pin', password: 'hashed-password' });
    mocks.crypto.compareBcrypt.mockImplementation((data, hash) => hash === 'hashed-pin' && data === '123456');
    mocks.session.delete.mockResolvedValue();
    sut = new AppLockService(
      mocks.logger as unknown as LoggingRepository,
      mocks.user as never,
      mocks.session as never,
      mocks.crypto as never,
    );
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  const reset = (password: string, newPinCode = '654321') =>
    sut.reset(sessionAuth(), browser('POST', '/api/app-lock/reset'), { password, newPinCode });

  describe('server rejection while locked', () => {
    it('rejects data routes with 423 for a fresh session (locked after login)', async () => {
      for (const [method, path] of [
        ['POST', '/api/search/metadata'],
        ['GET', '/api/assets/11111111-2222-4333-8444-555555555555/thumbnail'],
        ['GET', '/api/albums'],
        ['GET', '/api/timeline/buckets'],
        ['GET', '/api/users/me/profile-image'],
        ['GET', '/api/users/11111111-2222-4333-8444-555555555555'],
        ['POST', '/api/vault/unlock'],
        ['PUT', '/api/server/license'],
      ]) {
        const error = await sut.check(sessionAuth(), browser(method, path)).catch((error_) => error_);
        expect(statusOf(error), `${method} ${path}`).toBe(423);
      }
    });

    it('allows the lock, auth, server info and account shell routes while locked', async () => {
      for (const [method, path] of [
        ['GET', '/api/app-lock'],
        ['POST', '/api/app-lock/unlock'],
        ['POST', '/api/auth/logout'],
        ['GET', '/api/auth/status'],
        ['GET', '/api/server/ping'],
        ['GET', '/api/server/version'],
        ['GET', '/api/users/me'],
        ['GET', '/api/users/me/preferences'],
        ['GET', '/api/vault'],
        ['POST', '/api/vault/lock'],
      ]) {
        await expect(sut.check(sessionAuth(), browser(method, path)), `${method} ${path}`).resolves.toBeUndefined();
      }
    });

    it('allows data routes after the PIN unlock and rejects them again 30s later without activity', async () => {
      await sut.unlock(sessionAuth(), browser('POST', '/api/app-lock/unlock'), { pinCode: '123456' });
      await expect(sut.check(sessionAuth(), browser('GET', '/api/albums'))).resolves.toBeUndefined();

      vi.advanceTimersByTime(APP_LOCK_GRANT_MS - 1);
      await expect(sut.check(sessionAuth(), browser('GET', '/api/albums'))).resolves.toBeUndefined();

      vi.advanceTimersByTime(1);
      const error = await sut.check(sessionAuth(), browser('GET', '/api/albums')).catch((error_) => error_);
      expect(statusOf(error)).toBe(423);
    });

    it('does not let data requests extend the grant', async () => {
      await sut.unlock(sessionAuth(), browser('POST', '/api/app-lock/unlock'), { pinCode: '123456' });
      for (let index = 0; index < 29; index++) {
        vi.advanceTimersByTime(1000);
        await sut.check(sessionAuth(), browser('GET', '/api/albums'));
      }
      vi.advanceTimersByTime(1000);
      const error = await sut.check(sessionAuth(), browser('GET', '/api/albums')).catch((error_) => error_);
      expect(statusOf(error)).toBe(423);
    });

    it('extends the grant only on activity, and activity never creates a grant', async () => {
      const locked = await sut
        .activity(sessionAuth(), browser('POST', '/api/app-lock/activity'))
        .catch((error) => error);
      expect(statusOf(locked)).toBe(423);

      await sut.unlock(sessionAuth(), browser('POST', '/api/app-lock/unlock'), { pinCode: '123456' });
      vi.advanceTimersByTime(20_000);
      const status = await sut.activity(sessionAuth(), browser('POST', '/api/app-lock/activity'));
      expect(status).toEqual({ enforced: true, unlocked: true, expiresAt: '2026-11-12T12:00:50.000Z' });
      vi.advanceTimersByTime(29_000);
      await expect(sut.check(sessionAuth(), browser('GET', '/api/albums'))).resolves.toBeUndefined();
      vi.advanceTimersByTime(1000);
      expect(statusOf(await sut.check(sessionAuth(), browser('GET', '/api/albums')).catch((error) => error))).toBe(423);
    });

    it('keeps grants per session', async () => {
      await sut.unlock(sessionAuth('a'), browser('POST', '/api/app-lock/unlock'), { pinCode: '123456' });
      expect(statusOf(await sut.check(sessionAuth('b'), browser('GET', '/api/albums')).catch((error) => error))).toBe(
        423,
      );
    });

    it('lock revokes the grant immediately', async () => {
      await sut.unlock(sessionAuth(), browser('POST', '/api/app-lock/unlock'), { pinCode: '123456' });
      await sut.lock(sessionAuth(), browser('POST', '/api/app-lock/lock'));
      expect(statusOf(await sut.check(sessionAuth(), browser('GET', '/api/albums')).catch((error) => error))).toBe(423);
    });
  });

  describe('unlock', () => {
    it('rejects a wrong PIN, drops any live grant and reports remaining attempts', async () => {
      await sut.unlock(sessionAuth(), browser('POST', '/api/app-lock/unlock'), { pinCode: '123456' });
      const error = await sut
        .unlock(sessionAuth(), browser('POST', '/api/app-lock/unlock'), { pinCode: '000000' })
        .catch((error_) => error_);
      expect(statusOf(error)).toBe(400);
      expect((error as HttpException).getResponse()).toMatchObject({ attemptsRemaining: APP_LOCK_MAX_FAILURES - 1 });
      expect(statusOf(await sut.check(sessionAuth(), browser('GET', '/api/albums')).catch((error_) => error_))).toBe(
        423,
      );
    });

    it(`logs the session out after ${APP_LOCK_MAX_FAILURES} wrong PINs`, async () => {
      for (let index = 1; index < APP_LOCK_MAX_FAILURES; index++) {
        await sut.unlock(sessionAuth(), browser('POST', '/x'), { pinCode: '000000' }).catch(() => {});
      }
      expect(mocks.session.delete).not.toHaveBeenCalled();
      const error = await sut
        .unlock(sessionAuth(), browser('POST', '/x'), { pinCode: '000000' })
        .catch((error_) => error_);
      expect(error).toBeInstanceOf(HttpException);
      expect(statusOf(error)).toBe(401);
      expect(mocks.session.delete).toHaveBeenCalledWith('session-1');
    });

    it('resets the failure count after a correct PIN', async () => {
      for (let index = 1; index < APP_LOCK_MAX_FAILURES; index++) {
        await sut.unlock(sessionAuth(), browser('POST', '/x'), { pinCode: '000000' }).catch(() => {});
      }
      await sut.unlock(sessionAuth(), browser('POST', '/x'), { pinCode: '123456' });
      await sut.unlock(sessionAuth(), browser('POST', '/x'), { pinCode: '000000' }).catch(() => {});
      expect(mocks.session.delete).not.toHaveBeenCalled();
    });
  });

  // Lockout fix: an owner who cannot produce the PIN must still get in with their login password,
  // choosing a new PIN in the same step, so the lock can never shut them out.
  describe('password recovery (forgot PIN)', () => {
    beforeEach(() => {
      mocks.crypto.compareBcrypt.mockImplementation(
        (data, hash) => (hash === 'hashed-pin' && data === '123456') || (hash === 'hashed-password' && data === 'pw'),
      );
      mocks.crypto.hashBcrypt.mockResolvedValue('hashed-new-pin');
      mocks.user.update.mockResolvedValue({} as never);
    });

    it('the recovery route is reachable while locked', async () => {
      await expect(sut.check(sessionAuth(), browser('POST', '/api/app-lock/reset'))).resolves.toBeUndefined();
    });

    it('the correct password sets the new PIN and unlocks the session', async () => {
      await expect(reset('pw')).resolves.toMatchObject({ enforced: true, unlocked: true });
      expect(mocks.crypto.hashBcrypt).toHaveBeenCalledWith('654321', expect.any(Number));
      expect(mocks.user.update).toHaveBeenCalledWith('user-1', { pinCode: 'hashed-new-pin' });
      await expect(sut.check(sessionAuth(), browser('GET', '/api/albums'))).resolves.toBeUndefined();
    });

    it('works even after wrong PIN attempts and clears the failure count', async () => {
      for (let index = 1; index < APP_LOCK_MAX_FAILURES; index++) {
        await sut.unlock(sessionAuth(), browser('POST', '/x'), { pinCode: '000000' }).catch(() => {});
      }
      await reset('pw');
      await sut.unlock(sessionAuth(), browser('POST', '/x'), { pinCode: '000000' }).catch(() => {});
      expect(mocks.session.delete).not.toHaveBeenCalled();
    });

    it('a wrong password changes nothing, keeps the session locked and counts as a failed attempt', async () => {
      const error = await reset('nope').catch((error_) => error_);
      expect(statusOf(error)).toBe(400);
      expect((error as HttpException).getResponse()).toMatchObject({ attemptsRemaining: APP_LOCK_MAX_FAILURES - 1 });
      expect(mocks.user.update).not.toHaveBeenCalled();
      expect(statusOf(await sut.check(sessionAuth(), browser('GET', '/api/albums')).catch((error_) => error_))).toBe(
        423,
      );
    });

    it(`logs the session out after ${APP_LOCK_MAX_FAILURES} wrong passwords`, async () => {
      for (let index = 1; index < APP_LOCK_MAX_FAILURES; index++) {
        await reset('nope').catch(() => {});
      }
      expect(statusOf(await reset('nope').catch((error_) => error_))).toBe(401);
      expect(mocks.session.delete).toHaveBeenCalledWith('session-1');
    });

    it('refuses an account without a login password', async () => {
      mocks.user.getForPinCode.mockResolvedValue({ pinCode: 'hashed-pin', password: '' });
      expect(statusOf(await reset('').catch((error_) => error_))).toBe(400);
      expect(mocks.user.update).not.toHaveBeenCalled();
    });
  });

  describe('scope', () => {
    it('does not apply to API keys or shared links', async () => {
      const apiKey = { user: { id: 'user-1' }, apiKey: { id: 'k' } } as unknown as AuthDto;
      const sharedLink = { user: { id: 'user-1' }, sharedLink: { id: 's' } } as unknown as AuthDto;
      await expect(sut.check(apiKey, browser('GET', '/api/albums'))).resolves.toBeUndefined();
      await expect(sut.check(sharedLink, browser('GET', '/api/albums'))).resolves.toBeUndefined();
    });

    it('exempts the mobile app (Immich user agent with a header token) but not a cookie browser claiming it', async () => {
      const mobile: AppLockRequest = {
        method: 'GET',
        path: '/api/albums',
        headers: { 'user-agent': 'immich-ios/2.1.0', 'x-immich-user-token': 't' },
      };
      await expect(sut.check(sessionAuth(), mobile)).resolves.toBeUndefined();

      const spoofed: AppLockRequest = {
        method: 'GET',
        path: '/api/albums',
        headers: { 'user-agent': 'immich-ios/2.1.0', cookie: 'immich_access_token=t' },
      };
      expect(statusOf(await sut.check(sessionAuth(), spoofed).catch((error) => error))).toBe(423);
    });

    it('is off for an account without a PIN', async () => {
      mocks.user.getForPinCode.mockResolvedValue({ pinCode: null, password: 'hashed-password' });
      await expect(sut.check(sessionAuth(), browser('GET', '/api/albums'))).resolves.toBeUndefined();
      await expect(sut.status(sessionAuth(), browser('GET', '/api/app-lock'))).resolves.toEqual({
        enforced: false,
        unlocked: false,
        expiresAt: null,
      });
    });
  });

  describe(isAppLockAllowedRoute.name, () => {
    it('normalises the api prefix, trailing slashes and case', () => {
      expect(isAppLockAllowedRoute('get', '/api/users/me/')).toBe(true);
      expect(isAppLockAllowedRoute('GET', '/API/Users/Me')).toBe(true);
      expect(isAppLockAllowedRoute('GET', '/users/me')).toBe(true);
      expect(isAppLockAllowedRoute('PUT', '/api/users/me')).toBe(false);
      expect(isAppLockAllowedRoute('GET', '/api/users/me/profile-image')).toBe(false);
      expect(isAppLockAllowedRoute('GET', '/api/authx')).toBe(false);
      expect(isAppLockAllowedRoute('GET', '/api/serverx')).toBe(false);
    });
  });
});
