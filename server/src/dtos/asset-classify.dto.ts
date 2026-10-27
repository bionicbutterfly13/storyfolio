// fork: filtered-upload duplicate detection
import { createZodDto } from 'nestjs-zod';
import z from 'zod';
import { UploadFieldName } from 'src/dtos/asset-media.dto.js';
import { ApiCustomExtension, AssetVisibilitySchema } from 'src/enum.js';
import { AssetUploadClassification, AssetUploadMatchSource } from 'src/utils/asset-classify.js';

const AssetUploadClassifySchema = z
  .object({
    filename: z
      .string()
      .optional()
      .describe('Original file name of the candidate (used for extension and name matching)'),
    /**
     * Added to generate correct API docs and SDKs. File parts never reach the request body,
     * validation happens in the controller.
     */
    [UploadFieldName.ASSET_DATA]: z
      .any()
      .optional()
      .describe('Candidate file data. It is only analysed and never stored.')
      .meta({ type: 'string', format: 'binary', [ApiCustomExtension.Required]: true }),
  })
  .meta({ id: 'AssetUploadClassifyDto' });

const FileFactsSchema = z
  .object({
    width: z.int().nullable().describe('Width in pixels (oriented)'),
    height: z.int().nullable().describe('Height in pixels (oriented)'),
    fileSize: z.int().nullable().describe('File size in bytes'),
  })
  .meta({ id: 'AssetUploadClassifyFileDto' });

const AssetUploadClassifyResponseSchema = z
  .object({
    classification: z
      .enum(AssetUploadClassification)
      .describe(
        'exact / smaller_or_same: skip. larger_original: replace the matched asset. larger_other / edited: review. new: upload.',
      )
      .meta({ id: 'AssetUploadClassification' }),
    checksum: z.string().describe('Base64 encoded SHA1 checksum of the candidate'),
    assetId: z.uuidv4().optional().describe('Matched library asset'),
    matchedBy: z
      .enum(AssetUploadMatchSource)
      .optional()
      .describe('How the match was found')
      .meta({ id: 'AssetUploadMatchSource' }),
    isOwner: z.boolean().optional().describe('False when the matched asset belongs to a partner (skip only)'),
    canReplace: z.boolean().describe('Whether PUT /assets/{id}/replace can be used on the matched asset'),
    isTrashed: z.boolean().optional().describe('Matched asset is in the trash'),
    visibility: AssetVisibilitySchema.optional(),
    requiresUnlock: z
      .boolean()
      .optional()
      .describe(
        'Matched asset is in the locked folder or a protected album; do not show its thumbnail without the PIN',
      ),
    similarity: z.number().optional().describe('Visual similarity 0-1 (correlation)').meta({ format: 'double' }),
    // fork: rotation — Zod metadata feeds the OpenAPI response schema.
    matchedRotation: z
      .literal([0, 90, 180, 270])
      .optional()
      .describe('Clockwise rotation applied to the auto-oriented candidate to match the library image, in degrees')
      .meta({ type: 'integer' }),
    isOriginalLike: z.boolean().describe('Candidate has full camera EXIF and no editor software tag'),
    candidate: FileFactsSchema.describe('Candidate file facts'),
    match: FileFactsSchema.optional().describe('Matched asset file facts'),
    livePhotoMotionMissing: z
      .boolean()
      .describe('Candidate is a live photo still whose matched library photo has no motion clip; attach the clip'),
    livePhotoStillAssetId: z
      .uuidv4()
      .optional()
      .describe('Candidate is a live photo motion clip; this library still has no clip and should be linked to it'),
    reason: z.string().describe('Human readable explanation'),
  })
  .meta({ id: 'AssetUploadClassifyResponseDto' });

export class AssetUploadClassifyDto extends createZodDto(AssetUploadClassifySchema) {}
export class AssetUploadClassifyResponseDto extends createZodDto(AssetUploadClassifyResponseSchema) {}
