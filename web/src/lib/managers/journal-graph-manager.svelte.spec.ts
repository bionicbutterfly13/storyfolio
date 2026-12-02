// fork: journal graph - whether the web shows the journal graph: the signed-in user's pages hold some of it
// (GET journal-graph/status), asked once
import { getJournalGraphStatus } from '@immich/sdk';
import { authManager } from '$lib/managers/auth-manager.svelte';
import { eventManager } from '$lib/managers/event-manager.svelte';
import { JournalGraphManager } from '$lib/managers/journal-graph-manager.svelte';
import { vaultStatus } from '$lib/services/vault.service';

vi.mock('@immich/sdk', async () => {
  const sdk = await vi.importActual<typeof import('@immich/sdk')>('@immich/sdk');
  return { ...sdk, getJournalGraphStatus: vi.fn() };
});

describe(JournalGraphManager.name, () => {
  let sut: JournalGraphManager;
  let authenticated: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    vi.clearAllMocks();
    authenticated = vi.spyOn(authManager, 'authenticated', 'get').mockReturnValue(true);
    sut = new JournalGraphManager();
  });

  afterEach(() => {
    sut.dispose();
    authenticated.mockRestore();
    vaultStatus.set(null);
  });

  it('asks the server once, however many parts of the page want to know', async () => {
    vi.mocked(getJournalGraphStatus).mockResolvedValue({ available: true });
    expect(sut.available).toBe(false);
    expect(await Promise.all([sut.ensure(), sut.ensure()])).toEqual([true, true]);
    expect(await sut.ensure()).toBe(true);
    expect(sut.available).toBe(true);
    expect(getJournalGraphStatus).toHaveBeenCalledOnce();
  });

  it('is off when the user has no graph', async () => {
    vi.mocked(getJournalGraphStatus).mockResolvedValue({ available: false });
    expect(await sut.ensure()).toBe(false);
    expect(sut.available).toBe(false);
  });

  it('is off when the server cannot say, and asks again next time', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.mocked(getJournalGraphStatus)
      .mockRejectedValueOnce(new Error('server down'))
      .mockResolvedValueOnce({ available: true });
    expect(await sut.ensure()).toBe(false);
    expect(await sut.ensure()).toBe(true);
    expect(getJournalGraphStatus).toHaveBeenCalledTimes(2);
    expect(log).toHaveBeenCalledOnce();
    log.mockRestore();
  });

  it('asks nothing for a visitor who is not signed in (a shared link)', async () => {
    authenticated.mockReturnValue(false);
    expect(await sut.ensure()).toBe(false);
    expect(getJournalGraphStatus).not.toHaveBeenCalled();
  });

  // pages in the hidden galleries count only while they are unlocked: the answer changes with the vault
  it('asks again when the hidden galleries are unlocked and when they are locked', async () => {
    vi.mocked(getJournalGraphStatus)
      .mockResolvedValueOnce({ available: false })
      .mockResolvedValueOnce({ available: true })
      .mockResolvedValueOnce({ available: false });
    expect(await sut.ensure()).toBe(false);
    vaultStatus.set({ configured: true, unlocked: true, expiresAt: null });
    await vi.waitFor(() => expect(sut.available).toBe(true));
    vaultStatus.set({ configured: true, unlocked: true, expiresAt: '2030-01-01T00:00:00.000Z' }); // no change
    vaultStatus.set(null); // locked
    await vi.waitFor(() => expect(sut.available).toBe(false));
    expect(getJournalGraphStatus).toHaveBeenCalledTimes(3);
  });

  it('asks nothing on a vault change before anything wanted to know', () => {
    vaultStatus.set({ configured: true, unlocked: true, expiresAt: null });
    expect(getJournalGraphStatus).not.toHaveBeenCalled();
  });

  it('drops an answer that was on its way when the user signed out', async () => {
    let finishOld!: (value: { available: boolean }) => void;
    vi.mocked(getJournalGraphStatus)
      .mockReturnValueOnce(new Promise((resolve) => (finishOld = resolve)) as never)
      .mockResolvedValueOnce({ available: false });
    const old = sut.ensure();
    eventManager.emit('AuthLogout');
    eventManager.emit('AuthLogin', {} as never);
    expect(await sut.ensure()).toBe(false);
    finishOld({ available: true });
    expect(await old).toBe(false);
    expect(sut.available).toBe(false);
    expect(await sut.ensure()).toBe(false);
    expect(getJournalGraphStatus).toHaveBeenCalledTimes(2);
  });

  it('forgets the answer when the user signs out or another one signs in', async () => {
    vi.mocked(getJournalGraphStatus)
      .mockResolvedValueOnce({ available: true })
      .mockResolvedValueOnce({ available: false });
    await sut.ensure();
    eventManager.emit('AuthLogout');
    expect(sut.available).toBe(false);
    expect(await sut.ensure()).toBe(false);
    expect(getJournalGraphStatus).toHaveBeenCalledTimes(2);
    eventManager.emit('AuthLogin', {} as never);
    vi.mocked(getJournalGraphStatus).mockResolvedValueOnce({ available: true });
    expect(await sut.ensure()).toBe(true);
    expect(getJournalGraphStatus).toHaveBeenCalledTimes(3);
  });
});
