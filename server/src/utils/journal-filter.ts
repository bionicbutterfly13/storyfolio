// fork: journal filter. One predicate shared by the timeline, search, sequence-neighbour and folder queries.
import { ExpressionBuilder, SelectQueryBuilder, sql } from 'kysely';
import { AuthDto } from 'src/dtos/auth.dto.js';
import { JournalFilter } from 'src/dtos/journal-filter.dto.js';
import { AssetVisibility } from 'src/enum.js';
import { DB } from 'src/schema/index.js';

/** The marker tag value (compared case-insensitively, exact: a nested `Journal/x` tag does not count). */
export const JOURNAL_TAG_VALUE = 'journal';

/**
 * EXISTS: the asset carries its owner's own `Journal` tag.
 *
 * Driven from `tag` (the owner's few marker tags) into `tag_asset`. No vault filter in here on purpose: the subquery
 * only answers yes/no for the outer row's `asset.id`, and every caller's outer query already applies
 * `vaultAssetFilter` to that same asset, so a hidden asset never gets past the outer query either way.
 */
export const isJournalAsset = (eb: ExpressionBuilder<DB, 'asset'>) =>
  eb.exists(
    eb
      .selectFrom('tag')
      .innerJoin('tag_asset', 'tag_asset.tagId', 'tag.id')
      .select(sql.lit(1).as('one'))
      .whereRef('tag.userId', '=', 'asset.ownerId')
      .where(sql`lower(tag.value)`, '=', JOURNAL_TAG_VALUE)
      .whereRef('tag_asset.assetId', '=', 'asset.id'),
  );

// fork: messages toggle. A message item (iMessage day pages, chat screenshots) carries its owner's tag `Messages` or a
// nested `Messages/...` tag (case-insensitive); `MessagesX` does not count.
export const MESSAGES_TAG_VALUE = 'messages';

/** `value` with the LIKE wildcards and the escape character escaped, for `LIKE ... ESCAPE '\'`. */
export const escapeLike = (value: string) => value.replaceAll(/[\\%_]/g, (char) => `\\${char}`);

/** The LIKE pattern of a nested message tag: `messages/` followed by anything. */
export const MESSAGES_TAG_PREFIX_PATTERN = `${escapeLike(MESSAGES_TAG_VALUE)}/%`;

/** Same shape as `isJournalAsset`: EXISTS the owner's own `Messages` or `Messages/...` tag on the asset. */
export const isMessageAsset = (eb: ExpressionBuilder<DB, 'asset'>) =>
  eb.exists(
    eb
      .selectFrom('tag')
      .innerJoin('tag_asset', 'tag_asset.tagId', 'tag.id')
      .select(sql.lit(1).as('one'))
      .whereRef('tag.userId', '=', 'asset.ownerId')
      .where(
        sql<boolean>`(lower(tag.value) = ${MESSAGES_TAG_VALUE} or lower(tag.value) like ${MESSAGES_TAG_PREFIX_PATTERN} escape '\\')`,
      )
      .whereRef('tag_asset.assetId', '=', 'asset.id'),
  );

/**
 * Use as `.$if(!!options.journal, (qb) => withJournalFilter(qb, options.journal))`. `undefined` and 'all' leave the
 * query untouched, so the default request produces exactly the upstream SQL.
 */
export function withJournalFilter<O>(qb: SelectQueryBuilder<DB, 'asset', O>, filter: JournalFilter | undefined) {
  if (filter === JournalFilter.Only) {
    return qb.where((eb) => isJournalAsset(eb));
  }
  if (filter === JournalFilter.Exclude) {
    return qb.where((eb) => eb.not(isJournalAsset(eb)));
  }
  // fork: messages toggle
  if (filter === JournalFilter.AllNoMessages) {
    return qb.where((eb) => eb.not(isMessageAsset(eb)));
  }
  if (filter === JournalFilter.OnlyWithMessages) {
    return qb.where((eb) => eb.or([isJournalAsset(eb), isMessageAsset(eb)]));
  }
  if (filter === JournalFilter.ExcludeNoMessages) {
    return qb.where((eb) => eb.and([eb.not(isJournalAsset(eb)), eb.not(isMessageAsset(eb))]));
  }
  return qb;
}

/**
 * The journal filter a request may use. Shared-link visitors (album/asset shares), the trash and the locked folder are
 * never filtered: there the parameter is ignored and the query is today's.
 */
export const journalFilterFor = (
  auth: AuthDto,
  journal: JournalFilter | undefined,
  scope: { visibility?: AssetVisibility | 'not-locked'; isTrashed?: boolean } = {},
): JournalFilter | undefined => {
  if (!journal || journal === JournalFilter.All) {
    return undefined;
  }
  if (auth.sharedLink || scope.visibility === AssetVisibility.Locked || scope.isTrashed === true) {
    return undefined;
  }
  return journal;
};
