// fork: journal graph
import { BadRequestException, NotFoundException } from '@nestjs/common';
import { Mocked } from 'vitest';
import { mapAsset } from 'src/dtos/asset-response.dto.js';
import { AssetOrder } from 'src/enum.js';
import { JournalGraphReader } from 'src/repositories/journal-graph.repository.js';
import { JournalGraphService } from 'src/services/journal-graph.service.js';
import { AssetFactory } from 'test/factories/asset.factory.js';
import { PartnerFactory } from 'test/factories/partner.factory.js';
import { authStub } from 'test/fixtures/auth.stub.js';
import { getForAsset } from 'test/mappers.js';
import { newUuid } from 'test/small.factory.js';
import { ServiceMocks, automock, newTestService } from 'test/utils.js';

const ann = { id: 1, type: 'person', name: 'Ann Example', kind: 'friend', note: null };
const town = { id: 3, type: 'place', name: 'Sample Town', kind: 'town', note: null };

describe(JournalGraphService.name, () => {
  let sut: JournalGraphService;
  let mocks: ServiceMocks;
  const auth = authStub.user1;
  const scope = { userId: auth.user.id, userIds: [auth.user.id], withLocked: false, albumId: undefined };

  let graph: Mocked<JournalGraphReader>;

  beforeEach(() => {
    ({ sut, mocks } = newTestService(JournalGraphService));
    // every request reads through one snapshot (JournalGraphRepository.read)
    graph = automock(JournalGraphReader, { strict: false }) as unknown as Mocked<JournalGraphReader>;
    graph.timelinePartnerIds.mockResolvedValue([]);
    graph.hasElevatedSession.mockResolvedValue(false);
    mocks.journalGraph.read.mockImplementation((read) => read(graph as unknown as JournalGraphReader));
  });

  it('reads every request through one snapshot', async () => {
    graph.hasVisibleGraph.mockResolvedValue(true);
    await sut.getStatus(auth);
    expect(mocks.journalGraph.read).toHaveBeenCalledTimes(1);
    expect(graph.timelinePartnerIds).toHaveBeenCalledWith(auth.user.id);
  });

  describe('getStatus', () => {
    it("is available when the caller's visible pages hold any of the graph", async () => {
      graph.hasVisibleGraph.mockResolvedValue(true);
      await expect(sut.getStatus(auth)).resolves.toEqual({ available: true });
      expect(graph.hasVisibleGraph).toHaveBeenCalledWith(scope);
      graph.hasVisibleGraph.mockResolvedValue(false);
      await expect(sut.getStatus(auth)).resolves.toEqual({ available: false });
    });
  });

  describe('getAsset', () => {
    it('requires read access to the page', async () => {
      const id = newUuid();
      await expect(sut.getAsset(auth, id)).rejects.toBeInstanceOf(BadRequestException);
      expect(graph.getAssetGraph).not.toHaveBeenCalled();
    });

    it('maps entities and relations of a page the caller may read', async () => {
      const id = newUuid();
      mocks.access.asset.checkOwnerAccess.mockResolvedValue(new Set([id]));
      graph.getAssetGraph.mockResolvedValue({
        entities: [{ ...ann, nameOnPage: 'Ann', unsure: false, pageCount: 4 }],
        relations: [
          {
            id: 7,
            type: 'lived_in',
            start: '2000',
            end: null,
            whenText: 'that winter',
            unsure: true,
            srcId: 1,
            srcType: 'person',
            srcName: 'Ann Example',
            dstId: 3,
            dstType: 'place',
            dstName: 'Sample Town',
          },
        ],
      });

      await expect(sut.getAsset(auth, id)).resolves.toEqual({
        entities: [{ ...ann, nameOnPage: 'Ann', unsure: false, pageCount: 4 }],
        relations: [
          {
            id: 7,
            type: 'lived_in',
            src: { id: 1, type: 'person', name: 'Ann Example' },
            dst: { id: 3, type: 'place', name: 'Sample Town' },
            start: '2000',
            end: null,
            whenText: 'that winter',
            unsure: true,
          },
        ],
      });
      expect(graph.getAssetGraph).toHaveBeenCalledWith(id, scope);
    });

    it('takes locked access from the session row in the snapshot, not from the authentication', async () => {
      const id = newUuid();
      const elevated = authStub.adminWithElevatedPermission;
      mocks.access.asset.checkOwnerAccess.mockResolvedValue(new Set([id]));
      graph.getAssetGraph.mockResolvedValue({ entities: [], relations: [] });
      // relocked since authentication
      await sut.getAsset(elevated, id);
      expect(graph.hasElevatedSession).toHaveBeenCalledWith(elevated.user.id, elevated.session!.id);
      expect(graph.getAssetGraph).toHaveBeenCalledWith(id, expect.objectContaining({ withLocked: false }));
    });

    it('has no locked access without a session (API key or shared link)', async () => {
      const id = newUuid();
      const withApiKey = { ...authStub.adminWithElevatedPermission, apiKey: { id: 'key', permissions: [] } } as never;
      mocks.access.asset.checkOwnerAccess.mockResolvedValue(new Set([id]));
      graph.getAssetGraph.mockResolvedValue({ entities: [], relations: [] });
      await sut.getAsset(withApiKey, id);
      expect(graph.hasElevatedSession).toHaveBeenCalledWith(authStub.adminWithElevatedPermission.user.id, undefined);
    });

    it('counts locked pages while the session is elevated', async () => {
      const id = newUuid();
      graph.hasElevatedSession.mockResolvedValue(true);
      mocks.access.asset.checkOwnerAccess.mockResolvedValue(new Set([id]));
      graph.getAssetGraph.mockResolvedValue({ entities: [], relations: [] });
      await sut.getAsset(authStub.adminWithElevatedPermission, id);
      expect(graph.getAssetGraph).toHaveBeenCalledWith(id, {
        userId: authStub.adminWithElevatedPermission.user.id,
        userIds: [authStub.adminWithElevatedPermission.user.id],
        withLocked: true,
        albumId: undefined,
      });
    });

    it('counts the pages of partners who share their timeline, as the text search does', async () => {
      const id = newUuid();
      const partner = PartnerFactory.create({ sharedWithId: auth.user.id, inTimeline: true });
      // looked up inside the request's snapshot
      graph.timelinePartnerIds.mockResolvedValue([partner.sharedById]);
      mocks.access.asset.checkOwnerAccess.mockResolvedValue(new Set([id]));
      graph.getAssetGraph.mockResolvedValue({ entities: [], relations: [] });
      await sut.getAsset(auth, id);
      expect(graph.getAssetGraph).toHaveBeenCalledWith(id, {
        ...scope,
        userIds: [auth.user.id, partner.sharedById],
      });
    });
  });

  describe('getEntity', () => {
    it('is not found without a visible page', async () => {
      graph.getEntity.mockResolvedValue(undefined);
      graph.getConnections.mockResolvedValue([]);
      await expect(sut.getEntity(auth, 1)).rejects.toBeInstanceOf(NotFoundException);
    });

    it('maps the entity and its connections, relation types in a stable order', async () => {
      graph.getEntity.mockResolvedValue({
        ...ann,
        aliases: ['Annie'],
        pageCount: 4,
        firstDate: '2001-01-01',
        lastDate: '2001-05-01',
      });
      graph.getConnections.mockResolvedValue([
        {
          ...town,
          pageCount: 3,
          firstDate: '2001-01-01',
          lastDate: '2001-03-01',
          types: [
            { type: 'visited', outgoing: true },
            { type: 'lived_in', outgoing: false },
            { type: 'lived_in', outgoing: true },
          ],
        },
      ]);

      await expect(sut.getEntity(auth, 1)).resolves.toEqual({
        ...ann,
        aliases: ['Annie'],
        pageCount: 4,
        firstDate: '2001-01-01',
        lastDate: '2001-05-01',
        connections: [
          {
            entity: { id: 3, type: 'place', name: 'Sample Town', kind: 'town' },
            types: [
              { type: 'lived_in', outgoing: true },
              { type: 'lived_in', outgoing: false },
              { type: 'visited', outgoing: true },
            ],
            pageCount: 3,
            firstDate: '2001-01-01',
            lastDate: '2001-03-01',
          },
        ],
      });
      expect(graph.getEntity).toHaveBeenCalledWith(1, scope);
      expect(graph.getConnections).toHaveBeenCalledWith(1, scope);
    });
  });

  describe('getEntityPages', () => {
    it('maps assets the way the description search does, with the next page', async () => {
      const asset = AssetFactory.create();
      graph.getEntityPages.mockResolvedValue({
        items: [{ ...getForAsset(asset), exifInfo: undefined, faces: undefined }],
        hasNextPage: true,
        total: 3,
      });

      const result = await sut.getEntityPages(auth, 1, { page: 2, size: 1, withEntityId: 3, order: 'desc' as never });
      expect(result).toEqual({
        assets: { items: [mapAsset(getForAsset(asset), { auth })], nextPage: '3' },
        total: 3,
      });
      expect(graph.getEntityPages).toHaveBeenCalledWith(
        1,
        scope,
        { page: 2, size: 1, order: 'desc', withExif: undefined },
        3,
      );
      expect(graph.getEntity).not.toHaveBeenCalled();
    });

    it('defaults to the first page, oldest first', async () => {
      graph.getEntityPages.mockResolvedValue({ items: [], hasNextPage: false, total: 0 });
      graph.getEntity.mockResolvedValue({
        ...ann,
        aliases: [],
        pageCount: 1,
        firstDate: null,
        lastDate: null,
      });
      await expect(sut.getEntityPages(auth, 1, { size: 100, withEntityId: 9 })).resolves.toEqual({
        assets: { items: [], nextPage: null },
        total: 0,
      });
      expect(graph.getEntityPages).toHaveBeenCalledWith(
        1,
        scope,
        { page: 1, size: 100, order: 'asc', withExif: undefined },
        9,
      );
    });

    it('is not found when the entity has no visible page', async () => {
      graph.getEntityPages.mockResolvedValue({ items: [], hasNextPage: false, total: 0 });
      graph.getEntity.mockResolvedValue(undefined);
      await expect(sut.getEntityPages(auth, 1, { size: 100 })).rejects.toBeInstanceOf(NotFoundException);
    });
  });

  describe('search', () => {
    beforeEach(() => {
      graph.findEntities.mockResolvedValue([{ ...ann, pageCount: 4 }]);
      graph.searchPages.mockResolvedValue({ items: [], hasNextPage: false, total: 0 });
    });

    it('lists the named entities and their pages', async () => {
      const asset = AssetFactory.create();
      graph.searchPages.mockResolvedValue({
        items: [{ ...getForAsset(asset), exifInfo: undefined, faces: undefined }],
        hasNextPage: false,
        total: 1,
      });
      await expect(sut.search(auth, { query: 'ann', size: 100 })).resolves.toEqual({
        entities: [{ ...ann, pageCount: 4 }],
        assets: { items: [mapAsset(getForAsset(asset), { auth })], nextPage: null },
        total: 1,
      });
      expect(graph.findEntities).toHaveBeenCalledWith('ann', scope);
      expect(graph.searchPages).toHaveBeenCalledWith([1], scope, {
        order: 'asc',
        page: 1,
        size: 100,
        withExif: undefined,
      });
    });

    it('orders the pages newest first on request', async () => {
      await sut.search(auth, { query: 'ann', size: 10, page: 2, order: AssetOrder.Desc });
      expect(graph.searchPages).toHaveBeenCalledWith([1], scope, {
        page: 2,
        size: 10,
        order: 'desc',
        withExif: undefined,
      });
    });

    it('requires read access to the album', async () => {
      const albumId = newUuid();
      await expect(sut.search(auth, { query: 'ann', size: 100, albumId })).rejects.toBeInstanceOf(BadRequestException);
      expect(graph.findEntities).not.toHaveBeenCalled();

      mocks.access.album.checkOwnerAccess.mockResolvedValue(new Set([albumId]));
      await sut.search(auth, { query: 'ann', size: 100, albumId, page: 2 });
      // an album search counts every page of the album, whoever owns it (the all-text album search)
      expect(graph.findEntities).toHaveBeenCalledWith('ann', { ...scope, userIds: undefined, albumId });
      expect(graph.searchPages).toHaveBeenCalledWith(
        [1],
        { ...scope, userIds: undefined, albumId },
        { page: 2, size: 100, order: 'asc', withExif: undefined },
      );
    });
  });
});
