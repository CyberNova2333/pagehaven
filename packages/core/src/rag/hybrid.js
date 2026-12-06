// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Pagehaven · 页间 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
// Reciprocal Rank Fusion (RRF) 混合排序与同话重叠窗口去重合并。

function windowOverlaps(a, b) {
  return a.chapterId === b.chapterId && a.startPage <= b.endPage && b.startPage <= a.endPage;
}

/**
 * 融合词法检索与语义向量检索结果，同一话内重叠页窗只保留主排序最高条目。
 *
 * @param {{ lexical?: object[], vector?: object[], k?: number, lexicalWeight?: number, vectorWeight?: number, limit?: number }} opts
 */
export function fuseRrf({
  lexical = [],
  vector = [],
  k = 60,
  lexicalWeight = 1.0,
  vectorWeight = 1.0,
  limit = 6,
} = {}) {
  const entries = [];

  const attach = (item, rank, source, rrfDelta) => {
    const match = entries.find((entry) => windowOverlaps(entry, item));
    if (match) {
      match.rrfScore += rrfDelta;
      if (source === 'lexical') {
        match.lexicalRank ??= rank;
        match.lexicalScore = Math.max(match.lexicalScore ?? 0, item.score ?? 0);
        // 词法命中自带具体台词文本和命中的气泡编号，优先补充展示文本与锚点。
        if (!match.text && item.text) match.text = item.text;
        if (!match.boxRefs?.length && item.boxRefs?.length) match.boxRefs = item.boxRefs;
        if (item.url && match.source === 'vector') {
          match.url = item.url;
          match.firstBoxPageN = item.firstBoxPageN;
          match.firstBoxI = item.firstBoxI;
        }
      } else {
        match.vectorRank ??= rank;
        match.vectorScore = Math.max(match.vectorScore ?? -Infinity, item.score ?? 0);
        if (!match.text && item.text) match.text = item.text;
        if (!match.boxRefs?.length && item.boxRefs?.length) match.boxRefs = item.boxRefs;
      }
      if (match.source !== source) match.source = 'hybrid';
      return;
    }

    entries.push({
      ...item,
      source,
      lexicalRank: source === 'lexical' ? rank : null,
      vectorRank: source === 'vector' ? rank : null,
      lexicalScore: source === 'lexical' ? (item.score ?? 0) : 0,
      vectorScore: source === 'vector' ? (item.score ?? 0) : null,
      rrfScore: rrfDelta,
    });
  };

  lexical.forEach((item, idx) => attach(item, idx + 1, 'lexical', lexicalWeight / (k + idx + 1)));
  vector.forEach((item, idx) => attach(item, idx + 1, 'vector', vectorWeight / (k + idx + 1)));

  entries.sort((a, b) => b.rrfScore - a.rrfScore || (a.lexicalRank ?? Infinity) - (b.lexicalRank ?? Infinity));
  return entries.slice(0, limit);
}
