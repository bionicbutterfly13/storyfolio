import { AssetTypeEnum, AssetVisibility } from '@immich/sdk';
import { fireEvent, render, waitFor, within } from '@testing-library/svelte';
import { tick } from 'svelte';
import { getIntersectionObserverMock } from '$lib/__mocks__/intersection-observer.mock';
import { getResizeObserverMock } from '$lib/__mocks__/resize-observer.mock';
import { sdkMock } from '$lib/__mocks__/sdk.mock';
import { AssetMultiSelectManager } from '$lib/managers/asset-multi-select-manager.svelte';
import { assetViewerManager } from '$lib/managers/asset-viewer-manager.svelte';
import { eventManager } from '$lib/managers/event-manager.svelte';
import { toTimelineAsset } from '$lib/utils/timeline-util';
import { assetFactory, toResponseDto } from '@test-data/factories/asset-factory';
import Timeline from './Timeline.svelte';
import TimelineGalleryHarness from './__test__/TimelineGalleryHarness.svelte';

vi.mock('$lib/components/timeline/TimelineAssetViewer.svelte', () => import('./__test__/TimelineGalleryViewer.svelte'));

vi.mock('$lib/elements/HotModuleReload.svelte', () => ({ default: vi.fn() }));

vi.mock('$app/navigation', () => ({
  afterNavigate: vi.fn(),
  beforeNavigate: vi.fn(),
  goto: vi.fn(),
}));

const assets = Array.from({ length: 100 }, (_, index) =>
  assetFactory.build({
    id: `gallery-${index}`,
    type: AssetTypeEnum.Image,
    localDateTime: '2024-01-01T00:00:00Z',
    fileCreatedAt: new Date(Date.UTC(2024, 0, 1, 0, index)).toISOString(),
    visibility: AssetVisibility.Timeline,
  }),
);

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal('ResizeObserver', getResizeObserverMock());
  vi.stubGlobal('IntersectionObserver', getIntersectionObserverMock());
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(1000);
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockImplementation(function (this: HTMLElement) {
    return this.id === 'asset-grid' ? 600 : 300;
  });
  vi.spyOn(HTMLElement.prototype, 'scrollTo').mockImplementation(function (
    this: HTMLElement,
    options: ScrollToOptions | number,
    _y?: number,
  ) {
    this.scrollTop = typeof options === 'object' ? (options.top ?? 0) : 0;
    this.dispatchEvent(new Event('scroll'));
  });
  sdkMock.getTimeBuckets.mockResolvedValue([{ count: assets.length, timeBucket: '2024-01-01' }]);
  sdkMock.getTimeBucket.mockResolvedValue(toResponseDto(...[...assets].reverse().map(toTimelineAsset)));
  sdkMock.searchAssets.mockImplementation(
    async ({ metadataSearchDto }) =>
      ({
        assets: { items: metadataSearchDto.visibility === AssetVisibility.Timeline ? assets : [], nextPage: null },
      }) as never,
  );
});
afterEach(() => {
  vi.restoreAllMocks();
  globalThis.dispatchEvent(new KeyboardEvent('keyup'));
  assetViewerManager.showAssetViewer(false);
  assetViewerManager.gridScrollTarget = undefined;
});

const mount = (interaction = new AssetMultiSelectManager()) =>
  render(Timeline, {
    enableRouting: false,
    options: { albumId: 'album' },
    galleryAssets: assets,
    assetInteraction: interaction,
  });

it('renders one virtualized gallery without month headings or a calendar scrubber', async () => {
  const sut = mount();
  await waitFor(() => expect(sut.container.querySelectorAll('[data-asset]').length).toBeGreaterThan(0));
  expect(sut.container.querySelectorAll('[data-asset]').length).toBeLessThan(assets.length);
  expect(sut.container.querySelector('.timeline-month')).toBeNull();
  expect(sut.queryByRole('slider')).toBeNull();
  expect(sdkMock.getTimeBucket).not.toHaveBeenCalled();
});

it('uses the native selection state and reflects native album-removal events', async () => {
  const interaction = new AssetMultiSelectManager();
  const sut = mount(interaction);
  await waitFor(() => expect(sut.container.querySelector('[data-asset]')).not.toBeNull());
  const thumbnail = sut.container.querySelector('[data-asset]') as HTMLElement;
  const id = thumbnail.dataset.asset!;
  await fireEvent.mouseEnter(thumbnail);
  await fireEvent.click(within(thumbnail).getByRole('checkbox'));
  expect(interaction.hasSelectedAsset(id)).toBe(true);
  expect(thumbnail).toHaveAttribute('data-selected', 'true');
  eventManager.emit('AlbumRemoveAssets', { albumIds: ['album'], assetIds: [id] });
  await tick();
  expect(sut.container.querySelector(`[data-asset="${id}"]`)).toBeNull();
});

it('scrolls a distant deep-link target using the global geometry', async () => {
  assetViewerManager.gridScrollTarget = { at: assets[0].id };
  const sut = mount();
  await waitFor(() =>
    expect((sut.container.querySelector('#asset-grid') as HTMLElement).scrollTop).toBeGreaterThan(600),
  );
  await waitFor(() => expect(sut.container.querySelector(`[data-asset="${assets[0].id}"]`)).not.toBeNull());
});

it('loads the real galleryAlbumId prop through the read-only paginated source', async () => {
  const sut = render(Timeline, {
    enableRouting: false,
    options: { albumId: 'album' },
    galleryAlbumId: 'album',
    assetInteraction: new AssetMultiSelectManager(),
  });
  await waitFor(() => expect(sut.container.querySelectorAll('[data-asset]').length).toBeGreaterThan(0));
  expect(sdkMock.searchAssets).toHaveBeenCalledTimes(2);
  expect(sut.container.querySelector('.timeline-month')).toBeNull();
  expect(sdkMock.getTimeBucket).not.toHaveBeenCalled();
});

it('switches Calendar to Gallery and back after scrolling while retaining native selection', async () => {
  const interaction = new AssetMultiSelectManager();
  const common = { options: { albumId: 'album' }, assetInteraction: interaction };
  const sut = render(TimelineGalleryHarness, common);
  await waitFor(() => expect(sut.container.querySelector('[data-asset]')).not.toBeNull());
  const grid = sut.container.querySelector('#asset-grid') as HTMLElement;
  grid.scrollTop = 1200;
  await fireEvent.scroll(grid);
  const selected = toTimelineAsset(assets[50]);
  interaction.selectAsset(selected);
  assetViewerManager.gridScrollTarget = { at: selected.id };
  await sut.rerender({ ...common, galleryAlbumId: 'album' });
  await waitFor(() => expect(sdkMock.searchAssets).toHaveBeenCalledTimes(2));
  await waitFor(() => expect(sut.container.querySelector('.timeline-month')).toBeNull());
  await waitFor(() => expect(sut.container.querySelector(`[data-asset="${selected.id}"]`)).not.toBeNull());
  expect(interaction.hasSelectedAsset(selected.id)).toBe(true);
  await sut.rerender({ ...common, galleryAlbumId: undefined });
  await waitFor(() => expect(sut.container.querySelector('.timeline-month')).not.toBeNull());
  expect(interaction.hasSelectedAsset(selected.id)).toBe(true);
  expect(Number.isFinite(grid.scrollTop)).toBe(true);
});

it('restores the current viewer asset after a hidden grid loses its scroll offset', async () => {
  const sut = mount();
  await waitFor(() => expect(sut.container.querySelector('[data-asset]')).not.toBeNull());
  const grid = sut.container.querySelector('#asset-grid') as HTMLElement;
  grid.scrollTop = 0;
  assetViewerManager.gridScrollTarget = { at: assets[0].id };
  await sut.component.scrollAfterNavigate();
  await tick();
  expect(grid.scrollTop).toBeGreaterThan(600);
  expect(sut.container.querySelector(`[data-asset="${assets[0].id}"]`)).not.toBeNull();
});

it.each([true, false])(
  'recovers the real album gallery after viewer hides dimensions (immediate measurement: %s)',
  async (immediateMeasurement) => {
    const sut = render(TimelineGalleryHarness, {
      options: { albumId: 'album' },
      galleryAlbumId: 'album',
      assetInteraction: new AssetMultiSelectManager(),
    });
    await waitFor(() => expect(sut.container.querySelector('[data-asset]')).not.toBeNull());
    const grid = sut.container.querySelector('#asset-grid') as HTMLElement;
    const body = sut.container.querySelector('#virtual-timeline') as HTMLElement;
    grid.scrollTop = 500;
    await fireEvent.scroll(grid);
    assetViewerManager.setAsset(assets[0]);
    await tick();
    expect(grid.parentElement).toHaveStyle('display: none');
    sut.component.setViewport(0, 0);
    grid.scrollTop = 0;
    await tick();
    await fireEvent.click(within(document.body).getByRole('button', { name: 'Close gallery test viewer' }));
    expect(body).toHaveClass('invisible');
    vi.spyOn(grid, 'getBoundingClientRect').mockReturnValue({
      width: immediateMeasurement ? 1000 : 0,
      height: immediateMeasurement ? 600 : 0,
    } as DOMRect);
    await sut.component.restoreScroll();
    if (!immediateMeasurement) {
      sut.component.setViewport(1000, 600);
    }
    await waitFor(() => expect(body).not.toHaveClass('invisible'));
    await waitFor(() => expect(grid.scrollTop).toBeGreaterThan(600));
    expect(sut.container.querySelector(`[data-asset="${assets[0].id}"]`)).not.toBeNull();
    expect(sdkMock.searchAssets).toHaveBeenCalledTimes(2);
  },
);

it('measures the displayed album header before restoring a target while its height binding is still zero', async () => {
  const sut = render(TimelineGalleryHarness, {
    options: { albumId: 'album' },
    galleryAlbumId: 'album',
    assetInteraction: new AssetMultiSelectManager(),
  });
  await waitFor(() => expect(sut.container.querySelector('[data-asset]')).not.toBeNull());
  const grid = sut.container.querySelector('#asset-grid') as HTMLElement;
  const body = sut.container.querySelector('#virtual-timeline') as HTMLElement;
  const header = body.firstElementChild as HTMLElement;
  grid.scrollTop = 500;
  await fireEvent.scroll(grid);
  assetViewerManager.setAsset(assets[90]);
  await tick();
  sut.component.setViewport(0, 0);
  sut.component.setHeaderHeight(0);
  grid.scrollTop = 0;
  await tick();
  await fireEvent.click(within(document.body).getByRole('button', { name: 'Close gallery test viewer' }));
  vi.spyOn(grid, 'getBoundingClientRect').mockReturnValue({ width: 1000, height: 600 } as DOMRect);
  vi.spyOn(header, 'clientHeight', 'get').mockReturnValue(800);
  await sut.component.restoreScroll();
  await waitFor(() => expect(body).not.toHaveClass('invisible'));
  const target = sut.container.querySelector(`[data-asset="${assets[90].id}"]`)!.parentElement!;
  const targetTop = Number.parseFloat(target.style.top);
  const targetHeight = Number.parseFloat(target.style.height);
  expect(targetTop).toBeGreaterThanOrEqual(800);
  expect(targetTop - grid.scrollTop).toBeLessThan(600);
  expect(targetTop + targetHeight - grid.scrollTop).toBeGreaterThan(0);
  const restoredTop = grid.scrollTop;
  sut.component.setHeaderHeight(800);
  await tick();
  expect(grid.scrollTop).toBe(restoredTop);
});

it('renders videos first and Shift-selects across the video/photo boundary in visual order', async () => {
  const photoNew = { ...assets[99], id: 'photo-new' };
  const photoOld = { ...assets[0], id: 'photo-old' };
  const videoNew = { ...assets[99], id: 'video-new', type: AssetTypeEnum.Video };
  const videoOld = { ...assets[0], id: 'video-old', type: AssetTypeEnum.Video };
  const interaction = new AssetMultiSelectManager();
  const sut = render(Timeline, {
    enableRouting: false,
    options: { albumId: 'album' },
    galleryAssets: [photoNew, videoOld, photoOld, videoNew],
    assetInteraction: interaction,
  });
  await waitFor(() => expect(sut.container.querySelectorAll('[data-asset]')).toHaveLength(4));
  expect(
    [...sut.container.querySelectorAll<HTMLElement>('[data-asset]')].map((element) => element.dataset.asset),
  ).toEqual(['video-new', 'video-old', 'photo-new', 'photo-old']);
  const start = sut.container.querySelector('[data-asset="video-old"]') as HTMLElement;
  await fireEvent.mouseEnter(start);
  await fireEvent.click(within(start).getByRole('checkbox'));
  globalThis.dispatchEvent(new KeyboardEvent('keydown', { key: 'Shift', shiftKey: true }));
  const end = sut.container.querySelector('[data-asset="photo-old"]') as HTMLElement;
  await fireEvent.mouseEnter(end);
  await waitFor(() =>
    expect(interaction.candidates.map(({ id }) => id)).toEqual(['video-old', 'photo-new', 'photo-old']),
  );
  await fireEvent.click(within(end).getByRole('checkbox'));
  expect(interaction.assets.map(({ id }) => id)).toEqual(['video-old', 'photo-new', 'photo-old']);
});
