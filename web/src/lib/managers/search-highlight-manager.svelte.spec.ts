// fork: search groups, meaning highlight - synthetic text only
import { searchDescriptionPassages } from '@immich/sdk';
import {
  PASSAGE_BATCH_SIZE,
  SearchHighlightManager,
  wantsPassage,
} from '$lib/managers/search-highlight-manager.svelte';

vi.mock('@immich/sdk', async () => {
  const sdk = await vi.importActual<typeof import('@immich/sdk')>('@immich/sdk');
  return { ...sdk, searchDescriptionPassages: vi.fn() };
});

const text = 'A quiet morning. Then rain all day.';
const passage = (assetId: string) => ({ assetId, start: 17, end: text.length, text: text.slice(17), score: 0.8 });

describe(SearchHighlightManager.name, () => {
  let sut: SearchHighlightManager;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.mocked(searchDescriptionPassages).mockReset();
    vi.mocked(searchDescriptionPassages).mockImplementation(({ descriptionPassagesDto }) =>
      Promise.resolve({ items: descriptionPassagesDto.assetIds.map((id) => passage(id)) }),
    );
    sut = new SearchHighlightManager();
  });
  afterEach(() => vi.useRealTimers());

  it('asks for the passages of pages coming into view together, a few at a time, once per page', async () => {
    sut.begin('rain', () => 'related');
    const ids = Array.from({ length: PASSAGE_BATCH_SIZE + 2 }, (_, index) => `a${index}`);
    for (const id of [...ids, 'a0']) {
      sut.request(id);
    }
    await vi.runAllTimersAsync();
    expect(
      vi.mocked(searchDescriptionPassages).mock.calls.map(([{ descriptionPassagesDto }]) => descriptionPassagesDto),
    ).toEqual([
      { query: 'rain', assetIds: ids.slice(0, PASSAGE_BATCH_SIZE) },
      { query: 'rain', assetIds: ids.slice(PASSAGE_BATCH_SIZE) },
    ]);
    expect(sut.passageFor('a1', text)).toEqual({ start: 17, end: text.length });
  });

  it('drops a passage once the page text changed', async () => {
    sut.begin('rain');
    sut.request('a1');
    await vi.runAllTimersAsync();
    expect(sut.passageFor('a1', `${text} More.`)).toEqual({ start: 17, end: text.length });
    expect(sut.passageFor('a1', 'A quiet morning. Then sun all day.')).toBeUndefined();
    expect(sut.passageFor('a1', undefined)).toBeUndefined();
  });

  it('forgets everything on a new search and ignores answers for the old one', async () => {
    let resolve: (value: { items: ReturnType<typeof passage>[] }) => void = () => {};
    vi.mocked(searchDescriptionPassages).mockImplementationOnce(() => new Promise((done) => (resolve = done)));
    sut.begin('rain');
    sut.request('a1');
    await vi.advanceTimersByTimeAsync(100);
    sut.begin('sun');
    resolve({ items: [passage('a1')] });
    await vi.runAllTimersAsync();
    expect(sut.passageFor('a1', text)).toBeUndefined();
    // the same page may be asked again for the new search
    sut.request('a1');
    await vi.runAllTimersAsync();
    expect(vi.mocked(searchDescriptionPassages).mock.calls.at(-1)?.[0].descriptionPassagesDto).toEqual({
      query: 'sun',
      assetIds: ['a1'],
    });
    expect(sut.passageFor('a1', text)).toEqual({ start: 17, end: text.length });
  });

  it('asks nothing outside an expanded all-text search, and survives a failed request', async () => {
    sut.begin(undefined);
    sut.request('a1');
    await vi.runAllTimersAsync();
    expect(searchDescriptionPassages).not.toHaveBeenCalled();

    sut.begin('rain');
    vi.mocked(searchDescriptionPassages).mockRejectedValueOnce(new Error('offline'));
    sut.request('a1');
    await vi.runAllTimersAsync();
    expect(sut.passageFor('a1', text)).toBeUndefined();
    sut.request('a2');
    await vi.runAllTimersAsync();
    expect(sut.passageFor('a2', text)).toEqual({ start: 17, end: text.length });
  });

  // a page found by a tag shows the part of its text closest to the search too
  it('wants a passage for every page found by meaning and for a page whose text holds none of the search words', () => {
    expect(wantsPassage('related', 2)).toBe(true);
    expect(wantsPassage('related', 0)).toBe(true);
    expect(wantsPassage('word', 0)).toBe(true);
    expect(wantsPassage('partial', 0)).toBe(true);
    expect(wantsPassage('word', 1)).toBe(false);
    expect(wantsPassage(undefined, 0)).toBe(false);
    // fork: journal graph - a page found through the graph names the entity, rarely the word: no passage request
    expect(wantsPassage('connected', 0)).toBe(false);
    expect(wantsPassage('connected', 1)).toBe(false);

    sut.begin('rain', () => 'word');
    expect(sut.wantsPassage('a1', 0)).toBe(true);
    expect(sut.wantsPassage('a1', 1)).toBe(false);
    sut.begin(undefined, () => 'word');
    expect(sut.wantsPassage('a1', 0)).toBe(false);
  });

  it('wants and asks for no passage while the meaning search is off', async () => {
    sut.begin('rain', () => 'word', { passages: false });
    expect(sut.wantsPassage('a1', 0)).toBe(false);
    sut.request('a1');
    await vi.runAllTimersAsync();
    expect(searchDescriptionPassages).not.toHaveBeenCalled();
    expect(sut.sectionOf('a1')).toBe('word');
  });

  it('belongs only to the search page of the same all-text query', () => {
    sut.begin('rain', (asset) => (asset.id === 'a1' ? 'partial' : undefined));
    const url = (path: string, terms: object) =>
      new URL(`http://x${path}?query=${encodeURIComponent(JSON.stringify(terms))}`);
    expect(sut.isFor(url('/search/photos/a1', { allText: 'rain' }))).toBe(true);
    expect(sut.isFor(url('/search', { allText: 'sun' }))).toBe(false);
    expect(sut.isFor(url('/tags', { allText: 'rain' }))).toBe(false);
    expect(sut.isFor(new URL('http://x/search?query=%7Bbad'))).toBe(false);
    expect(sut.sectionOf('a1')).toBe('partial');
    sut.begin(undefined);
    expect(sut.sectionOf('a1')).toBeUndefined();
  });
});
