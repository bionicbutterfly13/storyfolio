// fork: find similar (set-based CLIP search). Kept in its own file so upstream merges of search.dto.ts stay clean.
import { createZodDto } from 'nestjs-zod';
import z from 'zod';
import { AssetResponseSchema } from 'src/dtos/asset-response.dto.js';
import { AssetTypeSchema } from 'src/enum.js';

export enum SimilarSearchMode {
  /** search once with the mean of the reference embeddings; finds the common theme */
  Average = 'average',
  /** search once per reference and keep each hit's best match; handles varied sets */
  Union = 'union',
}

export const SimilarSearchModeSchema = z
  .enum(SimilarSearchMode)
  .describe('How the reference set is matched')
  .meta({ id: 'SimilarSearchMode' });

/** union mode runs one query per reference; larger sets are sampled evenly down to this many */
export const SIMILAR_SEARCH_MAX_UNION_REFERENCES = 200;

const SimilarSearchSchema = z
  .object({
    assetIds: z.array(z.uuidv4()).min(1).max(5000).optional().describe('Reference asset IDs (use this or albumId)'),
    albumId: z
      .uuidv4()
      .optional()
      .describe('Use every asset in this album as the reference set (use this or assetIds)'),
    mode: SimilarSearchModeSchema.default(SimilarSearchMode.Average),
    type: AssetTypeSchema.optional().describe('Only return assets of this type'),
    size: z.int().min(1).max(500).default(100).describe('Number of results to return'),
  })
  .refine((dto) => (dto.assetIds === undefined) !== (dto.albumId === undefined), {
    message: 'Exactly one of assetIds or albumId must be set',
  })
  .meta({ id: 'SimilarSearchDto' });

const SimilarSearchItemSchema = z
  .object({
    asset: AssetResponseSchema,
    score: z.number().describe('Cosine similarity to the reference set (higher is closer)').meta({ format: 'double' }),
  })
  .meta({ id: 'SimilarSearchItemDto' });

const SimilarSearchResponseSchema = z
  .object({
    referenceCount: z.int().describe('Number of reference assets requested'),
    referencesUsed: z.int().describe('Number of reference assets that had an embedding and were used'),
    missingEmbeddingCount: z.int().describe('Reference assets skipped because they have no embedding yet'),
    items: z.array(SimilarSearchItemSchema),
  })
  .meta({ id: 'SimilarSearchResponseDto' });

export class SimilarSearchDto extends createZodDto(SimilarSearchSchema) {}
export class SimilarSearchItemDto extends createZodDto(SimilarSearchItemSchema) {}
export class SimilarSearchResponseDto extends createZodDto(SimilarSearchResponseSchema) {}
