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

  it('defaults to smart search', () => {
    expect(searchManager.filter.queryType).toBe('smart');
  });

  it('remembers the selected query type', () => {
    searchManager.setQueryType('metadata');
    expect(searchManager.filter.queryType).toBe('metadata');

    searchManager.reset();
    expect(searchManager.filter.queryType).toBe('metadata');
  });

  it('overrides a previously stored query type', () => {
    localStorage.setItem('searchQueryType', 'metadata');
    searchManager.reset();

    searchManager.setQueryType('smart');
    searchManager.reset();
    expect(searchManager.filter.queryType).toBe('smart');
  });

  it('ignores an invalid stored query type', () => {
    localStorage.setItem('searchQueryType', 'invalid');
    searchManager.reset();
    expect(searchManager.filter.queryType).toBe('smart');
  });

  // fork: page text
  it('remembers the page text query type', () => {
    searchManager.setQueryType('pageText');
    searchManager.reset();
    expect(searchManager.filter.queryType).toBe('pageText');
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
