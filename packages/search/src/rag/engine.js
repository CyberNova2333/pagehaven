// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Pagehaven · 页间 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
// P0 + P1 检索调度器：融合词法滑窗检索与可选向量语义检索，语义链路失败时透明降级为 P0。
import { fuseRrf } from '@gallery/core/rag';
import { hydrateWindowFromDb, retrieveStoryWindows } from './retrieve-lexical.js';

/**
 * 执行一次剧情片段检索，自动在 P0 词法检索与 P0+P1 混合 RRF 之间切换。
 *
 * @param {{ db: object, ragIndex?: { search: Function } | null, embedQuery?: Function | null, query: string, seriesId?: string, allowedChapters?: Set<string> | null, limit?: number, windowRadius?: number }} opts
 */
export async function queryRag({
  db,
  ragIndex = null,
  embedQuery = null,
  query,
  seriesId = '',
  allowedChapters = null,
  limit = 6,
  windowRadius = 1,
}) {
  const lexicalResult = retrieveStoryWindows(db, query, {
    seriesId,
    limit: Math.max(limit * 2, 12),
    windowRadius,
    allowedChapters,
  });

  if (!ragIndex || typeof embedQuery !== 'function') {
    return {
      terms: lexicalResult.terms,
      chunks: lexicalResult.chunks.slice(0, limit),
      filteredSpoilerCount: lexicalResult.filteredSpoilerCount,
      mode: 'lexical',
      vectorNotice: '',
    };
  }

  try {
    const qVec = await embedQuery(query);
    const vecHits = await ragIndex.search(qVec, {
      topK: Math.max(limit * 3, 18),
      seriesId,
      allowedChapters,
    });

    const hydratedVector = [];
    for (const hit of vecHits) {
      const existing = lexicalResult.chunks.find(
        (c) => c.chapterId === hit.chapterId && c.startPage <= hit.endPage && hit.startPage <= c.endPage,
      );
      if (existing) {
        hydratedVector.push({ ...existing, score: hit.score });
        continue;
      }
      const hydrated = hydrateWindowFromDb(db, {
        chapterId: hit.chapterId,
        startPage: hit.startPage,
        endPage: hit.endPage,
        preferredPageN: hit.firstBoxPageN,
        preferredBoxI: hit.firstBoxI,
      });
      if (hydrated) hydratedVector.push({ ...hydrated, score: hit.score });
    }

    const merged = fuseRrf({
      lexical: lexicalResult.chunks,
      vector: hydratedVector,
      limit,
    });

    return {
      terms: lexicalResult.terms,
      chunks: merged,
      filteredSpoilerCount: lexicalResult.filteredSpoilerCount,
      mode: merged.some((c) => c.source === 'hybrid' || c.source === 'vector') ? 'hybrid' : 'lexical',
      vectorNotice: '',
    };
  } catch (error) {
    return {
      terms: lexicalResult.terms,
      chunks: lexicalResult.chunks.slice(0, limit),
      filteredSpoilerCount: lexicalResult.filteredSpoilerCount,
      mode: 'lexical',
      vectorNotice: error?.message ?? '语义向量暂不可用，已自动退回词法检索',
    };
  }
}
