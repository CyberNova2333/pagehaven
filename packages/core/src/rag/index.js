// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Pagehaven · 页间 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
export { buildStoryChunks, extractQueryTerms } from './chunker.js';
export { embedLocalHash, LOCAL_HASH_MODEL_ID } from './embed-hash.js';
export { parseVocabTxt, WordPieceTokenizer } from './tokenizer.js';
export { l2Normalize, quantizeSQ8, dotSQ8, kmeansSpherical } from './vector.js';
export {
  RAG_MAGIC,
  RAG_FORMAT_VERSION,
  RAG_HEADER_BYTES,
  RAG_FLAG_IVF,
  modelIdHashBytes,
  decodeRagMetaTable,
  encodeRagIndex,
  parseRagHeader,
  assertRagModelMatch,
  decodeRagFlat,
  searchRagFlat,
  parseRagIvfDirectory,
  selectIvfClusters,
  scanIvfClusterBytes,
} from './format.js';
export { fuseRrf } from './hybrid.js';
