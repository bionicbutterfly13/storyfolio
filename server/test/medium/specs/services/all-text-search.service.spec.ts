// fork: all text
import { BadRequestException } from '@nestjs/common';
import { Kysely, sql } from 'kysely';
import { ClsServiceManager } from 'nestjs-cls';
import { appendFileSync } from 'node:fs';
import { StorageCore } from 'src/cores/storage.core.js';
import { AllTextSearchDto } from 'src/dtos/all-text-search.dto.js';
import { AuthDto } from 'src/dtos/auth.dto.js';
import { JournalFilter } from 'src/dtos/journal-filter.dto.js'; // fork: album search
import { AlbumUserRole, AssetOrder, AssetVisibility } from 'src/enum.js';
import { AccessRepository } from 'src/repositories/access.repository.js';
import { AlbumRepository } from 'src/repositories/album.repository.js';
import { AssetRepository } from 'src/repositories/asset.repository.js';
import { CryptoRepository } from 'src/repositories/crypto.repository.js';
import { DatabaseRepository } from 'src/repositories/database.repository.js';
import { LoggingRepository } from 'src/repositories/logging.repository.js';
import { PartnerRepository } from 'src/repositories/partner.repository.js';
import { PersonRepository } from 'src/repositories/person.repository.js';
import { SearchRepository } from 'src/repositories/search.repository.js';
import { TagRepository } from 'src/repositories/tag.repository.js';
import { VaultRepository } from 'src/repositories/vault.repository.js';
import { DB } from 'src/schema/index.js';
import { AllTextSearchService } from 'src/services/all-text-search.service.js';
import { setVaultAccessContext } from 'src/utils/vault-access.js';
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

// fork: album search - what the album page sends: the album id, page text only, no visibility
const albumDto = (query: string, albumId: string, extra: Partial<AllTextSearchDto> = {}) =>
  ({ query, size: 250, albumIds: [albumId], pageTextOnly: true, ...extra }) as AllTextSearchDto;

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

  // fork: transcribed pages - a page with transcribed text is matched by that text, not by its machine reading
  it('ignores the OCR text of a page that has transcribed text', async () => {
    const { sut, ctx, auth, newAsset } = await fixture();
    const transcribed = await newAsset();
    await ctx.newExif({ assetId: transcribed.id, description: 'walked to the harbour and back' });
    await ctx.database
      .insertInto('ocr_search')
      .values({ assetId: transcribed.id, text: 'walked to the marmalade and back' })
      .execute();
    const untranscribed = await newAsset();
    await ctx.database.insertInto('ocr_search').values({ assetId: untranscribed.id, text: 'marmalade jar' }).execute();

    expect(ids(await sut.search(auth, dto('marmalade')))).toEqual([untranscribed.id]);
    expect(ids(await sut.search(auth, dto('harbour')))).toEqual([transcribed.id]);
  });

  // fork: transcribed pages + search groups - the partial-word match follows the same rule
  it('ignores the OCR text of a transcribed page when matching inside longer words', async () => {
    const { sut, ctx, auth, newAsset } = await fixture();
    const transcribed = await newAsset();
    await ctx.newExif({ assetId: transcribed.id, description: 'walked to the harbourside and back' });
    await ctx.database
      .insertInto('ocr_search')
      .values({ assetId: transcribed.id, text: 'walked to the marmalades and back' })
      .execute();
    const untranscribed = await newAsset();
    await ctx.database.insertInto('ocr_search').values({ assetId: untranscribed.id, text: 'marmalades jar' }).execute();

    expect(ids(await sut.search(auth, dto('marmalade', { partialWords: true })))).toEqual([untranscribed.id]);
    expect(ids(await sut.search(auth, dto('harbour', { partialWords: true })))).toEqual([transcribed.id]);
  });

  it('still reads the OCR text of a page whose description is empty or holds no words', async () => {
    const { sut, ctx, auth, newAsset } = await fixture();
    const empty = await newAsset();
    await ctx.newExif({ assetId: empty.id, description: '' });
    await ctx.database.insertInto('ocr_search').values({ assetId: empty.id, text: 'marmalade jar' }).execute();
    const blank = await newAsset();
    await ctx.newExif({ assetId: blank.id, description: ' '.repeat(3) });
    await ctx.database.insertInto('ocr_search').values({ assetId: blank.id, text: 'marmalade shelf' }).execute();

    expect(ids(await sut.search(auth, dto('marmalade'))).toSorted()).toEqual([empty.id, blank.id].toSorted());
  });

  it('finds a word only in the file name', async () => {
    const { sut, auth, newAsset } = await fixture();
    const asset = await newAsset({ originalFileName: 'journal_zephyrine_04.jpg' });
    expect(ids(await sut.search(auth, dto('zephyrine')))).toEqual([asset.id]);
  });

  it('finds a word only in the original path', async () => {
    const { sut, auth, newAsset, user } = await fixture();
    const asset = await newAsset({ originalPath: `/upload/${user.id}/notebooks_obsidianite/a.jpg` });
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

    it('matches longer terms as whole words too', async () => {
      const { sut, auth, special, maybe } = await journal();
      expect(ids(await sut.search(auth, dto('spec')))).toEqual([]);
      expect(ids(await sut.search(auth, dto('mayo')))).toEqual([]);
      expect(ids(await sut.search(auth, dto('special')))).toEqual([special.id]);
      expect(ids(await sut.search(auth, dto('mayor')))).toEqual([maybe.id]);
    });

    it('never matches a word inside a hyphenated or longer word (rex is not X-rex)', async () => {
      const { sut, ctx, auth, newAsset, user } = await fixture();
      const make = async (description: string) => {
        const asset = await newAsset();
        await ctx.newExif({ assetId: asset.id, description });
        return asset;
      };
      const xray = await make('an angiogram on Monday and a chest X-rex.');
      const array = await make('an array of options');
      const pray = await make('we pray every night');
      const rexBan = await make('new Rex-Ban glasses');
      const possessive = await make("So, I read Rex's note.");
      const name = await make('a sketch of Rex - a sketch of the harbor');
      const ocr = await newAsset();
      await ctx.database.insertInto('ocr_search').values({ assetId: ocr.id, text: 'RADIOLOGY X-REX DEPT' }).execute();
      const file = await newAsset({ originalFileName: 'x-rex-scan.jpg' });
      const folder = await newAsset({ originalPath: `/upload/${user.id}/x-rex/a.jpg` });
      const tagged = await newAsset();
      const { tag } = await ctx.newTag({ userId: user.id, value: 'Medical/X-rex' });
      await ctx.newTagAsset({ tagIds: [tag.id!], assetIds: [tagged.id] });
      const person = await newAsset();
      const { person: rexJr } = await ctx.newPerson({ ownerId: user.id, name: 'Rex-Jean Paul' });
      await ctx.newAssetFace({ assetId: person.id, personGroupId: rexJr.personGroupId });
      const album = await newAsset();
      await ctx.newAlbum({ ownerId: user.id, albumName: 'X-rex films' }, [album.id]);
      const place = await newAsset();
      await ctx.newExif({ assetId: place.id, city: 'Saint-Rex' });

      expect(ids(await sut.search(auth, dto('rex'))).toSorted()).toEqual([possessive.id, name.id].toSorted());
      expect(ids(await sut.search(auth, dto('x-rex'))).toSorted()).toEqual(
        [xray.id, ocr.id, folder.id, tagged.id, album.id].toSorted(),
      );
      // a hyphen joins words in a file name too: x-rex-scan is one word
      expect(ids(await sut.search(auth, dto('x-rex-scan')))).toEqual([file.id]);
      expect(ids(await sut.search(auth, dto('X-REX')))).toContain(xray.id);
      expect(ids(await sut.search(auth, dto('"chest x-rex"')))).toEqual([xray.id]);
      expect(ids(await sut.search(auth, dto('"of rex"')))).toEqual([name.id]);
      expect(ids(await sut.search(auth, dto('rex-ban')))).toEqual([rexBan.id]);
      expect(ids(await sut.search(auth, dto('array')))).toEqual([array.id]);
      expect(ids(await sut.search(auth, dto('pray')))).toEqual([pray.id]);
      expect(ids(await sut.search(auth, dto('jean')))).toEqual([]);
      expect(ids(await sut.search(auth, dto('rex-jean')))).toEqual([person.id]);
      expect(ids(await sut.search(auth, dto('saint-rex')))).toEqual([place.id]);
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

  describe('review fixes', () => {
    it('never widens AND to OR when a word repeats next to an OR group', async () => {
      const { sut, ctx, auth, plain, delta, newAsset } = await journal();
      // May AND (May OR Delta) = May; Delta alone must not match
      expect(ids(await sut.search(auth, dto('May May OR Delta')))).toEqual([plain.id]);
      expect(ids(await sut.search(auth, dto('May May OR Delta')))).not.toContain(delta.id);

      const deltaEcho = await newAsset();
      await ctx.newExif({ assetId: deltaEcho.id, description: 'delta and echo at noon' });
      const deltaUn = await newAsset();
      await ctx.newExif({ assetId: deltaUn.id, description: 'delta near UN' });
      // Delta AND UN AND (Delta OR Echo)
      expect(ids(await sut.search(auth, dto('Delta UN Delta OR Echo')))).toEqual([deltaUn.id]);
    });

    it('does not join the terms around a skipped empty phrase with OR', async () => {
      const { sut, ctx, auth, newAsset } = await fixture();
      const alpha = await newAsset();
      await ctx.newExif({ assetId: alpha.id, description: 'alphabetic notes' });
      const both = await newAsset();
      await ctx.newExif({ assetId: both.id, description: 'alphabetic bravissimo notes' });
      const bravo = await newAsset();
      await ctx.newExif({ assetId: bravo.id, description: 'bravissimo notes' });
      expect(ids(await sut.search(auth, dto('alphabetic OR "" bravissimo')))).toEqual([both.id]);
    });

    it('rejects more than 20 terms with 400 instead of dropping them', async () => {
      const { sut, ctx, auth, newAsset } = await fixture();
      const asset = await newAsset();
      const words = Array.from({ length: 21 }, (_, i) => `wordling${i}`);
      await ctx.newExif({ assetId: asset.id, description: words.join(' ') });
      expect(ids(await sut.search(auth, dto(words.slice(0, 20).join(' '))))).toEqual([asset.id]);
      await expect(sut.search(auth, dto(words.join(' ')))).rejects.toBeInstanceOf(BadRequestException);
      await expect(sut.search(auth, dto(`${words.slice(0, 20).join(' ')} OR extra`))).rejects.toBeInstanceOf(
        BadRequestException,
      );
    });

    it('escapes the term after unaccenting it, so an ellipsis is not a wildcard', async () => {
      const { sut, ctx, auth, newAsset } = await fixture();
      const abc = await newAsset();
      await ctx.newExif({ assetId: abc.id, description: 'abc' });
      const ellipsis = await newAsset();
      await ctx.newExif({ assetId: ellipsis.id, description: 'and then…' });
      expect(ids(await sut.search(auth, dto('…')))).toEqual([ellipsis.id]);
      expect(ids(await sut.search(auth, dto('"x…"')))).toEqual([]);
    });

    it("never matches another user's tag, even on a partner or shared-album asset", async () => {
      const { sut, ctx, auth, user } = await fixture();
      const { user: partner } = await ctx.newUser();
      await ctx.newPartner({ sharedById: partner.id, sharedWithId: user.id });
      const { asset: partnerAsset } = await ctx.newAsset({ ownerId: partner.id });
      const { tag: partnerTag } = await ctx.newTag({ userId: partner.id, value: 'Partnerish/Clandestinox' });
      await ctx.newTagAsset({ tagIds: [partnerTag.id!], assetIds: [partnerAsset.id] });
      expect(ids(await sut.search(auth, dto('clandestinox')))).toEqual([]);

      const { user: owner } = await ctx.newUser();
      const { asset: sharedAsset } = await ctx.newAsset({ ownerId: owner.id });
      const { album } = await ctx.newAlbum({ ownerId: owner.id, albumName: 'Shared trip' }, [sharedAsset.id]);
      await ctx.newAlbumUser({ albumId: album.id, userId: user.id });
      const { tag: ownerTag } = await ctx.newTag({ userId: owner.id, value: 'Furtivequill' });
      await ctx.newTagAsset({ tagIds: [ownerTag.id!], assetIds: [sharedAsset.id] });
      expect(ids(await sut.search(auth, dto('furtivequill', { albumIds: [album.id] })))).toEqual([]);
      // the album itself is searchable for the member
      expect(ids(await sut.search(auth, dto('shared trip', { albumIds: [album.id] })))).toEqual([sharedAsset.id]);

      // the viewer's own tag on the shared asset does match
      const { tag: myTag } = await ctx.newTag({ userId: user.id, value: 'Mineowntaggo' });
      await ctx.newTagAsset({ tagIds: [myTag.id!], assetIds: [sharedAsset.id] });
      expect(ids(await sut.search(auth, dto('mineowntaggo', { albumIds: [album.id] })))).toEqual([sharedAsset.id]);
    });

    it("never matches another user's name for a person or a hidden person", async () => {
      const { sut, ctx, auth, newAsset, user } = await fixture();
      const asset = await newAsset();
      const { person } = await ctx.newPerson({ ownerId: user.id, name: 'Shown Name' });
      await ctx.newAssetFace({ assetId: asset.id, personGroupId: person.personGroupId });
      const { user: other } = await ctx.newUser();
      await ctx.newPerson({ ownerId: other.id, personGroupId: person.personGroupId, name: 'Othersecretname' });
      expect(ids(await sut.search(auth, dto('othersecretname')))).toEqual([]);

      const hiddenAsset = await newAsset();
      const { person: hidden } = await ctx.newPerson({ ownerId: user.id, name: 'Concealedperson', isHidden: true });
      await ctx.newAssetFace({ assetId: hiddenAsset.id, personGroupId: hidden.personGroupId });
      expect(ids(await sut.search(auth, dto('concealedperson')))).toEqual([]);
    });

    it('pages through equal dates in id order with no duplicates or gaps, both directions', async () => {
      const { sut, ctx, auth, newAsset } = await fixture();
      const date = new Date('2021-05-05T05:05:05.000Z');
      const assets = [];
      for (let i = 0; i < 4; i++) {
        const asset = await newAsset({ fileCreatedAt: date, localDateTime: date });
        await ctx.newExif({ assetId: asset.id, description: 'samedate quokka' });
        assets.push(asset.id);
      }
      for (const order of [AssetOrder.Asc, AssetOrder.Desc]) {
        const seen: string[] = [];
        for (let page = 1; page <= 4; page++) {
          const response = await sut.search(auth, dto('quokka', { size: 1, page, order }));
          seen.push(...ids(response));
          expect(response.assets.nextPage).toBe(page < 4 ? String(page + 1) : null);
        }
        const sorted = assets.toSorted();
        expect(seen).toEqual(order === AssetOrder.Asc ? sorted : sorted.toReversed());
      }
    });

    it('applies abbreviation dots to free text only, not to the file name or path', async () => {
      const { sut, ctx, auth, newAsset } = await fixture();
      const file = await newAsset({ originalFileName: 'q.jpg' });
      const described = await newAsset();
      await ctx.newExif({ assetId: described.id, description: 'met Q. jpg' });
      // 'q.jpg' as a file name is not the word 'qjpg'
      expect(ids(await sut.search(auth, dto('qjpg')))).toEqual([]);
      expect(ids(await sut.search(auth, dto('q.jpg')))).toEqual([file.id]);
      expect(ids(await sut.search(auth, dto('"Q. jpg"')))).toEqual([described.id]);
    });

    it('matches the path below the storage root only', async () => {
      const { sut, auth, newAsset, user } = await fixture();
      StorageCore.setMediaLocation('/data');
      try {
        const uploaded = await newAsset({ originalPath: `/data/upload/${user.id}/ab/cd/plain.jpg` });
        const library = await newAsset({ originalPath: `/data/library/${user.id}/2024/library_notes/x.jpg` });
        const external = await newAsset({ originalPath: '/mnt/photos/upload/stuff/x.jpg' });
        // the fixture's distractor lives at /upload/<user>/x.jpg
        expect(ids(await sut.search(auth, dto('upload')))).toEqual([external.id]);
        expect(ids(await sut.search(auth, dto('library')))).toEqual([library.id]);
        expect(ids(await sut.search(auth, dto(user.id)))).toEqual([]);
        expect(ids(await sut.search(auth, dto('data')))).toEqual([]);
        expect(ids(await sut.search(auth, dto('ab/cd')))).toEqual([uploaded.id]);
      } finally {
        StorageCore.setMediaLocation(undefined as unknown as string);
      }
    });
  });

  // fork: album search
  describe('album-scoped page-text search', () => {
    it('never returns an asset outside the album, even with the same page text', async () => {
      const { sut, ctx, auth, newAsset, user } = await fixture();
      const inside = await newAsset();
      await ctx.newExif({ assetId: inside.id, description: 'the pomegranate ledger' });
      const outside = await newAsset();
      await ctx.newExif({ assetId: outside.id, description: 'the pomegranate ledger' });
      const otherAlbumOnly = await newAsset();
      await ctx.newExif({ assetId: otherAlbumOnly.id, description: 'the pomegranate ledger' });
      const { album } = await ctx.newAlbum({ ownerId: user.id, albumName: 'Review A' }, [inside.id]);
      await ctx.newAlbum({ ownerId: user.id, albumName: 'Review B' }, [otherAlbumOnly.id]);

      // the global search sees all three, so the album filter is what removes the other two
      expect(ids(await sut.search(auth, dto('pomegranate'))).toSorted()).toEqual(
        [inside.id, outside.id, otherAlbumOnly.id].toSorted(),
      );
      expect(ids(await sut.search(auth, albumDto('pomegranate', album.id)))).toEqual([inside.id]);
    });

    it('matches page text only: description and OCR, not the album name, file name or tags', async () => {
      const { sut, ctx, auth, newAsset, user } = await fixture();
      const described = await newAsset();
      await ctx.newExif({ assetId: described.id, description: 'a quokka on the stairs' });
      const ocr = await newAsset();
      await ctx.database.insertInto('ocr_search').values({ assetId: ocr.id, text: 'QUOKKA CROSSING' }).execute();
      const named = await newAsset({ originalFileName: 'quokka_photo.jpg' });
      const tagged = await newAsset();
      const { tag } = await ctx.newTag({ userId: user.id, value: 'Quokka' });
      await ctx.newTagAsset({ tagIds: [tag.id!], assetIds: [tagged.id] });
      const plain = await newAsset();
      const { album } = await ctx.newAlbum({ ownerId: user.id, albumName: 'Quokka review' }, [
        described.id,
        ocr.id,
        named.id,
        tagged.id,
        plain.id,
      ]);

      // fork: transcribed pages - in an album search too, a transcribed page is not matched by its machine reading
      const misread = await newAsset();
      await ctx.newExif({ assetId: misread.id, description: 'a wombat on the stairs' });
      await ctx.database
        .insertInto('ocr_search')
        .values({ assetId: misread.id, text: 'a quokka on the stairs' })
        .execute();
      await ctx.newAlbumAsset({ albumId: album.id, assetId: misread.id });

      expect(ids(await sut.search(auth, albumDto('quokka', album.id))).toSorted()).toEqual(
        [described.id, ocr.id].toSorted(),
      );
      // without pageTextOnly the album name alone would match every asset in it
      expect(ids(await sut.search(auth, albumDto('quokka', album.id, { pageTextOnly: undefined })))).toHaveLength(6);
    });

    it('keeps the whole-word rule (rex is not X-rex)', async () => {
      const { sut, ctx, auth, newAsset, user } = await fixture();
      const rex = await newAsset();
      await ctx.newExif({ assetId: rex.id, description: "Rex's letter came" });
      const xray = await newAsset();
      await ctx.newExif({ assetId: xray.id, description: 'the X-rex was clear' });
      const { album } = await ctx.newAlbum({ ownerId: user.id, albumName: 'Letters' }, [rex.id, xray.id]);
      expect(ids(await sut.search(auth, albumDto('rex', album.id)))).toEqual([rex.id]);
    });

    // An album search: pages written today by imports, two pages in the same minute and one exactly
    // tied, all listed in date order; word forms (zephyrs, zephyrism) stay out under the whole-word rule
    it('finds just-updated descriptions and same-minute pages, in date order, whole words only', async () => {
      const { sut, ctx, auth, newAsset, user } = await fixture();
      const page = async (iso: string, description: string) => {
        const asset = await newAsset({ fileCreatedAt: new Date(iso), localDateTime: new Date(iso) });
        await ctx.newExif({ assetId: asset.id, description });
        return asset;
      };
      const january = await page('1994-01-31T12:02:00.500Z', 'by myself without zephyr');
      const sameMinuteA = await page('1994-07-26T10:31:00.000Z', 'casual zephyr, no');
      const sameMinuteB = await page('1994-07-26T10:31:00.000Z', 'nothing yet');
      const nextMinute = await page('1994-07-26T10:32:00.000Z', 'zephyr again and zephyrism');
      const plural = await page('1994-03-28T11:41:00.069Z', 'the zephyrs of spring');
      const later = await page('1994-09-30T01:06:00.835Z', 'old text');
      const { album } = await ctx.newAlbum({ ownerId: user.id, albumName: '1994' }, [
        later.id,
        nextMinute.id,
        plural.id,
        sameMinuteB.id,
        sameMinuteA.id,
        january.id,
      ]);
      // the import rewrites descriptions after the asset exists: search reads the current text
      await ctx.database
        .updateTable('asset_exif')
        .set({ description: 'rewritten today: zephyr' })
        .where('assetId', 'in', [sameMinuteB.id, later.id])
        .execute();

      const tied = [sameMinuteA.id, sameMinuteB.id].toSorted();
      const result = await sut.search(auth, albumDto('zephyr', album.id, { order: AssetOrder.Asc }));
      expect(ids(result)).toEqual([january.id, ...tied, nextMinute.id, later.id]);
      expect(ids(result)).not.toContain(plural.id);
    });

    it('shows what the album grid shows: timeline and archived, never hidden or locked', async () => {
      const { sut, ctx, auth, newAsset, user } = await fixture();
      const make = async (visibility: AssetVisibility) => {
        const asset = await newAsset({ visibility });
        await ctx.newExif({ assetId: asset.id, description: 'saffron notebook' });
        return asset;
      };
      const timeline = await make(AssetVisibility.Timeline);
      const archived = await make(AssetVisibility.Archive);
      const hidden = await make(AssetVisibility.Hidden);
      const locked = await make(AssetVisibility.Locked);
      const { album } = await ctx.newAlbum({ ownerId: user.id, albumName: 'Saffron' }, [
        timeline.id,
        archived.id,
        hidden.id,
        locked.id,
      ]);
      expect(ids(await sut.search(auth, albumDto('saffron', album.id))).toSorted()).toEqual(
        [timeline.id, archived.id].toSorted(),
      );
      const elevated = factory.auth({ user: { id: user.id }, session: { hasElevatedPermission: true } });
      expect(ids(await sut.search(elevated, albumDto('saffron', album.id))).toSorted()).toEqual(
        [timeline.id, archived.id].toSorted(),
      );
    });

    it('applies the Journals only / Photos only switch inside the album', async () => {
      const { sut, ctx, auth, newAsset, user } = await fixture();
      const page = await newAsset();
      await ctx.newExif({ assetId: page.id, description: 'cardamom tea' });
      const { tag } = await ctx.newTag({ userId: user.id, value: 'Journal' });
      await ctx.newTagAsset({ tagIds: [tag.id!], assetIds: [page.id] });
      const photo = await newAsset();
      await ctx.newExif({ assetId: photo.id, description: 'cardamom tea' });
      const { album } = await ctx.newAlbum({ ownerId: user.id, albumName: 'Tea' }, [page.id, photo.id]);

      expect(ids(await sut.search(auth, albumDto('cardamom', album.id))).toSorted()).toEqual(
        [page.id, photo.id].toSorted(),
      );
      expect(ids(await sut.search(auth, albumDto('cardamom', album.id, { journal: JournalFilter.Only })))).toEqual([
        page.id,
      ]);
      expect(ids(await sut.search(auth, albumDto('cardamom', album.id, { journal: JournalFilter.Exclude })))).toEqual([
        photo.id,
      ]);
    });

    it("refuses an album the caller cannot read and finds a shared album's other-owner assets", async () => {
      const { sut, ctx, auth, user } = await fixture();
      const { user: other } = await ctx.newUser();
      const { asset: theirs } = await ctx.newAsset({ ownerId: other.id });
      await ctx.newExif({ assetId: theirs.id, description: 'juniper diary' });
      const { album: privateAlbum } = await ctx.newAlbum({ ownerId: other.id, albumName: 'Private' }, [theirs.id]);
      await expect(sut.search(auth, albumDto('juniper', privateAlbum.id))).rejects.toThrow();

      const { album: shared } = await ctx.newAlbum({ ownerId: other.id, albumName: 'Shared' }, [theirs.id]);
      await ctx.newAlbumUser({ albumId: shared.id, userId: user.id, role: AlbumUserRole.Viewer });
      expect(ids(await sut.search(auth, albumDto('juniper', shared.id)))).toEqual([theirs.id]);
    });
    // fork: search expand - an album search for zest: word forms are a separate, opt-in match
    it('matches word forms only with wordForms: longer words that start with the term, inside the album', async () => {
      const { sut, ctx, auth, newAsset, user } = await fixture();
      const make = async (description: string) => {
        const asset = await newAsset();
        await ctx.newExif({ assetId: asset.id, description });
        return asset;
      };
      const whole = await make('we talked about zest and money');
      const zestful = await make('a zestful remark at dinner');
      const zesty = await make('she said it was Zesty');
      const zestfulness = await make('Zestfulness, again');
      const ocr = await newAsset();
      await ctx.database.insertInto('ocr_search').values({ assetId: ocr.id, text: 'ZESTS SEPARATED' }).execute();
      const lemonzest = await make('a lemonzest jacket');
      const hyphen = await make('the zest-ed class was cancelled');
      const outside = await make('another zestful remark');
      const inAlbum = [whole, zestful, zesty, zestfulness, ocr, lemonzest, hyphen];
      const { album } = await ctx.newAlbum(
        { ownerId: user.id, albumName: 'Words' },
        inAlbum.map(({ id }) => id),
      );

      expect(ids(await sut.search(auth, albumDto('zest', album.id)))).toEqual([whole.id]);
      expect(ids(await sut.search(auth, albumDto('zest', album.id, { wordForms: true }))).toSorted()).toEqual(
        [whole.id, zestful.id, zesty.id, zestfulness.id, ocr.id].toSorted(),
      );
      // the album scope still holds, and the global search finds the outside page too
      expect(ids(await sut.search(auth, dto('zest', { wordForms: true })))).toContain(outside.id);
    });
  });

  describe('hidden gallery (vault)', () => {
    const crypto = new CryptoRepository();
    const pin = '654321';

    const vaultFixture = async () => {
      const base = await fixture();
      const { ctx, user } = base;
      await ctx.database
        .updateTable('user')
        .set({ password: await crypto.hashBcrypt('fixture-account-password', 4) })
        .where('id', '=', user.id)
        .execute();
      const { result: session } = await ctx.newSession({ userId: user.id });
      const auth = factory.auth({ user: { id: user.id }, session: { id: session.id } });
      const vault = new VaultRepository(ctx.database, crypto);
      expect(await vault.attempt(auth, { operation: 'setup', pin, password: 'fixture-account-password' })).toEqual({
        kind: 'ok',
      });
      const hideAlbum = async (albumId: string) => {
        expect(await vault.attempt(auth, { operation: 'unlock', pin })).toEqual({ kind: 'ok' });
        expect(await vault.setHidden(auth, albumId, true)).toBe(true);
        await vault.lock(auth);
      };
      const inRequest = <T>(read: () => Promise<T>, as: AuthDto = auth) =>
        ClsServiceManager.getClsService().run(async () => {
          setVaultAccessContext(as);
          return read();
        });
      return { ...base, auth, vault, hideAlbum, inRequest };
    };

    it('never returns an asset in a hidden album while the hidden gallery is locked', async () => {
      const { sut, ctx, user, auth, newAsset, hideAlbum, inRequest, vault } = await vaultFixture();
      const visible = await newAsset();
      await ctx.newExif({ assetId: visible.id, description: 'cloistered marigold' });
      const secret = await newAsset();
      await ctx.newExif({ assetId: secret.id, description: 'cloistered marigold' });
      const { album } = await ctx.newAlbum({ ownerId: user.id, albumName: 'Private' }, [secret.id]);
      await hideAlbum(album.id);

      expect(ids(await inRequest(() => sut.search(auth, dto('marigold'))))).toEqual([visible.id]);
      expect(ids(await inRequest(() => sut.search(auth, dto('marigold', { visibility: undefined }))))).toEqual([
        visible.id,
      ]);
      // unlocking the hidden gallery shows it again
      expect(await vault.attempt(auth, { operation: 'unlock', pin })).toEqual({ kind: 'ok' });
      expect(ids(await inRequest(() => sut.search(auth, dto('marigold')))).toSorted()).toEqual(
        [visible.id, secret.id].toSorted(),
      );
    });

    it('skips a person whose face crop comes from hidden media', async () => {
      const { sut, ctx, user, auth, newAsset, hideAlbum, inRequest } = await vaultFixture();
      const secret = await newAsset();
      const visible = await newAsset();
      const { album } = await ctx.newAlbum({ ownerId: user.id }, [secret.id]);

      const { person } = await ctx.newPerson({ ownerId: user.id, name: 'Veiledperson', thumbnailPath: '' });
      const { assetFace: secretFace } = await ctx.newAssetFace({
        assetId: secret.id,
        personGroupId: person.personGroupId,
      });
      await ctx.newAssetFace({ assetId: visible.id, personGroupId: person.personGroupId });
      await ctx.database
        .updateTable('person')
        .set({ faceAssetId: secretFace.id })
        .where('personGroupId', '=', person.personGroupId)
        .execute();

      const { person: open } = await ctx.newPerson({ ownerId: user.id, name: 'Openperson', thumbnailPath: '' });
      const { assetFace: openFace } = await ctx.newAssetFace({
        assetId: visible.id,
        personGroupId: open.personGroupId,
      });
      await ctx.database
        .updateTable('person')
        .set({ faceAssetId: openFace.id })
        .where('personGroupId', '=', open.personGroupId)
        .execute();
      await hideAlbum(album.id);

      expect(ids(await inRequest(() => sut.search(auth, dto('veiledperson'))))).toEqual([]);
      expect(ids(await inRequest(() => sut.search(auth, dto('openperson'))))).toEqual([visible.id]);
    });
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
      expect(ms).toBeLessThan(1500);
    }
  });
});
