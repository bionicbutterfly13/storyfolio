// fork: journal filter (All / Journals only / Photos only). Own file so upstream merges stay clean.
import { createZodDto } from 'nestjs-zod';
import z from 'zod';

/**
 * fork: messages toggle - the web combines the 3-state switch with the Messages on/off toggle into ONE value, so there
 * is no extra request parameter:
 *
 * | switch        | messages on        | messages off        |
 * | ------------- | ------------------ | ------------------- |
 * | All           | (nothing sent)     | all-no-messages     |
 * | Journals only | only-with-messages | only                |
 * | Photos only   | exclude            | exclude-no-messages |
 */
export enum JournalFilter {
  All = 'all',
  Only = 'only',
  Exclude = 'exclude',
  AllNoMessages = 'all-no-messages', // fork: messages toggle
  OnlyWithMessages = 'only-with-messages', // fork: messages toggle
  ExcludeNoMessages = 'exclude-no-messages', // fork: messages toggle
}

export const JournalFilterSchema = z
  .enum(JournalFilter)
  .describe(
    "Journal filter: 'all' (default, no filtering), 'only' (journal pages only), 'exclude' (non-journal assets only), " +
      "'all-no-messages' (everything except message items), 'only-with-messages' (journal pages and message items) or " +
      "'exclude-no-messages' (neither journal pages nor message items). A journal page is an asset carrying its owner's " +
      "tag with the value 'Journal' (case-insensitive); a message item carries its owner's tag 'Messages' or " +
      "'Messages/...' (case-insensitive).",
  )
  .meta({ id: 'JournalFilter' });

const JournalFilterQuerySchema = z
  .object({
    journal: JournalFilterSchema.optional(),
  })
  .meta({ id: 'JournalFilterQueryDto' });

export class JournalFilterQueryDto extends createZodDto(JournalFilterQuerySchema) {}
