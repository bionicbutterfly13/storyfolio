// fork: filtered-upload duplicate detection
import {
  Body,
  Controller,
  HttpCode,
  HttpStatus,
  ParseFilePipe,
  Post,
  UploadedFiles,
  UseInterceptors,
} from '@nestjs/common';
import { ApiBody, ApiConsumes, ApiTags } from '@nestjs/swagger';
import type { UploadFiles } from 'src/types.js';
import { Endpoint, HistoryBuilder } from 'src/decorators.js';
import { AssetUploadClassifyDto, AssetUploadClassifyResponseDto } from 'src/dtos/asset-classify.dto.js';
import { type AuthDto } from 'src/dtos/auth.dto.js';
import { ApiTag, Permission, RouteKey } from 'src/enum.js';
import { Auth, Authenticated } from 'src/middleware/auth.guard.js';
import { FileUploadInterceptor, getFiles } from 'src/middleware/file-upload.interceptor.js';
import { AssetClassifyService } from 'src/services/asset-classify.service.js';
import { FileNotEmptyValidator } from 'src/validation.js';

// RouteKey.Asset is required: FileUploadInterceptor selects its multipart handler by controller path.
@ApiTags(ApiTag.Assets)
@Controller(RouteKey.Asset)
export class AssetClassifyController {
  constructor(private service: AssetClassifyService) {}

  @Post('classify')
  @HttpCode(HttpStatus.OK)
  @Authenticated({ permission: Permission.AssetUpload })
  @UseInterceptors(FileUploadInterceptor)
  @ApiConsumes('multipart/form-data')
  @ApiBody({ description: 'Upload candidate', type: AssetUploadClassifyDto })
  @Endpoint({
    summary: 'Classify an upload candidate',
    description:
      'Compares a candidate file with every photo and video the user can see (including archive, locked folder, ' +
      'hidden, trash and partner assets) and returns exact, smaller_or_same, larger_original, larger_other, edited ' +
      'or new, with the matched asset. The file is analysed and discarded, never stored.',
    history: new HistoryBuilder().added('v3.3.5').alpha('v3.3.5'),
  })
  classifyAssetUpload(
    @Auth() auth: AuthDto,
    @UploadedFiles(new ParseFilePipe({ validators: [new FileNotEmptyValidator(['assetData'])] })) files: UploadFiles,
    @Body() dto: AssetUploadClassifyDto,
  ): Promise<AssetUploadClassifyResponseDto> {
    const { file } = getFiles(files);
    return this.service.classifyUpload(auth, dto, file);
  }
}
