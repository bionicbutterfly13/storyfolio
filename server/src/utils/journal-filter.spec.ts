// fork: messages toggle - SQL shape of the journal / message predicates and which filter values a request keeps.
import { DummyDriver, Kysely, PostgresAdapter, PostgresIntrospector, PostgresQueryCompiler } from 'kysely';
import { JournalFilter } from 'src/dtos/journal-filter.dto.js';
import { AssetVisibility } from 'src/enum.js';
import { DB } from 'src/schema/index.js';
import {
  MESSAGES_TAG_PREFIX_PATTERN,
  escapeLike,
  isMessageAsset,
  journalFilterFor,
  withJournalFilter,
} from 'src/utils/journal-filter.js';
import { authStub } from 'test/fixtures/auth.stub.js';

const db = new Kysely<DB>({
  dialect: {
    createAdapter: () => new PostgresAdapter(),
    createDriver: () => new DummyDriver(),
    createIntrospector: (kysely) => new PostgresIntrospector(kysely),
    createQueryCompiler: () => new PostgresQueryCompiler(),
  },
});

const base = () => db.selectFrom('asset').select('asset.id');
const compile = (filter?: JournalFilter) => withJournalFilter(base(), filter).compile();

const JOURNAL_EXISTS =
  'exists (select 1 as "one" from "tag" inner join "tag_asset" on "tag_asset"."tagId" = "tag"."id" where "tag"."userId" = "asset"."ownerId" and lower(tag.value) = $1 and "tag_asset"."assetId" = "asset"."id")';
const messageExists = (a: number, b: number) =>
  String.raw`exists (select 1 as "one" from "tag" inner join "tag_asset" on "tag_asset"."tagId" = "tag"."id" where "tag"."userId" = "asset"."ownerId" and (lower(tag.value) = $${a} or lower(tag.value) like $${b} escape '\') and "tag_asset"."assetId" = "asset"."id")`;
const SELECT = 'select "asset"."id" from "asset"';

describe('journal filter predicates', () => {
  it('escapeLike escapes LIKE wildcards and the escape character', () => {
    expect(escapeLike(String.raw`a%b_c\d`)).toBe(String.raw`a\%b\_c\\d`);
    expect(MESSAGES_TAG_PREFIX_PATTERN).toBe('messages/%');
  });

  it('isMessageAsset: owner tag, exact `messages` or `messages/` prefix, case-insensitive', () => {
    const { sql, parameters } = base()
      .where((eb) => isMessageAsset(eb))
      .compile();
    expect(sql).toBe(`${SELECT} where ${messageExists(1, 2)}`);
    expect(parameters).toEqual(['messages', 'messages/%']);
  });

  it('CRITICAL: undefined and all leave the query untouched', () => {
    expect(compile().sql).toBe(SELECT);
    expect(compile(JournalFilter.All).sql).toBe(SELECT);
    expect(compile(JournalFilter.All).parameters).toEqual([]);
  });

  it("CRITICAL: 'only' is exactly the old journal predicate (no message clause)", () => {
    const { sql, parameters } = compile(JournalFilter.Only);
    expect(sql).toBe(`${SELECT} where ${JOURNAL_EXISTS}`);
    expect(parameters).toEqual(['journal']);
  });

  it("'exclude' is exactly the old NOT journal predicate", () => {
    const { sql, parameters } = compile(JournalFilter.Exclude);
    expect(sql).toBe(`${SELECT} where not ${JOURNAL_EXISTS}`);
    expect(parameters).toEqual(['journal']);
  });

  it("'all-no-messages' = NOT message", () => {
    const { sql, parameters } = compile(JournalFilter.AllNoMessages);
    expect(sql).toBe(`${SELECT} where not ${messageExists(1, 2)}`);
    expect(parameters).toEqual(['messages', 'messages/%']);
  });

  it("'only-with-messages' = journal OR message", () => {
    const { sql, parameters } = compile(JournalFilter.OnlyWithMessages);
    expect(sql).toBe(`${SELECT} where (${JOURNAL_EXISTS} or ${messageExists(2, 3)})`);
    expect(parameters).toEqual(['journal', 'messages', 'messages/%']);
  });

  it("'exclude-no-messages' = NOT journal AND NOT message", () => {
    const { sql, parameters } = compile(JournalFilter.ExcludeNoMessages);
    expect(sql).toBe(`${SELECT} where (not ${JOURNAL_EXISTS} and not ${messageExists(2, 3)})`);
    expect(parameters).toEqual(['journal', 'messages', 'messages/%']);
  });
});

describe(journalFilterFor.name, () => {
  const values = Object.values(JournalFilter).filter((value) => value !== JournalFilter.All);

  it('only all/undefined mean no filter; every other value passes through', () => {
    expect(journalFilterFor(authStub.admin, undefined)).toBeUndefined();
    expect(journalFilterFor(authStub.admin, JournalFilter.All)).toBeUndefined();
    for (const value of values) {
      expect(journalFilterFor(authStub.admin, value)).toBe(value);
    }
  });

  it('drops every value for shared links, the trash and the locked folder', () => {
    for (const value of values) {
      expect(journalFilterFor(authStub.adminSharedLink, value)).toBeUndefined();
      expect(journalFilterFor(authStub.admin, value, { isTrashed: true })).toBeUndefined();
      expect(journalFilterFor(authStub.admin, value, { visibility: AssetVisibility.Locked })).toBeUndefined();
    }
  });
});
