import { modalManager } from '@immich/ui';
import { assetCacheManager } from '$lib/managers/AssetCacheManager.svelte';
import { assetViewerManager } from '$lib/managers/asset-viewer-manager.svelte';
import { downloadManager } from '$lib/managers/download-manager.svelte';
import { searchManager } from '$lib/managers/search-manager.svelte';

const closes = new Set<() => Promise<void>>();
let installed = false;
export const trackVaultModals = () => {
  if (installed) {
    return;
  }
  installed = true;
  // Preserve the native manager's generic API while retaining close handles for body portals.
  modalManager.open = new Proxy(modalManager.open, {
    apply(target, owner, args) {
      const handle = Reflect.apply(target, owner, args) as { onClose: Promise<unknown>; close: () => Promise<void> };
      const close = () => handle.close();
      closes.add(close);
      void handle.onClose.finally(() => closes.delete(close));
      return handle;
    },
  });
};
export const purgeVaultCaches = async () => {
  while (closes.size > 0) {
    const batch = [...closes];
    for (const close of batch) {
      closes.delete(close);
    }
    await Promise.allSettled(batch.map((close) => close()));
  }
  assetViewerManager.clearAsset();
  assetCacheManager.invalidate();
  searchManager.reset();
  downloadManager.clearAll();
};
