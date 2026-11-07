import { fireEvent, render } from '@testing-library/svelte';
import NextAssetAction from './NextAssetAction.svelte';
import PreviousAssetAction from './PreviousAssetAction.svelte';

const getButton = (container: HTMLElement) => container.querySelector('button')!;

describe('NextAssetAction / PreviousAssetAction sequence navigation', () => {
  it('CRITICAL: plain click, ArrowRight and d keep result-set navigation', async () => {
    const onNextAsset = vi.fn();
    const onNextInSequence = vi.fn();
    const { container } = render(NextAssetAction, { onNextAsset, onNextInSequence });

    await fireEvent.click(getButton(container));
    await fireEvent.keyDown(document, { key: 'ArrowRight' });
    await fireEvent.keyDown(document, { key: 'd' });

    expect(onNextAsset).toHaveBeenCalledTimes(3);
    expect(onNextInSequence).not.toHaveBeenCalled();
  });

  it('CRITICAL: plain click, ArrowLeft and a keep result-set navigation', async () => {
    const onPreviousAsset = vi.fn();
    const onPreviousInSequence = vi.fn();
    const { container } = render(PreviousAssetAction, { onPreviousAsset, onPreviousInSequence });

    await fireEvent.click(getButton(container));
    await fireEvent.keyDown(document, { key: 'ArrowLeft' });
    await fireEvent.keyDown(document, { key: 'a' });

    expect(onPreviousAsset).toHaveBeenCalledTimes(3);
    expect(onPreviousInSequence).not.toHaveBeenCalled();
  });

  it('CRITICAL: modifier + arrow keys never trigger sequence navigation', async () => {
    const onNextAsset = vi.fn();
    const onNextInSequence = vi.fn();
    const onPreviousAsset = vi.fn();
    const onPreviousInSequence = vi.fn();
    render(NextAssetAction, { onNextAsset, onNextInSequence });
    render(PreviousAssetAction, { onPreviousAsset, onPreviousInSequence });

    for (const modifier of [{ metaKey: true }, { ctrlKey: true }, { altKey: true }]) {
      await fireEvent.keyDown(document, { key: 'ArrowRight', ...modifier });
      await fireEvent.keyDown(document, { key: 'ArrowLeft', ...modifier });
    }

    expect(onNextInSequence).not.toHaveBeenCalled();
    expect(onPreviousInSequence).not.toHaveBeenCalled();
  });

  it('Command-click on next jumps to the sequence neighbour and prevents the default', () => {
    const onNextAsset = vi.fn();
    const onNextInSequence = vi.fn();
    const { container } = render(NextAssetAction, { onNextAsset, onNextInSequence });

    const event = new MouseEvent('click', { metaKey: true, bubbles: true, cancelable: true });
    getButton(container).dispatchEvent(event);

    expect(onNextInSequence).toHaveBeenCalledOnce();
    expect(onNextAsset).not.toHaveBeenCalled();
    expect(event.defaultPrevented).toBe(true);
  });

  it('Command-click on previous jumps to the sequence neighbour', async () => {
    const onPreviousAsset = vi.fn();
    const onPreviousInSequence = vi.fn();
    const { container } = render(PreviousAssetAction, { onPreviousAsset, onPreviousInSequence });

    await fireEvent.click(getButton(container), { metaKey: true });

    expect(onPreviousInSequence).toHaveBeenCalledOnce();
    expect(onPreviousAsset).not.toHaveBeenCalled();
  });

  it('Ctrl-click does NOT trigger sequence navigation and is not prevented', async () => {
    const onNextAsset = vi.fn();
    const onNextInSequence = vi.fn();
    const { container } = render(NextAssetAction, { onNextAsset, onNextInSequence });

    const event = new MouseEvent('click', { ctrlKey: true, bubbles: true, cancelable: true });
    getButton(container).dispatchEvent(event);
    await fireEvent.contextMenu(getButton(container));

    expect(onNextInSequence).not.toHaveBeenCalled();
    expect(onNextAsset).toHaveBeenCalledOnce();
    expect(event.defaultPrevented).toBe(false);
  });

  it('Command-click falls back to the plain handler when sequence navigation is off', async () => {
    const onNextAsset = vi.fn();
    const { container } = render(NextAssetAction, { onNextAsset });

    await fireEvent.click(getButton(container), { metaKey: true });

    expect(onNextAsset).toHaveBeenCalledOnce();
  });

  it('a normal button keeps its label and has no ⌘-click hint', () => {
    const { container } = render(NextAssetAction, { onNextAsset: vi.fn(), onNextInSequence: vi.fn() });
    const button = getButton(container);

    expect(button.getAttribute('aria-label')).toBe('view_next_asset');
    expect(button.hasAttribute('title')).toBe(false);
    expect(button.hasAttribute('aria-disabled')).toBe(false);
    expect(button.classList.contains('opacity-60')).toBe(false);
  });

  it('a sequence-only button is dimmed, aria-disabled, labelled with the hint, and only Command-click acts', async () => {
    const onPreviousAsset = vi.fn();
    const onPreviousInSequence = vi.fn();
    const { container } = render(PreviousAssetAction, { onPreviousAsset, onPreviousInSequence, sequenceOnly: true });
    const button = getButton(container);

    expect(button.classList.contains('opacity-60')).toBe(true);
    expect(button.getAttribute('aria-disabled')).toBe('true');
    expect(button.getAttribute('aria-label')).toBe('sequence_nav_previous_hint');
    expect(button.getAttribute('title')).toBe('sequence_nav_previous_hint');

    await fireEvent.keyDown(document, { key: 'ArrowLeft' });
    await fireEvent.keyDown(document, { key: 'a' });
    await fireEvent.click(button);
    expect(onPreviousAsset).not.toHaveBeenCalled();
    expect(onPreviousInSequence).not.toHaveBeenCalled();

    await fireEvent.click(button, { metaKey: true });
    expect(onPreviousInSequence).toHaveBeenCalledOnce();
  });
});
