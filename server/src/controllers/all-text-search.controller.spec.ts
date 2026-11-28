// fork: search expand - the album search's word-forms request must reach the service (the DTO keeps wordForms)
import request from 'supertest';
import { AllTextSearchController } from 'src/controllers/all-text-search.controller.js';
import { AllTextSearchService } from 'src/services/all-text-search.service.js';
import { ControllerContext, controllerSetup, mockBaseService } from 'test/utils.js';

describe(AllTextSearchController.name, () => {
  let ctx: ControllerContext;
  const service = mockBaseService(AllTextSearchService);

  beforeAll(async () => {
    ctx = await controllerSetup(AllTextSearchController, [{ provide: AllTextSearchService, useValue: service }]);
    return () => ctx.close();
  });

  beforeEach(() => {
    service.resetAllMocks();
    ctx.reset();
  });

  it('passes wordForms and the album scope through', async () => {
    const albumId = '4b33417b-c31b-4b5a-bae1-6d863443c24c';
    await request(ctx.getHttpServer())
      .post('/search/all-text')
      .send({ query: 'zest', albumIds: [albumId], pageTextOnly: true, wordForms: true });
    expect(service.search).toHaveBeenCalledWith(
      undefined,
      expect.objectContaining({ query: 'zest', albumIds: [albumId], pageTextOnly: true, wordForms: true }),
    );
  });

  // fork: search groups
  it('passes partialWords through', async () => {
    await request(ctx.getHttpServer()).post('/search/all-text').send({ query: 'bump', partialWords: true });
    expect(service.search).toHaveBeenCalledWith(
      undefined,
      expect.objectContaining({ query: 'bump', partialWords: true }),
    );
  });
});
