// fork: search groups - the all-text query as compiled, without a database
import {
  type CompiledQuery,
  type DatabaseConnection,
  type Driver,
  Kysely,
  PostgresAdapter,
  PostgresIntrospector,
  PostgresQueryCompiler,
  type QueryResult,
} from 'kysely';
import { SearchRepository } from 'src/repositories/search.repository.js';
import { DB } from 'src/schema/index.js';

describe('SearchRepository.searchAllText', () => {
  let queries: CompiledQuery[];
  let sut: SearchRepository;
  let db: Kysely<DB>;

  beforeEach(() => {
    queries = [];
    // the first query unaccents the terms: answer it with the terms unchanged; the search itself returns no rows
    const connection: DatabaseConnection = {
      executeQuery<R>(query: CompiledQuery): Promise<QueryResult<R>> {
        queries.push(query);
        const rows = queries.length === 1 ? [{ terms: query.parameters[0] }] : [];
        return Promise.resolve({ rows: rows as R[] });
      },
      // eslint-disable-next-line require-yield
      async *streamQuery() {
        throw new Error('not used');
      },
    };
    const driver: Driver = {
      init: () => Promise.resolve(),
      acquireConnection: () => Promise.resolve(connection),
      beginTransaction: () => Promise.resolve(),
      commitTransaction: () => Promise.resolve(),
      rollbackTransaction: () => Promise.resolve(),
      releaseConnection: () => Promise.resolve(),
      destroy: () => Promise.resolve(),
    };
    db = new Kysely<DB>({
      dialect: {
        createAdapter: () => new PostgresAdapter(),
        createDriver: () => driver,
        createIntrospector: (kysely) => new PostgresIntrospector(kysely),
        createQueryCompiler: () => new PostgresQueryCompiler(),
      },
    });
    sut = new SearchRepository(db);
  });
  afterEach(async () => db.destroy());

  const search = (partialWords?: boolean) =>
    sut.searchAllText(
      { page: 1, size: 10 },
      { query: [['bump']], viewingUserId: 'user-id', mediaLocation: '/data', userIds: ['user-id'], partialWords },
    );

  it('matches whole words only by default', async () => {
    await search();
    const { sql } = queries[1];
    expect(sql).not.toContain('partial_description');
    expect(sql).not.toMatch(/\bnot \(/);
  });

  it('finds terms inside longer words and leaves out the whole-word matches', async () => {
    await search(true);
    const { sql } = queries[1];
    expect(sql).toContain('from "description_search_text" as "partial_description"');
    // the whole-word predicate appears twice: inside the partial match and negated
    expect(sql).toMatch(/ and not \(/);
    expect(sql.match(/as "all_text_description"/g)).toHaveLength(2);
  });
});
