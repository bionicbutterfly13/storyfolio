import { BadRequestException, Injectable } from '@nestjs/common';
import { LRUMap } from 'mnemonist';
import { createHash } from 'node:crypto'; // fork: meaning highlight
import { AssetMapOptions, AssetResponseDto, MapAsset, mapAsset } from 'src/dtos/asset-response.dto.js';
import { AuthDto } from 'src/dtos/auth.dto.js';
import { SystemConfig } from 'src/dtos/config.dto.js';
import { PersonResponseDto, mapPerson } from 'src/dtos/person.dto.js';
import {
  DescriptionPassagesDto, // fork: meaning highlight
  DescriptionPassagesResponseDto, // fork: meaning highlight
  DescriptionSemanticSearchDto, // fork: page text
  LargeAssetSearchDto,
  MetadataSearchDto,
  PlacesResponseDto,
  RandomSearchDto,
  SearchFilter,
  SearchPeopleDto,
  SearchPlacesDto,
  SearchResponseDto,
  SearchStatisticsResponseDto,
  SearchSuggestionRequestDto,
  SearchSuggestionType,
  SmartSearchDto,
  StatisticsSearchDto,
  isFullyAlbumConfined,
  isNewShapeRequest,
  mapPlaces,
} from 'src/dtos/search.dto.js';
import { AssetOrder, AssetVisibility, Permission, SystemMetadataKey } from 'src/enum.js'; // fork: page text
import { AssetSearchScope } from 'src/repositories/search.repository.js';
import { BaseService } from 'src/services/base.service.js';
import { requireElevatedPermission } from 'src/utils/access.js';
import { getMyPartnerIds } from 'src/utils/asset.util.js';
import { journalFilterFor } from 'src/utils/journal-filter.js'; // fork: journal filter
import { isSmartSearchEnabled, isTextEmbeddingEnabled } from 'src/utils/misc.js'; // fork: page text
import { PAGE_PASSAGES_VERSION, type PagePassage, dot, splitPagePassages } from 'src/utils/page-passages.js'; // fork: meaning highlight
import { decodeSearchCursor, encodeSearchCursor } from 'src/utils/search-cursor.js';
import { applyLockedVisibilityPolicy, collectFilterIds } from 'src/utils/search-filter.js';

@Injectable()
export class SearchService extends BaseService {
  private embeddingCache = new LRUMap<string, string>(100);
  // fork: meaning highlight - passage vectors per (model, preprocessing, asset, page text); ~7 passages of 768 floats
  // per page, so 1000 pages is about 20 MB
  private passageCache = new LRUMap<string, { passages: PagePassage[]; vectors: Float32Array[] }>(1000);
  private static readonly PASSAGE_BATCH_SIZE = 32; // TEI's default max_client_batch_size

  async searchPerson(auth: AuthDto, dto: SearchPeopleDto): Promise<PersonResponseDto[]> {
    const people = await this.personRepository.getByName(auth.user.id, dto.name, { withHidden: dto.withHidden });
    return people.map((person) => mapPerson(person));
  }

  async searchPlaces(dto: SearchPlacesDto): Promise<PlacesResponseDto[]> {
    const places = await this.searchRepository.searchPlaces(dto.name);
    return places.map((place) => mapPlaces(place));
  }

  async getExploreData(auth: AuthDto) {
    const options = { maxFields: 12, minAssetsPerField: 5 };

    const cities = await this.assetRepository.getAssetIdByCity(auth.user.id, options);
    const cityAssets = await this.assetRepository.getByIdsWithAllRelationsButStacks(
      cities.items.map(({ data }) => data),
      auth.user.id,
    );
    const cityItems = cityAssets.map((asset) => ({ value: asset.exifInfo!.city!, data: mapAsset(asset, { auth }) }));

    const recents = await this.assetRepository.getRecentlyCreatedAssetIds(auth.user.id, options.maxFields);
    const recentAssets = await this.assetRepository.getByIdsWithAllRelationsButStacks(
      recents.items.map((item) => item.data),
      auth.user.id,
    );
    const recentItems = recentAssets.map((asset) => ({
      value: asset.createdAt.toISOString(),
      data: mapAsset(asset, { auth }),
    }));

    return [
      { fieldName: cities.fieldName, items: cityItems },
      { fieldName: recents.fieldName, items: recentItems },
    ];
  }

  async searchMetadata(auth: AuthDto, dto: MetadataSearchDto): Promise<SearchResponseDto> {
    if (isNewShapeRequest(dto)) {
      return this.searchMetadataV3(auth, dto);
    }

    if (dto.visibility === AssetVisibility.Locked) {
      requireElevatedPermission(auth);
    }

    let checksum: Buffer | undefined;
    if (dto.checksum) {
      const encoding = dto.checksum.length === 28 ? 'base64' : 'hex';
      checksum = Buffer.from(dto.checksum, encoding);
    }

    let userIds: string[] | undefined;

    if (dto.albumIds && dto.albumIds.length > 0) {
      await this.requireAccess({ auth, ids: dto.albumIds, permission: Permission.AlbumRead });
    } else if (auth.sharedLink) {
      throw new BadRequestException('Shared link access is only allowed in combination with an albumIds filter');
    } else {
      userIds = await this.getUserIdsToSearch(auth, dto.visibility);
    }

    const page = dto.page ?? 1;
    const size = dto.size;
    const { hasNextPage, items } = await this.searchRepository.searchMetadata(
      { page, size },
      {
        ...dto,
        journal: journalFilterFor(auth, dto.journal, dto), // fork: journal filter
        checksum,
        visibility: dto.visibility ?? (auth.session?.hasElevatedPermission ? undefined : 'not-locked'),
        userIds,
        viewingUserId: auth.user.id,
        orderDirection: dto.order ?? AssetOrder.Desc,
      },
    );

    return this.mapResponse(items, { auth }, { nextPage: hasNextPage ? (page + 1).toString() : null });
  }

  async searchStatistics(auth: AuthDto, dto: StatisticsSearchDto): Promise<SearchStatisticsResponseDto> {
    if (isNewShapeRequest(dto)) {
      return this.searchStatisticsV3(auth, dto);
    }

    const userIds = await this.getUserIdsToSearch(auth, dto.visibility);
    if (dto.visibility === AssetVisibility.Locked) {
      requireElevatedPermission(auth);
    }

    return await this.searchRepository.searchStatistics({
      ...dto,
      journal: journalFilterFor(auth, dto.journal, dto), // fork: journal filter
      visibility: dto.visibility ?? (auth.session?.hasElevatedPermission ? undefined : 'not-locked'),
      userIds,
      viewingUserId: auth.user.id,
    });
  }

  async searchRandom(auth: AuthDto, dto: RandomSearchDto): Promise<AssetResponseDto[]> {
    if (isNewShapeRequest(dto)) {
      return this.searchRandomV3(auth, dto);
    }

    if (dto.visibility === AssetVisibility.Locked) {
      requireElevatedPermission(auth);
    }

    const userIds = await this.getUserIdsToSearch(auth, dto.visibility);
    const items = await this.searchRepository.searchRandom(dto.size, {
      ...dto,
      journal: journalFilterFor(auth, dto.journal, dto), // fork: journal filter
      visibility: dto.visibility ?? (auth.session?.hasElevatedPermission ? undefined : 'not-locked'),
      userIds,
      viewingUserId: auth.user.id,
    });
    return items.map((item) => mapAsset(item, { auth }));
  }

  async searchLargeAssets(auth: AuthDto, dto: LargeAssetSearchDto): Promise<AssetResponseDto[]> {
    if (dto.visibility === AssetVisibility.Locked) {
      requireElevatedPermission(auth);
    }

    const userIds = await this.getUserIdsToSearch(auth, dto.visibility);
    const items = await this.searchRepository.searchLargeAssets(dto.size, {
      ...dto,
      journal: journalFilterFor(auth, dto.journal, dto), // fork: journal filter
      visibility: dto.visibility ?? (auth.session?.hasElevatedPermission ? undefined : 'not-locked'),
      userIds,
      viewingUserId: auth.user.id,
    });
    return items.map((item) => mapAsset(item, { auth }));
  }

  async searchSmart(auth: AuthDto, dto: SmartSearchDto): Promise<SearchResponseDto> {
    if (isNewShapeRequest(dto)) {
      return this.searchSmartV3(auth, dto);
    }

    if (dto.visibility === AssetVisibility.Locked) {
      requireElevatedPermission(auth);
    }

    const { machineLearning } = await this.getConfig({ withCache: false });
    if (!isSmartSearchEnabled(machineLearning)) {
      throw new BadRequestException('Smart search is not enabled');
    }

    const userIds = this.getUserIdsToSearch(auth, dto.visibility);
    const embedding = await this.resolveEmbedding(auth, dto, machineLearning);
    const page = dto.page ?? 1;
    const size = dto.size;
    const { hasNextPage, items } = await this.searchRepository.searchSmart(
      { page, size },
      {
        ...dto,
        journal: journalFilterFor(auth, dto.journal, dto), // fork: journal filter
        userIds: await userIds,
        viewingUserId: auth.user.id,
        embedding,
        visibility: dto.visibility ?? (auth.session?.hasElevatedPermission ? undefined : 'not-locked'),
      },
    );

    return this.mapResponse(items, { auth }, { nextPage: hasNextPage ? (page + 1).toString() : null });
  }

  // fork: page text
  async searchDescriptionSemantic(auth: AuthDto, dto: DescriptionSemanticSearchDto): Promise<SearchResponseDto> {
    if (dto.visibility === AssetVisibility.Locked) {
      requireElevatedPermission(auth);
    }

    const { machineLearning } = await this.getConfig({ withCache: false });
    if (!isTextEmbeddingEnabled(machineLearning)) {
      throw new BadRequestException('Text embedding is not enabled');
    }
    const model = await this.systemMetadataRepository.get(SystemMetadataKey.DescriptionEmbeddingModel);
    if (!model) {
      throw new BadRequestException('Text embedding model is not initialized');
    }

    const userIds = await this.getUserIdsToSearch(auth, dto.visibility);
    const embedding = await this.getDescriptionQueryEmbedding(machineLearning.textEmbedding.url, model, dto.query);
    const page = dto.page ?? 1;
    const size = dto.size;
    // Same pattern as searchSmart: no lock; a model swap in flight surfaces as a transient query error.
    const { hasNextPage, items } = await this.descriptionSearchRepository.search(
      { page, size },
      {
        ...dto,
        journal: journalFilterFor(auth, dto.journal, dto), // fork: journal filter
        userIds,
        viewingUserId: auth.user.id,
        embedding,
        visibility: dto.visibility ?? (auth.session?.hasElevatedPermission ? undefined : 'not-locked'),
      },
    );
    return this.mapResponse(items, { auth }, { nextPage: hasNextPage ? (page + 1).toString() : null });
  }

  // fork: page text - the query vector of a description-semantic search, cached per model and URL
  private async getDescriptionQueryEmbedding(
    url: string,
    model: { modelId: string; dimension: number },
    query: string,
  ) {
    const key = JSON.stringify(['description', model.modelId, model.dimension, url, query]);
    let embedding = this.embeddingCache.get(key);
    if (!embedding) {
      embedding = await this.textEmbeddingRepository.embed(url, query);
      SearchService.checkVectorLength((JSON.parse(embedding) as number[]).length, model); // fork: meaning highlight
      this.embeddingCache.set(key, embedding);
    }
    return embedding;
  }

  // fork: meaning highlight - a vector is checked before it is cached, so the caches (keyed by model and dimension)
  // only ever hold vectors of the model's dimension, and query and passage vectors always have the same length
  private static checkVectorLength(length: number, model: { dimension: number }) {
    if (length !== model.dimension) {
      throw new BadRequestException(
        `Text embedding returned a vector of length ${length}, but the model dimension is ${model.dimension}`,
      );
    }
  }

  /**
   * fork: meaning highlight - for each asset, the passage of its page text closest in meaning to the query (pages
   * have one embedding each, so the related-by-meaning results cannot say which part matched). Passages are embedded
   * with the same model as the pages and cached per page text; assets the caller cannot read, or without page text,
   * are left out.
   */
  async searchDescriptionPassages(auth: AuthDto, dto: DescriptionPassagesDto): Promise<DescriptionPassagesResponseDto> {
    const { machineLearning } = await this.getConfig({ withCache: true });
    if (!isTextEmbeddingEnabled(machineLearning)) {
      throw new BadRequestException('Text embedding is not enabled');
    }
    const model = await this.systemMetadataRepository.get(SystemMetadataKey.DescriptionEmbeddingModel);
    if (!model) {
      throw new BadRequestException('Text embedding model is not initialized');
    }

    const requested = [...new Set(dto.assetIds)];
    const allowed = await this.checkAccess({ auth, ids: requested, permission: Permission.AssetRead });
    const pages = await this.descriptionSearchRepository.getPageTexts(
      requested.filter((id) => allowed.has(id)),
      { withLocked: !!auth.session?.hasElevatedPermission },
    );
    if (pages.length === 0) {
      return { items: [] };
    }

    const { url } = machineLearning.textEmbedding;
    const [queryEmbedding, passagesByAsset] = await Promise.all([
      this.getDescriptionQueryEmbedding(url, model, dto.query),
      this.getPagePassages(url, model, pages),
    ]);
    const queryVector = JSON.parse(queryEmbedding) as number[];

    const textById = new Map(pages.map((page) => [page.assetId, page.description]));
    const items: DescriptionPassagesResponseDto['items'] = [];
    for (const assetId of requested) {
      const entry = passagesByAsset.get(assetId);
      const description = textById.get(assetId);
      if (!entry || description === undefined || entry.passages.length === 0) {
        continue;
      }
      let best = 0;
      let bestScore = -Infinity;
      for (const [index, vector] of entry.vectors.entries()) {
        const score = dot(queryVector, vector);
        if (score <= bestScore) {
          continue;
        }
        best = index;
        bestScore = score;
      }
      const { start, end } = entry.passages[best];
      items.push({ assetId, start, end, text: description.slice(start, end), score: bestScore });
    }
    return { items };
  }

  private async getPagePassages(
    url: string,
    model: { modelId: string; dimension: number; preprocessing?: string },
    pages: Array<{ assetId: string; description: string }>,
  ) {
    const result = new Map<string, { passages: PagePassage[]; vectors: Float32Array[] }>();
    const missing: Array<{ key: string; assetId: string; passages: PagePassage[] }> = [];
    for (const { assetId, description } of pages) {
      const hash = createHash('sha1').update(description).digest('hex');
      const key = JSON.stringify([
        model.modelId,
        model.dimension,
        model.preprocessing,
        url,
        PAGE_PASSAGES_VERSION,
        assetId,
        hash,
      ]);
      const cached = this.passageCache.get(key);
      if (cached) {
        result.set(assetId, cached);
      } else {
        missing.push({ key, assetId, passages: splitPagePassages(description) });
      }
    }

    const texts = missing.flatMap(({ passages }) => passages.map(({ text }) => text));
    const batches: string[][] = [];
    for (let index = 0; index < texts.length; index += SearchService.PASSAGE_BATCH_SIZE) {
      batches.push(texts.slice(index, index + SearchService.PASSAGE_BATCH_SIZE));
    }
    // one batch at a time, so parallel requests do not overload a CPU-only sidecar
    const flat: Float32Array[] = [];
    for (const batch of batches) {
      const embedded = await this.textEmbeddingRepository.embedMany(url, batch);
      for (const vector of embedded) {
        SearchService.checkVectorLength(vector.length, model);
      }
      flat.push(...embedded.map((vector) => Float32Array.from(vector)));
    }

    let offset = 0;
    for (const { key, assetId, passages } of missing) {
      const entry = { passages, vectors: flat.slice(offset, offset + passages.length) };
      offset += passages.length;
      this.passageCache.set(key, entry);
      result.set(assetId, entry);
    }
    return result;
  }

  async getAssetsByCity(auth: AuthDto): Promise<AssetResponseDto[]> {
    const userIds = await this.getUserIdsToSearch(auth);
    const assets = await this.searchRepository.getAssetsByCity(userIds);
    return assets.map((asset) => mapAsset(asset));
  }

  async getSearchSuggestions(auth: AuthDto, dto: SearchSuggestionRequestDto) {
    const userIds = await this.getUserIdsToSearch(auth);
    const suggestions = await this.getSuggestions(userIds, dto);
    if (dto.includeNull) {
      suggestions.push(null);
    }
    return suggestions;
  }

  private getSuggestions(userIds: string[], dto: SearchSuggestionRequestDto): Promise<Array<string | null>> {
    switch (dto.type) {
      case SearchSuggestionType.COUNTRY: {
        return this.searchRepository.getCountries(userIds);
      }
      case SearchSuggestionType.STATE: {
        return this.searchRepository.getStates(userIds, dto);
      }
      case SearchSuggestionType.CITY: {
        return this.searchRepository.getCities(userIds, dto);
      }
      case SearchSuggestionType.CAMERA_MAKE: {
        return this.searchRepository.getCameraMakes(userIds, dto);
      }
      case SearchSuggestionType.CAMERA_MODEL: {
        return this.searchRepository.getCameraModels(userIds, dto);
      }
      case SearchSuggestionType.CAMERA_LENS_MODEL: {
        return this.searchRepository.getCameraLensModels(userIds, dto);
      }
      default: {
        return Promise.resolve([]);
      }
    }
  }

  private async searchMetadataV3(auth: AuthDto, dto: MetadataSearchDto): Promise<SearchResponseDto> {
    const { filter, scope } = await this.resolveSearchScopeV3(auth, dto);

    const { offset } = decodeSearchCursor(dto.cursor);
    const size = dto.size;
    const { hasNextPage, items } = await this.searchRepository.searchMetadataV3(
      { take: size, skip: offset },
      {
        filter,
        withExif: dto.withExif,
        withPeople: dto.withPeople,
        withStacked: dto.withStacked,
        order: dto.orderBy,
        journal: journalFilterFor(auth, dto.journal), // fork: journal filter
      },
      scope,
    );

    return this.mapResponse(items, { auth }, { nextCursor: hasNextPage ? encodeSearchCursor(offset + size) : null });
  }

  private async searchStatisticsV3(auth: AuthDto, dto: StatisticsSearchDto): Promise<SearchStatisticsResponseDto> {
    const { filter, scope } = await this.resolveSearchScopeV3(auth, dto);
    return this.searchRepository.searchStatisticsV3({ filter, journal: journalFilterFor(auth, dto.journal) }, scope); // fork: journal filter
  }

  private async searchRandomV3(auth: AuthDto, dto: RandomSearchDto): Promise<AssetResponseDto[]> {
    const { filter, scope } = await this.resolveSearchScopeV3(auth, dto);
    const items = await this.searchRepository.searchRandomV3(
      dto.size,
      {
        filter,
        withExif: dto.withExif,
        withPeople: dto.withPeople,
        withStacked: dto.withStacked,
        journal: journalFilterFor(auth, dto.journal), // fork: journal filter
      },
      scope,
    );
    return items.map((item) => mapAsset(item, { auth }));
  }

  private async searchSmartV3(auth: AuthDto, dto: SmartSearchDto): Promise<SearchResponseDto> {
    const { machineLearning } = await this.getConfig({ withCache: false });
    if (!isSmartSearchEnabled(machineLearning)) {
      throw new BadRequestException('Smart search is not enabled');
    }

    const [{ filter, scope }, embedding] = await Promise.all([
      this.resolveSearchScopeV3(auth, dto),
      this.resolveEmbedding(auth, dto, machineLearning),
    ]);

    // no cursor until a rank-aware pagination strategy for smart search is decided
    const { items } = await this.searchRepository.searchSmartV3(
      { take: dto.size },
      { filter, withExif: dto.withExif, embedding, journal: journalFilterFor(auth, dto.journal) }, // fork: journal filter
      scope,
    );

    return this.mapResponse(items, { auth });
  }

  private async resolveSearchScopeV3(
    auth: AuthDto,
    dto: { filter?: SearchFilter },
  ): Promise<{ filter: SearchFilter; scope: AssetSearchScope }> {
    const filter = dto.filter ?? {};
    const effectiveFilter = applyLockedVisibilityPolicy(auth, filter);

    const fullyConfined = isFullyAlbumConfined(filter);
    // a shared link visitor does not have a universe, so there every branch must be confined
    if (auth.sharedLink && !fullyConfined) {
      throw new BadRequestException('Shared link access is only allowed in combination with an albumIds filter');
    }

    const albumIds = collectFilterIds(filter, 'albumIds');
    const [userIds] = await Promise.all([
      // a fully confined filter searches albums only, so the unused universe can skip the partner lookup
      fullyConfined ? [auth.user.id] : this.getUserIdsToSearch(auth),
      albumIds.length > 0 ? this.requireAccess({ auth, ids: albumIds, permission: Permission.AlbumRead }) : undefined,
    ]);

    return { filter: effectiveFilter, scope: { userIds, lockedOwnerId: auth.user.id, viewingUserId: auth.user.id } };
  }

  private async resolveEmbedding(
    auth: AuthDto,
    dto: SmartSearchDto,
    machineLearning: SystemConfig['machineLearning'],
  ): Promise<string> {
    if (dto.query) {
      const key = machineLearning.clip.modelName + dto.query + dto.language;
      let embedding = this.embeddingCache.get(key);
      if (!embedding) {
        embedding = await this.machineLearningRepository.encodeText(dto.query, {
          modelName: machineLearning.clip.modelName,
          language: dto.language,
        });
        this.embeddingCache.set(key, embedding);
      }
      return embedding;
    }

    if (dto.queryAssetId) {
      await this.requireAccess({ auth, permission: Permission.AssetRead, ids: [dto.queryAssetId] });
      const getEmbeddingResponse = await this.searchRepository.getEmbedding(dto.queryAssetId);
      const assetEmbedding = getEmbeddingResponse?.embedding;
      if (!assetEmbedding) {
        throw new BadRequestException(`Asset ${dto.queryAssetId} has no embedding`);
      }
      return assetEmbedding;
    }

    throw new BadRequestException('Either `query` or `queryAssetId` must be set');
  }

  private async getUserIdsToSearch(auth: AuthDto, visibility?: AssetVisibility): Promise<string[]> {
    // Locked assets are personal. Never include partner IDs, regardless of A's elevated session.
    if (visibility === AssetVisibility.Locked) {
      return [auth.user.id];
    }
    const partnerIds = await getMyPartnerIds({
      userId: auth.user.id,
      repository: this.partnerRepository,
      timelineEnabled: true,
    });
    return [auth.user.id, ...partnerIds];
  }

  private mapResponse(
    assets: MapAsset[],
    options: AssetMapOptions,
    page: { nextPage?: string | null; nextCursor?: string | null } = {},
  ): SearchResponseDto {
    return {
      albums: { total: 0, count: 0, items: [], facets: [] },
      assets: {
        total: assets.length,
        count: assets.length,
        items: assets.map((asset) => mapAsset(asset, options)),
        facets: [],
        nextPage: page.nextPage ?? null,
        nextCursor: page.nextCursor ?? null,
      },
    };
  }
}
