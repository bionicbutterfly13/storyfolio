// fork: journal graph - read-only queries over the journal graph tables (entities, the pages that name them,
// relations and their evidence pages). Every row is seen only through pages the viewer may see (visibleAssets).
import { Injectable } from '@nestjs/common';
import { type Expression, type Kysely, type OrderByDirection, sql } from 'kysely';
import { InjectKysely } from 'nestjs-kysely';
import { columns } from 'src/database.js';
import { DummyValue, GenerateSql } from 'src/decorators.js';
import { AssetVisibility } from 'src/enum.js';
import { DB } from 'src/schema/index.js';
import { wholeWordPattern } from 'src/utils/all-text-search.js';
import { searchAssetBuilderLegacy, withDefaultVisibility, withExif as withExifLeft } from 'src/utils/database.js';
import { paginationHelper } from 'src/utils/pagination.js';

export const JOURNAL_GRAPH_ENTITY_TYPES = ['person', 'place', 'event', 'group', 'thing'] as const;
export const JOURNAL_GRAPH_CONNECTION_LIMIT = 200;
export const JOURNAL_GRAPH_SEARCH_ENTITY_LIMIT = 25;

/**
 * Which pages the lists and counts show: the access rule of the all-text search (fork: all text). Without `albumId`,
 * the assets of `userIds` (the viewer and the partners who share their timeline; the viewer alone when not given).
 * With `albumId` (read access checked by the caller), every page in that album, whoever owns it, timeline and
 * archived, as the album grid shows them. Never trashed; locked pages only the viewer's own, and only with an elevated
 * session (`withLocked`).
 */
export type JournalGraphScope = { userId: string; userIds?: string[]; withLocked: boolean; albumId?: string };

export type JournalGraphPageOptions = { page: number; size: number; order?: OrderByDirection; withExif?: boolean };

/** Entities first by type in this order, then by name. Unknown types go last. */
const entityTypeOrder = (type: Expression<string>) =>
  sql<number>`array_position(${sql.val([...JOURNAL_GRAPH_ENTITY_TYPES])}::text[], ${type})`;

/** A page's date: its local date, as the dated search results show it. */
const pageDate = (localDateTime: Expression<unknown>) =>
  sql<string | null>`to_char((${localDateTime} at time zone 'UTC')::date, 'YYYY-MM-DD')`;

@Injectable()
export class JournalGraphRepository {
  constructor(@InjectKysely() private db: Kysely<DB>) {}

  /**
   * The pages the viewer may see, with the asset filter of the all-text search (searchAssetBuilderLegacy: owner,
   * vault, visibility; never trashed). Joined to graph rows, never evaluated for the whole library on its own.
   */
  private visibleAssets(scope: JournalGraphScope) {
    return searchAssetBuilderLegacy(this.db, {
      userIds: scope.albumId ? undefined : (scope.userIds ?? [scope.userId]),
      viewingUserId: scope.userId,
      withDeleted: false,
      albumIds: scope.albumId ? [scope.albumId] : undefined,
      visibility: scope.albumId || scope.withLocked ? undefined : 'not-locked',
    })
      .where('asset.deletedAt', 'is', null)
      .where((eb) =>
        eb.or([eb('asset.visibility', '!=', AssetVisibility.Locked), eb('asset.ownerId', '=', scope.userId)]),
      )
      .$if(!!scope.albumId, withDefaultVisibility);
  }

  private visiblePages(scope: JournalGraphScope) {
    return this.visibleAssets(scope).select(['asset.id', 'asset.localDateTime']).as('page');
  }

  /** Every page that names one of the entities or is evidence for one of their relations (visible or not). */
  private entityPageIds(entityIds: number[]) {
    return this.db
      .selectFrom('journal_graph_mention as mention')
      .select('mention.assetId')
      .where('mention.entityId', 'in', entityIds)
      .union((eb) =>
        eb
          .selectFrom('journal_graph_evidence as evidence')
          .innerJoin('journal_graph_relation as relation', 'relation.id', 'evidence.relationId')
          .select('evidence.assetId')
          .where((eb) => eb.or([eb('relation.srcId', 'in', entityIds), eb('relation.dstId', 'in', entityIds)])),
      );
  }

  /** Every page that names both entities or is evidence for a relation between them (visible or not). */
  private pairPageIds(entityId: number, otherId: number) {
    return this.db
      .selectFrom('journal_graph_mention as mention')
      .innerJoin('journal_graph_mention as other', (join) =>
        join.onRef('other.assetId', '=', 'mention.assetId').on('other.entityId', '=', otherId),
      )
      .select('mention.assetId')
      .where('mention.entityId', '=', entityId)
      .union((eb) =>
        eb
          .selectFrom('journal_graph_evidence as evidence')
          .innerJoin('journal_graph_relation as relation', 'relation.id', 'evidence.relationId')
          .select('evidence.assetId')
          .where((eb) =>
            eb.or([
              eb.and([eb('relation.srcId', '=', entityId), eb('relation.dstId', '=', otherId)]),
              eb.and([eb('relation.srcId', '=', otherId), eb('relation.dstId', '=', entityId)]),
            ]),
          ),
      );
  }

  @GenerateSql()
  async hasEntities(): Promise<boolean> {
    const row = await this.db.selectFrom('journal_graph_entity').select('id').limit(1).executeTakeFirst();
    return !!row;
  }

  /**
   * The entities named on one page and the relations it is evidence for. The caller has checked read access to the
   * page (requireAccess: own, partner, shared album), so the page itself is not filtered; the page counts are over the
   * pages the lists show (scope).
   */
  @GenerateSql({ params: [DummyValue.UUID, { userId: DummyValue.UUID, withLocked: false }] })
  async getAssetGraph(assetId: string, scope: JournalGraphScope) {
    const entitiesQuery = this.db
      .with('page_entity', (db) =>
        db
          .selectFrom('journal_graph_mention as mention')
          .select(['mention.entityId', 'mention.name as nameOnPage', 'mention.unsure'])
          .where('mention.assetId', '=', assetId),
      )
      .with('entity_page', (db) =>
        db
          .selectFrom('journal_graph_mention as mention')
          .select(['mention.entityId', 'mention.assetId'])
          .where('mention.entityId', 'in', db.selectFrom('page_entity').select('page_entity.entityId'))
          .union(
            db
              .selectFrom('journal_graph_evidence as evidence')
              .innerJoin('journal_graph_relation as relation', 'relation.id', 'evidence.relationId')
              .select(['relation.srcId as entityId', 'evidence.assetId'])
              .where('relation.srcId', 'in', db.selectFrom('page_entity').select('page_entity.entityId')),
          )
          .union(
            db
              .selectFrom('journal_graph_evidence as evidence')
              .innerJoin('journal_graph_relation as relation', 'relation.id', 'evidence.relationId')
              .select(['relation.dstId as entityId', 'evidence.assetId'])
              .where('relation.dstId', 'in', db.selectFrom('page_entity').select('page_entity.entityId')),
          ),
      )
      .with('page_count', (db) =>
        db
          .selectFrom('entity_page')
          .innerJoin(this.visiblePages(scope), 'page.id', 'entity_page.assetId')
          .select(['entity_page.entityId', (eb) => eb.fn.countAll<number>().as('pageCount')])
          .groupBy('entity_page.entityId'),
      )
      .selectFrom('page_entity')
      .innerJoin('journal_graph_entity as entity', 'entity.id', 'page_entity.entityId')
      .leftJoin('page_count', 'page_count.entityId', 'page_entity.entityId')
      .select([
        'entity.id',
        'entity.type',
        'entity.name',
        'entity.kind',
        'entity.note',
        'page_entity.nameOnPage',
        'page_entity.unsure',
        sql<number>`coalesce(page_count."pageCount", 0)::int`.as('pageCount'),
      ])
      .orderBy(entityTypeOrder(sql.ref('entity.type')))
      .orderBy('entity.name')
      .orderBy('entity.id');

    const relationsQuery = this.db
      .selectFrom('journal_graph_evidence as evidence')
      .innerJoin('journal_graph_relation as relation', 'relation.id', 'evidence.relationId')
      .innerJoin('journal_graph_entity as src', 'src.id', 'relation.srcId')
      .innerJoin('journal_graph_entity as dst', 'dst.id', 'relation.dstId')
      .select([
        'relation.id',
        'relation.type',
        'relation.start',
        'relation.end',
        'evidence.whenText',
        'evidence.unsure',
        'src.id as srcId',
        'src.type as srcType',
        'src.name as srcName',
        'dst.id as dstId',
        'dst.type as dstType',
        'dst.name as dstName',
      ])
      .where('evidence.assetId', '=', assetId)
      .orderBy(entityTypeOrder(sql.ref('src.type')))
      .orderBy('src.name')
      .orderBy('relation.type')
      .orderBy('dst.name')
      .orderBy('relation.id');

    const [entities, relations] = await Promise.all([entitiesQuery.execute(), relationsQuery.execute()]);
    return { entities, relations };
  }

  /** One entity with its visible page count and first/last page date; undefined when it has no visible page. */
  @GenerateSql({ params: [DummyValue.NUMBER, { userId: DummyValue.UUID, withLocked: false }] })
  async getEntity(id: number, scope: JournalGraphScope) {
    const row = await this.db
      .selectFrom('journal_graph_entity as entity')
      .innerJoin(
        (eb) =>
          eb
            .selectFrom(this.entityPageIds([id]).as('entity_page'))
            .innerJoin(this.visiblePages(scope), 'page.id', 'entity_page.assetId')
            .select([
              sql<number>`count(*)::int`.as('pageCount'),
              pageDate(sql`min(page."localDateTime")`).as('firstDate'),
              pageDate(sql`max(page."localDateTime")`).as('lastDate'),
            ])
            .as('stats'),
        (join) => join.onTrue(),
      )
      .select([
        'entity.id',
        'entity.type',
        'entity.name',
        'entity.kind',
        'entity.note',
        'entity.aliases',
        'stats.pageCount',
        'stats.firstDate',
        'stats.lastDate',
      ])
      .where('entity.id', '=', id)
      .executeTakeFirst();
    return row && row.pageCount > 0 ? row : undefined;
  }

  /**
   * The entities linked to this one by a relation with visible evidence, with the relation types (and whether this
   * entity is the source), and the visible pages that are evidence for relations between the two or name both.
   * Most pages first, then by name.
   */
  @GenerateSql({ params: [DummyValue.NUMBER, { userId: DummyValue.UUID, withLocked: false }] })
  getConnections(id: number, scope: JournalGraphScope, limit = JOURNAL_GRAPH_CONNECTION_LIMIT) {
    return this.db
      .with('relation_page', (db) =>
        db
          .selectFrom('journal_graph_relation as relation')
          .innerJoin('journal_graph_evidence as evidence', 'evidence.relationId', 'relation.id')
          .innerJoin(this.visiblePages(scope), 'page.id', 'evidence.assetId')
          .select([
            sql<number>`case when relation."srcId" = ${id} then relation."dstId" else relation."srcId" end`.as(
              'otherId',
            ),
            'relation.type',
            sql<boolean>`relation."srcId" = ${id}`.as('outgoing'),
            'evidence.assetId',
            'page.localDateTime',
          ])
          .where((eb) => eb.or([eb('relation.srcId', '=', id), eb('relation.dstId', '=', id)]))
          .whereRef('relation.srcId', '!=', 'relation.dstId'),
      )
      .with('connection_page', (db) =>
        db
          .selectFrom('relation_page')
          .select(['relation_page.otherId', 'relation_page.assetId', 'relation_page.localDateTime'])
          .union(
            db
              .selectFrom('journal_graph_mention as mention')
              .innerJoin('journal_graph_mention as other', (join) =>
                join.onRef('other.assetId', '=', 'mention.assetId').onRef('other.entityId', '!=', 'mention.entityId'),
              )
              .innerJoin(this.visiblePages(scope), 'page.id', 'mention.assetId')
              .select(['other.entityId as otherId', 'mention.assetId', 'page.localDateTime'])
              .where('mention.entityId', '=', id)
              .where('other.entityId', 'in', db.selectFrom('relation_page').select('relation_page.otherId')),
          ),
      )
      .with('connection_type', (db) =>
        db
          .selectFrom(
            db
              .selectFrom('relation_page')
              .select(['relation_page.otherId', 'relation_page.type', 'relation_page.outgoing'])
              .distinct()
              .as('relation_type'),
          )
          .select([
            sql<number>`relation_type."otherId"`.as('otherId'),
            sql<
              Array<{ type: string; outgoing: boolean }>
            >`jsonb_agg(jsonb_build_object('type', relation_type.type, 'outgoing', relation_type.outgoing))`.as(
              'types',
            ),
          ])
          .groupBy(sql`relation_type."otherId"`),
      )
      .with('connection', (db) =>
        db
          .selectFrom('connection_page')
          .select([
            'connection_page.otherId',
            sql<number>`count(*)::int`.as('pageCount'),
            pageDate(sql`min(connection_page."localDateTime")`).as('firstDate'),
            pageDate(sql`max(connection_page."localDateTime")`).as('lastDate'),
          ])
          .groupBy('connection_page.otherId'),
      )
      .selectFrom('connection')
      .innerJoin('journal_graph_entity as entity', 'entity.id', 'connection.otherId')
      .innerJoin('connection_type', 'connection_type.otherId', 'connection.otherId')
      .select([
        'entity.id',
        'entity.type',
        'entity.name',
        'entity.kind',
        'connection.pageCount',
        'connection.firstDate',
        'connection.lastDate',
        'connection_type.types',
      ])
      .orderBy('connection.pageCount', 'desc')
      .orderBy('entity.name')
      .orderBy('entity.id')
      .limit(limit)
      .execute();
  }

  /**
   * The visible pages that name the entity or are evidence for one of its relations, by page date; with
   * `withEntityId`, only the pages that name both or are evidence for a relation between the two.
   */
  @GenerateSql({
    params: [DummyValue.NUMBER, { userId: DummyValue.UUID, withLocked: false }, { page: 1, size: 100 }, undefined],
  })
  getEntityPages(id: number, scope: JournalGraphScope, pagination: JournalGraphPageOptions, withEntityId?: number) {
    const pageIds = withEntityId === undefined ? this.entityPageIds([id]) : this.pairPageIds(id, withEntityId);
    return this.pageList(pageIds, scope, pagination);
  }

  /**
   * The entities a query names, among those with a visible page: the query equals the name or an alias, or occurs in
   * one as whole words (the word rules of the all-text search, wholeWordPattern), case- and accent-insensitively.
   * Most pages first, then by name.
   */
  @GenerateSql({ params: [DummyValue.STRING, { userId: DummyValue.UUID, withLocked: false }] })
  async findEntities(query: string, scope: JournalGraphScope, limit = JOURNAL_GRAPH_SEARCH_ENTITY_LIMIT) {
    const { rows } = await sql<{ query: string }>`select f_unaccent(${query}) as query`.execute(this.db);
    const unaccented = rows[0].query.trim();
    if (!unaccented) {
      return [];
    }
    // a query of punctuation only ("(", ".*") names an entity only by equal to its name, never as a part of it
    const asWords = /[\p{L}\p{N}]/u.test(unaccented);
    const names = (name: Expression<string>) =>
      asWords
        ? sql<boolean>`(lower(f_unaccent(${name})) = lower(${unaccented}) or f_unaccent(${name}) ~* ${wholeWordPattern(unaccented)})`
        : sql<boolean>`lower(f_unaccent(${name})) = lower(${unaccented})`;

    return this.db
      .selectFrom('journal_graph_entity as entity')
      .innerJoinLateral(
        (eb) =>
          eb
            .selectFrom(
              eb
                .selectFrom('journal_graph_mention as mention')
                .select('mention.assetId')
                .whereRef('mention.entityId', '=', 'entity.id')
                .union((eb) =>
                  eb
                    .selectFrom('journal_graph_evidence as evidence')
                    .innerJoin('journal_graph_relation as relation', 'relation.id', 'evidence.relationId')
                    .select('evidence.assetId')
                    .where(sql<boolean>`(relation."srcId" = entity.id or relation."dstId" = entity.id)`),
                )
                .as('entity_page'),
            )
            .innerJoin(this.visiblePages(scope), 'page.id', 'entity_page.assetId')
            .select(sql<number>`count(*)::int`.as('pageCount'))
            .as('stats'),
        (join) => join.onTrue(),
      )
      .select(['entity.id', 'entity.type', 'entity.name', 'entity.kind', 'entity.note', 'stats.pageCount'])
      .where((eb) =>
        eb.or([
          names(sql.ref('entity.name')),
          sql<boolean>`exists (select from unnest(${sql.ref('entity.aliases')}) as alias(name) where ${names(sql.ref('alias.name'))})`,
        ]),
      )
      .where('stats.pageCount', '>', 0)
      .orderBy('stats.pageCount', 'desc')
      .orderBy('entity.name')
      .orderBy('entity.id')
      .limit(limit)
      .execute();
  }

  /** The visible pages that name any of the entities or are evidence for one of their relations, by page date. */
  @GenerateSql({
    params: [[DummyValue.NUMBER], { userId: DummyValue.UUID, withLocked: false }, { page: 1, size: 100 }],
  })
  async searchPages(entityIds: number[], scope: JournalGraphScope, pagination: JournalGraphPageOptions) {
    if (entityIds.length === 0) {
      return { items: [], hasNextPage: false, total: 0 };
    }
    return this.pageList(this.entityPageIds(entityIds), scope, pagination);
  }

  private async pageList(
    pageIds: ReturnType<JournalGraphRepository['entityPageIds']>,
    scope: JournalGraphScope,
    { page, size, order = 'asc', withExif }: JournalGraphPageOptions,
  ) {
    const filtered = <Q extends ReturnType<JournalGraphRepository['visibleAssets']>>(qb: Q) =>
      qb.where('asset.id', 'in', pageIds) as Q;

    const [items, count] = await Promise.all([
      // a left join: a page without an exif row is still listed (and counted in the total)
      this.visibleAssets(scope)
        .$call(filtered)
        .$if(!!withExif, withExifLeft)
        .select(columns.searchAsset)
        .orderBy('asset.localDateTime', order)
        .orderBy('asset.id', order)
        .limit(size + 1)
        .offset((page - 1) * size)
        .execute(),
      this.visibleAssets(scope)
        .$call(filtered)
        .select(sql<number>`count(*)::int`.as('total'))
        .executeTakeFirst(),
    ]);
    return { ...paginationHelper(items, size), total: count?.total ?? 0 };
  }
}
