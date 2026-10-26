import { modalManager } from '@immich/ui';
import '@testing-library/jest-dom';
import { render, screen } from '@testing-library/svelte';
import { tick, type ComponentProps } from 'svelte';
import { init, register, waitLocale } from 'svelte-i18n';
import { downloadManager } from '$lib/managers/download-manager.svelte';
import { eventManager } from '$lib/managers/event-manager.svelte';
import AlbumEditModal from '$lib/modals/AlbumEditModal.svelte';
import {
  clearVault,
  continueVault,
  lockVaultOnExit,
  getVaultStatus,
  isVaultMutationInProgress,
  leaveVault,
  vaultContentBlocked,
  vaultStatus,
} from '$lib/services/vault.service';
import { renderWithTooltips } from '$tests/helpers';
import { albumFactory } from '@test-data/factories/album-factory';
import DownloadPanel from '../../../routes/DownloadPanel.svelte';
import VaultGuard from './VaultGuard.svelte';

vi.mock('$lib/services/vault.service', async (original) => {
  const actual = await original<typeof import('$lib/services/vault.service')>();
  return {
    ...actual,
    getVaultStatus: vi.fn(),
    continueVault: vi.fn(() => actual.clearVault()),
    lockVaultOnExit: vi.fn(() => actual.clearVault()),
    isVaultMutationInProgress: vi.fn(() => false),
    leaveVault: vi.fn(() => actual.clearVault()),
  };
});
describe('vault expiry guard', () => {
  beforeAll(async () => {
    await init({ fallbackLocale: 'en-US' });
    register('en-US', () => import('$i18n/en.json'));
    await waitLocale('en-US');
  });
  beforeEach(() => {
    vi.useFakeTimers();
    clearVault();
    vaultContentBlocked.set(false);
    document.querySelector('#vault-privacy-shield')?.remove();
    document.body.inert = false;
    downloadManager.clearAll();
    vi.mocked(leaveVault).mockClear();
    vi.mocked(continueVault).mockClear();
    vi.mocked(lockVaultOnExit).mockClear();
    vi.mocked(isVaultMutationInProgress).mockReturnValue(false);
    vi.mocked(getVaultStatus).mockResolvedValue({ configured: true, unlocked: false, expiresAt: null });
  });
  afterEach(() => {
    document.querySelector('#vault-privacy-shield')?.remove();
    document.body.inert = false;
    downloadManager.clearAll();
    vi.useRealTimers();
  });
  it('clears ephemeral state and navigates to Photos at the fixed server expiry', async () => {
    render(VaultGuard);
    await Promise.resolve();
    vaultStatus.set({ configured: true, unlocked: true, expiresAt: new Date(Date.now() + 1000).toISOString() });
    await vi.advanceTimersByTimeAsync(1000);
    expect(leaveVault).toHaveBeenCalledWith('/photos');
    let current: unknown;
    vaultStatus.subscribe((value) => (current = value))();
    expect(current).toBeNull();
  });
  it('rechecks status on focus and clears a revoked grant', async () => {
    render(VaultGuard);
    await Promise.resolve();
    vaultStatus.set({ configured: true, unlocked: true, expiresAt: new Date(Date.now() + 60_000).toISOString() });
    dispatchEvent(new Event('focus'));
    await Promise.resolve();
    expect(leaveVault).toHaveBeenCalledWith('/photos');
  });
  it('clears native content on a remote event even when this session was already locked', async () => {
    render(VaultGuard);
    await Promise.resolve();
    eventManager.emit('VaultInvalidate');
    expect(leaveVault).toHaveBeenCalledWith('/photos');
    let blocked = false;
    vaultContentBlocked.subscribe((value) => (blocked = value))();
    expect(blocked).toBe(true);
  });
  it('blocks content immediately but lets the initiating mutation finish its navigation', async () => {
    render(VaultGuard);
    await Promise.resolve();
    vi.mocked(isVaultMutationInProgress).mockReturnValue(true);
    eventManager.emit('VaultInvalidate');
    expect(leaveVault).not.toHaveBeenCalled();
    vi.mocked(isVaultMutationInProgress).mockReturnValue(false);
    await vi.advanceTimersByTimeAsync(100);
    expect(leaveVault).toHaveBeenCalledWith('/photos');
  });
  it('synchronously hides real body-mounted modals and root metadata panels while mutation navigation waits', async () => {
    render(VaultGuard);
    renderWithTooltips(DownloadPanel, {});
    downloadManager.add('Synthetic archive name', '/synthetic', ['synthetic-asset'], 'synthetic.zip', 1);
    const modal = modalManager.open<ComponentProps<typeof AlbumEditModal>, void>(AlbumEditModal, {
      album: albumFactory.build({ albumName: 'Synthetic private album' }),
    });
    await Promise.resolve();
    await tick();
    const name = screen.getByDisplayValue('Synthetic private album');
    const archive = screen.getByText('Synthetic archive name');
    expect(name).toBeVisible();
    document.title = 'Synthetic private album - Immich';
    const privateMetadata = document.createElement('meta');
    privateMetadata.setAttribute('property', 'og:title');
    privateMetadata.content = 'Synthetic private album';
    document.head.append(privateMetadata);
    vi.mocked(isVaultMutationInProgress).mockReturnValue(true);
    eventManager.emit('VaultInvalidate');
    expect(document.title).toBe('Immich');
    expect(privateMetadata.content).toBe('');
    privateMetadata.remove();
    expect(name).not.toBeVisible();
    expect(archive).not.toBeVisible();
    expect(document.body.inert).toBe(true);
    expect(leaveVault).not.toHaveBeenCalled();
    const latePortal = document.createElement('div');
    latePortal.textContent = 'late metadata';
    latePortal.style.visibility = 'visible';
    document.body.append(latePortal);
    expect(latePortal).not.toBeVisible();
    expect(getComputedStyle(latePortal).visibility).toBe('hidden');
    latePortal.remove();
    void modal.close();
  });
  it('invalidates browser back/forward cached protected documents', () => {
    render(VaultGuard);
    const event = new Event('pageshow');
    Object.defineProperty(event, 'persisted', { value: true });
    dispatchEvent(event);
    expect(leaveVault).toHaveBeenCalledWith('/photos');
  });
});
