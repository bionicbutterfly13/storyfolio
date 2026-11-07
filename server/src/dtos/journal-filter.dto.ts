// fork: journal filter (All / Journals only / Photos only). Own file so upstream merges stay clean.
import { createZodDto } from 'nestjs-zod';
import z from 'zod';

export enum JournalFilter {
  All = 'all',
  Only = 'only',
  Exclude = 'exclude',
}

export const JournalFilterSchema = z
  .enum(JournalFilter)
  .describe(
    "Journal filter: 'all' (default, no filtering), 'only' (journal pages only) or 'exclude' (non-journal assets only). " +
      "A journal page is an asset carrying its owner's tag with the value 'Journal' (case-insensitive).",
  )
  .meta({ id: 'JournalFilter' });

const JournalFilterQuerySchema = z
  .object({
    journal: JournalFilterSchema.optional(),
  })
  .meta({ id: 'JournalFilterQueryDto' });

export class JournalFilterQueryDto extends createZodDto(JournalFilterQuerySchema) {}
