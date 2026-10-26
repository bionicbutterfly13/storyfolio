import { fireEvent, render } from '@testing-library/svelte';
import userEvent from '@testing-library/user-event';
import { getIntersectionObserverMock } from '$lib/__mocks__/intersection-observer.mock';
import Thumbnail from '$lib/components/assets/thumbnail/Thumbnail.svelte';
import { getTabbable } from '$lib/utils/focus-util';
import { toTimelineAsset } from '$lib/utils/timeline-util';
import { assetFactory } from '@test-data/factories/asset-factory';

vi.mock('$lib/utils/navigation', () => ({
  currentUrlReplaceAssetId: vi.fn(),
  isSharedLinkRoute: vi.fn().mockReturnValue(false),
}));

vi.hoisted(() => {
  Object.defineProperty(globalThis, 'matchMedia', {
    writable: true,
    enumerable: true,
    value: vi.fn().mockImplementation(function (query) {
      return {
        matches: false,
        media: query,
        onchange: null,
        addListener: vi.fn(), // deprecated
        removeListener: vi.fn(), // deprecated
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        dispatchEvent: vi.fn(),
      };
    }),
  });
});

describe('Thumbnail component', () => {
  it('shows an accessible, tabbable checkbox before hover when requested', async () => {
    const asset = toTimelineAsset(assetFactory.build());
    const onSelect = vi.fn();
    const onClick = vi.fn();
    const sut = render(Thumbnail, { asset, showSelectCheckbox: true, onSelect, onClick });
    const checkbox = sut.getByRole('checkbox');
    expect(checkbox).toHaveAccessibleName();
    expect(checkbox).toHaveAttribute('tabindex', '0');
    expect(checkbox).toHaveAttribute('aria-checked', 'false');

    await fireEvent.click(checkbox);
    expect(onSelect).toHaveBeenCalledExactlyOnceWith(asset);
    expect(onClick).not.toHaveBeenCalled();

    await sut.rerender({ asset, showSelectCheckbox: true, selected: true, onSelect, onClick });
    expect(sut.getByRole('checkbox')).toHaveAttribute('aria-checked', 'true');
  });

  it.each([' ', '{Enter}'])('selects once with the keyboard using %s without opening the viewer', async (key) => {
    const asset = toTimelineAsset(assetFactory.build());
    const onSelect = vi.fn();
    const onClick = vi.fn();
    const sut = render(Thumbnail, { asset, showSelectCheckbox: true, onSelect, onClick });
    sut.getByRole('checkbox').focus();
    await userEvent.keyboard(key);
    expect(onSelect).toHaveBeenCalledExactlyOnceWith(asset);
    expect(onClick).not.toHaveBeenCalled();
  });

  it('keeps ordinary image clicks and the default hover-only behavior', async () => {
    const asset = toTimelineAsset(assetFactory.build());
    const onClick = vi.fn();
    const sut = render(Thumbnail, { asset, onClick });
    expect(sut.queryByRole('checkbox')).toBeNull();
    await fireEvent.click(sut.getByRole('link'));
    expect(onClick).toHaveBeenCalledExactlyOnceWith(asset);
  });

  it('does not expose a persistent checkbox for readonly assets', () => {
    const sut = render(Thumbnail, {
      asset: toTimelineAsset(assetFactory.build()),
      showSelectCheckbox: true,
      readonly: true,
    });
    expect(sut.queryByRole('checkbox')).toBeNull();
  });

  beforeAll(() => {
    vi.stubGlobal('IntersectionObserver', getIntersectionObserverMock());
  });

  it('should only contain a single tabbable element (the container)', () => {
    const asset = assetFactory.build({ originalPath: 'image.jpg', originalMimeType: 'image/jpeg' });
    const { baseElement } = render(Thumbnail, {
      asset,
      selected: true,
    });

    const container = baseElement.querySelector('[data-thumbnail-focus-container]');
    expect(container).not.toBeNull();
    expect(container!.getAttribute('tabindex')).toBe('0');

    // Guarding against inserting extra tabbable elements in future in <Thumbnail/>
    const tabbables = getTabbable(container!);
    expect(tabbables.length).toBe(0);
  });

  it('shows thumbhash while image is loading', () => {
    const asset = assetFactory.build({ originalPath: 'image.jpg', originalMimeType: 'image/jpeg' });
    const sut = render(Thumbnail, {
      asset,
      selected: true,
    });

    const thumbhash = sut.getByTestId('thumbhash');
    expect(thumbhash).not.toBeFalsy();
  });

  it('loads the new thumbnail when an edit changes the thumbhash', async () => {
    const asset = toTimelineAsset(assetFactory.build({ thumbhash: 'before' }));
    const sut = render(Thumbnail, { asset });
    const cacheKey = () => new URL(sut.container.querySelector('img')!.src).searchParams.get('c');
    expect(cacheKey()).toBe('before');

    await sut.rerender({ asset: { ...asset, thumbhash: 'after' } });

    expect(cacheKey()).toBe('after');
  });
});
