import { HttpException, HttpStatus, Injectable, UnauthorizedException } from '@nestjs/common';
import { IncomingHttpHeaders } from 'node:http';
import { SALT_ROUNDS } from 'src/constants.js';
import { AppLockResetDto, AppLockStatusDto, AppLockUnlockDto } from 'src/dtos/app-lock.dto.js';
import { AuthDto } from 'src/dtos/auth.dto.js';
import { ImmichHeader, ImmichQuery } from 'src/enum.js';
import { CryptoRepository } from 'src/repositories/crypto.repository.js';
import { LoggingRepository } from 'src/repositories/logging.repository.js';
import { SessionRepository } from 'src/repositories/session.repository.js';
import { UserRepository } from 'src/repositories/user.repository.js';
import { getAppVersionFromUA } from 'src/utils/request.js';

// fork: app-wide PIN lock.
// A browser session may read library data only while it holds a grant. The grant is created by
// entering the account PIN (user.pinCode, the upstream Locked Folder PIN) and is extended only by
// POST /app-lock/activity, which the web client sends for real user input. Grants live in this API
// process's memory, so a server restart revokes every grant (fails closed) and no migration is needed.

export const APP_LOCK_GRANT_MS = 30_000;
export const APP_LOCK_MAX_FAILURES = 10;
export const APP_LOCK_HEADER = 'x-immich-app-lock';
const PIN_CACHE_MS = 10_000;

export type AppLockRequest = {
  method: string;
  path: string;
  headers: IncomingHttpHeaders;
  query?: Record<string, unknown>;
};

// Routes a locked browser session may still call: authentication, the lock itself, server info,
// the account shell the web app needs to show the PIN screen, and the hidden-gallery startup lock.
const allowedRoutes: Array<{ method?: string; path: RegExp }> = [
  { path: /^\/auth(?:\/|$)/i },
  { path: /^\/app-lock(?:\/|$)/i },
  { method: 'GET', path: /^\/server(?:\/|$)/i },
  { method: 'GET', path: /^\/users\/me(?:\/preferences)?$/i },
  { method: 'GET', path: /^\/vault$/i },
  { method: 'POST', path: /^\/vault\/lock$/i },
];

export const isAppLockAllowedRoute = (method: string, path: string) => {
  const normalized = path.replace(/^\/api(?=\/|$)/i, '').replace(/\/+$/, '') || '/';
  return allowedRoutes.some(
    (route) => (!route.method || route.method === method.toUpperCase()) && route.path.test(normalized),
  );
};

const hasNonCookieToken = (request: AppLockRequest) => {
  const { headers, query = {} } = request;
  const [type] = (headers.authorization || '').split(' ', 1);
  return !!(
    headers[ImmichHeader.UserToken] ||
    headers[ImmichHeader.SessionToken] ||
    query[ImmichQuery.SessionKey] ||
    type?.toLowerCase() === 'bearer'
  );
};

export const appLockLocked = () => new HttpException('App is locked, enter your PIN code', HttpStatus.LOCKED);

@Injectable()
export class AppLockService {
  private grants = new Map<string, number>();
  private failures = new Map<string, number>();
  private pinCache = new Map<string, { hasPin: boolean; at: number }>();

  constructor(
    private logger: LoggingRepository,
    private userRepository: UserRepository,
    private sessionRepository: SessionRepository,
    private cryptoRepository: CryptoRepository,
  ) {
    this.logger.setContext(AppLockService.name);
  }

  /** API keys, shared links and the mobile app (token in a header, Immich app user agent) are exempt. */
  async isEnforced(auth: AuthDto, request: AppLockRequest): Promise<boolean> {
    if (!auth.session || auth.apiKey || auth.sharedLink) {
      return false;
    }
    const isMobileApp = getAppVersionFromUA(request.headers['user-agent'] ?? '') !== null;
    if (isMobileApp && hasNonCookieToken(request)) {
      return false;
    }
    return this.hasPin(auth.user.id);
  }

  isUnlocked(sessionId: string, now = Date.now()) {
    const expiresAt = this.grants.get(sessionId);
    if (expiresAt === undefined) {
      return false;
    }
    if (expiresAt <= now) {
      this.grants.delete(sessionId);
      return false;
    }
    return true;
  }

  /** Throws 423 when a locked, enforced session calls a data route. */
  async check(auth: AuthDto, request: AppLockRequest) {
    if (isAppLockAllowedRoute(request.method, request.path)) {
      return;
    }
    if (!(await this.isEnforced(auth, request))) {
      return;
    }
    if (!this.isUnlocked(auth.session!.id)) {
      throw appLockLocked();
    }
  }

  async status(auth: AuthDto, request: AppLockRequest): Promise<AppLockStatusDto> {
    const enforced = await this.isEnforced(auth, request);
    const sessionId = auth.session?.id;
    const unlocked = !!sessionId && this.isUnlocked(sessionId);
    const expiresAt = unlocked ? new Date(this.grants.get(sessionId)!).toISOString() : null;
    return { enforced, unlocked, expiresAt };
  }

  async unlock(auth: AuthDto, request: AppLockRequest, dto: AppLockUnlockDto): Promise<AppLockStatusDto> {
    const sessionId = this.requireSession(auth);
    this.pinCache.delete(auth.user.id);
    const { pinCode } = await this.userRepository.getForPinCode(auth.user.id);
    if (!pinCode) {
      throw new HttpException('No PIN code is set for this account', HttpStatus.BAD_REQUEST);
    }
    if (!this.cryptoRepository.compareBcrypt(dto.pinCode, pinCode)) {
      await this.failedAttempt(sessionId, 'Wrong PIN code');
    }
    return this.grant(auth, request, sessionId);
  }

  /**
   * Forgot PIN: the account's login password re-authenticates the session, sets the new PIN and unlocks.
   * Wrong passwords count toward the same attempt limit as wrong PINs.
   */
  async reset(auth: AuthDto, request: AppLockRequest, dto: AppLockResetDto): Promise<AppLockStatusDto> {
    const sessionId = this.requireSession(auth);
    this.pinCache.delete(auth.user.id);
    const { password } = await this.userRepository.getForPinCode(auth.user.id);
    if (!password) {
      throw new HttpException('This account has no login password', HttpStatus.BAD_REQUEST);
    }
    if (!this.cryptoRepository.compareBcrypt(dto.password, password)) {
      await this.failedAttempt(sessionId, 'Wrong password');
    }
    const pinCode = await this.cryptoRepository.hashBcrypt(dto.newPinCode, SALT_ROUNDS);
    await this.userRepository.update(auth.user.id, { pinCode });
    this.logger.log(`App lock: PIN reset with the account password (session ${sessionId})`);
    return this.grant(auth, request, sessionId);
  }

  private grant(auth: AuthDto, request: AppLockRequest, sessionId: string) {
    this.failures.delete(sessionId);
    this.grants.set(sessionId, Date.now() + APP_LOCK_GRANT_MS);
    return this.status(auth, request);
  }

  private async failedAttempt(sessionId: string, message: string): Promise<never> {
    const failures = (this.failures.get(sessionId) ?? 0) + 1;
    this.grants.delete(sessionId);
    if (failures >= APP_LOCK_MAX_FAILURES) {
      this.failures.delete(sessionId);
      await this.sessionRepository.delete(sessionId);
      this.logger.warn(`App lock: ${failures} wrong attempts, session ${sessionId} logged out`);
      throw new UnauthorizedException('Too many wrong attempts, log in again');
    }
    this.failures.set(sessionId, failures);
    throw new HttpException(
      { statusCode: 400, message, attemptsRemaining: APP_LOCK_MAX_FAILURES - failures },
      HttpStatus.BAD_REQUEST,
    );
  }

  /** Real user input in the web client. Never creates a grant, only extends a live one. */
  async activity(auth: AuthDto, request: AppLockRequest): Promise<AppLockStatusDto> {
    const sessionId = this.requireSession(auth);
    if (!this.isUnlocked(sessionId)) {
      throw appLockLocked();
    }
    this.grants.set(sessionId, Date.now() + APP_LOCK_GRANT_MS);
    return this.status(auth, request);
  }

  lock(auth: AuthDto, request: AppLockRequest): Promise<AppLockStatusDto> {
    const sessionId = this.requireSession(auth);
    this.grants.delete(sessionId);
    return this.status(auth, request);
  }

  private requireSession(auth: AuthDto) {
    if (!auth.session) {
      throw new HttpException('The app lock applies to session logins only', HttpStatus.BAD_REQUEST);
    }
    return auth.session.id;
  }

  private async hasPin(userId: string) {
    const cached = this.pinCache.get(userId);
    if (cached && Date.now() - cached.at < PIN_CACHE_MS) {
      return cached.hasPin;
    }
    const { pinCode } = await this.userRepository.getForPinCode(userId);
    const hasPin = !!pinCode;
    this.pinCache.set(userId, { hasPin, at: Date.now() });
    return hasPin;
  }
}
