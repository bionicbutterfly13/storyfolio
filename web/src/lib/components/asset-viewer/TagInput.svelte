<script lang="ts">
  // fork: single-line tag entry for the info panel ("Tags" layout). Comma-separated terms + Enter add tags to this
  // asset; a WordPress-style dropdown suggests existing tags. This component only ever ADDS tags.
  import { handleTagAssets } from '$lib/services/asset.service';
  import { handleError } from '$lib/utils/handle-error';
  import {
    findExactTag,
    getCurrentTerm,
    getTagSuggestions,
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

  const listboxId = `tag-input-listbox-${Math.random().toString(36).slice(2)}`;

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
    const onAsset = assetTags.some((tag) => tag.value.toLowerCase() === term.toLowerCase());
    if (!onAsset && !findExactTag(allTags, term)) {
      result.push({ kind: 'create', value: term });
    }
    return result;
  });
  let isOpen = $derived(focused && !dismissed && options.length > 0);

  // cached once per panel open; refreshed after new tags are created
  const refreshTags = async () => {
    try {
      allTags = await getAllTags();
    } catch (error) {
      handleError(error, $t('errors.failed_to_load_tags'));
    }
  };

  onMount(() => {
    void refreshTags();
  });

  // drop an unsaved draft when the viewer moves to another asset
  let previousAssetId = assetId;
  $effect(() => {
    if (assetId !== previousAssetId) {
      previousAssetId = assetId;
      value = '';
      highlighted = -1;
    }
  });

  const commit = async (text: string) => {
    if (saving) {
      return;
    }
    const { existingIds, toCreate } = planTagTerms(splitTagTerms(text), assetTags, allTags);
    if (existingIds.length === 0 && toCreate.length === 0) {
      value = '';
      return;
    }

    saving = true;
    try {
      const tagIds = [...existingIds];
      if (toCreate.length > 0) {
        const created = await upsertTags({ tagUpsertDto: { tags: toCreate } });
        tagIds.push(...created.map((tag) => tag.id));
        void refreshTags();
      }
      if (await handleTagAssets([assetId], tagIds)) {
        value = '';
        highlighted = -1;
      }
    } catch (error) {
      handleError(error, $t('errors.failed_to_tag_assets'));
    } finally {
      saving = false;
      input?.focus();
    }
  };

  const accept = (option: Option) => {
    const text = option.kind === 'tag' ? replaceCurrentTerm(value, option.tag.value) : value;
    void commit(text);
  };

  const onkeydown = (event: KeyboardEvent) => {
    // typing here must never trigger asset-viewer shortcuts (arrows, delete, f, i, Esc, ...)
    event.stopPropagation();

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
        if (isOpen && highlighted >= 0) {
          accept(options[highlighted]);
        } else {
          void commit(value);
        }
        return;
      }
      case 'Tab': {
        if (isOpen && highlighted >= 0) {
          event.preventDefault();
          accept(options[highlighted]);
        }
        return;
      }
      case ',': {
        event.preventDefault();
        void commit(value);
        return;
      }
      case 'Escape': {
        if (isOpen) {
          event.preventDefault();
          dismissed = true;
          highlighted = -1;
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
    readonly={saving}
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
