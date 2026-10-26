// fork: find similar (set-based CLIP search)
import { Body, Controller, HttpCode, HttpStatus, Post } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import type { AuthDto } from 'src/dtos/auth.dto.js';
import { Endpoint, HistoryBuilder } from 'src/decorators.js';
import { SimilarSearchDto, SimilarSearchResponseDto } from 'src/dtos/similar-search.dto.js';
import { ApiTag, Permission } from 'src/enum.js';
import { Auth, Authenticated } from 'src/middleware/auth.guard.js';
import { SimilarSearchService } from 'src/services/similar-search.service.js';

@ApiTags(ApiTag.Search)
@Controller('search')
export class SimilarSearchController {
  constructor(private service: SimilarSearchService) {}

  @Post('similar')
  @Authenticated({ permission: Permission.AssetRead })
  @HttpCode(HttpStatus.OK)
  @Endpoint({
    summary: 'Find assets similar to a set',
    description:
      'Find your assets that are visually similar to a set of reference assets (or every asset in an album), using smart search embeddings. Reference assets and album members are excluded from the results.',
    history: new HistoryBuilder().added('v3.3.3').beta('v3.3.3'),
  })
  searchSimilar(@Auth() auth: AuthDto, @Body() dto: SimilarSearchDto): Promise<SimilarSearchResponseDto> {
    return this.service.searchSimilar(auth, dto);
  }
}
