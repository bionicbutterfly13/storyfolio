import { get } from 'svelte/store';

const storageKey = 'album-gallery-layouts';
const loadPreferences = () => import('./album-gallery.store');

beforeEach(() => {
  localStorage.clear();
  vi.resetModules();
});

it('defaults every album to calendar without writing a preference', async () => {
  const { albumGalleryLayouts, getAlbumGalleryLayout } = await loadPreferences();
  expect(get(albumGalleryLayouts)).toEqual({});
  expect(getAlbumGalleryLayout('album-a')).toBe('calendar');
  expect(localStorage.getItem(storageKey)).toBeNull();
});

it('persists per-album layouts without changing other albums', async () => {
  const { albumGalleryLayouts, getAlbumGalleryLayout, setAlbumGalleryLayout } = await loadPreferences();
  setAlbumGalleryLayout('album-a', 'gallery');
  setAlbumGalleryLayout('album-b', 'calendar');
  expect(getAlbumGalleryLayout('album-a')).toBe('gallery');
  expect(getAlbumGalleryLayout('album-b')).toBe('calendar');
  expect(getAlbumGalleryLayout('album-c')).toBe('calendar');
  expect(JSON.parse(localStorage.getItem(storageKey)!)).toEqual({ 'album-a': 'gallery', 'album-b': 'calendar' });
  setAlbumGalleryLayout('album-a', 'calendar');
  expect(get(albumGalleryLayouts)).toEqual({ 'album-a': 'calendar', 'album-b': 'calendar' });
});

it('restores a saved layout after the module reloads', async () => {
  const { setAlbumGalleryLayout } = await loadPreferences();
  setAlbumGalleryLayout('album-a', 'gallery');
  vi.resetModules();
  const { getAlbumGalleryLayout } = await loadPreferences();
  expect(getAlbumGalleryLayout('album-a')).toBe('gallery');
});

it.each(['not json', 'null', '[]', '"gallery"', '42'])(
  'defaults to calendar for invalid stored data %s',
  async (value) => {
    localStorage.setItem(storageKey, value);
    const { albumGalleryLayouts, getAlbumGalleryLayout } = await loadPreferences();
    expect(get(albumGalleryLayouts)).toEqual({});
    expect(getAlbumGalleryLayout('album-a')).toBe('calendar');
  },
);

it('keeps valid saved layouts and ignores invalid entries', async () => {
  localStorage.setItem(storageKey, JSON.stringify({ a: 'gallery', b: 'calendar', c: 'invalid', d: null }));
  const { albumGalleryLayouts, getAlbumGalleryLayout } = await loadPreferences();
  expect(get(albumGalleryLayouts)).toEqual({ a: 'gallery', b: 'calendar' });
  expect(getAlbumGalleryLayout('c')).toBe('calendar');
});

it('accepts an explicit store snapshot for reactive component lookups', async () => {
  const { getAlbumGalleryLayout } = await loadPreferences();
  expect(getAlbumGalleryLayout('album-a', { 'album-a': 'gallery' })).toBe('gallery');
  expect(getAlbumGalleryLayout('album-b', { 'album-a': 'gallery' })).toBe('calendar');
});

it('notifies subscribers when a layout changes', async () => {
  const { albumGalleryLayouts, setAlbumGalleryLayout } = await loadPreferences();
  const listener = vi.fn();
  const unsubscribe = albumGalleryLayouts.subscribe(listener);
  setAlbumGalleryLayout('album-a', 'gallery');
  expect(listener).toHaveBeenLastCalledWith({ 'album-a': 'gallery' });
  unsubscribe();
});
