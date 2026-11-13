// fork: journal filter - the timeline asks the server for the filtered buckets; All sends exactly today's requests.
import { AssetVisibility } from '@immich/sdk';
import { render, waitFor } from '@testing-library/svelte';
import { flushSync } from 'svelte';
import { getIntersectionObserverMock } from '$lib/__mocks__/intersection-observer.mock';
import { getResizeObserverMock } from '$lib/__mocks__/resize-observer.mock';
import { sdkMock } from '$lib/__mocks__/sdk.mock';
import { setLegacyJournalFilter } from '$lib/components/journal-filter/__test__/legacy-journal-filter';
import { AssetMultiSelectManager } from '$lib/managers/asset-multi-select-manager.svelte';
import { JournalFilter, journalFilterManager } from '$lib/managers/journal-filter-manager.svelte';
import { toTimelineAsset } from '$lib/utils/timeline-util';
import { assetFactory, toResponseDto } from '@test-data/factories/asset-factory';
import Timeline from './Timeline.svelte';

vi.mock('$lib/components/timeline/TimelineAssetViewer.svelte', () => import('./__test__/TimelineGalleryViewer.svelte'));
vi.mock('$lib/elements/HotModuleReload.svelte', () => ({ default: vi.fn() }));
vi.mock('$app/navigation', () => ({ afterNavigate: vi.fn(), beforeNavigate: vi.fn(), goto: vi.fn() }));

vi.setConfig({ testTimeout: 60_000 });

const assets = [1, 2, 3].map((day) =>
  assetFactory.build({
    id: `asset-${day}`,
    localDateTime: `2024-01-0${day}T00:00:00Z`,
    fileCreatedAt: `2024-01-0${day}T00:00:00Z`,
    visibility: AssetVisibility.Timeline,
  }),
);

const bucketCalls = () => sdkMock.getTimeBuckets.mock.calls.map(([request]) => request as Record<string, unknown>);

describe('Timeline journal filter (fork)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    journalFilterManager.reload();
    vi.stubGlobal('ResizeObserver', getResizeObserverMock());
    vi.stubGlobal('IntersectionObserver', getIntersectionObserverMock());
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(1000);
    vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(600);
    sdkMock.getTimeBuckets.mockResolvedValue([{ count: assets.length, timeBucket: '2024-01-01' }]);
    sdkMock.getTimeBucket.mockResolvedValue(toResponseDto(...assets.map((asset) => toTimelineAsset(asset))));
  });

  afterEach(() => {
    vi.restoreAllMocks();
    setLegacyJournalFilter(JournalFilter.All);
  });

  /** `journalFilter: null` mounts the Timeline without the prop, as the pages that do not opt in do */
  const mount = (options?: Record<string, unknown>, journalFilter: boolean | null = true) =>
    render(Timeline, {
      enableRouting: false,
      ...(journalFilter !== null && { journalFilter }),
      options: options ?? { visibility: AssetVisibility.Timeline, withStacked: true },
      assetInteraction: new AssetMultiSelectManager(),
    });

  it('CRITICAL: All requests the buckets with no journal key', async () => {
    mount();
    await waitFor(() => expect(sdkMock.getTimeBuckets).toHaveBeenCalled());
    for (const request of bucketCalls()) {
      expect(Object.keys(request)).not.toContain('journal');
      expect(request).toMatchObject({ visibility: 'timeline', withStacked: true });
    }
    await waitFor(() => expect(sdkMock.getTimeBucket).toHaveBeenCalled());
    for (const [request] of sdkMock.getTimeBucket.mock.calls) {
      expect(Object.keys(request as object)).not.toContain('journal');
    }
  });

  it('switching the filter reloads the timeline with the journal parameter, and back to All without it', async () => {
    mount();
    await waitFor(() => expect(sdkMock.getTimeBuckets).toHaveBeenCalledTimes(1));

    setLegacyJournalFilter(JournalFilter.Only);
    flushSync();
    await waitFor(() => expect(sdkMock.getTimeBuckets).toHaveBeenCalledTimes(2));
    expect(bucketCalls()[1]).toMatchObject({ visibility: 'timeline', withStacked: true, journal: 'only' });

    setLegacyJournalFilter(JournalFilter.Exclude);
    flushSync();
    await waitFor(() => expect(sdkMock.getTimeBuckets).toHaveBeenCalledTimes(3));
    expect(bucketCalls()[2]).toMatchObject({ journal: 'exclude' });

    setLegacyJournalFilter(JournalFilter.All);
    flushSync();
    await waitFor(() => expect(sdkMock.getTimeBuckets).toHaveBeenCalledTimes(4));
    expect(Object.keys(bucketCalls()[3])).not.toContain('journal');
  });

  // fork: messages toggle
  it('the Messages toggle reloads the timeline with the combined value, and back on without the key', async () => {
    mount();
    await waitFor(() => expect(sdkMock.getTimeBuckets).toHaveBeenCalledTimes(1));

    journalFilterManager.showMessages = false;
    flushSync();
    await waitFor(() => expect(sdkMock.getTimeBuckets).toHaveBeenCalledTimes(2));
    expect(bucketCalls()[1]).toMatchObject({ visibility: 'timeline', withStacked: true, journal: 'all-no-messages' });

    journalFilterManager.filter = JournalFilter.Only;
    journalFilterManager.showMessages = true;
    flushSync();
    await waitFor(() => expect(sdkMock.getTimeBuckets).toHaveBeenCalledTimes(3));
    expect(bucketCalls()[2]).toMatchObject({ journal: 'only-with-messages' });

    journalFilterManager.filter = JournalFilter.All;
    flushSync();
    await waitFor(() => expect(sdkMock.getTimeBuckets).toHaveBeenCalledTimes(4));
    expect(Object.keys(bucketCalls()[3])).not.toContain('journal');
  });

  it('honours a persisted filter on first load', async () => {
    localStorage.setItem('journal-filter', JournalFilter.Exclude);
    journalFilterManager.reload();
    mount();
    await waitFor(() => expect(sdkMock.getTimeBuckets).toHaveBeenCalled());
    expect(bucketCalls()[0]).toMatchObject({ journal: 'exclude' });
  });

  // the timelines that do not opt in (map panel, geolocation utility, shared-link albums) and the trash / locked folder
  // are never filtered, whatever the switch says
  it.each([
    ['a timeline that does not opt in', { visibility: AssetVisibility.Timeline }, null],
    ['CRITICAL: the trash', { isTrashed: true }, true],
    ['CRITICAL: the locked folder', { visibility: AssetVisibility.Locked }, true],
  ])('%s sends no journal key under Journals only', async (_, options, journalFilter) => {
    setLegacyJournalFilter(JournalFilter.Only);
    mount(options, journalFilter);
    await waitFor(() => expect(sdkMock.getTimeBuckets).toHaveBeenCalled());
    setLegacyJournalFilter(JournalFilter.Exclude);
    flushSync();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(sdkMock.getTimeBuckets).toHaveBeenCalledTimes(1);
    for (const request of bucketCalls()) {
      expect(Object.keys(request)).not.toContain('journal');
    }
  });
});
