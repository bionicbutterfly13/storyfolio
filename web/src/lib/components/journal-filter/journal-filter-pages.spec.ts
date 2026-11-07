// fork: journal filter - the folder page and the switch itself.
import { getAssetsByOriginalPath, type AssetResponseDto } from '@immich/sdk';
import { fireEvent, render, waitFor, type RenderResult } from '@testing-library/svelte';
import { flushSync, type Component } from 'svelte';
import { init, register, waitLocale } from 'svelte-i18n';
import { browseOrderManager } from '$lib/managers/browse-order-manager.svelte';
import { JournalFilter, journalFilterManager } from '$lib/managers/journal-filter-manager.svelte';
import { TreeNode } from '$lib/utils/tree-utils';
import FoldersPage from '../../../routes/(user)/folders/[[photos=photos]]/[[assetId=id]]/+page.svelte';
import JournalFilterSwitch from './JournalFilterSwitch.svelte';

vi.mock('@immich/sdk', async () => {
  const sdk = await vi.importActual<typeof import('@immich/sdk')>('@immich/sdk');
  return { ...sdk, getAssetsByOriginalPath: vi.fn() };
});
vi.mock('$app/navigation', () => ({
  goto: vi.fn(),
  invalidateAll: vi.fn(),
  afterNavigate: vi.fn(),
  beforeNavigate: vi.fn(),
}));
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
  vi.mocked(getAssetsByOriginalPath).mockImplementation(({ journal }) =>
    Promise.resolve(folderAssets.filter(({ id }) => (journal === 'only' ? id === 'journal.jpg' : id === 'photo.jpg'))),
  );
});

afterEach(() => {
  journalFilterManager.filter = JournalFilter.All;
  vi.clearAllMocks();
});

describe('folders page', () => {
  const mount = () => {
    const tree = TreeNode.fromPaths(['/photos']).traverse('/photos');
    return render(FoldersPage as Component, { data: { meta: { title: 'Folders' }, tree, pathAssets: folderAssets } });
  };
  const shown = (sut: RenderResult<Component>) =>
    [...sut.getByTestId('gallery').querySelectorAll('li')].map((li) => li.textContent);

  it('CRITICAL: All shows the folder as today and makes no extra request', () => {
    const sut = mount();
    expect(shown(sut)).toEqual(['photo.jpg', 'journal.jpg']);
    expect(getAssetsByOriginalPath).not.toHaveBeenCalled();
  });

  it('Journals only / Photos only show the ids the server returns for the filter', async () => {
    journalFilterManager.filter = JournalFilter.Only;
    const sut = mount();
    await waitFor(() => expect(shown(sut)).toEqual(['journal.jpg']));
    expect(getAssetsByOriginalPath).toHaveBeenCalledWith({ path: '/photos', journal: 'only' });

    journalFilterManager.filter = JournalFilter.Exclude;
    flushSync();
    await waitFor(() => expect(shown(sut)).toEqual(['photo.jpg']));

    journalFilterManager.filter = JournalFilter.All;
    flushSync();
    expect(shown(sut)).toEqual(['photo.jpg', 'journal.jpg']);
  });
});

describe('JournalFilterSwitch', () => {
  it('shows the current choice and switches the global filter', async () => {
    const sut = render(JournalFilterSwitch);
    const button = (label: string) => sut.getByRole('button', { name: label });
    expect(button('All')).toHaveAttribute('aria-pressed', 'true');
    expect(button('Journals only')).toHaveAttribute('aria-pressed', 'false');

    await fireEvent.click(button('Journals only'));
    expect(journalFilterManager.filter).toBe(JournalFilter.Only);
    expect(localStorage.getItem('journal-filter')).toBe('only');
    expect(button('Journals only')).toHaveAttribute('aria-pressed', 'true');

    await fireEvent.click(button('Photos only'));
    expect(journalFilterManager.filter).toBe(JournalFilter.Exclude);
    await fireEvent.click(button('All'));
    expect(journalFilterManager.filter).toBe(JournalFilter.All);
  });
});
