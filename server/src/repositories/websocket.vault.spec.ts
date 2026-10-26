import type { AssetResponseDto } from 'src/dtos/asset-response.dto.js';
import { EventRepository } from 'src/repositories/event.repository.js';
import { LoggingRepository } from 'src/repositories/logging.repository.js';
import { VaultRepository } from 'src/repositories/vault.repository.js';
import { WebsocketRepository } from 'src/repositories/websocket.repository.js';

const flush = async () => {
  await Promise.resolve();
  await Promise.resolve();
};
it('suppresses protected content for both unlocked and locked owner-session rooms without metadata', async () => {
  const vault = { hasAffectedHiddenAlbums: vi.fn().mockResolvedValue(true) };
  const emit = vi.fn();
  const to = vi.fn().mockReturnValue({ emit });
  const sut = new WebsocketRepository(
    {} as EventRepository,
    { setContext: vi.fn() } as unknown as LoggingRepository,
    vault as unknown as VaultRepository,
  );
  Object.assign(sut, { server: { to, emit } });
  const secret = { id: 'protected-id', originalFileName: 'private-name.jpg' } as AssetResponseDto;
  sut.clientSend('on_asset_update', 'unlocked-owner-session', secret);
  sut.clientSend('on_asset_update', 'locked-owner-session', secret);
  await flush();
  expect(emit.mock.calls).toEqual([['on_vault_invalidate'], ['on_vault_invalidate']]);
  expect(JSON.stringify(emit.mock.calls)).not.toContain('protected-id');
  expect(JSON.stringify(emit.mock.calls)).not.toContain('private-name');
});
it('preserves normal content broadcasts when no hidden content affects the recipient', async () => {
  const vault = { hasAffectedHiddenAlbums: vi.fn().mockResolvedValue(false) };
  const emit = vi.fn();
  const sut = new WebsocketRepository(
    {} as EventRepository,
    { setContext: vi.fn() } as unknown as LoggingRepository,
    vault as unknown as VaultRepository,
  );
  Object.assign(sut, { server: { to: vi.fn().mockReturnValue({ emit }), emit } });
  const ordinary = { id: 'ordinary' } as AssetResponseDto;
  sut.clientSend('on_asset_update', 'ordinary-owner', ordinary);
  await flush();
  expect(emit).toHaveBeenCalledWith('on_asset_update', ordinary);
});
it('fails closed on policy lookup failure and permits only the empty invalidation signal', async () => {
  const vault = { hasAffectedHiddenAlbums: vi.fn().mockRejectedValue(new Error('synthetic lookup failure')) };
  const emit = vi.fn();
  const sut = new WebsocketRepository(
    {} as EventRepository,
    { setContext: vi.fn() } as unknown as LoggingRepository,
    vault as unknown as VaultRepository,
  );
  Object.assign(sut, { server: { to: vi.fn().mockReturnValue({ emit }), emit } });
  sut.clientSend('on_album_update', 'owner', 'hidden-album');
  await flush();
  expect(emit.mock.calls).toEqual([['on_vault_invalidate']]);
});
