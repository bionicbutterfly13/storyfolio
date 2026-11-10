<script lang="ts">
  // fork: entry dates - on a search for one date ("June 16", "6/16"), link to the pages with that entry date
  import { Route } from '$lib/route';
  import { countMidPage, entryDateParams } from '$lib/utils/entry-dates';
  import { searchEntryDate, type EntryDateSearchResponseDto } from '@immich/sdk';
  import { Icon } from '@immich/ui';
  import { mdiCalendarImport } from '@mdi/js';
  import { t } from 'svelte-i18n';

  type Props = { query?: string };

  let { query }: Props = $props();

  let response = $state<EntryDateSearchResponseDto>();

  // a date query is short and has a digit; anything else never parses, so skip the request
  const candidate = $derived(query && query.length <= 40 && /\d/.test(query) ? query : undefined);

  $effect(() => {
    const q = candidate;
    let cancelled = false;
    response = undefined;
    if (q) {
      searchEntryDate({ entryDateSearchDto: { query: q, size: 1000 } })
        .then((result) => {
          if (!cancelled) {
            response = result;
          }
        })
        .catch(() => {
          // the link is a hint; a failed lookup just hides it
        });
    }
    return () => {
      cancelled = true;
    };
  });

  const label = $derived(
    response?.month && response.day
      ? new Date(Date.UTC(response.year ?? 2000, response.month - 1, response.day)).toLocaleDateString(undefined, {
          month: 'long',
          day: 'numeric',
          ...(response.year ? { year: 'numeric' } : {}),
          timeZone: 'UTC',
        })
      : '',
  );
</script>

{#if response?.month && response.day && response.items.length > 0}
  <a
    class="inline-flex items-center gap-1 text-sm text-primary hover:underline"
    href={Route.entryDates(entryDateParams({ month: response.month, day: response.day, year: response.year }))}
    data-testid="entry-date-search-link"
  >
    <Icon icon={mdiCalendarImport} size="16" />
    {$t('entry_dates_search_link', {
      values: { date: label, count: response.items.length, midPage: countMidPage(response.items) },
    })}
  </a>
{/if}
