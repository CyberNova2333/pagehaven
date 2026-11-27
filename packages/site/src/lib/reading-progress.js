// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Pagehaven · 页间 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
export const PROGRESS_PREFIX = 'gallery:progress:';

export function isLongOffset(value) {
  return Number.isInteger(value) && value > 0 && value < 10000;
}

// 旧记录的键和 URL 可能不同。调用方决定读哪些键，链接身份始终与当前目录精确匹配。
export function parseProgressRecord(raw) {
  let value;
  try { value = JSON.parse(raw); } catch { return null; }
  if (typeof value?.url !== 'string') return null;
  return {
    url: value.url,
    n: Number.isSafeInteger(value.n) && value.n > 0 ? value.n : null,
    ts: Number.isFinite(value.ts) && value.ts >= 0 ? value.ts : 0,
    longOffset: isLongOffset(value.longOffset) ? value.longOffset : 0,
  };
}

// 保留“记录存在但页码无效”。续读从第一页打开，目录只把有效页码标为读过。
export function progressForChapter(record, chapter) {
  if (!record || !chapter || record.url !== chapter.url) return null;
  const pages = Array.isArray(chapter.pages) ? chapter.pages.length : chapter.pages;
  const n = record.n === null ? null : Math.min(pages, record.n);
  const progress = { n, ts: record.ts };
  if (n && n === record.n && record.longOffset) progress.longOffset = record.longOffset;
  return progress;
}

// 续读入口才使用本机图内位置。分享地址或在别的设备打开时，原生页码锚点仍然有效。
export function resumeHref(url, n, longOffset) {
  return url + (longOffset ? '?resume' : '') + '#p' + n;
}
