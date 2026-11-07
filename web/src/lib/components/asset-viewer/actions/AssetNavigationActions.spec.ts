import { fireEvent, render } from '@testing-library/svelte';
import NextAssetAction from './NextAssetAction.svelte';
import PreviousAssetAction from './PreviousAssetAction.svelte';

const getButton = (container: HTMLElement) => container.querySelector('button')!;

describe('NextAssetAction / PreviousAssetAction sequence navigation', () => {
  it('CRITICAL: a plain click and plain ArrowRight keep result-set navigation', async () => {
    const onNextAsset = vi.fn();
    const onNextInSequence = vi.fn();
    const { container } = render(NextAssetAction, { onNextAsset, onNextInSequence });

    await fireEvent.click(getButton(container));
    await fireEvent.keyDown(document, { key: 'ArrowRight' });

    expect(onNextAsset).toHaveBeenCalledTimes(2);
    expect(onNextInSequence).not.toHaveBeenCalled();
  });

  it('CRITICAL: a plain click and plain ArrowLeft keep result-set navigation', async () => {
    const onPreviousAsset = vi.fn();
    const onPreviousInSequence = vi.fn();
    const { container } = render(PreviousAssetAction, { onPreviousAsset, onPreviousInSequence });

    await fireEvent.click(getButton(container));
    await fireEvent.keyDown(document, { key: 'ArrowLeft' });

    expect(onPreviousAsset).toHaveBeenCalledTimes(2);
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

  it('a sequence-only button is dimmed and registers no plain arrow shortcut', async () => {
    const onNextAsset = vi.fn();
    const onNextInSequence = vi.fn();
    const { container } = render(NextAssetAction, { onNextAsset, onNextInSequence, sequenceOnly: true });

    await fireEvent.keyDown(document, { key: 'ArrowRight' });
    expect(onNextAsset).not.toHaveBeenCalled();
    expect(getButton(container).classList.contains('opacity-40')).toBe(true);

    await fireEvent.click(getButton(container), { metaKey: true });
    expect(onNextInSequence).toHaveBeenCalledOnce();
  });
});
