// fork: journal graph
import request from 'supertest';
import { JournalGraphController } from 'src/controllers/journal-graph.controller.js';
import { Permission } from 'src/enum.js';
import { JournalGraphService } from 'src/services/journal-graph.service.js';
import { errorDto } from 'test/medium/responses.js';
import { ControllerContext, controllerSetup, mockBaseService } from 'test/utils.js';

describe(JournalGraphController.name, () => {
  let ctx: ControllerContext;
  const service = mockBaseService(JournalGraphService);
  const assetId = '4b33417b-c31b-4b5a-bae1-6d863443c24c';

  beforeAll(async () => {
    ctx = await controllerSetup(JournalGraphController, [{ provide: JournalGraphService, useValue: service }]);
    return () => ctx.close();
  });

  beforeEach(() => {
    service.resetAllMocks();
    ctx.reset();
  });

  const expectAuthenticated = () =>
    expect(ctx.authenticate).toHaveBeenCalledWith(
      expect.objectContaining({
        metadata: expect.objectContaining({ permission: Permission.AssetRead, sharedLinkRoute: false }),
      }),
    );

  describe('GET /journal-graph/status', () => {
    it('is an authenticated asset read route', async () => {
      await request(ctx.getHttpServer()).get('/journal-graph/status');
      expectAuthenticated();
      expect(service.getStatus).toHaveBeenCalledWith(undefined);
    });
  });

  describe('GET /journal-graph/assets/:id', () => {
    it('is an authenticated asset read route', async () => {
      await request(ctx.getHttpServer()).get(`/journal-graph/assets/${assetId}`);
      expectAuthenticated();
      expect(service.getAsset).toHaveBeenCalledWith(undefined, assetId);
    });

    it('requires a valid id', async () => {
      const { status, body } = await request(ctx.getHttpServer()).get('/journal-graph/assets/123');
      expect(status).toBe(400);
      expect(body).toEqual(errorDto.validationError([{ path: ['id'], message: 'Invalid UUID' }]));
    });
  });

  describe('GET /journal-graph/entities/:id', () => {
    it('is an authenticated asset read route with a numeric id', async () => {
      await request(ctx.getHttpServer()).get('/journal-graph/entities/42');
      expectAuthenticated();
      expect(service.getEntity).toHaveBeenCalledWith(undefined, 42);
    });

    it.each(['-2147483648', '2147483647'])('accepts the int32 id %s', async (id) => {
      const { status } = await request(ctx.getHttpServer()).get(`/journal-graph/entities/${id}`);
      expect(status).toBe(200);
      expect(service.getEntity).toHaveBeenCalledWith(undefined, Number(id));
    });

    it.each(['abc', '1.5', '-2147483649', '2147483648'])('rejects the id %s', async (id) => {
      const { status } = await request(ctx.getHttpServer()).get(`/journal-graph/entities/${id}`);
      expect(status).toBe(400);
      expect(service.getEntity).not.toHaveBeenCalled();
    });
  });

  describe('POST /journal-graph/entities/:id/pages', () => {
    it('is an authenticated asset read route and defaults the size', async () => {
      const { status } = await request(ctx.getHttpServer()).post('/journal-graph/entities/7/pages').send({});
      expect(status).toBe(200);
      expectAuthenticated();
      expect(service.getEntityPages).toHaveBeenCalledWith(undefined, 7, { size: 100 });
    });

    it('passes the options through', async () => {
      await request(ctx.getHttpServer())
        .post('/journal-graph/entities/7/pages')
        .send({ page: 2, size: 250, withEntityId: 3, order: 'desc', withExif: true });
      expect(service.getEntityPages).toHaveBeenCalledWith(undefined, 7, {
        page: 2,
        size: 250,
        withEntityId: 3,
        order: 'desc',
        withExif: true,
      });
    });

    it.each([
      [{ size: 251 }, 'size'],
      [{ size: 0 }, 'size'],
      [{ page: 0 }, 'page'],
      [{ withEntityId: 'x' }, 'withEntityId'],
      [{ order: 'up' }, 'order'],
    ])('rejects %j', async (body, field) => {
      const { status, body: response } = await request(ctx.getHttpServer())
        .post('/journal-graph/entities/7/pages')
        .send(body);
      expect(status).toBe(400);
      expect(response.errors).toEqual([expect.objectContaining({ path: [field] })]);
    });
  });

  describe('POST /journal-graph/search', () => {
    it('is an authenticated asset read route that trims the query', async () => {
      const { status } = await request(ctx.getHttpServer()).post('/journal-graph/search').send({ query: '  ann  ' });
      expect(status).toBe(200);
      expectAuthenticated();
      expect(service.search).toHaveBeenCalledWith(undefined, { query: 'ann', size: 100 });
    });

    it('passes the options through', async () => {
      await request(ctx.getHttpServer())
        .post('/journal-graph/search')
        .send({ query: 'ann', page: 2, size: 5, albumId: assetId, withExif: true, order: 'desc' });
      expect(service.search).toHaveBeenCalledWith(undefined, {
        query: 'ann',
        page: 2,
        size: 5,
        albumId: assetId,
        withExif: true,
        order: 'desc',
      });
    });

    it('has no option to leave out whole-word matches (the web de-duplicates the groups)', async () => {
      await request(ctx.getHttpServer())
        .post('/journal-graph/search')
        .send({ query: 'ann', excludeWholeWordMatches: true });
      expect(service.search).toHaveBeenCalledWith(undefined, { query: 'ann', size: 100 });
    });

    it.each([
      [{}, 'query'],
      [{ query: ' '.repeat(3) }, 'query'],
      [{ query: 'a'.repeat(201) }, 'query'],
      [{ query: 'ann', size: 251 }, 'size'],
      [{ query: 'ann', albumId: 'abc' }, 'albumId'],
      [{ query: 'ann', order: 'up' }, 'order'],
    ])('rejects %j', async (body, field) => {
      const { status, body: response } = await request(ctx.getHttpServer()).post('/journal-graph/search').send(body);
      expect(status).toBe(400);
      expect(response.errors).toEqual([expect.objectContaining({ path: [field] })]);
      expect(service.search).not.toHaveBeenCalled();
    });
  });
});
