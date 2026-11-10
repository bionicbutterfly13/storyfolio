// fork: entry dates
import { Injectable } from '@nestjs/common';
import { mapAsset } from 'src/dtos/asset-response.dto.js';
import { AuthDto } from 'src/dtos/auth.dto.js';
import {
  EntryDateSearchDto,
  EntryDateSearchResponseDto,
  EntryDateSyncDto,
  EntryDateSyncResponseDto,
} from 'src/dtos/entry-date.dto.js';
import { AssetOrder } from 'src/enum.js';
import { BaseService } from 'src/services/base.service.js';
import { getMyPartnerIds } from 'src/utils/asset.util.js';
import {
  DateQuery,
  ENTRY_DATE_MIN_CONFIDENCE,
  extractEntryDates,
  isIsoCalendarDate,
  parseDateQuery,
} from 'src/utils/entry-dates.js';
import { journalFilterFor } from 'src/utils/journal-filter.js';

const SYNC_BATCH = 500;

export type EntryDateRow = {
  assetId: string;
  date: string;
  line: number;
  source: string;
  confidence: number;
  text: string;
};

/** Rows for one asset: every extracted date, plus a 'tag' row per YYYY-MM-DD tag with no header for that date. */
export const computeEntryDateRows = (source: {
  id: string;
  pageDate: string;
  description: string | null;
  tags: string[];
}): EntryDateRow[] => {
  const rows: EntryDateRow[] = [];
  const seen = new Set<string>();
  for (const hit of extractEntryDates(source.description ?? '', source.pageDate)) {
    const key = `${hit.line}|${hit.date}`;
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    rows.push({ assetId: source.id, ...hit });
  }
  const headerDates = new Set(rows.filter((r) => r.source === 'header').map((r) => r.date));
  for (const tag of new Set(source.tags)) {
    // a real calendar day only: Date.parse accepts 2018-02-30, which the Postgres date insert rejects
    if (!headerDates.has(tag) && isIsoCalendarDate(tag)) {
      rows.push({ assetId: source.id, date: tag, line: 0, source: 'tag', confidence: 1, text: tag });
    }
  }
  return rows;
};

const rowKey = (r: EntryDateRow) => `${r.line}|${r.date}|${r.source}|${r.confidence.toFixed(3)}|${r.text}`;

@Injectable()
export class EntryDateService extends BaseService {
  async sync(dto: EntryDateSyncDto): Promise<EntryDateSyncResponseDto> {
    const dryRun = dto.dryRun ?? true;
    const result: EntryDateSyncResponseDto = {
      dryRun,
      assets: 0,
      rows: 0,
      headers: 0,
      mentions: 0,
      tags: 0,
      changedAssets: 0,
    };

    const process = async (sources: Awaited<ReturnType<typeof this.searchRepository.getEntryDateSources>>) => {
      const ids = sources.map((s) => s.id);
      const rows = sources.flatMap((s) => computeEntryDateRows(s));
      const stored = await this.searchRepository.getEntryDateRows(ids);
      const before = new Map<string, string[]>();
      for (const r of stored) {
        before.set(r.assetId, [...(before.get(r.assetId) ?? []), rowKey(r)]);
      }
      const after = new Map<string, string[]>();
      for (const r of rows) {
        after.set(r.assetId, [...(after.get(r.assetId) ?? []), rowKey(r)]);
      }
      const changed = ids.filter(
        (id) => (before.get(id) ?? []).toSorted().join('\n') !== (after.get(id) ?? []).toSorted().join('\n'),
      );

      result.assets += sources.length;
      result.rows += rows.length;
      result.headers += rows.filter((r) => r.source === 'header').length;
      result.mentions += rows.filter((r) => r.source === 'mention').length;
      result.tags += rows.filter((r) => r.source === 'tag').length;
      result.changedAssets += changed.length;

      if (!dryRun && changed.length > 0) {
        const changedSet = new Set(changed);
        await this.searchRepository.replaceEntryDates(
          changed,
          rows.filter((r) => changedSet.has(r.assetId)),
        );
      }
    };

    if (dto.assetIds) {
      for (let i = 0; i < dto.assetIds.length; i += SYNC_BATCH) {
        const assetIds = dto.assetIds.slice(i, i + SYNC_BATCH);
        await process(await this.searchRepository.getEntryDateSources({ assetIds, limit: assetIds.length }));
      }
    } else {
      let afterId: string | undefined;
      for (;;) {
        const sources = await this.searchRepository.getEntryDateSources({ afterId, limit: SYNC_BATCH });
        if (sources.length === 0) {
          break;
        }
        await process(sources);
        afterId = sources.at(-1)!.id;
      }
    }

    this.logger.log(
      `entry dates ${dryRun ? 'dry run' : 'sync'}: ${result.assets} assets, ${result.rows} rows, ${result.changedAssets} changed`,
    );
    return result;
  }

  async search(auth: AuthDto, dto: EntryDateSearchDto): Promise<EntryDateSearchResponseDto> {
    let date: DateQuery;
    if (dto.query !== undefined && !dto.date && dto.month === undefined) {
      const parsed = parseDateQuery(dto.query);
      if (!parsed) {
        return { items: [] };
      }
      date = parsed;
    } else if (dto.date) {
      date = {
        year: Number(dto.date.slice(0, 4)),
        month: Number(dto.date.slice(5, 7)),
        day: Number(dto.date.slice(8, 10)),
      };
    } else {
      date = { month: dto.month!, day: dto.day!, year: dto.year };
    }
    const size = dto.size ?? 250;
    const partnerIds = await getMyPartnerIds({
      userId: auth.user.id,
      repository: this.partnerRepository,
      timelineEnabled: true,
    });
    const desc = dto.order === AssetOrder.Desc;
    const { entries, pages } = await this.searchRepository.searchEntryDates({
      date,
      includeMentions: dto.includeMentions ?? false,
      minConfidence: ENTRY_DATE_MIN_CONFIDENCE,
      viewingUserId: auth.user.id,
      userIds: [auth.user.id, ...partnerIds],
      journal: journalFilterFor(auth, dto.journal, {}),
      visibility: auth.session?.hasElevatedPermission ? undefined : 'not-locked',
      orderDirection: desc ? 'desc' : 'asc',
      size,
    });

    // One item per (asset, entry date): an extracted/tag row wins over the bare page-date match.
    const items = new Map<string, EntryDateSearchResponseDto['items'][number] & { localDateTime: Date }>();
    for (const row of entries) {
      const key = `${row.id}|${row.entryDate}`;
      if (items.has(key)) {
        continue;
      }
      items.set(key, {
        asset: mapAsset(row, { auth }),
        entryDate: row.entryDate,
        pageDate: row.pageDate,
        line: row.entryLine,
        source: row.entrySource as 'header' | 'mention' | 'tag',
        confidence: row.entryConfidence,
        midPage: row.entryDate !== row.pageDate,
        localDateTime: row.localDateTime,
      });
    }
    for (const row of pages) {
      const key = `${row.id}|${row.entryDate}`;
      if (items.has(key)) {
        continue;
      }
      items.set(key, {
        asset: mapAsset(row, { auth }),
        entryDate: row.entryDate,
        pageDate: row.pageDate,
        line: 0,
        source: 'page',
        confidence: 1,
        midPage: false,
        localDateTime: row.localDateTime,
      });
    }

    const sign = desc ? -1 : 1;
    const sorted = [...items.values()].sort(
      (a, b) =>
        sign * a.entryDate.localeCompare(b.entryDate) ||
        sign * (new Date(a.localDateTime).getTime() - new Date(b.localDateTime).getTime()) ||
        a.line - b.line,
    );
    return {
      items: sorted.slice(0, size).map(({ localDateTime: _l, ...item }) => item),
      month: date.month,
      day: date.day,
      ...(date.year === undefined ? {} : { year: date.year }),
    };
  }
}
