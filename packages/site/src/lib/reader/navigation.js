// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Pagehaven · 页间 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
// 纯导航计算：精确目标页与展示跨页起点是不同概念，不读取 DOM、URL 或存储。
export function parseHash(hash) {
  const match = /^#p(\d+)(?:b(\d+))?$/.exec(hash || '');
  return match ? { n: +match[1], b: match[2] === undefined ? null : +match[2] } : null;
}

export function clampPage(n, total) {
  return Number.isSafeInteger(n) ? Math.min(Math.max(n, 1), total) : 1;
}

export function pageStep(mode, enhanced) {
  return !enhanced && mode === 'double' ? 2 : 1;
}

export function spreadStartFor(n, step) {
  return step === 2 && n % 2 === 0 ? n - 1 : n;
}

export function nextPage(n, delta, step, total) {
  const target = spreadStartFor(n, step) + delta * step;
  return target < 1 || target > total ? null : target;
}

export function physicalDelta(delta, direction) {
  return direction === 'rtl' ? -delta : delta;
}
