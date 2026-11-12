import { ExecutionContext, HttpException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { AuthGuard, Authenticated } from 'src/middleware/auth.guard.js';
import { LoggingRepository } from 'src/repositories/logging.repository.js';
import { AppLockService } from 'src/services/app-lock.service.js';
import { AuthService } from 'src/services/auth.service.js';
import { mockEnvData } from 'test/repositories/config.repository.mock.js';
import { ServiceMocks, newTestService } from 'test/utils.js';

class TestController {
  @Authenticated({ public: true, setup: true })
  setupRoute() {}

  @Authenticated({ public: true })
  publicRoute() {}

  @Authenticated()
  authenticatedRoute() {}

  undecoratedRoute() {}
}

const contextFor = (handler: () => void) =>
  ({
    getHandler: () => handler,
    switchToHttp: () => ({
      getRequest: () => ({ headers: {}, query: {}, path: '/' }),
      getResponse: () => ({ setHeader: vitest.fn() }), // fork: AuthGuard sets Cache-Control
    }),
  }) as unknown as ExecutionContext;

describe(AuthGuard.name, () => {
  let sut: AuthGuard;
  let authService: AuthService;
  let mocks: ServiceMocks;

  beforeEach(() => {
    ({ sut: authService, mocks } = newTestService(AuthService));
    sut = new AuthGuard(mocks.logger as unknown as LoggingRepository, new Reflector(), authService);
  });

  describe('setup routes', () => {
    it('should allow access while the server is awaiting its first admin', async () => {
      mocks.user.hasAdmin.mockResolvedValue(false);
      const authenticate = vitest.spyOn(authService, 'authenticate');

      await expect(sut.canActivate(contextFor(TestController.prototype.setupRoute))).resolves.toBe(true);

      expect(authenticate).not.toHaveBeenCalled();
    });

    it('should reject when setup is disabled', async () => {
      mocks.config.getEnv.mockReturnValue(mockEnvData({ setup: { allow: false } }));
      mocks.user.hasAdmin.mockResolvedValue(false);

      await expect(sut.canActivate(contextFor(TestController.prototype.setupRoute))).rejects.toThrowError(
        'Admin setup is not available',
      );
    });

    it('should reject when the server already has an admin', async () => {
      mocks.user.hasAdmin.mockResolvedValue(true);

      await expect(sut.canActivate(contextFor(TestController.prototype.setupRoute))).rejects.toThrowError(
        'Admin setup is not available',
      );
    });
  });

  describe('public routes', () => {
    it('should not require setup availability', async () => {
      mocks.user.hasAdmin.mockResolvedValue(true);

      await expect(sut.canActivate(contextFor(TestController.prototype.publicRoute))).resolves.toBe(true);
    });
  });

  describe('undecorated routes', () => {
    it('should be rejected', async () => {
      const authenticate = vitest.spyOn(authService, 'authenticate');

      await expect(sut.canActivate(contextFor(TestController.prototype.undecoratedRoute))).rejects.toThrowError(
        'does not declare @Authenticated()',
      );

      expect(authenticate).not.toHaveBeenCalled();
    });
  });

  // fork: app-wide PIN lock
  describe('app lock', () => {
    // eslint-disable-next-line unicorn/consistent-function-scoping
    const lockedContext = (path: string, setHeader: ReturnType<typeof vitest.fn>) =>
      ({
        getHandler: () => TestController.prototype.authenticatedRoute,
        switchToHttp: () => ({
          getRequest: () => ({
            method: 'GET',
            path,
            headers: { 'user-agent': 'Mozilla/5.0 Chrome/140', cookie: 'immich_access_token=t' },
            query: {},
          }),
          getResponse: () => ({ setHeader }),
        }),
      }) as unknown as ExecutionContext;

    beforeEach(() => {
      const appLock = new AppLockService(
        mocks.logger as unknown as LoggingRepository,
        mocks.user as never,
        mocks.session as never,
        mocks.crypto as never,
      );
      mocks.user.getForPinCode.mockResolvedValue({ pinCode: 'hashed-pin', password: null });
      vitest
        .spyOn(authService, 'authenticate')
        .mockResolvedValue({ user: { id: 'user-1' }, session: { id: 's1', hasElevatedPermission: false } } as never);
      sut = new AuthGuard(
        mocks.logger as unknown as LoggingRepository,
        new Reflector(),
        authService,
        undefined,
        appLock,
      );
    });

    it('rejects a locked browser session on a data route with 423 and the lock header', async () => {
      const setHeader = vitest.fn();
      const error = await sut.canActivate(lockedContext('/api/albums', setHeader)).catch((error_) => error_);
      expect(error).toBeInstanceOf(HttpException);
      expect((error as HttpException).getStatus()).toBe(423);
      expect(setHeader).toHaveBeenCalledWith('x-immich-app-lock', 'locked');
    });

    it('lets a locked browser session reach the unlock route', async () => {
      const setHeader = vitest.fn();
      await expect(sut.canActivate(lockedContext('/api/app-lock/unlock', setHeader))).resolves.toBe(true);
      expect(setHeader).not.toHaveBeenCalledWith('x-immich-app-lock', 'locked');
    });
  });
});
