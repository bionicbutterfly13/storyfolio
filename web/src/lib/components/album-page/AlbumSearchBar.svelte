<script lang="ts">
  // fork: album search - the album page's search box. Enter searches this album's page text; the query lives in the
  // URL (?q=) so a search is linkable; clearing it (× or an empty Enter) returns to the album grid.
  import { goto } from '$app/navigation';
  import { page } from '$app/state';
  import { getAlbumSearchQuery, withAlbumSearchQuery } from '$lib/utils/album-search';
  import { Icon } from '@immich/ui';
  import { mdiClose, mdiMagnify } from '@mdi/js';
  import { t } from 'svelte-i18n';

  const current = $derived(getAlbumSearchQuery(page.url));
  // what is typed; follows the URL (back/forward, a pasted link) whenever the URL's query changes
  let value = $derived(current);

  const go = (query: string) => goto(withAlbumSearchQuery(page.url, query), { keepFocus: true, noScroll: false });

  const onsubmit = (event: SubmitEvent) => {
    event.preventDefault();
    if (value.trim() !== current) {
      void go(value);
    }
  };

  const clear = () => {
    value = '';
    if (current) {
      void go('');
    }
  };

  const onkeydown = (event: KeyboardEvent) => {
    // Escape in the box clears it instead of leaving the album
    if (event.key === 'Escape' && (value || current)) {
      event.preventDefault();
      event.stopPropagation();
      clear();
    }
  };
</script>

<form
  class="relative flex w-full items-center"
  role="search"
  aria-label={$t('search_this_album')}
  data-testid="album-search"
  {onsubmit}
>
  <span class="pointer-events-none absolute inset-s-3 text-gray-500 dark:text-gray-400">
    <Icon icon={mdiMagnify} size="20" />
  </span>
  <input
    type="search"
    name="q"
    autocomplete="off"
    class="h-10 w-full rounded-full border border-gray-200 bg-gray-50 ps-10 pe-10 text-sm outline-none focus:border-immich-primary dark:border-gray-700 dark:bg-immich-dark-gray dark:text-white dark:focus:border-immich-dark-primary [&::-webkit-search-cancel-button]:hidden"
    placeholder={$t('search_this_album')}
    aria-label={$t('search_this_album')}
    data-testid="album-search-input"
    bind:value
    {onkeydown}
  />
  {#if value || current}
    <button
      type="button"
      class="absolute inset-e-2 flex size-7 items-center justify-center rounded-full text-gray-500 hover:bg-gray-200 dark:text-gray-300 dark:hover:bg-gray-700"
      aria-label={$t('clear')}
      data-testid="album-search-clear"
      onclick={clear}
    >
      <Icon icon={mdiClose} size="16" />
    </button>
  {/if}
</form>
