// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Pagehaven · 页间 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
export { PROGRESS_PREFIX, readOrderedChapterKeysBySeries, buildSpoilerAllowlist } from './spoiler.js';
export { retrieveStoryWindows, hydrateWindowFromDb } from './retrieve-lexical.js';
export { buildRagPrompt } from './prompt.js';
export {
  BYOK_STORAGE_KEY,
  validateByokEndpoint,
  loadByokSettings,
  saveByokSettings,
  clearByokSettings,
  streamByokAnswer,
  renderCitedAnswer,
} from './byok.js';
export { loadRagIndex, DEFAULT_RAG_WHOLE_MAX_BYTES } from './vector-load.js';
export { createQueryEmbedder, RAG_MODEL_CACHE_NAME } from './onnx-embedder.js';
export { embedViaEdge, streamEdgeAnswer } from './edge.js';
export { queryRag } from './engine.js';
export { mountRag } from './mount-rag.js';
