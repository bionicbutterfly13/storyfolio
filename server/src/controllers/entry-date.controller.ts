// fork: entry dates
import { Body, Controller, HttpCode, HttpStatus, Post } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Endpoint, HistoryBuilder } from 'src/decorators.js';
import type { AuthDto } from 'src/dtos/auth.dto.js';
import {
  EntryDateSearchDto,
  EntryDateSearchResponseDto,
  EntryDateSyncDto,
  EntryDateSyncResponseDto,
} from 'src/dtos/entry-date.dto.js';
import { ApiTag, Permission } from 'src/enum.js';
import { Auth, Authenticated } from 'src/middleware/auth.guard.js';
import { EntryDateService } from 'src/services/entry-date.service.js';

@ApiTags(ApiTag.Search)
@Controller()
export class EntryDateController {
  constructor(private service: EntryDateService) {}

  // Method names are the OpenAPI operationIds.
  @Post('entry-dates/sync')
  @Authenticated({ permission: Permission.JobCreate, admin: true })
  @HttpCode(HttpStatus.OK)
  @Endpoint({
    summary: 'Rebuild entry dates',
    description:
      'Re-extract the entry dates written on pages (description text) and YYYY-MM-DD tags into asset_entry_date. ' +
      'dryRun (default true) only counts.',
    history: new HistoryBuilder().added('v3.3.5').alpha('v3.3.5'),
  })
  syncEntryDates(@Body() dto: EntryDateSyncDto): Promise<EntryDateSyncResponseDto> {
    return this.service.sync(dto);
  }

  @Post('search/entry-date')
  @Authenticated({ permission: Permission.AssetRead })
  @HttpCode(HttpStatus.OK)
  @Endpoint({
    summary: 'Pages by entry date',
    description:
      'Pages whose own date or a written entry date (an entry that starts mid-page) matches the date. ' +
      'month+day without year matches every year.',
    history: new HistoryBuilder().added('v3.3.5').alpha('v3.3.5'),
  })
  searchEntryDate(@Auth() auth: AuthDto, @Body() dto: EntryDateSearchDto): Promise<EntryDateSearchResponseDto> {
    return this.service.search(auth, dto);
  }
}
