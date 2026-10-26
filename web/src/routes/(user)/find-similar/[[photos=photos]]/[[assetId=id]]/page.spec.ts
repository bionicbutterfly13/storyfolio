import { getAlbumInfo, searchSimilar } from '@immich/sdk';
import { fireEvent, render, waitFor } from '@testing-library/svelte';
import { assetMultiSelectManager } from '$lib/managers/asset-multi-select-manager.svelte';
import { eventManager } from '$lib/managers/event-manager.svelte';
import { addAssetsToAlbums } from '$lib/services/album.service';
import { getAssetBulkActions } from '$lib/services/asset.service';
import { toTimelineAsset } from '$lib/utils/timeline-util';
import { assetFactory } from '@test-data/factories/asset-factory';
import SimilarPage from './+page.svelte';

const { url, openAlbumPicker } = await vi.hoisted(async () => {
  const { SvelteURL } = await import('svelte/reactivity');
  return { url: new SvelteURL('http://localhost/find-similar?albumId=source'), openAlbumPicker: vi.fn() };
});
vi.mock('$app/state', () => ({ page: { url, route: {}, params: {} } }));
vi.mock('$lib/components/layouts/UserPageLayout.svelte', () => import('./__test__/WrapperMock.svelte'));
vi.mock('$lib/components/timeline/AssetSelectControlBar.svelte', () => import('./__test__/WrapperMock.svelte'));
vi.mock(
  '$lib/components/shared-components/gallery-viewer/GalleryViewer.svelte',
  () => import('./__test__/GalleryMock.svelte'),
);
vi.mock('$lib/services/album.service', () => ({ addAssetsToAlbums: vi.fn().mockResolvedValue(true) }));
vi.mock('$lib/services/asset.service', () => ({ getAssetBulkActions: vi.fn() }));
vi.mock('@immich/sdk', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@immich/sdk')>()),
  searchSimilar: vi.fn(),
  getAlbumInfo: vi.fn(),
}));

// Native UI mounting can exceed Vitest's default timeout on the external development volume.
vi.setConfig({ testTimeout: 15_000 });

const first = assetFactory.build({ id: 'first-result' });
const second = assetFactory.build({ id: 'second-result' });
const result = (assets = [first, second]) => ({
  items: assets.map((asset) => ({ asset, score: 0.9 })),
  referencesUsed: 1,
  referenceCount: 1,
  missingEmbeddingCount: 0,
});
const mount = () => render(SimilarPage, { data: { meta: { title: 'Similar' } } });

beforeEach(() => {
  vi.clearAllMocks();
  assetMultiSelectManager.clear();
  url.search = '?albumId=source';
  vi.mocked(searchSimilar).mockResolvedValue(result());
  vi.mocked(getAlbumInfo).mockResolvedValue({ id: 'source', albumName: 'Source album' } as never);
  vi.mocked(getAssetBulkActions).mockImplementation(
    () =>
      ({
        AddToAlbum: {
          title: 'Add selected to album',
          onAction: () => openAlbumPicker(assetMultiSelectManager.assets.map(({ id }) => id)),
        },
      }) as never,
  );
});

it('enables persistent checkboxes and sends only the selected IDs to the album picker and source action', async () => {
  const sut = mount();
  await fireEvent.click(await sut.findByText(first.id));
  expect(sut.getByTestId('results')).toHaveAttribute('data-checkboxes', 'true');
  await fireEvent.click(sut.getByRole('button', { name: 'Add selected to album' }));
  expect(openAlbumPicker).toHaveBeenCalledExactlyOnceWith([first.id]);
  await fireEvent.click(sut.getByRole('button', { name: /find_similar_add_to_album/ }));
  expect(addAssetsToAlbums).toHaveBeenCalledExactlyOnceWith(['source'], [first.id], { notify: true });
});

it('keeps rank and selection after album notifications, including partial additions', async () => {
  const sut = mount();
  await fireEvent.click(await sut.findByText(second.id));
  eventManager.emit('AlbumAddAssets', { assetIds: [second.id], albumIds: ['source'] });
  expect([...sut.getByTestId('results').querySelectorAll('button')].map((button) => button.textContent)).toEqual([
    first.id,
    second.id,
  ]);
  expect(assetMultiSelectManager.assets.map(({ id }) => id)).toEqual([second.id]);
});

it('clears selection immediately when the reference changes and ignores older search responses', async () => {
  const sut = mount();
  await fireEvent.click(await sut.findByText(first.id));
  let finishOld!: (value: ReturnType<typeof result>) => void;
  vi.mocked(searchSimilar).mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finishOld = resolve;
      }),
  );
  url.searchParams.set('albumId', 'older');
  await waitFor(() => expect(searchSimilar).toHaveBeenCalledTimes(2));
  expect(assetMultiSelectManager.assets).toEqual([]);
  url.searchParams.set('albumId', 'newer');
  await waitFor(() => expect(searchSimilar).toHaveBeenCalledTimes(3));
  await sut.findByText(second.id);
  finishOld(result([assetFactory.build({ id: 'stale-result' })]));
  await waitFor(() => expect(sut.queryByText('stale-result')).toBeNull());
  expect(sut.getByText(second.id)).toBeInTheDocument();
});

it('clears stale selection when the reference is lost and on unmount', async () => {
  const sut = mount();
  await fireEvent.click(await sut.findByText(first.id));
  url.search = '';
  await sut.findByText('find_similar_reference_lost');
  expect(assetMultiSelectManager.assets).toEqual([]);
  assetMultiSelectManager.selectAsset(toTimelineAsset(second));
  sut.unmount();
  expect(assetMultiSelectManager.assets).toEqual([]);
});
