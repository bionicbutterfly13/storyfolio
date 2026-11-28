import { Mocked, vitest } from 'vitest';
import type { RepositoryInterface } from 'src/types.js';
import { DescriptionSearchRepository } from 'src/repositories/description-search.repository.js';

export const newDescriptionSearchRepositoryMock = (): Mocked<RepositoryInterface<DescriptionSearchRepository>> => ({
  upsert: vitest.fn(),
  delete: vitest.fn(),
  search: vitest.fn(),
  getPageTexts: vitest.fn(), // fork: meaning highlight
});
