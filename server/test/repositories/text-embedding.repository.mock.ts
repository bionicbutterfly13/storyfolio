import { Mocked, vitest } from 'vitest';
import type { RepositoryInterface } from 'src/types.js';
import { TextEmbeddingRepository } from 'src/repositories/text-embedding.repository.js';

export const newTextEmbeddingRepositoryMock = (): Mocked<RepositoryInterface<TextEmbeddingRepository>> => ({
  embed: vitest.fn(),
  getInfo: vitest.fn(),
  isHealthy: vitest.fn(),
});
