import {
  getAssetsByOriginalPath,
  getUniqueOriginalPaths,
  /**
   * TODO: Incorrect type
   */
  type AssetResponseDto,
  JournalFilter,
} from '@immich/sdk';
import { eventManager } from '$lib/managers/event-manager.svelte';
import { TreeNode } from '$lib/utils/tree-utils';

// fork: journal filter
const journalParam = (journal?: JournalFilter) => (journal && journal !== JournalFilter.All ? { journal } : {});
const assetCacheKey = (path: string, journal?: JournalFilter) =>
  journal && journal !== JournalFilter.All ? `${path}\u{0}${journal}` : path;

type AssetCache = {
  [path: string]: AssetResponseDto[];
};

class FoldersStore {
  folders = $state.raw<TreeNode | null>(null);
  private initialized = false;
  private assets = $state<AssetCache>({});

  constructor() {
    eventManager.on({
      AuthLogout: () => this.clearCache(),
    });
  }

  async fetchTree(): Promise<TreeNode> {
    if (this.initialized) {
      return this.folders!;
    }
    this.folders = TreeNode.fromPaths(await getUniqueOriginalPaths());
    this.folders.collapse();
    this.initialized = true;
    return this.folders;
  }

  bustAssetCache() {
    this.assets = {};
  }

  // fork: journal filter - `journal` (none for All) is part of the request and of the cache key; All is today's request
  async refreshAssetsByPath(path: string, journal?: JournalFilter) {
    return (this.assets[assetCacheKey(path, journal)] = await getAssetsByOriginalPath({
      path,
      ...journalParam(journal),
    }));
  }

  async fetchAssetsByPath(path: string, journal?: JournalFilter) {
    return (this.assets[assetCacheKey(path, journal)] ??= await getAssetsByOriginalPath({
      path,
      ...journalParam(journal),
    }));
  }

  clearCache() {
    this.initialized = false;
    this.assets = {};
    this.folders = null;
  }
}

export const foldersStore = new FoldersStore();
