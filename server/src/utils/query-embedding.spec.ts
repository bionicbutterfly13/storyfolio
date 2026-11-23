// fork: query prefix
import { getQueryInstruction } from 'src/utils/query-embedding.js';

describe('getQueryInstruction', () => {
  it.each([
    'BAAI/bge-small-en',
    'BAAI/bge-base-en',
    'BAAI/bge-large-en',
    'BAAI/bge-small-en-v1.5',
    'BAAI/bge-base-en-v1.5',
    'BAAI/bge-large-en-v1.5',
  ])('returns the BGE instruction for %s', (id) => {
    expect(getQueryInstruction(id)).toBe('Represent this sentence for searching relevant passages: ');
  });

  it.each([
    '',
    'local-model',
    'BAAI/bge-m3',
    'BAAI/bge-base-zh-v1.5',
    'BAAI/bge-base-en-v1.5-extra',
    'sentence-transformers/all-MiniLM-L6-v2',
  ])('returns an empty string for %j', (id) => {
    expect(getQueryInstruction(id)).toBe('');
  });
});
