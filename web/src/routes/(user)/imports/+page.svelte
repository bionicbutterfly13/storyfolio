<script lang="ts">
  // fork: imports view - every recorded import run (journal intake, video upload, message day pages), newest first
  import UserPageLayout from '$lib/components/layouts/UserPageLayout.svelte';
  import { Route } from '$lib/route';
  import { locale } from '$lib/stores/preferences.store';
  import { groupRunsByDay, importKindLabelKey, writtenTime } from '$lib/utils/import-runs';
  import { Icon, Text } from '@immich/ui';
  import { mdiAlertOutline, mdiTrayArrowDown } from '@mdi/js';
  import { t } from 'svelte-i18n';
  import type { PageData } from './$types';

  type Props = {
    data: PageData;
  };

  let { data }: Props = $props();

  const days = $derived(groupRunsByDay(data.runs.items));

  const formatDay = (day: string) =>
    new Date(`${day}T00:00:00Z`).toLocaleDateString($locale, {
      weekday: 'long',
      year: 'numeric',
      month: 'long',
      day: 'numeric',
      timeZone: 'UTC',
    });
</script>

<UserPageLayout title={data.meta.title}>
  <section class="flex flex-col gap-2 px-4 pt-2 pb-4">
    <Text color="muted">{$t('imports_description')}</Text>
    {#if data.runs.unreadable > 0}
      <Text size="small" color="warning" data-testid="imports-unreadable">
        {$t('imports_unreadable', { values: { count: data.runs.unreadable } })}
      </Text>
    {/if}
  </section>

  <section class="px-4 pb-12">
    {#if days.length === 0}
      <div class="flex min-h-[40vh] w-full flex-col place-content-center items-center text-center">
        <Icon icon={mdiTrayArrowDown} size="3.5em" />
        <p class="mt-5 text-2xl font-medium">{$t('imports_empty')}</p>
      </div>
    {/if}
    {#each days as { day, runs } (day)}
      <div class="mb-6" data-testid="imports-day">
        <h2 class="mb-2 text-lg font-medium text-immich-fg dark:text-immich-dark-fg">{formatDay(day)}</h2>
        <ul class="flex flex-col gap-2">
          {#each runs as run (run.id)}
            <li>
              <a
                href={Route.viewImportRun({ id: run.id })}
                class="flex flex-wrap items-center gap-x-6 gap-y-1 rounded-xl border border-gray-200 px-4 py-3 hover:bg-subtle dark:border-gray-700"
                data-testid="import-run"
                data-run-id={run.id}
              >
                <span class="w-14 font-mono text-sm">{writtenTime(run.startedAt)}</span>
                <span class="min-w-48 grow">
                  <span class="block font-medium">{run.title ?? run.name}</span>
                  <span class="text-xs text-gray-500 dark:text-gray-400">{$t(importKindLabelKey(run.kind))}</span>
                </span>
                <span class="flex flex-wrap gap-4 text-sm" data-testid="import-run-counts">
                  <span>{$t('imports_count_new', { values: { count: run.counts.new } })}</span>
                  <span>{$t('imports_count_updated', { values: { count: run.counts.updated } })}</span>
                  <span>{$t('imports_count_held', { values: { count: run.counts.held } })}</span>
                  <span class={run.counts.problems > 0 ? 'inline-flex items-center gap-1 text-warning' : ''}>
                    {#if run.counts.problems > 0}
                      <Icon icon={mdiAlertOutline} size="16" />
                    {/if}
                    {$t('imports_count_problems', { values: { count: run.counts.problems } })}
                  </span>
                </span>
              </a>
            </li>
          {/each}
        </ul>
      </div>
    {/each}
  </section>
</UserPageLayout>
