import { Injectable } from '@nestjs/common';
import type { ArgOf } from 'src/repositories/event.repository.js';
import type { JobOf, SystemMetadata } from 'src/types.js';
import { OnEvent, OnJob } from 'src/decorators.js';
import { SystemConfig } from 'src/dtos/config.dto.js';
import { DatabaseLock, ImmichWorker, JobName, JobStatus, QueueName, SystemMetadataKey, VectorIndex } from 'src/enum.js';
import { BaseService } from 'src/services/base.service.js';
import { batched, isTextEmbeddingEnabled } from 'src/utils/misc.js';
import { DESCRIPTION_EMBEDDING_PREPROCESSING, pageTextForEmbedding } from 'src/utils/page-text-markers.js'; // fork: search text

type ModelInfo = SystemMetadata[SystemMetadataKey.DescriptionEmbeddingModel];
// fork: search text - vectors from a different preprocessing are as incompatible as vectors from a different model
const sameModel = (a: ModelInfo | null | undefined, b: ModelInfo) =>
  a?.modelId === b.modelId && a.dimension === b.dimension && a.preprocessing === b.preprocessing;

@Injectable()
export class DescriptionEmbeddingService extends BaseService {
  private initialized?: { url: string; model: ModelInfo; checkedAt: number };
  private forcedRebuildQueued = false; // fork: search expand
  // Re-read TEI /info at most this often so a model swapped behind the same URL is noticed.
  private static readonly MODEL_RECHECK_MS = 60_000;

  @OnEvent({ name: 'ConfigInit', workers: [ImmichWorker.Microservices] })
  async onConfigInit({ newConfig }: ArgOf<'ConfigInit'>) {
    this.forcedRebuildQueued = false;
    await this.init(newConfig);
    // fork: search expand - catch up at startup on pages whose embedding was missed while the TEI sidecar was down
    // (embed jobs fail without it); missing ones only, and not when a full rebuild is already queued
    if (isTextEmbeddingEnabled(newConfig.machineLearning) && !this.forcedRebuildQueued) {
      try {
        await this.jobRepository.queue({ name: JobName.DescriptionEmbeddingQueueAll, data: { force: false } });
      } catch (error) {
        this.logger.warn('Unable to queue missing description embeddings at startup', error);
      }
    }
  }

  @OnEvent({ name: 'ConfigUpdate', workers: [ImmichWorker.Microservices], server: true })
  async onConfigUpdate({ oldConfig, newConfig }: ArgOf<'ConfigUpdate'>) {
    await this.init(newConfig, oldConfig);
  }

  private async init(newConfig: SystemConfig, oldConfig?: SystemConfig) {
    this.initialized = undefined;
    if (!isTextEmbeddingEnabled(newConfig.machineLearning)) {
      return;
    }

    try {
      await this.ensureModelInitialized(newConfig);
    } catch (error) {
      this.initialized = undefined;
      this.logger.warn('Unable to initialize description embedding model', error);
    }

    if (oldConfig && !isTextEmbeddingEnabled(oldConfig.machineLearning)) {
      try {
        await this.jobRepository.queue({ name: JobName.DescriptionEmbeddingQueueAll, data: { force: true } });
      } catch (error) {
        this.logger.warn('Unable to queue description embeddings after enabling the feature', error);
      }
    }
  }

  private isCacheFresh(url: string) {
    return (
      this.initialized?.url === url &&
      Date.now() - this.initialized.checkedAt < DescriptionEmbeddingService.MODEL_RECHECK_MS
    );
  }

  private async ensureModelInitialized(config: SystemConfig): Promise<ModelInfo> {
    const { url } = config.machineLearning.textEmbedding;
    if (this.isCacheFresh(url)) {
      return this.initialized!.model;
    }

    try {
      return await this.databaseRepository.withLock(DatabaseLock.DescriptionDimSize, async () => {
        if (this.isCacheFresh(url)) {
          return this.initialized!.model;
        }
        const info = await this.textEmbeddingRepository.getInfo(url);
        const model: ModelInfo = { ...info, preprocessing: DESCRIPTION_EMBEDDING_PREPROCESSING }; // fork: search text
        const stored = await this.systemMetadataRepository.get(SystemMetadataKey.DescriptionEmbeddingModel);
        const dimension = await this.databaseRepository.getDimensionSize('description_search');
        if (!sameModel(stored, model) || dimension !== model.dimension) {
          // fork: search text - a new text preprocessing alone (same model, same column) needs no vector DDL: the forced
          // rebuild below deletes the vectors once and re-embeds every page
          const preprocessingOnly =
            stored?.modelId === model.modelId && stored.dimension === model.dimension && dimension === model.dimension;
          if (!preprocessingOnly) {
            await this.databaseRepository.setDimensionSize(model.dimension, VectorIndex.Description);
          }
          // fork: search text - queue the rebuild before storing the new identity: if queueing fails, the next start
          // still sees the old identity and tries again, instead of keeping vectors that no longer match
          await this.jobRepository.queue({ name: JobName.DescriptionEmbeddingQueueAll, data: { force: true } });
          this.forcedRebuildQueued = true; // fork: search expand
          await this.systemMetadataRepository.set(SystemMetadataKey.DescriptionEmbeddingModel, model);
        }
        this.initialized = { url, model, checkedAt: Date.now() };
        return model;
      });
    } catch (error) {
      this.initialized = undefined;
      throw error;
    }
  }

  @OnJob({ name: JobName.DescriptionEmbeddingQueueAll, queue: QueueName.DescriptionEmbedding })
  async handleQueueAll({ force }: JobOf<JobName.DescriptionEmbeddingQueueAll>): Promise<JobStatus> {
    const config = await this.getConfig({ withCache: false });
    if (!isTextEmbeddingEnabled(config.machineLearning)) {
      return JobStatus.Skipped;
    }
    try {
      await this.ensureModelInitialized(config);
    } catch (error) {
      this.logger.warn('Unable to queue description embeddings: model initialization failed', error);
      return JobStatus.Failed;
    }

    if (force) {
      await this.databaseRepository.deleteAllDescriptionEmbeddings();
    }
    for await (const assets of batched(this.assetJobRepository.streamForDescriptionEmbedding(force))) {
      await this.jobRepository.queueAll(assets.map(({ id }) => ({ name: JobName.DescriptionEmbedding, data: { id } })));
    }
    return JobStatus.Success;
  }

  @OnJob({ name: JobName.DescriptionEmbedding, queue: QueueName.DescriptionEmbedding })
  async handleEmbed({ id }: JobOf<JobName.DescriptionEmbedding>): Promise<JobStatus> {
    const asset = await this.assetJobRepository.getForDescriptionEmbedding(id);
    if (!asset) {
      return JobStatus.Failed;
    }
    // fork: search text - embed the page without transcription markers or struck-through text
    const text = asset.description ? pageTextForEmbedding(asset.description) : '';
    if (!text) {
      await this.descriptionSearchRepository.delete(id);
      return JobStatus.Success;
    }

    const config = await this.getConfig({ withCache: true });
    if (!isTextEmbeddingEnabled(config.machineLearning)) {
      return JobStatus.Skipped;
    }
    try {
      const model = await this.ensureModelInitialized(config);
      const { url } = config.machineLearning.textEmbedding;
      const embedding = await this.textEmbeddingRepository.embed(url, text);

      // Same pattern as SmartInfoService.handleEncodeClip: wait out an index rebuild, then re-validate the model.
      if (this.databaseRepository.isBusy(DatabaseLock.DescriptionDimSize)) {
        this.logger.verbose('Waiting for description embedding dimension size to be updated');
        await this.databaseRepository.wait(DatabaseLock.DescriptionDimSize);
      }
      // A newer edit or clear may have landed while TEI was busy: never write a vector for stale text.
      const latest = await this.assetJobRepository.getForDescriptionEmbedding(id);
      if (!latest?.description?.trim()) {
        await this.descriptionSearchRepository.delete(id);
        return JobStatus.Skipped;
      }
      if (latest.description !== asset.description) {
        return JobStatus.Skipped;
      }

      const stored = await this.systemMetadataRepository.get(SystemMetadataKey.DescriptionEmbeddingModel);
      const latestConfig = await this.getConfig({ withCache: true });
      if (
        !sameModel(stored, model) ||
        latestConfig.machineLearning.textEmbedding.url !== url ||
        !isTextEmbeddingEnabled(latestConfig.machineLearning)
      ) {
        this.initialized = undefined;
        return JobStatus.Skipped;
      }

      await this.descriptionSearchRepository.upsert(id, embedding);
      return JobStatus.Success;
    } catch (error) {
      this.initialized = undefined;
      throw error;
    }
  }
}
