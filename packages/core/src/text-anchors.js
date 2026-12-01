// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Pagehaven · 页间 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
// 永久锚点独立于导入顺序。只匹配唯一、文本与几何完全一致的框；有歧义时宁可退役旧链接。
import { parseChapterText } from './schema.js';

export function boxesInReadingOrder(page) {
  const boxes = page?.boxes.slice() ?? [];
  return page?.nextBoxId === undefined ? boxes.sort((a, b) => a.i - b.i) : boxes;
}

function identity(box) {
  return JSON.stringify([box.x, box.y, box.w, box.h, box.t]);
}

function groups(boxes) {
  const result = new Map();
  for (const box of boxes) {
    const key = identity(box);
    if (!result.has(key)) result.set(key, []);
    result.get(key).push(box);
  }
  return result;
}

function reconcilePage(old, incoming) {
  if (!old) return incoming;
  const before = boxesInReadingOrder(old);
  const after = incoming?.boxes ?? [];
  let nextBoxId = old.nextBoxId ?? before.reduce((next, box) => Math.max(next, box.i + 1), 0);
  // 完全相同的有序框可原样保留编号，包括重复标签；不为无实质变化的稿引入新字段。
  if (incoming && before.length === after.length && before.every((box, i) => identity(box) === identity(after[i]))) {
    const boxes = after.map((box, i) => ({ ...box, i: before[i].i }));
    return old.nextBoxId === undefined ? { n: old.n, boxes } : { n: old.n, nextBoxId, boxes };
  }
  // 缺失的整页也保留分配游标。后续恢复原稿不得复用已退役的数字。
  if (!incoming && nextBoxId === 0) return null;
  const oldGroups = groups(before);
  const newGroups = groups(after);
  const boxes = after.map((box) => {
    const key = identity(box);
    const matches = oldGroups.get(key);
    if (matches?.length === 1 && newGroups.get(key).length === 1) return { ...box, i: matches[0].i };
    if (!Number.isSafeInteger(nextBoxId) || nextBoxId >= Number.MAX_SAFE_INTEGER) {
      throw new Error('永久台词编号已耗尽，不能复用旧链接');
    }
    return { ...box, i: nextBoxId++ };
  });
  return { n: old.n, nextBoxId, boxes };
}

/** 将已校验的原稿与上次正式台词稿合并；不修改输入，也不猜测改变后的句子身份。 */
export function reconcileTextAnchors(previous, incoming) {
  if (!previous) return incoming;
  if (previous.chapter !== incoming.chapter) throw new Error('不能跨章节复用台词锚点');
  const oldPages = new Map(previous.pages.map((page) => [page.n, page]));
  const newPages = new Map(incoming.pages.map((page) => [page.n, page]));
  const numbers = [...new Set([...oldPages.keys(), ...newPages.keys()])].sort((a, b) => a - b);
  const pages = numbers.map((n) => reconcilePage(oldPages.get(n), newPages.get(n))).filter(Boolean);
  return parseChapterText({ chapter: incoming.chapter, pages });
}
