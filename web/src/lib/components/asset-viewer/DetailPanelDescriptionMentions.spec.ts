// fork: search results view - the viewer's description panel, opened from a search
import '@testing-library/jest-dom';
import { renderWithTooltips } from '$tests/helpers';
import { fireEvent, screen, waitFor } from '@testing-library/svelte';
import { assetFactory } from '@test-data/factories/asset-factory';
import DetailPanelDescription from './DetailPanelDescription.svelte';

const url = vi.hoisted(() => ({ value: 'http://localhost/photos/x' }));

vi.mock('$app/state', async (importOriginal) => {
  const original = await importOriginal<typeof import('$app/state')>();
  return {
    ...original,
    page: new Proxy(original.page, {
      get: (target, key) => (key === 'url' ? new URL(url.value) : Reflect.get(target, key)),
    }),
  };
});

const asset = assetFactory.build({
  id: 'asset-a',
  exifInfo: { description: 'Saw Rex. Then the X-rex. Rex again.' },
});

describe('DetailPanelDescription mentions', () => {
  beforeAll(() => {
    Element.prototype.scrollIntoView = vi.fn();
  });

  it('opened from an all-text search: counts and steps through the mentions', async () => {
    url.value = 'http://localhost/search/photos/asset-a?query=' + encodeURIComponent('{"allText":"rex"}');
    renderWithTooltips(DetailPanelDescription, { asset, isOwner: true });

    expect(screen.getByTestId('description-mentions')).toBeInTheDocument();
    expect(document.querySelectorAll('mark[data-mention]')).toHaveLength(2);
    const current = () => document.querySelector('mark[aria-current="true"]')?.getAttribute('data-mention');
    await waitFor(() => expect(current()).toBe('0'));

    await fireEvent.click(screen.getByTestId('mention-next'));
    await waitFor(() => expect(current()).toBe('1'));
    await fireEvent.keyDown(document, { key: 'n' });
    await waitFor(() => expect(current()).toBe('0'));
    await fireEvent.keyDown(document, { key: 'N', shiftKey: true });
    await waitFor(() => expect(current()).toBe('1'));
  });

  it('opened from a tag view: uses the tag name; Edit brings back the textarea', async () => {
    url.value = 'http://localhost/tags/photos/asset-a?path=Rex';
    renderWithTooltips(DetailPanelDescription, { asset, isOwner: true });
    expect(document.querySelectorAll('mark[data-mention]')).toHaveLength(2);
    await fireEvent.click(screen.getByTestId('description-edit'));
    expect(await screen.findByTestId('autogrow-textarea')).toHaveValue('Saw Rex. Then the X-rex. Rex again.');
  });

  it('opened elsewhere: unchanged textarea, no counter', () => {
    url.value = 'http://localhost/photos/asset-a';
    renderWithTooltips(DetailPanelDescription, { asset, isOwner: true });
    expect(screen.queryByTestId('description-mentions')).toBeNull();
    expect(screen.getByTestId('autogrow-textarea')).toBeInTheDocument();
  });
});
