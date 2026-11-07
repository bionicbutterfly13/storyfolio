// fork: journal filter - assets that reach a filtered timeline without a filtered server query (websocket inserts and
// updates) are checked on the client: Journals only keeps only known journal pages, Photos only drops known ones.
import { AssetVisibility, JournalFilter, type AssetResponseDto } from '@immich/sdk';
import { tick } from 'svelte';
import { sdkMock } from '$lib/__mocks__/sdk.mock';
import { toTimelineAsset } from '$lib/utils/timeline-util';
import { assetFactory, toResponseDto } from '@test-data/factories/asset-factory';
import { TimelineManager } from './timeline-manager.svelte';

const listeners = vi.hoisted(() => new Map<string, Array<(...args: unknown[]) => void>>());

vi.mock('$lib/stores/websocket', async () => {
  const actual = await vi.importActual<typeof import('$lib/stores/websocket')>('$lib/stores/websocket');
  return {
    ...actual,
    websocketEvents: {
      on: (event: string, listener: (...args: unknown[]) => void) => {
        listeners.set(event, [...(listeners.get(event) ?? []), listener]);
        return () =>
          listeners.set(
            event,
            (listeners.get(event) ?? []).filter((l) => l !== listener),
          );
      },
    },
  };
});

const emit = (event: string, ...args: unknown[]) => {
  for (const listener of listeners.get(event) ?? []) {
    listener(...args);
  }
};

const tag = (value: string) => ({
  id: `tag-${value}`,
  name: value,
  value,
  createdAt: '2024-01-01T00:00:00.000Z',
  updatedAt: '2024-01-01T00:00:00.000Z',
});

const upload = (id: string, tags?: Array<ReturnType<typeof tag>>): AssetResponseDto =>
  assetFactory.build({
    id,
    ownerId: 'user-id',
    visibility: AssetVisibility.Timeline,
    isTrashed: false,
    localDateTime: '2024-01-05T10:00:00.000Z',
    fileCreatedAt: '2024-01-05T10:00:00.000Z',
    tags,
  });

describe('TimelineManager journal filter (fork)', () => {
  let timelineManager: TimelineManager;

  beforeEach(async () => {
    vi.resetAllMocks();
    listeners.clear();
    sdkMock.getTimeBuckets.mockResolvedValue([]);
    timelineManager = new TimelineManager();
    await timelineManager.updateViewport({ width: 1588, height: 1000 });
  });

  afterEach(() => {
    timelineManager.destroy();
  });

  const ids = () => timelineManager.months.flatMap((month) => month.getAssets().map(({ id }) => id));

  it('toTimelineAsset: isJournal from the tags, no key at all without tags', () => {
    expect(toTimelineAsset(upload('a', [tag('Journal')])).isJournal).toBe(true);
    expect(toTimelineAsset(upload('b', [tag('journal')])).isJournal).toBe(true);
    expect(toTimelineAsset(upload('c', [tag('Journal/old'), tag('Travel')])).isJournal).toBe(false);
    expect(toTimelineAsset(upload('d', [])).isJournal).toBe(false);
    expect('isJournal' in toTimelineAsset(upload('e'))).toBe(false);
  });

  it('Journals only: on_upload_success inserts only uploads known to be journal pages', async () => {
    await timelineManager.updateOptions({ visibility: AssetVisibility.Timeline, journal: JournalFilter.Only });

    emit('on_upload_success', upload('photo', []));
    emit('on_upload_success', upload('untagged'));
    emit('on_upload_success', upload('journal', [tag('Journal')]));
    await vi.waitFor(() => expect(ids()).toEqual(['journal']), { timeout: 10_000 });
    expect(ids()).not.toContain('photo');
    expect(ids()).not.toContain('untagged');
  });

  it('Photos only: on_upload_success drops only known journal pages', async () => {
    await timelineManager.updateOptions({ visibility: AssetVisibility.Timeline, journal: JournalFilter.Exclude });

    emit('on_upload_success', upload('photo', []));
    emit('on_upload_success', upload('untagged'));
    emit('on_upload_success', upload('journal', [tag('Journal')]));
    await vi.waitFor(() => expect(new Set(ids())).toEqual(new Set(['photo', 'untagged'])), { timeout: 10_000 });
  });

  it('CRITICAL: All inserts every upload, as today', async () => {
    await timelineManager.updateOptions({ visibility: AssetVisibility.Timeline });

    emit('on_upload_success', upload('photo', []));
    emit('on_upload_success', upload('journal', [tag('Journal')]));
    await vi.waitFor(() => expect(new Set(ids())).toEqual(new Set(['journal', 'photo'])), { timeout: 10_000 });
  });

  it('assets of a bucket loaded under Journals only stay (the server filtered them) and drop when untagged', async () => {
    const asset = toTimelineAsset(upload('journal-from-bucket'));
    sdkMock.getTimeBuckets.mockResolvedValue([{ count: 1, timeBucket: '2024-01-01' }]);
    sdkMock.getTimeBucket.mockResolvedValue(toResponseDto(asset));
    await timelineManager.updateOptions({ visibility: AssetVisibility.Timeline, journal: JournalFilter.Only });
    await timelineManager.loadTimelineMonth({ year: 2024, month: 1 });
    await tick();
    expect(ids()).toEqual(['journal-from-bucket']);
    expect(timelineManager.months[0].getFirstAsset().isJournal).toBe(true);

    // an update without tags keeps it; one whose tags no longer hold the marker removes it
    timelineManager.upsertAssets([toTimelineAsset({ ...upload('journal-from-bucket'), isFavorite: true })]);
    expect(ids()).toEqual(['journal-from-bucket']);
    timelineManager.upsertAssets([toTimelineAsset(upload('journal-from-bucket', [tag('Travel')]))]);
    expect(ids()).toEqual([]);
  });

  it('CRITICAL: a bucket loaded under All carries no isJournal key', async () => {
    const asset = toTimelineAsset(upload('plain'));
    sdkMock.getTimeBuckets.mockResolvedValue([{ count: 1, timeBucket: '2024-01-01' }]);
    sdkMock.getTimeBucket.mockResolvedValue(toResponseDto(asset));
    await timelineManager.updateOptions({ visibility: AssetVisibility.Timeline });
    await timelineManager.loadTimelineMonth({ year: 2024, month: 1 });
    expect('isJournal' in timelineManager.months[0].getFirstAsset()).toBe(false);
  });
});
