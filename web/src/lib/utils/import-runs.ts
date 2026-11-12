// fork: imports view - pure helpers for the /imports pages
import type { AssetResponseDto, ImportRunResponseDto, ImportRunSummaryDto } from '@immich/sdk';
import type { Translations } from 'svelte-i18n';

export type ImportGroup = 'new' | 'updated' | 'held';

export const IMPORT_GROUPS: ImportGroup[] = ['new', 'updated', 'held'];

export const IMPORT_GROUP_LABEL_KEYS: Record<ImportGroup, Translations> = {
  new: 'imports_group_new',
  updated: 'imports_group_updated',
  held: 'imports_group_held',
};

const KIND_LABEL_KEYS: Record<string, Translations> = {
  journal: 'imports_kind_journal',
  video: 'imports_kind_video',
  messages: 'imports_kind_messages',
  fix: 'imports_kind_fix',
};

export const importKindLabelKey = (kind: string): Translations => KIND_LABEL_KEYS[kind] ?? 'imports_kind_other';

export const parseImportGroup = (value: string | null): ImportGroup | undefined =>
  IMPORT_GROUPS.find((group) => group === value);

export const groupCount = (run: ImportRunResponseDto, group: ImportGroup) =>
  group === 'held' ? run.held.length : run.counts[group];

/** The group the page shows: the one in the URL, else the first group with assets, else New. */
export const pickImportGroup = (run: ImportRunResponseDto, requested: ImportGroup | undefined): ImportGroup =>
  requested ?? IMPORT_GROUPS.find((group) => run.assets[group].length > 0) ?? 'new';

export const groupAssets = (run: ImportRunResponseDto, group: ImportGroup): AssetResponseDto[] => run.assets[group];

/** Held entries without a library asset (only a file name and a reason). */
export const heldWithoutAsset = (run: ImportRunResponseDto) => run.held.filter((item) => !item.assetId);

/** Held reasons by asset id, for the captions under held thumbnails. */
export const heldReasonById = (run: ImportRunResponseDto) =>
  new Map(run.held.flatMap((item) => (item.assetId ? [[item.assetId, item.reason ?? '']] : [])));

/** Runs grouped by calendar day of their start (local time, as written in the record), newest day first. */
export const groupRunsByDay = (runs: ImportRunSummaryDto[]) => {
  const days: { day: string; runs: ImportRunSummaryDto[] }[] = [];
  for (const run of runs) {
    const day = run.startedAt.slice(0, 10);
    const last = days.at(-1);
    if (last?.day === day) {
      last.runs.push(run);
    } else {
      days.push({ day, runs: [run] });
    }
  }
  return days;
};

/** "03:12" from an ISO time with offset, read as written (the import tool's local time). */
export const writtenTime = (iso: string | null | undefined) => {
  const match = /T(\d{2}):(\d{2})/.exec(iso ?? '');
  return match ? `${match[1]}:${match[2]}` : '';
};
