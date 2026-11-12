// fork: imports view - lists the run records the import tools write (journal intake, video upload, message day
// pages) and shows each run's affected assets. Read-only: the server never writes or deletes a record.
import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { join } from 'node:path';
import { StorageCore } from 'src/cores/storage.core.js';
import { AssetResponseDto, mapAsset } from 'src/dtos/asset-response.dto.js';
import { AuthDto } from 'src/dtos/auth.dto.js';
import {
  IMPORT_RUN_ID,
  ImportRunListResponseDto,
  ImportRunRecord,
  ImportRunRecordSchema,
  ImportRunResponseDto,
  ImportRunSummaryDto,
} from 'src/dtos/import-run.dto.js';
import { AssetVisibility } from 'src/enum.js';
import { BaseService } from 'src/services/base.service.js';

const MAX_RECORDS = 2000;
const MAX_RECORD_BYTES = 4 * 1024 * 1024;

/** Where the records live: IMMICH_IMPORT_RUNS_DIR, else <media location>/import-runs. */
export const importRunsDir = () =>
  process.env.IMMICH_IMPORT_RUNS_DIR || join(StorageCore.getMediaLocation(), 'import-runs');

const toTime = (value: string) => {
  const time = Date.parse(value);
  return Number.isNaN(time) ? 0 : time;
};

const summarize = (record: ImportRunRecord): ImportRunSummaryDto => ({
  id: record.id,
  kind: record.kind,
  name: record.name,
  title: record.title,
  startedAt: record.startedAt,
  finishedAt: record.finishedAt ?? null,
  status: record.status,
  counts: {
    new: record.new.length,
    updated: record.updated.length,
    held: record.held.length,
    problems: record.problems.length,
  },
});

const allAssetIds = (record: ImportRunRecord) => [
  ...record.new,
  ...record.updated,
  ...record.held.flatMap((held) => (held.assetId ? [held.assetId] : [])),
];

@Injectable()
export class ImportRunService extends BaseService {
  async getAll(auth: AuthDto): Promise<ImportRunListResponseDto> {
    const { records, unreadable } = await this.readRecords();
    const visible = auth.user.isAdmin ? records : await this.ownedRecords(auth, records);
    const items = visible
      .map((record) => summarize(record))
      .sort((a, b) => toTime(b.startedAt) - toTime(a.startedAt) || b.id.localeCompare(a.id));
    return { items, unreadable };
  }

  async get(auth: AuthDto, id: string): Promise<ImportRunResponseDto> {
    if (!IMPORT_RUN_ID.test(id)) {
      throw new BadRequestException('Invalid import run id');
    }
    const record = await this.readRecord(id);
    if (!record) {
      throw new NotFoundException('Import run not found');
    }

    const ids = [...new Set(allAssetIds(record))];
    const rows = ids.length > 0 ? await this.assetRepository.getByIdsWithAllRelationsButStacks(ids, auth.user.id) : [];
    const canSee = (row: (typeof rows)[number]) =>
      row.ownerId === auth.user.id &&
      !row.deletedAt &&
      (row.visibility !== AssetVisibility.Locked || !!auth.session?.hasElevatedPermission);
    const byId = new Map(rows.filter((row) => canSee(row)).map((row) => [row.id, row]));
    if (!auth.user.isAdmin && byId.size === 0) {
      throw new NotFoundException('Import run not found');
    }

    const pick = (list: string[]): AssetResponseDto[] =>
      [...new Set(list)]
        .flatMap((assetId) => {
          const row = byId.get(assetId);
          return row ? [row] : [];
        })
        .sort(
          (a, b) =>
            new Date(a.localDateTime).getTime() - new Date(b.localDateTime).getTime() ||
            a.originalFileName.localeCompare(b.originalFileName),
        )
        .map((row) => mapAsset(row, { auth }));

    const held = record.held.map((item) => ({
      name: item.name,
      assetId: item.assetId ?? null,
      reason: item.reason,
    }));
    const assets = {
      new: pick(record.new),
      updated: pick(record.updated),
      held: pick(held.flatMap((item) => (item.assetId ? [item.assetId] : []))),
    };

    return {
      ...summarize(record),
      tool: record.tool,
      source: record.source,
      log: record.log,
      held,
      problems: record.problems,
      notes: record.notes,
      assets,
      missing: ids.filter((assetId) => !byId.has(assetId)).length,
    };
  }

  private async ownedRecords(auth: AuthDto, records: ImportRunRecord[]) {
    const ids = [...new Set(records.flatMap((record) => allAssetIds(record)))];
    if (ids.length === 0) {
      return [];
    }
    const rows = await this.assetRepository.getByIds(ids);
    const owned = new Set(rows.filter((row) => row.ownerId === auth.user.id).map((row) => row.id));
    return records.filter((record) => allAssetIds(record).some((assetId) => owned.has(assetId)));
  }

  private async readRecord(id: string): Promise<ImportRunRecord | undefined> {
    try {
      const record = this.parse(await this.storageRepository.readFile(join(importRunsDir(), `${id}.json`)));
      return record?.id === id ? record : undefined;
    } catch {
      return undefined;
    }
  }

  private async readRecords() {
    let names: string[];
    try {
      names = await this.storageRepository.readdir(importRunsDir());
    } catch {
      return { records: [], unreadable: 0 };
    }
    const files = names.filter((name) => name.endsWith('.json') && IMPORT_RUN_ID.test(name.slice(0, -5)));
    const records: ImportRunRecord[] = [];
    let unreadable = 0;
    for (const name of files.sort().slice(-MAX_RECORDS)) {
      try {
        const record = this.parse(await this.storageRepository.readFile(join(importRunsDir(), name)));
        if (record && record.id === name.slice(0, -5)) {
          records.push(record);
          continue;
        }
      } catch {
        // fall through: counted as unreadable
      }
      unreadable++;
      this.logger.warn(`Skipping import run record ${name}: not a valid run record`);
    }
    return { records, unreadable };
  }

  private parse(buffer: Buffer): ImportRunRecord | undefined {
    if (buffer.length > MAX_RECORD_BYTES) {
      return undefined;
    }
    const result = ImportRunRecordSchema.safeParse(JSON.parse(buffer.toString('utf8')));
    return result.success ? result.data : undefined;
  }
}
