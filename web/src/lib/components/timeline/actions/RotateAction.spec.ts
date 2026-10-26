import { AssetEditAction, type AssetEditsCreateDto, type AssetResponseDto } from '@immich/sdk';
import { toastManager } from '@immich/ui';
import { fireEvent, waitFor } from '@testing-library/svelte';
import { sdkMock } from '$lib/__mocks__/sdk.mock';
import RotateAction from '$lib/components/timeline/actions/RotateAction.svelte';
import { assetMultiSelectManager } from '$lib/managers/asset-multi-select-manager.svelte';
import { eventManager } from '$lib/managers/event-manager.svelte';
import type { TimelineAsset } from '$lib/managers/timeline-manager/types';
import { waitForWebsocketEvent } from '$lib/stores/websocket';
import { handleError } from '$lib/utils/handle-error';
import { renderWithTooltips } from '$tests/helpers';
import { assetFactory, timelineAssetFactory } from '@test-data/factories/asset-factory';

vi.mock('$lib/utils/handle-error', () => ({ handleError: vi.fn() }));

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
    unmount: () => sut.unmount(),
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
    sdkMock.removeAssetEdits.mockResolvedValue(undefined as never);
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
    let saved: AssetEditsCreateDto['edits'] = [];
    sdkMock.getAssetEdits.mockImplementation(() =>
      Promise.resolve({ assetId: asset.id, edits: saved.map((edit, i) => ({ id: `e${i}`, ...edit })) }),
    );
    // A slow save makes the second click land while the first is still in flight
    sdkMock.editAsset.mockImplementation(async ({ assetEditsCreateDto }) => {
      await new Promise((resolve) => setTimeout(resolve, 20));
      saved = assetEditsCreateDto.edits;
      return { assetId: asset.id, edits: [] };
    });

    const { right } = setup([asset]);
    await right();
    await right();

    await waitFor(() => expect(sdkMock.editAsset).toHaveBeenCalledTimes(2));
    expect(saved).toEqual([rotate(180)]);
  });

  it('does not refresh the thumbnail until the edited thumbnail is ready', async () => {
    const asset = image();
    const original = asset.thumbhash;
    let ready!: () => void;
    vi.mocked(waitForWebsocketEvent).mockReturnValue(
      new Promise((resolve) => (ready = () => resolve([] as never))) as never,
    );
    await setup([asset]).right();

    await waitFor(() => expect(sdkMock.editAsset).toHaveBeenCalledOnce());
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(sdkMock.getAssetInfo).not.toHaveBeenCalled();
    expect(asset.thumbhash).toBe(original);

    ready();
    await waitFor(() => expect(asset.thumbhash).toBe(`new-${asset.id}`));
  });

  it('counts a saved rotation as done and refreshes when the thumbnail event times out', async () => {
    const asset = image();
    vi.mocked(waitForWebsocketEvent).mockRejectedValue(new Error('Timeout'));
    await setup([asset]).right();

    await waitFor(() => expect(toastManager.primary).toHaveBeenCalledOnce());
    expect(asset.thumbhash).toBe(`new-${asset.id}`);
    expect(toastManager.warning).not.toHaveBeenCalled();
    expect(handleError).not.toHaveBeenCalled();
  });

  // The unhandled-rejection guard on the thumbnail wait can't be observed here: Vitest attaches its own
  // handler to promises returned by mocks. The wait settles to true/false in RotateAction instead.
  it('reports a rejected edit as an error and not as rotated', async () => {
    const asset = image();
    vi.mocked(waitForWebsocketEvent).mockReturnValue(
      new Promise((_, reject) => setTimeout(() => reject(new Error('Timeout')), 10)) as never,
    );
    sdkMock.editAsset.mockRejectedValue(new Error('Editing GIF images is not supported'));
    await setup([asset]).right();

    await waitFor(() => expect(handleError).toHaveBeenCalledOnce());
    expect(toastManager.primary).not.toHaveBeenCalled();
    expect(sdkMock.getAssetInfo).not.toHaveBeenCalled();
  });

  it('keeps rotations in order when the toolbar is recreated mid-save', async () => {
    const asset = image();
    let saved: AssetEditsCreateDto['edits'] = [];
    sdkMock.getAssetEdits.mockImplementation(() =>
      Promise.resolve({ assetId: asset.id, edits: saved.map((edit, i) => ({ id: `e${i}`, ...edit })) }),
    );
    sdkMock.editAsset.mockImplementation(async ({ assetEditsCreateDto }) => {
      await new Promise((resolve) => setTimeout(resolve, 20));
      saved = assetEditsCreateDto.edits;
      return { assetId: asset.id, edits: [] };
    });

    const first = setup([asset]);
    await first.right();
    first.unmount();
    assetMultiSelectManager.clear();
    await setup([asset]).right();

    await waitFor(() => expect(sdkMock.editAsset).toHaveBeenCalledTimes(2));
    expect(saved).toEqual([rotate(180)]);
  });
});
