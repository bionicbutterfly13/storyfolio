// fork: chrono arrows - the ⋮ menu item flips the arrow mode; its label names the alternative.
import '@testing-library/jest-dom';
import { fireEvent, waitFor } from '@testing-library/svelte';
import { getResizeObserverMock } from '$lib/__mocks__/resize-observer.mock';
import AssetViewerNavBar from '$lib/components/asset-viewer/AssetViewerNavBar.svelte';
import { authManager } from '$lib/managers/auth-manager.svelte';
import {
  VIEWER_ARROW_MODE_STORAGE_KEY,
  ViewerArrowMode,
  viewerArrowModeManager,
} from '$lib/managers/viewer-arrow-mode-manager.svelte';
import { renderWithTooltips } from '$tests/helpers';
import { assetFactory } from '@test-data/factories/asset-factory';
import { preferencesFactory } from '@test-data/factories/preferences-factory';

vi.mock(import('$lib/managers/feature-flags-manager.svelte'), function () {
  return {
    featureFlagsManager: {
      init: vi.fn(),
      loadFeatureFlags: vi.fn(),
      value: { smartSearch: true, trash: true },
    } as never,
  };
});

vi.setConfig({ testTimeout: 60_000 });

describe('viewer overflow menu arrow mode item (fork: chrono arrows)', () => {
  const props = {
    preAction: () => {},
    onAction: () => {},
    onClose: () => {},
    isPlayingOriginalVideo: false,
    setPlayOriginalVideo: () => {},
  };

  beforeAll(() => {
    Element.prototype.animate = vi.fn().mockImplementation(() => ({ cancel: () => {} }));
    vi.stubGlobal('ResizeObserver', getResizeObserverMock());
  });

  beforeEach(() => {
    localStorage.clear();
    viewerArrowModeManager.reload();
    authManager.setPreferences(preferencesFactory.build({ cast: { gCastEnabled: false } }));
  });

  afterEach(() => authManager.reset());

  it('offers Follow grid order by default, flips and persists the mode, then offers By date', async () => {
    const asset = assetFactory.build({ isTrashed: false });
    const { getByLabelText, findByText, queryByText } = renderWithTooltips(AssetViewerNavBar, { asset, ...props });

    await fireEvent.click(getByLabelText('more'));
    await fireEvent.click(await findByText('viewer_arrows_follow_grid_order'));
    expect(viewerArrowModeManager.mode).toBe(ViewerArrowMode.GridOrder);
    expect(localStorage.getItem(VIEWER_ARROW_MODE_STORAGE_KEY)).toBe(ViewerArrowMode.GridOrder);

    await waitFor(() => expect(queryByText('viewer_arrows_follow_grid_order')).not.toBeInTheDocument());
    await fireEvent.click(getByLabelText('more'));
    await fireEvent.click(await findByText('viewer_arrows_by_date'));
    expect(viewerArrowModeManager.mode).toBe(ViewerArrowMode.ByDate);
    expect(localStorage.getItem(VIEWER_ARROW_MODE_STORAGE_KEY)).toBe(ViewerArrowMode.ByDate);
  });
});
