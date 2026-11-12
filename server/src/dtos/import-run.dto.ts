// fork: imports view - read-only run records written by the library import tools (one JSON file per run)
import { createZodDto } from 'nestjs-zod';
import z from 'zod';
import { AssetResponseSchema } from 'src/dtos/asset-response.dto.js';

export const IMPORT_RUN_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,119}$/;

export const ImportRunKindSchema = z
  .enum(['journal', 'video', 'messages', 'fix', 'other'])
  .describe('What kind of import wrote the run')
  .meta({ id: 'ImportRunKind' });

/** One run record file (<records dir>/<id>.json), as the import tools write it. */
export const ImportRunRecordSchema = z.object({
  version: z.literal(1),
  id: z.string().regex(IMPORT_RUN_ID),
  kind: ImportRunKindSchema,
  name: z.string().min(1).max(200),
  title: z.string().max(300).optional(),
  startedAt: z.string().min(1),
  finishedAt: z.string().nullish(),
  status: z.string().max(40).default('ok'),
  tool: z.string().max(300).optional(),
  source: z.string().max(1000).optional(),
  log: z.string().max(1000).optional(),
  new: z.array(z.uuid()).default([]),
  updated: z.array(z.uuid()).default([]),
  held: z
    .array(
      z.object({
        name: z.string().min(1).max(300),
        assetId: z.uuid().nullish(),
        reason: z.string().max(2000).optional(),
      }),
    )
    .default([]),
  problems: z.array(z.string().max(2000)).default([]),
  notes: z.array(z.string().max(2000)).default([]),
});

export type ImportRunRecord = z.infer<typeof ImportRunRecordSchema>;

const ImportRunCountsSchema = z
  .object({
    new: z.int().describe('Assets the run created'),
    updated: z.int().describe('Existing assets the run updated in place'),
    held: z.int().describe('Pages or files the run held back'),
    problems: z.int().describe('Problems the run reported'),
  })
  .meta({ id: 'ImportRunCountsDto' });

export const ImportRunSummarySchema = z
  .object({
    id: z.string(),
    kind: ImportRunKindSchema,
    name: z.string().describe('Batch, file or thread name'),
    title: z.string().optional(),
    startedAt: z.string(),
    finishedAt: z.string().nullable(),
    status: z.string(),
    counts: ImportRunCountsSchema,
  })
  .meta({ id: 'ImportRunSummaryDto' });

export class ImportRunSummaryDto extends createZodDto(ImportRunSummarySchema) {}

export const ImportRunListResponseSchema = z
  .object({
    items: z.array(ImportRunSummarySchema),
    unreadable: z.int().describe('Record files skipped because they are not valid run records'),
  })
  .meta({ id: 'ImportRunListResponseDto' });

export class ImportRunListResponseDto extends createZodDto(ImportRunListResponseSchema) {}

const ImportRunHeldSchema = z
  .object({
    name: z.string(),
    assetId: z.string().nullable(),
    reason: z.string().optional(),
  })
  .meta({ id: 'ImportRunHeldDto' });

export const ImportRunResponseSchema = ImportRunSummarySchema.extend({
  tool: z.string().optional(),
  source: z.string().optional(),
  log: z.string().optional(),
  held: z.array(ImportRunHeldSchema),
  problems: z.array(z.string()),
  notes: z.array(z.string()),
  assets: z
    .object({
      new: z.array(AssetResponseSchema),
      updated: z.array(AssetResponseSchema),
      held: z.array(AssetResponseSchema),
    })
    .describe('The affected assets you can see, in timeline order (oldest first)'),
  missing: z.int().describe('Listed assets that are gone, trashed, locked or not yours'),
}).meta({ id: 'ImportRunResponseDto' });

export class ImportRunResponseDto extends createZodDto(ImportRunResponseSchema) {}
