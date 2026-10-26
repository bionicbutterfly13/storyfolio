// fork: find similar (set-based CLIP search)
import { BadRequestException, Injectable } from '@nestjs/common';
import { MapAsset, mapAsset } from 'src/dtos/asset-response.dto.js';
import { AuthDto } from 'src/dtos/auth.dto.js';
import {
  SIMILAR_SEARCH_MAX_UNION_REFERENCES,
  SimilarSearchDto,
  SimilarSearchMode,
  SimilarSearchResponseDto,
} from 'src/dtos/similar-search.dto.js';
import { AssetVisibility, Permission } from 'src/enum.js';
import { BaseService } from 'src/services/base.service.js';
import { isSmartSearchEnabled } from 'src/utils/misc.js';

/** evenly spaced, order-preserving sample; deterministic so repeated searches give the same results */
export const sampleEvenly = <T>(items: T[], max: number): T[] => {
  if (items.length <= max) {
    return items;
  }
  const step = items.length / max;
  return Array.from({ length: max }, (_, i) => items[Math.floor(i * step)]);
};

@Injectable()
export class SimilarSearchService extends BaseService {
  async searchSimilar(auth: AuthDto, dto: SimilarSearchDto): Promise<SimilarSearchResponseDto> {
    const { machineLearning } = await this.getConfig({ withCache: false });
    if (!isSmartSearchEnabled(machineLearning)) {
      throw new BadRequestException('Smart search is not enabled');
    }

    const assetIds = dto.assetIds ? [...new Set(dto.assetIds)] : undefined;
    if (assetIds) {
      await this.requireAccess({ auth, permission: Permission.AssetRead, ids: assetIds });
    }
    if (dto.albumId) {
      await this.requireAccess({ auth, permission: Permission.AlbumRead, ids: [dto.albumId] });
    }

    const references = await this.searchRepository.getReferenceEmbeddings({ assetIds, albumId: dto.albumId });
    const referenceCount = assetIds ? assetIds.length : references.length;
    const missingEmbeddingCount = assetIds ? assetIds.length - references.length : 0;
    if (references.length === 0) {
      throw new BadRequestException('None of the selected assets have a smart search embedding yet');
    }

    let embeddings: string[];
    let referencesUsed: number;
    if (dto.mode === SimilarSearchMode.Union) {
      const sampled = sampleEvenly(references, SIMILAR_SEARCH_MAX_UNION_REFERENCES);
      embeddings = sampled.map(({ embedding }) => embedding);
      referencesUsed = sampled.length;
    } else {
      const average = await this.searchRepository.getAverageEmbedding(references.map(({ assetId }) => assetId));
      if (!average) {
        throw new BadRequestException('Unable to compute the average embedding');
      }
      embeddings = [average];
      referencesUsed = references.length;
    }

    // every visibility is searched; locked assets only with a PIN-unlocked session, as elsewhere in Immich
    const visibilities = [AssetVisibility.Timeline, AssetVisibility.Archive, AssetVisibility.Hidden];
    if (auth.session?.hasElevatedPermission) {
      visibilities.push(AssetVisibility.Locked);
    }

    const resultSets = await this.searchRepository.searchNearestToEmbeddings({
      ownerId: auth.user.id,
      visibilities,
      type: dto.type,
      embeddings,
      excludeAssetIds: assetIds ?? references.map(({ assetId }) => assetId),
      excludeAlbumId: dto.albumId,
      take: dto.size,
    });

    const best = new Map<string, { asset: MapAsset; distance: number }>();
    for (const rows of resultSets) {
      for (const { distance, ...asset } of rows) {
        const current = best.get(asset.id);
        if (!current || distance < current.distance) {
          best.set(asset.id, { asset: asset as MapAsset, distance });
        }
      }
    }

    const items = best
      .values()
      .toArray()
      .sort((a, b) => a.distance - b.distance || a.asset.id.localeCompare(b.asset.id))
      .slice(0, dto.size)
      .map(({ asset, distance }) => ({ asset: mapAsset(asset, { auth }), score: 1 - distance }));

    return { referenceCount, referencesUsed, missingEmbeddingCount, items };
  }
}
