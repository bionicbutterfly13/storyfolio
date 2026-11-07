<script lang="ts">
  // fork: single-line tag entry for the info panel ("Tags" layout). Comma-separated terms + Enter add tags to this
  // asset; a WordPress-style dropdown suggests existing tags. This component only ever ADDS tags.
  import OnEvents from '$lib/components/OnEvents.svelte';
  import { handleTagAssets } from '$lib/services/asset.service';
  import { handleError } from '$lib/utils/handle-error';
  import {
    findExactTag,
    getCurrentTerm,
    getTagSuggestions,
    normalizeTagValue,
    planTagTerms,
    replaceCurrentTerm,
    splitTagTerms,
  } from '$lib/utils/tag-input';
  import { getAllTags, upsertTags, type TagResponseDto } from '@immich/sdk';
  import { onMount } from 'svelte';
  import { t } from 'svelte-i18n';

  interface Props {
    assetId: string;
    assetTags: TagResponseDto[];
  }

  let { assetId, assetTags }: Props = $props();

  type Option = { kind: 'tag'; tag: TagResponseDto } | { kind: 'create'; value: string };

  const uid = $props.id();
  const listboxId = `tag-input-listbox-${uid}`;

  let allTags: TagResponseDto[] = $state([]);
  let value = $state('');
  let saving = $state(false);
  let focused = $state(false);
  let dismissed = $state(false);
  let highlighted = $state(-1);
  let input: HTMLInputElement | undefined = $state();

  let term = $derived(getCurrentTerm(value));
  let options: Option[] = $derived.by(() => {
    if (!term) {
      return [];
    }
    const result: Option[] = getTagSuggestions(
      allTags,
      term,
      assetTags.map((tag) => tag.id),
    ).map((tag) => ({ kind: 'tag', tag }));
    const key = normalizeTagValue(term).toLowerCase();
    const onAsset = assetTags.some((tag) => normalizeTagValue(tag.value).toLowerCase() === key);
    if (!onAsset && !findExactTag(allTags, term)) {
      result.push({ kind: 'create', value: term });
    }
    return result;
  });
  let isOpen = $derived(focused && !dismissed && options.length > 0);

  // the list can shrink under the highlight (tags added, list refreshed): never point past its end
  $effect(() => {
    if (highlighted >= options.length) {
      highlighted = -1;
    }
  });

  // loaded once per panel open; refreshed before creating (so "Travel" reuses an existing "travel"), after creating,
  // and when assets are tagged elsewhere. Only the newest response is kept.
  let tagsRequest = 0;
  const refreshTags = async (): Promise<TagResponseDto[] | undefined> => {
    const request = ++tagsRequest;
    try {
      const tags = await getAllTags();
      if (request === tagsRequest) {
        allTags = tags;
      }
      return tags;
    } catch (error) {
      handleError(error, $t('errors.failed_to_load_tags'));
    }
  };

  onMount(() => {
    void refreshTags();
  });

  const onAssetsTag = () => {
    // our own commits refresh explicitly
    if (!saving) {
      void refreshTags();
    }
  };

  // drop an unsaved draft when the viewer moves to another asset
  let previousAssetId = assetId;
  $effect(() => {
    if (assetId !== previousAssetId) {
      previousAssetId = assetId;
      value = '';
      highlighted = -1;
      dismissed = false;
    }
  });

  /** After a successful save, remove only the text that was committed; keep anything typed since. */
  const removeCommitted = (source: string) => {
    if (value === source) {
      value = '';
    } else if (value.startsWith(source)) {
      value = value.slice(source.length).replace(/^[\s,]+/, '');
    }
    highlighted = -1;
  };

  /**
   * Add the tags in `text` to the asset shown when the commit started. `source` is the input text the commit came
   * from. The target asset and its tags are captured up front, so moving to another asset mid-save can never send
   * the tags there.
   */
  const commit = async (text: string, source: string = value) => {
    if (saving) {
      return;
    }
    const targetId = assetId;
    const targetTags = [...assetTags];
    const terms = splitTagTerms(text);
    let plan = planTagTerms(terms, targetTags, allTags);
    if (plan.existingIds.length === 0 && plan.toCreate.length === 0) {
      removeCommitted(source);
      return;
    }

    const hadFocus = !!input && document.activeElement === input;
    let added = false;
    saving = true;
    try {
      if (plan.toCreate.length > 0) {
        // the cached list may be stale or still loading: re-plan against a fresh one before creating anything
        const fresh = await refreshTags();
        plan = planTagTerms(terms, targetTags, fresh ?? allTags);
      }
      const tagIds = [...plan.existingIds];
      if (plan.toCreate.length > 0) {
        const created = await upsertTags({ tagUpsertDto: { tags: plan.toCreate } });
        tagIds.push(...created.map((tag) => tag.id));
        await refreshTags();
      }
      added = tagIds.length === 0 || (await handleTagAssets([targetId], tagIds));
    } catch (error) {
      handleError(error, $t('errors.failed_to_tag_assets'));
    } finally {
      saving = false;
    }

    if (assetId !== targetId) {
      return;
    }
    if (added) {
      removeCommitted(source);
    }
    // keep typing flow, but never pull focus back from something the user moved to
    const active = document.activeElement;
    if (hadFocus && input && ([input, null, document.body] as (Element | null)[]).includes(active)) {
      input.focus();
    }
  };

  const accept = (option: Option) => {
    const text = option.kind === 'tag' ? replaceCurrentTerm(value, option.tag.value) : value;
    void commit(text, value);
  };

  const highlightedOption = (): Option | undefined => (isOpen && highlighted >= 0 ? options[highlighted] : undefined);

  const acceptOrCommit = () => {
    const option = highlightedOption();
    if (option) {
      accept(option);
    } else {
      void commit(value);
    }
  };

  const onkeydown = (event: KeyboardEvent) => {
    // typing here must never trigger asset-viewer shortcuts (arrows, delete, f, i, Esc, ...)
    event.stopPropagation();
    // keys confirming an IME composition belong to the IME
    if (event.isComposing) {
      return;
    }

    switch (event.key) {
      case 'ArrowDown':
      case 'ArrowUp': {
        if (!isOpen) {
          dismissed = false;
          return;
        }
        event.preventDefault();
        const step = event.key === 'ArrowDown' ? 1 : -1;
        // positions cycle through -1 (nothing highlighted, Enter commits the typed text) and 0..n-1
        const next = highlighted + step;
        if (next >= options.length) {
          highlighted = -1;
        } else if (next < -1) {
          highlighted = options.length - 1;
        } else {
          highlighted = next;
        }
        return;
      }
      case 'Enter': {
        event.preventDefault();
        acceptOrCommit();
        return;
      }
      case 'Tab': {
        const option = highlightedOption();
        if (option) {
          event.preventDefault();
          accept(option);
        }
        return;
      }
      case ',': {
        // while a save is running, let the comma be typed; the next Enter commits it
        if (saving) {
          return;
        }
        event.preventDefault();
        acceptOrCommit();
        return;
      }
      case 'Escape': {
        if (isOpen) {
          event.preventDefault();
          dismissed = true;
          highlighted = -1;
        } else {
          input?.blur();
        }
        return;
      }
      // Backspace on an empty input intentionally does nothing (no chip removal from the keyboard).
    }
  };

  const oninput = () => {
    dismissed = false;
    highlighted = -1;
  };
</script>

<OnEvents {onAssetsTag} />

<div class="relative pt-2" data-testid="detail-panel-tag-input">
  <input
    bind:this={input}
    bind:value
    type="text"
    class="immich-form-input w-full text-sm"
    placeholder={$t('add_tags_placeholder')}
    aria-label={$t('add_tag')}
    autocomplete="off"
    role="combobox"
    aria-autocomplete="list"
    aria-controls={listboxId}
    aria-expanded={isOpen}
    aria-activedescendant={isOpen && highlighted >= 0 ? `${listboxId}-${highlighted}` : undefined}
    aria-busy={saving}
    {onkeydown}
    {oninput}
    onfocus={() => (focused = true)}
    onblur={() => {
      focused = false;
      highlighted = -1;
    }}
  />

  <ul
    id={listboxId}
    role="listbox"
    aria-label={$t('suggestions')}
    class="absolute z-10 mt-1 max-h-72 w-full overflow-y-auto rounded-md border border-gray-300 bg-white text-start text-sm shadow-md dark:border-gray-700 dark:bg-gray-800"
    class:hidden={!isOpen}
  >
    {#if isOpen}
      {#each options as option, index (option.kind === 'tag' ? option.tag.id : `create:${option.value}`)}
        <li
          id={`${listboxId}-${index}`}
          role="option"
          aria-selected={index === highlighted}
          class="cursor-pointer px-3 py-2 break-all hover:bg-gray-200 aria-selected:bg-gray-200 dark:hover:bg-gray-700 aria-selected:dark:bg-gray-700"
          onmousedown={(event) => event.preventDefault()}
          onclick={() => accept(option)}
          onkeydown={() => {}}
        >
          {#if option.kind === 'tag'}
            {option.tag.value}
          {:else}
            {$t('create_tag_named', { values: { name: option.value } })}
          {/if}
        </li>
      {/each}
    {/if}
  </ul>
</div>
