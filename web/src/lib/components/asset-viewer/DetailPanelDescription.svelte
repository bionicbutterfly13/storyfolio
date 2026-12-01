<script lang="ts">
  import { page } from '$app/state'; // fork: search results view
  import { shortcut } from '$lib/actions/shortcut';
  import HighlightedText from '$lib/components/dated-results/HighlightedText.svelte'; // fork: search results view
  import MentionBar from '$lib/components/dated-results/MentionBar.svelte'; // fork: search results view
  import { searchHighlightManager } from '$lib/managers/search-highlight-manager.svelte'; // fork: meaning highlight
  import { MentionCursor } from '$lib/utils/dated-results.svelte'; // fork: search results view
  import { handleError } from '$lib/utils/handle-error';
  import { findMentions, mentionTermsFromUrl } from '$lib/utils/mentions'; // fork: search results view
  import { updateAsset, type AssetResponseDto } from '@immich/sdk';
  import { Textarea, toastManager } from '@immich/ui';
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
  // fork: viewer direct edit - owners click the marked text to edit it in place (no Edit button): the textarea
  // replaces it with the caret at the clicked spot, and the marks come back on focus out (after saving).
  const mentionTerms = $derived(mentionTermsFromUrl(page.url));
  // text saved from this panel, until the asset prop brings a newer one (the prop is not refreshed by updateAsset)
  let savedHere = $state<{ id: string; text: string }>();
  $effect(() => {
    void asset.id;
    void asset.exifInfo?.description;
    savedHere = undefined;
  });
  const savedDescription = $derived(savedHere?.id === asset.id ? savedHere.text : (asset.exifInfo?.description ?? ''));
  // fork: search groups, meaning highlight - opened from the all-text results: a page of the partial-words group marks
  // the terms inside longer words; a page found by meaning, or one whose text holds none of the search words, marks
  // its passage closest in meaning (wantsPassage)
  const resultSection = $derived(
    searchHighlightManager.isFor(page.url) ? searchHighlightManager.sectionOf(asset.id) : undefined,
  );
  const mentions = $derived(
    findMentions(savedDescription, mentionTerms, resultSection === 'partial' ? { partialWords: true } : {}),
  );
  const marksPassage = $derived(
    resultSection !== undefined &&
      savedDescription !== '' &&
      searchHighlightManager.wantsPassage(asset.id, mentions.length),
  );
  const passage = $derived(marksPassage ? searchHighlightManager.passageFor(asset.id, savedDescription) : undefined);
  $effect(() => {
    if (marksPassage) {
      searchHighlightManager.request(asset.id);
    }
  });
  const cursor = new MentionCursor();
  let editing = $state(false);
  let mentionBox = $state<HTMLElement>();
  let editor = $state<HTMLTextAreaElement | null>(null);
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
  const withMentions = $derived(mentionTerms.length > 0 && savedDescription !== '');
  const scrollToMention = async (index: number) => {
    await tick();
    mentionBox
      ?.querySelector(`[data-mention="${CSS.escape(String(index))}"]`)
      ?.scrollIntoView?.({ block: 'center', behavior: 'smooth' });
  };

  // fork: viewer direct edit - a DOM position inside the marked text -> offset in the text.
  const textOffset = (root: Node, node: Node | null, offset: number): number | undefined => {
    if (!node || !root.contains(node)) {
      return undefined;
    }
    const range = document.createRange();
    range.setStart(root, 0);
    range.setEnd(node, offset);
    return range.toString().length;
  };

  // both are feature-detected: caretPositionFromPoint (Firefox, Chrome 128+, Safari 26), caretRangeFromPoint (older)
  const caretFromPoint = (x: number, y: number): { node: Node; offset: number } | undefined => {
    // eslint-disable-next-line tscompat/tscompat
    const position = 'caretPositionFromPoint' in document ? document.caretPositionFromPoint(x, y) : null;
    if (position) {
      // eslint-disable-next-line tscompat/tscompat
      return { node: position.offsetNode, offset: position.offset };
    }
    // eslint-disable-next-line tscompat/tscompat, compat/compat
    const range = 'caretRangeFromPoint' in document ? document.caretRangeFromPoint(x, y) : null;
    return range ? { node: range.startContainer, offset: range.startOffset } : undefined;
  };

  /** Where the click landed in the text: the browser's selection (a drag keeps its range), else the point, else the end. */
  const clickedRange = (event: MouseEvent, root: HTMLElement, length: number): [number, number] => {
    const clamp = (value: number) => Math.min(Math.max(value, 0), length);
    const selection = getSelection();
    if (selection && selection.rangeCount > 0 && selection.anchorNode && root.contains(selection.anchorNode)) {
      const anchor = textOffset(root, selection.anchorNode, selection.anchorOffset);
      const focus = textOffset(root, selection.focusNode, selection.focusOffset);
      if (anchor !== undefined && focus !== undefined) {
        return [clamp(Math.min(anchor, focus)), clamp(Math.max(anchor, focus))];
      }
    }
    const caret = caretFromPoint(event.clientX, event.clientY);
    const at = clamp((caret && textOffset(root, caret.node, caret.offset)) ?? length);
    return [at, at];
  };

  const startEditing = async ([start, end]: [number, number]) => {
    const scrollTop = mentionBox?.scrollTop ?? 0;
    description = savedDescription;
    editing = true;
    await tick();
    if (!editor) {
      return;
    }
    editor.focus({ preventScroll: true });
    editor.setSelectionRange(start, end);
    editor.scrollTop = scrollTop;
  };

  const onTextClick = (event: MouseEvent) => {
    const root = mentionBox?.querySelector<HTMLElement>('[data-testid="mention-text"]');
    if (root) {
      void startEditing(clickedRange(event, root, savedDescription.length));
    }
  };

  const onTextKeydown = (event: KeyboardEvent) => {
    if (event.key === 'Enter' && !event.ctrlKey && !event.metaKey && !event.altKey) {
      event.preventDefault();
      void startEditing([savedDescription.length, savedDescription.length]);
    }
  };

  const handleFocusOut = async () => {
    const id = asset.id;
    const text = description;
    editing = false;
    if (text === savedDescription) {
      return;
    }
    try {
      await updateAsset({ id, updateAssetDto: { description: text } });
      savedHere = { id, text };
      toastManager.primary($t('asset_description_updated'));
    } catch (error) {
      handleError(error, $t('cannot_update_the_description'));
    }
  };
</script>

{#snippet editorField(withCounter: boolean)}
  <Textarea
    bind:ref={editor}
    bind:value={description}
    class="{withCounter
      ? 'max-h-[50vh] pe-0 pt-0 pb-2 text-base'
      : 'max-h-40'} resize-none border-b border-gray-500 bg-transparent ps-0 ring-0 outline-none focus:border-b-2 focus:border-immich-primary focus:ring-0 dark:bg-transparent dark:focus:border-immich-dark-primary"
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
{/snippet}

{#if withMentions}
  <!-- fork: search results view -->
  <section class="mt-6 px-4" data-testid="description-mentions">
    <div class="mb-2 flex min-h-8 items-center justify-between gap-2">
      <MentionBar {cursor} onStep={(index) => void scrollToMention(index)} />
    </div>
    {#if isOwner && editing}
      {@render editorField(true)}
    {:else if isOwner}
      <!-- fork: viewer direct edit - click edits at that spot; Enter edits at the end (keyboard) -->
      <div
        bind:this={mentionBox}
        class="max-h-[50vh] cursor-text immich-scrollbar overflow-auto border-b border-gray-500 pb-2"
        role="textbox"
        aria-multiline="true"
        aria-label={$t('add_a_description')}
        tabindex="0"
        data-testid="description-editable"
        onclick={onTextClick}
        onkeydown={onTextKeydown}
      >
        <HighlightedText
          text={savedDescription}
          {mentions}
          {passage}
          current={cursor.current}
          class="w-full text-base text-black dark:text-white"
        />
      </div>
    {:else}
      <div bind:this={mentionBox} class="max-h-[50vh] immich-scrollbar overflow-auto">
        <HighlightedText
          text={savedDescription}
          {mentions}
          {passage}
          current={cursor.current}
          class="w-full text-base text-black dark:text-white"
        />
      </div>
    {/if}
  </section>
{:else if isOwner}
  <section class="mt-10 px-4">
    {@render editorField(false)}
  </section>
{:else if description}
  <section class="mt-6 px-4">
    <p class="w-full text-base wrap-break-word whitespace-pre-line text-black dark:text-white">{description}</p>
  </section>
{/if}
