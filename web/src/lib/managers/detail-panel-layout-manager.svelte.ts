// fork: per-browser choice between the new "Tags" info-panel layout and the upstream "Classic" one.
// Stored in localStorage only (no server preference, no migration).
import { PersistedLocalStorage } from '$lib/utils/persisted';

export enum DetailPanelLayout {
  Tags = 'tags',
  Classic = 'classic',
}

export const DETAIL_PANEL_LAYOUT_KEY = 'asset-viewer-detail-panel-layout';

const isLayout = (value: unknown): value is DetailPanelLayout =>
  value === DetailPanelLayout.Tags || value === DetailPanelLayout.Classic;

class DetailPanelLayoutManager {
  #layout = new PersistedLocalStorage<DetailPanelLayout>(DETAIL_PANEL_LAYOUT_KEY, DetailPanelLayout.Tags, {
    // plain string so a hand-edited / garbage value falls back to the default instead of throwing in JSON.parse
    serializer: { stringify: (value) => value, parse: (text) => text as DetailPanelLayout },
    valid: isLayout,
  });

  get layout() {
    return this.#layout.current;
  }

  set layout(value: DetailPanelLayout) {
    this.#layout.current = value;
  }

  get isClassic() {
    return this.layout === DetailPanelLayout.Classic;
  }
}

export const detailPanelLayoutManager = new DetailPanelLayoutManager();
