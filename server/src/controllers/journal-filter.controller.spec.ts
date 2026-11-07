// fork: journal filter - the `journal` query parameter on the timeline, sequence-neighbour and folder endpoints.
import request from 'supertest';
import { SequenceNeighbourController } from 'src/controllers/sequence-neighbour.controller.js';
import { TimelineController } from 'src/controllers/timeline.controller.js';
import { ViewController } from 'src/controllers/view.controller.js';
import { SequenceNeighbourService } from 'src/services/sequence-neighbour.service.js';
import { TimelineService } from 'src/services/timeline.service.js';
import { ViewService } from 'src/services/view.service.js';
import { ControllerContext, controllerSetup, mockBaseService } from 'test/utils.js';

describe('journal filter query parameter', () => {
  let ctx: ControllerContext;
  const timeline = mockBaseService(TimelineService);
  const sequence = mockBaseService(SequenceNeighbourService);
  const view = mockBaseService(ViewService);
  const id = '4b0b3fc5-6f3d-4f40-8b8e-6f1c5d5e8a11';

  beforeAll(async () => {
    ctx = await controllerSetup(TimelineController, [{ provide: TimelineService, useValue: timeline }]);
    return () => ctx.close();
  });

  beforeEach(() => {
    timeline.resetAllMocks();
    ctx.reset();
  });

  it('CRITICAL: no journal parameter leaves the timeline options without it', async () => {
    const { status } = await request(ctx.getHttpServer()).get('/timeline/buckets');
    expect(status).toBe(200);
    expect(Object.keys(timeline.getTimeBuckets.mock.calls[0][1])).not.toContain('journal');
  });

  it.each(['all', 'only', 'exclude'])('passes journal=%s to the timeline', async (journal) => {
    const { status } = await request(ctx.getHttpServer()).get('/timeline/buckets').query({ journal });
    expect(status).toBe(200);
    expect(timeline.getTimeBuckets).toHaveBeenCalledWith(undefined, expect.objectContaining({ journal }));

    await request(ctx.getHttpServer()).get('/timeline/bucket').query({ journal, timeBucket: '2024-01-01' });
    expect(timeline.getTimeBucket).toHaveBeenCalledWith(undefined, expect.objectContaining({ journal }));
  });

  it.each(['Journal', 'yes', 'ONLY'])('rejects journal=%s', async (journal) => {
    const { status } = await request(ctx.getHttpServer()).get('/timeline/buckets').query({ journal });
    expect(status).toBe(400);
  });

  describe('sequence neighbours and folders', () => {
    let other: ControllerContext;

    beforeAll(async () => {
      other = await controllerSetup(SequenceNeighbourController, [
        { provide: SequenceNeighbourService, useValue: sequence },
      ]);
      return () => other.close();
    });

    beforeEach(() => {
      sequence.resetAllMocks();
      other.reset();
    });

    it('passes the filter to the sequence-neighbour lookup (none by default)', async () => {
      await request(other.getHttpServer()).get(`/assets/${id}/sequence-neighbours`);
      expect(sequence.getNeighbours).toHaveBeenLastCalledWith(undefined, id, undefined);
      await request(other.getHttpServer()).get(`/assets/${id}/sequence-neighbours`).query({ journal: 'only' });
      expect(sequence.getNeighbours).toHaveBeenLastCalledWith(undefined, id, 'only');
      const { status } = await request(other.getHttpServer())
        .get(`/assets/${id}/sequence-neighbours`)
        .query({ journal: 'bad' });
      expect(status).toBe(400);
    });
  });

  describe('folders', () => {
    let folders: ControllerContext;

    beforeAll(async () => {
      folders = await controllerSetup(ViewController, [{ provide: ViewService, useValue: view }]);
      return () => folders.close();
    });

    beforeEach(() => {
      view.resetAllMocks();
      folders.reset();
    });

    it('keeps the path and passes the filter (none by default)', async () => {
      await request(folders.getHttpServer()).get('/view/folder').query({ path: '/photos' });
      expect(view.getAssetsByOriginalPath).toHaveBeenLastCalledWith(undefined, '/photos', undefined);
      await request(folders.getHttpServer()).get('/view/folder').query({ path: '/photos', journal: 'exclude' });
      expect(view.getAssetsByOriginalPath).toHaveBeenLastCalledWith(undefined, '/photos', 'exclude');
    });
  });
});
