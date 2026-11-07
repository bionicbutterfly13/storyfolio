// fork: sequence navigation (Command-click on the viewer's ‹ ›)
import { Controller, Get, Param, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import type { AuthDto } from 'src/dtos/auth.dto.js';
import { Endpoint, HistoryBuilder } from 'src/decorators.js';
import { JournalFilterQueryDto } from 'src/dtos/journal-filter.dto.js';
import { SequenceNeighboursResponseDto } from 'src/dtos/sequence-neighbour.dto.js';
import { ApiTag, Permission } from 'src/enum.js';
import { Auth, Authenticated } from 'src/middleware/auth.guard.js';
import { SequenceNeighbourService } from 'src/services/sequence-neighbour.service.js';
import { UUIDParamDto } from 'src/validation.js';

@ApiTags(ApiTag.Assets)
@Controller('assets')
export class SequenceNeighbourController {
  constructor(private service: SequenceNeighbourService) {}

  @Get(':id/sequence-neighbours')
  @Authenticated({ permission: Permission.AssetRead })
  @Endpoint({
    summary: 'Get timeline-sequence neighbours',
    description:
      'Get the assets immediately before and after an asset in the main timeline order (date, capture time, file name), within the timeline scope of the authenticated user (own and partner assets, timeline visibility, not trashed, stack primaries only), optionally restricted by the journal filter.',
    history: new HistoryBuilder().added('v3.3.3').beta('v3.3.3'),
  })
  getSequenceNeighbours(
    @Auth() auth: AuthDto,
    @Param() { id }: UUIDParamDto,
    @Query() { journal }: JournalFilterQueryDto,
  ): Promise<SequenceNeighboursResponseDto> {
    return this.service.getNeighbours(auth, id, journal);
  }
}
