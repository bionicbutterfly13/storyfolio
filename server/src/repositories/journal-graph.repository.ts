// fork: journal graph - read-only queries over the journal graph tables (entities, the pages that name them,
// relations and their evidence pages). Every row is seen only through pages the viewer may see (visibleAssets), and
// every mention and evidence row passes the vault filter of its page (vaultAssetFilter), as the rest of the fork does.
// The entity rows hold no page text (their name is a placeholder): what an entity is called is computed per viewer
// from the names written on the pages that viewer may see (entityLabels).
import { Injectable } from '@nestjs/common';
import { type Expression, type Kysely, type OrderByDirection, type Transaction, sql } from 'kysely';
import { InjectKysely } from 'nestjs-kysely';
import { columns } from 'src/database.js';
import { DummyValue, GenerateSql } from 'src/decorators.js';
import { AssetVisibility } from 'src/enum.js';
import { DB } from 'src/schema/index.js';
import { wholeWordPattern } from 'src/utils/all-text-search.js';
import { searchAssetBuilderLegacy, withDefaultVisibility, withExif as withExifLeft } from 'src/utils/database.js';
import { paginationHelper } from 'src/utils/pagination.js';
import { vaultAlbumPredicate, vaultAssetFilter } from 'src/utils/vault-access.js';

export const JOURNAL_GRAPH_ENTITY_TYPES = ['person', 'place', 'event', 'group', 'thing'] as const;
export const JOURNAL_GRAPH_CONNECTION_LIMIT = 200;
export const JOURNAL_GRAPH_SEARCH_ENTITY_LIMIT = 25;
export const JOURNAL_GRAPH_ALIAS_LIMIT = 30;
/** Written names that are only a pronoun: never a display name or alias while another name exists, never matched. */
export const JOURNAL_GRAPH_PRONOUNS = [
  'he',
  'she',
  'him',
  'her',
  'his',
  'hers',
  'they',
  'them',
  'their',
  'we',
  'us',
  'it',
  'i',
  'me',
  'you',
];

/**
 * Which pages the lists and counts show: the access rule of the all-text search (fork: all text). Without `albumId`,
 * the assets of `userIds` (the viewer and the partners who share their timeline; the viewer alone when not given).
 * With `albumId` (read access checked by the caller), every page in that album, whoever owns it, timeline and
 * archived, as the album grid shows them. Never trashed; locked pages only the viewer's own, and only with an elevated
 * session (`withLocked`).
 */
// `withLocked` comes only from hasElevatedSession, in the same snapshot.
export type JournalGraphScope = { userId: string; userIds?: string[]; withLocked: boolean; albumId?: string };

export type JournalGraphPageOptions = { page: number; size: number; order?: OrderByDirection; withExif?: boolean };

export type JournalGraphLabel = { name: string; aliases: string[]; kind: string | null };

const isPronoun = (name: string) => JOURNAL_GRAPH_PRONOUNS.includes(name.trim().toLowerCase());

/** By alphabet, case-insensitive (then by exact text, so the order is stable). */
const compareText = (a: string, b: string) => {
  const x = a.toLowerCase();
  const y = b.toLowerCase();
  if (x !== y) {
    return x < y ? -1 : 1;
  }
  return a === b ? 0 : a < b ? -1 : 1;
};

const typeRank = (type: string) => {
  const index = (JOURNAL_GRAPH_ENTITY_TYPES as readonly string[]).indexOf(type);
  return index === -1 ? JOURNAL_GRAPH_ENTITY_TYPES.length : index;
};

type Named = { id: number; name: string };

/** Entities by type (person, place, event, group, thing, then others), then by name. */
const byTypeAndName = (a: Named & { type: string }, b: Named & { type: string }) =>
  typeRank(a.type) - typeRank(b.type) || compareText(a.name, b.name) || a.id - b.id;

/** Most pages first, then by name. */
const byPagesAndName = (a: Named & { pageCount: number }, b: Named & { pageCount: number }) =>
  b.pageCount - a.pageCount || compareText(a.name, b.name) || a.id - b.id;

/**
 * What an entity is called for a viewer, from the names written on the pages the viewer may see (with their counts):
 * the most frequent one (ties by alphabet, case-insensitive), and the others as aliases, most frequent first (at most
 * 30). A name that is only a pronoun counts only when no other name is written.
 */
export const labelFromNames = (
  names: Array<{ name: string; count: number }>,
): Omit<JournalGraphLabel, 'kind'> | undefined => {
  const proper = names.filter(({ name }) => !isPronoun(name));
  const ranked = (proper.length > 0 ? proper : names).toSorted(
    (a, b) => b.count - a.count || compareText(a.name, b.name),
  );
  if (ranked.length === 0) {
    return undefined;
  }
  const [first, ...rest] = ranked;
  return { name: first.name, aliases: rest.slice(0, JOURNAL_GRAPH_ALIAS_LIMIT).map(({ name }) => name) };
};

/** An entity's kind for a viewer: the most frequent kind read on the visible pages (ties by alphabet), or none. */
export const kindFromMentions = (kinds: Array<{ kind: string | null; count: number }>): string | null => {
  const [first] = kinds
    .filter((entry): entry is { kind: string; count: number } => entry.kind !== null)
    .toSorted((a, b) => b.count - a.count || compareText(a.kind, b.kind));
  return first?.kind ?? null;
};

/** The one name the server keeps from an entity row: a fixed sentinel, not page text (the journal's author). */
export const JOURNAL_GRAPH_AUTHOR = 'the author';

/**
 * What an entity is called when the viewer sees no name written for it (it is reached only through relation
 * evidence): never the row's text, which is not trusted, but its id; the author keeps its fixed name.
 */
export const placeholderName = (id: number, rowName: string) =>
  rowName === JOURNAL_GRAPH_AUTHOR ? JOURNAL_GRAPH_AUTHOR : `entity ${id}`;

/** A page's date: its local date, as the dated search results show it. */
const pageDate = (localDateTime: Expression<unknown>) =>
  sql<string | null>`to_char((${localDateTime} at time zone 'UTC')::date, 'YYYY-MM-DD')`;

/**
 * Every journal graph query of one request, on one read-only REPEATABLE READ snapshot: the access lookups (partners,
 * album membership, the page the asset endpoint shows) and the graph and label queries all see the same data, so a
 * change in the middle of a request (a page archived, a partner revoked, an album member removed) never lets the tail
 * of the request use the old access. Made only by JournalGraphRepository.read, on its transaction.
 */
export class JournalGraphReader {
  constructor(private db: Transaction<DB>) {}

  /**
   * Whether the request's session is PIN-elevated now, read from the session row in this snapshot (as the vault grant
   * reads vaultExpiresAt, vaultGrantPredicate), never from the elevation cached at authentication: a session relocked
   * since then has no locked access. No session (API key, shared link): never elevated.
   */
  @GenerateSql({ params: [DummyValue.UUID, DummyValue.UUID] })
  async hasElevatedSession(userId: string, sessionId?: string): Promise<boolean> {
    if (!sessionId) {
      return false;
    }
    const { rows } = await sql<{ elevated: boolean }>`
      select exists (
        select 1 from public.session vs
        where vs.id = ${sessionId}::uuid and vs."userId" = ${userId}::uuid
          and (vs."expiresAt" is null or vs."expiresAt" > clock_timestamp())
          and vs."pinExpiresAt" > clock_timestamp()
      ) as elevated
    `.execute(this.db);
    return rows[0]?.elevated;
  }

  /** The users whose timeline the viewer sees: as getMyPartnerIds with timelineEnabled, read in this snapshot. */
  @GenerateSql({ params: [DummyValue.UUID] })
  async timelinePartnerIds(userId: string): Promise<string[]> {
    const rows = await this.db
      .selectFrom('partner')
      .innerJoin('user as sharedBy', (join) =>
        join.onRef('sharedBy.id', '=', 'partner.sharedById').on('sharedBy.deletedAt', 'is', null),
      )
      .innerJoin('user as sharedWith', (join) =>
        join.onRef('sharedWith.id', '=', 'partner.sharedWithId').on('sharedWith.deletedAt', 'is', null),
      )
      .select('partner.sharedById')
      .where('partner.sharedWithId', '=', userId)
      .where('partner.inTimeline', '=', true)
      .orderBy('partner.sharedById')
      .execute();
    return rows.map(({ sharedById }) => sharedById);
  }

  /**
   * The pages the viewer may see, with the asset filter of the all-text search (searchAssetBuilderLegacy: owner,
   * vault, visibility; never trashed). Joined to graph rows, never evaluated for the whole library on its own.
   */
  private visibleAssets(scope: JournalGraphScope) {
    return (
      searchAssetBuilderLegacy(this.db, {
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
        // a partner shares their timeline only: as the partner access check, timeline (and hidden) pages, never archived
        .$if(!scope.albumId, (qb) =>
          qb.where((eb) =>
            eb.or([
              eb('asset.ownerId', '=', scope.userId),
              eb('asset.visibility', 'in', [sql.lit(AssetVisibility.Timeline), sql.lit(AssetVisibility.Hidden)]),
            ]),
          ),
        )
        .$if(!!scope.albumId, withDefaultVisibility)
        // album read access, checked again in this snapshot: the viewer is still a member of a live album
        .$if(!!scope.albumId, (qb) =>
          qb.where(
            sql<boolean>`exists (
              select 1 from album
              join album_user on album_user."albumId" = album.id and album_user."userId" = ${scope.userId}::uuid
              where album.id = ${scope.albumId!}::uuid and album."deletedAt" is null and ${vaultAlbumPredicate('album.id')}
            )`,
          ),
        )
    );
  }

  private visiblePages(scope: JournalGraphScope) {
    return this.visibleAssets(scope).select(['asset.id', 'asset.localDateTime']).as('page');
  }

  /** Every page that names one of the entities or is evidence for one of their relations (visible or not). */
  private entityPageIds(entityIds: number[]) {
    return this.db
      .selectFrom('journal_graph_mention as mention')
      .$call(vaultAssetFilter('mention.assetId'))
      .select('mention.assetId')
      .where(sql<boolean>`mention."entityId" = any(${sql.val(entityIds)}::int[])`)
      .union((eb) =>
        eb
          .selectFrom('journal_graph_evidence as evidence')
          .$call(vaultAssetFilter('evidence.assetId'))
          .innerJoin('journal_graph_relation as relation', 'relation.id', 'evidence.relationId')
          .select('evidence.assetId')
          .where(
            sql<boolean>`(relation."srcId" = any(${sql.val(entityIds)}::int[]) or relation."dstId" = any(${sql.val(entityIds)}::int[]))`,
          ),
      );
  }

  /** Every page that names both entities or is evidence for a relation between them (visible or not). */
  private pairPageIds(entityId: number, otherId: number) {
    return this.db
      .selectFrom('journal_graph_mention as mention')
      .$call(vaultAssetFilter('mention.assetId'))
      .innerJoin('journal_graph_mention as other', (join) =>
        join.onRef('other.assetId', '=', 'mention.assetId').on('other.entityId', '=', otherId),
      )
      .select('mention.assetId')
      .where('mention.entityId', '=', entityId)
      .union((eb) =>
        eb
          .selectFrom('journal_graph_evidence as evidence')
          .$call(vaultAssetFilter('evidence.assetId'))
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

  /**
   * The one page the asset endpoint shows, checked again inside the graph query (the access check ran before it, and
   * also admits trashed pages and locked pages in albums): never trashed; a locked page only the caller's own, with an
   * elevated session; and reachable the way asset read access grants it, checked now: the caller's own page, a
   * partner's timeline or hidden page (the partner access check), or a page in an album the caller belongs to (the
   * album access check).
   */
  private shownPage(assetId: string, scope: JournalGraphScope) {
    return sql<boolean>`exists (
      select 1 from asset shown
      where shown.id = ${assetId}::uuid
        and shown."deletedAt" is null
        and (shown.visibility <> ${AssetVisibility.Locked} or (${scope.withLocked} and shown."ownerId" = ${scope.userId}::uuid))
        and (
          shown."ownerId" = ${scope.userId}::uuid
          or (
            shown.visibility in (${AssetVisibility.Timeline}, ${AssetVisibility.Hidden})
            and exists (
              select 1 from partner
              join "user" shared_by on shared_by.id = partner."sharedById" and shared_by."deletedAt" is null
              where partner."sharedById" = shown."ownerId" and partner."sharedWithId" = ${scope.userId}::uuid
            )
          )
          or exists (
            select 1 from album_asset
            join album on album.id = album_asset."albumId" and album."deletedAt" is null
            join album_user on album_user."albumId" = album.id and album_user."userId" = ${scope.userId}::uuid
            where album_asset."assetId" = shown.id and ${vaultAlbumPredicate('album.id')}
          )
        )
    )`;
  }

  /**
   * The one place that names entities, used by every endpoint: for all entities of the set at once, the names written
   * on the pages the viewer may see (and on `pageAssetId`, a page the caller has checked read access to), counted in
   * one query; labelFromNames picks the display name and the aliases, kindFromMentions the kind. An entity with no
   * visible written name has no label: it is called by placeholderName and has no kind.
   */
  @GenerateSql({ params: [[DummyValue.NUMBER], { userId: DummyValue.UUID, withLocked: false }] })
  async entityLabels(entityIds: number[], scope: JournalGraphScope, pageAssetId?: string) {
    const labels = new Map<number, JournalGraphLabel>();
    if (entityIds.length === 0) {
      return labels;
    }
    const rows = await this.db
      .selectFrom('journal_graph_mention as mention')
      .$call(vaultAssetFilter('mention.assetId'))
      .leftJoin(this.visiblePages(scope), 'page.id', 'mention.assetId')
      .select(['mention.entityId', 'mention.name', 'mention.kind', sql<number>`count(*)::int`.as('count')])
      // one array parameter, whatever the number of entities
      .where(sql<boolean>`"mention"."entityId" = any(${sql.val([...new Set(entityIds)])}::int[])`)
      .where((eb) =>
        pageAssetId
          ? eb.or([eb('page.id', 'is not', null), eb('mention.assetId', '=', pageAssetId)])
          : eb('page.id', 'is not', null),
      )
      .groupBy(['mention.entityId', 'mention.name', 'mention.kind'])
      .execute();

    const names = new Map<number, Map<string, number>>();
    const kinds = new Map<number, Map<string | null, number>>();
    const add = <K>(totals: Map<number, Map<K, number>>, entityId: number, key: K, count: number) => {
      const entity = totals.get(entityId) ?? new Map<K, number>();
      entity.set(key, (entity.get(key) ?? 0) + count);
      totals.set(entityId, entity);
    };
    for (const { entityId, name, kind, count } of rows) {
      add(names, entityId, name, count);
      add(kinds, entityId, kind, count);
    }
    for (const [entityId, entityNames] of names) {
      const label = labelFromNames([...entityNames].map(([name, count]) => ({ name, count })));
      if (!label) {
        continue;
      }
      const kind = kindFromMentions([...(kinds.get(entityId) ?? [])].map(([kind, count]) => ({ kind, count })));
      labels.set(entityId, { ...label, kind });
    }
    return labels;
  }

  /** Whether any page the viewer may see names an entity or is evidence for a relation. */
  @GenerateSql({ params: [{ userId: DummyValue.UUID, withLocked: false }] })
  async hasVisibleGraph(scope: JournalGraphScope): Promise<boolean> {
    const mention = await this.db
      .selectFrom('journal_graph_mention as mention')
      .$call(vaultAssetFilter('mention.assetId'))
      .innerJoin(this.visiblePages(scope), 'page.id', 'mention.assetId')
      .select('mention.entityId')
      .limit(1)
      .executeTakeFirst();
    if (mention) {
      return true;
    }
    const evidence = await this.db
      .selectFrom('journal_graph_evidence as evidence')
      .$call(vaultAssetFilter('evidence.assetId'))
      .innerJoin(this.visiblePages(scope), 'page.id', 'evidence.assetId')
      .select('evidence.relationId')
      .limit(1)
      .executeTakeFirst();
    return !!evidence;
  }

  /**
   * The entities named on one page and the relations it is evidence for. The caller has checked read access to the
   * page (requireAccess: own, partner, shared album), so the page itself is not filtered (beyond the vault); the page
   * counts are over the pages the lists show (scope), and the names over those pages and this one.
   */
  @GenerateSql({ params: [DummyValue.UUID, { userId: DummyValue.UUID, withLocked: false }] })
  async getAssetGraph(assetId: string, scope: JournalGraphScope) {
    const entitiesQuery = this.db
      .with('page_entity', (db) =>
        db
          .selectFrom('journal_graph_mention as mention')
          .$call(vaultAssetFilter('mention.assetId'))
          .select(['mention.entityId', 'mention.name as nameOnPage', 'mention.unsure'])
          .where('mention.assetId', '=', assetId)
          .where(this.shownPage(assetId, scope)),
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
          // visibleAssets carries the vault filter of the page behind each of these mention and evidence rows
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
        'page_entity.nameOnPage',
        'page_entity.unsure',
        sql<number>`coalesce(page_count."pageCount", 0)::int`.as('pageCount'),
      ]);

    const relationsQuery = this.db
      .selectFrom('journal_graph_evidence as evidence')
      .$call(vaultAssetFilter('evidence.assetId'))
      .innerJoin('journal_graph_relation as relation', 'relation.id', 'evidence.relationId')
      .innerJoin('journal_graph_entity as src', 'src.id', 'relation.srcId')
      .innerJoin('journal_graph_entity as dst', 'dst.id', 'relation.dstId')
      .where(this.shownPage(assetId, scope))
      .select([
        'relation.id',
        'relation.type',
        // In the loader's store start and end are part of a relation's identity: every evidence page of a relation
        // stated those dates, so showing them with one visible evidence page reveals nothing from another page.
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
      .where('evidence.assetId', '=', assetId);

    const [entityRows, relationRows] = await Promise.all([entitiesQuery.execute(), relationsQuery.execute()]);
    const labels = await this.entityLabels(
      [...entityRows.map(({ id }) => id), ...relationRows.flatMap(({ srcId, dstId }) => [srcId, dstId])],
      scope,
      assetId,
    );
    const nameOf = (id: number, rowName: string) => labels.get(id)?.name ?? placeholderName(id, rowName);

    const entities = entityRows
      .map((row) => ({
        ...row,
        name: nameOf(row.id, row.name),
        kind: labels.get(row.id)?.kind ?? null,
        note: null,
      }))
      .toSorted(byTypeAndName);
    const relations = relationRows
      .map((row) => ({ ...row, srcName: nameOf(row.srcId, row.srcName), dstName: nameOf(row.dstId, row.dstName) }))
      .toSorted(
        (a, b) =>
          typeRank(a.srcType) - typeRank(b.srcType) ||
          compareText(a.srcName, b.srcName) ||
          compareText(a.type, b.type) ||
          compareText(a.dstName, b.dstName) ||
          a.id - b.id,
      );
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
      .select(['entity.id', 'entity.type', 'entity.name', 'stats.pageCount', 'stats.firstDate', 'stats.lastDate'])
      .where('entity.id', '=', id)
      .executeTakeFirst();
    if (!row || row.pageCount === 0) {
      return;
    }
    const labels = await this.entityLabels([id], scope);
    const label = labels.get(id);
    return {
      ...row,
      name: label?.name ?? placeholderName(row.id, row.name),
      kind: label?.kind ?? null,
      aliases: label?.aliases ?? [],
      note: null,
    };
  }

  /**
   * The entities linked to this one by a relation with visible evidence, with the relation types (and whether this
   * entity is the source), and the visible pages that are evidence for relations between the two or name both.
   * Most pages first, then by name (as the viewer sees it, so the list is named before it is cut to `limit`).
   */
  @GenerateSql({ params: [DummyValue.NUMBER, { userId: DummyValue.UUID, withLocked: false }] })
  async getConnections(id: number, scope: JournalGraphScope, limit = JOURNAL_GRAPH_CONNECTION_LIMIT) {
    const rows = await this.db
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
        'connection.pageCount',
        'connection.firstDate',
        'connection.lastDate',
        'connection_type.types',
      ])
      // cut in the database: most pages first; at the cut, equal counts go by entity id (names are per viewer)
      .orderBy('connection.pageCount', 'desc')
      .orderBy('entity.id', 'asc')
      .limit(limit)
      .execute();

    const labels = await this.entityLabels(
      rows.map(({ id }) => id),
      scope,
    );
    return rows
      .map((row) => ({
        ...row,
        name: labels.get(row.id)?.name ?? placeholderName(row.id, row.name),
        kind: labels.get(row.id)?.kind ?? null,
      }))
      .toSorted(byPagesAndName);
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
   * The entities a query names: the query equals a name written on a page the viewer may see, or occurs in one as
   * whole words (the word rules of the all-text search, wholeWordPattern), case- and accent-insensitively. A one-letter
   * query names only an entity written as that letter standing alone ("J", or the initial with its dot, "J."), never
   * a longer name that holds the letter as a word. Never the entity row, never a written name that is only a pronoun.
   * Most pages first, then by name.
   */
  @GenerateSql({ params: [DummyValue.STRING, { userId: DummyValue.UUID, withLocked: false }] })
  async findEntities(query: string, scope: JournalGraphScope, limit = JOURNAL_GRAPH_SEARCH_ENTITY_LIMIT) {
    const { rows } = await sql<{ query: string }>`select f_unaccent(${query}) as query`.execute(this.db);
    const unaccented = rows[0].query.trim();
    // a query of punctuation only ("(", ".*") names an entity only by equal to its name, never as a part of it
    const asWords = /[\p{L}\p{N}]/u.test(unaccented);
    const oneLetter = [...unaccented].length < 2;
    // one character is a query only when it is a letter: never a digit, never punctuation
    if (oneLetter && !/\p{L}/u.test(unaccented)) {
      return [];
    }
    const names = (name: Expression<string>) => {
      if (oneLetter) {
        // the letter standing alone, with or without the dot of an initial
        return sql<boolean>`lower(btrim(f_unaccent(${name}))) in (lower(${unaccented}), lower(${unaccented}) || '.')`;
      }
      return asWords
        ? sql<boolean>`(lower(f_unaccent(${name})) = lower(${unaccented}) or f_unaccent(${name}) ~* ${wholeWordPattern(unaccented)})`
        : sql<boolean>`lower(f_unaccent(${name})) = lower(${unaccented})`;
    };

    const matched = await this.db
      .selectFrom('journal_graph_entity as entity')
      .innerJoinLateral(
        (eb) =>
          eb
            .selectFrom(
              eb
                .selectFrom('journal_graph_mention as mention')
                .$call(vaultAssetFilter('mention.assetId'))
                .select('mention.assetId')
                .whereRef('mention.entityId', '=', 'entity.id')
                .union((eb) =>
                  eb
                    .selectFrom('journal_graph_evidence as evidence')
                    .$call(vaultAssetFilter('evidence.assetId'))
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
      .select(['entity.id', 'entity.type', 'entity.name', 'stats.pageCount'])
      .where(
        'entity.id',
        'in',
        this.db
          .selectFrom('journal_graph_mention as mention')
          .$call(vaultAssetFilter('mention.assetId'))
          .innerJoin(this.visiblePages(scope), 'page.id', 'mention.assetId')
          .select('mention.entityId')
          .where(names(sql.ref('mention.name')))
          .where(sql<boolean>`lower(btrim(mention.name)) <> all(${sql.val(JOURNAL_GRAPH_PRONOUNS)}::text[])`),
      )
      // cut in the database: most pages first; at the cut, equal counts go by entity id (names are per viewer)
      .orderBy('stats.pageCount', 'desc')
      .orderBy('entity.id', 'asc')
      .limit(limit)
      .execute();

    const labels = await this.entityLabels(
      matched.map(({ id }) => id),
      scope,
    );
    return matched
      .map((row) => ({
        ...row,
        name: labels.get(row.id)?.name ?? placeholderName(row.id, row.name),
        kind: labels.get(row.id)?.kind ?? null,
        note: null,
      }))
      .toSorted(byPagesAndName);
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
    pageIds: ReturnType<JournalGraphReader['entityPageIds']>,
    scope: JournalGraphScope,
    { page, size, order = 'asc', withExif }: JournalGraphPageOptions,
  ) {
    const filtered = <Q extends ReturnType<JournalGraphReader['visibleAssets']>>(qb: Q) =>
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

@Injectable()
export class JournalGraphRepository {
  constructor(@InjectKysely() private db: Kysely<DB>) {}

  /** The only way to query the journal graph: one read-only REPEATABLE READ transaction per request. */
  read<T>(request: (graph: JournalGraphReader) => Promise<T>): Promise<T> {
    return this.db
      .transaction()
      .setIsolationLevel('repeatable read')
      .execute(async (trx) => {
        await sql`set transaction read only`.execute(trx);
        return request(new JournalGraphReader(trx));
      });
  }
}
