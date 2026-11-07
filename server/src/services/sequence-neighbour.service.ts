// fork: sequence navigation (Command-click on the viewer's ‹ ›)
import { Injectable } from '@nestjs/common';
import { AuthDto } from 'src/dtos/auth.dto.js';
import { SequenceNeighboursResponseDto } from 'src/dtos/sequence-neighbour.dto.js';
import { Permission } from 'src/enum.js';
import { BaseService } from 'src/services/base.service.js';
import { getMyPartnerIds } from 'src/utils/asset.util.js';

@Injectable()
export class SequenceNeighbourService extends BaseService {
  async getNeighbours(auth: AuthDto, id: string): Promise<SequenceNeighboursResponseDto> {
    await this.requireAccess({ auth, permission: Permission.AssetRead, ids: [id] });

    // the main Photos timeline: own assets plus partners shown in the timeline
    const partnerIds = await getMyPartnerIds({
      userId: auth.user.id,
      repository: this.partnerRepository,
      timelineEnabled: true,
    });
    const userIds = [auth.user.id, ...partnerIds];
    const [previous, next] = await Promise.all([
      this.assetRepository.getSequenceNeighbour({ assetId: id, userIds, direction: 'previous' }),
      this.assetRepository.getSequenceNeighbour({ assetId: id, userIds, direction: 'next' }),
    ]);
    return { previous, next };
  }
}
