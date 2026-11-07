// fork: all text
import { Kysely, sql } from 'kysely';
import { appendFileSync } from 'node:fs';
import { AllTextSearchDto } from 'src/dtos/all-text-search.dto.js';
import { AssetOrder, AssetVisibility } from 'src/enum.js';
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
import { mediumFactory, newMediumService } from 'test/medium.factory.js';
import { factory } from 'test/small.factory.js';
import { getKyselyDB } from 'test/utils.js';

let defaultDatabase: Kysely<DB>;

const setup = (db?: Kysely<DB>) =>
  newMediumService(AllTextSearchService, {
    database: db || defaultDatabase,
    real: [
      AccessRepository,
      AlbumRepository,
      AssetRepository,
      DatabaseRepository,
      PartnerRepository,
      PersonRepository,
      SearchRepository,
      TagRepository,
    ],
    mock: [LoggingRepository],
  });

// What the web client sends: visibility timeline, default page size.
const dto = (query: string, extra: Partial<AllTextSearchDto> = {}) =>
  ({ query, size: 250, visibility: AssetVisibility.Timeline, ...extra }) as AllTextSearchDto;

const ids = (response: { assets: { items: Array<{ id: string }> } }) => response.assets.items.map(({ id }) => id);

beforeAll(async () => {
  defaultDatabase = await getKyselyDB();
});

const fixture = async () => {
  const { sut, ctx } = setup();
  const { user } = await ctx.newUser();
  const auth = factory.auth({ user: { id: user.id } });
  const newAsset = async (dto: Parameters<typeof ctx.newAsset>[0] = {}) => {
    const { asset } = await ctx.newAsset({ ownerId: user.id, originalPath: `/upload/${user.id}/x.jpg`, ...dto });
    return asset;
  };
  // a distractor that matches nothing, so "found" never means "everything returned"
  const distractor = await newAsset({ originalFileName: 'IMG_0001.jpg' });
  await ctx.newExif({ assetId: distractor.id, description: 'nothing relevant here', city: 'Nowhere' });
  return { sut, ctx, user, auth, newAsset, distractor };
};

const journal = async () => {
  const base = await fixture();
  const { ctx, newAsset } = base;
  const make = async (description: string, extra: Parameters<typeof newAsset>[0] = {}) => {
    const asset = await newAsset(extra);
    await ctx.newExif({ assetId: asset.id, description });
    return asset;
  };
  return {
    ...base,
    dotted: await make('A report from the U.N. on Sunday'),
    dottedNoTrailing: await make('U.N report again'),
    plain: await make('UN report in May 1995'),
    special: await make('a special day, he spoke softly'),
    maybe: await make('maybe the mayor will come'),
    delta: await make('delta in a letter'),
    file: await make('nothing', { originalFileName: 'UN_notes.jpg' }),
  };
};

describe(AllTextSearchService.name, { timeout: 120_000 }, () => {
  it('finds a word only in the description', async () => {
    const { sut, ctx, auth, newAsset } = await fixture();
    const asset = await newAsset();
    await ctx.newExif({ assetId: asset.id, description: 'met the quixotic gardener today' });
    expect(ids(await sut.search(auth, dto('quixotic')))).toEqual([asset.id]);
  });

  it('finds a word only in OCR text', async () => {
    const { sut, ctx, auth, newAsset } = await fixture();
    const asset = await newAsset();
    await ctx.database
      .insertInto('ocr_search')
      .values({ assetId: asset.id, text: 'EXIT ONLY marmalade street' })
      .execute();
    expect(ids(await sut.search(auth, dto('marmalade')))).toEqual([asset.id]);
  });

  it('finds a word only in the file name', async () => {
    const { sut, auth, newAsset } = await fixture();
    const asset = await newAsset({ originalFileName: 'journal_zephyrine_04.jpg' });
    expect(ids(await sut.search(auth, dto('zephyrine')))).toEqual([asset.id]);
  });

  it('finds a word only in the original path', async () => {
    const { sut, auth, newAsset, user } = await fixture();
    const asset = await newAsset({ originalPath: `/upload/${user.id}/notebooks-obsidianite/a.jpg` });
    expect(ids(await sut.search(auth, dto('obsidianite')))).toEqual([asset.id]);
  });

  it('finds a word only in a tag value', async () => {
    const { sut, ctx, auth, newAsset, user } = await fixture();
    const asset = await newAsset();
    const { tag } = await ctx.newTag({ userId: user.id, value: 'Family/Thanksgivingtide' });
    await ctx.newTagAsset({ tagIds: [tag.id!], assetIds: [asset.id] });
    expect(ids(await sut.search(auth, dto('thanksgivingtide')))).toEqual([asset.id]);
  });

  it('finds a word only in the name of a person on the asset', async () => {
    const { sut, ctx, auth, newAsset, user } = await fixture();
    const asset = await newAsset();
    const { person } = await ctx.newPerson({ ownerId: user.id, name: 'Bartholomew Quince' });
    await ctx.newAssetFace({ assetId: asset.id, personGroupId: person.personGroupId });
    expect(ids(await sut.search(auth, dto('bartholomew')))).toEqual([asset.id]);
  });

  it('ignores the person name of a deleted or hidden face', async () => {
    const { sut, ctx, auth, newAsset, user } = await fixture();
    const asset = await newAsset();
    const { person } = await ctx.newPerson({ ownerId: user.id, name: 'Invisibella' });
    await ctx.newAssetFace({ assetId: asset.id, personGroupId: person.personGroupId, isVisible: false });
    expect(ids(await sut.search(auth, dto('invisibella')))).toEqual([]);
  });

  it('finds a word only in the name of an album containing the asset', async () => {
    const { sut, ctx, auth, newAsset, user } = await fixture();
    const asset = await newAsset();
    await ctx.newAlbum({ ownerId: user.id, albumName: 'Summer in Vladivostok' }, [asset.id]);
    expect(ids(await sut.search(auth, dto('vladivostok')))).toEqual([asset.id]);
  });

  it("does not match another user's private album name", async () => {
    const { sut, ctx, auth, newAsset } = await fixture();
    const asset = await newAsset();
    const { user: other } = await ctx.newUser();
    await ctx.newAlbum({ ownerId: other.id, albumName: 'Secretive Kumquat' }, [asset.id]);
    expect(ids(await sut.search(auth, dto('kumquat')))).toEqual([]);
  });

  it('finds a word only in the city, state, country, camera and lens fields', async () => {
    const { sut, ctx, auth, newAsset } = await fixture();
    const city = await newAsset();
    await ctx.newExif({ assetId: city.id, city: 'Ouagadougou' });
    const state = await newAsset();
    await ctx.newExif({ assetId: state.id, state: 'Saskatchewanish' });
    const country = await newAsset();
    await ctx.newExif({ assetId: country.id, country: 'Liechtensteinia' });
    const camera = await newAsset();
    await ctx.newExif({ assetId: camera.id, make: 'Hasselbladx', model: 'X2Dzz', lensModel: 'Planarqq 80mm' });

    expect(ids(await sut.search(auth, dto('ouagadougou')))).toEqual([city.id]);
    expect(ids(await sut.search(auth, dto('saskatchewanish')))).toEqual([state.id]);
    expect(ids(await sut.search(auth, dto('liechtensteinia')))).toEqual([country.id]);
    expect(ids(await sut.search(auth, dto('hasselbladx')))).toEqual([camera.id]);
    expect(ids(await sut.search(auth, dto('x2dzz')))).toEqual([camera.id]);
    expect(ids(await sut.search(auth, dto('planarqq')))).toEqual([camera.id]);
  });

  it('requires every word, allowing them to be in different fields', async () => {
    const { sut, ctx, auth, newAsset, user } = await fixture();
    const both = await newAsset({ originalFileName: 'scan_pomegranate.jpg' });
    await ctx.newExif({ assetId: both.id, description: 'a note about the lighthouse' });
    const onlyOne = await newAsset({ originalFileName: 'scan_pomegranate_2.jpg' });
    const tagged = await newAsset();
    const { tag } = await ctx.newTag({ userId: user.id, value: 'pomegranate' });
    await ctx.newTagAsset({ tagIds: [tag.id!], assetIds: [tagged.id] });
    await ctx.newAlbum({ ownerId: user.id, albumName: 'Lighthouse trips' }, [tagged.id]);

    const result = ids(await sut.search(auth, dto('pomegranate   lighthouse')));
    expect(result.toSorted()).toEqual([both.id, tagged.id].toSorted());
    expect(result).not.toContain(onlyOne.id);
  });

  it('is case- and accent-insensitive', async () => {
    const { sut, ctx, auth, newAsset } = await fixture();
    const asset = await newAsset();
    await ctx.newExif({ assetId: asset.id, description: 'Crème brûlée at the Café Noël' });
    expect(ids(await sut.search(auth, dto('CREME brulee noel')))).toEqual([asset.id]);
    expect(ids(await sut.search(auth, dto('café NOËL')))).toEqual([asset.id]);
  });

  it('treats double-quoted text as one phrase', async () => {
    const { sut, ctx, auth, newAsset } = await fixture();
    const asset = await newAsset();
    await ctx.newExif({ assetId: asset.id, description: 'red apricot green walnut' });
    expect(ids(await sut.search(auth, dto('"apricot green"')))).toEqual([asset.id]);
    expect(ids(await sut.search(auth, dto('"apricot walnut"')))).toEqual([]);
    expect(ids(await sut.search(auth, dto('apricot walnut')))).toEqual([asset.id]);
  });

  it('matches LIKE wildcards literally and returns nothing for an empty phrase', async () => {
    const { sut, ctx, auth, newAsset } = await fixture();
    const asset = await newAsset();
    await ctx.newExif({ assetId: asset.id, description: '100% sure' });
    expect(ids(await sut.search(auth, dto('100%')))).toEqual([asset.id]);
    expect(ids(await sut.search(auth, dto('%')))).toEqual([asset.id]);
    // unescaped, '10_' would match '100'
    expect(ids(await sut.search(auth, dto('10_')))).toEqual([]);
    expect(ids(await sut.search(auth, dto('""')))).toEqual([]);
  });

  describe('abbreviations, whole words and OR', () => {
    it('finds U.N., U.N and UN for the query UN, ignoring case', async () => {
      const { sut, auth, dotted, dottedNoTrailing, plain, file } = await journal();
      const expected = [dotted.id, dottedNoTrailing.id, plain.id, file.id].toSorted();
      expect(ids(await sut.search(auth, dto('UN'))).toSorted()).toEqual(expected);
      expect(ids(await sut.search(auth, dto('un'))).toSorted()).toEqual(expected);
      expect(ids(await sut.search(auth, dto('U.N.'))).toSorted()).toEqual(expected);
    });

    it('matches short terms as whole words only', async () => {
      const { sut, auth, special, maybe, plain } = await journal();
      const un = ids(await sut.search(auth, dto('UN')));
      expect(un).not.toContain(special.id);
      const may = ids(await sut.search(auth, dto('may')));
      expect(may).toEqual([plain.id]);
      expect(may).not.toContain(maybe.id);
    });

    it('keeps substring matching for terms longer than three characters', async () => {
      const { sut, auth, special, maybe } = await journal();
      expect(ids(await sut.search(auth, dto('spec')))).toEqual([special.id]);
      expect(ids(await sut.search(auth, dto('mayo')))).toEqual([maybe.id]);
    });

    it('accepts either side of OR, with AND still the default', async () => {
      const { sut, auth, dotted, dottedNoTrailing, plain, delta, file } = await journal();
      expect(ids(await sut.search(auth, dto('UN OR Delta'))).toSorted()).toEqual(
        [dotted.id, dottedNoTrailing.id, plain.id, file.id, delta.id].toSorted(),
      );
      expect(ids(await sut.search(auth, dto('UN Delta')))).toEqual([]);
      expect(ids(await sut.search(auth, dto('May UN OR Delta')))).toEqual([plain.id]);
    });
  });

  it('never returns trashed assets', async () => {
    const { sut, ctx, auth, newAsset } = await fixture();
    const kept = await newAsset();
    await ctx.newExif({ assetId: kept.id, description: 'trombonist rehearsal' });
    const trashed = await newAsset();
    await ctx.newExif({ assetId: trashed.id, description: 'trombonist concert' });
    await ctx.softDeleteAsset(trashed.id);

    expect(ids(await sut.search(auth, dto('trombonist')))).toEqual([kept.id]);
    // even if trash filters slip past the DTO (which omits them), the trash stays excluded
    const sneaky = { trashedAfter: new Date(0), withDeleted: true } as Partial<AllTextSearchDto>;
    expect(ids(await sut.search(auth, dto('trombonist', sneaky)))).toEqual([kept.id]);
  });

  it("never returns another user's assets, but includes partner assets", async () => {
    const { sut, ctx, auth, newAsset, user } = await fixture();
    const mine = await newAsset();
    await ctx.newExif({ assetId: mine.id, description: 'xylophonic memo' });
    const { user: stranger } = await ctx.newUser();
    const { asset: strangers } = await ctx.newAsset({ ownerId: stranger.id });
    await ctx.newExif({ assetId: strangers.id, description: 'xylophonic memo' });
    const { user: partner } = await ctx.newUser();
    await ctx.newPartner({ sharedById: partner.id, sharedWithId: user.id });
    const { asset: partners } = await ctx.newAsset({ ownerId: partner.id });
    await ctx.newExif({ assetId: partners.id, description: 'xylophonic memo' });

    const result = ids(await sut.search(auth, dto('xylophonic')));
    expect(result.toSorted()).toEqual([mine.id, partners.id].toSorted());
    expect(result).not.toContain(strangers.id);
  });

  it('excludes hidden and locked assets the way metadata search does', async () => {
    const { sut, ctx, auth, newAsset } = await fixture();
    const timeline = await newAsset();
    await ctx.newExif({ assetId: timeline.id, description: 'vermilion' });
    const hidden = await newAsset({ visibility: AssetVisibility.Hidden });
    await ctx.newExif({ assetId: hidden.id, description: 'vermilion' });
    const locked = await newAsset({ visibility: AssetVisibility.Locked });
    await ctx.newExif({ assetId: locked.id, description: 'vermilion' });
    const archived = await newAsset({ visibility: AssetVisibility.Archive });
    await ctx.newExif({ assetId: archived.id, description: 'vermilion' });

    expect(ids(await sut.search(auth, dto('vermilion')))).toEqual([timeline.id]);
    // no visibility filter: still never locked without an elevated session
    const unfiltered = ids(await sut.search(auth, dto('vermilion', { visibility: undefined })));
    expect(unfiltered).not.toContain(locked.id);
    await expect(sut.search(auth, dto('vermilion', { visibility: AssetVisibility.Locked }))).rejects.toThrow();
  });

  it('combines with the other search filters', async () => {
    const { sut, ctx, auth, newAsset } = await fixture();
    const favorite = await newAsset({ isFavorite: true });
    await ctx.newExif({ assetId: favorite.id, description: 'periwinkle', city: 'Boston' });
    const plain = await newAsset();
    await ctx.newExif({ assetId: plain.id, description: 'periwinkle', city: 'Denver' });

    expect(ids(await sut.search(auth, dto('periwinkle', { isFavorite: true })))).toEqual([favorite.id]);
    expect(ids(await sut.search(auth, dto('periwinkle', { city: 'Denver' })))).toEqual([plain.id]);
  });

  it('orders by fileCreatedAt ascending (oldest first) by default and paginates', async () => {
    const { sut, ctx, auth, newAsset } = await fixture();
    const dates = ['2020-01-01', '2024-06-01', '2022-03-01'];
    const assets = [];
    for (const date of dates) {
      const asset = await newAsset({ fileCreatedAt: new Date(date), localDateTime: new Date(date) });
      await ctx.newExif({ assetId: asset.id, description: 'tangerine diary' });
      assets.push(asset);
    }

    // 2020, 2022 | 2024
    const first = await sut.search(auth, dto('tangerine', { size: 2 }));
    expect(ids(first)).toEqual([assets[0].id, assets[2].id]);
    expect(first.assets.nextPage).toBe('2');
    const second = await sut.search(auth, dto('tangerine', { size: 2, page: 2 }));
    expect(ids(second)).toEqual([assets[1].id]);
    expect(second.assets.nextPage).toBeNull();
  });

  it('orders newest first when order=desc is requested', async () => {
    const { sut, ctx, auth, newAsset } = await fixture();
    const assets = [];
    for (const date of ['2020-01-01', '2024-06-01', '2022-03-01']) {
      const asset = await newAsset({ fileCreatedAt: new Date(date), localDateTime: new Date(date) });
      await ctx.newExif({ assetId: asset.id, description: 'clementine diary' });
      assets.push(asset);
    }
    expect(ids(await sut.search(auth, dto('clementine', { order: AssetOrder.Desc })))).toEqual([
      assets[1].id,
      assets[2].id,
      assets[0].id,
    ]);
    expect(ids(await sut.search(auth, dto('clementine', { order: AssetOrder.Asc })))).toEqual([
      assets[0].id,
      assets[2].id,
      assets[1].id,
    ]);
  });

  it('measures query time on a realistic synthetic library', async () => {
    const { sut, ctx, auth, user } = await fixture();
    const words = ['river', 'mother', 'church', 'school', 'garden', 'winter', 'letter', 'prayer', 'market', 'doctor'];
    const total = 4000;
    const assetRows = [];
    for (let i = 0; i < total; i++) {
      assetRows.push(
        mediumFactory.assetInsert({
          ownerId: user.id,
          originalFileName: `IMG_${String(i).padStart(5, '0')}.jpg`,
          originalPath: `/upload/${user.id}/2024/${i}.jpg`,
          fileCreatedAt: new Date(Date.UTC(2000, 0, 1) + i * 86_400_000),
        }),
      );
    }
    for (let i = 0; i < total; i += 500) {
      await ctx.database
        .insertInto('asset')
        .values(assetRows.slice(i, i + 500))
        .execute();
    }
    const exifRows = assetRows.map((asset, i) => ({
      assetId: asset.id!,
      description: Array.from({ length: 120 }, (_, w) => words[(i * 7 + w * 3) % words.length]).join(' '),
      city: i % 3 === 0 ? 'Port-au-Prince' : 'Boston',
      country: 'Haiti',
      make: 'Apple',
      model: 'iPhone 15',
    }));
    for (let i = 0; i < total; i += 500) {
      await ctx.database
        .insertInto('asset_exif')
        .values(exifRows.slice(i, i + 500))
        .execute();
    }
    await ctx.database
      .insertInto('ocr_search')
      .values(assetRows.slice(0, 800).map((asset, i) => ({ assetId: asset.id!, text: `sign ${words[i % 10]} street` })))
      .execute();
    const { tag } = await ctx.newTag({ userId: user.id, value: 'journal' });
    await ctx.newTagAsset({ tagIds: [tag.id!], assetIds: assetRows.slice(0, 1500).map(({ id }) => id!) });
    await ctx.newAlbum(
      { ownerId: user.id, albumName: 'Notebooks 1995' },
      assetRows.slice(0, 1000).map(({ id }) => id!),
    );
    const { person } = await ctx.newPerson({ ownerId: user.id, name: 'Grandmother' });
    for (let i = 0; i < 300; i += 1) {
      await ctx.newAssetFace({ assetId: assetRows[i].id!, personGroupId: person.personGroupId });
    }
    await sql`ANALYZE`.execute(ctx.database);

    const timings: Record<string, number> = {};
    for (const query of [
      'garden',
      'grandmother',
      'journal prayer',
      'zzzznotfound',
      '"mother church" boston',
      'doc OR sign',
      'U.N. May river',
    ]) {
      await sut.search(auth, dto(query)); // warm
      const start = performance.now();
      const result = await sut.search(auth, dto(query));
      timings[query] = Math.round(performance.now() - start);
      expect(result.assets.count).toBeLessThanOrEqual(250);
    }
    const line = `all-text search timings (ms, ${total} assets, first page of 250): ${JSON.stringify(timings)}\n`;
    console.info(line);
    if (process.env.ALL_TEXT_TIMING_FILE) {
      appendFileSync(process.env.ALL_TEXT_TIMING_FILE, line);
    }
    for (const ms of Object.values(timings)) {
      expect(ms).toBeLessThan(5000);
    }
  });
});
