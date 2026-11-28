import { Injectable } from '@nestjs/common';
import { type Kysely, sql } from 'kysely';
import { InjectKysely } from 'nestjs-kysely';
import z from 'zod';
import type { SearchPaginationOptions, SmartSearchOptions } from 'src/repositories/search.repository.js';
import { columns } from 'src/database.js';
import { DummyValue, GenerateSql } from 'src/decorators.js';
import { AssetVisibility, VectorIndex } from 'src/enum.js';
import { probes } from 'src/repositories/database.repository.js';
import { DB } from 'src/schema/index.js';
import { searchAssetBuilderLegacy } from 'src/utils/database.js';
import { paginationHelper } from 'src/utils/pagination.js';
import { vaultAssetFilter } from 'src/utils/vault-access.js';

@Injectable()
export class DescriptionSearchRepository {
  constructor(@InjectKysely() private db: Kysely<DB>) {}

  @GenerateSql({ params: [DummyValue.UUID, DummyValue.VECTOR] })
  async upsert(assetId: string, embedding: string) {
    await this.db
      .insertInto('description_search')
      .values({ assetId, embedding })
      .onConflict((oc) => oc.column('assetId').doUpdateSet({ embedding }))
      .execute();
  }

  @GenerateSql({ params: [DummyValue.UUID] })
  async delete(assetId: string) {
    await this.db
      .deleteFrom('description_search')
      .where(
        'assetId',
        'in',
        this.db
          .selectFrom('asset')
          .$call(vaultAssetFilter('asset.id'))
          .select('asset.id')
          .where('asset.id', '=', assetId),
      )
      .execute();
  }

  /**
   * fork: meaning highlight - the page text (as written) of assets the caller already has read access to; trashed,
   * vault-protected and (unless `withLocked`) locked assets are left out.
   */
  @GenerateSql({ params: [[DummyValue.UUID], { withLocked: false }] })
  getPageTexts(assetIds: string[], { withLocked }: { withLocked: boolean }) {
    if (assetIds.length === 0) {
      return Promise.resolve([]);
    }
    return this.db
      .selectFrom('asset')
      .innerJoin('asset_exif', 'asset_exif.assetId', 'asset.id')
      .select(['asset.id as assetId', 'asset_exif.description'])
      .where('asset.id', 'in', assetIds)
      .where('asset.deletedAt', 'is', null)
      .$if(!withLocked, (qb) => qb.where('asset.visibility', '!=', AssetVisibility.Locked))
      .$call(vaultAssetFilter('asset.id'))
      .where('asset_exif.description', 'is not', null)
      .where('asset_exif.description', '!=', '')
      .$narrowType<{ description: string }>()
      .execute();
  }

  @GenerateSql({
    params: [
      { page: 1, size: 100 },
      { userIds: [DummyValue.UUID], embedding: DummyValue.VECTOR },
    ],
  })
  search(pagination: SearchPaginationOptions, options: SmartSearchOptions) {
    if (!z.int().min(1).max(1000).safeParse(pagination.size).success) {
      throw new Error(`Invalid value for 'size': ${pagination.size}`);
    }

    return this.db.transaction().execute(async (trx) => {
      await sql`set local vchordrq.probes = ${sql.lit(probes[VectorIndex.Description])}`.execute(trx);
      const items = await searchAssetBuilderLegacy(trx, options)
        .select(columns.searchAsset)
        .innerJoin('description_search', 'asset.id', 'description_search.assetId')
        .$call(vaultAssetFilter('description_search.assetId'))
        // Locked-folder assets are only ever the viewer's own, whatever visibility filter was requested.
        .where((eb) =>
          eb.or([
            eb('asset.visibility', '!=', AssetVisibility.Locked),
            eb('asset.ownerId', '=', options.viewingUserId ?? sql.lit(null)),
          ]),
        )
        .orderBy(sql`description_search.embedding <=> ${options.embedding}`)
        .orderBy('asset.id', 'asc')
        .limit(pagination.size + 1)
        .offset((pagination.page - 1) * pagination.size)
        .execute();
      return paginationHelper(items, pagination.size);
    });
  }
}
