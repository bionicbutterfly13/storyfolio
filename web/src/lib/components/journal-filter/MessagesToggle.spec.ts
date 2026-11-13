// fork: messages toggle - the on/off button and that a toggle change reaches the requests (folders load as the probe).
import { getAssetsByOriginalPath, getUniqueOriginalPaths } from '@immich/sdk';
import { fireEvent, render } from '@testing-library/svelte';
import type { Component } from 'svelte';
import { init, register, waitLocale } from 'svelte-i18n';
import { JournalFilter, journalFilterManager } from '$lib/managers/journal-filter-manager.svelte';
import { foldersStore } from '$lib/stores/folders.svelte';
import { load as loadFolders } from '../../../routes/(user)/folders/[[photos=photos]]/[[assetId=id]]/+page';
import MessagesToggle from './MessagesToggle.svelte';

vi.mock('@immich/sdk', async () => {
  const sdk = await vi.importActual<typeof import('@immich/sdk')>('@immich/sdk');
  return { ...sdk, getAssetsByOriginalPath: vi.fn(), getUniqueOriginalPaths: vi.fn() };
});
vi.mock('$app/navigation', () => ({
  goto: vi.fn(),
  invalidate: vi.fn(),
  invalidateAll: vi.fn(),
  afterNavigate: vi.fn(),
  beforeNavigate: vi.fn(),
}));
vi.mock('$lib/utils/auth', () => ({ authenticate: vi.fn() }));

vi.setConfig({ testTimeout: 30_000 });

beforeAll(async () => {
  await init({ fallbackLocale: 'en-US' });
  register('en-US', () => import('$i18n/en.json'));
  await waitLocale('en-US');
});

beforeEach(() => {
  localStorage.clear();
  journalFilterManager.reload();
  foldersStore.clearCache();
  vi.mocked(getUniqueOriginalPaths).mockResolvedValue(['/photos']);
  vi.mocked(getAssetsByOriginalPath).mockResolvedValue([]);
});

afterEach(() => {
  journalFilterManager.filter = JournalFilter.All;
  journalFilterManager.showMessages = true;
  vi.clearAllMocks();
});

describe('MessagesToggle', () => {
  it('starts on; a click flips it, persists it and updates aria-pressed and the label', async () => {
    const sut = render(MessagesToggle as Component);
    const button = sut.getByTestId('messages-toggle');
    expect(button).toHaveAttribute('aria-pressed', 'true');
    expect(button).toHaveAttribute('aria-label', 'Hide messages');
    expect(button).toHaveAttribute('title', 'Hide messages');

    await fireEvent.click(button);
    expect(journalFilterManager.showMessages).toBe(false);
    expect(localStorage.getItem('journal-filter-messages')).toBe('false');
    expect(button).toHaveAttribute('aria-pressed', 'false');
    expect(button).toHaveAttribute('aria-label', 'Show messages');

    await fireEvent.click(button);
    expect(journalFilterManager.showMessages).toBe(true);
    expect(button).toHaveAttribute('aria-pressed', 'true');
  });

  it('in the viewer (blurOnSelect) a click drops focus so the arrow keys keep paging', async () => {
    const sut = render(MessagesToggle as Component, { blurOnSelect: true });
    const button = sut.getByTestId('messages-toggle');
    button.focus();
    await fireEvent.click(button);
    expect(document.activeElement).not.toBe(button);

    const plain = render(MessagesToggle as Component);
    const other = plain.getAllByTestId('messages-toggle').at(-1)!;
    other.focus();
    await fireEvent.click(other);
    expect(document.activeElement).toBe(other);
  });
});

describe('the toggle reaches the requests (folders)', () => {
  const run = () =>
    loadFolders({ url: new URL('http://localhost/folders?path=/photos'), depends: vi.fn() } as never) as Promise<{
      journalFilter: JournalFilter;
    }>;

  it('CRITICAL: (All, on) sends no journal key', async () => {
    await run();
    expect(vi.mocked(getAssetsByOriginalPath).mock.calls[0][0]).toEqual({ path: '/photos' });
  });

  it('messages off sends the combined wire value (and is a separate cache entry)', async () => {
    journalFilterManager.showMessages = false;
    const result = await run();
    expect(result.journalFilter).toBe(JournalFilter.AllNoMessages);
    expect(vi.mocked(getAssetsByOriginalPath).mock.calls[0][0]).toEqual({
      path: '/photos',
      journal: 'all-no-messages',
    });

    journalFilterManager.filter = JournalFilter.Only;
    await run();
    expect(vi.mocked(getAssetsByOriginalPath).mock.calls[1][0]).toEqual({ path: '/photos', journal: 'only' });

    journalFilterManager.showMessages = true;
    await run();
    expect(vi.mocked(getAssetsByOriginalPath).mock.calls[2][0]).toEqual({
      path: '/photos',
      journal: 'only-with-messages',
    });
  });
});
