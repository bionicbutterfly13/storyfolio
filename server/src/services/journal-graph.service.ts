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
} from 'src/dtos/journal-graph.dto.js';
import { AssetOrder, Permission } from 'src/enum.js';
import { JournalGraphScope } from 'src/repositories/journal-graph.repository.js';
import { getMediaLocation } from 'src/services/all-text-search.service.js';
import { BaseService } from 'src/services/base.service.js';
import { ALL_TEXT_MAX_TERMS, countAllTextTerms, parseAllTextQuery } from 'src/utils/all-text-search.js';

const byTypeThenDirection = (a: { type: string; outgoing: boolean }, b: { type: string; outgoing: boolean }) =>
  a.type.localeCompare(b.type) || Number(b.outgoing) - Number(a.outgoing);

@Injectable()
export class JournalGraphService extends BaseService {
  async getAsset(auth: AuthDto, id: string): Promise<JournalGraphAssetResponseDto> {
    await this.requireAccess({ auth, permission: Permission.AssetRead, ids: [id] });
    const { entities, relations } = await this.journalGraphRepository.getAssetGraph(id, this.scope(auth));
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
    const scope = this.scope(auth);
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
    const scope = this.scope(auth);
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
    const scope = this.scope(auth, dto.albumId);
    const page = dto.page ?? 1;
    const entities = await this.journalGraphRepository.findEntities(dto.query, scope);

    // The whole-word text search refuses a query with too many terms, so it finds nothing to leave out.
    const query = parseAllTextQuery(dto.query);
    const excludeWholeWords =
      dto.excludeWholeWordMatches && countAllTextTerms(query) <= ALL_TEXT_MAX_TERMS
        ? { query, mediaLocation: getMediaLocation() }
        : undefined;
    const result = await this.journalGraphRepository.searchPages(
      entities.map(({ id }) => id),
      scope,
      { page, size: dto.size, withExif: dto.withExif },
      excludeWholeWords,
    );
    return { entities, ...this.mapPages(auth, page, result) };
  }

  /** The caller's own pages; locked ones only with an elevated session, as in the all-text search. */
  private scope(auth: AuthDto, albumId?: string): JournalGraphScope {
    return { userId: auth.user.id, withLocked: !!auth.session?.hasElevatedPermission, albumId };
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
