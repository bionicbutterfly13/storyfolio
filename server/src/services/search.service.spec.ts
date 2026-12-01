import { BadRequestException, UnauthorizedException } from '@nestjs/common';
import { beforeEach, vitest } from 'vitest';
import { mapAsset } from 'src/dtos/asset-response.dto.js';
import { defaults } from 'src/dtos/config.dto.js'; // fork: page text
import { SearchSuggestionType } from 'src/dtos/search.dto.js';
import { AssetVisibility, SystemMetadataKey } from 'src/enum.js'; // fork: page text
import { SearchService } from 'src/services/search.service.js';
import { AssetFactory } from 'test/factories/asset.factory.js';
import { AuthFactory } from 'test/factories/auth.factory.js';
import { PartnerFactory } from 'test/factories/partner.factory.js'; // fork: page text
import { authStub } from 'test/fixtures/auth.stub.js';
import { getForAsset, getForPartner } from 'test/mappers.js'; // fork: page text
import { newUuid } from 'test/small.factory.js';
import { ServiceMocks, newTestService } from 'test/utils.js';

vitest.useFakeTimers();

// fork: meaning highlight - two sentences of 30 words each: two passages per page
const page = (a: string, b: string) => `${`${a} `.repeat(29)}${a}. ${`${b} `.repeat(29)}${b}.`;

describe(SearchService.name, () => {
  let sut: SearchService;
  let mocks: ServiceMocks;

  beforeEach(() => {
    ({ sut, mocks } = newTestService(SearchService));
    mocks.partner.getAll.mockResolvedValue([]);
  });

  it('should work', () => {
    expect(sut).toBeDefined();
  });

  describe('searchPerson', () => {
    it('should pass options to search', async () => {
      const auth = AuthFactory.create();
      const name = 'foo';

      mocks.person.getByName.mockResolvedValue([]);

      await sut.searchPerson(auth, { name, withHidden: false });

      expect(mocks.person.getByName).toHaveBeenCalledWith(auth.user.id, name, { withHidden: false });

      await sut.searchPerson(auth, { name, withHidden: true });

      expect(mocks.person.getByName).toHaveBeenCalledWith(auth.user.id, name, { withHidden: true });
    });
  });

  describe('searchPlaces', () => {
    it('should search places', async () => {
      mocks.search.searchPlaces.mockResolvedValue([
        {
          id: 42,
          name: 'my place',
          latitude: 420,
          longitude: 69,
          admin1Code: null,
          admin1Name: null,
          admin2Code: null,
          admin2Name: null,
          alternateNames: null,
          countryCode: 'US',
          modificationDate: new Date(),
        },
      ]);

      await sut.searchPlaces({ name: 'place' });
      expect(mocks.search.searchPlaces).toHaveBeenCalledWith('place');
    });
  });

  describe('getExploreData', () => {
    it('should get recent assets and assets by city and tag', async () => {
      const auth = AuthFactory.create();
      const asset = AssetFactory.from()
        .exif({ latitude: 42, longitude: 69, city: 'city', state: 'state', country: 'country' })
        .build();
      mocks.asset.getAssetIdByCity.mockResolvedValue({
        fieldName: 'exifInfo.city',
        items: [{ value: 'city', data: asset.id }],
      });
      mocks.asset.getRecentlyCreatedAssetIds.mockResolvedValue({
        fieldName: 'createdAt',
        items: [{ value: asset.createdAt, data: asset.id }],
      });
      mocks.asset.getByIdsWithAllRelationsButStacks.mockResolvedValue([asset as never]);
      const expectedResponse = [
        { fieldName: 'exifInfo.city', items: [{ value: 'city', data: mapAsset(getForAsset(asset)) }] },
        {
          fieldName: 'createdAt',
          items: [{ value: asset.createdAt.toISOString(), data: mapAsset(getForAsset(asset)) }],
        },
      ];

      const result = await sut.getExploreData(auth);

      expect(result).toEqual(expectedResponse);
    });
  });

  describe('getSearchSuggestions', () => {
    it('should return search suggestions for country', async () => {
      mocks.search.getCountries.mockResolvedValue(['USA']);
      mocks.partner.getAll.mockResolvedValue([]);

      await expect(
        sut.getSearchSuggestions(authStub.user1, { includeNull: false, type: SearchSuggestionType.COUNTRY }),
      ).resolves.toEqual(['USA']);
      expect(mocks.search.getCountries).toHaveBeenCalledWith([authStub.user1.user.id]);
    });

    it('should return search suggestions for country (including null)', async () => {
      mocks.search.getCountries.mockResolvedValue(['USA']);
      mocks.partner.getAll.mockResolvedValue([]);

      await expect(
        sut.getSearchSuggestions(authStub.user1, { includeNull: true, type: SearchSuggestionType.COUNTRY }),
      ).resolves.toEqual(['USA', null]);
      expect(mocks.search.getCountries).toHaveBeenCalledWith([authStub.user1.user.id]);
    });

    it('should return search suggestions for state', async () => {
      mocks.search.getStates.mockResolvedValue(['California']);
      mocks.partner.getAll.mockResolvedValue([]);

      await expect(
        sut.getSearchSuggestions(authStub.user1, { includeNull: false, type: SearchSuggestionType.STATE }),
      ).resolves.toEqual(['California']);
      expect(mocks.search.getStates).toHaveBeenCalledWith([authStub.user1.user.id], expect.anything());
    });

    it('should return search suggestions for state (including null)', async () => {
      mocks.search.getStates.mockResolvedValue(['California']);
      mocks.partner.getAll.mockResolvedValue([]);

      await expect(
        sut.getSearchSuggestions(authStub.user1, { includeNull: true, type: SearchSuggestionType.STATE }),
      ).resolves.toEqual(['California', null]);
      expect(mocks.search.getStates).toHaveBeenCalledWith([authStub.user1.user.id], expect.anything());
    });

    it('should return search suggestions for city', async () => {
      mocks.search.getCities.mockResolvedValue(['Denver']);
      mocks.partner.getAll.mockResolvedValue([]);

      await expect(
        sut.getSearchSuggestions(authStub.user1, { includeNull: false, type: SearchSuggestionType.CITY }),
      ).resolves.toEqual(['Denver']);
      expect(mocks.search.getCities).toHaveBeenCalledWith([authStub.user1.user.id], expect.anything());
    });

    it('should return search suggestions for city (including null)', async () => {
      mocks.search.getCities.mockResolvedValue(['Denver']);
      mocks.partner.getAll.mockResolvedValue([]);

      await expect(
        sut.getSearchSuggestions(authStub.user1, { includeNull: true, type: SearchSuggestionType.CITY }),
      ).resolves.toEqual(['Denver', null]);
      expect(mocks.search.getCities).toHaveBeenCalledWith([authStub.user1.user.id], expect.anything());
    });

    it('should return search suggestions for camera make', async () => {
      mocks.search.getCameraMakes.mockResolvedValue(['Nikon']);
      mocks.partner.getAll.mockResolvedValue([]);

      await expect(
        sut.getSearchSuggestions(authStub.user1, { includeNull: false, type: SearchSuggestionType.CAMERA_MAKE }),
      ).resolves.toEqual(['Nikon']);
      expect(mocks.search.getCameraMakes).toHaveBeenCalledWith([authStub.user1.user.id], expect.anything());
    });

    it('should return search suggestions for camera make (including null)', async () => {
      mocks.search.getCameraMakes.mockResolvedValue(['Nikon']);
      mocks.partner.getAll.mockResolvedValue([]);

      await expect(
        sut.getSearchSuggestions(authStub.user1, { includeNull: true, type: SearchSuggestionType.CAMERA_MAKE }),
      ).resolves.toEqual(['Nikon', null]);
      expect(mocks.search.getCameraMakes).toHaveBeenCalledWith([authStub.user1.user.id], expect.anything());
    });

    it('should return search suggestions for camera model', async () => {
      mocks.search.getCameraModels.mockResolvedValue(['Fujifilm X100VI']);
      mocks.partner.getAll.mockResolvedValue([]);

      await expect(
        sut.getSearchSuggestions(authStub.user1, { includeNull: false, type: SearchSuggestionType.CAMERA_MODEL }),
      ).resolves.toEqual(['Fujifilm X100VI']);
      expect(mocks.search.getCameraModels).toHaveBeenCalledWith([authStub.user1.user.id], expect.anything());
    });

    it('should return search suggestions for camera model (including null)', async () => {
      mocks.search.getCameraModels.mockResolvedValue(['Fujifilm X100VI']);
      mocks.partner.getAll.mockResolvedValue([]);

      await expect(
        sut.getSearchSuggestions(authStub.user1, { includeNull: true, type: SearchSuggestionType.CAMERA_MODEL }),
      ).resolves.toEqual(['Fujifilm X100VI', null]);
      expect(mocks.search.getCameraModels).toHaveBeenCalledWith([authStub.user1.user.id], expect.anything());
    });

    it('should return search suggestions for camera lens model', async () => {
      mocks.search.getCameraLensModels.mockResolvedValue(['10-24mm']);
      mocks.partner.getAll.mockResolvedValue([]);

      await expect(
        sut.getSearchSuggestions(authStub.user1, { includeNull: false, type: SearchSuggestionType.CAMERA_LENS_MODEL }),
      ).resolves.toEqual(['10-24mm']);
      expect(mocks.search.getCameraLensModels).toHaveBeenCalledWith([authStub.user1.user.id], expect.anything());
    });

    it('should return search suggestions for camera lens model (including null)', async () => {
      mocks.search.getCameraLensModels.mockResolvedValue(['10-24mm']);
      mocks.partner.getAll.mockResolvedValue([]);

      await expect(
        sut.getSearchSuggestions(authStub.user1, { includeNull: true, type: SearchSuggestionType.CAMERA_LENS_MODEL }),
      ).resolves.toEqual(['10-24mm', null]);
      expect(mocks.search.getCameraLensModels).toHaveBeenCalledWith([authStub.user1.user.id], expect.anything());
    });
  });

  describe('new shape routing', () => {
    it('should route a filter request to the V3 search and a flat request to the legacy search', async () => {
      const auth = AuthFactory.create();

      mocks.search.searchMetadataV3.mockResolvedValue({ hasNextPage: false, items: [] });
      await sut.searchMetadata(auth, { size: 250, filter: {} });
      expect(mocks.search.searchMetadataV3).toHaveBeenCalled();
      expect(mocks.search.searchMetadata).not.toHaveBeenCalled();

      mocks.search.searchMetadata.mockResolvedValue({ hasNextPage: false, items: [] });
      await sut.searchMetadata(auth, { size: 250, city: 'Oslo' });
      expect(mocks.search.searchMetadata).toHaveBeenCalled();
    });

    it('should route statistics, random, and smart filter requests to their V3 search', async () => {
      const auth = AuthFactory.create();

      mocks.search.searchStatisticsV3.mockResolvedValue({ total: 0 });
      await expect(sut.searchStatistics(auth, { filter: {} })).resolves.toEqual({ total: 0 });

      mocks.search.searchRandomV3.mockResolvedValue([]);
      await expect(sut.searchRandom(auth, { size: 250, filter: {} })).resolves.toEqual([]);

      mocks.search.searchSmartV3.mockResolvedValue({ hasNextPage: false, items: [] });
      mocks.machineLearning.encodeText.mockResolvedValue('[1, 2, 3]');
      await sut.searchSmart(auth, { size: 100, filter: {}, query: 'test' });
      expect(mocks.search.searchSmartV3).toHaveBeenCalledWith(
        { take: 100 },
        expect.objectContaining({ embedding: '[1, 2, 3]' }),
        expect.objectContaining({ lockedOwnerId: expect.any(String) }),
      );
    });

    it('should reject an invalid cursor', async () => {
      await expect(sut.searchMetadata(AuthFactory.create(), { size: 250, cursor: '???' })).rejects.toThrowError(
        new BadRequestException('Invalid cursor'),
      );
    });

    it('should reject an unelevated session whose filter could match locked assets', async () => {
      const filter = { visibility: { in: [AssetVisibility.Locked, AssetVisibility.Timeline] } };
      await expect(sut.searchMetadata(AuthFactory.create(), { size: 250, filter })).rejects.toBeInstanceOf(
        UnauthorizedException,
      );
    });

    it('should reject a shared link whose filter is not confined to albums everywhere', async () => {
      const auth = AuthFactory.from().sharedLink().build();
      const albumId = newUuid();

      await expect(sut.searchMetadata(auth, { size: 250, filter: {} })).rejects.toThrowError(
        new BadRequestException('Shared link access is only allowed in combination with an albumIds filter'),
      );

      await expect(
        sut.searchMetadata(auth, {
          size: 250,
          filter: { or: [{ albumIds: { any: [albumId] } }, { city: { eq: 'Oslo' } }] },
        }),
      ).rejects.toThrowError(
        new BadRequestException('Shared link access is only allowed in combination with an albumIds filter'),
      );
    });

    it('should allow a shared link when every branch is confined to a covered album', async () => {
      const auth = AuthFactory.from().sharedLink().build();
      const albumId = newUuid();

      mocks.access.album.checkSharedLinkAccess.mockResolvedValue(new Set([albumId]));
      mocks.search.searchMetadataV3.mockResolvedValue({ hasNextPage: false, items: [] });

      await expect(
        sut.searchMetadata(auth, { size: 250, filter: { or: [{ albumIds: { any: [albumId] } }] } }),
      ).resolves.toBeDefined();
      expect(mocks.search.searchMetadataV3).toHaveBeenCalled();
    });
  });

  // fork: page text
  // fork: meaning highlight
  describe('searchDescriptionPassages', () => {
    const query = 'quiet water';
    const [first, second, other] = [newUuid(), newUuid(), newUuid()];
    let model: { modelId: string; dimension: number; preprocessing?: string } | null;
    beforeEach(() => {
      const config = structuredClone(defaults);
      config.machineLearning.textEmbedding.enabled = true;
      vi.spyOn(sut, 'getConfig').mockResolvedValue(config);
      model = { modelId: 'local-model', dimension: 2, preprocessing: 'markers-v1' };
      mocks.systemMetadata.get.mockImplementation((key) =>
        Promise.resolve(key === SystemMetadataKey.DescriptionEmbeddingModel ? model : null),
      );
      mocks.textEmbedding.embed.mockResolvedValue('[1,0]');
      // a passage of "river" points the query's way, anything else away from it
      mocks.textEmbedding.embedMany.mockImplementation((_url, texts) =>
        Promise.resolve(texts.map((text) => (text.startsWith('river') ? [1, 0] : [0, 1]))),
      );
      mocks.access.asset.checkOwnerAccess.mockResolvedValue(new Set([first, second]));
      mocks.descriptionSearch.getPageTexts.mockResolvedValue([
        { assetId: first, description: page('stone', 'river') },
        { assetId: second, description: page('river', 'stone') },
      ]);
    });

    it('rejects requests when text embedding is disabled', async () => {
      vi.mocked(sut.getConfig).mockResolvedValue(structuredClone(defaults));
      await expect(sut.searchDescriptionPassages(authStub.user1, { query, assetIds: [first] })).rejects.toThrow(
        'Text embedding is not enabled',
      );
      expect(mocks.textEmbedding.embedMany).not.toHaveBeenCalled();
    });

    it('returns the closest passage of each page with offsets into the text as written', async () => {
      const { items } = await sut.searchDescriptionPassages(authStub.user1, { query, assetIds: [first, second] });
      const text = page('stone', 'river');
      expect(items).toEqual([
        {
          assetId: first,
          start: text.indexOf('river'),
          end: text.length,
          text: text.slice(text.indexOf('river')),
          score: 1,
        },
        {
          assetId: second,
          start: 0,
          end: text.indexOf(' river'),
          text: expect.stringMatching(/^river.*river\.$/),
          score: 1,
        },
      ]);
      expect(mocks.textEmbedding.embed).toHaveBeenCalledWith('http://immich-text-embedding:80', query);
      expect(mocks.textEmbedding.embedMany).toHaveBeenCalledTimes(1);
      expect(mocks.textEmbedding.embedMany.mock.calls[0][1]).toHaveLength(4);
    });

    it('only reads pages the caller may read, and locked ones only with elevated permission', async () => {
      await sut.searchDescriptionPassages(authStub.user1, { query, assetIds: [first, other, first] });
      expect(mocks.access.asset.checkOwnerAccess).toHaveBeenCalledWith(
        authStub.user1.user.id,
        new Set([first, other]),
        authStub.user1.session?.hasElevatedPermission,
      );
      expect(mocks.descriptionSearch.getPageTexts).toHaveBeenCalledWith([first], { withLocked: false });
    });

    it('returns nothing without embedding when no page is readable', async () => {
      mocks.access.asset.checkOwnerAccess.mockResolvedValue(new Set());
      mocks.descriptionSearch.getPageTexts.mockResolvedValue([]);
      await expect(sut.searchDescriptionPassages(authStub.user1, { query, assetIds: [other] })).resolves.toEqual({
        items: [],
      });
      expect(mocks.textEmbedding.embedMany).not.toHaveBeenCalled();
    });

    it('caches passage vectors per page text and model', async () => {
      await sut.searchDescriptionPassages(authStub.user1, { query, assetIds: [first, second] });
      await sut.searchDescriptionPassages(authStub.user1, { query: 'another', assetIds: [first, second] });
      expect(mocks.textEmbedding.embedMany).toHaveBeenCalledTimes(1);

      mocks.descriptionSearch.getPageTexts.mockResolvedValue([{ assetId: first, description: page('river', 'mud') }]);
      await sut.searchDescriptionPassages(authStub.user1, { query, assetIds: [first] });
      expect(mocks.textEmbedding.embedMany).toHaveBeenCalledTimes(2);

      model = { modelId: 'new-model', dimension: 2, preprocessing: 'markers-v1' };
      await sut.searchDescriptionPassages(authStub.user1, { query, assetIds: [first] });
      expect(mocks.textEmbedding.embedMany).toHaveBeenCalledTimes(3);
    });

    it('embeds in batches of 32', async () => {
      const long = Array.from({ length: 40 }, (_, index) => `${'word '.repeat(29)}end${index}.`).join(' ');
      mocks.descriptionSearch.getPageTexts.mockResolvedValue([{ assetId: first, description: long }]);
      await sut.searchDescriptionPassages(authStub.user1, { query, assetIds: [first] });
      expect(mocks.textEmbedding.embedMany.mock.calls.map(([, texts]) => texts.length)).toEqual([32, 8]);
    });

    it('rejects a query vector whose length is not the model dimension, and does not cache it', async () => {
      mocks.textEmbedding.embed.mockResolvedValueOnce('[1,0,0]');
      await expect(sut.searchDescriptionPassages(authStub.user1, { query, assetIds: [first] })).rejects.toThrow(
        'Text embedding returned a vector of length 3, but the model dimension is 2',
      );
      const { items } = await sut.searchDescriptionPassages(authStub.user1, { query, assetIds: [first] });
      expect(items).toHaveLength(1);
      expect(mocks.textEmbedding.embed).toHaveBeenCalledTimes(2);
    });

    it('rejects passage vectors whose length is not the model dimension, and does not cache them', async () => {
      mocks.textEmbedding.embedMany.mockImplementationOnce((_url, texts) =>
        Promise.resolve(texts.map(() => [1, 0, 0])),
      );
      await expect(sut.searchDescriptionPassages(authStub.user1, { query, assetIds: [first] })).rejects.toThrow(
        'Text embedding returned a vector of length 3, but the model dimension is 2',
      );
      const { items } = await sut.searchDescriptionPassages(authStub.user1, { query, assetIds: [first] });
      expect(items).toEqual([expect.objectContaining({ assetId: first, score: 1 })]);
      expect(mocks.textEmbedding.embedMany).toHaveBeenCalledTimes(2);
    });

    it('rejects when the embedding service changes vector length while vectors of the old length are cached', async () => {
      await sut.searchDescriptionPassages(authStub.user1, { query, assetIds: [first, second] });
      // the service now returns longer vectors: the cached query meets new passage vectors of another length
      mocks.textEmbedding.embedMany.mockImplementation((_url, texts) => Promise.resolve(texts.map(() => [1, 0, 0])));
      mocks.descriptionSearch.getPageTexts.mockResolvedValue([{ assetId: first, description: page('river', 'mud') }]);
      await expect(sut.searchDescriptionPassages(authStub.user1, { query, assetIds: [first] })).rejects.toThrow(
        'Text embedding returned a vector of length 3, but the model dimension is 2',
      );
      // the query vector of the first call was reused from the cache, so it is the cached one that met the new vectors
      expect(mocks.textEmbedding.embed).toHaveBeenCalledTimes(1);
    });
  });

  describe('searchDescriptionSemantic', () => {
    const dto = { size: 100, query: 'notebook thoughts' };
    let model: { modelId: string; dimension: number } | null;
    beforeEach(() => {
      const config = structuredClone(defaults);
      config.machineLearning.textEmbedding.enabled = true;
      vi.spyOn(sut, 'getConfig').mockResolvedValue(config);
      model = { modelId: 'local-model', dimension: 3 };
      mocks.systemMetadata.get.mockImplementation((key) =>
        Promise.resolve(key === SystemMetadataKey.DescriptionEmbeddingModel ? model : null),
      );
      mocks.textEmbedding.embed.mockResolvedValue('[1,2,3]');
      mocks.descriptionSearch.search.mockResolvedValue({ items: [], hasNextPage: false });
    });

    it('rejects searches when disabled', async () => {
      vi.mocked(sut.getConfig).mockResolvedValue(structuredClone(defaults));
      await expect(sut.searchDescriptionSemantic(authStub.user1, dto)).rejects.toThrow('Text embedding is not enabled');
      expect(mocks.textEmbedding.embed).not.toHaveBeenCalled();
    });

    it('requires an initialized model', async () => {
      model = null;
      await expect(sut.searchDescriptionSemantic(authStub.user1, dto)).rejects.toThrow(
        'Text embedding model is not initialized',
      );
      expect(mocks.textEmbedding.embed).not.toHaveBeenCalled();
    });

    it('searches with the owner scope and defaults to excluding locked assets', async () => {
      const result = await sut.searchDescriptionSemantic(authStub.user1, dto);
      expect(mocks.textEmbedding.embed).toHaveBeenCalledWith('http://immich-text-embedding:80', dto.query);
      expect(mocks.descriptionSearch.search).toHaveBeenCalledWith(
        { page: 1, size: 100 },
        {
          ...dto,
          embedding: '[1,2,3]',
          userIds: [authStub.user1.user.id],
          viewingUserId: authStub.user1.user.id,
          visibility: 'not-locked',
        },
      );
      expect(result.assets.nextPage).toBeNull();
    });

    it('maps assets and pagination', async () => {
      const asset = AssetFactory.create();
      mocks.descriptionSearch.search.mockResolvedValue({
        items: [{ ...getForAsset(asset), exifInfo: undefined, faces: undefined }],
        hasNextPage: true,
      });
      const result = await sut.searchDescriptionSemantic(authStub.user1, { ...dto, page: 2, size: 1 });
      expect(result.assets.items).toEqual([mapAsset(getForAsset(asset), { auth: authStub.user1 })]);
      expect(result.assets.nextPage).toBe('3');
      expect(mocks.descriptionSearch.search).toHaveBeenCalledWith({ page: 2, size: 1 }, expect.any(Object));
    });

    // fork: meaning highlight
    it('rejects a query vector whose length is not the model dimension before searching', async () => {
      mocks.textEmbedding.embed.mockResolvedValueOnce('[1,2]');
      await expect(sut.searchDescriptionSemantic(authStub.user1, dto)).rejects.toThrow(
        'Text embedding returned a vector of length 2, but the model dimension is 3',
      );
      expect(mocks.descriptionSearch.search).not.toHaveBeenCalled();
      await sut.searchDescriptionSemantic(authStub.user1, dto);
      expect(mocks.textEmbedding.embed).toHaveBeenCalledTimes(2);
    });

    it('caches query vectors per model and invalidates them when the model id changes', async () => {
      await sut.searchDescriptionSemantic(authStub.user1, dto);
      await sut.searchDescriptionSemantic(authStub.user1, dto);
      expect(mocks.textEmbedding.embed).toHaveBeenCalledTimes(1);
      model = { modelId: 'new-model', dimension: 3 };
      await sut.searchDescriptionSemantic(authStub.user1, dto);
      expect(mocks.textEmbedding.embed).toHaveBeenCalledTimes(2);
    });

    // fork: page text
    it('does not take the dimension lock for a search (same as smart search)', async () => {
      await sut.searchDescriptionSemantic(authStub.user1, dto);
      expect(mocks.database.withLock).not.toHaveBeenCalled();
      expect(mocks.descriptionSearch.search).toHaveBeenCalledOnce();
    });

    it('requires elevated permission for locked searches before embedding', async () => {
      await expect(
        sut.searchDescriptionSemantic(authStub.user1, { ...dto, visibility: AssetVisibility.Locked }),
      ).rejects.toThrow();
      expect(mocks.textEmbedding.embed).not.toHaveBeenCalled();
      expect(mocks.descriptionSearch.search).not.toHaveBeenCalled();
    });

    // fork: page text
    it('includes timeline partners for normal searches but only the owner for locked searches', async () => {
      const auth = AuthFactory.from().session({ hasElevatedPermission: true }).build();
      const partner = PartnerFactory.create({ sharedWithId: auth.user.id, inTimeline: true });
      mocks.partner.getAll.mockResolvedValue([getForPartner(partner)]); // fork: page text
      await sut.searchDescriptionSemantic(auth, dto);
      expect(mocks.descriptionSearch.search).toHaveBeenLastCalledWith(
        expect.any(Object),
        expect.objectContaining({
          userIds: [auth.user.id, partner.sharedById],
          visibility: undefined,
        }),
      );
      await sut.searchDescriptionSemantic(auth, { ...dto, visibility: AssetVisibility.Locked });
      expect(mocks.descriptionSearch.search).toHaveBeenLastCalledWith(
        expect.any(Object),
        expect.objectContaining({
          userIds: [auth.user.id],
          visibility: AssetVisibility.Locked,
        }),
      );
    });
  });

  describe('searchSmart', () => {
    beforeEach(() => {
      mocks.search.searchSmart.mockResolvedValue({ hasNextPage: false, items: [] });
      mocks.machineLearning.encodeText.mockResolvedValue('[1, 2, 3]');
    });

    it('should raise a BadRequestException if machine learning is disabled', async () => {
      mocks.systemMetadata.get.mockResolvedValue({
        machineLearning: { enabled: false },
      });

      await expect(sut.searchSmart(authStub.user1, { size: 100, query: 'test' })).rejects.toThrowError(
        new BadRequestException('Smart search is not enabled'),
      );
    });

    it('should raise a BadRequestException if smart search is disabled', async () => {
      mocks.systemMetadata.get.mockResolvedValue({
        machineLearning: { clip: { enabled: false } },
      });

      await expect(sut.searchSmart(authStub.user1, { size: 100, query: 'test' })).rejects.toThrowError(
        new BadRequestException('Smart search is not enabled'),
      );
    });

    it('should work', async () => {
      await sut.searchSmart(authStub.user1, { size: 100, query: 'test' });

      expect(mocks.machineLearning.encodeText).toHaveBeenCalledWith(
        'test',
        expect.objectContaining({ modelName: expect.any(String) }),
      );
      expect(mocks.search.searchSmart).toHaveBeenCalledWith(
        { page: 1, size: 100 },
        {
          query: 'test',
          size: 100,
          embedding: '[1, 2, 3]',
          userIds: [authStub.user1.user.id],
          viewingUserId: authStub.user1.user.id,
          visibility: 'not-locked',
        },
      );
    });

    it('should consider page and size parameters', async () => {
      await sut.searchSmart(authStub.user1, { query: 'test', page: 2, size: 50 });

      expect(mocks.machineLearning.encodeText).toHaveBeenCalledWith(
        'test',
        expect.objectContaining({ modelName: expect.any(String) }),
      );
      expect(mocks.search.searchSmart).toHaveBeenCalledWith(
        { page: 2, size: 50 },
        expect.objectContaining({ query: 'test', embedding: '[1, 2, 3]', userIds: [authStub.user1.user.id] }),
      );
    });

    it('should use clip model specified in config', async () => {
      mocks.systemMetadata.get.mockResolvedValue({
        machineLearning: { clip: { modelName: 'ViT-B-16-SigLIP__webli' } },
      });

      await sut.searchSmart(authStub.user1, { size: 100, query: 'test' });

      expect(mocks.machineLearning.encodeText).toHaveBeenCalledWith(
        'test',
        expect.objectContaining({ modelName: 'ViT-B-16-SigLIP__webli' }),
      );
    });

    it('should use language specified in request', async () => {
      await sut.searchSmart(authStub.user1, { size: 100, query: 'test', language: 'de' });

      expect(mocks.machineLearning.encodeText).toHaveBeenCalledWith(
        'test',
        expect.objectContaining({ language: 'de' }),
      );
    });
  });
});
