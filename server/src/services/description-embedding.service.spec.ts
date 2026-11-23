import { vi } from 'vitest';
import { SystemConfig, defaults } from 'src/dtos/config.dto.js';
import { DatabaseLock, JobName, JobStatus, SystemMetadataKey, VectorIndex } from 'src/enum.js';
import { DescriptionEmbeddingService } from 'src/services/description-embedding.service.js';
import { DESCRIPTION_EMBEDDING_PREPROCESSING } from 'src/utils/page-text-markers.js'; // fork: search text
import { ServiceMocks, makeStream, newTestService } from 'test/utils.js';

describe(DescriptionEmbeddingService.name, () => {
  let sut: DescriptionEmbeddingService;
  let mocks: ServiceMocks;
  let config: SystemConfig;
  const info = { modelId: 'local-model', dimension: 3 };
  const model = { ...info, preprocessing: DESCRIPTION_EMBEDDING_PREPROCESSING }; // fork: search text
  const asset = { id: 'asset-id', description: 'Notebook page' };

  beforeEach(() => {
    ({ sut, mocks } = newTestService(DescriptionEmbeddingService));
    config = structuredClone(defaults);
    config.machineLearning.textEmbedding.enabled = true;
    vi.spyOn(sut, 'getConfig').mockImplementation(() => Promise.resolve(config));
    mocks.textEmbedding.getInfo.mockResolvedValue(info);
    mocks.textEmbedding.embed.mockResolvedValue('[1,2,3]');
    mocks.systemMetadata.get.mockResolvedValue(model);
    mocks.database.getDimensionSize.mockResolvedValue(3);
    mocks.assetJob.getForDescriptionEmbedding.mockResolvedValue(asset);
    mocks.assetJob.streamForDescriptionEmbedding.mockReturnValue(makeStream([asset]));
  });

  it('skips nonempty descriptions and queue-all when disabled', async () => {
    config.machineLearning.textEmbedding.enabled = false;
    await expect(sut.handleEmbed({ id: asset.id })).resolves.toBe(JobStatus.Skipped);
    await expect(sut.handleQueueAll({})).resolves.toBe(JobStatus.Skipped);
    expect(mocks.textEmbedding.getInfo).not.toHaveBeenCalled();
    expect(mocks.textEmbedding.embed).not.toHaveBeenCalled();
  });

  it.each(['', null, ' '.repeat(3)])(
    'deletes empty description %s even when disabled without contacting TEI',
    async (description) => {
      config.machineLearning.textEmbedding.enabled = false;
      mocks.assetJob.getForDescriptionEmbedding.mockResolvedValue({ ...asset, description });
      await expect(sut.handleEmbed({ id: asset.id })).resolves.toBe(JobStatus.Success);
      expect(mocks.descriptionSearch.delete).toHaveBeenCalledWith(asset.id);
      expect(mocks.textEmbedding.getInfo).not.toHaveBeenCalled();
      expect(mocks.textEmbedding.embed).not.toHaveBeenCalled();
    },
  );

  it('embeds and upserts while caching successful model initialization', async () => {
    await expect(sut.handleEmbed({ id: asset.id })).resolves.toBe(JobStatus.Success);
    await expect(sut.handleEmbed({ id: asset.id })).resolves.toBe(JobStatus.Success);
    expect(mocks.textEmbedding.getInfo).toHaveBeenCalledTimes(1);
    expect(mocks.textEmbedding.embed).toHaveBeenCalledWith('http://immich-text-embedding:80', asset.description);
    expect(mocks.descriptionSearch.upsert).toHaveBeenCalledWith(asset.id, '[1,2,3]');
  });

  it('resizes and queues a forced rebuild when the model changes at the same dimension', async () => {
    mocks.systemMetadata.get.mockResolvedValue({ modelId: 'old-model', dimension: 3 });
    await sut.onConfigInit({ newConfig: config });
    expect(mocks.database.withLock).toHaveBeenCalledWith(DatabaseLock.DescriptionDimSize, expect.any(Function));
    expect(mocks.database.setDimensionSize).toHaveBeenCalledWith(3, VectorIndex.Description);
    expect(mocks.systemMetadata.set).toHaveBeenCalledWith(SystemMetadataKey.DescriptionEmbeddingModel, model);
    expect(mocks.job.queue).toHaveBeenCalledWith({ name: JobName.DescriptionEmbeddingQueueAll, data: { force: true } });
    // fork: search expand - the full rebuild covers the missing pages; no second (missing-only) queue-all
    expect(mocks.job.queue).toHaveBeenCalledTimes(1);
  });

  // fork: search text
  it('queues one forced rebuild, without vector DDL, when only the text preprocessing changed', async () => {
    mocks.systemMetadata.get.mockResolvedValue(info);
    await sut.onConfigInit({ newConfig: config });
    expect(mocks.database.setDimensionSize).not.toHaveBeenCalled();
    expect(mocks.database.deleteAllDescriptionEmbeddings).not.toHaveBeenCalled();
    expect(mocks.systemMetadata.set).toHaveBeenCalledWith(SystemMetadataKey.DescriptionEmbeddingModel, model);
    expect(mocks.job.queue).toHaveBeenCalledTimes(1);
    expect(mocks.job.queue).toHaveBeenCalledWith({ name: JobName.DescriptionEmbeddingQueueAll, data: { force: true } });

    // the queued rebuild deletes the vectors exactly once
    await expect(sut.handleQueueAll({ force: true })).resolves.toBe(JobStatus.Success);
    expect(mocks.database.deleteAllDescriptionEmbeddings).toHaveBeenCalledTimes(1);
    expect(mocks.database.setDimensionSize).not.toHaveBeenCalled();
  });

  // fork: search text
  it('keeps the old identity when queueing the rebuild fails, so the next start queues it again', async () => {
    mocks.systemMetadata.get.mockResolvedValue(info);
    mocks.job.queue.mockRejectedValueOnce(new Error('queue down'));
    await sut.onConfigInit({ newConfig: config });
    expect(mocks.systemMetadata.set).not.toHaveBeenCalled();

    mocks.job.queue.mockClear();
    await sut.onConfigInit({ newConfig: config });
    expect(mocks.job.queue).toHaveBeenCalledWith({ name: JobName.DescriptionEmbeddingQueueAll, data: { force: true } });
    expect(mocks.systemMetadata.set).toHaveBeenCalledWith(SystemMetadataKey.DescriptionEmbeddingModel, model);
  });

  // fork: search text
  it('still resizes when the model changes along with the preprocessing', async () => {
    mocks.systemMetadata.get.mockResolvedValue({ modelId: 'old-model', dimension: 3 });
    await sut.onConfigInit({ newConfig: config });
    expect(mocks.database.setDimensionSize).toHaveBeenCalledWith(3, VectorIndex.Description);
    expect(mocks.job.queue).toHaveBeenCalledTimes(1);
  });

  // fork: search text
  it('embeds the page without transcription markers or struck-through text', async () => {
    const page = { ...asset, description: 'He turned [?] on [strike]the[/strike] light [crossed out: lamp].' };
    mocks.assetJob.getForDescriptionEmbedding.mockResolvedValue(page);
    await expect(sut.handleEmbed({ id: asset.id })).resolves.toBe(JobStatus.Success);
    expect(mocks.textEmbedding.embed).toHaveBeenCalledWith('http://immich-text-embedding:80', 'He turned on light.');
  });

  // fork: search text
  it('deletes the embedding of a page that holds only markers', async () => {
    mocks.assetJob.getForDescriptionEmbedding.mockResolvedValue({
      ...asset,
      description: '[illegible] [?]\n[cut off]',
    });
    await expect(sut.handleEmbed({ id: asset.id })).resolves.toBe(JobStatus.Success);
    expect(mocks.descriptionSearch.delete).toHaveBeenCalledWith(asset.id);
    expect(mocks.textEmbedding.embed).not.toHaveBeenCalled();
  });

  // fork: search expand - pages described while the TEI sidecar was down have no embedding; startup catches up
  it('queues the missing embeddings (no rebuild) at startup when the model is unchanged', async () => {
    await sut.onConfigInit({ newConfig: config });
    expect(mocks.job.queue).toHaveBeenCalledTimes(1);
    expect(mocks.job.queue).toHaveBeenCalledWith({
      name: JobName.DescriptionEmbeddingQueueAll,
      data: { force: false },
    });
  });

  it('still queues the startup catch-up when TEI is not up yet, and not when the feature is off', async () => {
    mocks.textEmbedding.getInfo.mockRejectedValueOnce(new Error('TEI unavailable'));
    await sut.onConfigInit({ newConfig: config });
    expect(mocks.job.queue).toHaveBeenCalledWith({
      name: JobName.DescriptionEmbeddingQueueAll,
      data: { force: false },
    });

    mocks.job.queue.mockClear();
    config.machineLearning.textEmbedding.enabled = false;
    await sut.onConfigInit({ newConfig: config });
    expect(mocks.job.queue).not.toHaveBeenCalled();
  });

  it('swallows ConfigInit failures and retries initialization on the next job', async () => {
    mocks.textEmbedding.getInfo.mockRejectedValueOnce(new Error('TEI unavailable'));
    await expect(sut.onConfigInit({ newConfig: config })).resolves.toBeUndefined();
    expect(mocks.logger.warn).toHaveBeenCalled();
    await expect(sut.handleEmbed({ id: asset.id })).resolves.toBe(JobStatus.Success);
    expect(mocks.textEmbedding.getInfo).toHaveBeenCalledTimes(2);
  });

  it('skips a stale vector when the description changed while TEI was embedding', async () => {
    mocks.assetJob.getForDescriptionEmbedding
      .mockResolvedValueOnce(asset)
      .mockResolvedValueOnce({ ...asset, description: 'rewritten page' });
    await expect(sut.handleEmbed({ id: asset.id })).resolves.toBe(JobStatus.Skipped);
    expect(mocks.descriptionSearch.upsert).not.toHaveBeenCalled();
  });

  it('deletes instead of writing when the description was cleared while TEI was embedding', async () => {
    mocks.assetJob.getForDescriptionEmbedding
      .mockResolvedValueOnce(asset)
      .mockResolvedValueOnce({ ...asset, description: '' });
    await expect(sut.handleEmbed({ id: asset.id })).resolves.toBe(JobStatus.Skipped);
    expect(mocks.descriptionSearch.delete).toHaveBeenCalledWith(asset.id);
    expect(mocks.descriptionSearch.upsert).not.toHaveBeenCalled();
  });

  it('re-reads TEI /info once the cached model identity is older than a minute', async () => {
    await sut.onConfigInit({ newConfig: config });
    expect(mocks.textEmbedding.getInfo).toHaveBeenCalledTimes(1);
    await sut.handleEmbed({ id: asset.id });
    expect(mocks.textEmbedding.getInfo).toHaveBeenCalledTimes(1);
    const now = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 61_000);
    try {
      await sut.handleEmbed({ id: asset.id });
      expect(mocks.textEmbedding.getInfo).toHaveBeenCalledTimes(2);
    } finally {
      now.mockRestore();
    }
  });

  it('skips an embedding when a busy model lock completes with a different model', async () => {
    mocks.database.isBusy.mockReturnValue(true);
    mocks.systemMetadata.get.mockResolvedValueOnce(model).mockResolvedValue({ modelId: 'replacement', dimension: 3 });
    await expect(sut.handleEmbed({ id: asset.id })).resolves.toBe(JobStatus.Skipped);
    expect(mocks.database.wait).toHaveBeenCalledWith(DatabaseLock.DescriptionDimSize);
    expect(mocks.descriptionSearch.upsert).not.toHaveBeenCalled();
  });

  it('forces deletion before queuing streamed assets', async () => {
    await expect(sut.handleQueueAll({ force: true })).resolves.toBe(JobStatus.Success);
    expect(mocks.database.deleteAllDescriptionEmbeddings).toHaveBeenCalledOnce();
    expect(mocks.assetJob.streamForDescriptionEmbedding).toHaveBeenCalledWith(true);
    expect(mocks.job.queueAll).toHaveBeenCalledWith([{ name: JobName.DescriptionEmbedding, data: { id: asset.id } }]);
  });

  it('fails queue-all without deleting embeddings when model initialization fails', async () => {
    mocks.textEmbedding.getInfo.mockRejectedValue(new Error('TEI unavailable'));
    await expect(sut.handleQueueAll({ force: true })).resolves.toBe(JobStatus.Failed);
    expect(mocks.database.deleteAllDescriptionEmbeddings).not.toHaveBeenCalled();
    expect(mocks.logger.warn).toHaveBeenCalled();
  });

  it('queues a forced rebuild on disabled-to-enabled even when the model is unchanged', async () => {
    const oldConfig = structuredClone(config);
    oldConfig.machineLearning.textEmbedding.enabled = false;
    await sut.onConfigUpdate({ oldConfig, newConfig: config });
    expect(mocks.job.queue).toHaveBeenCalledWith({ name: JobName.DescriptionEmbeddingQueueAll, data: { force: true } });
  });

  it('still queues the enabling transition when TEI is temporarily unavailable', async () => {
    const oldConfig = structuredClone(config);
    oldConfig.machineLearning.textEmbedding.enabled = false;
    mocks.textEmbedding.getInfo.mockRejectedValue(new Error('offline'));
    await expect(sut.onConfigUpdate({ oldConfig, newConfig: config })).resolves.toBeUndefined();
    expect(mocks.job.queue).toHaveBeenCalledWith({ name: JobName.DescriptionEmbeddingQueueAll, data: { force: true } });
  });

  it('resizes when the stored model matches but the database dimension does not', async () => {
    mocks.database.getDimensionSize.mockResolvedValue(768);
    await sut.onConfigInit({ newConfig: config });
    expect(mocks.database.setDimensionSize).toHaveBeenCalledWith(3, VectorIndex.Description);
    expect(mocks.systemMetadata.set).toHaveBeenCalledWith(SystemMetadataKey.DescriptionEmbeddingModel, model);
  });

  it('queues only missing descriptions without truncating on a normal run', async () => {
    await expect(sut.handleQueueAll({ force: false })).resolves.toBe(JobStatus.Success);
    expect(mocks.assetJob.streamForDescriptionEmbedding).toHaveBeenCalledWith(false);
    expect(mocks.database.deleteAllDescriptionEmbeddings).not.toHaveBeenCalled();
    expect(mocks.job.queueAll).toHaveBeenCalledWith([{ name: JobName.DescriptionEmbedding, data: { id: asset.id } }]);
  });

  it('invalidates initialization on config updates', async () => {
    await sut.onConfigInit({ newConfig: config });
    await sut.onConfigUpdate({ oldConfig: config, newConfig: config });
    expect(mocks.textEmbedding.getInfo).toHaveBeenCalledTimes(2);
  });

  it('invalidates initialization after an embedding failure', async () => {
    mocks.textEmbedding.embed.mockRejectedValueOnce(new Error('offline'));
    await expect(sut.handleEmbed({ id: asset.id })).rejects.toThrow('offline');
    await expect(sut.handleEmbed({ id: asset.id })).resolves.toBe(JobStatus.Success);
    expect(mocks.textEmbedding.getInfo).toHaveBeenCalledTimes(2);
  });

  it('re-validates the stored model after embedding and writes without taking the lock', async () => {
    await sut.onConfigInit({ newConfig: config });
    mocks.database.withLock.mockClear();
    await expect(sut.handleEmbed({ id: asset.id })).resolves.toBe(JobStatus.Success);
    expect(mocks.database.withLock).not.toHaveBeenCalled();
    expect(mocks.systemMetadata.get).toHaveBeenCalledWith(SystemMetadataKey.DescriptionEmbeddingModel);
    expect(mocks.descriptionSearch.upsert).toHaveBeenCalledOnce();
  });
});
