// fork: search results view - the viewer's description panel, opened from a search
import { toastManager } from '@immich/ui';
import '@testing-library/jest-dom';
import { fireEvent, screen, waitFor } from '@testing-library/svelte';
import userEvent from '@testing-library/user-event';
import { searchHighlightManager } from '$lib/managers/search-highlight-manager.svelte';
import { renderWithTooltips } from '$tests/helpers';
import { assetFactory } from '@test-data/factories/asset-factory';
// fork: meaning highlight
import DetailPanelDescription from './DetailPanelDescription.svelte';

const url = vi.hoisted(() => ({ value: 'http://localhost/photos/x' }));
const sdk = vi.hoisted(() => ({ updateAsset: vi.fn(), searchDescriptionPassages: vi.fn() }));

vi.mock('$app/state', async (importOriginal) => {
  const original = await importOriginal<typeof import('$app/state')>();
  return {
    ...original,
    page: new Proxy(original.page, {
      get: (target, key) => (key === 'url' ? new URL(url.value) : Reflect.get(target, key)),
    }),
  };
});

vi.mock('@immich/sdk', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@immich/sdk')>()),
  updateAsset: sdk.updateAsset,
  searchDescriptionPassages: sdk.searchDescriptionPassages,
}));

const TEXT = 'Saw Rex. Then the X-rex. Rex again.';
const asset = assetFactory.build({
  id: 'asset-a',
  exifInfo: { description: TEXT },
});

/** happy-dom has no layout: tests set where a click "lands" */
type CaretDocument = { caretPositionFromPoint?: (x: number, y: number) => { offsetNode: Node; offset: number } | null };
const caretDocument = () => document as unknown as CaretDocument;

const current = () => document.querySelector<HTMLElement>('mark[aria-current="true"]')?.dataset.mention;
const editor = () => screen.getByTestId('autogrow-textarea') as HTMLTextAreaElement;
/** the text node inside mention `index` */
const mentionTextNode = (index: number) =>
  document.querySelector(`mark[data-mention="${CSS.escape(String(index))}"]`)!.firstChild!;

describe('DetailPanelDescription mentions', () => {
  beforeAll(() => {
    Element.prototype.scrollIntoView = vi.fn();
  });

  beforeEach(() => {
    sdk.updateAsset.mockReset().mockResolvedValue({});
    vi.spyOn(toastManager, 'primary').mockImplementation(() => {});
    getSelection()?.removeAllRanges();
  });

  afterEach(() => {
    delete caretDocument().caretPositionFromPoint;
    vi.restoreAllMocks();
  });

  it('opened from an all-text search: counts and steps through the mentions', async () => {
    url.value = 'http://localhost/search/photos/asset-a?query=' + encodeURIComponent('{"allText":"rex"}');
    renderWithTooltips(DetailPanelDescription, { asset, isOwner: true });

    expect(screen.getByTestId('description-mentions')).toBeInTheDocument();
    expect(document.querySelectorAll('mark[data-mention]')).toHaveLength(2);
    await waitFor(() => expect(current()).toBe('0'));

    await fireEvent.click(screen.getByTestId('mention-next'));
    await waitFor(() => expect(current()).toBe('1'));
    await fireEvent.keyDown(document, { key: 'n' });
    await waitFor(() => expect(current()).toBe('0'));
    await fireEvent.keyDown(document, { key: 'N', shiftKey: true });
    await waitFor(() => expect(current()).toBe('1'));
  });

  // fork: viewer direct edit
  it('owner: no Edit button; the marked text itself is the editor', () => {
    url.value = 'http://localhost/tags/photos/asset-a?path=Rex';
    renderWithTooltips(DetailPanelDescription, { asset, isOwner: true });

    expect(document.querySelectorAll('mark[data-mention]')).toHaveLength(2);
    expect(screen.queryByTestId('description-edit')).toBeNull();
    expect(screen.queryByRole('button', { name: /edit/i })).toBeNull();
    expect(screen.getByTestId('description-editable')).toHaveAttribute('role', 'textbox');
  });

  it('a click puts the caret at the clicked spot in the text', async () => {
    url.value = 'http://localhost/tags/photos/asset-a?path=Rex';
    renderWithTooltips(DetailPanelDescription, { asset, isOwner: true });

    // the click lands after "R" of the second mention ("Rex again.")
    const node = mentionTextNode(1);
    caretDocument().caretPositionFromPoint = vi.fn(() => ({ offsetNode: node, offset: 1 }));
    await fireEvent.click(screen.getByTestId('description-editable'), { clientX: 10, clientY: 10 });

    const textarea = await screen.findByTestId('autogrow-textarea');
    const expected = TEXT.lastIndexOf('Rex') + 1;
    await waitFor(() => expect(document.activeElement).toBe(textarea));
    expect(textarea).toHaveValue(TEXT);
    expect(editor().selectionStart).toBe(expected);
    expect(editor().selectionEnd).toBe(expected);
    // the counter stays while typing
    expect(screen.getByTestId('mention-bar')).toBeInTheDocument();
  });

  it('a click in plain text (between mentions) maps to the right offset too', async () => {
    url.value = 'http://localhost/tags/photos/asset-a?path=Rex';
    renderWithTooltips(DetailPanelDescription, { asset, isOwner: true });

    // the text node after the first mention: ". Then the X-rex. " - click before "Then"
    // the rendered text must be exactly the description, or offsets drift
    expect(screen.getByTestId('mention-text').textContent).toBe(TEXT);
    const walker = document.createTreeWalker(screen.getByTestId('mention-text'), NodeFilter.SHOW_TEXT);
    let after: Node | null = walker.nextNode();
    while (after && !after.textContent?.startsWith('. Then')) {
      after = walker.nextNode();
    }
    expect(after).not.toBeNull();
    caretDocument().caretPositionFromPoint = vi.fn(() => ({ offsetNode: after!, offset: 2 }));
    await fireEvent.click(screen.getByTestId('description-editable'));

    await waitFor(() => expect(document.activeElement).toBe(editor()));
    expect(editor().selectionStart).toBe(TEXT.indexOf('Then'));
  });

  it('a drag selection carries over as the selected range', async () => {
    url.value = 'http://localhost/tags/photos/asset-a?path=Rex';
    renderWithTooltips(DetailPanelDescription, { asset, isOwner: true });

    const node = mentionTextNode(0);
    getSelection()!.setBaseAndExtent(node, 0, node, 3);
    await fireEvent.click(screen.getByTestId('description-editable'));

    await waitFor(() => expect(document.activeElement).toBe(editor()));
    expect(editor().selectionStart).toBe(TEXT.indexOf('Rex'));
    expect(editor().selectionEnd).toBe(TEXT.indexOf('Rex') + 3);
  });

  it('no caret information: the caret goes to the end', async () => {
    url.value = 'http://localhost/tags/photos/asset-a?path=Rex';
    renderWithTooltips(DetailPanelDescription, { asset, isOwner: true });

    await fireEvent.click(screen.getByTestId('description-editable'));
    await waitFor(() => expect(document.activeElement).toBe(editor()));
    expect(editor().selectionStart).toBe(TEXT.length);
  });

  it('focus out saves the edit and brings the marks back with the new text', async () => {
    const user = userEvent.setup();
    url.value = 'http://localhost/tags/photos/asset-a?path=Rex';
    renderWithTooltips(DetailPanelDescription, { asset, isOwner: true });

    await fireEvent.click(screen.getByTestId('description-editable'));
    await waitFor(() => expect(document.activeElement).toBe(editor()));
    await user.type(editor(), ' Rex once more.');
    await fireEvent.focusOut(editor());

    await waitFor(() =>
      expect(sdk.updateAsset).toHaveBeenCalledWith({
        id: 'asset-a',
        updateAssetDto: { description: TEXT + ' Rex once more.' },
      }),
    );
    expect(await screen.findByTestId('description-editable')).toBeInTheDocument();
    await waitFor(() => expect(document.querySelectorAll('mark[data-mention]')).toHaveLength(3));
    expect(screen.getByTestId('mention-text')).toHaveTextContent(TEXT + ' Rex once more.');
  });

  it('Ctrl+Enter saves and leaves the editor', async () => {
    const user = userEvent.setup();
    url.value = 'http://localhost/tags/photos/asset-a?path=Rex';
    renderWithTooltips(DetailPanelDescription, { asset, isOwner: true });

    await fireEvent.click(screen.getByTestId('description-editable'));
    await waitFor(() => expect(document.activeElement).toBe(editor()));
    await user.type(editor(), '!');
    await user.keyboard('{Control>}{Enter}{/Control}');

    await waitFor(() =>
      expect(sdk.updateAsset).toHaveBeenCalledWith({ id: 'asset-a', updateAssetDto: { description: TEXT + '!' } }),
    );
    expect(await screen.findByTestId('description-editable')).toBeInTheDocument();
  });

  it('focus out without a change does not save', async () => {
    url.value = 'http://localhost/tags/photos/asset-a?path=Rex';
    renderWithTooltips(DetailPanelDescription, { asset, isOwner: true });

    await fireEvent.click(screen.getByTestId('description-editable'));
    await waitFor(() => expect(document.activeElement).toBe(editor()));
    await fireEvent.focusOut(editor());
    expect(await screen.findByTestId('description-editable')).toBeInTheDocument();
    expect(sdk.updateAsset).not.toHaveBeenCalled();
  });

  it('non-owner: read-only marked text, clicking does not open an editor', async () => {
    url.value = 'http://localhost/tags/photos/asset-a?path=Rex';
    renderWithTooltips(DetailPanelDescription, { asset, isOwner: false });

    expect(document.querySelectorAll('mark[data-mention]')).toHaveLength(2);
    expect(screen.queryByTestId('description-editable')).toBeNull();
    await fireEvent.click(screen.getByTestId('mention-text'));
    expect(screen.queryByTestId('autogrow-textarea')).toBeNull();
    expect(screen.queryByRole('button', { name: /edit/i })).toBeNull();
  });

  it('opened elsewhere: unchanged textarea, no counter', () => {
    url.value = 'http://localhost/photos/asset-a';
    renderWithTooltips(DetailPanelDescription, { asset, isOwner: true });
    expect(screen.queryByTestId('description-mentions')).toBeNull();
    expect(screen.getByTestId('autogrow-textarea')).toBeInTheDocument();
  });

  // fork: search groups, meaning highlight - synthetic text only
  describe('opened from the grouped all-text results', () => {
    const searchUrl = (query: string) =>
      'http://localhost/search/photos/asset-a?query=' + encodeURIComponent(JSON.stringify({ allText: query }));
    afterEach(() => searchHighlightManager.begin(undefined));

    it('a page of the contains group marks the term inside longer words', () => {
      url.value = searchUrl('rex');
      searchHighlightManager.begin('rex', () => 'partial');
      renderWithTooltips(DetailPanelDescription, { asset, isOwner: false });
      expect([...document.querySelectorAll('mark[data-mention]')].map((mark) => mark.textContent)).toEqual([
        'Rex',
        'rex', // inside "X-rex": the letters and digits around the term, not across the hyphen
        'Rex',
      ]);
    });

    it('a related page marks its passage closest in meaning, asking for it when not known yet', async () => {
      url.value = searchUrl('rex');
      const start = TEXT.indexOf('Then');
      const end = TEXT.indexOf(' Rex again');
      sdk.searchDescriptionPassages.mockResolvedValue({
        items: [{ assetId: 'asset-a', start, end, text: TEXT.slice(start, end), score: 0.5 }],
      });
      searchHighlightManager.begin('rex', () => 'related');
      renderWithTooltips(DetailPanelDescription, { asset, isOwner: false });
      await waitFor(() => expect(document.querySelector('mark[data-passage]')).not.toBeNull());
      expect(sdk.searchDescriptionPassages).toHaveBeenCalledWith({
        descriptionPassagesDto: { query: 'rex', assetIds: ['asset-a'] },
      });
      expect([...document.querySelectorAll('mark[data-passage]')].map((mark) => mark.textContent).join('')).toBe(
        'Then the X-rex.',
      );
      // whole-word mentions stay marked as before
      expect(document.querySelectorAll('mark[data-mention]')).toHaveLength(2);
    });

    // a page found by a tag (none of the search words in its text) shows its closest part too
    it('a page whose text holds none of the search words marks its passage closest in meaning', async () => {
      url.value = searchUrl('moon');
      const start = TEXT.indexOf('Then');
      const end = TEXT.indexOf(' Rex again');
      sdk.searchDescriptionPassages.mockReset().mockResolvedValue({
        items: [{ assetId: 'asset-a', start, end, text: TEXT.slice(start, end), score: 0.5 }],
      });
      searchHighlightManager.begin('moon', () => 'word');
      renderWithTooltips(DetailPanelDescription, { asset, isOwner: false });
      await waitFor(() => expect(document.querySelector('mark[data-passage]')).not.toBeNull());
      expect(sdk.searchDescriptionPassages).toHaveBeenCalledWith({
        descriptionPassagesDto: { query: 'moon', assetIds: ['asset-a'] },
      });
      expect([...document.querySelectorAll('mark[data-passage]')].map((mark) => mark.textContent).join('')).toBe(
        'Then the X-rex.',
      );
      expect(document.querySelectorAll('mark[data-mention]')).toHaveLength(0);
    });

    it('a page that holds a search word asks for no passage', async () => {
      sdk.searchDescriptionPassages.mockReset().mockResolvedValue({ items: [] });
      url.value = searchUrl('rex');
      searchHighlightManager.begin('rex', () => 'word');
      renderWithTooltips(DetailPanelDescription, { asset, isOwner: false });
      expect(document.querySelectorAll('mark[data-mention]')).toHaveLength(2);
      await new Promise((resolve) => setTimeout(resolve, 120));
      expect(sdk.searchDescriptionPassages).not.toHaveBeenCalled();
    });

    it('with the meaning search off no page asks for a passage', async () => {
      sdk.searchDescriptionPassages.mockReset().mockResolvedValue({ items: [] });
      url.value = searchUrl('moon');
      searchHighlightManager.begin('moon', () => 'word', { passages: false });
      renderWithTooltips(DetailPanelDescription, { asset, isOwner: false });
      await new Promise((resolve) => setTimeout(resolve, 120));
      expect(sdk.searchDescriptionPassages).not.toHaveBeenCalled();
      expect(document.querySelector('mark[data-passage]')).toBeNull();
    });

    it('another search page shows no passage and whole words only', () => {
      url.value = searchUrl('sun');
      searchHighlightManager.begin('rex', () => 'partial');
      renderWithTooltips(DetailPanelDescription, { asset, isOwner: false });
      expect(document.querySelector('mark[data-passage]')).toBeNull();
      expect(document.querySelectorAll('mark[data-mention]')).toHaveLength(0);
    });
  });
});
