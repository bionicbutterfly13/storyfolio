import { get } from 'svelte/store';
import { goto } from '$app/navigation';

vi.mock('$lib/utils/vault-cache', () => ({
  trackVaultModals: vi.fn(),
  purgeVaultCaches: vi.fn(() => Promise.resolve()),
}));
vi.mock('$app/navigation', () => ({ goto: vi.fn(() => Promise.resolve()) }));

describe('vault document exit and reload', () => {
  let service: typeof import('./vault.service');
  const fetchMock = vi.fn();
  const locked = { configured: true, unlocked: false, expiresAt: null };
  beforeEach(async () => {
    vi.resetModules();
    vi.mocked(goto).mockReset().mockResolvedValue();
    vi.stubGlobal('fetch', fetchMock);
    fetchMock.mockReset().mockImplementation(() => Promise.resolve(Response.json(locked)));
    service = await import('./vault.service');
  });
  afterEach(() => {
    window.removeEventListener('pagehide', service.lockVaultOnExit);
    document.querySelector('#vault-privacy-shield')?.remove();
    document.body.inert = false;
    vi.unstubAllGlobals();
  });
  it('awaits a confirmed startup lock once per document before exposing route data', async () => {
    let finish!: (value: Response) => void;
    fetchMock.mockImplementation(() => new Promise((resolve) => (finish = resolve)));
    const loader = vi.fn();
    const startup = service.initializeVaultDocument().then(loader);
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledOnce());
    expect(loader).not.toHaveBeenCalled();
    finish(Response.json(locked));
    await startup;
    await service.initializeVaultDocument();
    expect(loader).toHaveBeenCalledOnce();
    expect(fetchMock).toHaveBeenCalledOnce();
    expect(fetchMock).toHaveBeenCalledWith('/api/vault/lock', expect.objectContaining({ method: 'POST', body: '{}' }));
  });
  it('locks again for a new/reloaded document, without persisting a grant', async () => {
    await service.initializeVaultDocument();
    window.removeEventListener('pagehide', service.lockVaultOnExit);
    vi.resetModules();
    service = await import('./vault.service');
    await service.initializeVaultDocument();
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(get(service.vaultStatus)?.unlocked).toBe(false);
  });
  it('pagehide pauses media, shields synchronously, clears state and sends an empty keepalive lock', async () => {
    await service.initializeVaultDocument();
    service.vaultStatus.set({
      configured: true,
      unlocked: true,
      expiresAt: new Date(Date.now() + 30_000).toISOString(),
    });
    const video = document.createElement('video');
    video.pause = vi.fn();
    document.body.append(video);
    dispatchEvent(new Event('pagehide'));
    expect(video.pause).toHaveBeenCalledOnce();
    expect(document.body.inert).toBe(true);
    expect(get(service.vaultStatus)).toBeNull();
    expect(fetchMock).toHaveBeenLastCalledWith(
      '/api/vault/lock',
      expect.objectContaining({ method: 'POST', body: '{}', keepalive: true }),
    );
    video.remove();
  });
  it('fails closed if startup cannot confirm lock instead of fetching hidden metadata', async () => {
    fetchMock.mockResolvedValue(new Response(null, { status: 503 }));
    await expect(service.initializeVaultDocument()).rejects.toThrow('Unable to confirm hidden gallery lock');
    expect(document.body.inert).toBe(true);
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual(['/api/vault/lock']);
  });
  it('uses SPA continuation for unlocked browsing, without another document startup/exit lock', async () => {
    await service.initializeVaultDocument();
    const status = { configured: true, unlocked: true, expiresAt: new Date(Date.now() + 30_000).toISOString() };
    fetchMock.mockImplementation(() => Promise.resolve(Response.json(status)));
    await service.unlockVault('123456');
    await service.continueVault('/hidden-galleries');
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual(['/api/vault/lock', '/api/vault/unlock', '/api/vault']);
    expect(get(service.vaultStatus)?.unlocked).toBe(true);
    expect(get(service.vaultContentBlocked)).toBe(false);
    expect(document.body.inert).toBe(false);
    expect(document.querySelector('#vault-privacy-shield')).toBeNull();
  });

  it('fails closed when remote revocation arrives during a pending SPA navigation', async () => {
    await service.initializeVaultDocument();
    const status = { configured: true, unlocked: true, expiresAt: new Date(Date.now() + 30_000).toISOString() };
    fetchMock.mockImplementation(() => Promise.resolve(Response.json(status)));
    let finish!: () => void;
    const navigation = await import('$app/navigation');
    vi.mocked(navigation.goto).mockImplementation(() => new Promise((resolve) => (finish = resolve)));
    const transition = service.continueVault('/hidden-galleries');
    await vi.waitFor(() => expect(finish).toBeDefined());
    service.invalidateVaultReads();
    finish();
    await transition;
    expect(get(service.vaultContentBlocked)).toBe(true);
    expect(get(service.vaultStatus)).toBeNull();
    expect(fetchMock).toHaveBeenLastCalledWith('/api/vault/lock', expect.objectContaining({ keepalive: true }));
  });
  it('rejects delayed activity responses after exit, so they cannot restore a grant', async () => {
    await service.initializeVaultDocument();
    let finish!: (value: Response) => void;
    fetchMock.mockImplementation((url) =>
      url === '/api/vault/activity'
        ? new Promise((resolve) => (finish = resolve))
        : Promise.resolve(Response.json(locked)),
    );
    const renewal = service.renewVaultActivity();
    service.lockVaultOnExit();
    finish(Response.json({ configured: true, unlocked: true, expiresAt: new Date(Date.now() + 30_000).toISOString() }));
    await expect(renewal).rejects.toMatchObject({ name: 'AbortError' });
    expect(get(service.vaultStatus)).toBeNull();
  });
});
