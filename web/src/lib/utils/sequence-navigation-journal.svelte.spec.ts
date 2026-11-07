// fork: journal filter - the viewer's track effect re-runs when the filter changes, so the dimmed sequence arrows
// are looked up again for the new filter while the viewer stays on the same asset.
import { getSequenceNeighbours } from '@immich/sdk';
import { flushSync } from 'svelte';
import { JournalFilter, journalFilterManager } from '$lib/managers/journal-filter-manager.svelte';
import { SEQUENCE_LOOKUP_DELAY_MS, SequenceNavigation } from './sequence-navigation.svelte';

vi.mock('@immich/sdk', async () => {
  const sdk = await vi.importActual<typeof import('@immich/sdk')>('@immich/sdk');
  return { ...sdk, getSequenceNeighbours: vi.fn() };
});

describe('SequenceNavigation journal filter re-track', () => {
  let sut: SequenceNavigation;
  let cleanup: () => void;

  beforeEach(() => {
    vi.useFakeTimers();
    history.replaceState(null, '', '/photos/a');
    sut = new SequenceNavigation();
    vi.mocked(getSequenceNeighbours).mockImplementation(({ journal }) =>
      Promise.resolve({ next: journal ? `next-${journal}` : 'next-any' }),
    );
    cleanup = $effect.root(() => {
      $effect(() => {
        sut.track('a', { next: true, previous: false });
      });
    });
    flushSync();
  });

  afterEach(() => {
    cleanup();
    sut.destroy();
    journalFilterManager.filter = JournalFilter.All;
    history.replaceState(null, '', '/');
    vi.useRealTimers();
    vi.clearAllMocks();
  });

  it('a filter switch on the same asset looks the neighbours up again', async () => {
    await vi.advanceTimersByTimeAsync(SEQUENCE_LOOKUP_DELAY_MS);
    expect(sut.neighbour('a', 'next')).toBe('next-any');

    journalFilterManager.filter = JournalFilter.Only;
    flushSync();
    await vi.advanceTimersByTimeAsync(SEQUENCE_LOOKUP_DELAY_MS);
    expect(getSequenceNeighbours).toHaveBeenLastCalledWith(
      { id: 'a', journal: 'only' },
      { signal: expect.any(AbortSignal) },
    );
    expect(sut.neighbour('a', 'next')).toBe('next-only');
  });
});
