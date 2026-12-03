// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Pagehaven · 页间 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
// 个人书架只保存作品状态；现有阅读进度仍由阅读器独立维护。
import { parseProgressRecord, progressForChapter, PROGRESS_PREFIX } from './reading-progress.js';

export const LIBRARY_PREFIX = 'gallery:library:';
export const READING_STATUSES = [
  { value: 'want', label: '想读' },
  { value: 'reading', label: '在读' },
  { value: 'read', label: '已读' },
];

const ID = /^[a-z0-9][a-z0-9-]{0,62}$/;
const isId = (value) => typeof value === 'string' && ID.test(value);
const isStatus = (value) => READING_STATUSES.some((status) => status.value === value);

function parseEntry(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value) || value.version !== 1
    || !isStatus(value.status) || !Number.isSafeInteger(value.updatedAt) || value.updatedAt < 0) return null;
  return { version: 1, status: value.status, updatedAt: value.updatedAt };
}

/**
 * 每作品独立保存，写入失败时只在本页保留用户操作；访问时不清理或迁移旧数据。
 * @param {{getStorage?: () => Storage, now?: () => number}} options
 */
export function createLibraryStore({ getStorage = () => window.localStorage, now = Date.now } = {}) {
  const pending = new Map();
  const lastKnown = new Map();
  let limited = false;
  const keyFor = (seriesId) => {
    if (!isId(seriesId)) throw new TypeError('作品标识无效');
    return LIBRARY_PREFIX + seriesId;
  };

  function readRaw(seriesId) {
    try {
      const raw = getStorage().getItem(keyFor(seriesId));
      lastKnown.set(seriesId, raw);
      return { raw, known: true, readable: true };
    } catch {
      limited = true;
      return { raw: lastKnown.get(seriesId) ?? null, known: lastKnown.has(seriesId), readable: false };
    }
  }
  function flush(seriesId, change, current = readRaw(seriesId)) {
    if (!current.readable) return;
    // 别的窗口已完成相同操作时只解除待保存状态，不重复改写。
    if (current.raw === change.after) { pending.delete(seriesId); return; }
    // 重试沿用失败前的上下文；未知原值不能被当作空记录覆盖。
    change.conflict = change.known ? current.raw !== change.expectedRaw : current.raw !== null;
    if (change.conflict) return;
    try {
      const storage = getStorage();
      if (change.after === null) storage.removeItem(keyFor(seriesId));
      else storage.setItem(keyFor(seriesId), change.after);
      lastKnown.set(seriesId, change.after);
      pending.delete(seriesId);
    } catch { limited = true; }
  }
  function changeEntry(seriesId, entry) {
    const current = readRaw(seriesId);
    // 明确再次操作建立新意图，重试本身不重新取得覆盖外部值的授权。
    const change = { entry, after: entry === null ? null : JSON.stringify(entry),
      expectedRaw: current.raw, known: current.known, conflict: false };
    pending.set(seriesId, change);
    flush(seriesId, change, current);
    return change.conflict ? { persisted: false, conflict: true } : { persisted: !pending.has(seriesId) };
  }
  const hasConflict = () => [...pending.values()].some((change) => change.conflict);

  return {
    get limited() { return limited; },
    get hasPending() { return pending.size > 0; },
    get hasConflict() { return hasConflict(); },
    retryPending() {
      for (const [seriesId, change] of [...pending]) flush(seriesId, change);
      const persisted = pending.size === 0;
      return hasConflict() ? { persisted, conflict: true } : { persisted };
    },
    discardPending() { pending.clear(); },
    read(seriesId) {
      if (!isId(seriesId)) return null;
      if (pending.has(seriesId)) {
        const { entry } = pending.get(seriesId);
        return entry ? { ...entry } : null;
      }
      const current = readRaw(seriesId);
      if (!current.readable) return null;
      try { return parseEntry(JSON.parse(current.raw)); }
      catch { return null; }
    },
    set(seriesId, status) {
      keyFor(seriesId);
      if (!isStatus(status)) throw new TypeError('阅读状态无效');
      const updatedAt = now();
      if (!Number.isSafeInteger(updatedAt) || updatedAt < 0) throw new TypeError('书架更新时间无效');
      return changeEntry(seriesId, { version: 1, status, updatedAt });
    },
    remove(seriesId) {
      keyFor(seriesId);
      return changeEntry(seriesId, null);
    },
  };
}

/**
 * 一次读取当前目录中各章的进度，供最近阅读和书架恢复共用同一快照。
 * 标题与链接始终来自目录；pages 接受生成数据的页数组或精简目录的页数。
 * 坏内容跳过，读取受限单独反馈；不枚举、修改或清理浏览器存储。
 */
export function readReadingProgress(catalog, storage) {
  const rows = [];
  const latest = new Map();
  let limited = false;
  for (const series of Array.isArray(catalog) ? catalog : []) {
    if (!isId(series?.id) || !Array.isArray(series.issues)) continue;
    for (const issue of series.issues) {
      if (!Array.isArray(issue?.chapters)) continue;
      for (const chapter of issue.chapters) {
        const parts = typeof chapter?.key === 'string' ? chapter.key.split('/') : [];
        const pages = Array.isArray(chapter?.pages) ? chapter.pages.length : chapter?.pages;
        if (parts.length !== 3 || !parts.every(isId) || parts[0] !== series.id
          || (issue.id !== undefined && issue.id !== parts[1])
          || (chapter.id !== undefined && chapter.id !== parts[2])
          || chapter.url !== `/${chapter.key}/` || !Number.isSafeInteger(pages) || pages < 1) continue;
        let raw;
        try { raw = storage.getItem(PROGRESS_PREFIX + chapter.key); }
        catch { limited = true; continue; }
        const progress = progressForChapter(parseProgressRecord(raw), chapter);
        if (!progress) continue;
        const entry = { ...progress, chapter, n: progress.n ?? 1 };
        rows.push({ series, issue, ...entry });
        const best = latest.get(series.id);
        if (!best || entry.ts >= best.ts) latest.set(series.id, entry);
      }
    }
  }
  // 稳定排序让同时间记录按目录后章优先，与逐作品恢复的既有规则一致。
  rows.reverse().sort((left, right) => right.ts - left.ts);
  return { rows, latest, limited };
}

/** 保留逐作品恢复入口的输出形状与容错规则。 */
export function latestSeriesProgress(series, storage) {
  return readReadingProgress([series], storage).latest.get(series?.id) ?? null;
}
