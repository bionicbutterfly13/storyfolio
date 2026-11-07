// fork: browse order — each browse page passes the shared order (default oldest first) and offers the toggle.
import { AssetOrder, type AssetResponseDto } from '@immich/sdk';
import { fireEvent, render, type RenderResult } from '@testing-library/svelte';
import { flushSync, type Component } from 'svelte';
import { browseOrderManager } from '$lib/managers/browse-order-manager.svelte';
import { TreeNode } from '$lib/utils/tree-utils';
import { personFactory } from '@test-data/factories/person-factory';
import ArchivePage from '../../../routes/(user)/archive/[[photos=photos]]/[[assetId=id]]/+page.svelte';
import FavoritesPage from '../../../routes/(user)/favorites/[[photos=photos]]/[[assetId=id]]/+page.svelte';
import FoldersPage from '../../../routes/(user)/folders/[[photos=photos]]/[[assetId=id]]/+page.svelte';
import PersonPage from '../../../routes/(user)/people/[personId]/[[photos=photos]]/[[assetId=id]]/+page.svelte';
import TagsPage from '../../../routes/(user)/tags/[[photos=photos]]/[[assetId=id]]/+page.svelte';

vi.mock('$app/navigation', () => ({
  goto: vi.fn(),
  invalidateAll: vi.fn(),
  afterNavigate: vi.fn(),
  beforeNavigate: vi.fn(),
}));
vi.mock('$app/stores', async () => {
  const { readable } = await import('svelte/store');
  return {
    page: readable({ url: new URL('http://localhost/people/p'), params: {}, route: { id: null } }),
    navigating: readable(null),
  };
});
vi.mock('$lib/components/layouts/UserPageLayout.svelte', () => import('./__test__/LayoutMock.svelte'));
vi.mock('$lib/components/shared-components/ControlAppBar.svelte', () => import('./__test__/LayoutMock.svelte'));
vi.mock('$lib/components/timeline/Timeline.svelte', () => import('./__test__/TimelineMock.svelte'));
vi.mock(
  '$lib/components/shared-components/gallery-viewer/GalleryViewer.svelte',
  () => import('./__test__/GalleryMock.svelte'),
);
vi.mock('$lib/components/shared-components/tree/TreeBreadcrumbs.svelte', () => import('./__test__/EmptyMock.svelte'));
vi.mock(
  '$lib/components/shared-components/tree/TreeItemThumbnails.svelte',
  () => import('./__test__/EmptyMock.svelte'),
);

// Native UI mounting can exceed Vitest's default timeout on the external development volume.
vi.setConfig({ testTimeout: 30_000 });

const folderAssets = [
  { id: 'a.jpg', localDateTime: '2021-01-01T00:00:00.000Z' },
  { id: 'b.jpg', localDateTime: '2019-01-01T00:00:00.000Z' },
  { id: 'c.jpg', localDateTime: '2020-01-01T00:00:00.000Z' },
] as AssetResponseDto[];

const meta = { title: 'Page' };
const pages: Array<[string, () => RenderResult<Component>]> = [
  ['favorites', () => render(FavoritesPage as Component, { data: { meta } })],
  ['archive', () => render(ArchivePage as Component, { data: { meta } })],
  [
    'tags',
    () =>
      render(TagsPage as Component, {
        data: { meta, path: 'trip', tags: [{ id: 'tag-1', value: 'trip', name: 'trip' }] },
      }),
  ],
  [
    'person',
    () =>
      render(PersonPage as Component, {
        data: { meta, person: personFactory.build({ id: 'person-1' }), statistics: { assets: 3 } },
      }),
  ],
];

const timelineOrder = (sut: RenderResult<Component>) => sut.getByTestId('timeline').dataset.order;

beforeEach(() => {
  localStorage.clear();
  browseOrderManager.reload();
});

describe.each(pages)('%s page', (_, mount) => {
  it('passes oldest first to the timeline by default', () => {
    const sut = mount();
    expect(timelineOrder(sut)).toBe(AssetOrder.Asc);
  });

  it("passes newest first (today's order) when chosen", () => {
    browseOrderManager.order = AssetOrder.Desc;
    const sut = mount();
    expect(timelineOrder(sut)).toBe(AssetOrder.Desc);
  });

  it('honours a persisted choice', () => {
    localStorage.setItem('browse-asset-order', AssetOrder.Desc);
    browseOrderManager.reload();
    expect(timelineOrder(mount())).toBe(AssetOrder.Desc);
  });

  it('toggle switches the timeline order both ways', async () => {
    const sut = mount();
    await fireEvent.click(sut.getByTestId('browse-order-toggle'));
    flushSync();
    expect(timelineOrder(sut)).toBe(AssetOrder.Desc);
    await fireEvent.click(sut.getByTestId('browse-order-toggle'));
    flushSync();
    expect(timelineOrder(sut)).toBe(AssetOrder.Asc);
  });
});

describe('folders page', () => {
  const mount = () => {
    const tree = TreeNode.fromPaths(['/photos']).traverse('/photos');
    return render(FoldersPage as Component, { data: { meta, tree, pathAssets: folderAssets } });
  };
  const shown = (sut: RenderResult<Component>) =>
    [...sut.getByTestId('gallery').querySelectorAll('li')].map((li) => li.textContent);

  it('shows assets oldest first by default', () => {
    expect(shown(mount())).toEqual(['b.jpg', 'c.jpg', 'a.jpg']);
  });

  it("keeps today's server order when newest first is chosen, and the toggle switches back", async () => {
    browseOrderManager.order = AssetOrder.Desc;
    const sut = mount();
    expect(shown(sut)).toEqual(['a.jpg', 'b.jpg', 'c.jpg']);
    await fireEvent.click(sut.getByTestId('browse-order-toggle'));
    flushSync();
    expect(shown(sut)).toEqual(['b.jpg', 'c.jpg', 'a.jpg']);
  });
});
