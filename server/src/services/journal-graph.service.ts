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
import { JournalGraphReader, JournalGraphScope } from 'src/repositories/journal-graph.repository.js';
import { BaseService } from 'src/services/base.service.js';
import { vaultContextFromAuth } from 'src/utils/vault-access.js';

const byTypeThenDirection = (a: { type: string; outgoing: boolean }, b: { type: string; outgoing: boolean }) =>
  a.type.localeCompare(b.type) || Number(b.outgoing) - Number(a.outgoing);

@Injectable()
export class JournalGraphService extends BaseService {
  // Signed in only: the public server features never tell whether a journal graph exists.
  getStatus(auth: AuthDto): Promise<JournalGraphStatusResponseDto> {
    return this.journalGraphRepository.read(async (graph) => ({
      available: await graph.hasVisibleGraph(await this.scope(graph, auth)),
    }));
  }

  async getAsset(auth: AuthDto, id: string): Promise<JournalGraphAssetResponseDto> {
    await this.requireAccess({ auth, permission: Permission.AssetRead, ids: [id] });
    const { entities, relations } = await this.journalGraphRepository.read(async (graph) =>
      graph.getAssetGraph(id, await this.scope(graph, auth)),
    );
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
    const { entity, connections } = await this.journalGraphRepository.read(async (graph) => {
      const scope = await this.scope(graph, auth);
      return { entity: await graph.getEntity(id, scope), connections: await graph.getConnections(id, scope) };
    });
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
    const page = dto.page ?? 1;
    const { result, found } = await this.journalGraphRepository.read(async (graph) => {
      const scope = await this.scope(graph, auth);
      const result = await graph.getEntityPages(
        id,
        scope,
        { page, size: dto.size, order: dto.order ?? AssetOrder.Asc, withExif: dto.withExif },
        dto.withEntityId,
      );
      // An entity with no visible page does not exist for the caller; with withEntityId, no shared page is no error.
      return { result, found: result.total > 0 || !!(await graph.getEntity(id, scope)) };
    });
    if (!found) {
      throw new NotFoundException('Entity not found');
    }
    return this.mapPages(auth, page, result);
  }

  async search(auth: AuthDto, dto: JournalGraphSearchDto): Promise<JournalGraphSearchResponseDto> {
    if (dto.albumId) {
      await this.requireAccess({ auth, permission: Permission.AlbumRead, ids: [dto.albumId] });
    }
    const page = dto.page ?? 1;
    const { entities, result } = await this.journalGraphRepository.read(async (graph) => {
      const scope = await this.scope(graph, auth, dto.albumId);
      const entities = await graph.findEntities(dto.query, scope);
      const result = await graph.searchPages(
        entities.map(({ id }) => id),
        scope,
        { page, size: dto.size, order: dto.order ?? AssetOrder.Asc, withExif: dto.withExif },
      );
      return { entities, result };
    });
    return { entities, ...this.mapPages(auth, page, result) };
  }

  /**
   * The pages the lists and counts show, by the access rule of the all-text search: the caller's and their timeline
   * partners' pages, or every page of an album the caller may read; locked pages only while the session is
   * PIN-elevated. The partners and the elevation are read in the request's snapshot, as everything else (the session
   * as the vault reads it: an API key or shared link has none).
   */
  private async scope(graph: JournalGraphReader, auth: AuthDto, albumId?: string): Promise<JournalGraphScope> {
    const userIds = albumId ? undefined : [auth.user.id, ...(await graph.timelinePartnerIds(auth.user.id))];
    const withLocked = await graph.hasElevatedSession(auth.user.id, vaultContextFromAuth(auth).sessionId);
    return { userId: auth.user.id, userIds, withLocked, albumId };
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
