// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Pagehaven · 页间 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
// P0 纯静态词法剧情检索：复用既有 gallery.sqlite（兼容整库与 Range VFS），按同话滑动页窗聚合回填。
import { isRouteId } from '@gallery/core/route-id';
import { extractQueryTerms } from '@gallery/core/rag';
import { ftsPhrase, likePattern, prepareQuery } from '../query.js';

const TERM_HIT_SQL = `
  SELECT l.id AS line_id, l.ord AS box_i, l.text AS text, l.text_norm AS text_norm,
         p.n AS page_n, c.id AS chapter_id, c.title AS chapter_title, c.number AS chapter_number,
         i.id AS issue_id, i.title AS issue_title, i.number AS issue_number,
         s.id AS series_id, s.title AS series_title, s.sort AS series_sort
  FROM lines l
  JOIN pages p ON p.id = l.page_id
  JOIN chapters c ON c.id = p.chapter_id
  JOIN issues i ON i.id = c.issue_id
  JOIN series s ON s.id = i.series_id
`;

const TERM_ANN_SQL = `
  SELECT a.id AS ann_id, a.text AS text, a.text_norm AS text_norm,
         p.n AS page_n, c.id AS chapter_id, c.title AS chapter_title, c.number AS chapter_number,
         i.id AS issue_id, i.title AS issue_title, i.number AS issue_number,
         s.id AS series_id, s.title AS series_title, s.sort AS series_sort
  FROM annotations a
  JOIN pages p ON p.id = a.page_id
  JOIN chapters c ON c.id = p.chapter_id
  JOIN issues i ON i.id = c.issue_id
  JOIN series s ON s.id = i.series_id
`;

const HYDRATE_SQL = `
  SELECT s.id AS series_id, s.title AS series_title,
         i.id AS issue_id, i.title AS issue_title, i.number AS issue_number,
         c.id AS chapter_id, c.title AS chapter_title, c.number AS chapter_number,
         p.n AS page_n, l.ord AS box_i, l.text AS text
  FROM pages p
  JOIN chapters c ON c.id = p.chapter_id
  JOIN issues i ON i.id = c.issue_id
  JOIN series s ON s.id = i.series_id
  LEFT JOIN lines l ON l.page_id = p.id
  WHERE c.id = ? AND p.n BETWEEN ? AND ?
  ORDER BY p.n, l.id
`;

const HYDRATE_ANN_SQL = `
  SELECT p.n AS page_n, a.text AS text
  FROM pages p
  JOIN annotations a ON a.page_id = p.id
  WHERE p.chapter_id = ? AND p.n BETWEEN ? AND ?
  ORDER BY p.n, a.id
`;

function hasAnnotationsTable(db) {
  return Boolean(db.selectValue("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'annotations' LIMIT 1"));
}

function validateChapterId(chapterId) {
  const parts = typeof chapterId === 'string' ? chapterId.split('/') : [];
  if (parts.length !== 3 || !parts.every(isRouteId)) {
    throw new Error(`RAG 检索中的章节标识无效：${chapterId}`);
  }
  return parts;
}

/**
 * 从 gallery.sqlite 回填指定章节页码区间内的全部有序台词与有效锚点。
 *
 * @param {import('@sqlite.org/sqlite-wasm').Database} db
 * @param {{ chapterId: string, startPage: number, endPage: number, preferredPageN?: number | null, preferredBoxI?: number | null }} target
 */
export function hydrateWindowFromDb(db, {
  chapterId,
  startPage,
  endPage,
  preferredPageN = null,
  preferredBoxI = null,
}) {
  validateChapterId(chapterId);
  if (!Number.isSafeInteger(startPage) || startPage < 1 || !Number.isSafeInteger(endPage) || endPage < startPage) {
    throw new RangeError(`页码区间 [${startPage}, ${endPage}] 无效`);
  }
  const rows = db.selectObjects(HYDRATE_SQL, [chapterId, startPage, endPage]);
  if (!rows.length) return null;

  const annRows = hasAnnotationsTable(db)
    ? db.selectObjects(HYDRATE_ANN_SQL, [chapterId, startPage, endPage])
    : [];
  const annByPage = new Map();
  for (const row of annRows) {
    if (Number.isSafeInteger(row.page_n) && typeof row.text === 'string' && row.text.trim()) {
      annByPage.set(row.page_n, row.text.trim());
    }
  }

  const firstMeta = rows[0];
  const boxRefs = [];
  const annotationRefs = [];
  const pagesByN = new Map();
  let minPage = Infinity;
  let maxPage = 0;

  for (const row of rows) {
    if (!Number.isSafeInteger(row.page_n)) continue;
    if (row.page_n < minPage) minPage = row.page_n;
    if (row.page_n > maxPage) maxPage = row.page_n;
    let bucket = pagesByN.get(row.page_n);
    if (!bucket) {
      bucket = { boxLines: [], annText: annByPage.get(row.page_n) ?? '' };
      pagesByN.set(row.page_n, bucket);
    }
    if (typeof row.text === 'string' && row.text.trim() && Number.isSafeInteger(row.box_i) && row.box_i >= 0) {
      const text = row.text.trim();
      boxRefs.push({ pageN: row.page_n, boxI: row.box_i, text });
      bucket.boxLines.push(`p${row.page_n}: ${text}`);
    }
  }

  const lines = [];
  for (const pageN of [...pagesByN.keys()].sort((a, b) => a - b)) {
    const bucket = pagesByN.get(pageN);
    lines.push(...bucket.boxLines);
    if (bucket.annText) {
      annotationRefs.push({ pageN, text: bucket.annText });
      lines.push(`p${pageN} [画面]: ${bucket.annText}`);
    }
  }
  if (!boxRefs.length && !annotationRefs.length) return null;

  let firstBoxPageN;
  let firstBoxI;
  let url;
  if (boxRefs.length) {
    const matchedPreferred = preferredPageN !== null && preferredBoxI !== null
      ? boxRefs.find((b) => b.pageN === preferredPageN && b.boxI === preferredBoxI)
      : null;
    const anchor = matchedPreferred ?? boxRefs[0];
    firstBoxPageN = anchor.pageN;
    firstBoxI = anchor.boxI;
    url = `/${chapterId}/#p${anchor.pageN}b${anchor.boxI}`;
  } else {
    const annAnchor = (preferredPageN !== null
      ? annotationRefs.find((a) => a.pageN === preferredPageN)
      : null) ?? annotationRefs[0];
    firstBoxPageN = annAnchor.pageN;
    firstBoxI = null;
    url = `/${chapterId}/#p${annAnchor.pageN}`;
  }

  const actualStart = Number.isFinite(minPage) ? minPage : startPage;
  const actualEnd = maxPage > 0 ? maxPage : endPage;
  const pageLabel = actualStart === actualEnd ? `第 ${actualStart} 页` : `第 ${actualStart}–${actualEnd} 页`;
  const header = `[${firstMeta.series_title} | ${firstMeta.issue_title} | ${firstMeta.chapter_title} | ${pageLabel}]`;

  return {
    id: `${chapterId}#p${actualStart}-${actualEnd}`,
    seriesId: firstMeta.series_id,
    seriesTitle: firstMeta.series_title,
    issueId: firstMeta.issue_id,
    issueTitle: firstMeta.issue_title,
    issueNumber: firstMeta.issue_number,
    chapterId,
    chapterTitle: firstMeta.chapter_title,
    chapterNumber: firstMeta.chapter_number,
    startPage: actualStart,
    endPage: actualEnd,
    firstBoxPageN,
    firstBoxI,
    url,
    text: `${header}\n${lines.join('\n')}`,
    boxRefs,
    annotationRefs,
  };
}

function queryTermRowsFrom(db, baseSql, ftsTable, ftsJoinCol, normCol, term, seriesId) {
  const isMatch = [...term].length >= 3;
  const where = isMatch
    ? ` JOIN ${ftsTable} ON ${ftsTable}.rowid = ${ftsJoinCol} WHERE ${ftsTable} MATCH ?`
    : ` WHERE ${normCol} LIKE ? ESCAPE '\\'`;
  const bind = [isMatch ? ftsPhrase(term) : likePattern(term)];
  if (seriesId) bind.push(seriesId);
  bind.push(120);
  return db.selectObjects(`${baseSql}${where}${seriesId ? ' AND s.id = ?' : ''} LIMIT ?`, bind);
}

/**
 * 基于既有 `gallery.sqlite` 的多词 BM25 风格滑窗剧情检索。
 *
 * @param {import('@sqlite.org/sqlite-wasm').Database} db
 * @param {string} rawQuery
 * @param {{ seriesId?: string, limit?: number, windowRadius?: number, allowedChapters?: Set<string> | null }} [opts]
 */
export function retrieveStoryWindows(db, rawQuery, {
  seriesId = '',
  limit = 6,
  windowRadius = 1,
  allowedChapters = null,
} = {}) {
  let terms = extractQueryTerms(rawQuery);
  if (terms.length === 0) {
    const fallback = prepareQuery(rawQuery);
    if (fallback.mode !== 'too-short') {
      terms = [{ term: fallback.normalized, length: [...fallback.normalized].length, exact: true, weight: 4 }];
    }
  }
  if (terms.length === 0) return { terms: [], chunks: [], filteredSpoilerCount: 0 };

  // 按 (chapterId, pageN) 聚合命中的独立词与行号/画面标注。
  const withAnnotations = hasAnnotationsTable(db);
  const pageHits = new Map();
  const ensurePageHit = (row) => {
    const key = `${row.chapter_id}\0${row.page_n}`;
    let entry = pageHits.get(key);
    if (!entry) {
      entry = {
        chapterId: row.chapter_id,
        pageN: row.page_n,
        seriesSort: row.series_sort,
        matchedTerms: new Set(),
        hitCount: 0,
        rawScore: 0,
        bestLineScore: -1,
        bestBoxI: null,
      };
      pageHits.set(key, entry);
    }
    return entry;
  };

  for (const item of terms) {
    const lineRows = queryTermRowsFrom(db, TERM_HIT_SQL, 'lines_fts', 'l.id', 'l.text_norm', item.term, seriesId);
    const seenLines = new Set();
    for (const row of lineRows) {
      if (!isRouteId(row.series_id) || typeof row.chapter_id !== 'string') continue;
      validateChapterId(row.chapter_id);
      if (seenLines.has(row.line_id)) continue;
      seenLines.add(row.line_id);
      const entry = ensurePageHit(row);
      entry.matchedTerms.add(item.term);
      entry.hitCount += 1;
      entry.rawScore += item.weight;
      const lineWeight = item.weight * 10 + (item.exact ? 5 : 0);
      if (entry.bestBoxI === null || lineWeight > entry.bestLineScore) {
        entry.bestLineScore = lineWeight;
        entry.bestBoxI = row.box_i;
      }
    }
    if (withAnnotations) {
      const annRows = queryTermRowsFrom(db, TERM_ANN_SQL, 'annotations_fts', 'a.id', 'a.text_norm', item.term, seriesId);
      const seenAnns = new Set();
      for (const row of annRows) {
        if (!isRouteId(row.series_id) || typeof row.chapter_id !== 'string') continue;
        validateChapterId(row.chapter_id);
        if (seenAnns.has(row.ann_id)) continue;
        seenAnns.add(row.ann_id);
        const entry = ensurePageHit(row);
        entry.matchedTerms.add(item.term);
        entry.hitCount += 1;
        entry.rawScore += item.weight;
        const annWeight = item.weight * 8 + (item.exact ? 3 : 0);
        if (entry.bestBoxI === null && annWeight > entry.bestLineScore) {
          entry.bestLineScore = annWeight;
        }
      }
    }
  }

  // 按中心页构造窗口 [pageN - windowRadius, pageN + windowRadius] 并汇总同窗命中。
  const byChapter = new Map();
  for (const hit of pageHits.values()) {
    let list = byChapter.get(hit.chapterId);
    if (!list) {
      list = [];
      byChapter.set(hit.chapterId, list);
    }
    list.push(hit);
  }

  const candidates = [];
  for (const [chapterId, hits] of byChapter) {
    hits.sort((a, b) => a.pageN - b.pageN);
    for (const center of hits) {
      const startPage = Math.max(1, center.pageN - windowRadius);
      const endPage = center.pageN + windowRadius;
      const distinctTerms = new Set();
      let tfSum = 0;
      let weightSum = 0;
      let anchor = center;

      for (const h of hits) {
        if (h.pageN < startPage || h.pageN > endPage) continue;
        for (const t of h.matchedTerms) distinctTerms.add(t);
        tfSum += h.hitCount;
        weightSum += h.rawScore;
        if (h.bestLineScore > anchor.bestLineScore) anchor = h;
      }
      // BM25 风格饱和评分：更偏重命中不同关键词数，避免单句刷频霸榜。
      const tfSat = (2.2 * tfSum) / (tfSum + 1.2);
      const score = distinctTerms.size * 10 + tfSat + Math.min(8, weightSum * 0.35);
      candidates.push({
        chapterId,
        startPage,
        endPage,
        preferredPageN: anchor.pageN,
        preferredBoxI: anchor.bestBoxI,
        score,
        seriesSort: center.seriesSort ?? 0,
      });
    }
  }

  candidates.sort((a, b) => b.score - a.score || a.seriesSort - b.seriesSort || a.chapterId.localeCompare(b.chapterId) || a.startPage - b.startPage);

  // 去重同话内重叠页窗并执行防剧透过滤。
  const selected = [];
  const blockedChapters = new Set();
  for (const cand of candidates) {
    if (allowedChapters && !allowedChapters.has(cand.chapterId)) {
      blockedChapters.add(cand.chapterId);
      continue;
    }
    if (selected.some((s) => s.chapterId === cand.chapterId && s.startPage <= cand.endPage && cand.startPage <= s.endPage)) {
      continue;
    }
    const hydrated = hydrateWindowFromDb(db, cand);
    if (!hydrated) continue;
    selected.push({ ...hydrated, score: cand.score });
    if (selected.length >= limit) break;
  }

  return {
    terms: terms.map((t) => t.term),
    chunks: selected,
    filteredSpoilerCount: blockedChapters.size,
  };
}
