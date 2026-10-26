import {
  clearVault,
  getHiddenAlbums,
  getVaultStatus,
  hideAlbum,
  resetVault,
  setupVault,
  unhideAlbum,
  unlockVault,
} from './vault.service';

const locked = { configured: true, unlocked: false, expiresAt: null };
describe('separate hidden galleries API', () => {
  const fetchMock = vi.fn();
  beforeEach(() => {
    clearVault();
    vi.stubGlobal('fetch', fetchMock);
    fetchMock.mockReset().mockImplementation(() => Response.json(locked));
  });
  afterEach(() => vi.unstubAllGlobals());

  it('never fetches album metadata without a live grant', async () => {
    await expect(getHiddenAlbums(locked)).rejects.toMatchObject({ status: 423 });
    await expect(
      getHiddenAlbums({ ...locked, unlocked: true, expiresAt: new Date(Date.now() - 1).toISOString() }),
    ).rejects.toMatchObject({ status: 423 });
    expect(fetchMock).not.toHaveBeenCalled();
  });
  it('does not accept a server status whose grant already expired', async () => {
    fetchMock.mockResolvedValue(Response.json({ ...locked, unlocked: true, expiresAt: '2000-01-01T00:00:00Z' }));
    const status = await getVaultStatus();
    expect(status.unlocked).toBe(false);
  });
  it('sends distinct setup proof, reset proof, and unlock bodies only to the vault', async () => {
    await setupVault('123456', { password: 'synthetic-password' });
    await resetVault('654321', { nativePin: '112233' });
    await unlockVault('123456');
    expect(fetchMock.mock.calls.map(([url, options]) => [url, JSON.parse(options.body)])).toEqual([
      ['/api/vault/setup', { pin: '123456', password: 'synthetic-password' }],
      ['/api/vault/reset', { newPin: '654321', nativePin: '112233' }],
      ['/api/vault/unlock', { pin: '123456' }],
    ]);
    expect(
      fetchMock.mock.calls.every(
        ([, options]) => options.credentials === 'same-origin' && options.cache === 'no-store',
      ),
    ).toBe(true);
  });
  it('hides and unhides exactly one album without asset mutation APIs', async () => {
    fetchMock.mockImplementation(() => new Response(null, { status: 204 }));
    await hideAlbum('synthetic-album');
    await unhideAlbum('synthetic-album');
    expect(fetchMock.mock.calls.map(([url, options]) => [url, options.method, options.body])).toEqual([
      ['/api/vault/albums/synthetic-album', 'PUT', '{}'],
      ['/api/vault/albums/synthetic-album', 'DELETE', undefined],
    ]);
  });
  it('allows metadata-free mutation completion after remote invalidation so its navigation can finish', async () => {
    let finish!: (value: Response) => void;
    fetchMock.mockImplementation(() => new Promise((resolve) => (finish = resolve)));
    const request = hideAlbum('synthetic-album');
    clearVault();
    finish(new Response(null, { status: 204 }));
    await expect(request).resolves.toBeUndefined();
  });
  it('discards a response whose JSON finishes after relock', async () => {
    let finish!: (value: unknown) => void;
    fetchMock.mockResolvedValue({ ok: true, status: 200, json: () => new Promise((resolve) => (finish = resolve)) });
    const request = getHiddenAlbums({
      configured: true,
      unlocked: true,
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
    });
    await Promise.resolve();
    clearVault();
    finish([{ albumName: 'must not be rendered' }]);
    await expect(request).rejects.toMatchObject({ name: 'AbortError' });
  });
});
