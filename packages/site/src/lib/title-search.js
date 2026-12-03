// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Pagehaven · 页间 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
import { isRouteId } from '@gallery/core/route-id';

const PAGE_SIZE = 50;

function isSeriesEntry(series) {
  if (typeof series?.url !== 'string' || typeof series.title !== 'string' || !series.title
    || !Number.isSafeInteger(series.chapters) || series.chapters < 0) return false;
  const id = series.url.slice(1, -1);
  return isRouteId(id) && series.url === `/${id}/` && (series.id === undefined || series.id === id)
    && (series.description == null || typeof series.description === 'string')
    && ['authors', 'artists', 'tags', 'altTitles'].every((key) => series[key] == null
      || (Array.isArray(series[key]) && series[key].every((text) => typeof text === 'string')));
}

export function mountTitleSearch(doc, fetchCatalog = fetch) {
  const form = doc.getElementById('meta-form');
  const input = doc.getElementById('meta-q');
  const list = doc.getElementById('meta-results');
  const status = doc.getElementById('meta-status');
  const more = doc.getElementById('meta-more');
  const history = doc.defaultView?.history;
  let cache;
  let searchText;
  let sequence = 0;
  let matches = [];
  let shown = 0;

  function load() {
    if (!cache) {
      cache = fetchCatalog('/index/series.json').then(async (response) => {
        if (!response.ok) throw new Error('作品目录请求失败');
        const items = await response.json();
        if (!Array.isArray(items)) throw new Error('作品目录格式无效');
        const valid = items.filter(isSeriesEntry);
        if (items.length && !valid.length) throw new Error('作品目录没有有效条目');
        return valid;
      }).catch((error) => {
        cache = null;
        throw error;
      });
    }
    return cache;
  }

  function appendResults(end, moveFocus = false) {
    const firstNew = shown;
    const batch = matches.slice(shown, end);
    for (const series of batch) {
      const row = doc.createElement('li');
      const link = doc.createElement('a');
      link.href = series.url;
      link.textContent = series.title;
      const info = doc.createElement('small');
      info.textContent = [(series.authors || []).join(' / '), series.chapters + ' 话'].filter(Boolean).join(' · ');
      row.appendChild(link);
      row.appendChild(info);
      list.appendChild(row);
    }
    shown += batch.length;
    if (moveFocus && batch.length) list.children[firstNew].firstElementChild.focus();
    more.hidden = shown >= matches.length;
    status.textContent = matches.length > PAGE_SIZE ? `已显示 ${shown} / ${matches.length} 部作品` : '';
  }

  function saveReturnPoint(point) {
    try { history.replaceState({ ...history.state, pagehavenTitleResult: point }, ''); }
    catch { /* 浏览器限制历史写入时仍可打开作品。 */ }
  }

  function readReturnPoint() {
    const point = history?.state?.pagehavenTitleResult;
    return typeof point?.query === 'string' && typeof point.href === 'string'
      && Number.isSafeInteger(point.shown) && point.shown > 0 ? point : null;
  }

  async function filter(point) {
    const request = ++sequence;
    const keyword = input.value.trim().toLowerCase();
    const focusGuard = point && new AbortController();
    if (focusGuard) {
      for (const type of ['keydown', 'pointerdown', 'wheel']) {
        doc.addEventListener(type, () => focusGuard.abort(), { capture: true, passive: true, signal: focusGuard.signal });
      }
    }
    more.hidden = true;
    status.textContent = '正在加载作品目录……';
    try {
      const items = await load();
      if (request !== sequence) return;
      // 成功目录在本页保持不变，首次筛选时才建立文本索引，后续输入复用。
      if (keyword && !searchText) searchText = items.map((series) => [series.title, series.description].concat(
        series.altTitles || [], series.authors || [], series.artists || [], series.tags || [],
      ).join(' ').toLowerCase());
      matches = keyword ? items.filter((_series, index) => searchText[index].includes(keyword)) : items;
      shown = 0;
      list.textContent = '';
      if (!matches.length) {
        status.textContent = items.length ? '没有匹配的作品' : '当前还没有作品，内容发布后即可检索。';
        return;
      }
      // 目录可能在离开期间更新，按作品地址找到原行，再展开到包含它的那一批。
      const index = point ? matches.findIndex((series) => series.url === point.href) : -1;
      const batchEnd = (Math.floor(index / PAGE_SIZE) + 1) * PAGE_SIZE;
      appendResults(Math.max(PAGE_SIZE, point?.shown ?? 0, batchEnd));
      if (index >= 0 && !focusGuard.signal.aborted && !list.closest('[hidden]')
        && (doc.activeElement === doc.body || doc.activeElement === doc.getElementById('titles'))) {
        const link = list.children[index].firstElementChild;
        link.focus({ preventScroll: true });
        link.scrollIntoView({ block: 'center', behavior: 'instant' });
      }
    } catch {
      if (request !== sequence) return;
      list.textContent = '';
      status.textContent = '作品目录加载失败，请点击“过滤”重试。';
    } finally {
      focusGuard?.abort();
    }
  }

  function refilter() {
    const point = readReturnPoint();
    if (point && point.query !== input.value) saveReturnPoint(null);
    filter(point?.query === input.value ? point : null);
  }
  form.addEventListener('submit', (event) => { event.preventDefault(); refilter(); });
  input.addEventListener('input', refilter);
  more.addEventListener('click', (event) => appendResults(shown + PAGE_SIZE, event && doc.activeElement === more));
  list.addEventListener('click', (event) => {
    if (event.defaultPrevented || event.button !== 0 || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    const link = event.target.closest('a');
    if (link) saveReturnPoint({ query: input.value, shown, href: link.getAttribute('href') });
  });
  const point = readReturnPoint();
  if (point) input.value = point.query;
  filter(point);
}
