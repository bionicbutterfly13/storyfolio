// fork: all text
import { Body, Controller, HttpCode, HttpStatus, Post } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import type { AuthDto } from 'src/dtos/auth.dto.js';
import { Endpoint, HistoryBuilder } from 'src/decorators.js';
import { AllTextSearchDto } from 'src/dtos/all-text-search.dto.js';
import { SearchResponseDto } from 'src/dtos/search.dto.js';
import { ApiTag, Permission } from 'src/enum.js';
import { Auth, Authenticated } from 'src/middleware/auth.guard.js';
import { AllTextSearchService } from 'src/services/all-text-search.service.js';

@ApiTags(ApiTag.Search)
@Controller('search')
export class AllTextSearchController {
  constructor(private service: AllTextSearchService) {}

  // Method name is the OpenAPI operationId.
  @Post('all-text')
  @Authenticated({ permission: Permission.AssetRead })
  @HttpCode(HttpStatus.OK)
  @Endpoint({
    summary: 'Search all asset text',
    description:
      'Find assets whose description, OCR text, file name, path, tags, people names, album names, place or camera ' +
      'fields contain every query word (case- and accent-insensitive). Ordered by date, oldest first unless order=desc.',
    history: new HistoryBuilder().added('v3.3.5').alpha('v3.3.5'),
  })
  searchAllText(@Auth() auth: AuthDto, @Body() dto: AllTextSearchDto): Promise<SearchResponseDto> {
    return this.service.search(auth, dto);
  }
}
