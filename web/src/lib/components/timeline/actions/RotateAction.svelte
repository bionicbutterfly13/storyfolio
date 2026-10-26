<script module lang="ts">
  // Shared by every toolbar instance, so a save started before the toolbar was recreated still runs first
  let queue: Promise<void> = Promise.resolve();
</script>

<script lang="ts">
  import { ProjectionType } from '$lib/constants';
  import { eventManager } from '$lib/managers/event-manager.svelte';
  import { assetMultiSelectManager } from '$lib/managers/asset-multi-select-manager.svelte';
  import type { TimelineAsset } from '$lib/managers/timeline-manager/types';
  import { waitForWebsocketEvent } from '$lib/stores/websocket';
  import { addRotationToEdits } from '$lib/utils/editor';
  import { handleError } from '$lib/utils/handle-error';
  import { toTimelineAsset } from '$lib/utils/timeline-util';
  import { editAsset, getAssetEdits, getAssetInfo, removeAssetEdits } from '@immich/sdk';
  import { IconButton, toastManager } from '@immich/ui';
  import { mdiRotateLeft, mdiRotateRight } from '@mdi/js';
  import { t } from 'svelte-i18n';

  const CONCURRENCY = 4;

  // Same limits the server enforces for edits
  const canRotate = (asset: TimelineAsset) =>
    asset.isImage && !asset.livePhotoVideoId && asset.projectionType !== ProjectionType.EQUIRECTANGULAR;

  const rotateAsset = async (asset: TimelineAsset, angle: number) => {
    const { id } = asset;
    const { edits } = await getAssetEdits({ id });
    const nextEdits = addRotationToEdits(edits, angle);

    // Setup the websocket listener before sending the edit request
    const editCompleted = waitForWebsocketEvent('AssetEditReadyV2', (event) => event.asset.id === id, 30_000).then(
      () => true,
      () => false,
    );
    await (nextEdits.length === 0
      ? removeAssetEdits({ id })
      : editAsset({ id, assetEditsCreateDto: { edits: nextEdits } }));
    // The edit is saved at this point; a missed or slow event only delays the new thumbnail
    await editCompleted;

    eventManager.emit('AssetEditsApplied', id);
    const info = await getAssetInfo({ id });
    eventManager.emit('AssetUpdate', info);

    // Refresh thumbnails in gallery views that don't listen for AssetUpdate
    const updated = toTimelineAsset(info);
    asset.thumbhash = updated.thumbhash;
    asset.ratio = updated.ratio;
  };

  const rotate = async (assets: TimelineAsset[], angle: number) => {
    const eligible = assets.filter((asset) => canRotate(asset));
    let skipped = assets.length - eligible.length;
    let rotated = 0;
    let lastError: unknown;

    const remaining = [...eligible];
    const worker = async () => {
      for (let asset = remaining.shift(); asset; asset = remaining.shift()) {
        try {
          await rotateAsset(asset, angle);
          rotated++;
        } catch (error) {
          skipped++;
          lastError = error;
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(CONCURRENCY, eligible.length) }, worker));

    if (rotated > 0) {
      toastManager.primary($t('rotated_assets_count', { values: { count: rotated } }));
    }
    if (skipped > 0) {
      if (lastError) {
        handleError(lastError, $t('rotate_skipped_count', { values: { count: skipped } }));
      } else {
        toastManager.warning($t('rotate_skipped_count', { values: { count: skipped } }));
      }
    }
  };

  // Each click saves immediately; clicks made while saving are queued in order
  const handleRotate = (angle: number) => {
    const assets = [...assetMultiSelectManager.ownedAssets];
    if (assets.length === 0) {
      return;
    }

    queue = queue.then(() => rotate(assets, angle));
  };
</script>

<IconButton
  shape="round"
  color="secondary"
  variant="ghost"
  aria-label={$t('editor_rotate_left')}
  title={$t('editor_rotate_left')}
  icon={mdiRotateLeft}
  onclick={() => handleRotate(-90)}
/>
<IconButton
  shape="round"
  color="secondary"
  variant="ghost"
  aria-label={$t('editor_rotate_right')}
  title={$t('editor_rotate_right')}
  icon={mdiRotateRight}
  onclick={() => handleRotate(90)}
/>
