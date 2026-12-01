// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Pagehaven · 页间 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
// 长条阅读的几何计算。调用方提供当前布局；本模块不修改 DOM、历史或存储。
export function readingMarker(viewportHeight, headerBottom) {
  return Math.max(Math.min(viewportHeight / 3, 200), headerBottom + 1);
}

export function findLongPage(total, readTop, marker, atEnd) {
  let n = 1;
  // 二分读取页顶部；不能预先生成 rect 数组，否则每次滚动都会退化为 O(n)。
  let low = 1;
  let high = total - 1;
  while (low <= high) {
    const mid = Math.floor((low + high) / 2);
    if (readTop(mid) > marker) high = mid - 1;
    else {
      n = mid + 1;
      low = mid + 1;
    }
  }
  return atEnd() ? total : n;
}

export function imagePosition(rect, headerBottom, viewportHeight) {
  return { height: rect.height, offset: headerBottom - rect.top, viewportHeight: viewportHeight - headerBottom };
}

export function longOffsetForPosition(pos) {
  // 仍能看到图尾时保留这一格；滚到页脚则恢复到最后一屏。
  const pixels = pos.offset >= pos.height ? pos.height - pos.viewportHeight : pos.offset;
  return pos.height > pos.viewportHeight && pixels > 0 ? Math.min(9999, Math.round(pixels / pos.height * 10000)) : 0;
}

export function bubbleVisible(box, viewportTop, viewportHeight, headerBottom) {
  return box.bottom > Math.max(viewportTop, headerBottom) && box.top < viewportTop + viewportHeight;
}

export function captureLongGeometry(pos, { visibleBubble, scrollY, scale }) {
  if (!((visibleBubble || scrollY > 0) && pos.height > 0 && pos.offset < pos.height &&
      pos.offset > -pos.viewportHeight && scale === 1)) return null;
  return { ratio: Math.max(0, pos.offset / pos.height), gap: Math.max(0, -pos.offset) };
}

export function scrollDeltaForGeometry(pos, ratio, gap = 0) {
  return pos.height * ratio - gap - pos.offset;
}

export function scrollProgress(scrollY, documentHeight, viewportHeight) {
  const max = documentHeight - viewportHeight;
  return max > 0 ? Math.min(1, Math.max(0, scrollY / max)) : 0;
}
