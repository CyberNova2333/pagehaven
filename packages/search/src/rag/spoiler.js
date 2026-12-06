// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Pagehaven · 页间 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
// 基于本机阅读进度的防剧透章节白名单，不修改或迁移既有 localStorage 存储。
import { isRouteId } from '@gallery/core/route-id';

export const PROGRESS_PREFIX = 'gallery:progress:';

function isChapterKey(key) {
  const parts = typeof key === 'string' ? key.split('/') : [];
  return parts.length === 3 && parts.every(isRouteId);
}

/**
 * 从打开的检索库读取作品 → 按阅读顺序排列的章节键映射。
 * @param {import('@sqlite.org/sqlite-wasm').Database} db
 * @returns {Map<string, string[]>}
 */
export function readOrderedChapterKeysBySeries(db) {
  const rows = db.selectObjects(`
    SELECT s.id AS series_id, c.id AS chapter_id
    FROM chapters c
    JOIN issues i ON i.id = c.issue_id
    JOIN series s ON s.id = i.series_id
    ORDER BY s.sort, s.id, i.number, i.id, c.number, c.id
  `);
  const map = new Map();
  for (const row of rows) {
    if (!isRouteId(row.series_id) || !isChapterKey(row.chapter_id)) continue;
    let list = map.get(row.series_id);
    if (!list) {
      list = [];
      map.set(row.series_id, list);
    }
    list.push(row.chapter_id);
  }
  return map;
}

/**
 * 读取 `gallery:progress:*` 进度键，生成允许检索的已读章节集合。
 * 同一作品内，放行已记录最新进度章节及之前的所有话；未曾读过的作品不进入集合。
 *
 * @param {Storage | null | undefined} storage
 * @param {Map<string, string[]>} orderedChapterKeysBySeries
 * @returns {{ allowlist: Set<string>, readSeriesCount: number, storageError: boolean }}
 */
export function buildSpoilerAllowlist(storage, orderedChapterKeysBySeries) {
  const allowlist = new Set();
  if (!storage || !(orderedChapterKeysBySeries instanceof Map)) {
    return { allowlist, readSeriesCount: 0, storageError: !storage };
  }

  const chapterToPos = new Map();
  for (const [seriesId, list] of orderedChapterKeysBySeries) {
    list.forEach((chapterId, idx) => chapterToPos.set(chapterId, { seriesId, idx }));
  }

  const maxIdxBySeries = new Map();
  let storageError = false;
  try {
    const len = Number(storage.length) || 0;
    for (let i = 0; i < len; i++) {
      const key = storage.key(i);
      if (typeof key !== 'string' || !key.startsWith(PROGRESS_PREFIX)) continue;
      const chapterKey = key.slice(PROGRESS_PREFIX.length);
      const pos = chapterToPos.get(chapterKey);
      if (!pos) continue;
      const raw = storage.getItem(key);
      if (!raw) continue;
      let parsed;
      try {
        parsed = JSON.parse(raw);
      } catch {
        continue;
      }
      if (!parsed || typeof parsed.url !== 'string' || parsed.url !== `/${chapterKey}/`) continue;
      const prev = maxIdxBySeries.get(pos.seriesId) ?? -1;
      if (pos.idx > prev) maxIdxBySeries.set(pos.seriesId, pos.idx);
    }
  } catch {
    storageError = true;
  }

  for (const [seriesId, maxIdx] of maxIdxBySeries) {
    const list = orderedChapterKeysBySeries.get(seriesId) ?? [];
    for (let i = 0; i <= maxIdx && i < list.length; i++) allowlist.add(list[i]);
  }
  return { allowlist, readSeriesCount: maxIdxBySeries.size, storageError };
}
