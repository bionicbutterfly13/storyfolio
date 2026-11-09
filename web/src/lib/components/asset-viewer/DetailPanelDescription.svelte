<script lang="ts">
  import { page } from '$app/state'; // fork: search results view
  import { shortcut } from '$lib/actions/shortcut';
  import HighlightedText from '$lib/components/dated-results/HighlightedText.svelte'; // fork: search results view
  import MentionBar from '$lib/components/dated-results/MentionBar.svelte'; // fork: search results view
  import { MentionCursor } from '$lib/utils/dated-results.svelte'; // fork: search results view
  import { handleError } from '$lib/utils/handle-error';
  import { findMentions, mentionTermsFromUrl } from '$lib/utils/mentions'; // fork: search results view
  import { updateAsset, type AssetResponseDto } from '@immich/sdk';
  import { Button, Textarea, toastManager } from '@immich/ui';
  import { mdiPencilOutline } from '@mdi/js'; // fork: search results view
  import { tick, untrack } from 'svelte'; // fork: search results view
  import { t } from 'svelte-i18n';
  import { fromAction } from 'svelte/attachments';

  interface Props {
    asset: AssetResponseDto;
    isOwner: boolean;
  }

  let { asset, isOwner }: Props = $props();

  let description = $derived(asset.exifInfo?.description ?? '');

  // fork: search results view - opened from a search or tag view: count and step through the mentions in the text.
  // The marked text is read-only; owners press Edit for the usual textarea.
  const mentionTerms = $derived(mentionTermsFromUrl(page.url));
  const savedDescription = $derived(asset.exifInfo?.description ?? '');
  const mentions = $derived(findMentions(savedDescription, mentionTerms));
  const cursor = new MentionCursor();
  let editing = $state(false);
  let mentionBox = $state<HTMLElement>();
  $effect(() => {
    void asset.id;
    editing = false;
  });
  const mentionCount = $derived(mentions.length);
  const mentionKey = $derived(`${asset.id}|${savedDescription}`);
  $effect(() => {
    // new asset or text: back to the first mention. untrack: the cursor reads its own position, which must not
    // re-run this effect on every step.
    const total = mentionCount;
    void mentionKey;
    untrack(() => {
      cursor.setTotal(total);
      cursor.reset();
    });
  });
  const showMentions = $derived(mentionTerms.length > 0 && !editing && savedDescription !== '');
  const scrollToMention = async (index: number) => {
    await tick();
    mentionBox
      ?.querySelector(`[data-mention="${CSS.escape(String(index))}"]`)
      ?.scrollIntoView?.({ block: 'center', behavior: 'smooth' });
  };

  const handleFocusOut = async () => {
    const currentDescription = asset.exifInfo?.description ?? '';
    if (description === currentDescription) {
      return;
    }
    try {
      await updateAsset({ id: asset.id, updateAssetDto: { description } });
      toastManager.primary($t('asset_description_updated'));
    } catch (error) {
      handleError(error, $t('cannot_update_the_description'));
    }
  };
</script>

{#if showMentions}
  <!-- fork: search results view -->
  <section class="mt-6 px-4" data-testid="description-mentions">
    <div class="mb-2 flex items-center justify-between gap-2">
      <MentionBar {cursor} onStep={(index) => void scrollToMention(index)} />
      {#if isOwner}
        <Button
          size="small"
          variant="ghost"
          color="secondary"
          leadingIcon={mdiPencilOutline}
          data-testid="description-edit"
          onclick={() => (editing = true)}>{$t('edit')}</Button
        >
      {/if}
    </div>
    <div bind:this={mentionBox} class="max-h-[50vh] immich-scrollbar overflow-auto">
      <HighlightedText
        text={savedDescription}
        {mentions}
        current={cursor.current}
        class="w-full text-base text-black dark:text-white"
      />
    </div>
  </section>
{:else if isOwner}
  <section class="mt-10 px-4">
    <Textarea
      bind:value={description}
      class="max-h-40 resize-none border-b border-gray-500 bg-transparent ps-0 ring-0 outline-none focus:border-b-2 focus:border-immich-primary focus:ring-0 dark:bg-transparent dark:focus:border-immich-dark-primary"
      rows={1}
      grow
      shape="rectangle"
      onfocusout={handleFocusOut}
      placeholder={$t('add_a_description')}
      data-testid="autogrow-textarea"
      {@attach fromAction(shortcut, () => ({
        shortcut: { key: 'Enter', ctrl: true },
        onShortcut: (e) => e.currentTarget.blur(),
      }))}
    />
  </section>
{:else if description}
  <section class="mt-6 px-4">
    <p class="w-full text-base wrap-break-word whitespace-pre-line text-black dark:text-white">{description}</p>
  </section>
{/if}
