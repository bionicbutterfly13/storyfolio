// fork: journal filter (All / Journals only / Photos only)
import { Kysely } from 'kysely';
import { AllTextSearchDto } from 'src/dtos/all-text-search.dto.js';
import { JournalFilter } from 'src/dtos/journal-filter.dto.js';
import { MetadataSearchDto } from 'src/dtos/search.dto.js';
import { AssetOrder, AssetVisibility } from 'src/enum.js';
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
import { AllTextSearchService } from 'src/services/all-text-search.service.js';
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
const setupAllText = () =>
  newMediumService(AllTextSearchService, { database: defaultDatabase, real, mock: [LoggingRepository] });
const setupSearch = () =>
  newMediumService(SearchService, { database: defaultDatabase, real, mock: [LoggingRepository] });

beforeAll(async () => {
  defaultDatabase = await getKyselyDB();
});

type Ctx = Pick<ReturnType<typeof setupTimeline>['ctx'], 'newUser' | 'newTag' | 'newAsset' | 'newExif' | 'newTagAsset'>;

/**
 * One user's library, in date order: photo1, journal1 ('Journal'), photo2 (tagged 'Journal' by ANOTHER user),
 * journal2 ('JOURNAL', case-insensitive), photo3 (nested 'Journal/old', not the marker), journal3.
 * Every asset's description contains 'marker' so text searches can find all of them.
 */
const library = async (ctx: Ctx) => {
  const { user } = await ctx.newUser();
  const { user: other } = await ctx.newUser();
  const auth = factory.auth({ user: { id: user.id } });

  const { result: journalTag } = await ctx.newTag({ userId: user.id, value: 'Journal' });
  const { result: upperTag } = await ctx.newTag({ userId: user.id, value: 'JOURNAL' });
  const { result: nestedTag } = await ctx.newTag({ userId: user.id, value: 'Journal/old' });
  const { result: otherUsersTag } = await ctx.newTag({ userId: other.id, value: 'Journal' });

  const add = async (name: string, day: number) => {
    const date = new Date(`2024-03-${String(day).padStart(2, '0')}T10:00:00.000Z`);
    const { asset } = await ctx.newAsset({
      ownerId: user.id,
      localDateTime: date,
      fileCreatedAt: date,
      originalFileName: `${name}.jpg`,
      originalPath: `/library/${user.id}/folder/${name}.jpg`,
    });
    await ctx.newExif({ assetId: asset.id, make: 'Canon', description: `${name} marker` });
    return asset;
  };

  const photo1 = await add('photo1', 1);
  const journal1 = await add('journal1', 2);
  const photo2 = await add('photo2', 3);
  const journal2 = await add('journal2', 4);
  const photo3 = await add('photo3', 5);
  const journal3 = await add('journal3', 6);

  await ctx.newTagAsset({ tagIds: [journalTag.id], assetIds: [journal1.id, journal3.id] });
  await ctx.newTagAsset({ tagIds: [upperTag.id], assetIds: [journal2.id] });
  await ctx.newTagAsset({ tagIds: [nestedTag.id], assetIds: [photo3.id] });
  await ctx.newTagAsset({ tagIds: [otherUsersTag.id], assetIds: [photo2.id] });

  return {
    user,
    auth,
    photo1,
    journal1,
    photo2,
    journal2,
    photo3,
    journal3,
    all: [photo1, journal1, photo2, journal2, photo3, journal3].map(({ id }) => id),
    journals: [journal1, journal2, journal3].map(({ id }) => id),
    photos: [photo1, photo2, photo3].map(({ id }) => id),
  };
};

const ids = (response: { assets: { items: Array<{ id: string }> } }) => response.assets.items.map(({ id }) => id);

describe('journal filter', { timeout: 120_000 }, () => {
  describe(TimelineService.name, () => {
    it('counts and lists only journals, only photos, or everything', async () => {
      const { sut, ctx } = setupTimeline();
      const lib = await library(ctx);
      const options = { order: AssetOrder.Asc };

      await expect(sut.getTimeBuckets(lib.auth, options)).resolves.toEqual([{ timeBucket: '2024-03-01', count: 6 }]);
      await expect(sut.getTimeBuckets(lib.auth, { ...options, journal: JournalFilter.All })).resolves.toEqual([
        { timeBucket: '2024-03-01', count: 6 },
      ]);
      await expect(sut.getTimeBuckets(lib.auth, { ...options, journal: JournalFilter.Only })).resolves.toEqual([
        { timeBucket: '2024-03-01', count: 3 },
      ]);
      await expect(sut.getTimeBuckets(lib.auth, { ...options, journal: JournalFilter.Exclude })).resolves.toEqual([
        { timeBucket: '2024-03-01', count: 3 },
      ]);

      const bucket = async (journal?: JournalFilter) =>
        JSON.parse(await sut.getTimeBucket(lib.auth, { ...options, timeBucket: '2024-03-01', journal })).id;
      await expect(bucket()).resolves.toEqual(lib.all);
      await expect(bucket(JournalFilter.All)).resolves.toEqual(lib.all);
      await expect(bucket(JournalFilter.Only)).resolves.toEqual(lib.journals);
      await expect(bucket(JournalFilter.Exclude)).resolves.toEqual(lib.photos);
    });

    it('drops empty months under the filter', async () => {
      const { sut, ctx } = setupTimeline();
      const lib = await library(ctx);
      const date = new Date('2023-07-15T10:00:00.000Z');
      const { asset } = await ctx.newAsset({ ownerId: lib.user.id, localDateTime: date, fileCreatedAt: date });
      await ctx.newExif({ assetId: asset.id, make: 'Canon' });

      await expect(sut.getTimeBuckets(lib.auth, { journal: JournalFilter.Only })).resolves.toEqual([
        { timeBucket: '2024-03-01', count: 3 },
      ]);
      await expect(sut.getTimeBuckets(lib.auth, { journal: JournalFilter.Exclude })).resolves.toEqual([
        { timeBucket: '2024-03-01', count: 3 },
        { timeBucket: '2023-07-01', count: 1 },
      ]);
    });
  });

  describe(SequenceNeighbourService.name, () => {
    it('steps to the next journal page (or photo) by date under the filter', async () => {
      const { sut, ctx } = setupSequence();
      const lib = await library(ctx);

      await expect(sut.getNeighbours(lib.auth, lib.journal1.id)).resolves.toEqual({
        previous: lib.photo1.id,
        next: lib.photo2.id,
      });
      await expect(sut.getNeighbours(lib.auth, lib.journal1.id, JournalFilter.All)).resolves.toEqual({
        previous: lib.photo1.id,
        next: lib.photo2.id,
      });
      await expect(sut.getNeighbours(lib.auth, lib.journal1.id, JournalFilter.Only)).resolves.toEqual({
        previous: undefined,
        next: lib.journal2.id,
      });
      await expect(sut.getNeighbours(lib.auth, lib.journal2.id, JournalFilter.Only)).resolves.toEqual({
        previous: lib.journal1.id,
        next: lib.journal3.id,
      });
      // a filtered-out current asset still gets the nearest neighbours of the filtered sequence
      await expect(sut.getNeighbours(lib.auth, lib.photo2.id, JournalFilter.Only)).resolves.toEqual({
        previous: lib.journal1.id,
        next: lib.journal2.id,
      });
      await expect(sut.getNeighbours(lib.auth, lib.photo2.id, JournalFilter.Exclude)).resolves.toEqual({
        previous: lib.photo1.id,
        next: lib.photo3.id,
      });
    });
  });

  describe(AllTextSearchService.name, () => {
    it('respects the filter', async () => {
      const { sut, ctx } = setupAllText();
      const lib = await library(ctx);
      const dto = (journal?: JournalFilter) =>
        ({ query: 'marker', size: 250, visibility: AssetVisibility.Timeline, journal }) as AllTextSearchDto;

      expect(ids(await sut.search(lib.auth, dto()))).toEqual(lib.all);
      expect(ids(await sut.search(lib.auth, dto(JournalFilter.All)))).toEqual(lib.all);
      expect(ids(await sut.search(lib.auth, dto(JournalFilter.Only)))).toEqual(lib.journals);
      expect(ids(await sut.search(lib.auth, dto(JournalFilter.Exclude)))).toEqual(lib.photos);
    });
  });

  describe(SearchService.name, () => {
    it('metadata search respects the filter', async () => {
      const { sut, ctx } = setupSearch();
      const lib = await library(ctx);
      const dto = (journal?: JournalFilter) =>
        ({
          description: 'marker',
          size: 250,
          order: AssetOrder.Asc,
          visibility: AssetVisibility.Timeline,
          journal,
        }) as MetadataSearchDto;

      expect(ids(await sut.searchMetadata(lib.auth, dto()))).toEqual(lib.all);
      expect(ids(await sut.searchMetadata(lib.auth, dto(JournalFilter.Only)))).toEqual(lib.journals);
      expect(ids(await sut.searchMetadata(lib.auth, dto(JournalFilter.Exclude)))).toEqual(lib.photos);
    });
  });

  describe(ViewRepository.name, () => {
    it('folder listing respects the filter', async () => {
      const { ctx } = setupTimeline();
      const lib = await library(ctx);
      const views = new ViewRepository(defaultDatabase);
      const path = `/library/${lib.user.id}/folder`;
      const folder = async (journal?: JournalFilter) => {
        const assets = await views.getAssetsByOriginalPath(lib.user.id, path, journal);
        return assets.map(({ id }) => id).toSorted();
      };

      await expect(folder()).resolves.toEqual(lib.all.toSorted());
      await expect(folder(JournalFilter.Only)).resolves.toEqual(lib.journals.toSorted());
      await expect(folder(JournalFilter.Exclude)).resolves.toEqual(lib.photos.toSorted());
    });
  });
});
