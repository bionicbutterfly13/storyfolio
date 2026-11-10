<script lang="ts">
  // fork: entry dates - pages listed under every entry date written on them; mid-page entries are marked
  import { goto } from '$app/navigation';
  import { page } from '$app/state';
  import UserPageLayout from '$lib/components/layouts/UserPageLayout.svelte';
  import { Route } from '$lib/route';
  import { locale } from '$lib/stores/preferences.store';
  import { getAssetMediaUrl } from '$lib/utils';
  import { countMidPage, entryDateRequest, groupByEntryDate } from '$lib/utils/entry-dates';
  import { handleError } from '$lib/utils/handle-error';
  import { AssetMediaSize, searchEntryDate, type EntryDateSearchResponseDto } from '@immich/sdk';
  import { Field, Icon, LoadingSpinner, Switch, Text } from '@immich/ui';
  import { mdiCalendarImport, mdiImageOffOutline } from '@mdi/js';
  import { untrack } from 'svelte';
  import { t } from 'svelte-i18n';
  import type { PageData } from './$types';

  type Props = {
    data: PageData;
  };

  let { data }: Props = $props();

  const request = $derived(entryDateRequest(page.url.searchParams));
  let response = $state<EntryDateSearchResponseDto>();
  let isLoading = $state(false);
  let requestId = 0;

  const groups = $derived(groupByEntryDate(response?.items ?? []));

  const load = async () => {
    const current = ++requestId;
    response = undefined;
    if (!request) {
      isLoading = false;
      return;
    }
    isLoading = true;
    try {
      const result = await searchEntryDate({ entryDateSearchDto: { ...request, size: 1000 } });
      if (current === requestId) {
        response = result;
      }
    } catch (error) {
      if (current === requestId) {
        handleError(error, $t('errors.something_went_wrong'));
      }
    } finally {
      if (current === requestId) {
        isLoading = false;
      }
    }
  };

  $effect(() => {
    void request;
    void untrack(load);
  });

  // picker state follows the URL
  const pickedDate = $derived(
    request?.date ??
      (request?.month
        ? `${new Date().getFullYear()}-${String(request.month).padStart(2, '0')}-${String(request.day).padStart(2, '0')}`
        : ''),
  );
  const everyYear = $derived(!request?.date && !!request);

  const show = (date: string, all: boolean) => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
      return;
    }
    void goto(all ? Route.entryDates({ md: date.slice(5) }) : Route.entryDates({ date }), { keepFocus: true });
  };

  const formatDate = (date: string) =>
    new Date(`${date}T00:00:00Z`).toLocaleDateString($locale, {
      weekday: 'long',
      year: 'numeric',
      month: 'long',
      day: 'numeric',
      timeZone: 'UTC',
    });
</script>

<UserPageLayout title={data.meta.title}>
  <section class="flex flex-col gap-3 px-4 pt-2 pb-4">
    <Text color="muted">{$t('entry_dates_description')}</Text>
    <div class="flex flex-wrap items-end gap-4">
      <Field label={$t('date')} class="w-48">
        <input
          class="immich-form-input w-full"
          type="date"
          value={pickedDate}
          data-testid="entry-date-input"
          onchange={(event) => show(event.currentTarget.value, everyYear)}
        />
      </Field>
      <Field label={$t('entry_dates_every_year')}>
        <Switch
          checked={everyYear}
          disabled={!pickedDate}
          onCheckedChange={(checked: boolean) => show(pickedDate, checked)}
        />
      </Field>
    </div>
    {#if response}
      <Text size="small" color="muted" data-testid="entry-date-summary">
        {$t('entry_dates_summary', {
          values: { count: response.items.length, midPage: countMidPage(response.items) },
        })}
      </Text>
    {/if}
  </section>

  <section class="px-4 pb-12">
    {#if !request}
      <Text>{$t('entry_dates_pick_date')}</Text>
    {:else if isLoading}
      <div class="flex items-center justify-center py-16">
        <LoadingSpinner size="giant" />
      </div>
    {:else if groups.length > 0}
      {#each groups as group (group.entryDate)}
        <div class="mb-6" data-testid="entry-date-group" data-entry-date={group.entryDate}>
          <h2 class="mb-2 text-lg font-medium text-immich-fg dark:text-immich-dark-fg">
            <a class="hover:underline" href={Route.entryDates({ date: group.entryDate })}>
              {formatDate(group.entryDate)}
            </a>
          </h2>
          <div class="flex flex-wrap gap-3">
            {#each group.items as item (item.asset.id + item.entryDate)}
              <a
                href={Route.viewAsset({ id: item.asset.id })}
                class="flex w-44 flex-col gap-1 rounded-lg p-1 hover:bg-subtle"
                data-testid="entry-date-item"
                data-mid-page={item.midPage}
                title={item.asset.originalFileName}
              >
                <img
                  class="h-56 w-44 rounded-md bg-subtle object-cover"
                  src={getAssetMediaUrl({
                    id: item.asset.id,
                    size: AssetMediaSize.Thumbnail,
                    cacheKey: item.asset.thumbhash,
                  })}
                  alt={item.asset.originalFileName}
                  loading="lazy"
                />
                {#if item.midPage}
                  <span
                    class="inline-flex w-fit items-center gap-1 rounded-full bg-primary/15 px-2 py-0.5 text-xs font-medium text-primary"
                    data-testid="mid-page-badge"
                  >
                    <Icon icon={mdiCalendarImport} size="14" />
                    {item.line > 0
                      ? $t('entry_dates_starts_mid_page_line', { values: { line: item.line } })
                      : $t('entry_dates_starts_mid_page')}
                  </span>
                  <span class="text-xs text-gray-500 dark:text-gray-400">
                    {$t('entry_dates_page_dated', { values: { date: formatDate(item.pageDate) } })}
                  </span>
                {:else}
                  <span class="truncate text-xs text-gray-500 dark:text-gray-400">{item.asset.originalFileName}</span>
                {/if}
              </a>
            {/each}
          </div>
        </div>
      {/each}
    {:else if response}
      <div class="flex min-h-[40vh] w-full flex-col place-content-center items-center text-center">
        <Icon icon={mdiImageOffOutline} size="3.5em" />
        <p class="mt-5 text-3xl font-medium">{$t('no_results')}</p>
      </div>
    {/if}
  </section>
</UserPageLayout>
