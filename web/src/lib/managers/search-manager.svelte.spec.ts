// fork: page text
import { goto } from '$app/navigation';
import { searchManager } from '$lib/managers/search-manager.svelte';

// fork: page text
vi.mock('$app/navigation', () => ({ goto: vi.fn() }));

describe('SearchManager', () => {
  beforeEach(() => {
    localStorage.clear();
    searchManager.reset();
  });

  // fork: all text - default for browsers with no stored choice
  it('defaults to all text search', () => {
    expect(searchManager.filter.queryType).toBe('allText');
  });

  // fork: all text - every search starts on All text, whatever was chosen or stored before
  it.each(['smart', 'metadata', 'description', 'fullPath', 'ocr', 'pageText', 'allText'] as const)(
    'starts on all text even with a stored %s choice',
    (type) => {
      localStorage.setItem('searchQueryType', type);
      searchManager.reset();
      expect(searchManager.filter.queryType).toBe('allText');
    },
  );

  // fork: all text
  it('restores and submits all text with its filters', async () => {
    searchManager.setQuery({ allText: 'grandma "church picnic"', city: 'Boston' });
    expect(searchManager.filter.queryType).toBe('allText');
    expect(searchManager.filter.query).toBe('grandma "church picnic"');

    await searchManager.submit();
    const [url] = vi.mocked(goto).mock.lastCall!;
    expect(JSON.parse(new URL(url, 'http://localhost').searchParams.get('query')!)).toEqual({
      allText: 'grandma "church picnic"',
      city: 'Boston',
    });
  });

  // fork: all text - switching away from all text produces each type's own query key
  it.each([
    ['smart', 'query'],
    ['metadata', 'originalFileName'],
    ['description', 'description'],
    ['fullPath', 'originalPath'],
    ['ocr', 'ocr'],
    ['pageText', 'pageText'],
  ] as const)('submits %s searches under %s', async (type, key) => {
    searchManager.setQuery({ allText: 'lighthouse' });
    searchManager.setQueryType(type);
    await searchManager.submit();
    const [url] = vi.mocked(goto).mock.lastCall!;
    expect(JSON.parse(new URL(url, 'http://localhost').searchParams.get('query')!)).toEqual({ [key]: 'lighthouse' });
  });

  // fork: all text - another type applies to the current search only
  it.each(['metadata', 'smart', 'pageText'] as const)('a chosen %s type lasts until the next search', (type) => {
    searchManager.setQueryType(type);
    expect(searchManager.filter.queryType).toBe(type);

    searchManager.reset();
    expect(searchManager.filter.queryType).toBe('allText');
  });

  // fork: page text
  it('restores and submits page text with its filters', async () => {
    searchManager.setQuery({ pageText: 'lecture notes', isFavorite: true, city: 'Boston' });
    expect(searchManager.filter.queryType).toBe('pageText');
    expect(searchManager.filter.query).toBe('lecture notes');

    await searchManager.submit();

    const [url] = vi.mocked(goto).mock.lastCall!;
    const terms = JSON.parse(new URL(url, 'http://localhost').searchParams.get('query')!);
    expect(terms).toEqual({ pageText: 'lecture notes', isFavorite: true, city: 'Boston' });

    searchManager.setQueryType('description');
    await searchManager.submit();
    const [descriptionUrl] = vi.mocked(goto).mock.lastCall!;
    expect(JSON.parse(new URL(descriptionUrl, 'http://localhost').searchParams.get('query')!)).toEqual({
      description: 'lecture notes',
      isFavorite: true,
      city: 'Boston',
    });
  });
});
