import { persisted } from 'svelte-persisted-store';
import { get } from 'svelte/store';

export type AlbumGalleryLayout = 'calendar' | 'gallery';
export type AlbumGalleryLayouts = Record<string, AlbumGalleryLayout>;

const parseLayouts = (text: string): AlbumGalleryLayouts => {
  try {
    const value: unknown = JSON.parse(text);
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      return {};
    }
    return Object.fromEntries(
      Object.entries(value).filter(([, layout]) => layout === 'calendar' || layout === 'gallery'),
    );
  } catch {
    return {};
  }
};

export const albumGalleryLayouts = persisted<AlbumGalleryLayouts>(
  'album-gallery-layouts',
  {},
  {
    serializer: { parse: parseLayouts, stringify: JSON.stringify },
  },
);

export const getAlbumGalleryLayout = (
  albumId: string,
  layouts: AlbumGalleryLayouts = get(albumGalleryLayouts),
): AlbumGalleryLayout => (layouts[albumId] === 'gallery' ? 'gallery' : 'calendar');

export const setAlbumGalleryLayout = (albumId: string, layout: AlbumGalleryLayout): void => {
  albumGalleryLayouts.update((layouts) => ({ ...layouts, [albumId]: layout }));
};
