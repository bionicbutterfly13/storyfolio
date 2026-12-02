// fork: journal graph
import { Body, Controller, Get, HttpCode, HttpStatus, Param, Post } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import type { AuthDto } from 'src/dtos/auth.dto.js';
import { Endpoint, HistoryBuilder } from 'src/decorators.js';
import {
  JournalGraphAssetResponseDto,
  JournalGraphEntityIdParamDto,
  JournalGraphEntityPagesDto,
  JournalGraphEntityResponseDto,
  JournalGraphPagesResponseDto,
  JournalGraphSearchDto,
  JournalGraphSearchResponseDto,
  JournalGraphStatusResponseDto,
} from 'src/dtos/journal-graph.dto.js';
import { ApiTag, Permission } from 'src/enum.js';
import { Auth, Authenticated } from 'src/middleware/auth.guard.js';
import { JournalGraphService } from 'src/services/journal-graph.service.js';
import { UUIDParamDto } from 'src/validation.js';

@ApiTags(ApiTag.Search)
@Controller('journal-graph')
export class JournalGraphController {
  constructor(private service: JournalGraphService) {}

  // Method names are the OpenAPI operationIds.
  @Get('status')
  @Authenticated({ permission: Permission.AssetRead })
  @Endpoint({
    summary: 'Journal graph status',
    description:
      "Whether any of the caller's pages holds part of the journal graph. Signed-in only, so the public server " +
      'features never tell whether a graph exists.',
    history: new HistoryBuilder().added('v3.3.5').alpha('v3.3.5'),
  })
  getJournalGraphStatus(@Auth() auth: AuthDto): Promise<JournalGraphStatusResponseDto> {
    return this.service.getStatus(auth);
  }

  @Get('assets/:id')
  @Authenticated({ permission: Permission.AssetRead })
  @Endpoint({
    summary: 'Journal graph of a page',
    description:
      'The entities (people, places, events, groups, things) a page names, with the name as written there, and the ' +
      "relations it is evidence for. Page counts are over the caller's own pages only.",
    history: new HistoryBuilder().added('v3.3.5').alpha('v3.3.5'),
  })
  getJournalGraphAsset(@Auth() auth: AuthDto, @Param() { id }: UUIDParamDto): Promise<JournalGraphAssetResponseDto> {
    return this.service.getAsset(auth, id);
  }

  @Get('entities/:id')
  @Authenticated({ permission: Permission.AssetRead })
  @Endpoint({
    summary: 'Journal graph entity',
    description:
      "An entity with its page count, first and last page date, and the entities linked to it by a relation (at most 200, most pages first). Only the caller's own pages count; an entity none of them names is not found.",
    history: new HistoryBuilder().added('v3.3.5').alpha('v3.3.5'),
  })
  getJournalGraphEntity(
    @Auth() auth: AuthDto,
    @Param() { id }: JournalGraphEntityIdParamDto,
  ): Promise<JournalGraphEntityResponseDto> {
    return this.service.getEntity(auth, id);
  }

  @Post('entities/:id/pages')
  @Authenticated({ permission: Permission.AssetRead })
  @HttpCode(HttpStatus.OK)
  @Endpoint({
    summary: 'Pages of a journal graph entity',
    description:
      'The pages that name the entity or are evidence for one of its relations, by page date. With withEntityId, ' +
      'only the pages that name both or are evidence for a relation between them.',
    history: new HistoryBuilder().added('v3.3.5').alpha('v3.3.5'),
  })
  getJournalGraphEntityPages(
    @Auth() auth: AuthDto,
    @Param() { id }: JournalGraphEntityIdParamDto,
    @Body() dto: JournalGraphEntityPagesDto,
  ): Promise<JournalGraphPagesResponseDto> {
    return this.service.getEntityPages(auth, id, dto);
  }

  @Post('search')
  @Authenticated({ permission: Permission.AssetRead })
  @HttpCode(HttpStatus.OK)
  @Endpoint({
    summary: 'Search the journal graph',
    description:
      'The entities a query names (its name or an alias, or whole words of one; at most 25, most pages first) and ' +
      'the pages that name them or are evidence for their relations, by page date, oldest first.',
    history: new HistoryBuilder().added('v3.3.5').alpha('v3.3.5'),
  })
  searchJournalGraph(
    @Auth() auth: AuthDto,
    @Body() dto: JournalGraphSearchDto,
  ): Promise<JournalGraphSearchResponseDto> {
    return this.service.search(auth, dto);
  }
}
