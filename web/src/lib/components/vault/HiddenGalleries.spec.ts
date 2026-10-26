import '@testing-library/jest-dom';
import { fireEvent, render, waitFor } from '@testing-library/svelte';
import { init, register, waitLocale } from 'svelte-i18n';
import { clearVault, vaultStatus } from '$lib/services/vault.service';
import { albumFactory } from '@test-data/factories/album-factory';
import HiddenGalleries from './HiddenGalleries.svelte';
import HideGallery from './HideGallery.svelte';

const locked = { configured: true, unlocked: false, expiresAt: null };
describe('hidden gallery gate', () => {
  const fetchMock = vi.fn();
  beforeAll(async () => {
    await init({ fallbackLocale: 'en-US' });
    register('en-US', () => import('$i18n/en.json'));
    await waitLocale('en-US');
  });
  beforeEach(() => {
    clearVault();
    vi.stubGlobal('fetch', fetchMock);
    fetchMock.mockReset().mockImplementation(() => Response.json(locked));
  });
  afterEach(() => vi.unstubAllGlobals());
  it('requests status only while locked, with no tile, cover, or count', async () => {
    const screen = render(HiddenGalleries);
    await screen.findByText(
      'Enter your separate hidden galleries PIN. Access locks after 30 seconds without input and whenever you leave or reload the app.',
    );
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual(['/api/vault']);
    expect(screen.queryByTestId('album-card')).not.toBeInTheDocument();
    expect(screen.container.querySelector('img')).toBeNull();
  });
  it.each([false, true])('renders a valid literal six-digit PIN pattern when configured=%s', async (configured) => {
    fetchMock.mockImplementation(() => Response.json({ ...locked, configured }));
    const screen = render(HiddenGalleries);
    await screen.findByText(configured ? 'Unlock hidden galleries' : 'Create separate PIN');
    const pins = screen.container.querySelectorAll<HTMLInputElement>('input[inputmode="numeric"]');
    expect(pins).toHaveLength(configured ? 1 : 2);
    for (const input of pins) {
      expect(input.pattern).toBe('[0-9]{6}');
      await fireEvent.input(input, { target: { value: '123456' } });
      expect(input.checkValidity()).toBe(true);
      await fireEvent.input(input, { target: { value: '12345' } });
      expect(input.checkValidity()).toBe(false);
      await fireEvent.input(input, { target: { value: '12345a' } });
      expect(input.checkValidity()).toBe(false);
    }
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual(['/api/vault']);
  });
  it('clears synthetic credentials promptly and never persists them', async () => {
    fetchMock.mockImplementation((url) =>
      Response.json(url === '/api/vault' ? { ...locked, configured: false } : locked),
    );
    const local = vi.spyOn(Storage.prototype, 'setItem');
    const screen = render(HiddenGalleries);
    await screen.findByText('Create separate PIN');
    await fireEvent.input(screen.getByLabelText('New six-digit hidden galleries PIN'), { target: { value: '123456' } });
    await fireEvent.input(screen.getByLabelText('Confirm new PIN'), { target: { value: '123456' } });
    await fireEvent.input(screen.getByLabelText('Account password'), { target: { value: 'synthetic-proof' } });
    fetchMock.mockImplementation(() => new Promise(() => {}));
    await fireEvent.submit(screen.container.querySelector('form')!);
    await waitFor(() => expect(screen.getByLabelText('Account password')).toHaveValue(''));
    expect(screen.getByLabelText('New six-digit hidden galleries PIN')).toHaveValue('');
    expect(local).not.toHaveBeenCalled();
    local.mockRestore();
  });

  it('shows individual album tiles only after unlock, clears them on invalidation, and preserves album routes', async () => {
    const status = { configured: true, unlocked: true, expiresAt: new Date(Date.now() + 60_000).toISOString() };
    const album = albumFactory.build({ id: 'synthetic-album', albumName: 'Synthetic gallery', assetCount: 3 });
    fetchMock.mockImplementation((url) => Response.json(url === '/api/vault' ? status : [album]));
    const screen = render(HiddenGalleries);
    await screen.findByText('Synthetic gallery');
    expect(screen.getByTestId('album-details')).toHaveTextContent('3 items');
    expect(screen.getByText('Synthetic gallery').closest('a')).toHaveAttribute('href', '/albums/synthetic-album');
    clearVault();
    await waitFor(() => expect(screen.queryByText('Synthetic gallery')).not.toBeInTheDocument());
    expect(screen.container.querySelector('img')).toBeNull();
  });
  it('uses the single-album unhide endpoint only while unlocked', async () => {
    const status = { configured: true, unlocked: true, expiresAt: new Date(Date.now() + 60_000).toISOString() };
    const album = albumFactory.build({ id: 'synthetic-album', albumName: 'Synthetic gallery' });
    fetchMock.mockImplementation((url, options) => {
      if (options.method === 'DELETE') {
        return new Response('{}', { status: 500 });
      }
      return Response.json(url === '/api/vault' ? status : [album]);
    });
    const screen = render(HiddenGalleries);
    await fireEvent.click(await screen.findByText('Unhide gallery'));
    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith(
        '/api/vault/albums/synthetic-album',
        expect.objectContaining({ method: 'DELETE' }),
      ),
    );
    await waitFor(() => expect(screen.queryByText('Synthetic gallery')).not.toBeInTheDocument());
  });
  it('fetches no hidden metadata in an unconfirmed-lock retry page, even with a still-active server grant', async () => {
    const status = { configured: true, unlocked: true, expiresAt: new Date(Date.now() + 60_000).toISOString() };
    history.replaceState({}, '', '/hidden-galleries?lock=failed');
    fetchMock.mockImplementation(() => Response.json(status));
    const screen = render(HiddenGalleries);
    await screen.findByText(/The server could not confirm the lock/);
    await screen.findByText('Lock hidden galleries');
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual(['/api/vault']);
    expect(screen.queryByTestId('album-card')).not.toBeInTheDocument();
    history.replaceState({}, '', '/');
  });
  it('shows the shared-link and overlapping protection warning before hiding', async () => {
    vaultStatus.set({ configured: true, unlocked: true, expiresAt: new Date(Date.now() + 60_000).toISOString() });
    const screen = render(HideGallery, { albumId: 'synthetic-album' });
    await fireEvent.click(screen.getByText('Hide gallery'));
    expect(screen.getByText(/shared links, and to other viewers/)).toBeInTheDocument();
    expect(screen.getByText(/another hidden gallery remains protected/)).toBeInTheDocument();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
