import { QueryParameter } from '$lib/constants';
import { JOURNAL_FILTER_DEPENDENCY, journalFilterManager } from '$lib/managers/journal-filter-manager.svelte';
// fork: journal filter
import { foldersStore } from '$lib/stores/folders.svelte';
import { authenticate } from '$lib/utils/auth';
import { getFormatter } from '$lib/utils/i18n';
import type { PageLoad } from './$types';

// fork: journal filter - the folder's assets come filtered by the global switch; the page re-runs this load
// (invalidate(JOURNAL_FILTER_DEPENDENCY)) when the switch changes, so the old list stays until the new one is in
export const load = (async ({ url, depends }) => {
  depends(JOURNAL_FILTER_DEPENDENCY);
  await authenticate(url);
  const [, $t] = await Promise.all([foldersStore.fetchTree(), getFormatter()]);

  let tree = foldersStore.folders!;
  const path = url.searchParams.get(QueryParameter.PATH);
  if (path) {
    tree = tree.traverse(path);
  } else if (path === null) {
    // If no path is provided, we've just navigated to the folders page.
    // We should bust the asset cache of the folder store, to make sure we don't show stale data
    foldersStore.bustAssetCache();
  }

  // only fetch assets if the folder has assets
  const journalFilter = journalFilterManager.requestFilter; // fork: journal filter (+ messages toggle: wire value)
  const pathAssets = tree.hasAssets ? await foldersStore.fetchAssetsByPath(tree.path, journalFilter) : null;

  return {
    tree,
    pathAssets,
    journalFilter, // fork: journal filter
    meta: {
      title: $t('folders'),
    },
  };
}) satisfies PageLoad;
