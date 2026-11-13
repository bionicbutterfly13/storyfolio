import { getSequenceNeighbours, type SequenceNeighboursResponseDto } from '@immich/sdk';
import { toastManager } from '@immich/ui';
import { setLegacyJournalFilter } from '$lib/components/journal-filter/__test__/legacy-journal-filter';
import { JournalFilter } from '$lib/managers/journal-filter-manager.svelte';
import { navigate } from '$lib/utils/navigation';
import { isSequenceClick, SEQUENCE_LOOKUP_DELAY_MS, SequenceNavigation } from './sequence-navigation.svelte';

vi.mock('@immich/sdk', async () => {
  const sdk = await vi.importActual<typeof import('@immich/sdk')>('@immich/sdk');
  return { ...sdk, getSequenceNeighbours: vi.fn() };
});

vi.mock('@immich/ui', async () => {
  const ui = await vi.importActual<typeof import('@immich/ui')>('@immich/ui');
  return { ...ui, toastManager: { info: vi.fn() } };
});

vi.mock('$lib/utils/navigation', async () => {
  const actual = await vi.importActual<typeof import('$lib/utils/navigation')>('$lib/utils/navigation');
  return { ...actual, navigate: vi.fn() };
});

const deferred = () => {
  let resolve!: (value: SequenceNeighboursResponseDto) => void;
  const promise = new Promise<SequenceNeighboursResponseDto>((r) => (resolve = r));
  return { promise, resolve };
};

describe('SequenceNavigation', () => {
  let sut: SequenceNavigation;

  beforeEach(() => {
    vi.useFakeTimers();
    sut = new SequenceNavigation();
    vi.mocked(getSequenceNeighbours).mockResolvedValue({ previous: 'earlier', next: 'later' });
  });

  afterEach(() => {
    sut.destroy();
    vi.useRealTimers();
    vi.clearAllMocks();
  });

  it('only Command-click (metaKey) is a sequence click', () => {
    expect(isSequenceClick(new MouseEvent('click', { metaKey: true }))).toBe(true);
    expect(isSequenceClick(new MouseEvent('click', { ctrlKey: true }))).toBe(false);
    expect(isSequenceClick(new MouseEvent('click', { altKey: true }))).toBe(false);
    expect(isSequenceClick(new MouseEvent('click'))).toBe(false);
  });

  it('looks up the neighbours only after the cursor settled on an edge asset', async () => {
    sut.track('a', { next: true, previous: false });
    await vi.advanceTimersByTimeAsync(SEQUENCE_LOOKUP_DELAY_MS - 1);
    expect(getSequenceNeighbours).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(1);
    expect(getSequenceNeighbours).toHaveBeenCalledOnce();
    expect(getSequenceNeighbours).toHaveBeenCalledWith({ id: 'a' }, { signal: expect.any(AbortSignal) });
    expect(sut.neighbour('a', 'next')).toBe('later');
    expect(sut.neighbour('a', 'previous')).toBe('earlier');
  });

  it('an empty cursor filled within 50ms sends no lookup', async () => {
    sut.track('a', { next: true, previous: true });
    await vi.advanceTimersByTimeAsync(50);
    sut.track('a', { next: false, previous: false });
    await vi.advanceTimersByTimeAsync(5000);
    expect(getSequenceNeighbours).not.toHaveBeenCalled();
  });

  it('stepping quickly through edge assets looks up only the one the cursor settles on', async () => {
    for (const id of ['a', 'b', 'c', 'd']) {
      sut.track(id, { next: true, previous: true });
      await vi.advanceTimersByTimeAsync(100);
    }
    await vi.advanceTimersByTimeAsync(SEQUENCE_LOOKUP_DELAY_MS);
    expect(getSequenceNeighbours).toHaveBeenCalledOnce();
    expect(getSequenceNeighbours).toHaveBeenCalledWith({ id: 'd' }, expect.anything());
  });

  it('race: a lookup resolving after the viewer moved on never shows for the new asset', async () => {
    const lookup = deferred();
    vi.mocked(getSequenceNeighbours).mockReturnValueOnce(lookup.promise);
    sut.track('a', { next: true, previous: true });
    await vi.advanceTimersByTimeAsync(SEQUENCE_LOOKUP_DELAY_MS);

    sut.track('b', { next: true, previous: true });
    lookup.resolve({ next: 'stale' });
    await vi.advanceTimersByTimeAsync(0);

    expect(sut.neighbour('b', 'next')).toBeUndefined();
    expect(sut.neighbour('a', 'next')).toBeUndefined();
  });

  it('a click awaits the pending edge lookup instead of sending another request', async () => {
    const lookup = deferred();
    vi.mocked(getSequenceNeighbours).mockReturnValueOnce(lookup.promise);
    sut.track('a', { next: true, previous: false });
    await vi.advanceTimersByTimeAsync(SEQUENCE_LOOKUP_DELAY_MS);

    const navigation = sut.navigate('a', 'next');
    lookup.resolve({ next: 'later' });
    await navigation;

    expect(getSequenceNeighbours).toHaveBeenCalledOnce();
    expect(navigate).toHaveBeenCalledWith({ targetRoute: 'current', assetId: 'later' });
  });

  it('next goes later in time and previous earlier, as the endpoint orders them', async () => {
    sut.track('a', { next: false, previous: false });
    await sut.navigate('a', 'next');
    expect(navigate).toHaveBeenLastCalledWith({ targetRoute: 'current', assetId: 'later' });
    await sut.navigate('a', 'previous');
    expect(navigate).toHaveBeenLastCalledWith({ targetRoute: 'current', assetId: 'earlier' });
  });

  it('drops a Command-click jump when the viewer moved on before the lookup answered', async () => {
    const lookup = deferred();
    vi.mocked(getSequenceNeighbours).mockReturnValueOnce(lookup.promise);
    sut.track('a', { next: false, previous: false });
    const navigation = sut.navigate('a', 'next');
    sut.track('b', { next: false, previous: false });
    lookup.resolve({ next: 'later' });
    await navigation;
    expect(navigate).not.toHaveBeenCalled();
  });

  it('shows a toast and stays put when there is no neighbour', async () => {
    vi.mocked(getSequenceNeighbours).mockResolvedValue({});
    sut.track('a', { next: false, previous: false });
    await sut.navigate('a', 'next');
    await sut.navigate('a', 'previous');
    expect(navigate).not.toHaveBeenCalled();
    expect(toastManager.info).toHaveBeenNthCalledWith(1, 'sequence_nav_no_next');
    expect(toastManager.info).toHaveBeenNthCalledWith(2, 'sequence_nav_no_previous');
  });

  it('destroy cancels the pending timer and aborts the in-flight request', async () => {
    sut.track('a', { next: true, previous: true });
    await vi.advanceTimersByTimeAsync(SEQUENCE_LOOKUP_DELAY_MS);
    const [, options] = vi.mocked(getSequenceNeighbours).mock.calls[0];
    expect(options?.signal?.aborted).toBe(false);

    sut.track('b', { next: true, previous: true });
    sut.destroy();
    expect(options?.signal?.aborted).toBe(true);
    await vi.advanceTimersByTimeAsync(5000);
    expect(getSequenceNeighbours).toHaveBeenCalledOnce();
  });

  // fork: journal filter
  describe('journal filter', () => {
    beforeEach(() => {
      history.replaceState(null, '', '/photos/a');
    });

    afterEach(() => {
      setLegacyJournalFilter(JournalFilter.All);
      history.replaceState(null, '', '/');
    });

    it('CRITICAL: the trash and the locked folder never send the filter', async () => {
      setLegacyJournalFilter(JournalFilter.Only);
      for (const path of ['/trash/photos/a', '/locked/photos/a', '/share/key/photos/a']) {
        history.replaceState(null, '', path);
        sut.destroy();
        sut = new SequenceNavigation();
        await sut.navigate('a', 'next');
        expect(Object.keys(vi.mocked(getSequenceNeighbours).mock.lastCall![0])).toEqual(['id']);
      }
    });

    it('CRITICAL: All sends only the id (no journal key)', async () => {
      await sut.navigate('a', 'next');
      expect(Object.keys(vi.mocked(getSequenceNeighbours).mock.calls[0][0])).toEqual(['id']);
    });

    it('Journals only asks for the next journal page and caches per filter', async () => {
      setLegacyJournalFilter(JournalFilter.Only);
      vi.mocked(getSequenceNeighbours).mockResolvedValueOnce({ next: 'next-journal' });
      await sut.navigate('a', 'next');
      expect(getSequenceNeighbours).toHaveBeenLastCalledWith(
        { id: 'a', journal: 'only' },
        { signal: expect.any(AbortSignal) },
      );
      expect(navigate).toHaveBeenLastCalledWith({ targetRoute: 'current', assetId: 'next-journal' });

      setLegacyJournalFilter(JournalFilter.Exclude);
      vi.mocked(getSequenceNeighbours).mockResolvedValueOnce({ next: 'next-photo' });
      await sut.navigate('a', 'next');
      expect(getSequenceNeighbours).toHaveBeenCalledTimes(2);
      expect(navigate).toHaveBeenLastCalledWith({ targetRoute: 'current', assetId: 'next-photo' });
    });

    it('a settled lookup made under another filter is not shown', async () => {
      sut.track('a', { next: true, previous: false });
      await vi.advanceTimersByTimeAsync(SEQUENCE_LOOKUP_DELAY_MS);
      expect(sut.neighbour('a', 'next')).toBe('later');
      setLegacyJournalFilter(JournalFilter.Only);
      expect(sut.neighbour('a', 'next')).toBeUndefined();
    });
  });
});
