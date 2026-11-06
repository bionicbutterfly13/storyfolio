<script lang="ts">
  // fork: "Tags" layout tag section: comma-separated entry with autocomplete, tags clustered as chips.
  // Each chip links to its tag page; only a chip's x removes that tag, and only from this asset.
  import HeaderActionButton from '$lib/components/HeaderActionButton.svelte';
  import OnEvents from '$lib/components/OnEvents.svelte';
  import TagInput from '$lib/components/asset-viewer/TagInput.svelte';
  import { authManager } from '$lib/managers/auth-manager.svelte';
  import { Route } from '$lib/route';
  import { getAssetActions } from '$lib/services/asset.service';
  import { removeTag } from '$lib/utils/asset-utils';
  import { getAssetInfo, type AssetResponseDto } from '@immich/sdk';
  import { Badge, Link, Text } from '@immich/ui';
  import { t } from 'svelte-i18n';

  interface Props {
    asset: AssetResponseDto;
    isOwner: boolean;
  }

  let { asset = $bindable(), isOwner }: Props = $props();

  let tags = $derived(asset.tags || []);

  const handleRemove = async (tagId: string) => {
    const ids = await removeTag({ tagIds: [tagId], assetIds: [asset.id], showNotification: false });
    if (ids) {
      asset = await getAssetInfo({ id: asset.id });
    }
  };

  const onAssetsTag = async (ids: string[]) => {
    if (ids.includes(asset.id)) {
      asset = await getAssetInfo({ id: asset.id });
    }
  };

  const { Tag } = $derived(getAssetActions($t, asset));
</script>

<OnEvents {onAssetsTag} />

{#if isOwner && !authManager.isSharedLink}
  <section class="px-4 pt-2" data-testid="detail-panel-tag-panel">
    <div class="flex h-10 w-full items-center justify-between text-sm">
      <Text color="muted">{$t('tags')}</Text>
      <HeaderActionButton action={Tag} />
    </div>
    <TagInput assetId={asset.id} assetTags={tags} />
    {#if tags.length > 0}
      <section class="flex flex-wrap gap-1 pt-3" data-testid="detail-panel-tags">
        {#each tags as tag (tag.id)}
          <Badge
            onClose={() => handleRemove(tag.id)}
            size="small"
            shape="round"
            translations={{ close: $t('remove_tag') }}
          >
            <Link href={Route.tags({ path: tag.value })} underline={false} class="px-2 font-light">
              {tag.value}
            </Link>
          </Badge>
        {/each}
      </section>
    {/if}
  </section>
{/if}
