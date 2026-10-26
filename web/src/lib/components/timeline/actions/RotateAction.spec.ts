import { sdkMock } from '$lib/__mocks__/sdk.mock';
import RotateAction from '$lib/components/timeline/actions/RotateAction.svelte';
import { assetMultiSelectManager } from '$lib/managers/asset-multi-select-manager.svelte';
import { eventManager } from '$lib/managers/event-manager.svelte';
import type { TimelineAsset } from '$lib/managers/timeline-manager/types';
import { waitForWebsocketEvent } from '$lib/stores/websocket';
import { AssetEditAction, type AssetResponseDto } from '@immich/sdk';
import { toastManager } from '@immich/ui';
import { assetFactory, timelineAssetFactory } from '@test-data/factories/asset-factory';
import { renderWithTooltips } from '$tests/helpers';
import { fireEvent, waitFor } from '@testing-library/svelte';

vi.mock('$lib/stores/websocket', () => ({
  waitForWebsocketEvent: vi.fn(),
}));

const rotate = (angle: number) => ({ action: AssetEditAction.Rotate, parameters: { angle } });
const crop = { action: AssetEditAction.Crop, parameters: { x: 1, y: 2, width: 30, height: 40 } };

const image = (overrides: Partial<TimelineAsset> = {}) =>
  timelineAssetFactory.build({ isImage: true, isVideo: false, livePhotoVideoId: null, ...overrides });

const setup = (assets: TimelineAsset[]) => {
  assetMultiSelectManager.selectAssets(assets);
  const sut = renderWithTooltips(RotateAction, {});
  return {
    left: () => fireEvent.click(sut.getByLabelText('editor_rotate_left')),
    right: () => fireEvent.click(sut.getByLabelText('editor_rotate_right')),
  };
};

describe('RotateAction', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    assetMultiSelectManager.clear();
    vi.mocked(waitForWebsocketEvent).mockResolvedValue([] as never);
    sdkMock.getAssetEdits.mockImplementation(({ id }) => Promise.resolve({ assetId: id, edits: [] }));
    sdkMock.editAsset.mockImplementation(({ id }) => Promise.resolve({ assetId: id, edits: [] }));
    sdkMock.removeAssetEdits.mockResolvedValue();
    sdkMock.getAssetInfo.mockImplementation(({ id }) =>
      Promise.resolve(assetFactory.build({ id, thumbhash: `new-${id}`, width: 400, height: 200 })),
    );
    vi.spyOn(toastManager, 'primary').mockImplementation(() => {});
    vi.spyOn(toastManager, 'warning').mockImplementation(() => {});
  });

  it('saves a clockwise rotation for each selected image', async () => {
    const assets = [image(), image()];
    await setup(assets).right();

    await waitFor(() => expect(sdkMock.editAsset).toHaveBeenCalledTimes(2));
    for (const { id } of assets) {
      expect(sdkMock.editAsset).toHaveBeenCalledWith({ id, assetEditsCreateDto: { edits: [rotate(90)] } });
    }
    await waitFor(() => expect(toastManager.primary).toHaveBeenCalledOnce());
  });

  it('saves a counterclockwise rotation as 270°', async () => {
    const asset = image();
    await setup([asset]).left();

    await waitFor(() =>
      expect(sdkMock.editAsset).toHaveBeenCalledWith({ id: asset.id, assetEditsCreateDto: { edits: [rotate(270)] } }),
    );
  });

  it('keeps existing crop edits', async () => {
    const asset = image();
    sdkMock.getAssetEdits.mockResolvedValue({ assetId: asset.id, edits: [{ id: 'e1', ...crop }] });
    await setup([asset]).right();

    await waitFor(() =>
      expect(sdkMock.editAsset).toHaveBeenCalledWith({
        id: asset.id,
        assetEditsCreateDto: { edits: [crop, rotate(90)] },
      }),
    );
  });

  it('removes edits when the rotation returns to 0°', async () => {
    const asset = image();
    sdkMock.getAssetEdits.mockResolvedValue({ assetId: asset.id, edits: [{ id: 'e1', ...rotate(90) }] });
    await setup([asset]).left();

    await waitFor(() => expect(sdkMock.removeAssetEdits).toHaveBeenCalledWith({ id: asset.id }));
    expect(sdkMock.editAsset).not.toHaveBeenCalled();
  });

  it('waits for the edited thumbnail, then refreshes the asset and keeps the selection', async () => {
    const asset = image();
    const updates: AssetResponseDto[] = [];
    const unsubscribe = eventManager.on({ AssetUpdate: (update) => void updates.push(update) });
    await setup([asset]).right();

    await waitFor(() => expect(asset.thumbhash).toBe(`new-${asset.id}`));
    expect(waitForWebsocketEvent).toHaveBeenCalledWith('AssetEditReadyV2', expect.any(Function), 30_000);
    expect(asset.ratio).toBe(2);
    expect(updates.map(({ id }) => id)).toEqual([asset.id]);
    expect(assetMultiSelectManager.assets).toHaveLength(1);
    unsubscribe();
  });

  it('skips videos, live photos and panoramas without calling the server', async () => {
    const assets = [
      image({ isImage: false, isVideo: true }),
      image({ livePhotoVideoId: 'video-id' }),
      image({ projectionType: 'EQUIRECTANGULAR' }),
    ];
    await setup(assets).right();

    await waitFor(() => expect(toastManager.warning).toHaveBeenCalledOnce());
    expect(sdkMock.getAssetEdits).not.toHaveBeenCalled();
    expect(toastManager.primary).not.toHaveBeenCalled();
  });

  it('applies rapid clicks in order so each one builds on the last save', async () => {
    const asset = image();
    let saved: { action: AssetEditAction; parameters: object }[] = [];
    sdkMock.getAssetEdits.mockImplementation(() =>
      Promise.resolve({ assetId: asset.id, edits: saved.map((edit, i) => ({ id: `e${i}`, ...edit })) }),
    );
    // A slow save makes the second click land while the first is still in flight
    sdkMock.editAsset.mockImplementation(async ({ assetEditsCreateDto }) => {
      await new Promise((resolve) => setTimeout(resolve, 20));
      saved = assetEditsCreateDto.edits as typeof saved;
      return { assetId: asset.id, edits: [] };
    });

    const { right } = setup([asset]);
    await right();
    await right();

    await waitFor(() => expect(sdkMock.editAsset).toHaveBeenCalledTimes(2));
    expect(saved).toEqual([rotate(180)]);
  });
});
