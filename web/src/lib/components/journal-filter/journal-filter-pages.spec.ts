// fork: journal filter - the folder page (load + page) and the switch itself.
import { getAssetsByOriginalPath, getUniqueOriginalPaths, type AssetResponseDto } from '@immich/sdk';
import { fireEvent, render, type RenderResult } from '@testing-library/svelte';
import { flushSync, type Component } from 'svelte';
import { init, register, waitLocale } from 'svelte-i18n';
import { invalidate } from '$app/navigation';
import { browseOrderManager } from '$lib/managers/browse-order-manager.svelte';
import { JournalFilter, journalFilterManager } from '$lib/managers/journal-filter-manager.svelte';
import { foldersStore } from '$lib/stores/folders.svelte';
import { TreeNode } from '$lib/utils/tree-utils';
import { load as loadFolders } from '../../../routes/(user)/folders/[[photos=photos]]/[[assetId=id]]/+page';
import FoldersPage from '../../../routes/(user)/folders/[[photos=photos]]/[[assetId=id]]/+page.svelte';
import JournalFilterSwitch from './JournalFilterSwitch.svelte';
import { setLegacyJournalFilter } from './__test__/legacy-journal-filter';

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
vi.mock('$lib/components/layouts/UserPageLayout.svelte', () => import('../browse-order/__test__/LayoutMock.svelte'));
vi.mock(
  '$lib/components/shared-components/gallery-viewer/GalleryViewer.svelte',
  () => import('../browse-order/__test__/GalleryMock.svelte'),
);
vi.mock(
  '$lib/components/shared-components/tree/TreeBreadcrumbs.svelte',
  () => import('../browse-order/__test__/EmptyMock.svelte'),
);
vi.mock(
  '$lib/components/shared-components/tree/TreeItemThumbnails.svelte',
  () => import('../browse-order/__test__/EmptyMock.svelte'),
);

vi.setConfig({ testTimeout: 30_000 });

const folderAssets = [
  { id: 'photo.jpg', localDateTime: '2019-01-01T00:00:00.000Z' },
  { id: 'journal.jpg', localDateTime: '2020-01-01T00:00:00.000Z' },
] as AssetResponseDto[];

beforeAll(async () => {
  await init({ fallbackLocale: 'en-US' });
  register('en-US', () => import('$i18n/en.json'));
  await waitLocale('en-US');
});

beforeEach(() => {
  localStorage.clear();
  browseOrderManager.reload();
  journalFilterManager.reload();
  foldersStore.clearCache();
  vi.mocked(getUniqueOriginalPaths).mockResolvedValue(['/photos']);
  vi.mocked(getAssetsByOriginalPath).mockImplementation(({ journal }) =>
    Promise.resolve(
      folderAssets.filter(({ id }) =>
        journal === 'only' ? id === 'journal.jpg' : journal === 'exclude' ? id === 'photo.jpg' : true,
      ),
    ),
  );
});

afterEach(() => {
  setLegacyJournalFilter(JournalFilter.All);
  vi.clearAllMocks();
});

describe('folders load', () => {
  const run = async () => {
    const depends = vi.fn();
    const result = await loadFolders({ url: new URL('http://localhost/folders?path=/photos'), depends } as never);
    return { depends, result: result as unknown as { pathAssets: AssetResponseDto[]; journalFilter: JournalFilter } };
  };

  it("CRITICAL: All sends exactly today's request (path only)", async () => {
    const { depends, result } = await run();
    expect(depends).toHaveBeenCalledWith('app:journal-filter');
    expect(getAssetsByOriginalPath).toHaveBeenCalledOnce();
    expect(vi.mocked(getAssetsByOriginalPath).mock.calls[0][0]).toEqual({ path: '/photos' });
    expect(result.pathAssets.map(({ id }) => id)).toEqual(['photo.jpg', 'journal.jpg']);
  });

  it('Journals only / Photos only load the filtered folder in one request each (cached per filter)', async () => {
    setLegacyJournalFilter(JournalFilter.Only);
    const journalsOnly = await run();
    expect(journalsOnly.result.pathAssets.map(({ id }) => id)).toEqual(['journal.jpg']);
    expect(vi.mocked(getAssetsByOriginalPath).mock.calls[0][0]).toEqual({ path: '/photos', journal: 'only' });

    setLegacyJournalFilter(JournalFilter.Exclude);
    const photosOnly = await run();
    expect(photosOnly.result.pathAssets.map(({ id }) => id)).toEqual(['photo.jpg']);
    setLegacyJournalFilter(JournalFilter.Only);
    await run();
    expect(getAssetsByOriginalPath).toHaveBeenCalledTimes(2);
  });
});

describe('folders page', () => {
  const mount = (pathAssets: AssetResponseDto[], journalFilter: JournalFilter) => {
    const tree = TreeNode.fromPaths(['/photos']).traverse('/photos');
    return render(FoldersPage as Component, {
      data: { meta: { title: 'Folders' }, tree, pathAssets, journalFilter },
    });
  };
  const shown = (sut: RenderResult<Component>) =>
    [...sut.getByTestId('gallery').querySelectorAll('li')].map((li) => li.textContent);

  it('CRITICAL: All shows the loaded folder and requests nothing more', () => {
    const sut = mount(folderAssets, JournalFilter.All);
    expect(shown(sut)).toEqual(['photo.jpg', 'journal.jpg']);
    expect(getAssetsByOriginalPath).not.toHaveBeenCalled();
    expect(invalidate).not.toHaveBeenCalled();
  });

  it('a switch change re-runs the load once and keeps the current list meanwhile (no empty flash)', () => {
    const sut = mount(folderAssets, JournalFilter.All);
    setLegacyJournalFilter(JournalFilter.Only);
    flushSync();
    expect(invalidate).toHaveBeenCalledExactlyOnceWith('app:journal-filter');
    expect(getAssetsByOriginalPath).not.toHaveBeenCalled(); // the page itself sends no request
    expect(shown(sut)).toEqual(['photo.jpg', 'journal.jpg']);
  });
});

describe('JournalFilterSwitch', () => {
  const radio = (sut: RenderResult<Component>, label: string) => sut.getByRole('radio', { name: label });

  it('is a radio group with one tab stop that switches the global filter', async () => {
    const sut = render(JournalFilterSwitch as Component);
    expect(sut.getByRole('radiogroup', { name: 'Journal filter' })).toBeTruthy();
    expect(radio(sut, 'All')).toHaveAttribute('aria-checked', 'true');
    expect(radio(sut, 'All')).toHaveAttribute('tabindex', '0');
    expect(radio(sut, 'Journals only')).toHaveAttribute('aria-checked', 'false');
    expect(radio(sut, 'Journals only')).toHaveAttribute('tabindex', '-1');

    await fireEvent.click(radio(sut, 'Journals only'));
    expect(journalFilterManager.filter).toBe(JournalFilter.Only);
    expect(localStorage.getItem('journal-filter')).toBe('only');
    expect(radio(sut, 'Journals only')).toHaveAttribute('aria-checked', 'true');
    expect(radio(sut, 'Journals only')).toHaveAttribute('tabindex', '0');
    expect(radio(sut, 'All')).toHaveAttribute('tabindex', '-1');

    await fireEvent.click(radio(sut, 'Photos only'));
    expect(journalFilterManager.filter).toBe(JournalFilter.Exclude);
    await fireEvent.click(radio(sut, 'All'));
    expect(journalFilterManager.filter).toBe(JournalFilter.All);
  });

  it('arrow keys / Home / End move the choice and the focus, and do not reach the page', async () => {
    const sut = render(JournalFilterSwitch as Component);
    const outside = vi.fn();
    document.addEventListener('keydown', outside);
    try {
      radio(sut, 'All').focus();
      await fireEvent.keyDown(radio(sut, 'All'), { key: 'ArrowRight' });
      expect(journalFilterManager.filter).toBe(JournalFilter.Only);
      expect(document.activeElement).toBe(radio(sut, 'Journals only'));
      await fireEvent.keyDown(radio(sut, 'Journals only'), { key: 'ArrowRight' });
      expect(journalFilterManager.filter).toBe(JournalFilter.Exclude);
      await fireEvent.keyDown(radio(sut, 'Photos only'), { key: 'ArrowRight' });
      expect(journalFilterManager.filter).toBe(JournalFilter.All);
      await fireEvent.keyDown(radio(sut, 'All'), { key: 'ArrowLeft' });
      expect(journalFilterManager.filter).toBe(JournalFilter.Exclude);
      await fireEvent.keyDown(radio(sut, 'Photos only'), { key: 'Home' });
      expect(journalFilterManager.filter).toBe(JournalFilter.All);
      await fireEvent.keyDown(radio(sut, 'All'), { key: 'End' });
      expect(journalFilterManager.filter).toBe(JournalFilter.Exclude);
      expect(outside).not.toHaveBeenCalled();
      await fireEvent.keyDown(radio(sut, 'Photos only'), { key: 'a' });
      expect(outside).toHaveBeenCalledOnce();
    } finally {
      document.removeEventListener('keydown', outside);
    }
  });

  it('in the viewer (blurOnSelect) a click drops focus so ← → keep paging', async () => {
    const sut = render(JournalFilterSwitch as Component, { blurOnSelect: true });
    radio(sut, 'Journals only').focus();
    await fireEvent.click(radio(sut, 'Journals only'));
    expect(journalFilterManager.filter).toBe(JournalFilter.Only);
    expect(document.activeElement).not.toBe(radio(sut, 'Journals only'));

    const plain = render(JournalFilterSwitch as Component);
    const exclude = plain.getAllByRole('radio').at(-1)!;
    exclude.focus();
    await fireEvent.click(exclude);
    expect(document.activeElement).toBe(exclude);
  });
});
