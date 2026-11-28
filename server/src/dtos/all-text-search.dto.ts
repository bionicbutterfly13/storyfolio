// fork: all text
import { createZodDto } from 'nestjs-zod';
import z from 'zod';
import { BaseSearchSchema } from 'src/dtos/search.dto.js';
import { AssetOrderSchema } from 'src/enum.js';

// Trash filters are omitted on purpose: all-text search never returns trashed assets.
export const AllTextSearchSchema = BaseSearchSchema.omit({ trashedBefore: true, trashedAfter: true })
  .extend({
    query: z
      .string()
      .trim()
      .min(1)
      .max(1000)
      .describe(
        'Words to find in the description, OCR text, file name, path, tags, people names, album names, place or ' +
          'camera fields. Every word must appear (AND); `a OR b` accepts either. Case/accent-insensitive; dots in ' +
          'abbreviations are ignored (UN matches U.N.). Words of 1-3 characters match whole words, longer ones ' +
          'substrings. Double quotes group a phrase. At most 20 terms (400 Bad Request otherwise).',
      ),
    withExif: z.boolean().optional().describe('Include EXIF data in response'),
    withStacked: z.boolean().optional().describe('Include stacked assets'),
    size: z.int().min(1).max(1000).default(250).describe('Number of results to return'),
    page: z.int().min(1).optional().describe('Page number'),
    order: AssetOrderSchema.optional().describe('Date order of results (fileCreatedAt); defaults to asc, oldest first'),
    // fork: album search
    pageTextOnly: z
      .boolean()
      .optional()
      .describe(
        'Match only page text (description and OCR), with the same word rules. With albumIds and no visibility, ' +
          'results follow the album grid: timeline and archived assets.',
      ),
    // fork: search expand
    wordForms: z
      .boolean()
      .optional()
      .describe(
        'Also match words that start with each term (zest matches zestful, zesty, zestfulness). The word must start ' +
          'where the term starts, and a hyphenated word stays one word. Off: whole words only.',
      ),
    // fork: search groups
    partialWords: z
      .boolean()
      .optional()
      .describe(
        'Pages where a term appears inside a longer word of the page text (bump matches bumping, speedbumper), ' +
          'leaving out every asset the same search finds with whole words only. Terms of fewer than 3 letters or ' +
          'digits still match whole words only.',
      ),
  })
  .meta({ id: 'AllTextSearchDto' });

export class AllTextSearchDto extends createZodDto(AllTextSearchSchema) {}
