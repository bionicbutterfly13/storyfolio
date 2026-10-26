// fork: find similar. Selections can be thousands of IDs, so they travel via sessionStorage instead of the URL.
import { goto } from '$app/navigation';
import { Route } from '$lib/route';

const storageKey = (ref: string) => `immich-find-similar:${ref}`;

export const startFindSimilar = async (assetIds: string[]) => {
  const ref = crypto.randomUUID().slice(0, 8);
  sessionStorage.setItem(storageKey(ref), JSON.stringify(assetIds));
  await goto(Route.findSimilar({ ref }));
};

export const getFindSimilarReference = (ref: string): string[] | undefined => {
  try {
    const value = JSON.parse(sessionStorage.getItem(storageKey(ref)) ?? 'null');
    return Array.isArray(value) && value.every((id) => typeof id === 'string') ? value : undefined;
  } catch {
    return undefined;
  }
};
