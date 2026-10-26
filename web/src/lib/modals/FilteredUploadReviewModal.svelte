<script lang="ts">
  import { locale } from '$lib/stores/preferences.store';
  import { getAssetMediaUrl } from '$lib/utils';
  import { getByteUnitString } from '$lib/utils/byte-units';
  import {
    FilteredUploadReviewChoice,
    getReviewChoices,
    type FilteredUploadReviewDecision,
    type FilteredUploadReviewItem,
  } from '$lib/utils/filtered-upload';
  import { AssetMediaSize, AssetUploadClassification, type AssetUploadClassifyFileDto } from '@immich/sdk';
  import { Button, Icon, Modal, ModalBody, ModalFooter, Text } from '@immich/ui';
  import { mdiLockOutline } from '@mdi/js';
  import { onDestroy } from 'svelte';
  import { SvelteMap } from 'svelte/reactivity';
  import { t } from 'svelte-i18n';

  type Props = {
    items: FilteredUploadReviewItem[];
    onClose: (decisions?: FilteredUploadReviewDecision[]) => void;
  };

  let { items, onClose }: Props = $props();

  const choices = new SvelteMap<string, FilteredUploadReviewChoice>();
  // Not reactive on purpose: a cache of object URLs revoked on destroy
  // eslint-disable-next-line svelte/prefer-svelte-reactivity
  const objectUrls = new Map<string, string>();

  const getObjectUrl = (item: FilteredUploadReviewItem) => {
    let url = objectUrls.get(item.id);
    if (!url) {
      url = URL.createObjectURL(item.file);
      objectUrls.set(item.id, url);
    }
    return url;
  };

  onDestroy(() => {
    for (const url of objectUrls.values()) {
      URL.revokeObjectURL(url);
    }
  });

  const allChosen = $derived(items.every((item) => choices.has(item.id)));

  const choiceLabel = (choice: FilteredUploadReviewChoice) => {
    switch (choice) {
      case FilteredUploadReviewChoice.KeepBoth: {
        return $t('filtered_upload_keep_both');
      }
      case FilteredUploadReviewChoice.Replace: {
        return $t('filtered_upload_replace');
      }
      default: {
        return $t('cancel');
      }
    }
  };

  const describe = (facts?: AssetUploadClassifyFileDto) => {
    if (!facts) {
      return $t('unknown');
    }
    const dimensions = facts.width && facts.height ? `${facts.width} × ${facts.height}` : $t('unknown');
    const size = facts.fileSize === null ? $t('unknown') : getByteUnitString(facts.fileSize, $locale);
    return `${dimensions} · ${size}`;
  };

  const onApply = () => {
    onClose(items.map((item) => ({ item, choice: choices.get(item.id) ?? FilteredUploadReviewChoice.Cancel })));
  };
</script>

<Modal title={$t('filtered_upload_review_title')} {onClose} size="large">
  <ModalBody>
    <Text size="small" color="muted" class="mb-4">{$t('filtered_upload_review_description')}</Text>
    <div class="flex flex-col gap-4">
      {#each items as item (item.id)}
        <div class="rounded-xl border border-gray-200 p-3 dark:border-subtle" data-testid="filtered-upload-review-item">
          <div class="mb-2 flex items-center justify-between gap-2">
            <Text fontWeight="medium" class="truncate">{item.file.name}</Text>
            <Text size="tiny" color="muted">
              {item.result.classification === AssetUploadClassification.Edited
                ? $t('filtered_upload_edited_version')
                : $t('filtered_upload_larger_version')}
            </Text>
          </div>
          <div class="grid grid-cols-2 gap-3">
            <figure class="flex flex-col gap-1">
              {#if item.result.requiresUnlock || !item.result.assetId}
                <div
                  class="flex aspect-square w-full flex-col items-center justify-center gap-2 rounded-lg bg-gray-100 p-2 text-center dark:bg-gray-800"
                  data-testid="filtered-upload-locked-placeholder"
                >
                  <Icon icon={mdiLockOutline} size="32" />
                  <Text size="tiny" color="muted">{$t('filtered_upload_locked_placeholder')}</Text>
                </div>
              {:else}
                <img
                  class="aspect-square w-full rounded-lg object-contain"
                  src={getAssetMediaUrl({ id: item.result.assetId, size: AssetMediaSize.Thumbnail })}
                  alt={$t('filtered_upload_library_version')}
                />
              {/if}
              <figcaption>
                <Text size="tiny" fontWeight="medium">{$t('filtered_upload_library_version')}</Text>
                <Text size="tiny" color="muted">{describe(item.result.match)}</Text>
              </figcaption>
            </figure>
            <figure class="flex flex-col gap-1">
              {#if item.file.type.startsWith('video/')}
                <video
                  class="aspect-square w-full rounded-lg object-contain"
                  src={getObjectUrl(item)}
                  muted
                  controls
                  aria-label={$t('filtered_upload_uploaded_version')}
                ></video>
              {:else}
                <img
                  class="aspect-square w-full rounded-lg object-contain"
                  src={getObjectUrl(item)}
                  alt={$t('filtered_upload_uploaded_version')}
                />
              {/if}
              <figcaption>
                <Text size="tiny" fontWeight="medium">{$t('filtered_upload_uploaded_version')}</Text>
                <Text size="tiny" color="muted">{describe(item.result.candidate)}</Text>
              </figcaption>
            </figure>
          </div>
          <div class="mt-3 flex flex-wrap gap-2" role="radiogroup" aria-label={item.file.name}>
            {#each getReviewChoices(item) as choice (choice)}
              <Button
                size="small"
                shape="round"
                role="radio"
                aria-checked={choices.get(item.id) === choice}
                variant={choices.get(item.id) === choice ? 'filled' : 'outline'}
                color={choice === FilteredUploadReviewChoice.Cancel ? 'secondary' : 'primary'}
                onclick={() => choices.set(item.id, choice)}
              >
                {choiceLabel(choice)}
              </Button>
            {/each}
          </div>
        </div>
      {/each}
    </div>
  </ModalBody>
  <ModalFooter>
    <Button shape="round" fullWidth disabled={!allChosen} onclick={onApply}>{$t('filtered_upload_apply')}</Button>
  </ModalFooter>
</Modal>
