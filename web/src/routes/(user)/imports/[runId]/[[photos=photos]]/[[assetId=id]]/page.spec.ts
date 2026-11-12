// fork: imports view
import type { ImportRunResponseDto } from '@immich/sdk';
import { render } from '@testing-library/svelte';
import { assetFactory } from '@test-data/factories/asset-factory';
import RunPage from './+page.svelte';

const { url } = await vi.hoisted(async () => {
  const { SvelteURL } = await import('svelte/reactivity');
  return { url: new SvelteURL('http://localhost/imports/run-1') };
});
vi.mock('$app/state', () => ({ page: { url, route: {}, params: {} } }));
vi.mock('$app/navigation', () => ({ afterNavigate: vi.fn(), beforeNavigate: vi.fn(), goto: vi.fn() }));
vi.mock('$lib/components/layouts/UserPageLayout.svelte', () => import('./__test__/WrapperMock.svelte'));
vi.mock(
  '$lib/components/shared-components/gallery-viewer/GalleryViewer.svelte',
  () => import('./__test__/GalleryMock.svelte'),
);

vi.setConfig({ testTimeout: 15_000 });

const created = assetFactory.build({ id: 'new-1' });
const created2 = assetFactory.build({ id: 'new-2' });
const replaced = assetFactory.build({ id: 'updated-1' });
const heldAsset = assetFactory.build({ id: 'held-1' });

const run: ImportRunResponseDto = {
  id: 'run-1',
  kind: 'journal' as ImportRunResponseDto['kind'],
  name: 'sample',
  title: 'Sample import (first import)',
  startedAt: '2030-01-02T03:12:53-05:00',
  finishedAt: '2030-01-02T03:25:41-05:00',
  status: 'ok',
  counts: { new: 2, updated: 1, held: 2, problems: 1 },
  held: [
    { name: 'IMG_5002', assetId: 'held-1', reason: 'owner held it' },
    { name: 'IMG_5005', assetId: null, reason: 'not imported (review/conflict)' },
  ],
  problems: ['IMG_5007: 0 active assets carry this file'],
  notes: [],
  assets: { new: [created, created2], updated: [replaced], held: [heldAsset] },
  missing: 0,
};

const mount = () => render(RunPage, { data: { run, meta: { title: run.title! } } } as never);

beforeEach(() => {
  url.search = '';
});

it('opens the first group with assets and shows exactly its assets', () => {
  const sut = mount();
  expect(sut.getAllByTestId('gallery-asset').map((node) => node.textContent)).toEqual(['new-1', 'new-2']);
  const tabs = sut.getAllByTestId('import-group-tab');
  expect(tabs.map((tab) => tab.dataset.group)).toEqual(['new', 'updated', 'held']);
  expect(tabs[0]).toHaveAttribute('aria-current', 'page');
  expect(tabs.map((tab) => tab.getAttribute('href'))).toEqual([
    '/imports/run-1?group=new',
    '/imports/run-1?group=updated',
    '/imports/run-1?group=held',
  ]);
  expect(sut.getByTestId('import-problems')).toHaveTextContent('IMG_5007: 0 active assets carry this file');
});

it('shows the updated-in-place group from the URL', () => {
  url.search = '?group=updated';
  const sut = mount();
  expect(sut.getAllByTestId('gallery-asset').map((node) => node.textContent)).toEqual(['updated-1']);
  expect(sut.queryByTestId('import-held-list')).toBeNull();
});

it('lists every held page by name, linking the ones that have a library asset', () => {
  url.search = '?group=held';
  const sut = mount();
  expect(sut.getAllByTestId('gallery-asset').map((node) => node.textContent)).toEqual(['held-1']);
  const list = sut.getByTestId('import-held-list');
  expect(list).toHaveTextContent('IMG_5002');
  expect(list).toHaveTextContent('IMG_5005');
  expect(list).toHaveTextContent('not imported (review/conflict)');
  expect(list.querySelector('a')).toHaveAttribute('href', '/photos/held-1');
});
