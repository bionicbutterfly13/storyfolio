// fork: journal graph
import { Injectable, NotFoundException } from '@nestjs/common';
import { MapAsset, mapAsset } from 'src/dtos/asset-response.dto.js';
import { AuthDto } from 'src/dtos/auth.dto.js';
import {
  JournalGraphAssetResponseDto,
  JournalGraphEntityPagesDto,
  JournalGraphEntityResponseDto,
  JournalGraphPagesResponseDto,
  JournalGraphSearchDto,
  JournalGraphSearchResponseDto,
  JournalGraphStatusResponseDto,
} from 'src/dtos/journal-graph.dto.js';
import { AssetOrder, Permission } from 'src/enum.js';
import { JournalGraphScope } from 'src/repositories/journal-graph.repository.js';
import { BaseService } from 'src/services/base.service.js';
import { getMyPartnerIds } from 'src/utils/asset.util.js';

const byTypeThenDirection = (a: { type: string; outgoing: boolean }, b: { type: string; outgoing: boolean }) =>
  a.type.localeCompare(b.type) || Number(b.outgoing) - Number(a.outgoing);

@Injectable()
export class JournalGraphService extends BaseService {
  // Signed in only: the public server features never tell whether a journal graph exists.
  async getStatus(auth: AuthDto): Promise<JournalGraphStatusResponseDto> {
    return { available: await this.journalGraphRepository.hasVisibleGraph(await this.scope(auth)) };
  }

  async getAsset(auth: AuthDto, id: string): Promise<JournalGraphAssetResponseDto> {
    await this.requireAccess({ auth, permission: Permission.AssetRead, ids: [id] });
    const { entities, relations } = await this.journalGraphRepository.getAssetGraph(id, await this.scope(auth));
    return {
      entities,
      relations: relations.map((relation) => ({
        id: relation.id,
        type: relation.type,
        src: { id: relation.srcId, type: relation.srcType, name: relation.srcName },
        dst: { id: relation.dstId, type: relation.dstType, name: relation.dstName },
        start: relation.start,
        end: relation.end,
        whenText: relation.whenText,
        unsure: relation.unsure,
      })),
    };
  }

  async getEntity(auth: AuthDto, id: number): Promise<JournalGraphEntityResponseDto> {
    const scope = await this.scope(auth);
    const [entity, connections] = await Promise.all([
      this.journalGraphRepository.getEntity(id, scope),
      this.journalGraphRepository.getConnections(id, scope),
    ]);
    if (!entity) {
      throw new NotFoundException('Entity not found');
    }
    return {
      ...entity,
      connections: connections.map((connection) => ({
        entity: { id: connection.id, type: connection.type, name: connection.name, kind: connection.kind },
        types: connection.types.toSorted(byTypeThenDirection),
        pageCount: connection.pageCount,
        firstDate: connection.firstDate,
        lastDate: connection.lastDate,
      })),
    };
  }

  async getEntityPages(
    auth: AuthDto,
    id: number,
    dto: JournalGraphEntityPagesDto,
  ): Promise<JournalGraphPagesResponseDto> {
    const scope = await this.scope(auth);
    const page = dto.page ?? 1;
    const result = await this.journalGraphRepository.getEntityPages(
      id,
      scope,
      { page, size: dto.size, order: dto.order ?? AssetOrder.Asc, withExif: dto.withExif },
      dto.withEntityId,
    );
    // An entity with no visible page does not exist for the caller; with withEntityId, no shared page is no error.
    if (result.total === 0 && !(await this.journalGraphRepository.getEntity(id, scope))) {
      throw new NotFoundException('Entity not found');
    }
    return this.mapPages(auth, page, result);
  }

  async search(auth: AuthDto, dto: JournalGraphSearchDto): Promise<JournalGraphSearchResponseDto> {
    if (dto.albumId) {
      await this.requireAccess({ auth, permission: Permission.AlbumRead, ids: [dto.albumId] });
    }
    const scope = await this.scope(auth, dto.albumId);
    const page = dto.page ?? 1;
    const entities = await this.journalGraphRepository.findEntities(dto.query, scope);
    const result = await this.journalGraphRepository.searchPages(
      entities.map(({ id }) => id),
      scope,
      { page, size: dto.size, order: dto.order ?? AssetOrder.Asc, withExif: dto.withExif },
    );
    return { entities, ...this.mapPages(auth, page, result) };
  }

  /**
   * The pages the lists and counts show, by the access rule of the all-text search: the caller's and their timeline
   * partners' pages, or every page of an album the caller may read; locked pages only with an elevated session.
   */
  private async scope(auth: AuthDto, albumId?: string): Promise<JournalGraphScope> {
    const userIds = albumId
      ? undefined
      : [
          auth.user.id,
          ...(await getMyPartnerIds({
            userId: auth.user.id,
            repository: this.partnerRepository,
            timelineEnabled: true,
          })),
        ];
    return { userId: auth.user.id, userIds, withLocked: !!auth.session?.hasElevatedPermission, albumId };
  }

  private mapPages(
    auth: AuthDto,
    page: number,
    { items, hasNextPage, total }: { items: MapAsset[]; hasNextPage: boolean; total: number },
  ) {
    return {
      assets: {
        items: items.map((asset) => mapAsset(asset, { auth })),
        nextPage: hasNextPage ? (page + 1).toString() : null,
      },
      total,
    };
  }
}
