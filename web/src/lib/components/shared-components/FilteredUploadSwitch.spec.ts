import { fireEvent, render, screen } from '@testing-library/svelte';
import { init, register, waitLocale } from 'svelte-i18n';
import { get } from 'svelte/store';
import { filteredUploadEnabled } from '$lib/stores/filtered-upload.store';
import FilteredUploadSwitch from './FilteredUploadSwitch.svelte';

describe('FilteredUploadSwitch', () => {
  beforeAll(async () => {
    await init({ fallbackLocale: 'en-US' });
    register('en-US', () => import('$i18n/en.json'));
    await waitLocale('en-US');
  });

  afterEach(() => {
    filteredUploadEnabled.set(false);
  });

  it('is off by default', async () => {
    localStorage.removeItem('filtered-upload');
    vi.resetModules();
    const { filteredUploadEnabled: fresh } = await import('$lib/stores/filtered-upload.store');
    expect(get(fresh)).toBe(false);
  });

  it('renders off with its label', () => {
    render(FilteredUploadSwitch, {});

    const toggle = screen.getByRole('switch', { name: 'Filtered upload' });
    expect(toggle).toHaveAttribute('aria-checked', 'false');
    expect(screen.getByText('Filtered upload')).toBeInTheDocument();
  });

  it('turns on and persists the choice', async () => {
    render(FilteredUploadSwitch, {});

    await fireEvent.click(screen.getByRole('switch', { name: 'Filtered upload' }));

    expect(get(filteredUploadEnabled)).toBe(true);
    expect(localStorage.getItem('filtered-upload')).toBe('true');
    expect(screen.getByRole('switch', { name: 'Filtered upload' })).toHaveAttribute('aria-checked', 'true');
  });

  it('reflects a stored on state and can hide the label', () => {
    filteredUploadEnabled.set(true);
    render(FilteredUploadSwitch, { showLabel: false });

    expect(screen.getByRole('switch', { name: 'Filtered upload' })).toHaveAttribute('aria-checked', 'true');
    expect(screen.queryByText('Filtered upload')).not.toBeInTheDocument();
  });
});
