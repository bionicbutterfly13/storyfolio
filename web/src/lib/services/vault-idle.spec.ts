import { VaultIdleController } from './vault-idle';

const grant = (ms = 30_000) => ({
  configured: true,
  unlocked: true,
  expiresAt: new Date(Date.now() + ms).toISOString(),
});
describe('30-second vault idle boundary', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());
  it('locks at exactly thirty seconds without input; playback and synthetic events cannot renew', async () => {
    const renew = vi.fn();
    const expire = vi.fn();
    const idle = new VaultIdleController(renew, expire);
    idle.status(grant());
    idle.activity({ isTrusted: false });
    await vi.advanceTimersByTimeAsync(29_999);
    expect(expire).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(expire).toHaveBeenCalledOnce();
    expect(renew).not.toHaveBeenCalled();
  });
  it('coalesces real inputs but expires at last input plus thirty seconds, not response time', async () => {
    const renew = vi.fn(() => Promise.resolve(grant()));
    const expire = vi.fn();
    const idle = new VaultIdleController(renew, expire);
    idle.status(grant());
    await vi.advanceTimersByTimeAsync(10_000);
    idle.activity({ isTrusted: true });
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(100);
    idle.activity({ isTrusted: true });
    await vi.advanceTimersByTimeAsync(100);
    idle.activity({ isTrusted: true });
    await vi.advanceTimersByTimeAsync(800);
    expect(renew).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(29_199);
    expect(expire).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(expire).toHaveBeenCalledOnce();
  });
  it('does not resurrect a locally expired grant when a delayed renewal resolves', async () => {
    let finish!: (value: ReturnType<typeof grant>) => void;
    const expire = vi.fn();
    const idle = new VaultIdleController(() => new Promise((resolve) => (finish = resolve)), expire);
    idle.status(grant());
    idle.activity({ isTrusted: true });
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(30_000);
    finish(grant());
    await Promise.resolve();
    idle.activity({ isTrusted: true });
    await vi.advanceTimersByTimeAsync(30_000);
    expect(expire).toHaveBeenCalledOnce();
  });
  it('checks the elapsed deadline immediately after a suspended/background clock resumes', () => {
    const expire = vi.fn();
    const renew = vi.fn();
    const idle = new VaultIdleController(renew, expire);
    idle.status(grant());
    vi.setSystemTime(Date.now() + 30_001);
    expect(idle.check()).toBe(false);
    idle.activity({ isTrusted: true });
    expect(expire).toHaveBeenCalledOnce();
    expect(renew).not.toHaveBeenCalled();
  });
  it('retries a real input aborted by its own mutation purge without extending the local deadline', async () => {
    const renew = vi
      .fn(() => Promise.resolve(grant()))
      .mockRejectedValueOnce(new DOMException('Cache invalidated', 'AbortError'));
    const expire = vi.fn();
    const idle = new VaultIdleController(renew, expire);
    idle.status(grant());
    idle.activity({ isTrusted: true });
    await vi.advanceTimersByTimeAsync(0);
    expect(expire).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1000);
    expect(renew).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(29_000);
    expect(expire).toHaveBeenCalledOnce();
  });
  it('discards an in-flight renewal after explicit lock', async () => {
    let finish!: (value: ReturnType<typeof grant>) => void;
    const expire = vi.fn();
    const idle = new VaultIdleController(() => new Promise((resolve) => (finish = resolve)), expire);
    idle.status(grant());
    idle.activity({ isTrusted: true });
    await vi.advanceTimersByTimeAsync(0);
    idle.status(null);
    finish(grant());
    await Promise.resolve();
    expect(idle.check()).toBe(false);
    expect(expire).not.toHaveBeenCalled();
  });
});
