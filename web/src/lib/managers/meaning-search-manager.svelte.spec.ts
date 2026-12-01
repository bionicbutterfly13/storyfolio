// fork: meaning search - the top-bar switch that adds the pages closest in meaning under the text results
import { meaningSearchManager } from '$lib/managers/meaning-search-manager.svelte';

describe('meaningSearchManager', () => {
  beforeEach(() => {
    localStorage.clear();
    meaningSearchManager.reload();
  });

  it('is on by default', () => {
    expect(meaningSearchManager.enabled).toBe(true);
  });

  it('toggles and keeps the choice for this browser', () => {
    meaningSearchManager.toggle();
    expect(meaningSearchManager.enabled).toBe(false);
    expect(localStorage.getItem('meaning-search')).toBe('off');
    meaningSearchManager.reload();
    expect(meaningSearchManager.enabled).toBe(false);
    meaningSearchManager.toggle();
    expect(meaningSearchManager.enabled).toBe(true);
    expect(localStorage.getItem('meaning-search')).toBe('on');
  });

  it('reads anything but "off" as on', () => {
    localStorage.setItem('meaning-search', 'maybe');
    meaningSearchManager.reload();
    expect(meaningSearchManager.enabled).toBe(true);
  });
});
