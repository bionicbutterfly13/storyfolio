// fork: imports view
import { Controller, Get, Param } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import type { AuthDto } from 'src/dtos/auth.dto.js';
import { Endpoint, HistoryBuilder } from 'src/decorators.js';
import { ImportRunListResponseDto, ImportRunResponseDto } from 'src/dtos/import-run.dto.js';
import { ApiTag, Permission } from 'src/enum.js';
import { Auth, Authenticated } from 'src/middleware/auth.guard.js';
import { ImportRunService } from 'src/services/import-run.service.js';

@ApiTags(ApiTag.Assets)
@Controller('import-runs')
export class ImportRunController {
  constructor(private service: ImportRunService) {}

  @Get()
  @Authenticated({ permission: Permission.AssetRead })
  @Endpoint({
    summary: 'List import runs',
    description:
      'Runs recorded by the library import tools (journal intake, video upload, message day pages), newest first, ' +
      'with counts of new, updated in place, held and problems.',
    history: new HistoryBuilder().added('v3.3.5').alpha('v3.3.5'),
  })
  getImportRuns(@Auth() auth: AuthDto): Promise<ImportRunListResponseDto> {
    return this.service.getAll(auth);
  }

  @Get(':id')
  @Authenticated({ permission: Permission.AssetRead })
  @Endpoint({
    summary: 'Get an import run',
    description: 'One run record with its affected assets grouped as new, updated in place and held.',
    history: new HistoryBuilder().added('v3.3.5').alpha('v3.3.5'),
  })
  getImportRun(@Auth() auth: AuthDto, @Param('id') id: string): Promise<ImportRunResponseDto> {
    return this.service.get(auth, id);
  }
}
