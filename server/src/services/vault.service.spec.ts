import { ForbiddenException, HttpException, NotFoundException, UnauthorizedException } from '@nestjs/common';
import type { AuthDto } from 'src/dtos/auth.dto.js';
import { VaultRepository } from 'src/repositories/vault.repository.js';
import { AlbumService } from 'src/services/album.service.js';
import { VaultService } from 'src/services/vault.service.js';

const auth = { user: { id: 'owner' }, session: { id: 'session', hasElevatedPermission: true } } as AuthDto;
const locked = { configured: true, unlocked: false, expiresAt: null };
const repository = {
  status: vi.fn(),
  activity: vi.fn(),
  attempt: vi.fn(),
  lock: vi.fn(),
  hiddenAlbumIds: vi.fn(),
  setHidden: vi.fn(),
};
const albums = { get: vi.fn() };
let service: VaultService;
beforeEach(() => {
  vi.resetAllMocks();
  repository.status.mockResolvedValue(locked);
  repository.attempt.mockResolvedValue({ kind: 'ok' });
  service = new VaultService(repository as unknown as VaultRepository, albums as unknown as AlbumService);
});

it.each([
  { ...auth, apiKey: { id: 'key', permissions: ['all'] } },
  { ...auth, sharedLink: { id: 'link' } },
  { user: auth.user },
])('rejects non-session credential access', async (invalid) => {
  await expect(service.unlock(invalid as AuthDto, { pin: '112233' })).rejects.toThrow(ForbiddenException);
  expect(repository.attempt).not.toHaveBeenCalled();
});
it('uses a separate setup proof and leaves setup locked', async () => {
  expect(await service.setup(auth, { pin: '112233', password: 'synthetic-proof' })).toEqual(locked);
  expect(repository.attempt).toHaveBeenCalledWith(auth, {
    operation: 'setup',
    pin: '112233',
    password: 'synthetic-proof',
  });
  expect(repository.lock).not.toHaveBeenCalled();
});
it('resets only through repository credential verification', async () => {
  await service.reset(auth, { newPin: '445566', nativePin: '778899' });
  expect(repository.attempt).toHaveBeenCalledWith(
    auth,
    expect.objectContaining({ operation: 'reset', pin: '445566', nativePin: '778899' }),
  );
});
it('returns generic failure without credential or vault metadata', async () => {
  repository.attempt.mockResolvedValue({ kind: 'invalid' });
  await expect(service.unlock(auth, { pin: '112233' })).rejects.toThrow(UnauthorizedException);
});
it('surfaces persistent throttle as 429 with retry duration for response middleware', async () => {
  repository.attempt.mockResolvedValue({ kind: 'throttled', retryAfter: 899 });
  try {
    await service.unlock(auth, { pin: '112233' });
    expect.unreachable();
  } catch (error) {
    expect((error as HttpException).getStatus()).toBe(429);
    expect((error as HttpException).getResponse()).toEqual({
      statusCode: 429,
      message: 'Please try again later',
      retryAfter: 899,
    });
  }
});
it('status contains no hidden IDs, names or counts', async () => {
  expect(Object.keys(await service.status(auth)).sort()).toEqual(['configured', 'expiresAt', 'unlocked']);
});
it('does not fetch hidden metadata while locked even if native session is elevated', async () => {
  await expect(service.list(auth)).rejects.toMatchObject({ status: 423 });
  expect(repository.hiddenAlbumIds).not.toHaveBeenCalled();
});
it('lists each hidden album only after current vault status is unlocked', async () => {
  repository.status.mockResolvedValue({ ...locked, unlocked: true, expiresAt: '2099-01-01T00:00:00Z' });
  repository.hiddenAlbumIds.mockResolvedValue([{ albumId: 'hidden-1' }]);
  albums.get.mockResolvedValue({ id: 'hidden-1' });
  expect(await service.list(auth)).toEqual([{ id: 'hidden-1' }]);
  expect(albums.get).toHaveBeenCalledWith(auth, 'hidden-1');
});
it('requires unlock and successful owner/media ownership validation before hiding', async () => {
  await expect(service.setHidden(auth, 'album', true)).rejects.toMatchObject({ status: 423 });
  repository.status.mockResolvedValue({ ...locked, unlocked: true });
  repository.setHidden.mockResolvedValue(false);
  await expect(service.setHidden(auth, 'album', true)).rejects.toThrow(NotFoundException);
});

it('renews an active grant through the explicit activity operation', async () => {
  repository.activity.mockResolvedValue(true);
  const status = { configured: true, unlocked: true, expiresAt: '2026-10-23T17:00:30.000Z' };
  repository.status.mockResolvedValue(status);
  expect(await service.activity(auth)).toEqual(status);
  expect(repository.activity).toHaveBeenCalledWith(auth);
});
it('returns 423 when activity cannot renew the existing grant', async () => {
  repository.activity.mockResolvedValue(false);
  await expect(service.activity(auth)).rejects.toEqual(expect.objectContaining({ status: 423 }));
});
it('does not renew leases from status reads', async () => {
  await service.status(auth);
  expect(repository.activity).not.toHaveBeenCalled();
});

it('broadcasts lock invalidation only when an actual stored grant was cleared', async () => {
  const websocket = { clientSend: vi.fn() };
  const withSocket = new VaultService(
    repository as unknown as VaultRepository,
    albums as unknown as AlbumService,
    websocket as never,
  );
  repository.lock.mockResolvedValueOnce(true).mockResolvedValueOnce(false);
  await withSocket.lock(auth);
  await withSocket.lock(auth);
  expect(websocket.clientSend).toHaveBeenCalledExactlyOnceWith('on_vault_invalidate', auth.session!.id);
});
