import { Injectable } from '@nestjs/common';
import {
  type ExpressionBuilder,
  type Insertable,
  type Kysely,
  type NotNull,
  type SelectQueryBuilder,
  type Selectable,
  type ShallowDehydrateObject,
  UpdateResult,
  type Updateable,
  sql,
} from 'kysely';
import { jsonArrayFrom } from 'kysely/helpers/postgres';
import { isEmpty, isUndefined, omitBy } from 'lodash-es';
import { InjectKysely } from 'nestjs-kysely';
import type { AuthDto } from 'src/dtos/auth.dto.js';
import { LockableProperty, Stack } from 'src/database.js';
import { Chunked, ChunkedArray, DummyValue, GenerateSql } from 'src/decorators.js';
import { JournalFilter } from 'src/dtos/journal-filter.dto.js'; // fork: journal filter
import {
  AssetFileType,
  AssetOrder,
  AssetOrderBy,
  AssetStatus,
  AssetType,
  AssetVisibility,
  CalendarHeatmapType,
  VectorIndex, // fork: filtered-upload classify
} from 'src/enum.js';
import { probes } from 'src/repositories/database.repository.js'; // fork: filtered-upload classify
import { DB } from 'src/schema/index.js';
import { AssetAudioTable, AssetKeyframeTable, AssetVideoTable } from 'src/schema/tables/asset-av.table.js';
import { AssetExifTable } from 'src/schema/tables/asset-exif.table.js';
import { AssetFileTable } from 'src/schema/tables/asset-file.table.js';
import { AssetJobStatusTable } from 'src/schema/tables/asset-job-status.table.js';
import { AssetMetadataTable } from 'src/schema/tables/asset-metadata.table.js';
import { AssetTable } from 'src/schema/tables/asset.table.js';
import { ASSET_REPLACE_HISTORY_KEY, EditRow, FaceBox, decodeHistoryChecksum } from 'src/utils/asset-replace.js'; // fork: filtered-upload replace
import {
  anyUuid,
  asUuid,
  hasPeople,
  inSharedAlbum,
  removeUndefinedKeys,
  truncatedDate,
  unnest,
  withDefaultVisibility,
  withEdits,
  withExif,
  withFaces,
  withFacesAndPeople,
  withFilePath,
  withFiles,
  withLibrary,
  withOwner,
  withSmartSearch,
  withTagId,
  withTags,
} from 'src/utils/database.js';
import { withJournalFilter } from 'src/utils/journal-filter.js'; // fork: journal filter
import { globToPostgresRegex } from 'src/utils/misc.js';
import {
  vaultAssetFilter,
  vaultAssetMutationFilter,
  vaultAssetPredicate, // fork: filtered-upload classify
  vaultProtectedAssetPredicate, // fork: filtered-upload classify
} from 'src/utils/vault-access.js';

export type AssetStats = Record<AssetType, number>;

export interface BoundingBox {
  west: number;
  south: number;
  east: number;
  north: number;
}

interface AssetStatsOptions {
  isFavorite?: boolean;
  isTrashed?: boolean;
  visibility?: AssetVisibility;
}

interface LivePhotoSearchOptions {
  ownerId: string;
  libraryId?: string | null;
  livePhotoCID: string;
  otherAssetId: string;
  type: AssetType;
}

interface AssetBuilderOptions {
  isFavorite?: boolean;
  isTrashed?: boolean;
  isDuplicate?: boolean;
  albumId?: string;
  tagId?: string;
  personId?: string;
  userIds?: string[];
  withStacked?: boolean;
  exifInfo?: boolean;
  status?: AssetStatus;
  assetType?: AssetType;
  visibility?: AssetVisibility;
  withCoordinates?: boolean;
  bbox?: BoundingBox;
}

export interface TimeBucketOptions extends AssetBuilderOptions {
  order?: AssetOrder;
  orderBy?: AssetOrderBy;
  journal?: JournalFilter; // fork: journal filter
}

export interface TimeBucketItem {
  timeBucket: string;
  count: number;
}

export interface YearMonthDay {
  day: number;
  month: number;
  year: number;
}

interface AssetExploreFieldOptions {
  maxFields: number;
  minAssetsPerField: number;
}

interface AssetGetByChecksumOptions {
  ownerId: string;
  checksum: Buffer;
  libraryId?: string;
}

interface GetByIdsRelations {
  exifInfo?: boolean;
  faces?: { person?: boolean; withDeleted?: boolean; viewingUserId?: string };
  files?: boolean;
  library?: boolean;
  owner?: boolean;
  smartSearch?: boolean;
  stack?: { assets?: boolean };
  tags?: boolean;
  edits?: boolean;
}

type UpsertExifOptions = {
  exif: Insertable<AssetExifTable>;
  audio?: Insertable<AssetAudioTable>;
  video?: Insertable<AssetVideoTable>;
  keyframes?: Insertable<AssetKeyframeTable>;
  lockedPropertiesBehavior: 'override' | 'append' | 'skip';
};

const distinctLocked = <T extends LockableProperty[] | null>(eb: ExpressionBuilder<DB, 'asset_exif'>, columns: T) =>
  sql<T>`nullif(array(select distinct unnest(${eb.ref('asset_exif.lockedProperties')} || ${columns})), '{}')`;

const getBoundingCircle = (bbox: BoundingBox) => {
  const { west, south, east, north } = bbox;
  const eastUnwrapped = west <= east ? east : east + 360;
  const centerLongitude = (((west + eastUnwrapped) / 2 + 540) % 360) - 180;
  const centerLatitude = (south + north) / 2;
  const radius = sql<number>`greatest(
    earth_distance(ll_to_earth_public(${centerLatitude}, ${centerLongitude}), ll_to_earth_public(${south}, ${west})),
    earth_distance(ll_to_earth_public(${centerLatitude}, ${centerLongitude}), ll_to_earth_public(${south}, ${east})),
    earth_distance(ll_to_earth_public(${centerLatitude}, ${centerLongitude}), ll_to_earth_public(${north}, ${west})),
    earth_distance(ll_to_earth_public(${centerLatitude}, ${centerLongitude}), ll_to_earth_public(${north}, ${east}))
  )`;

  return { centerLatitude, centerLongitude, radius };
};

const withBoundingBox = <T>(qb: SelectQueryBuilder<DB, 'asset' | 'asset_exif', T>, bbox: BoundingBox) => {
  const { west, south, east, north } = bbox;
  const withLatitude = qb.where('asset_exif.latitude', '>=', south).where('asset_exif.latitude', '<=', north);

  if (west <= east) {
    return withLatitude.where('asset_exif.longitude', '>=', west).where('asset_exif.longitude', '<=', east);
  }

  return withLatitude.where((eb) =>
    eb.or([eb('asset_exif.longitude', '>=', west), eb('asset_exif.longitude', '<=', east)]),
  );
};

@Injectable()
export class AssetRepository {
  constructor(@InjectKysely() private db: Kysely<DB>) {}

  @GenerateSql({
    params: [
      {
        exif: { dateTimeOriginal: DummyValue.DATE, lockedProperties: ['dateTimeOriginal'] },
        lockedPropertiesBehavior: 'append',
      },
    ],
  })
  async upsertExif({ exif, audio, video, keyframes, lockedPropertiesBehavior }: UpsertExifOptions): Promise<void> {
    let query = this.db;
    if (audio) {
      (query as any) = this.db.with('audio', (qb) =>
        qb
          .insertInto('asset_audio')
          .values(audio)
          .onConflict((oc) =>
            oc.column('assetId').doUpdateSet(({ ref }) => ({
              bitrate: ref('excluded.bitrate'),
              index: ref('excluded.index'),
              profile: ref('excluded.profile'),
              codecName: ref('excluded.codecName'),
            })),
          ),
      );
    }

    if (video) {
      (query as any) = query.with('video', (qb) =>
        qb
          .insertInto('asset_video')
          .values(video)
          .onConflict((oc) =>
            oc.column('assetId').doUpdateSet(({ ref }) => ({
              bitrate: ref('excluded.bitrate'),
              frameCount: ref('excluded.frameCount'),
              timeBase: ref('excluded.timeBase'),
              index: ref('excluded.index'),
              profile: ref('excluded.profile'),
              level: ref('excluded.level'),
              colorPrimaries: ref('excluded.colorPrimaries'),
              colorTransfer: ref('excluded.colorTransfer'),
              colorMatrix: ref('excluded.colorMatrix'),
              dvProfile: ref('excluded.dvProfile'),
              dvLevel: ref('excluded.dvLevel'),
              dvBlSignalCompatibilityId: ref('excluded.dvBlSignalCompatibilityId'),
              codecName: ref('excluded.codecName'),
              formatName: ref('excluded.formatName'),
              formatLongName: ref('excluded.formatLongName'),
              pixelFormat: ref('excluded.pixelFormat'),
            })),
          ),
      );
    }

    if (keyframes) {
      (query as any) = query.with('keyframe', (qb) =>
        qb
          .insertInto('asset_keyframe')
          .values(keyframes)
          .onConflict((oc) =>
            oc.column('assetId').doUpdateSet(({ ref }) => ({
              pts: ref('excluded.pts'),
              accDuration: ref('excluded.accDuration'),
              ownDuration: ref('excluded.ownDuration'),
              totalDuration: ref('excluded.totalDuration'),
              packetCount: ref('excluded.packetCount'),
              outputFrames: ref('excluded.outputFrames'),
            })),
          ),
      );
    }

    await query
      .insertInto('asset_exif')
      .values(exif)
      .onConflict((oc) =>
        oc.column('assetId').doUpdateSet((eb) => {
          const updateLocked = <T extends keyof AssetExifTable>(col: T) => eb.ref(`excluded.${col}`);
          const skipLocked = <T extends keyof AssetExifTable>(col: T) =>
            eb
              .case()
              .when(sql`${col}`, '=', eb.fn.any('asset_exif.lockedProperties'))
              .then(eb.ref(`asset_exif.${col}`))
              .else(eb.ref(`excluded.${col}`))
              .end();
          const ref = lockedPropertiesBehavior === 'skip' ? skipLocked : updateLocked;
          return {
            ...removeUndefinedKeys(
              {
                description: ref('description'),
                exifImageWidth: ref('exifImageWidth'),
                exifImageHeight: ref('exifImageHeight'),
                fileSizeInByte: ref('fileSizeInByte'),
                orientation: ref('orientation'),
                dateTimeOriginal: ref('dateTimeOriginal'),
                modifyDate: ref('modifyDate'),
                timeZone: ref('timeZone'),
                latitude: ref('latitude'),
                longitude: ref('longitude'),
                projectionType: ref('projectionType'),
                city: ref('city'),
                livePhotoCID: ref('livePhotoCID'),
                autoStackId: ref('autoStackId'),
                state: ref('state'),
                country: ref('country'),
                make: ref('make'),
                model: ref('model'),
                lensModel: ref('lensModel'),
                fNumber: ref('fNumber'),
                focalLength: ref('focalLength'),
                iso: ref('iso'),
                exposureTime: ref('exposureTime'),
                profileDescription: ref('profileDescription'),
                colorspace: ref('colorspace'),
                bitsPerSample: ref('bitsPerSample'),
                rating: ref('rating'),
                fps: ref('fps'),
                tags: ref('tags'),
                lockedProperties:
                  lockedPropertiesBehavior === 'append'
                    ? distinctLocked(eb, exif.lockedProperties ?? null)
                    : ref('lockedProperties'),
              },
              exif,
            ),
          };
        }),
      )
      .execute();
  }

  @GenerateSql({ params: [[DummyValue.UUID], { model: DummyValue.STRING }] })
  @Chunked()
  async updateAllExif(ids: string[], options: Updateable<AssetExifTable>): Promise<void> {
    if (ids.length === 0) {
      return;
    }

    await this.db
      .updateTable('asset_exif')
      .$call(vaultAssetMutationFilter('asset_exif.assetId'))
      .set((eb) => ({
        ...options,
        lockedProperties: distinctLocked(eb, Object.keys(options) as LockableProperty[]),
      }))
      .where('assetId', 'in', ids)
      .execute();
  }

  @GenerateSql({ params: [[DummyValue.UUID], DummyValue.NUMBER, DummyValue.STRING] })
  @Chunked()
  updateDateTimeOriginal(ids: string[], delta?: number, timeZone?: string) {
    return this.db
      .updateTable('asset_exif')
      .$call(vaultAssetMutationFilter('asset_exif.assetId'))
      .set((eb) => ({
        dateTimeOriginal: sql`"dateTimeOriginal" + ${(delta ?? 0) + ' minute'}::interval`,
        timeZone,
        lockedProperties: distinctLocked(eb, ['dateTimeOriginal', 'timeZone']),
      }))
      .where('assetId', 'in', ids)
      .returning(['assetId', 'dateTimeOriginal', 'timeZone'])
      .execute();
  }

  @GenerateSql({ params: [DummyValue.UUID, ['description']] })
  unlockProperties(assetId: string, properties: LockableProperty[]) {
    return this.db
      .updateTable('asset_exif')
      .$call(vaultAssetMutationFilter('asset_exif.assetId'))
      .where('assetId', '=', assetId)
      .set((eb) => ({
        lockedProperties: sql`nullif(array(select distinct property from unnest(${eb.ref('asset_exif.lockedProperties')}) property where not property = any(${properties})), '{}')`,
      }))
      .execute();
  }

  async upsertJobStatus(...jobStatus: Insertable<AssetJobStatusTable>[]): Promise<void> {
    if (jobStatus.length === 0) {
      return;
    }

    const values = jobStatus.map((row) => ({ ...row, assetId: asUuid(row.assetId) }));
    await this.db
      .insertInto('asset_job_status')
      .values(values)
      .onConflict((oc) =>
        oc.column('assetId').doUpdateSet((eb) =>
          removeUndefinedKeys(
            {
              duplicatesDetectedAt: eb.ref('excluded.duplicatesDetectedAt'),
              facesRecognizedAt: eb.ref('excluded.facesRecognizedAt'),
              metadataExtractedAt: eb.ref('excluded.metadataExtractedAt'),
              ocrAt: eb.ref('excluded.ocrAt'),
            },
            values[0],
          ),
        ),
      )
      .execute();
  }

  @GenerateSql({ params: [DummyValue.UUID] })
  getMetadata(assetId: string) {
    return this.db
      .selectFrom('asset_metadata')
      .$call(vaultAssetFilter('asset_metadata.assetId'))
      .select(['key', 'value', 'updatedAt'])
      .where('assetId', '=', assetId)
      .execute();
  }

  upsertMetadata(id: string, items: Array<{ key: string; value: Record<string, unknown> }>) {
    if (items.length === 0) {
      return [];
    }

    return this.db
      .insertInto('asset_metadata')
      .values(items.map((item) => ({ assetId: id, ...item })))
      .onConflict((oc) =>
        oc
          .columns(['assetId', 'key'])
          .doUpdateSet((eb) => ({ key: eb.ref('excluded.key'), value: eb.ref('excluded.value') })),
      )
      .returning(['key', 'value', 'updatedAt'])
      .execute();
  }

  upsertBulkMetadata(items: Insertable<AssetMetadataTable>[]) {
    return this.db
      .insertInto('asset_metadata')
      .values(items)
      .onConflict((oc) =>
        oc
          .columns(['assetId', 'key'])
          .doUpdateSet((eb) => ({ key: eb.ref('excluded.key'), value: eb.ref('excluded.value') })),
      )
      .returning(['assetId', 'key', 'value', 'updatedAt'])
      .execute();
  }

  @GenerateSql({ params: [DummyValue.UUID, DummyValue.STRING] })
  getMetadataByKey(assetId: string, key: string) {
    return this.db
      .selectFrom('asset_metadata')
      .$call(vaultAssetFilter('asset_metadata.assetId'))
      .select(['key', 'value', 'updatedAt'])
      .where('assetId', '=', assetId)
      .where('key', '=', key)
      .executeTakeFirst();
  }

  @GenerateSql({ params: [DummyValue.UUID, DummyValue.STRING] })
  async deleteMetadataByKey(id: string, key: string) {
    await this.db
      .deleteFrom('asset_metadata')
      .$call(vaultAssetMutationFilter('asset_metadata.assetId'))
      .where('assetId', '=', id)
      .where('key', '=', key)
      .execute();
  }

  @GenerateSql({ params: [[{ assetId: DummyValue.UUID, key: DummyValue.STRING }]] })
  async deleteBulkMetadata(items: Array<{ assetId: string; key: string }>) {
    if (items.length === 0) {
      return;
    }

    await this.db.transaction().execute(async (tx) => {
      for (const { assetId, key } of items) {
        await tx
          .deleteFrom('asset_metadata')
          .$call(vaultAssetMutationFilter('asset_metadata.assetId'))
          .where('assetId', '=', assetId)
          .where('key', '=', key)
          .execute();
      }
    });
  }

  create(asset: Insertable<AssetTable>) {
    return this.db.insertInto('asset').values(asset).returningAll().executeTakeFirstOrThrow();
  }

  @ChunkedArray({ chunkSize: 4000 })
  async createAll(assets: Insertable<AssetTable>[]) {
    if (assets.length === 0) {
      return [];
    }
    const ids = await this.db.insertInto('asset').values(assets).returning('id').execute();
    return ids.map(({ id }) => id);
  }

  @GenerateSql({ params: [DummyValue.UUID, { year: 2000, day: 1, month: 1 }] })
  getByDayOfYear(ownerIds: string[], { year, day, month }: YearMonthDay) {
    return this.db
      .with('res', (qb) =>
        qb
          .with('today', (qb) =>
            qb
              .selectFrom((eb) =>
                eb
                  .fn('generate_series', [
                    sql`(select date_part('year', min(("localDateTime" at time zone 'UTC')::date))::int from asset)`,
                    sql`${year - 1}`,
                  ])
                  .as('year'),
              )
              .select((eb) => eb.fn('make_date', [sql`year::int`, sql`${month}::int`, sql`${day}::int`]).as('date')),
          )
          .selectFrom('today')
          .innerJoinLateral(
            (qb) =>
              qb
                .selectFrom('asset')
                .$call(vaultAssetFilter('asset.id'))
                .select(['asset.id', 'asset.localDateTime'])
                .innerJoin('asset_job_status', 'asset.id', 'asset_job_status.assetId')
                .where(sql`(asset."localDateTime" at time zone 'UTC')::date`, '=', sql`today.date`)
                .where('asset.ownerId', '=', anyUuid(ownerIds))
                .where('asset.visibility', '=', AssetVisibility.Timeline)
                .where((eb) =>
                  eb.exists((qb) =>
                    qb
                      .selectFrom('asset_file')
                      .$call(vaultAssetFilter('asset_file.assetId'))
                      .whereRef('assetId', '=', 'asset.id')
                      .where('asset_file.type', '=', AssetFileType.Preview),
                  ),
                )
                .where('asset.deletedAt', 'is', null)
                .orderBy(sql`(asset."localDateTime" at time zone 'UTC')::date`, 'desc')
                .limit(20)
                .as('a'),
            (join) => join.onTrue(),
          )
          .selectAll('a'),
      )
      .selectFrom('res')
      .select(sql<number>`date_part('year', ("localDateTime" at time zone 'UTC')::date)::int`.as('year'))
      .select((eb) => eb.fn.jsonAgg(eb.table('res')).as('assets'))
      .groupBy(sql`("localDateTime" at time zone 'UTC')::date`)
      .orderBy(sql`("localDateTime" at time zone 'UTC')::date`, 'desc')
      .execute();
  }

  @GenerateSql({ params: [[DummyValue.UUID]] })
  @ChunkedArray()
  getByIds(ids: string[]) {
    return this.db
      .selectFrom('asset')
      .$call(vaultAssetFilter('asset.id'))
      .selectAll('asset')
      .where('asset.id', '=', anyUuid(ids))
      .execute();
  }

  @GenerateSql({ params: [[DummyValue.UUID]] })
  @ChunkedArray({ paramIndex: 0 })
  getByIdsWithAllRelationsButStacks(ids: string[], viewingUserId?: string) {
    return this.db
      .selectFrom('asset')
      .$call(vaultAssetFilter('asset.id'))
      .selectAll('asset')
      .select(withFacesAndPeople({ viewingUserId }))
      .select(withTags)
      .$call(withExif)
      .where('asset.id', '=', anyUuid(ids))
      .execute();
  }

  @GenerateSql({ params: [DummyValue.UUID] })
  async deleteAll(ownerId: string): Promise<void> {
    await this.db
      .deleteFrom('asset')
      .$call(vaultAssetMutationFilter('asset.id'))
      .where('ownerId', '=', ownerId)
      .execute();
  }

  @GenerateSql({ params: [DummyValue.UUID, DummyValue.STRING] })
  getByLibraryIdAndOriginalPath(libraryId: string, originalPath: string) {
    return this.db
      .selectFrom('asset')
      .$call(vaultAssetFilter('asset.id'))
      .selectAll('asset')
      .where('libraryId', '=', asUuid(libraryId))
      .where('originalPath', '=', originalPath)
      .limit(1)
      .executeTakeFirst();
  }

  @GenerateSql({ params: [DummyValue.UUID] })
  async getLivePhotoCount(motionId: string): Promise<number> {
    const [{ count }] = await this.db
      .selectFrom('asset')
      .$call(vaultAssetFilter('asset.id'))
      .select((eb) => eb.fn.countAll<number>().as('count'))
      .where('livePhotoVideoId', '=', asUuid(motionId))
      .execute();
    return count;
  }

  @GenerateSql()
  getFileSamples() {
    return this.db
      .selectFrom('asset_file')
      .$call(vaultAssetFilter('asset_file.assetId'))
      .select(['assetId', 'path'])
      .limit(sql.lit(3))
      .execute();
  }

  @GenerateSql({ params: [DummyValue.UUID] })
  getForCopy(id: string) {
    return this.db
      .selectFrom('asset')
      .$call(vaultAssetFilter('asset.id'))
      .select(['id', 'stackId', 'originalPath', 'isFavorite'])
      .select(withFiles)
      .where('id', '=', asUuid(id))
      .limit(1)
      .executeTakeFirst();
  }

  @GenerateSql({ params: [DummyValue.UUID] })
  getById(
    id: string,
    { exifInfo, faces, files, library, owner, smartSearch, stack, tags, edits }: GetByIdsRelations = {},
  ) {
    return this.db
      .selectFrom('asset')
      .$call(vaultAssetFilter('asset.id'))
      .selectAll('asset')
      .where('asset.id', '=', asUuid(id))
      .$if(!!exifInfo, withExif)
      .$if(!!faces, (qb) =>
        qb
          .select(faces?.person ? withFacesAndPeople({ viewingUserId: faces.viewingUserId! }) : withFaces)
          .$narrowType<{ faces: NotNull }>(),
      )
      .$if(!!library, (qb) => qb.select(withLibrary))
      .$if(!!owner, (qb) => qb.select(withOwner))
      .$if(!!smartSearch, withSmartSearch)
      .$if(!!stack, (qb) =>
        qb
          .leftJoin('stack', 'stack.id', 'asset.stackId')
          .$call(vaultAssetFilter('stack.primaryAssetId'))
          .$if(!stack!.assets, (qb) =>
            qb.select((eb) => eb.fn.toJson(eb.table('stack')).$castTo<Stack | null>().as('stack')),
          )
          .$if(!!stack!.assets, (qb) =>
            qb
              .leftJoinLateral(
                (eb) =>
                  eb
                    .selectFrom('asset as stacked')
                    .$call(vaultAssetFilter('stacked.id'))
                    .selectAll('stack')
                    .select(
                      sql<
                        ShallowDehydrateObject<Selectable<AssetTable>>[]
                      >`array_agg(to_json(stacked) ORDER BY stacked."fileCreatedAt" ASC)`.as('assets'),
                    )
                    .whereRef('stacked.stackId', '=', 'stack.id')
                    .whereRef('stacked.id', '!=', 'stack.primaryAssetId')
                    .where('stacked.deletedAt', 'is', null)
                    .where('stacked.visibility', '=', AssetVisibility.Timeline)
                    .groupBy('stack.id')
                    .as('stacked_assets'),
                (join) => join.on('stack.id', 'is not', null),
              )
              .select((eb) => eb.fn.toJson(eb.table('stacked_assets')).as('stack')),
          ),
      )
      .$if(!!files, (qb) => qb.select(withFiles))
      .$if(!!tags, (qb) => qb.select(withTags))
      .$if(!!edits, (qb) => qb.select(withEdits))
      .limit(1)
      .executeTakeFirst();
  }

  @GenerateSql({ params: [[DummyValue.UUID], {}] })
  @Chunked()
  async updateAll(ids: string[], options: Updateable<AssetTable>): Promise<void> {
    if (ids.length === 0) {
      return;
    }
    await this.db
      .updateTable('asset')
      .$call(vaultAssetMutationFilter('asset.id'))
      .set(options)
      .where('id', '=', anyUuid(ids))
      .execute();
  }

  async updateByLibraryId(libraryId: string, options: Updateable<AssetTable>): Promise<void> {
    await this.db
      .updateTable('asset')
      .$call(vaultAssetMutationFilter('asset.id'))
      .set(options)
      .where('libraryId', '=', asUuid(libraryId))
      .execute();
  }

  async update(asset: Updateable<AssetTable> & { id: string }) {
    const value = omitBy(asset, isUndefined);
    delete value.id;
    if (!isEmpty(value)) {
      return this.db
        .with('asset', (qb) =>
          qb
            .updateTable('asset')
            .$call(vaultAssetMutationFilter('asset.id'))
            .set(asset)
            .where('id', '=', asUuid(asset.id))
            .returningAll(),
        )
        .selectFrom('asset')
        .$call(vaultAssetFilter('asset.id'))
        .selectAll('asset')
        .$call(withExif)
        .$call((qb) => qb.select(withFaces))
        .$call((qb) => qb.select(withEdits))
        .executeTakeFirst();
    }

    return this.getById(asset.id, { exifInfo: true, faces: {}, edits: true });
  }

  async remove(asset: { id: string }): Promise<void> {
    await this.db
      .deleteFrom('asset')
      .$call(vaultAssetMutationFilter('asset.id'))
      .where('id', '=', asUuid(asset.id))
      .execute();
  }

  @GenerateSql({ params: [{ ownerId: DummyValue.UUID, libraryId: DummyValue.UUID, checksum: DummyValue.BUFFER }] })
  getByChecksum({ ownerId, libraryId, checksum }: AssetGetByChecksumOptions) {
    return this.db
      .selectFrom('asset')
      .$call(vaultAssetFilter('asset.id'))
      .selectAll('asset')
      .where('ownerId', '=', asUuid(ownerId))
      .where('checksum', '=', checksum)
      .$call((qb) => (libraryId ? qb.where('libraryId', '=', asUuid(libraryId)) : qb.where('libraryId', 'is', null)))
      .limit(1)
      .executeTakeFirst();
  }

  @GenerateSql({ params: [DummyValue.UUID, [DummyValue.BUFFER]] })
  getByChecksums(userId: string, checksums: Buffer[]) {
    return this.db
      .selectFrom('asset')
      .$call(vaultAssetFilter('asset.id'))
      .select(['id', 'checksum', 'deletedAt'])
      .where('ownerId', '=', asUuid(userId))
      .where('checksum', 'in', checksums)
      .execute();
  }

  @GenerateSql({ params: [DummyValue.UUID, DummyValue.BUFFER] })
  async getUploadAssetIdByChecksum(ownerId: string, checksum: Buffer): Promise<string | undefined> {
    const asset = await this.db
      .selectFrom('asset')
      .$call(vaultAssetFilter('asset.id'))
      .select('id')
      .where('ownerId', '=', asUuid(ownerId))
      .where('checksum', '=', checksum)
      .where('libraryId', 'is', null)
      .limit(1)
      .executeTakeFirst();

    return asset?.id;
  }

  findLivePhotoMatch(options: LivePhotoSearchOptions) {
    const { ownerId, otherAssetId, livePhotoCID, type } = options;
    return this.db
      .selectFrom('asset')
      .$call(vaultAssetFilter('asset.id'))
      .select(['asset.id', 'asset.ownerId'])
      .innerJoin('asset_exif', 'asset.id', 'asset_exif.assetId')
      .$call(vaultAssetFilter('asset_exif.assetId'))
      .where('id', '!=', asUuid(otherAssetId))
      .where('ownerId', '=', asUuid(ownerId))
      .where('type', '=', type)
      .where('asset_exif.livePhotoCID', '=', livePhotoCID)
      .limit(1)
      .executeTakeFirst();
  }

  getStatistics(ownerId: string, { visibility, isFavorite, isTrashed }: AssetStatsOptions): Promise<AssetStats> {
    return this.db
      .selectFrom('asset')
      .$call(vaultAssetFilter('asset.id'))
      .select((eb) => eb.fn.countAll<number>().filterWhere('type', '=', AssetType.Audio).as(AssetType.Audio))
      .select((eb) => eb.fn.countAll<number>().filterWhere('type', '=', AssetType.Image).as(AssetType.Image))
      .select((eb) => eb.fn.countAll<number>().filterWhere('type', '=', AssetType.Video).as(AssetType.Video))
      .select((eb) => eb.fn.countAll<number>().filterWhere('type', '=', AssetType.Other).as(AssetType.Other))
      .where('ownerId', '=', asUuid(ownerId))
      .$if(visibility === undefined, withDefaultVisibility)
      .$if(!!visibility, (qb) => qb.where('asset.visibility', '=', visibility!))
      .$if(isFavorite !== undefined, (qb) => qb.where('isFavorite', '=', isFavorite!))
      .$if(!!isTrashed, (qb) => qb.where('asset.status', '!=', AssetStatus.Deleted))
      .where('deletedAt', isTrashed ? 'is not' : 'is', null)
      .executeTakeFirstOrThrow();
  }

  @GenerateSql({
    params: [DummyValue.UUID, { from: DummyValue.DATE, to: DummyValue.DATE, type: CalendarHeatmapType.Upload }],
  })
  getCalendarHeatmap(ownerId: string, dto: { from: Date; to: Date; type: CalendarHeatmapType }) {
    const dateColumns: Record<CalendarHeatmapType, { order: AssetOrderBy; column: 'createdAt' | 'localDateTime' }> = {
      [CalendarHeatmapType.Upload]: { order: AssetOrderBy.CreatedAt, column: 'createdAt' },
      [CalendarHeatmapType.Taken]: { order: AssetOrderBy.TakenAt, column: 'localDateTime' },
    } as const;

    const { order, column } = dateColumns[dto.type];

    const date = truncatedDate<Date>(order, 'DAY');

    return this.db
      .selectFrom('asset')
      .$call(vaultAssetFilter('asset.id'))
      .select(date.as('date'))
      .select((eb) => eb.fn.countAll<number>().as('count'))
      .where('ownerId', '=', asUuid(ownerId))
      .where(column, '>=', dto.from)
      .where(column, '<', dto.to)
      .where('deletedAt', 'is', null)
      .groupBy(date)
      .orderBy('date', 'asc')
      .execute();
  }

  @GenerateSql({ params: [{}, { user: { id: DummyValue.UUID } }] })
  async getTimeBuckets(options: TimeBucketOptions, auth: AuthDto): Promise<TimeBucketItem[]> {
    return this.db
      .with('asset', (qb) =>
        qb
          .selectFrom('asset')
          .$call(vaultAssetFilter('asset.id'))
          .select(truncatedDate<Date>(options.orderBy).as('timeBucket'))
          .$if(!!options.isTrashed, (qb) => qb.where('asset.status', '!=', AssetStatus.Deleted))
          .where('asset.deletedAt', options.isTrashed ? 'is not' : 'is', null)
          .$if(!!options.bbox, (qb) => {
            const bbox = options.bbox!;
            const circle = getBoundingCircle(bbox);

            const withBoundingCircle = qb
              .innerJoin('asset_exif', 'asset.id', 'asset_exif.assetId')
              .$call(vaultAssetFilter('asset_exif.assetId'))
              .where(
                sql`earth_box(ll_to_earth_public(${circle.centerLatitude}, ${circle.centerLongitude}), ${circle.radius})`,
                '@>',
                sql`ll_to_earth_public(asset_exif.latitude, asset_exif.longitude)`,
              );

            return withBoundingBox(withBoundingCircle, bbox);
          })
          .$if(options.visibility === undefined, withDefaultVisibility)
          .$if(!!options.visibility, (qb) => qb.where('asset.visibility', '=', options.visibility!))
          .$if(!!options.albumId, (qb) =>
            qb
              .innerJoin('album_asset', 'asset.id', 'album_asset.assetId')
              .$call(vaultAssetFilter('album_asset.assetId'))
              .where('album_asset.albumId', '=', asUuid(options.albumId!)),
          )
          .$if(!!options.personId, (qb) => hasPeople(qb, [options.personId!]))
          .$if(!!options.withStacked, (qb) =>
            qb
              .leftJoin('stack', (join) =>
                join.onRef('stack.id', '=', 'asset.stackId').onRef('stack.primaryAssetId', '=', 'asset.id'),
              )
              .$call(vaultAssetFilter('stack.primaryAssetId'))
              .where((eb) => eb.or([eb('asset.stackId', 'is', null), eb(eb.table('stack'), 'is not', null)])),
          )
          .$if(!!options.userIds, (qb) =>
            qb.where((eb) => {
              // TODO this should become a shared `hasAccess` style helper once implement sharing in more places
              const isOwner = eb('asset.ownerId', '=', anyUuid(options.userIds!));
              return options.personId ? eb.or([isOwner, inSharedAlbum(auth.user.id, 'asset.id')]) : isOwner;
            }),
          )
          .$if(options.isFavorite !== undefined, (qb) => qb.where('asset.isFavorite', '=', options.isFavorite!))
          .$if(!!options.assetType, (qb) => qb.where('asset.type', '=', options.assetType!))
          .$if(options.isDuplicate !== undefined, (qb) =>
            qb.where('asset.duplicateId', options.isDuplicate ? 'is not' : 'is', null),
          )
          .$if(!!options.tagId, (qb) => withTagId(qb, options.tagId!))
          // fork: journal filter
          .$if(!!options.journal, (qb) => withJournalFilter(qb, options.journal)),
      )
      .selectFrom('asset')
      .select(sql<string>`("timeBucket" AT TIME ZONE 'UTC')::date::text`.as('timeBucket'))
      .select((eb) => eb.fn.countAll<number>().as('count'))
      .groupBy('timeBucket')
      .orderBy('timeBucket', options.order ?? 'desc')
      .execute() as any as Promise<TimeBucketItem[]>;
  }

  @GenerateSql({
    params: [DummyValue.TIME_BUCKET, { withStacked: true }, { user: { id: DummyValue.UUID } }],
  })
  getTimeBucket(timeBucket: string, options: TimeBucketOptions, auth: AuthDto) {
    const order = options.order ?? 'desc';
    const query = this.db
      .with('cte', (qb) =>
        qb
          .selectFrom('asset')
          .$call(vaultAssetFilter('asset.id'))
          .innerJoin('asset_exif', 'asset.id', 'asset_exif.assetId')
          .$call(vaultAssetFilter('asset_exif.assetId'))
          .select((eb) => [
            'asset.duration',
            'asset.id',
            'asset.visibility',
            sql`asset."isFavorite" and asset."ownerId" = ${auth.user.id}`.as('isFavorite'),
            sql`asset.type = 'IMAGE'`.as('isImage'),
            sql`asset."deletedAt" is not null`.as('isTrashed'),
            'asset.livePhotoVideoId',
            sql`extract(epoch from (asset."localDateTime" AT TIME ZONE 'UTC' - asset."fileCreatedAt" at time zone 'UTC'))::real / 3600`.as(
              'localOffsetHours',
            ),
            'asset.ownerId',
            'asset.status',
            sql`asset."fileCreatedAt" at time zone 'utc'`.as('fileCreatedAt'),
            sql`asset."createdAt" at time zone 'utc'`.as('createdAt'),
            eb.fn('encode', ['asset.thumbhash', sql.lit('base64')]).as('thumbhash'),
            'asset_exif.projectionType',
            eb.fn
              .coalesce(
                eb
                  .case()
                  .when(sql`asset."height" = 0 or asset."width" = 0`)
                  .then(eb.lit(1))
                  .else(sql`round(asset."width"::numeric / asset."height"::numeric, 3)`)
                  .end(),
                eb.lit(1),
              )
              .as('ratio'),
          ])
          .$if(!auth.sharedLink || auth.sharedLink.showExif, (qb) =>
            qb.select(['asset_exif.city', 'asset_exif.country']),
          )
          .$if(!!options.withCoordinates, (qb) => qb.select(['asset_exif.latitude', 'asset_exif.longitude']))
          .where('asset.deletedAt', options.isTrashed ? 'is not' : 'is', null)
          .$if(options.visibility === undefined, withDefaultVisibility)
          .$if(!!options.visibility, (qb) => qb.where('asset.visibility', '=', options.visibility!))
          .$if(!!options.bbox, (qb) => {
            const bbox = options.bbox!;
            const circle = getBoundingCircle(bbox);

            const withBoundingCircle = qb.where(
              sql`earth_box(ll_to_earth_public(${circle.centerLatitude}, ${circle.centerLongitude}), ${circle.radius})`,
              '@>',
              sql`ll_to_earth_public(asset_exif.latitude, asset_exif.longitude)`,
            );

            return withBoundingBox(withBoundingCircle, bbox);
          })
          .where(truncatedDate(options.orderBy), '=', timeBucket.replace(/^[+-]/, ''))
          .$if(!!options.albumId, (qb) =>
            qb.where((eb) =>
              eb.exists(
                eb
                  .selectFrom('album_asset')
                  .$call(vaultAssetFilter('album_asset.assetId'))
                  .whereRef('album_asset.assetId', '=', 'asset.id')
                  .where('album_asset.albumId', '=', asUuid(options.albumId!)),
              ),
            ),
          )
          .$if(!!options.personId, (qb) => hasPeople(qb, [options.personId!]))
          .$if(!!options.userIds, (qb) =>
            qb.where((eb) => {
              const isOwner = eb('asset.ownerId', '=', anyUuid(options.userIds!));
              return options.personId ? eb.or([isOwner, inSharedAlbum(auth.user.id, 'asset.id')]) : isOwner;
            }),
          )
          .$if(options.isFavorite !== undefined, (qb) => qb.where('asset.isFavorite', '=', options.isFavorite!))
          .$if(!!options.withStacked, (qb) =>
            qb
              .where((eb) =>
                eb.not(
                  eb.exists(
                    eb
                      .selectFrom('stack')
                      .$call(vaultAssetFilter('stack.primaryAssetId'))
                      .whereRef('stack.id', '=', 'asset.stackId')
                      .whereRef('stack.primaryAssetId', '!=', 'asset.id'),
                  ),
                ),
              )
              .leftJoinLateral(
                (eb) =>
                  eb
                    .selectFrom('asset as stacked')
                    .$call(vaultAssetFilter('stacked.id'))
                    .select(sql`array[stacked."stackId"::text, count('stacked')::text]`.as('stack'))
                    .whereRef('stacked.stackId', '=', 'asset.stackId')
                    .where('stacked.deletedAt', 'is', null)
                    .where('stacked.visibility', '=', AssetVisibility.Timeline)
                    .groupBy('stacked.stackId')
                    .as('stacked_assets'),
                (join) => join.onTrue(),
              )
              .select('stack'),
          )
          .$if(!!options.assetType, (qb) => qb.where('asset.type', '=', options.assetType!))
          .$if(options.isDuplicate !== undefined, (qb) =>
            qb.where('asset.duplicateId', options.isDuplicate ? 'is not' : 'is', null),
          )
          .$if(!!options.isTrashed, (qb) => qb.where('asset.status', '!=', AssetStatus.Deleted))
          .$if(!!options.tagId, (qb) => withTagId(qb, options.tagId!))
          // fork: journal filter
          .$if(!!options.journal, (qb) => withJournalFilter(qb, options.journal))
          .orderBy(
            options.orderBy === AssetOrderBy.CreatedAt
              ? sql`"createdAt"`
              : sql`(asset."localDateTime" AT TIME ZONE 'UTC')::date`,
            order,
          )
          .orderBy('asset.fileCreatedAt', order)
          .orderBy('asset.originalFileName', order),
      )
      .with('agg', (qb) =>
        qb
          .selectFrom('cte')
          .select((eb) => [
            eb.fn.coalesce(eb.fn('array_agg', ['duration']), sql.lit('{}')).as('duration'),
            eb.fn.coalesce(eb.fn('array_agg', ['id']), sql.lit('{}')).as('id'),
            eb.fn.coalesce(eb.fn('array_agg', ['visibility']), sql.lit('{}')).as('visibility'),
            eb.fn.coalesce(eb.fn('array_agg', ['isFavorite']), sql.lit('{}')).as('isFavorite'),
            eb.fn.coalesce(eb.fn('array_agg', ['isImage']), sql.lit('{}')).as('isImage'),
            // TODO: isTrashed is redundant as it will always be all true or false depending on the options
            eb.fn.coalesce(eb.fn('array_agg', ['isTrashed']), sql.lit('{}')).as('isTrashed'),
            eb.fn.coalesce(eb.fn('array_agg', ['livePhotoVideoId']), sql.lit('{}')).as('livePhotoVideoId'),
            eb.fn.coalesce(eb.fn('array_agg', ['fileCreatedAt']), sql.lit('{}')).as('fileCreatedAt'),
            eb.fn.coalesce(eb.fn('array_agg', ['localOffsetHours']), sql.lit('{}')).as('localOffsetHours'),
            eb.fn.coalesce(eb.fn('array_agg', ['createdAt']), sql.lit('{}')).as('createdAt'),
            eb.fn.coalesce(eb.fn('array_agg', ['ownerId']), sql.lit('{}')).as('ownerId'),
            eb.fn.coalesce(eb.fn('array_agg', ['projectionType']), sql.lit('{}')).as('projectionType'),
            eb.fn.coalesce(eb.fn('array_agg', ['ratio']), sql.lit('{}')).as('ratio'),
            eb.fn.coalesce(eb.fn('array_agg', ['status']), sql.lit('{}')).as('status'),
            eb.fn.coalesce(eb.fn('array_agg', ['thumbhash']), sql.lit('{}')).as('thumbhash'),
          ])
          .$if(!auth.sharedLink || auth.sharedLink.showExif, (qb) =>
            qb.select((eb) => [
              eb.fn.coalesce(eb.fn('array_agg', ['city']), sql.lit('{}')).as('city'),
              eb.fn.coalesce(eb.fn('array_agg', ['country']), sql.lit('{}')).as('country'),
            ]),
          )
          .$if(!!options.withCoordinates, (qb) =>
            qb.select((eb) => [
              eb.fn.coalesce(eb.fn('array_agg', ['latitude']), sql.lit('{}')).as('latitude'),
              eb.fn.coalesce(eb.fn('array_agg', ['longitude']), sql.lit('{}')).as('longitude'),
            ]),
          )
          .$if(!!options.withStacked, (qb) =>
            qb.select((eb) => eb.fn.coalesce(eb.fn('json_agg', ['stack']), sql.lit('[]')).as('stack')),
          ),
      )
      .selectFrom('agg')
      .select(sql<string>`to_json(agg)::text`.as('assets'));

    return query.executeTakeFirstOrThrow();
  }

  @GenerateSql({ params: [DummyValue.UUID, { minAssetsPerField: 5, maxFields: 12 }] })
  async getAssetIdByCity(ownerId: string, { minAssetsPerField, maxFields }: AssetExploreFieldOptions) {
    const items = await this.db
      .with('cities', (qb) =>
        qb
          .selectFrom('asset_exif')
          .$call(vaultAssetFilter('asset_exif.assetId'))
          .select('city')
          .where('city', 'is not', null)
          .groupBy('city')
          .having((eb) => eb.fn('count', [eb.ref('assetId')]), '>=', minAssetsPerField),
      )
      .selectFrom('asset')
      .$call(vaultAssetFilter('asset.id'))
      .innerJoin('asset_exif', 'asset.id', 'asset_exif.assetId')
      .$call(vaultAssetFilter('asset_exif.assetId'))
      .innerJoin('cities', 'asset_exif.city', 'cities.city')
      .distinctOn('asset_exif.city')
      .select(['assetId as data', 'asset_exif.city as value'])
      .$narrowType<{ value: NotNull }>()
      .where('ownerId', '=', asUuid(ownerId))
      .where('visibility', '=', AssetVisibility.Timeline)
      .where('type', '=', AssetType.Image)
      .where('deletedAt', 'is', null)
      .limit(maxFields)
      .execute();

    return { fieldName: 'exifInfo.city', items };
  }

  @GenerateSql({ params: [DummyValue.UUID, 12] })
  async getRecentlyCreatedAssetIds(ownerId: string, maxAssets: number) {
    const items = await this.db
      .selectFrom('asset')
      .$call(vaultAssetFilter('asset.id'))
      .select(['id as data', 'createdAt as value'])
      .where('ownerId', '=', asUuid(ownerId))
      .where('asset.visibility', '=', AssetVisibility.Timeline)
      .where('type', '=', AssetType.Image)
      .where('deletedAt', 'is', null)
      .orderBy('value', 'desc')
      .limit(maxAssets)
      .execute();

    return { fieldName: 'createdAt', items };
  }

  async upsertFile(
    file: Pick<
      Insertable<AssetFileTable>,
      'assetId' | 'path' | 'type' | 'isEdited' | 'isProgressive' | 'isTransparent'
    >,
  ): Promise<void> {
    await this.db
      .insertInto('asset_file')
      .values(file)
      .onConflict((oc) =>
        oc.columns(['assetId', 'type', 'isEdited']).doUpdateSet((eb) => ({
          path: eb.ref('excluded.path'),
        })),
      )
      .execute();
  }

  async upsertFiles(
    files: Pick<
      Insertable<AssetFileTable>,
      'assetId' | 'path' | 'type' | 'isEdited' | 'isProgressive' | 'isTransparent'
    >[],
  ): Promise<void> {
    if (files.length === 0) {
      return;
    }

    await this.db
      .insertInto('asset_file')
      .values(files)
      .onConflict((oc) =>
        oc.columns(['assetId', 'type', 'isEdited']).doUpdateSet((eb) => ({
          path: eb.ref('excluded.path'),
          isProgressive: eb.ref('excluded.isProgressive'),
          isTransparent: eb.ref('excluded.isTransparent'),
        })),
      )
      .execute();
  }

  async deleteFile({
    assetId,
    type,
    edited,
  }: {
    assetId: string;
    type: AssetFileType;
    edited?: boolean;
  }): Promise<void> {
    await this.db
      .deleteFrom('asset_file')
      .$call(vaultAssetMutationFilter('asset_file.assetId'))
      .where('assetId', '=', asUuid(assetId))
      .where('type', '=', type)
      .$if(edited !== undefined, (qb) => qb.where('isEdited', '=', edited!))
      .execute();
  }

  async deleteFiles(files: Pick<Selectable<AssetFileTable>, 'id'>[]): Promise<void> {
    if (files.length === 0) {
      return;
    }

    await this.db
      .deleteFrom('asset_file')
      .$call(vaultAssetMutationFilter('asset_file.assetId'))
      .where('id', '=', anyUuid(files.map((file) => file.id)))
      .execute();
  }

  @GenerateSql({ params: [DummyValue.UUID, [DummyValue.STRING], [DummyValue.STRING]] })
  async detectOfflineExternalAssets(
    libraryId: string,
    importPaths: string[],
    exclusionPatterns: string[],
  ): Promise<UpdateResult> {
    const paths = importPaths.map((importPath) => `${importPath}%`);
    const exclusions = exclusionPatterns.map((pattern) => globToPostgresRegex(pattern));

    return this.db
      .updateTable('asset')
      .$call(vaultAssetMutationFilter('asset.id'))
      .set({
        isOffline: true,
        deletedAt: new Date(),
      })
      .where('isOffline', '=', false)
      .where('isExternal', '=', true)
      .where('libraryId', '=', asUuid(libraryId))
      .where((eb) =>
        eb.or([
          eb.not(eb.or(paths.map((path) => eb('originalPath', 'like', path)))),
          eb.or(exclusions.map((pattern) => eb('originalPath', '~*', pattern))),
        ]),
      )
      .executeTakeFirstOrThrow();
  }

  @GenerateSql({ params: [DummyValue.UUID, [DummyValue.STRING]] })
  async filterNewExternalAssetPaths(libraryId: string, paths: string[]): Promise<string[]> {
    const result = await this.db
      .selectFrom(unnest(paths).as('path'))
      .select('path')
      .where((eb) =>
        eb.not(
          eb.exists(
            this.db
              .selectFrom('asset')
              .$call(vaultAssetFilter('asset.id'))
              .select('originalPath')
              .whereRef('asset.originalPath', '=', eb.ref('path'))
              .where('libraryId', '=', asUuid(libraryId))
              .where('isExternal', '=', true),
          ),
        ),
      )
      .execute();

    return result.map((row) => row.path as string);
  }

  async getLibraryAssetCount(libraryId: string): Promise<number> {
    const { count } = await this.db
      .selectFrom('asset')
      .$call(vaultAssetFilter('asset.id'))
      .select((eb) => eb.fn.countAll<number>().as('count'))
      .where('libraryId', '=', asUuid(libraryId))
      .executeTakeFirstOrThrow();

    return count;
  }

  private buildGetForOriginal(ids: string[], isEdited: boolean) {
    return this.db
      .selectFrom('asset')
      .$call(vaultAssetFilter('asset.id'))
      .select('asset.id')
      .select('originalFileName')
      .where('asset.id', 'in', ids)
      .$if(isEdited, (qb) =>
        qb
          .leftJoin('asset_file', (join) =>
            join
              .onRef('asset.id', '=', 'asset_file.assetId')
              .on('asset_file.isEdited', '=', true)
              .on('asset_file.type', '=', AssetFileType.FullSize),
          )
          .$call(vaultAssetFilter('asset_file.assetId'))
          .select('asset_file.path as editedPath'),
      )
      .select('originalPath');
  }

  @GenerateSql({ params: [DummyValue.UUID, true] })
  getForOriginal(id: string, isEdited: boolean) {
    return this.buildGetForOriginal([id], isEdited).executeTakeFirstOrThrow();
  }

  @GenerateSql({ params: [[DummyValue.UUID], true] })
  getForOriginals(ids: string[], isEdited: boolean) {
    return this.buildGetForOriginal(ids, isEdited).execute();
  }

  @GenerateSql({ params: [DummyValue.UUID, AssetFileType.Preview, true] })
  async getForThumbnail(id: string, type: AssetFileType, isEdited: boolean) {
    return this.db
      .selectFrom('asset')
      .$call(vaultAssetFilter('asset.id'))
      .where('asset.id', '=', id)
      .leftJoin('asset_file', (join) =>
        join.onRef('asset.id', '=', 'asset_file.assetId').on('asset_file.type', '=', type),
      )
      .$call(vaultAssetFilter('asset_file.assetId'))
      .select(['asset.originalPath', 'asset.originalFileName', 'asset_file.path as path'])
      .orderBy('asset_file.isEdited', isEdited ? 'desc' : 'asc')
      .executeTakeFirstOrThrow();
  }

  @GenerateSql({ params: [DummyValue.UUID] })
  async getForVideo(id: string) {
    return this.db
      .selectFrom('asset')
      .$call(vaultAssetFilter('asset.id'))
      .select(['asset.originalPath'])
      .select((eb) => withFilePath(eb, AssetFileType.EncodedVideo).as('encodedVideoPath'))
      .where('asset.id', '=', id)
      .where('asset.type', '=', AssetType.Video)
      .executeTakeFirst();
  }

  @GenerateSql({ params: [DummyValue.UUID] })
  async getForOcr(id: string) {
    return this.db
      .selectFrom('asset')
      .$call(vaultAssetFilter('asset.id'))
      .where('asset.id', '=', id)
      .select(withEdits)
      .innerJoin('asset_exif', (join) => join.onRef('asset_exif.assetId', '=', 'asset.id'))
      .$call(vaultAssetFilter('asset_exif.assetId'))
      .select(['asset_exif.exifImageWidth', 'asset_exif.exifImageHeight', 'asset_exif.orientation'])
      .executeTakeFirst();
  }

  @GenerateSql({ params: [DummyValue.UUID] })
  async getForEdit(id: string) {
    return this.db
      .selectFrom('asset')
      .$call(vaultAssetFilter('asset.id'))
      .select(['asset.type', 'asset.livePhotoVideoId', 'asset.originalPath', 'asset.originalFileName'])
      .where('asset.id', '=', id)
      .innerJoin('asset_exif', (join) => join.onRef('asset_exif.assetId', '=', 'asset.id'))
      .$call(vaultAssetFilter('asset_exif.assetId'))
      .select([
        'asset_exif.exifImageWidth',
        'asset_exif.exifImageHeight',
        'asset_exif.orientation',
        'asset_exif.projectionType',
      ])
      .executeTakeFirst();
  }

  @GenerateSql({ params: [DummyValue.UUID] })
  async getForMetadataExtractionTags(id: string) {
    return this.db
      .selectFrom('asset_exif')
      .$call(vaultAssetFilter('asset_exif.assetId'))
      .select('asset_exif.tags')
      .where('asset_exif.assetId', '=', id)
      .executeTakeFirst();
  }

  @GenerateSql({ params: [DummyValue.UUID] })
  async getForFaces(id: string) {
    return this.db
      .selectFrom('asset')
      .$call(vaultAssetFilter('asset.id'))
      .innerJoin('asset_exif', (join) => join.onRef('asset_exif.assetId', '=', 'asset.id'))
      .$call(vaultAssetFilter('asset_exif.assetId'))
      .select(['asset_exif.exifImageHeight', 'asset_exif.exifImageWidth', 'asset_exif.orientation'])
      .select(withEdits)
      .where('asset.id', '=', id)
      .executeTakeFirstOrThrow();
  }

  @GenerateSql({ params: [DummyValue.UUID] })
  async getForUpdateTags(id: string) {
    return this.db
      .selectFrom('asset')
      .$call(vaultAssetFilter('asset.id'))
      .select((eb) =>
        jsonArrayFrom(
          eb
            .selectFrom('tag')
            .select('tag.value')
            .innerJoin('tag_asset', 'tag.id', 'tag_asset.tagId')
            .$call(vaultAssetFilter('tag_asset.assetId'))
            .whereRef('asset.id', '=', 'tag_asset.assetId'),
        ).as('tags'),
      )
      .where('asset.id', '=', id)
      .executeTakeFirstOrThrow();
  }

  // fork: filtered-upload replace. Marks assets whose file was replaced (existing data wins on re-extraction).
  async hasReplaceHistory(assetId: string): Promise<boolean> {
    const row = await this.db
      .selectFrom('asset_metadata')
      .select('asset_metadata.assetId')
      .where('asset_metadata.assetId', '=', asUuid(assetId))
      .where('asset_metadata.key', '=', ASSET_REPLACE_HISTORY_KEY)
      .executeTakeFirst();
    return !!row;
  }

  // fork: filtered-upload replace
  getExifForReplace(assetId: string) {
    return this.db
      .selectFrom('asset_exif')
      .selectAll('asset_exif')
      .where('asset_exif.assetId', '=', asUuid(assetId))
      .executeTakeFirst();
  }

  // fork: filtered-upload replace. Includes soft-deleted faces so a later restore keeps a correct box.
  getFacesForReplace(assetId: string): Promise<FaceBox[]> {
    return this.db
      .selectFrom('asset_face')
      .select([
        'asset_face.id',
        'asset_face.imageWidth',
        'asset_face.imageHeight',
        'asset_face.boundingBoxX1',
        'asset_face.boundingBoxY1',
        'asset_face.boundingBoxX2',
        'asset_face.boundingBoxY2',
      ])
      .where('asset_face.assetId', '=', asUuid(assetId))
      .execute();
  }

  // fork: filtered-upload replace. Swaps the file reference and records history in one transaction.
  async replaceOriginal(options: {
    id: string;
    originalPath: string;
    checksum: Buffer;
    fileSizeInByte: number;
    history: Record<string, unknown>;
  }): Promise<boolean> {
    const { id, originalPath, checksum, fileSizeInByte, history } = options;
    return this.db.transaction().execute(async (trx) => {
      const result = await trx
        .updateTable('asset')
        .$call(vaultAssetMutationFilter('asset.id'))
        .set({ originalPath, checksum })
        .where('asset.id', '=', asUuid(id))
        .executeTakeFirst();
      if (Number(result.numUpdatedRows) !== 1) {
        return false;
      }

      await trx
        .insertInto('asset_exif')
        .values({ assetId: id, fileSizeInByte })
        .onConflict((oc) => oc.column('assetId').doUpdateSet({ fileSizeInByte }))
        .execute();

      await trx
        .insertInto('asset_metadata')
        .values({ assetId: id, key: ASSET_REPLACE_HISTORY_KEY, value: history })
        .onConflict((oc) => oc.columns(['assetId', 'key']).doUpdateSet({ value: history }))
        .execute();

      return true;
    });
  }

  // fork: filtered-upload replace. The asset already has tags (tag_asset), whatever asset_exif.tags says.
  async hasTagsForReplace(assetId: string): Promise<boolean> {
    const row = await this.db
      .selectFrom('tag_asset')
      .select('tag_asset.assetId')
      .where('tag_asset.assetId', '=', asUuid(assetId))
      .limit(1)
      .executeTakeFirst();
    return !!row;
  }

  // fork: filtered-upload replace. Writes a fill-only metadata merge and rescaled geometry atomically, only while
  // the asset still points at the file the job read (a stale job is a no-op). Returns whether it was applied.
  async applyReplacedMetadata(options: {
    assetId: string;
    expected: { originalPath: string; checksum: Buffer };
    clearRescalePending: boolean;
    exif: Insertable<AssetExifTable>;
    audio?: Insertable<AssetAudioTable>;
    video?: Insertable<AssetVideoTable>;
    keyframes?: Insertable<AssetKeyframeTable>;
    removeMissingStreams: boolean;
    asset: Updateable<AssetTable>;
    faces: FaceBox[];
    edits: EditRow[];
  }): Promise<boolean> {
    const { assetId, expected, clearRescalePending, exif, audio, video, keyframes, removeMissingStreams } = options;
    const { asset, faces, edits } = options;
    return this.db.transaction().execute(async (trx) => {
      const current = await trx
        .selectFrom('asset')
        .select('asset.id')
        .where('asset.id', '=', asUuid(assetId))
        .where('asset.originalPath', '=', expected.originalPath)
        .where('asset.checksum', '=', expected.checksum)
        .forUpdate()
        .executeTakeFirst();
      if (!current) {
        return false;
      }

      if (clearRescalePending) {
        await trx
          .updateTable('asset_metadata')
          .set({ value: sql`asset_metadata.value - 'rescalePending'` })
          .where('asset_metadata.assetId', '=', asUuid(assetId))
          .where('asset_metadata.key', '=', ASSET_REPLACE_HISTORY_KEY)
          .execute();
      }

      const { assetId: _exifAssetId, ...exifUpdate } = exif;
      await trx
        .insertInto('asset_exif')
        .values({ ...exif, assetId })
        .onConflict((oc) => oc.column('assetId').doUpdateSet(exifUpdate))
        .execute();

      if (audio) {
        const { assetId: _id, ...update } = audio;
        await trx
          .insertInto('asset_audio')
          .values({ ...audio, assetId })
          .onConflict((oc) => oc.column('assetId').doUpdateSet(update))
          .execute();
      } else if (removeMissingStreams) {
        await trx.deleteFrom('asset_audio').where('assetId', '=', assetId).execute();
      }

      if (video) {
        const { assetId: _id, ...update } = video;
        await trx
          .insertInto('asset_video')
          .values({ ...video, assetId })
          .onConflict((oc) => oc.column('assetId').doUpdateSet(update))
          .execute();
      } else if (removeMissingStreams) {
        await trx.deleteFrom('asset_video').where('assetId', '=', assetId).execute();
      }

      if (keyframes) {
        const { assetId: _id, ...update } = keyframes;
        await trx
          .insertInto('asset_keyframe')
          .values({ ...keyframes, assetId })
          .onConflict((oc) => oc.column('assetId').doUpdateSet(update))
          .execute();
      } else if (removeMissingStreams) {
        await trx.deleteFrom('asset_keyframe').where('assetId', '=', assetId).execute();
      }

      const assetUpdate = omitBy(asset, isUndefined);
      if (!isEmpty(assetUpdate)) {
        await trx.updateTable('asset').set(assetUpdate).where('id', '=', asUuid(assetId)).execute();
      }

      for (const { id, ...box } of faces) {
        await trx.updateTable('asset_face').set(box).where('id', '=', id).where('assetId', '=', assetId).execute();
      }

      for (const edit of edits) {
        await trx
          .updateTable('asset_edit')
          .set({ parameters: edit.parameters })
          .where('id', '=', edit.id)
          .where('assetId', '=', assetId)
          .execute();
      }

      return true;
    });
  }

  // fork: filtered-upload classify. Assets the user can see: all own assets (any visibility, trash included) and
  // partner assets shown to them (timeline, not trashed, not vault-protected).
  private classifyScope(scope: { ownerId: string; partnerIds: string[] }) {
    return (eb: ExpressionBuilder<DB, 'asset'>) => {
      const own = eb('asset.ownerId', '=', asUuid(scope.ownerId));
      if (scope.partnerIds.length === 0) {
        return own;
      }
      return eb.or([
        own,
        eb.and([
          eb('asset.ownerId', '=', anyUuid(scope.partnerIds)),
          eb('asset.deletedAt', 'is', null),
          eb('asset.visibility', '=', sql.lit(AssetVisibility.Timeline)),
          vaultAssetPredicate('asset.id'),
        ]),
      ]);
    };
  }

  // fork: filtered-upload classify
  getClassifyCandidates(scope: { ownerId: string; partnerIds: string[] }, ids: string[]) {
    if (ids.length === 0) {
      return Promise.resolve([]);
    }
    return this.db
      .selectFrom('asset')
      .leftJoin('asset_exif', 'asset_exif.assetId', 'asset.id')
      .select([
        'asset.id',
        'asset.ownerId',
        'asset.type',
        'asset.deletedAt',
        'asset.visibility',
        'asset.libraryId',
        'asset.isExternal',
        'asset.originalPath',
        'asset.originalFileName',
        'asset.width',
        'asset.height',
        'asset.duration',
        'asset.livePhotoVideoId',
        'asset_exif.fileSizeInByte',
        'asset_exif.exifImageWidth',
        'asset_exif.exifImageHeight',
        'asset_exif.orientation',
        'asset_exif.livePhotoCID',
      ])
      .select((eb) =>
        eb
          .selectFrom('asset_file')
          .select('asset_file.path')
          .whereRef('asset_file.assetId', '=', 'asset.id')
          .where('asset_file.type', '=', sql.lit(AssetFileType.Preview))
          .where('asset_file.isEdited', '=', false)
          .limit(1)
          .as('previewPath'),
      )
      .select(vaultProtectedAssetPredicate('asset.id').as('isVaultProtected'))
      .where('asset.id', '=', anyUuid(ids))
      .where(this.classifyScope(scope))
      .execute();
  }

  // fork: filtered-upload classify. Own matches first.
  async getClassifyIdsByChecksum(scope: { ownerId: string; partnerIds: string[] }, checksum: Buffer) {
    const rows = await this.db
      .selectFrom('asset')
      .select('asset.id')
      .where('asset.checksum', '=', checksum)
      .where(this.classifyScope(scope))
      .orderBy(sql`asset."ownerId" = ${scope.ownerId}::uuid`, 'desc')
      .limit(10)
      .execute();
    return rows.map(({ id }) => id);
  }

  // fork: filtered-upload. Own assets whose fork:replace-history lists one of these previous checksums
  // (stored base64; older entries hex).
  async getReplacedChecksumMatches(ownerId: string, checksums: Buffer[]) {
    if (checksums.length === 0) {
      return [];
    }
    const encoded = checksums.flatMap((checksum) => [checksum.toString('base64'), checksum.toString('hex')]);
    const rows = await this.db
      .selectFrom('asset_metadata')
      .innerJoin('asset', 'asset.id', 'asset_metadata.assetId')
      .innerJoin(
        sql<{ value: unknown }>`jsonb_array_elements(asset_metadata.value->'replacements')`.as('replacement'),
        (join) => join.onTrue(),
      )
      .select([
        'asset.id as assetId',
        'asset.deletedAt',
        sql<string>`replacement.value->>'previousChecksum'`.as('previousChecksum'),
      ])
      .where('asset_metadata.key', '=', ASSET_REPLACE_HISTORY_KEY)
      .where('asset.ownerId', '=', asUuid(ownerId))
      .where(sql`jsonb_typeof(asset_metadata.value->'replacements')`, '=', 'array')
      .where(sql`replacement.value->>'previousChecksum'`, 'in', encoded)
      .execute();
    return rows.map((row) => ({ ...row, previousChecksum: decodeHistoryChecksum(row.previousChecksum) }));
  }

  // fork: filtered-upload classify. Same capture time (wall clock or instant) within the tolerance.
  async getClassifyIdsByDate(
    scope: { ownerId: string; partnerIds: string[] },
    options: { type: AssetType; localDateTime?: Date; dateTimeOriginal?: Date; toleranceMs: number; limit: number },
  ) {
    const { type, localDateTime, dateTimeOriginal, toleranceMs, limit } = options;
    if (!localDateTime && !dateTimeOriginal) {
      return [];
    }
    const range = (date: Date) => [new Date(date.getTime() - toleranceMs), new Date(date.getTime() + toleranceMs)];
    const rows = await this.db
      .selectFrom('asset')
      .leftJoin('asset_exif', 'asset_exif.assetId', 'asset.id')
      .select('asset.id')
      .where('asset.type', '=', type)
      .where(this.classifyScope(scope))
      .where((eb) =>
        eb.or([
          ...(localDateTime
            ? [eb.between('asset.localDateTime', range(localDateTime)[0], range(localDateTime)[1])]
            : []),
          ...(dateTimeOriginal
            ? [eb.between('asset_exif.dateTimeOriginal', range(dateTimeOriginal)[0], range(dateTimeOriginal)[1])]
            : []),
        ]),
      )
      .limit(limit)
      .execute();
    return rows.map(({ id }) => id);
  }

  // fork: filtered-upload classify. File name starts with the stem (copy/edit suffixes allowed).
  async getClassifyIdsByFileName(
    scope: { ownerId: string; partnerIds: string[] },
    options: { type: AssetType; stem: string; limit: number },
  ) {
    const pattern = options.stem.replaceAll(/[\\%_]/g, String.raw`\$&`) + '%';
    const rows = await this.db
      .selectFrom('asset')
      .select('asset.id')
      .where('asset.type', '=', options.type)
      .where(this.classifyScope(scope))
      .where(sql`f_unaccent(asset."originalFileName")`, 'ilike', sql`f_unaccent(${pattern})`)
      .limit(options.limit)
      .execute();
    return rows.map(({ id }) => id);
  }

  // fork: filtered-upload classify. Thumbhashes of images whose aspect ratio (orientation agnostic) is in range.
  getClassifyThumbhashes(
    scope: { ownerId: string; partnerIds: string[] },
    options: { minRatio: number; maxRatio: number; limit: number },
  ) {
    return this.db
      .selectFrom('asset')
      .select(['asset.id', 'asset.thumbhash', 'asset.width', 'asset.height'])
      .$narrowType<{ thumbhash: NotNull }>()
      .where('asset.type', '=', AssetType.Image)
      .where('asset.thumbhash', 'is not', null)
      .where('asset.width', '>', 0)
      .where('asset.height', '>', 0)
      .where(this.classifyScope(scope))
      .where((eb) =>
        eb.between(
          sql<number>`least(asset.width, asset.height)::float / greatest(asset.width, asset.height)`,
          options.minRatio,
          options.maxRatio,
        ),
      )
      .limit(options.limit)
      .execute();
  }

  // fork: filtered-upload classify. Nearest images by CLIP embedding.
  getClassifyIdsByEmbedding(
    scope: { ownerId: string; partnerIds: string[] },
    options: { embedding: string; maxDistance: number; limit: number },
  ) {
    return this.db.transaction().execute(async (trx) => {
      await sql`set local vchordrq.probes = ${sql.lit(probes[VectorIndex.Clip])}`.execute(trx);
      const rows = await trx
        .selectFrom('asset')
        .innerJoin('smart_search', 'asset.id', 'smart_search.assetId')
        .select(['asset.id', sql<number>`smart_search.embedding <=> ${options.embedding}`.as('distance')])
        .where('asset.type', '=', AssetType.Image)
        .where(this.classifyScope(scope))
        .orderBy('distance')
        .limit(options.limit)
        .execute();
      return rows.filter(({ distance }) => distance <= options.maxDistance);
    });
  }

  // fork: filtered-upload classify. Own stills of a live photo whose motion clip is missing.
  async getClassifyLivePhotoStills(ownerId: string, livePhotoCID: string) {
    const rows = await this.db
      .selectFrom('asset')
      .innerJoin('asset_exif', 'asset_exif.assetId', 'asset.id')
      .select('asset.id')
      .where('asset.ownerId', '=', asUuid(ownerId))
      .where('asset.type', '=', AssetType.Image)
      .where('asset.livePhotoVideoId', 'is', null)
      .where('asset_exif.livePhotoCID', '=', livePhotoCID)
      .orderBy('asset.deletedAt', 'desc')
      .limit(5)
      .execute();
    return rows.map(({ id }) => id);
  }

  // fork: sequence navigation. The asset right before/after `assetId` in the main timeline's order
  // ((localDateTime AT TIME ZONE 'UTC')::date, fileCreatedAt, originalFileName, as getTimeBucket sorts; id breaks
  // full ties so stepping never loops) within the timeline's scope: owners in `userIds`, timeline visibility,
  // not trashed, with exif, stack primaries only (withStacked), vault filter. One row-value query per direction.
  async getSequenceNeighbour({
    assetId,
    userIds,
    direction,
    journal,
  }: {
    assetId: string;
    userIds: string[];
    direction: 'next' | 'previous';
    journal?: JournalFilter; // fork: journal filter
  }): Promise<string | undefined> {
    const sortKey = (alias: string) =>
      sql`((${sql.ref(`${alias}.localDateTime`)} AT TIME ZONE 'UTC')::date, ${sql.ref(`${alias}.fileCreatedAt`)}, ${sql.ref(`${alias}.originalFileName`)}, ${sql.ref(`${alias}.id`)})`;
    const isNext = direction === 'next';
    const order = isNext ? 'asc' : 'desc';
    const row = await this.db
      .selectFrom('asset')
      .$call(vaultAssetFilter('asset.id'))
      .innerJoin('asset_exif', 'asset.id', 'asset_exif.assetId')
      .select('asset.id')
      .where('asset.ownerId', '=', anyUuid(userIds))
      .where('asset.visibility', '=', AssetVisibility.Timeline)
      .where('asset.deletedAt', 'is', null)
      .where((eb) =>
        eb.not(
          eb.exists(
            eb
              .selectFrom('stack')
              .$call(vaultAssetFilter('stack.primaryAssetId'))
              .whereRef('stack.id', '=', 'asset.stackId')
              .whereRef('stack.primaryAssetId', '!=', 'asset.id'),
          ),
        ),
      )
      .$if(!!journal, (qb) => withJournalFilter(qb, journal))
      .where(
        sql<boolean>`${sortKey('asset')} ${sql.raw(isNext ? '>' : '<')} (
          SELECT (current."localDateTime" AT TIME ZONE 'UTC')::date, current."fileCreatedAt", current."originalFileName", current.id
          FROM asset AS current WHERE current.id = ${assetId}
        )`,
      )
      .orderBy(sql`(asset."localDateTime" AT TIME ZONE 'UTC')::date`, order)
      .orderBy('asset.fileCreatedAt', order)
      .orderBy('asset.originalFileName', order)
      .orderBy('asset.id', order)
      .limit(1)
      .executeTakeFirst();
    return row?.id;
  }
}
