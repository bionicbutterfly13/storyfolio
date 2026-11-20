// fork: all text
import { fireEvent, render } from '@testing-library/svelte';
import { searchManager } from '$lib/managers/search-manager.svelte';
import SearchTextSection from './SearchTextSection.svelte';

vi.mock('$lib/managers/feature-flags-manager.svelte', () => ({
  featureFlagsManager: { value: { smartSearch: true, ocr: true, textEmbedding: true } },
}));
vi.mock('$app/navigation', () => ({ goto: vi.fn() }));

describe('SearchTextSection', () => {
  beforeEach(() => {
    localStorage.clear();
    searchManager.reset();
  });

  it('offers All text beside every existing search type, selected by default', () => {
    const { getAllByRole } = render(SearchTextSection);
    const labels = getAllByRole('button').map((button) => button.textContent?.trim());
    expect(labels).toEqual([
      'all_text',
      'context',
      'file_name_text',
      'description',
      'full_path_or_folder',
      'ocr',
      'page_text',
    ]);
    expect(searchManager.filter.queryType).toBe('allText');
  });

  it('still selects each existing type', async () => {
    const { getAllByRole } = render(SearchTextSection);
    const expected = ['allText', 'smart', 'metadata', 'description', 'fullPath', 'ocr', 'pageText'];
    const buttons = getAllByRole('button');
    for (const [index, button] of buttons.entries()) {
      await fireEvent.click(button);
      expect(searchManager.filter.queryType).toBe(expected[index]);
      expect(localStorage.getItem('searchQueryType')).toBeNull(); // fork: not remembered; every search starts on All text
    }
  });
});
