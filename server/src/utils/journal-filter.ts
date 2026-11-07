// fork: journal filter. One predicate shared by the timeline, search, sequence-neighbour and folder queries.
import { ExpressionBuilder, SelectQueryBuilder, sql } from 'kysely';
import { JournalFilter } from 'src/dtos/journal-filter.dto.js';
import { DB } from 'src/schema/index.js';
import { vaultAssetFilter } from 'src/utils/vault-access.js';

/** The marker tag value (compared case-insensitively, exact: a nested `Journal/x` tag does not count). */
export const JOURNAL_TAG_VALUE = 'journal';

/** EXISTS: the asset carries its owner's own `Journal` tag. */
export const isJournalAsset = (eb: ExpressionBuilder<DB, 'asset'>) =>
  eb.exists(
    eb
      .selectFrom('tag_asset')
      .innerJoin('tag', 'tag.id', 'tag_asset.tagId')
      .$call(vaultAssetFilter('tag_asset.assetId'))
      .select(sql.lit(1).as('one'))
      .whereRef('tag_asset.assetId', '=', 'asset.id')
      .whereRef('tag.userId', '=', 'asset.ownerId')
      .where(sql`lower(tag.value)`, '=', JOURNAL_TAG_VALUE),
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
  return qb;
}
