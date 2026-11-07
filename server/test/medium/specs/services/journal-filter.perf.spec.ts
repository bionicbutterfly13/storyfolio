// fork: journal filter - timing / EXPLAIN ANALYZE of the journal predicate on ~4k assets (synthetic, throwaway DB).
// Writes the plans and timings to $JOURNAL_FILTER_PERF_OUT (if set) so they can be reported; asserts a generous
// ceiling so a pathological plan (e.g. a per-row scan of every tag) fails loudly.
import { CompiledQuery, Kysely, sql } from 'kysely';
import { appendFileSync } from 'node:fs';
import { JournalFilter } from 'src/dtos/journal-filter.dto.js';
import { AssetOrder } from 'src/enum.js';
import { AccessRepository } from 'src/repositories/access.repository.js';
import { AssetRepository } from 'src/repositories/asset.repository.js';
import { DatabaseRepository } from 'src/repositories/database.repository.js';
import { LoggingRepository } from 'src/repositories/logging.repository.js';
import { PartnerRepository } from 'src/repositories/partner.repository.js';
import { TagRepository } from 'src/repositories/tag.repository.js';
import { DB } from 'src/schema/index.js';
import { TimelineService } from 'src/services/timeline.service.js';
import { withJournalFilter } from 'src/utils/journal-filter.js';
import { mediumFactory, newMediumService } from 'test/medium.factory.js';
import { factory } from 'test/small.factory.js';
import { getKyselyDB } from 'test/utils.js';

let db: Kysely<DB>;
const ASSETS = 4000;
const out = process.env.JOURNAL_FILTER_PERF_OUT;
const log = (line: string) => out && appendFileSync(out, `${line}\n`);

beforeAll(async () => {
  db = await getKyselyDB();
});

describe('journal filter performance', { timeout: 300_000 }, () => {
  it(`filters ${ASSETS} assets quickly (only / exclude)`, async () => {
    const { sut, ctx } = newMediumService(TimelineService, {
      database: db,
      real: [AccessRepository, AssetRepository, DatabaseRepository, PartnerRepository, TagRepository],
      mock: [LoggingRepository],
    });
    const { user } = await ctx.newUser();
    const auth = factory.auth({ user: { id: user.id } });
    // other tags of the user, so the tag table is not trivially tiny
    for (const value of ['Journal', 'journal', 'Travel', 'Family', 'Work', 'Journal/old']) {
      await ctx.newTag({ userId: user.id, value });
    }
    const tags = await db.selectFrom('tag').select(['id', 'value']).where('userId', '=', user.id).execute();
    const journalTag = tags.find(({ value }) => value === 'Journal')!;
    const travelTag = tags.find(({ value }) => value === 'Travel')!;

    const rows = Array.from({ length: ASSETS }, (_, i) => {
      const date = new Date(Date.UTC(2015 + (i % 10), i % 12, 1 + (i % 28), 10));
      return mediumFactory.assetInsert({ ownerId: user.id, localDateTime: date, fileCreatedAt: date });
    });
    for (let i = 0; i < rows.length; i += 500) {
      const chunk = rows.slice(i, i + 500);
      await db.insertInto('asset').values(chunk).execute();
      await db
        .insertInto('asset_exif')
        .values(chunk.map(({ id }) => ({ assetId: id!, make: 'Canon' })))
        .execute();
    }
    const journals = rows.filter((_, i) => i % 3 === 0).map(({ id }) => id!);
    const travel = rows.filter((_, i) => i % 5 === 0).map(({ id }) => id!);
    await db
      .insertInto('tag_asset')
      .values([
        ...journals.map((assetId) => ({ assetId, tagId: journalTag.id })),
        ...travel.map((assetId) => ({ assetId, tagId: travelTag.id })),
      ])
      .execute();
    await sql`analyze`.execute(db);

    const count = async (journal?: JournalFilter) => {
      const buckets = await sut.getTimeBuckets(auth, { order: AssetOrder.Asc, journal });
      return buckets.reduce((sum, { count }) => sum + count, 0);
    };
    expect(await count()).toBe(ASSETS);
    expect(await count(JournalFilter.Only)).toBe(journals.length);
    expect(await count(JournalFilter.Exclude)).toBe(ASSETS - journals.length);

    log(`journal filter perf: ${ASSETS} assets, ${journals.length} journal pages, ${tags.length} tags`);
    for (const journal of [undefined, JournalFilter.Only, JournalFilter.Exclude]) {
      const times: number[] = [];
      for (let run = 0; run < 5; run++) {
        const start = performance.now();
        await sut.getTimeBuckets(auth, { order: AssetOrder.Asc, journal });
        times.push(performance.now() - start);
      }
      const best = Math.min(...times);
      log(
        `getTimeBuckets journal=${journal ?? 'all'}: best ${best.toFixed(1)} ms of 5 (${times.map((t) => t.toFixed(1)).join(', ')})`,
      );
      expect(best).toBeLessThan(2000);

      const compiled = db
        .selectFrom('asset')
        .select((eb) => eb.fn.countAll<number>().as('count'))
        .where('asset.ownerId', '=', user.id)
        .where('asset.deletedAt', 'is', null)
        .$if(!!journal, (qb) => withJournalFilter(qb, journal))
        .compile();
      const plan = await db.executeQuery<{ 'QUERY PLAN': string }>(
        CompiledQuery.raw(`EXPLAIN (ANALYZE, BUFFERS OFF) ${compiled.sql}`, [...compiled.parameters]),
      );
      log(
        `EXPLAIN ANALYZE count journal=${journal ?? 'all'}:\n${plan.rows.map((row) => row['QUERY PLAN']).join('\n')}\n`,
      );
    }
  });
});
