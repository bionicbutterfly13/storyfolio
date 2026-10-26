// fork: filtered-upload replace mechanism
import { createZodDto } from 'nestjs-zod';
import z from 'zod';
import { UploadFieldName } from 'src/dtos/asset-media.dto.js';
import { ApiCustomExtension } from 'src/enum.js';

const AssetReplaceSchema = z
  .object({
    filename: z
      .string()
      .optional()
      .describe(
        'Name of the uploaded file. If given, it must have the same extension as the uploaded file part. ' +
          'The asset keeps its original file name.',
      ),
    /**
     * Added to generate correct API docs and SDKs. File parts never reach the request body,
     * validation happens in the controller.
     */
    [UploadFieldName.ASSET_DATA]: z
      .any()
      .optional()
      .describe('Replacement file data')
      .meta({ type: 'string', format: 'binary', [ApiCustomExtension.Required]: true }),
  })
  .meta({ id: 'AssetReplaceDto' });

export enum AssetReplaceStatus {
  Replaced = 'replaced',
}

const AssetReplaceResponseSchema = z
  .object({
    id: z.uuidv4().describe('Asset ID (unchanged)'),
    status: z.enum(AssetReplaceStatus).describe('Replace status').meta({ id: 'AssetReplaceStatus' }),
    checksum: z.string().describe('Base64 encoded SHA1 checksum of the new file'),
    previousChecksum: z.string().describe('Base64 encoded SHA1 checksum of the replaced file'),
  })
  .meta({ id: 'AssetReplaceResponseDto' });

export class AssetReplaceDto extends createZodDto(AssetReplaceSchema) {}
export class AssetReplaceResponseDto extends createZodDto(AssetReplaceResponseSchema) {}
