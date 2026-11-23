// fork: query prefix
const BGE_QUERY_INSTRUCTION = 'Represent this sentence for searching relevant passages: ';
const BGE_ENGLISH_RETRIEVAL_MODEL = /^BAAI\/bge-(?:small|base|large)-en(?:-v1\.5)?$/;

/** Query instruction to prepend to search queries (never to stored passages); empty for models without a known convention. */
export const getQueryInstruction = (modelId: string): string =>
  BGE_ENGLISH_RETRIEVAL_MODEL.test(modelId) ? BGE_QUERY_INSTRUCTION : '';
