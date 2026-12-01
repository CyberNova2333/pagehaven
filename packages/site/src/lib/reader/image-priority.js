// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Pagehaven · 页间 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
// 仅管理当前跨页及下一跨页的请求优先级；错误切源仍由 reader-images.js 负责。
export function createImagePriority(reader, pages) {
  const imageOf = (page) => page.querySelector('img');
  let active = [], ahead = [], selection = null, suspended = false;

  function setPriority(img, priority) {
    const loading = priority === 'auto' ? 'lazy' : 'eager';
    if (img.fetchPriority !== priority) img.fetchPriority = priority;
    if (img.loading !== loading) img.loading = loading;
  }
  function sync(first, count, enabled) {
    selection = { first, count, enabled };
    if (suspended) return;
    const visible = enabled ? pages.slice(first - 1, first - 1 + count).map(imageOf) : [];
    const next = visible.length && visible.every((img) => img.complete && img.naturalWidth > 0)
      ? pages.slice(first - 1 + visible.length, first - 1 + 2 * visible.length).map(imageOf) : [];
    for (const img of active.concat(ahead)) if (!visible.includes(img) && !next.includes(img)) setPriority(img, 'auto');
    active = visible;
    ahead = next;
    for (const img of active) setPriority(img, 'high');
    for (const img of ahead) setPriority(img, 'low');
  }
  reader.addEventListener('load', (event) => {
    if (!suspended && selection && active.includes(event.target)) {
      const { first, count, enabled } = selection;
      sync(first, count, enabled);
    }
  }, true);
  return {
    sync,
    suspend() { suspended = true; },
    resume() {
      suspended = false;
      if (selection) sync(selection.first, selection.count, selection.enabled);
    },
  };
}
