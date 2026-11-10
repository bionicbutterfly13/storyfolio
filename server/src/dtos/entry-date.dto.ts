// fork: entry dates
import { createZodDto } from 'nestjs-zod';
import z from 'zod';
import { AssetResponseSchema } from 'src/dtos/asset-response.dto.js';
import { JournalFilterSchema } from 'src/dtos/journal-filter.dto.js';
import { AssetOrderSchema } from 'src/enum.js';

const IsoDate = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .describe('Date (YYYY-MM-DD)');

export const EntryDateSyncSchema = z
  .object({
    assetIds: z
      .array(z.uuidv4())
      .max(10_000)
      .optional()
      .describe('Assets to rebuild; all assets with page text when omitted'),
    dryRun: z.boolean().default(true).describe('Count only, write nothing (default true)'),
  })
  .meta({ id: 'EntryDateSyncDto' });

export class EntryDateSyncDto extends createZodDto(EntryDateSyncSchema) {}

export const EntryDateSyncResponseSchema = z
  .object({
    dryRun: z.boolean(),
    assets: z.int().describe('Assets read'),
    rows: z.int().describe('Rows computed'),
    headers: z.int().describe('Header rows'),
    mentions: z.int().describe('Mention rows'),
    tags: z.int().describe('Rows from YYYY-MM-DD tags'),
    changedAssets: z.int().describe('Assets whose rows differ from the stored ones'),
  })
  .meta({ id: 'EntryDateSyncResponseDto' });

export class EntryDateSyncResponseDto extends createZodDto(EntryDateSyncResponseSchema) {}

export const EntryDateSearchSchema = z
  .object({
    query: z
      .string()
      .max(100)
      .optional()
      .describe('Free text such as June 16 or 6/16/95; no items when it is not one date'),
    date: IsoDate.optional(),
    month: z.int().min(1).max(12).optional().describe('Month (with day, every year unless year is set)'),
    day: z.int().min(1).max(31).optional(),
    year: z.int().min(1000).max(9999).optional(),
    includeMentions: z.boolean().default(false).describe('Also dates mentioned inside a sentence'),
    order: AssetOrderSchema.optional().describe('Entry-date order (default asc)'),
    size: z.int().min(1).max(1000).default(250),
    journal: JournalFilterSchema.optional(),
  })
  .refine((v) => v.query !== undefined || !!v.date || (v.month !== undefined && v.day !== undefined), {
    message: 'Either query, date or month+day is required',
  })
  .meta({ id: 'EntryDateSearchDto' });

export class EntryDateSearchDto extends createZodDto(EntryDateSearchSchema) {}

export const EntryDateSourceSchema = z.enum(['header', 'mention', 'tag', 'page']).meta({ id: 'EntryDateSource' });

export const EntryDateItemSchema = z
  .object({
    asset: AssetResponseSchema,
    entryDate: IsoDate,
    pageDate: IsoDate.describe("The asset's own (local) date"),
    line: z.int().describe('Line of the entry header (0 for tags and the page date)'),
    source: EntryDateSourceSchema,
    confidence: z.number().meta({ format: 'double' }),
    midPage: z.boolean().describe("The entry starts mid-page: entry date is not the asset's own date"),
  })
  .meta({ id: 'EntryDateItemDto' });

export const EntryDateSearchResponseSchema = z
  .object({
    items: z.array(EntryDateItemSchema),
    month: z.int().optional().describe('Searched month (absent when query is not a date)'),
    day: z.int().optional().describe('Searched day'),
    year: z.int().optional().describe('Searched year (absent: every year)'),
  })
  .meta({ id: 'EntryDateSearchResponseDto' });

export class EntryDateSearchResponseDto extends createZodDto(EntryDateSearchResponseSchema) {}
