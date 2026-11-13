// fork: messages toggle - the six journal filter values against a real database (timeline, search, viewer arrows).
import { Kysely } from 'kysely';
import { JournalFilter } from 'src/dtos/journal-filter.dto.js';
import { MetadataSearchDto } from 'src/dtos/search.dto.js';
import { AssetOrder, AssetStatus, AssetVisibility } from 'src/enum.js';
import { AccessRepository } from 'src/repositories/access.repository.js';
import { AssetRepository } from 'src/repositories/asset.repository.js';
import { DatabaseRepository } from 'src/repositories/database.repository.js';
import { LoggingRepository } from 'src/repositories/logging.repository.js';
import { PartnerRepository } from 'src/repositories/partner.repository.js';
import { PersonRepository } from 'src/repositories/person.repository.js';
import { SearchRepository } from 'src/repositories/search.repository.js';
import { TagRepository } from 'src/repositories/tag.repository.js';
import { ViewRepository } from 'src/repositories/view-repository.js';
import { DB } from 'src/schema/index.js';
import { SearchService } from 'src/services/search.service.js';
import { SequenceNeighbourService } from 'src/services/sequence-neighbour.service.js';
import { TimelineService } from 'src/services/timeline.service.js';
import { newMediumService } from 'test/medium.factory.js';
import { factory } from 'test/small.factory.js';
import { getKyselyDB } from 'test/utils.js';

let defaultDatabase: Kysely<DB>;

const real = [
  AccessRepository,
  AssetRepository,
  DatabaseRepository,
  PartnerRepository,
  PersonRepository,
  SearchRepository,
  TagRepository,
];
const setupTimeline = () =>
  newMediumService(TimelineService, { database: defaultDatabase, real, mock: [LoggingRepository] });
const setupSequence = () =>
  newMediumService(SequenceNeighbourService, { database: defaultDatabase, real, mock: [LoggingRepository] });
const setupSearch = () =>
  newMediumService(SearchService, { database: defaultDatabase, real, mock: [LoggingRepository] });

beforeAll(async () => {
  defaultDatabase = await getKyselyDB();
});

type Ctx = Pick<ReturnType<typeof setupTimeline>['ctx'], 'newUser' | 'newTag' | 'newAsset' | 'newExif' | 'newTagAsset'>;

const NAMES = [
  'plain',
  'journal',
  'example',
  'messagesRoot',
  'messagesX',
  'otherUsersMessages',
  'journalAndContact',
] as const;
type Name = (typeof NAMES)[number];

/** Which assets each wire value must return (in date order). */
const EXPECTED: Record<JournalFilter | 'none', Name[]> = {
  none: [...NAMES],
  [JournalFilter.All]: [...NAMES],
  [JournalFilter.AllNoMessages]: ['plain', 'journal', 'messagesX', 'otherUsersMessages'],
  [JournalFilter.Only]: ['journal', 'journalAndContact'],
  [JournalFilter.OnlyWithMessages]: ['journal', 'example', 'messagesRoot', 'journalAndContact'],
  [JournalFilter.Exclude]: ['plain', 'example', 'messagesRoot', 'messagesX', 'otherUsersMessages'],
  [JournalFilter.ExcludeNoMessages]: ['plain', 'messagesX', 'otherUsersMessages'],
};
const FILTERS = Object.keys(EXPECTED) as Array<JournalFilter | 'none'>;
const wire = (filter: JournalFilter | 'none') => (filter === 'none' ? undefined : filter);

/**
 * One owner's library, one asset per day (2024-03-01..07), every description contains 'marker':
 * plain (no tag), journal ('Journal'), example ('Messages/Example/2000-2001'), messagesRoot ('MESSAGES', bare and
 * upper-case), messagesX ('MessagesX': NOT a message tag), otherUsersMessages (another user's 'Messages' tag: not the
 * owner's, so not a message), journalAndContact ('Journal' + 'messages/Sample Contact').
 */
const library = async (ctx: Ctx) => {
  const { user } = await ctx.newUser();
  const { user: other } = await ctx.newUser();
  const auth = factory.auth({ user: { id: user.id } });

  const tag = async (userId: string, value: string) => {
    const { result } = await ctx.newTag({ userId, value });
    return result.id;
  };
  const journalTag = await tag(user.id, 'Journal');
  const exampleTag = await tag(user.id, 'Messages/Example/2000-2001');
  const rootTag = await tag(user.id, 'MESSAGES');
  const xTag = await tag(user.id, 'MessagesX');
  const contactTag = await tag(user.id, 'messages/Sample Contact');
  const otherTag = await tag(other.id, 'Messages');

  const assets = {} as Record<Name, string>;
  for (const [index, name] of NAMES.entries()) {
    const date = new Date(`2024-03-0${index + 1}T10:00:00.000Z`);
    const { asset } = await ctx.newAsset({
      ownerId: user.id,
      localDateTime: date,
      fileCreatedAt: date,
      originalFileName: `${name}.jpg`,
      originalPath: `/library/${user.id}/folder/${name}.jpg`,
    });
    await ctx.newExif({ assetId: asset.id, make: 'Canon', description: `${name} marker` });
    assets[name] = asset.id;
  }

  await ctx.newTagAsset({ tagIds: [journalTag], assetIds: [assets.journal, assets.journalAndContact] });
  await ctx.newTagAsset({ tagIds: [exampleTag], assetIds: [assets.example] });
  await ctx.newTagAsset({ tagIds: [rootTag], assetIds: [assets.messagesRoot] });
  await ctx.newTagAsset({ tagIds: [xTag], assetIds: [assets.messagesX] });
  await ctx.newTagAsset({ tagIds: [contactTag], assetIds: [assets.journalAndContact] });
  await ctx.newTagAsset({ tagIds: [otherTag], assetIds: [assets.otherUsersMessages] });

  const idsOf = (names: Name[]) => names.map((name) => assets[name]);
  return { user, auth, assets, idsOf };
};

const ids = (response: { assets: { items: Array<{ id: string }> } }) => response.assets.items.map(({ id }) => id);

describe('messages toggle (journal filter wire values)', { timeout: 120_000 }, () => {
  it('time buckets: counts and contents per wire value', async () => {
    const { sut, ctx } = setupTimeline();
    const lib = await library(ctx);
    for (const filter of FILTERS) {
      const expected = lib.idsOf(EXPECTED[filter]);
      await expect(
        sut.getTimeBuckets(lib.auth, { order: AssetOrder.Asc, journal: wire(filter) }),
        `getTimeBuckets ${filter}`,
      ).resolves.toEqual([{ timeBucket: '2024-03-01', count: expected.length }]);
      const bucket = JSON.parse(
        await sut.getTimeBucket(lib.auth, { order: AssetOrder.Asc, timeBucket: '2024-03-01', journal: wire(filter) }),
      );
      expect(bucket.id, `getTimeBucket ${filter}`).toEqual(expected);
    }
  });

  it('metadata search per wire value', async () => {
    const { sut, ctx } = setupSearch();
    const lib = await library(ctx);
    for (const filter of FILTERS) {
      const dto = {
        description: 'marker',
        size: 250,
        order: AssetOrder.Asc,
        visibility: AssetVisibility.Timeline,
        journal: wire(filter),
      } as MetadataSearchDto;
      expect(ids(await sut.searchMetadata(lib.auth, dto)), `searchMetadata ${filter}`).toEqual(
        lib.idsOf(EXPECTED[filter]),
      );
    }
  });

  it('sequence neighbours (viewer arrows) per wire value', async () => {
    const { sut, ctx } = setupSequence();
    const lib = await library(ctx);
    for (const filter of FILTERS) {
      const set = new Set(EXPECTED[filter]);
      for (const [index, current] of NAMES.entries()) {
        const previous = NAMES.slice(0, index).findLast((name) => set.has(name));
        const next = NAMES.slice(index + 1).find((name) => set.has(name));
        await expect(
          sut.getNeighbours(lib.auth, lib.assets[current], wire(filter)),
          `neighbours of ${current} under ${filter}`,
        ).resolves.toEqual({
          previous: previous && lib.assets[previous],
          next: next && lib.assets[next],
        });
      }
    }
  });

  it('folder listing per wire value', async () => {
    const { ctx } = setupTimeline();
    const lib = await library(ctx);
    const views = new ViewRepository(defaultDatabase);
    for (const filter of FILTERS) {
      const assets = await views.getAssetsByOriginalPath(lib.user.id, `/library/${lib.user.id}/folder`, wire(filter));
      expect(assets.map(({ id }) => id).toSorted(), `folder ${filter}`).toEqual(lib.idsOf(EXPECTED[filter]).toSorted());
    }
  });

  it('the trash is never filtered, whatever the value', async () => {
    const { sut, ctx } = setupTimeline();
    const lib = await library(ctx);
    await defaultDatabase
      .updateTable('asset')
      .set({ deletedAt: new Date('2024-04-01T00:00:00.000Z'), status: AssetStatus.Trashed })
      .where('id', 'in', [lib.assets.example, lib.assets.plain])
      .execute();
    for (const filter of FILTERS) {
      await expect(sut.getTimeBuckets(lib.auth, { isTrashed: true, journal: wire(filter) })).resolves.toEqual([
        { timeBucket: '2024-03-01', count: 2 },
      ]);
    }
  });
});
