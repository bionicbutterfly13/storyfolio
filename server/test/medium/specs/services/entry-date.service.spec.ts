// fork: entry dates
import { Kysely } from 'kysely';
import { AllTextSearchDto } from 'src/dtos/all-text-search.dto.js';
import { EntryDateSearchDto } from 'src/dtos/entry-date.dto.js';
import { AssetVisibility } from 'src/enum.js';
import { AccessRepository } from 'src/repositories/access.repository.js';
import { AlbumRepository } from 'src/repositories/album.repository.js';
import { AssetRepository } from 'src/repositories/asset.repository.js';
import { DatabaseRepository } from 'src/repositories/database.repository.js';
import { LoggingRepository } from 'src/repositories/logging.repository.js';
import { PartnerRepository } from 'src/repositories/partner.repository.js';
import { PersonRepository } from 'src/repositories/person.repository.js';
import { SearchRepository } from 'src/repositories/search.repository.js';
import { TagRepository } from 'src/repositories/tag.repository.js';
import { DB } from 'src/schema/index.js';
import { AllTextSearchService } from 'src/services/all-text-search.service.js';
import { EntryDateService } from 'src/services/entry-date.service.js';
import { newMediumService } from 'test/medium.factory.js';
import { factory } from 'test/small.factory.js';
import { getKyselyDB } from 'test/utils.js';

let defaultDatabase: Kysely<DB>;

const real = [
  AccessRepository,
  AlbumRepository,
  AssetRepository,
  DatabaseRepository,
  PartnerRepository,
  PersonRepository,
  SearchRepository,
  TagRepository,
];

beforeAll(async () => {
  defaultDatabase = await getKyselyDB();
});

// Page dated 1995-07-27; the July 28 entry starts halfway down; a sentence mentions August 2; a to-do item 11/4.
const MID_PAGE = [
  'sample text line one',
  'sample text line two',
  '',
  'July 28, 1995 7 a.m. Friday',
  'sample entry about the tulip test.',
  'To do',
  '11/4 sample task',
  'The sample is on August 2, 1995 at noon.',
].join('\n');

const fixture = async () => {
  const { sut, ctx } = newMediumService(EntryDateService, {
    database: defaultDatabase,
    real,
    mock: [LoggingRepository],
  });
  const { sut: allText } = newMediumService(AllTextSearchService, {
    database: defaultDatabase,
    real,
    mock: [LoggingRepository],
  });
  const { user } = await ctx.newUser();
  const auth = factory.auth({ user: { id: user.id } });
  const page = async (localDateTime: string, description: string) => {
    const { asset } = await ctx.newAsset({
      ownerId: user.id,
      originalPath: `/upload/${user.id}/p.jpg`,
      localDateTime: new Date(`${localDateTime}T12:00:00.000Z`),
      fileCreatedAt: new Date(`${localDateTime}T12:00:00.000Z`),
    });
    await ctx.newExif({ assetId: asset.id, description });
    return asset;
  };
  const midPage = await page('1995-07-27', MID_PAGE);
  // a page whose own date is July 28 (other year), no header
  const ownDate = await page('2003-07-28', 'Plain page, no dates at all.');
  // a page that only MENTIONS July 28 in a sentence
  const mention = await page('1995-07-10', 'Sample note\nThe sample is planned for July 28, 1995 at noon.');
  // a page carrying an interim tag 1995-06-16 (no header for it)
  const tagged = await page('1995-06-14', 'Notes from the week.');
  const { tag } = await ctx.newTag({ userId: user.id, value: '1995-06-16' });
  await ctx.newTagAsset({ tagIds: [tag.id], assetIds: [tagged.id] });
  // a spelled header without a year: "June 16th" on a 1996-06-15 page
  const noYear = await page('1996-06-15', 'Saturday\nsample text.\nSunday, June 16th\nsample entry.');
  return { sut, allText, ctx, auth, midPage, ownDate, mention, tagged, noYear };
};

const search = (dto: Partial<EntryDateSearchDto>) =>
  ({ size: 250, includeMentions: false, ...dto }) as EntryDateSearchDto;

describe(EntryDateService.name, () => {
  it('dry run counts but writes nothing; apply writes; second apply changes nothing', async () => {
    const { sut, ctx, midPage, mention, tagged, noYear, ownDate } = await fixture();
    const assetIds = [midPage.id, mention.id, tagged.id, noYear.id, ownDate.id];

    const dry = await sut.sync({ assetIds, dryRun: true });
    expect(dry).toMatchObject({ dryRun: true, assets: 5, changedAssets: 4, tags: 1 });
    const none = await ctx.database
      .selectFrom('asset_entry_date')
      .selectAll()
      .where('assetId', 'in', assetIds)
      .execute();
    expect(none).toEqual([]);

    const applied = await sut.sync({ assetIds, dryRun: false });
    expect(applied).toMatchObject({ dryRun: false, assets: 5, changedAssets: 4 });

    const again = await sut.sync({ assetIds, dryRun: false });
    expect(again.changedAssets).toBe(0);
  });

  it('a mid-page header is found under its own date, marked midPage', async () => {
    const { sut, auth, midPage, ownDate, mention } = await fixture();
    await sut.sync({ assetIds: [midPage.id, ownDate.id, mention.id], dryRun: false });

    const { items } = await sut.search(auth, search({ date: '1995-07-28' }));
    expect(items.map((i) => [i.asset.id, i.entryDate, i.source, i.line, i.midPage])).toEqual([
      [midPage.id, '1995-07-28', 'header', 4, true],
    ]);
  });

  it('month+day across years: own-date page (not mid-page) and mid-page entry; mention excluded by default', async () => {
    const { sut, auth, midPage, ownDate, mention } = await fixture();
    await sut.sync({ assetIds: [midPage.id, ownDate.id, mention.id], dryRun: false });

    const { items } = await sut.search(auth, search({ month: 7, day: 28 }));
    expect(items.map((i) => [i.asset.id, i.midPage, i.source])).toEqual([
      [midPage.id, true, 'header'],
      [ownDate.id, false, 'page'],
    ]);

    const withMentions = await sut.search(auth, search({ month: 7, day: 28, includeMentions: true }));
    expect(withMentions.items.map((i) => i.asset.id)).toContain(mention.id);
  });

  it('spelled header without a year and interim tags both count', async () => {
    const { sut, auth, tagged, noYear } = await fixture();
    await sut.sync({ assetIds: [tagged.id, noYear.id], dryRun: false });

    const { items } = await sut.search(auth, search({ month: 6, day: 16 }));
    expect(items.map((i) => [i.asset.id, i.entryDate, i.source, i.midPage])).toEqual([
      [tagged.id, '1995-06-16', 'tag', true],
      [noYear.id, '1996-06-16', 'header', true],
    ]);
  });

  it('free-text query: "June 16" and "6/16" parse to month+day; a non-date query returns nothing', async () => {
    const { sut, auth, tagged, noYear } = await fixture();
    await sut.sync({ assetIds: [tagged.id, noYear.id], dryRun: false });

    for (const query of ['June 16', '6/16', 'june 16th']) {
      const result = await sut.search(auth, search({ query }));
      expect(
        result.items.map((i) => i.asset.id),
        query,
      ).toEqual([tagged.id, noYear.id]);
      expect(result, query).toMatchObject({ month: 6, day: 16 });
      expect(result.year, query).toBeUndefined();
    }
    expect((await sut.search(auth, search({ query: '6/16/96' }))).items.map((i) => i.asset.id)).toEqual([noYear.id]);
    expect(await sut.search(auth, search({ query: 'tulip' }))).toEqual({ items: [] });
  });

  it('another user cannot see the pages', async () => {
    const { sut, ctx, midPage } = await fixture();
    await sut.sync({ assetIds: [midPage.id], dryRun: false });
    const { user: other } = await ctx.newUser();
    const { items } = await sut.search(factory.auth({ user: { id: other.id } }), search({ date: '1995-07-28' }));
    expect(items).toEqual([]);
  });
});

describe('all-text search with a date query', () => {
  const dto = (query: string) => ({ query, size: 250, visibility: AssetVisibility.Timeline }) as AllTextSearchDto;
  const ids = (r: { assets: { items: Array<{ id: string }> } }) => r.assets.items.map(({ id }) => id);

  it('"June 16" and "6/16" return pages with that entry date', async () => {
    const { sut, allText, auth, tagged, noYear, midPage } = await fixture();
    await sut.sync({ assetIds: [tagged.id, noYear.id, midPage.id], dryRun: false });

    for (const query of ['June 16', '6/16', 'june 16th']) {
      const found = ids(await allText.search(auth, dto(query)));
      expect(found, query).toEqual(expect.arrayContaining([tagged.id, noYear.id]));
      expect(found, query).not.toContain(midPage.id);
    }
  });

  it('"July 28" finds the mid-page entry; a non-date query does not use entry dates', async () => {
    const { sut, allText, auth, midPage, mention } = await fixture();
    await sut.sync({ assetIds: [midPage.id, mention.id], dryRun: false });

    expect(ids(await allText.search(auth, dto('7/28/95')))).toContain(midPage.id);
    // the mention page has no "7/28" text and only a mention row: not returned
    expect(ids(await allText.search(auth, dto('7/28/95')))).not.toContain(mention.id);
    expect(ids(await allText.search(auth, dto('tulip')))).toEqual([midPage.id]);
  });
});
