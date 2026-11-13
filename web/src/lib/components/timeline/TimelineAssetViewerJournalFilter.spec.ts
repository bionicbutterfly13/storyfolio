// fork: journal filter - the timeline viewer's arrows step through the filtered timeline; switching the filter keeps
// the viewer on the current asset, and the next arrow press goes to the nearest asset the filter shows.
import { AssetOrder, AssetTypeEnum, getTimeBucket, getTimeBuckets, type AssetResponseDto } from '@immich/sdk';
import { fireEvent, waitFor } from '@testing-library/svelte';
import { getAnimateMock } from '$lib/__mocks__/animate.mock';
import { getResizeObserverMock } from '$lib/__mocks__/resize-observer.mock';
import { setLegacyJournalFilter } from '$lib/components/journal-filter/__test__/legacy-journal-filter';
import { assetCacheManager } from '$lib/managers/AssetCacheManager.svelte';
import { assetViewerManager } from '$lib/managers/asset-viewer-manager.svelte';
import { authManager } from '$lib/managers/auth-manager.svelte';
import { JournalFilter, journalFilterManager } from '$lib/managers/journal-filter-manager.svelte';
import { TimelineManager } from '$lib/managers/timeline-manager/timeline-manager.svelte';
import { viewerArrowModeManager } from '$lib/managers/viewer-arrow-mode-manager.svelte';
import { navigate } from '$lib/utils/navigation';
import { toTimelineAsset } from '$lib/utils/timeline-util';
import { renderWithTooltips } from '$tests/helpers';
import { assetFactory, toResponseDto } from '@test-data/factories/asset-factory';
import { preferencesFactory } from '@test-data/factories/preferences-factory';
import { userAdminFactory } from '@test-data/factories/user-factory';
import TimelineAssetViewer from './TimelineAssetViewer.svelte';

vi.mock('$lib/managers/feature-flags-manager.svelte', () => ({
  featureFlagsManager: {
    init: vi.fn(),
    loadFeatureFlags: vi.fn(),
    value: { smartSearch: true, trash: true },
  } as never,
}));
vi.mock('$lib/stores/ocr.svelte', () => ({
  ocrManager: { clear: vi.fn(), getAssetOcr: vi.fn(), hasOcrData: false, showOverlay: false },
}));
vi.mock('$lib/stores/face.svelte', () => ({
  faceManager: { clear: vi.fn(), getAssetFaces: vi.fn(), data: [] },
}));
vi.mock('$lib/utils/navigation', async () => {
  const actual = await vi.importActual<typeof import('$lib/utils/navigation')>('$lib/utils/navigation');
  return { ...actual, navigate: vi.fn() };
});
vi.mock('@immich/sdk', async () => {
  const sdk = await vi.importActual<typeof import('@immich/sdk')>('@immich/sdk');
  return {
    ...sdk,
    getSequenceNeighbours: vi.fn().mockResolvedValue({}),
    getTimeBuckets: vi.fn(),
    getTimeBucket: vi.fn(),
  };
});

vi.setConfig({ testTimeout: 90_000 });

describe('TimelineAssetViewer journal filter (fork)', () => {
  const ownerId = '00000000-0000-4000-8000-000000000001';
  const at = (name: string, day: number) => {
    const iso = `2024-01-${String(day).padStart(2, '0')}T10:00:00.000Z`;
    const value = name.startsWith('j') ? 'Journal' : 'Travel';
    return assetFactory.build({
      // as getAssetInfo returns them: the owner's tags
      tags: [{ id: `tag-${value}`, name: value, value, createdAt: iso, updatedAt: iso }],
      id: `00000000-0000-4000-8000-0000000000${String(day).padStart(2, '0')}`,
      originalFileName: `${name}.jpg`,
      type: AssetTypeEnum.Image,
      livePhotoVideoId: null,
      hasMetadata: false,
      stack: null,
      isTrashed: false,
      ownerId,
      localDateTime: iso,
      fileCreatedAt: iso,
    });
  };
  // in date order; journals are j1, j2, j3
  const p1 = at('p1', 3);
  const j1 = at('j1', 5);
  const p2 = at('p2', 10);
  const p3 = at('p3', 15);
  const j2 = at('j2', 20);
  const j3 = at('j3', 22);
  const p4 = at('p4', 25);
  const everything = [p1, j1, p2, p3, j2, j3, p4];
  const journals = new Set([j1.id, j2.id, j3.id]);
  const byId = new Map<string, AssetResponseDto>(everything.map((asset) => [asset.id, asset]));

  /** the server: newest first (main timeline), filtered by `journal` */
  const serve = () => {
    const filtered = (journal?: string) =>
      everything.filter(({ id }) =>
        journal === 'only' ? journals.has(id) : journal === 'exclude' ? !journals.has(id) : true,
      );
    vi.mocked(getTimeBuckets).mockImplementation(({ journal }) =>
      Promise.resolve([{ count: filtered(journal).length, timeBucket: '2024-01-01T00:00:00.000Z' }]),
    );
    vi.mocked(getTimeBucket).mockImplementation(({ journal }) =>
      Promise.resolve(toResponseDto(...[...filtered(journal)].reverse().map((asset) => toTimelineAsset(asset)))),
    );
  };

  const followNavigation = () =>
    vi.mocked(navigate).mockImplementation(({ assetId }: { assetId?: string | null }) => {
      const asset = assetId ? byId.get(assetId) : undefined;
      if (asset) {
        assetViewerManager.setAsset(asset);
      }
      return Promise.resolve();
    });

  const press = async (key: string, expected: AssetResponseDto) => {
    vi.mocked(navigate).mockClear();
    await fireEvent.keyDown(document, { key });
    await waitFor(() => expect(navigate).toHaveBeenCalledWith({ targetRoute: 'current', assetId: expected.id }));
    expect(navigate).toHaveBeenCalledOnce();
  };

  /** what the Timeline component does on a switch: reload the manager with the filtered options */
  const timelineFor = async () => {
    const timelineManager = new TimelineManager();
    const reload = async () => {
      await timelineManager.updateOptions(journalFilterManager.apply({ order: AssetOrder.Desc }));
      await timelineManager.updateViewport({ width: 1588, height: 1000 });
      await timelineManager.loadTimelineMonth({ year: 2024, month: 1 });
    };
    await reload();
    return { timelineManager, reload };
  };

  /** press, then wait until the viewer loaded the new position's neighbours (it fetches `settleOn`) */
  const step = async (key: string, expected: AssetResponseDto, settleOn?: AssetResponseDto) => {
    const mark = vi.mocked(assetCacheManager.getAsset).mock.calls.length;
    await press(key, expected);
    if (settleOn) {
      await waitFor(() =>
        expect(
          vi
            .mocked(assetCacheManager.getAsset)
            .mock.calls.slice(mark)
            .some(([{ id }]) => id === settleOn.id),
        ).toBe(true),
      );
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  };

  /** the viewer has reloaded its neighbours after the switch once it fetched `asset` (only a neighbour under the new filter) */
  const waitForNeighbour = async (asset: AssetResponseDto) => {
    await waitFor(() =>
      expect(assetCacheManager.getAsset).toHaveBeenCalledWith(expect.objectContaining({ id: asset.id })),
    );
    await new Promise((resolve) => setTimeout(resolve, 50));
  };

  const open = async (timelineManager: TimelineManager, asset: AssetResponseDto) => {
    assetViewerManager.setAsset(asset);
    const result = renderWithTooltips(TimelineAssetViewer, { timelineManager, invisible: false });
    await waitFor(() => expect(result.getByLabelText('view_next_asset')).toBeTruthy(), { timeout: 30_000 });
    return result;
  };

  beforeAll(() => {
    Element.prototype.animate = getAnimateMock();
    vi.stubGlobal('ResizeObserver', getResizeObserverMock());
  });

  beforeEach(() => {
    localStorage.clear();
    viewerArrowModeManager.reload();
    journalFilterManager.reload();
    authManager.setUser(userAdminFactory.build({ id: ownerId }));
    authManager.setPreferences(preferencesFactory.build({ cast: { gCastEnabled: false } }));
    vi.spyOn(assetCacheManager, 'getAsset').mockImplementation(({ id }) => Promise.resolve(byId.get(id)!));
    serve();
    followNavigation();
  });

  afterEach(() => {
    setLegacyJournalFilter(JournalFilter.All);
    authManager.reset();
    vi.clearAllMocks();
    vi.mocked(navigate).mockReset();
  });

  it('All: the arrows go through every asset by date (unchanged)', async () => {
    const { timelineManager } = await timelineFor();
    await open(timelineManager, p2);
    await waitForNeighbour(p3);
    await step('ArrowRight', p3, j2);
    await step('ArrowRight', j2, j3);
    await step('ArrowLeft', p3);
  });

  it('Journals only: › and ‹ go to the next / previous journal page by date', async () => {
    setLegacyJournalFilter(JournalFilter.Only);
    const { timelineManager } = await timelineFor();
    await open(timelineManager, j2);
    await waitForNeighbour(j3);
    await step('ArrowRight', j3, j2);
    await step('ArrowLeft', j2, j1);
    await step('ArrowLeft', j1);
  });

  it('switching while viewing a photo keeps it open; the next arrow press goes to the nearest journal page', async () => {
    const { timelineManager, reload } = await timelineFor();
    await open(timelineManager, p2);
    vi.mocked(navigate).mockClear();

    setLegacyJournalFilter(JournalFilter.Only);
    await reload();
    // still on the filtered-out photo, no navigation happened
    expect(assetViewerManager.asset?.id).toBe(p2.id);
    expect(navigate).not.toHaveBeenCalled();

    expect(timelineManager.journalFilter).toBe('only');
    await waitForNeighbour(j2);
    await press('ArrowRight', j2);
    await press('ArrowLeft', j1);
  });

  it('switching to Photos only while on a journal page: › skips the next journal page to the next photo', async () => {
    const { timelineManager, reload } = await timelineFor();
    await open(timelineManager, j2);
    setLegacyJournalFilter(JournalFilter.Exclude);
    await reload();
    expect(assetViewerManager.asset?.id).toBe(j2.id);
    await waitForNeighbour(p4);
    await press('ArrowRight', p4);
  });

  it('a photo hidden by Journals only skips the grid lookups and goes straight to the nearest journal pages', async () => {
    setLegacyJournalFilter(JournalFilter.Only);
    const { timelineManager } = await timelineFor();
    const earlier = vi.spyOn(timelineManager, 'getEarlierAsset');
    const later = vi.spyOn(timelineManager, 'getLaterAsset');
    await open(timelineManager, p2);
    await waitForNeighbour(j2);
    const lookedUp = [...earlier.mock.calls, ...later.mock.calls].map(([asset]) => asset.id);
    expect(lookedUp).not.toContain(p2.id);
    await press('ArrowRight', j2);
  });

  it('an asset without tags in the payload still falls back to the nearest listed assets', async () => {
    // a journal page whose payload has no tags is not known to be filtered out under Photos only
    const untagged = { ...j2, tags: undefined };
    byId.set(untagged.id, untagged);
    try {
      const { timelineManager, reload } = await timelineFor();
      await open(timelineManager, untagged);
      setLegacyJournalFilter(JournalFilter.Exclude);
      await reload();
      await waitForNeighbour(p4);
      await press('ArrowRight', p4);
    } finally {
      byId.set(j2.id, j2);
    }
  });
});
