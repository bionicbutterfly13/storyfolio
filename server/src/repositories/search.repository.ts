import { Injectable } from '@nestjs/common';
import { type Kysely, type OrderByDirection, type Selectable, type ShallowDehydrateObject, sql } from 'kysely';
import { InjectKysely } from 'nestjs-kysely';
import z from 'zod';
import { columns } from 'src/database.js';
import { DummyValue, GenerateSql } from 'src/decorators.js';
import { MapAsset } from 'src/dtos/asset-response.dto.js';
import { JournalFilter } from 'src/dtos/journal-filter.dto.js'; // fork: journal filter
import { SearchFilter, SearchOrder } from 'src/dtos/search.dto.js';
import { AssetStatus, AssetType, AssetVisibility, VectorIndex } from 'src/enum.js';
import { probes } from 'src/repositories/database.repository.js';
import { DB } from 'src/schema/index.js';
import { AssetExifTable } from 'src/schema/tables/asset-exif.table.js';
import { type AllTextQuery, allTextTermPredicate } from 'src/utils/all-text-search.js'; // fork: all text
import {
  anyUuid,
  searchAssetBuilder,
  searchAssetBuilderLegacy,
  searchMetadataV3Examples,
  searchRandomV3Examples,
  searchSmartV3Examples,
  searchStatisticsV3Examples,
  withDefaultVisibility, // fork: album search
  withExifInner,
  withSearchOrder,
} from 'src/utils/database.js';
import { type PaginationOptions, paginationHelper } from 'src/utils/pagination.js';
import { vaultAssetFilter, vaultPersonFilter } from 'src/utils/vault-access.js';

export interface SearchAssetIdOptions {
  checksum?: Buffer;
  id?: string;
}

export interface SearchUserIdOptions {
  libraryId?: string | null;
  userIds?: string[];
}

export type SearchIdOptions = SearchAssetIdOptions & SearchUserIdOptions;

export interface SearchStatusOptions {
  isEncoded?: boolean;
  isFavorite?: boolean;
  isMotion?: boolean;
  isOffline?: boolean;
  isNotInAlbum?: boolean;
  type?: AssetType;
  status?: AssetStatus;
  withArchived?: boolean;
  withDeleted?: boolean;
  visibility?: AssetVisibility;
}

export interface SearchOneToOneRelationOptions {
  withExif?: boolean;
  withStacked?: boolean;
}

export interface SearchRelationOptions extends SearchOneToOneRelationOptions {
  withFaces?: boolean;
  withPeople?: boolean;
  /** whose version of the people to select, required when selecting faces or people */
  viewingUserId?: string;
}

export interface SearchDateOptions {
  createdBefore?: Date;
  createdAfter?: Date;
  takenBefore?: Date;
  takenAfter?: Date;
  trashedBefore?: Date;
  trashedAfter?: Date;
  updatedBefore?: Date;
  updatedAfter?: Date;
}

export interface SearchPathOptions {
  encodedVideoPath?: string;
  originalFileName?: string;
  originalPath?: string;
  previewPath?: string;
  thumbnailPath?: string;
}

export interface SearchExifOptions {
  city?: string | null;
  country?: string | null;
  lensModel?: string | null;
  make?: string | null;
  model?: string | null;
  state?: string | null;
  description?: string | null;
  rating?: number | null;
}

export interface SearchEmbeddingOptions {
  embedding: string;
  userIds: string[];
}

export interface SearchOcrOptions {
  ocr?: string;
}

export interface SearchPeopleOptions {
  personIds?: string[];
}

export interface SearchTagOptions {
  tagIds?: string[] | null;
}

export interface SearchAlbumOptions {
  albumIds?: string[];
}

export interface SearchOrderOptions {
  orderDirection?: 'asc' | 'desc';
}

// fork: journal filter
export interface SearchJournalOptions {
  journal?: JournalFilter;
}

export interface SearchPaginationOptions {
  page: number;
  size: number;
}

type BaseAssetSearchOptions = SearchDateOptions &
  SearchIdOptions &
  SearchExifOptions &
  SearchOrderOptions &
  SearchPathOptions &
  SearchStatusOptions &
  SearchUserIdOptions &
  SearchPeopleOptions &
  SearchTagOptions &
  SearchAlbumOptions &
  SearchOcrOptions &
  SearchJournalOptions; // fork: journal filter

export type AssetSearchOptions = Omit<BaseAssetSearchOptions, 'visibility'> &
  SearchRelationOptions & { visibility?: AssetVisibility | 'not-locked' };

export type AssetSearchBuilderOptions = Omit<AssetSearchOptions, 'orderDirection'>;

export interface AssetSearchScope {
  userIds: string[];
  lockedOwnerId: string;
  /** whose version of the people to select, required when selecting faces or people */
  viewingUserId?: string;
}

export interface AssetSearchBuilderV3Options {
  filter?: SearchFilter;
  withExif?: boolean;
  withFaces?: boolean;
  withPeople?: boolean;
  withStacked?: boolean;
  order?: SearchOrder;
  journal?: JournalFilter; // fork: journal filter
}

export type SmartSearchOptions = SearchDateOptions &
  SearchEmbeddingOptions &
  SearchExifOptions &
  SearchOneToOneRelationOptions &
  Omit<SearchStatusOptions, 'visibility'> &
  SearchUserIdOptions &
  SearchPeopleOptions &
  SearchTagOptions &
  SearchJournalOptions & // fork: journal filter
  SearchOcrOptions & { visibility?: AssetVisibility | 'not-locked'; viewingUserId?: string };

export type LargeAssetSearchOptions = AssetSearchOptions & { minFileSize?: number };

export interface FaceEmbeddingSearch extends Omit<SearchEmbeddingOptions, 'userIds'> {
  clusterGroupId: string;
  hasPerson?: boolean;
  numResults: number;
  maxDistance: number;
  minBirthDate?: Date | null;
}

export interface FaceSearchResult {
  distance: number;
  id: string;
  personGroupId: string | null;
}

export interface AssetDuplicateResult {
  assetId: string;
  duplicateId: string | null;
  distance: number;
}

export interface GetStatesOptions {
  country?: string;
}

export interface GetCitiesOptions extends GetStatesOptions {
  state?: string;
}

export interface GetCameraModelsOptions {
  make?: string;
  lensModel?: string;
}

export interface GetCameraMakesOptions {
  model?: string;
  lensModel?: string;
}

export interface GetCameraLensModelsOptions {
  make?: string;
  model?: string;
}

@Injectable()
export class SearchRepository {
  constructor(@InjectKysely() private db: Kysely<DB>) {}

  // TODO(v4): remove with the deprecated flat-field search API
  @GenerateSql({
    params: [
      { page: 1, size: 100 },
      {
        takenAfter: DummyValue.DATE,
        lensModel: DummyValue.STRING,
        withStacked: true,
        isFavorite: true,
        userIds: [DummyValue.UUID],
      },
    ],
  })
  async searchMetadata(pagination: SearchPaginationOptions, options: AssetSearchOptions) {
    const orderDirection = (options.orderDirection?.toLowerCase() || 'desc') as OrderByDirection;
    const items = await searchAssetBuilderLegacy(this.db, options)
      .select(columns.searchAsset)
      .orderBy('asset.fileCreatedAt', orderDirection)
      .orderBy('asset.id', orderDirection)
      .limit(pagination.size + 1)
      .offset((pagination.page - 1) * pagination.size)
      .execute();

    return paginationHelper(items, pagination.size);
  }

  // TODO(v4): remove with the deprecated flat-field search API
  @GenerateSql({
    params: [
      {
        takenAfter: DummyValue.DATE,
        lensModel: DummyValue.STRING,
        isFavorite: true,
        userIds: [DummyValue.UUID],
      },
    ],
  })
  searchStatistics(options: AssetSearchOptions) {
    return searchAssetBuilderLegacy(this.db, options)
      .select((qb) => qb.fn.countAll<number>().as('total'))
      .executeTakeFirstOrThrow();
  }

  // TODO(v4): remove with the deprecated flat-field search API
  @GenerateSql({
    params: [
      100,
      {
        takenAfter: DummyValue.DATE,
        lensModel: DummyValue.STRING,
        withStacked: true,
        isFavorite: true,
        userIds: [DummyValue.UUID],
      },
    ],
  })
  async searchRandom(size: number, options: AssetSearchOptions) {
    return searchAssetBuilderLegacy(this.db, options)
      .select(columns.searchAsset)
      .orderBy(sql`random()`)
      .limit(size)
      .execute();
  }

  // TODO(v4): remove with the deprecated flat-field search API
  @GenerateSql({
    params: [
      100,
      {
        takenAfter: DummyValue.DATE,
        lensModel: DummyValue.STRING,
        withStacked: true,
        isFavorite: true,
        userIds: [DummyValue.UUID],
      },
    ],
  })
  searchLargeAssets(size: number, options: LargeAssetSearchOptions) {
    const orderDirection = (options.orderDirection?.toLowerCase() || 'desc') as OrderByDirection;
    return searchAssetBuilderLegacy(this.db, options)
      .select(columns.searchAsset)
      .$call(withExifInner)
      .$if(options.visibility !== AssetVisibility.Hidden, (qb) =>
        qb.where('asset.visibility', '!=', sql.lit(AssetVisibility.Hidden)),
      )
      .where('asset_exif.fileSizeInByte', '>', options.minFileSize || 0)
      .orderBy('asset_exif.fileSizeInByte', orderDirection)
      .limit(size)
      .execute();
  }

  // TODO(v4): remove with the deprecated flat-field search API
  @GenerateSql({
    params: [
      { page: 1, size: 200 },
      {
        takenAfter: DummyValue.DATE,
        embedding: DummyValue.VECTOR,
        lensModel: DummyValue.STRING,
        withStacked: true,
        isFavorite: true,
        userIds: [DummyValue.UUID],
      },
    ],
  })
  searchSmart(pagination: SearchPaginationOptions, options: SmartSearchOptions) {
    if (!z.int().min(1).max(1000).safeParse(pagination.size).success) {
      throw new Error(`Invalid value for 'size': ${pagination.size}`);
    }

    return this.db.transaction().execute(async (trx) => {
      await sql`set local vchordrq.probes = ${sql.lit(probes[VectorIndex.Clip])}`.execute(trx);
      const items = await searchAssetBuilderLegacy(trx, options)
        .select(columns.searchAsset)
        .innerJoin('smart_search', 'asset.id', 'smart_search.assetId')
        .$call(vaultAssetFilter('smart_search.assetId'))
        .orderBy(sql`smart_search.embedding <=> ${options.embedding}`)
        .orderBy('asset.id', 'asc')
        .limit(pagination.size + 1)
        .offset((pagination.page - 1) * pagination.size)
        .execute();
      return paginationHelper(items, pagination.size);
    });
  }

  @GenerateSql({
    params: [DummyValue.UUID],
  })
  async getEmbedding(assetId: string) {
    return this.db
      .selectFrom('smart_search')
      .$call(vaultAssetFilter('smart_search.assetId'))
      .selectAll()
      .where('assetId', '=', assetId)
      .executeTakeFirst();
  }

  @GenerateSql({
    params: [
      {
        userIds: [DummyValue.UUID],
        embedding: DummyValue.VECTOR,
        numResults: 10,
        maxDistance: 0.6,
      },
    ],
  })
  searchFaces({ clusterGroupId, embedding, numResults, maxDistance, hasPerson, minBirthDate }: FaceEmbeddingSearch) {
    if (!z.int().min(1).max(1000).safeParse(numResults).success) {
      throw new Error(`Invalid value for 'numResults': ${numResults}`);
    }

    return this.db.transaction().execute(async (trx) => {
      await sql`set local vchordrq.probes = ${sql.lit(probes[VectorIndex.Face])}`.execute(trx);
      return await trx
        .with('cte', (qb) =>
          qb
            .selectFrom('asset_face')
            .$call(vaultAssetFilter('asset_face.assetId'))
            .innerJoin('asset', 'asset.id', 'asset_face.assetId')
            .$call(vaultAssetFilter('asset.id'))
            .innerJoin('face_search', 'face_search.faceId', 'asset_face.id')
            .select([
              'asset_face.id',
              'asset_face.personGroupId',
              sql<number>`face_search.embedding <=> ${embedding}`.as('distance'),
            ])
            .where('asset.ownerId', 'in', (eb) =>
              eb.selectFrom('user').select('user.id').where('user.clusterGroupId', '=', clusterGroupId),
            )
            .where('asset.deletedAt', 'is', null)
            .$if(!!hasPerson, (qb) => qb.where('asset_face.personGroupId', 'is not', null))
            .$if(!!minBirthDate, (qb) =>
              qb.where((eb) =>
                eb.not(
                  eb.exists(
                    eb
                      .selectFrom('person')
                      .$call(vaultPersonFilter('person'))
                      .select('person.personGroupId')
                      .whereRef('person.personGroupId', '=', 'asset_face.personGroupId')
                      .where('person.birthDate', '>', minBirthDate!),
                  ),
                ),
              ),
            )
            .orderBy('distance')
            .limit(numResults),
        )
        .selectFrom('cte')
        .selectAll()
        .where('cte.distance', '<=', maxDistance)
        .execute();
    });
  }

  @GenerateSql({ params: [DummyValue.STRING] })
  searchPlaces(placeName: string) {
    return this.db
      .selectFrom('geodata_places')
      .selectAll()
      .where(
        () =>
          // kysely doesn't support trigram %>> or <->>> operators
          sql`
            f_unaccent(name) %>> f_unaccent(${placeName}) or
            f_unaccent("admin2Name") %>> f_unaccent(${placeName}) or
            f_unaccent("admin1Name") %>> f_unaccent(${placeName}) or
            f_unaccent("alternateNames") %>> f_unaccent(${placeName})
          `,
      )
      .orderBy(
        sql`
          coalesce(f_unaccent(name) <->>> f_unaccent(${placeName}), 0.1) +
          coalesce(f_unaccent("admin2Name") <->>> f_unaccent(${placeName}), 0.1) +
          coalesce(f_unaccent("admin1Name") <->>> f_unaccent(${placeName}), 0.1) +
          coalesce(f_unaccent("alternateNames") <->>> f_unaccent(${placeName}), 0.1)
        `,
      )
      .limit(20)
      .execute();
  }

  @GenerateSql({ params: [[DummyValue.UUID]] })
  getAssetsByCity(userIds: string[]) {
    return this.db
      .withRecursive('cte', (qb) => {
        const base = qb
          .selectFrom('asset_exif')
          .$call(vaultAssetFilter('asset_exif.assetId'))
          .select(['city', 'assetId'])
          .innerJoin('asset', 'asset.id', 'asset_exif.assetId')
          .$call(vaultAssetFilter('asset.id'))
          .where('asset.ownerId', '=', anyUuid(userIds))
          .where('asset.visibility', '=', AssetVisibility.Timeline)
          .where('asset.type', '=', AssetType.Image)
          .where('asset.deletedAt', 'is', null)
          .orderBy('city')
          .limit(1);

        const recursive = qb
          .selectFrom('cte')
          .select(['l.city', 'l.assetId'])
          .innerJoinLateral(
            (qb) =>
              qb
                .selectFrom('asset_exif')
                .$call(vaultAssetFilter('asset_exif.assetId'))
                .select(['city', 'assetId'])
                .innerJoin('asset', 'asset.id', 'asset_exif.assetId')
                .$call(vaultAssetFilter('asset.id'))
                .where('asset.ownerId', '=', anyUuid(userIds))
                .where('asset.visibility', '=', AssetVisibility.Timeline)
                .where('asset.type', '=', AssetType.Image)
                .where('asset.deletedAt', 'is', null)
                .whereRef('asset_exif.city', '>', 'cte.city')
                .orderBy('city')
                .limit(1)
                .as('l'),
            (join) => join.onTrue(),
          );

        return sql<{ city: string; assetId: string }>`(${base} union all ${recursive})`;
      })
      .selectFrom('asset')
      .$call(vaultAssetFilter('asset.id'))
      .innerJoin('asset_exif', 'asset.id', 'asset_exif.assetId')
      .$call(vaultAssetFilter('asset_exif.assetId'))
      .innerJoin('cte', 'asset.id', 'cte.assetId')
      .select(columns.searchAsset)
      .select((eb) =>
        eb
          .fn('to_jsonb', [eb.table('asset_exif')])
          .$castTo<ShallowDehydrateObject<Selectable<AssetExifTable>>>()
          .as('exifInfo'),
      )
      .orderBy('asset_exif.city')
      .execute();
  }

  async upsert(assetId: string, embedding: string): Promise<void> {
    await this.db
      .insertInto('smart_search')
      .values({ assetId, embedding })
      .onConflict((oc) => oc.column('assetId').doUpdateSet((eb) => ({ embedding: eb.ref('excluded.embedding') })))
      .execute();
  }

  async getCountries(userIds: string[]): Promise<string[]> {
    const res = await this.getExifField('country', userIds).execute();
    return res.map((row) => row.country!);
  }

  @GenerateSql({ params: [[DummyValue.UUID], DummyValue.STRING] })
  async getStates(userIds: string[], { country }: GetStatesOptions): Promise<string[]> {
    const res = await this.getExifField('state', userIds)
      .$if(!!country, (qb) => qb.where('country', '=', country!))
      .execute();

    return res.map((row) => row.state!);
  }

  @GenerateSql({ params: [[DummyValue.UUID], DummyValue.STRING, DummyValue.STRING] })
  async getCities(userIds: string[], { country, state }: GetCitiesOptions): Promise<string[]> {
    const res = await this.getExifField('city', userIds)
      .$if(!!country, (qb) => qb.where('country', '=', country!))
      .$if(!!state, (qb) => qb.where('state', '=', state!))
      .execute();

    return res.map((row) => row.city!);
  }

  @GenerateSql({ params: [[DummyValue.UUID], DummyValue.STRING, DummyValue.STRING] })
  async getCameraMakes(userIds: string[], { model, lensModel }: GetCameraMakesOptions): Promise<string[]> {
    const res = await this.getExifField('make', userIds)
      .$if(!!model, (qb) => qb.where('model', '=', model!))
      .$if(!!lensModel, (qb) => qb.where('lensModel', '=', lensModel!))
      .execute();

    return res.map((row) => row.make!);
  }

  @GenerateSql({ params: [[DummyValue.UUID], DummyValue.STRING, DummyValue.STRING] })
  async getCameraModels(userIds: string[], { make, lensModel }: GetCameraModelsOptions): Promise<string[]> {
    const res = await this.getExifField('model', userIds)
      .$if(!!make, (qb) => qb.where('make', '=', make!))
      .$if(!!lensModel, (qb) => qb.where('lensModel', '=', lensModel!))
      .execute();

    return res.map((row) => row.model!);
  }

  @GenerateSql({ params: [[DummyValue.UUID], DummyValue.STRING] })
  async getCameraLensModels(userIds: string[], { make, model }: GetCameraLensModelsOptions): Promise<string[]> {
    const res = await this.getExifField('lensModel', userIds)
      .$if(!!make, (qb) => qb.where('make', '=', make!))
      .$if(!!model, (qb) => qb.where('model', '=', model!))
      .execute();

    return res.map((row) => row.lensModel!);
  }

  // TODO(v4): drop the V3 suffix once the legacy methods are removed
  @GenerateSql(...searchMetadataV3Examples)
  async searchMetadataV3(pagination: PaginationOptions, options: AssetSearchBuilderV3Options, scope: AssetSearchScope) {
    const items = await withSearchOrder(searchAssetBuilder(this.db, options, scope), options.order)
      .select(columns.searchAsset)
      .limit(pagination.take + 1)
      .offset(pagination.skip ?? 0)
      .execute();
    return paginationHelper(items, pagination.take);
  }

  // TODO(v4): drop the V3 suffix once the legacy methods are removed
  @GenerateSql(...searchRandomV3Examples)
  searchRandomV3(
    size: number,
    options: Omit<AssetSearchBuilderV3Options, 'order'>,
    scope: AssetSearchScope,
  ): Promise<MapAsset[]> {
    return searchAssetBuilder(this.db, options, scope)
      .select(columns.searchAsset)
      .orderBy(sql`random()`)
      .limit(size)
      .execute();
  }

  // TODO(v4): drop the V3 suffix once the legacy methods are removed
  @GenerateSql(...searchSmartV3Examples)
  searchSmartV3(
    pagination: PaginationOptions,
    options: Omit<AssetSearchBuilderV3Options, 'order'> & { embedding: string },
    scope: AssetSearchScope,
  ) {
    return this.db.transaction().execute(async (trx) => {
      await sql`set local vchordrq.probes = ${sql.lit(probes[VectorIndex.Clip])}`.execute(trx);
      const items = await searchAssetBuilder(trx, options, scope)
        .select(columns.searchAsset)
        .innerJoin('smart_search', 'asset.id', 'smart_search.assetId')
        .$call(vaultAssetFilter('smart_search.assetId'))
        .orderBy(sql`smart_search.embedding <=> ${options.embedding}`)
        .orderBy('asset.id', 'asc')
        .limit(pagination.take + 1)
        .offset(pagination.skip ?? 0)
        .execute();
      return paginationHelper(items, pagination.take);
    });
  }

  // TODO(v4): drop the V3 suffix once the legacy methods are removed
  @GenerateSql(...searchStatisticsV3Examples)
  searchStatisticsV3(options: AssetSearchBuilderV3Options, scope: AssetSearchScope) {
    return searchAssetBuilder(this.db, options, scope)
      .select((qb) => qb.fn.countAll<number>().as('total'))
      .executeTakeFirstOrThrow();
  }

  // fork: find similar (set-based CLIP search)
  getReferenceEmbeddings(options: { assetIds?: string[]; albumId?: string }) {
    return this.db
      .selectFrom('smart_search')
      .$call(vaultAssetFilter('smart_search.assetId'))
      .innerJoin('asset', 'asset.id', 'smart_search.assetId')
      .$call(vaultAssetFilter('asset.id'))
      .select(['smart_search.assetId', 'smart_search.embedding'])
      .where('asset.deletedAt', 'is', null)
      .$if(!!options.assetIds, (qb) => qb.where('asset.id', '=', anyUuid(options.assetIds!)))
      .$if(!!options.albumId, (qb) =>
        qb.where((eb) =>
          eb.exists(
            eb
              .selectFrom('album_asset')
              .$call(vaultAssetFilter('album_asset.assetId'))
              .whereRef('album_asset.assetId', '=', 'asset.id')
              .where('album_asset.albumId', '=', options.albumId!),
          ),
        ),
      )
      .orderBy('asset.fileCreatedAt', 'asc')
      .orderBy('asset.id', 'asc')
      .execute();
  }

  // fork: find similar
  async getAverageEmbedding(assetIds: string[]): Promise<string | undefined> {
    if (assetIds.length === 0) {
      return undefined;
    }
    const row = await this.db
      .selectFrom('smart_search')
      .$call(vaultAssetFilter('smart_search.assetId'))
      .select(sql<string | null>`avg(smart_search.embedding)::text`.as('embedding'))
      .where('smart_search.assetId', '=', anyUuid(assetIds))
      .executeTakeFirst();
    return row?.embedding ?? undefined;
  }

  // fork: find similar. Runs one nearest-neighbour query per embedding and returns each hit with its cosine distance.
  searchNearestToEmbeddings(options: {
    ownerId: string;
    visibilities: AssetVisibility[];
    type?: AssetType;
    embeddings: string[];
    excludeAssetIds: string[];
    excludeAlbumId?: string;
    take: number;
  }) {
    if (!z.int().min(1).max(1000).safeParse(options.take).success) {
      throw new Error(`Invalid value for 'take': ${options.take}`);
    }

    return this.db.transaction().execute(async (trx) => {
      await sql`set local vchordrq.probes = ${sql.lit(probes[VectorIndex.Clip])}`.execute(trx);
      const results: Array<Array<MapAsset & { distance: number }>> = [];
      for (const embedding of options.embeddings) {
        const items = await trx
          .selectFrom('asset')
          .$call(vaultAssetFilter('asset.id'))
          .innerJoin('smart_search', 'asset.id', 'smart_search.assetId')
          .$call(vaultAssetFilter('smart_search.assetId'))
          .select(columns.searchAsset)
          .select(sql<number>`smart_search.embedding <=> ${embedding}`.as('distance'))
          .where('asset.ownerId', '=', options.ownerId)
          .where('asset.visibility', 'in', options.visibilities)
          .where('asset.deletedAt', 'is', null)
          .$if(!!options.type, (qb) => qb.where('asset.type', '=', options.type!))
          .$if(options.excludeAssetIds.length > 0, (qb) =>
            qb.where((eb) => eb.not(eb('asset.id', '=', anyUuid(options.excludeAssetIds)))),
          )
          .$if(!!options.excludeAlbumId, (qb) =>
            qb.where((eb) =>
              eb.not(
                eb.exists(
                  eb
                    .selectFrom('album_asset')
                    .$call(vaultAssetFilter('album_asset.assetId'))
                    .whereRef('album_asset.assetId', '=', 'asset.id')
                    .where('album_asset.albumId', '=', options.excludeAlbumId!),
                ),
              ),
            ),
          )
          .orderBy(sql`smart_search.embedding <=> ${embedding}`)
          .orderBy('asset.id', 'asc')
          .limit(options.take)
          .execute();
        results.push(items as unknown as Array<MapAsset & { distance: number }>);
      }
      return results;
    });
  }

  private getExifField(field: 'city' | 'state' | 'country' | 'make' | 'model' | 'lensModel', userIds: string[]) {
    return this.db
      .selectFrom('asset_exif')
      .$call(vaultAssetFilter('asset_exif.assetId'))
      .select(field)
      .distinctOn(field)
      .innerJoin('asset', 'asset.id', 'asset_exif.assetId')
      .$call(vaultAssetFilter('asset.id'))
      .where('ownerId', '=', anyUuid(userIds))
      .where('visibility', '=', AssetVisibility.Timeline)
      .where('deletedAt', 'is', null)
      .where(field, 'is not', null)
      .where(field, '!=', '');
  }

  // fork: all text - every term must match some text field; never trashed, locked only for the viewer's own.
  async searchAllText(
    pagination: SearchPaginationOptions,
    options: AssetSearchOptions & {
      query: AllTextQuery;
      viewingUserId: string;
      mediaLocation: string;
      entryDate?: { month: number; day: number; year?: number }; // fork: entry dates
      entryDateMinConfidence?: number; // fork: entry dates
      pageTextOnly?: boolean; // fork: album search - description and OCR only
      wordForms?: boolean; // fork: search expand - terms also match words that start with them
      partialWords?: boolean; // fork: search groups - terms inside longer words, minus the whole-word matches
      albumDefaultVisibility?: boolean; // fork: album search - timeline + archive, as the album grid shows
    },
  ) {
    const {
      query,
      viewingUserId,
      mediaLocation,
      entryDate,
      entryDateMinConfidence = 0.5,
      pageTextOnly,
      wordForms,
      partialWords,
      albumDefaultVisibility,
      ...rest
    } = options;
    if (query.length === 0) {
      // An empty query must match nothing, not everything.
      return paginationHelper([], pagination.size);
    }

    // Unaccent the terms first so LIKE/regex escaping applies to the text actually compared (f_unaccent can
    // turn a plain character into a wildcard, e.g. '…' into '...').
    const flat = query.flat();
    const { rows } = await sql<{ terms: string[] }>`
      select array(select f_unaccent(t) from unnest(${flat}::text[]) with ordinality as u(t, n) order by n) as terms
    `.execute(this.db);
    const unaccented = rows[0].terms;
    let index = 0;
    const groups = query.map((group) => group.map(() => unaccented[index++]));

    const orderDirection = (options.orderDirection?.toLowerCase() || 'asc') as OrderByDirection;
    const items = await searchAssetBuilderLegacy(this.db, {
      ...rest,
      viewingUserId,
      withDeleted: false,
      trashedAfter: undefined,
      trashedBefore: undefined,
    })
      .select(columns.searchAsset)
      .where('asset.deletedAt', 'is', null)
      .where((eb) =>
        eb.or([eb('asset.visibility', '!=', AssetVisibility.Locked), eb('asset.ownerId', '=', viewingUserId)]),
      )
      // fork: album search
      .$if(!!albumDefaultVisibility, withDefaultVisibility)
      // AND of OR-groups
      .where((eb) => {
        const matches = (partial: boolean) => {
          const text = eb.and(
            groups.map((group) =>
              eb.or(
                group.map((term) =>
                  allTextTermPredicate(term, {
                    viewingUserId,
                    mediaLocation,
                    pageTextOnly,
                    wordForms,
                    partialWords: partial,
                  }),
                ),
              ),
            ),
          );
          // fork: entry dates - a query that is a date also finds pages with that entry date
          return entryDate ? eb.or([text, this.entryDateAssetIdsPredicate(entryDate, entryDateMinConfidence)]) : text;
        };
        // fork: search groups - inside longer words, and not already a whole-word match (that group lists it)
        return partialWords ? eb.and([matches(true), eb.not(matches(false))]) : matches(false);
      })
      .orderBy('asset.fileCreatedAt', orderDirection)
      .orderBy('asset.id', orderDirection)
      .limit(pagination.size + 1)
      .offset((pagination.page - 1) * pagination.size)
      .execute();

    return paginationHelper(items, pagination.size);
  }

  // fork: entry dates - what extraction needs per asset: page date, page text, YYYY-MM-DD tag values.
  getEntryDateSources(options: { assetIds?: string[]; afterId?: string; limit: number }) {
    return this.db
      .selectFrom('asset')
      .leftJoin('asset_exif', 'asset_exif.assetId', 'asset.id')
      .select([
        'asset.id',
        sql<string>`to_char((asset."localDateTime" at time zone 'UTC')::date, 'YYYY-MM-DD')`.as('pageDate'),
        'asset_exif.description',
        sql<string[]>`array(
          select tag.value from tag_asset inner join tag on tag.id = tag_asset."tagId"
          where tag_asset."assetId" = asset.id and tag.value ~ '^\\d{4}-\\d{2}-\\d{2}$' order by tag.value
        )`.as('tags'),
      ])
      .$if(!!options.assetIds, (qb) => qb.where('asset.id', '=', anyUuid(options.assetIds!)))
      .$if(!options.assetIds, (qb) =>
        qb.where((eb) =>
          eb.or([
            eb.and([eb('asset_exif.description', 'is not', null), eb('asset_exif.description', '!=', '')]),
            eb.exists(
              eb
                .selectFrom('tag_asset')
                .innerJoin('tag', 'tag.id', 'tag_asset.tagId')
                .whereRef('tag_asset.assetId', '=', 'asset.id')
                .where('tag.value', '~', String.raw`^\d{4}-\d{2}-\d{2}$`),
            ),
          ]),
        ),
      )
      .$if(!!options.afterId, (qb) => qb.where('asset.id', '>', options.afterId!))
      .orderBy('asset.id')
      .limit(options.limit)
      .execute();
  }

  // fork: entry dates
  getEntryDateRows(assetIds: string[]) {
    if (assetIds.length === 0) {
      return Promise.resolve([]);
    }
    return this.db
      .selectFrom('asset_entry_date')
      .select(['assetId', sql<string>`to_char(date, 'YYYY-MM-DD')`.as('date'), 'line', 'source', 'confidence', 'text'])
      .where('assetId', '=', anyUuid(assetIds))
      .orderBy('assetId')
      .orderBy('line')
      .orderBy('date')
      .execute();
  }

  // fork: entry dates - replaces every row of the given assets (derived data).
  async replaceEntryDates(
    assetIds: string[],
    rows: { assetId: string; date: string; line: number; source: string; confidence: number; text: string }[],
  ) {
    if (assetIds.length === 0) {
      return;
    }
    await this.db.transaction().execute(async (tx) => {
      await tx.deleteFrom('asset_entry_date').where('assetId', '=', anyUuid(assetIds)).execute();
      if (rows.length > 0) {
        await tx.insertInto('asset_entry_date').values(rows).execute();
      }
    });
  }

  // fork: entry dates - pages under a date: entry-date rows plus pages whose own date matches.
  async searchEntryDates(
    options: AssetSearchOptions & {
      date: { month: number; day: number; year?: number };
      includeMentions: boolean;
      minConfidence: number;
      viewingUserId: string;
      size: number;
    },
  ) {
    const { date, includeMentions, minConfidence, viewingUserId, size, ...rest } = options;
    const orderDirection = (options.orderDirection?.toLowerCase() || 'asc') as OrderByDirection;
    const base = () =>
      searchAssetBuilderLegacy(this.db, {
        ...rest,
        viewingUserId,
        withDeleted: false,
        trashedAfter: undefined,
        trashedBefore: undefined,
      })
        .select(columns.searchAsset)
        .where('asset.deletedAt', 'is', null)
        .where((eb) =>
          eb.or([eb('asset.visibility', '!=', AssetVisibility.Locked), eb('asset.ownerId', '=', viewingUserId)]),
        );
    const matches = (column: ReturnType<typeof sql>) =>
      date.year === undefined
        ? sql<boolean>`(extract(month from ${column}) = ${date.month} and extract(day from ${column}) = ${date.day})`
        : sql<boolean>`${column} = make_date(${date.year}::int, ${date.month}::int, ${date.day}::int)`;
    const pageDate = sql`(asset."localDateTime" at time zone 'UTC')::date`;

    const [entries, pages] = await Promise.all([
      base()
        .innerJoin('asset_entry_date as entry', 'entry.assetId', 'asset.id')
        .select([
          sql<string>`to_char(entry.date, 'YYYY-MM-DD')`.as('entryDate'),
          sql<string>`to_char(${pageDate}, 'YYYY-MM-DD')`.as('pageDate'),
          'entry.line as entryLine',
          'entry.source as entrySource',
          'entry.confidence as entryConfidence',
        ])
        .where(matches(sql`entry.date`))
        .where((eb) =>
          eb.or([
            eb.and([eb('entry.source', 'in', ['header', 'tag']), eb('entry.confidence', '>=', minConfidence)]),
            ...(includeMentions ? [eb('entry.source', '=', 'mention')] : []),
          ]),
        )
        .orderBy('entry.date', orderDirection)
        .orderBy('asset.localDateTime', orderDirection)
        .limit(size * 2)
        .execute(),
      // pages (assets with page text) whose own date matches
      base()
        .select([
          sql<string>`to_char(${pageDate}, 'YYYY-MM-DD')`.as('entryDate'),
          sql<string>`to_char(${pageDate}, 'YYYY-MM-DD')`.as('pageDate'),
        ])
        .where(matches(pageDate))
        .where((eb) =>
          eb.exists(
            eb
              .selectFrom('asset_exif')
              .whereRef('asset_exif.assetId', '=', 'asset.id')
              .where('asset_exif.description', 'is not', null)
              .where('asset_exif.description', '!=', ''),
          ),
        )
        .orderBy('asset.localDateTime', orderDirection)
        .limit(size)
        .execute(),
    ]);
    return { entries, pages };
  }

  // fork: entry dates - asset ids with an entry date (header/tag >= minConfidence) on month/day[/year].
  entryDateAssetIdsPredicate(date: { month: number; day: number; year?: number }, minConfidence: number) {
    const match =
      date.year === undefined
        ? sql`extract(month from entry.date) = ${date.month} and extract(day from entry.date) = ${date.day}`
        : sql`entry.date = make_date(${date.year}::int, ${date.month}::int, ${date.day}::int)`;
    return sql<boolean>`exists (
      select 1 from asset_entry_date entry
      where entry."assetId" = asset.id and entry.source in ('header', 'tag') and entry.confidence >= ${minConfidence}
        and ${match}
    )`;
  }
}
