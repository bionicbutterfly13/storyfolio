// fork: filtered-upload replace mechanism
import { Body, Controller, Param, ParseFilePipe, Put, UploadedFiles, UseInterceptors } from '@nestjs/common';
import { ApiBody, ApiConsumes, ApiTags } from '@nestjs/swagger';
import type { UploadFiles } from 'src/types.js';
import { Endpoint, HistoryBuilder } from 'src/decorators.js';
import { AssetReplaceDto, AssetReplaceResponseDto } from 'src/dtos/asset-replace.dto.js';
import { type AuthDto } from 'src/dtos/auth.dto.js';
import { ApiTag, Permission, RouteKey } from 'src/enum.js';
import { Auth, Authenticated } from 'src/middleware/auth.guard.js';
import { FileUploadInterceptor, getFiles } from 'src/middleware/file-upload.interceptor.js';
import { AssetReplaceService } from 'src/services/asset-replace.service.js';
import { FileNotEmptyValidator, UUIDParamDto } from 'src/validation.js';

// RouteKey.Asset is required: FileUploadInterceptor selects its multipart handler by controller path.
@ApiTags(ApiTag.Assets)
@Controller(RouteKey.Asset)
export class AssetReplaceController {
  constructor(private service: AssetReplaceService) {}

  @Put(':id/replace')
  @Authenticated({ permission: Permission.AssetUpdate })
  @UseInterceptors(FileUploadInterceptor)
  @ApiConsumes('multipart/form-data')
  @ApiBody({ description: 'Replacement file', type: AssetReplaceDto })
  @Endpoint({
    summary: 'Replace asset file',
    description:
      'Swaps the file of an owned asset for a better version. The asset keeps its ID, name, albums, people, ' +
      'tags, edits and every existing metadata value; the new file only fills empty metadata. The old file is ' +
      'moved to the quarantine folder. Requires asset.upload in addition to asset.update.',
    history: new HistoryBuilder().added('v3.3.5').alpha('v3.3.5'),
  })
  replaceAssetFile(
    @Auth() auth: AuthDto,
    @Param() { id }: UUIDParamDto,
    @UploadedFiles(new ParseFilePipe({ validators: [new FileNotEmptyValidator(['assetData'])] })) files: UploadFiles,
    @Body() dto: AssetReplaceDto,
  ): Promise<AssetReplaceResponseDto> {
    const { file, sidecarFile } = getFiles(files);
    return this.service.replaceAsset(auth, id, dto, file, sidecarFile);
  }
}
