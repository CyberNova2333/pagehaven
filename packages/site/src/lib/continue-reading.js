// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Pagehaven · 页间 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
import { createStorageRefresh } from './storage-refresh.js';
import { parseProgressRecord, progressForChapter, PROGRESS_PREFIX, resumeHref } from './reading-progress.js';

// 按记录里的完整 URL 匹配，兼容旧存储键。链接、标题和页数只取当前目录。
function readProgress(win, catalog) {
  const latest = new Map();
  let best = null;
  try {
    const storage = win.localStorage;
    const count = storage.length;
    for (let i = 0; i < count; i++) {
      try {
        const key = storage.key(i);
        if (!key?.startsWith(PROGRESS_PREFIX)) continue;
        const record = parseProgressRecord(storage.getItem(key));
        const chapter = catalog.get(record?.url);
        const progress = progressForChapter(record, chapter);
        if (!progress) continue;
        const entry = { chapter, n: progress.n, href: resumeHref(chapter.url, progress.n ?? 1, progress.longOffset), ts: progress.ts };
        const prev = latest.get(chapter.url);
        if (!prev || entry.ts > prev.ts) latest.set(chapter.url, entry);
        if (!best || entry.ts > best.ts) best = entry;
      } catch { /* 单条损坏或读取失败不影响后续记录。 */ }
    }
  } catch { /* 浏览器禁止访问存储时显示静态默认入口。 */ }
  return { latest, best };
}

function watchProgress(win, chapters, controls, render) {
  if (!chapters.length) return;
  const catalog = new Map(chapters.map((chapter) => [chapter.url, chapter]));
  const pending = createStorageRefresh(win, refresh);
  function refresh() {
    pending.cancel();
    render(readProgress(win, catalog));
  }
  win.addEventListener('storage', (event) => {
    if (!win.document.hidden && (event.key === null || event.key?.startsWith(PROGRESS_PREFIX))) pending.request();
  });
  win.document.addEventListener('visibilitychange', () => {
    if (win.document.hidden) pending.cancel();
    else refresh();
  });
  win.addEventListener('pageshow', (event) => { if (event.persisted) refresh(); });
  // 同一窗口内也可能在合并刷新完成前点链接。让浏览器按最新 href 执行原生导航。
  for (const control of controls) {
    control.addEventListener('click', refresh, true);
    control.addEventListener('auxclick', refresh, true);
  }
  refresh();
}

// 保存静态首话入口，进度被清空时恢复其地址和文案。
function readingLinkUpdater(link) {
  const first = link.getAttribute('href');
  const label = link.textContent;
  return (entry) => {
    const href = entry?.href ?? first;
    const text = entry ? '继续阅读：' + entry.chapter.title + ' →' : label;
    if (link.getAttribute('href') !== href) link.href = href;
    if (link.textContent !== text) link.textContent = text;
  };
}

export function mountSeriesReading(win) {
  const doc = win.document;
  const link = doc.getElementById('start-reading');
  if (!link) return;
  const chapters = JSON.parse(doc.getElementById('series-chapters').textContent);
  const updateLink = readingLinkUpdater(link);
  watchProgress(win, chapters, [link], ({ best }) => updateLink(best));
}

export function mountIssueReading(win) {
  const doc = win.document;
  const list = doc.getElementById('issue-chapters');
  const link = doc.getElementById('start-reading');
  if (!list || !link) return;
  // 直接使用静态目录，不再内嵌一份章节清单或请求作品索引。
  const chapters = Array.from(list.querySelectorAll('a[data-pages]'), (row) => ({
    url: row.getAttribute('href'), title: row.querySelector('.row-title').textContent, pages: Number(row.dataset.pages),
    link: row, indicator: row.querySelector('.chapter-progress'),
  }));
  const updateLink = readingLinkUpdater(link);
  let previous = new Map();
  watchProgress(win, chapters, [link, list], ({ best, latest }) => {
    updateLink(best);
    for (const chapter of chapters) {
      const entry = latest.get(chapter.url);
      const old = previous.get(chapter.url);
      if (entry?.href === old?.href && entry?.n === old?.n) continue;
      chapter.link.href = entry?.href ?? chapter.url;
      chapter.indicator.textContent = !entry?.n ? '' : entry.n === chapter.pages ? '已到末页' : `读至第 ${entry.n} 页`;
    }
    previous = latest;
  });
}

export function mountHomeReading(win) {
  const doc = win.document;
  const chapters = JSON.parse(doc.getElementById('random-pool').textContent);
  doc.getElementById('random-btn')?.addEventListener('click', () => {
    if (chapters.length) win.location.href = chapters[Math.floor(Math.random() * chapters.length)].url;
  });

  const list = doc.getElementById('continue-list');
  const section = doc.getElementById('continue');
  const featured = doc.getElementById('start-reading');
  const updateFeatured = featured && readingLinkUpdater(featured);
  let rows = new Map();
  watchProgress(win, chapters, featured ? [list, featured] : [list], ({ latest }) => {
    // 即使点下时记录刚被清除或挤出前三，原链接也不会用过期页码覆盖阅读器进度。
    for (const [url, row] of rows) {
      const entry = latest.get(url);
      const href = entry?.href ?? url;
      if (row.firstElementChild.getAttribute('href') !== href) row.firstElementChild.href = href;
    }

    const recent = [...latest.values()].sort((a, b) => b.ts - a.ts);
    if (updateFeatured) {
      // 使用目录中的作品路径（带末尾 /），同名作品和相似 ID 各自续读。
      updateFeatured(recent.find(({ chapter }) => chapter.url.startsWith(featured.dataset.seriesUrl)));
    }
    const next = new Map();
    for (const { chapter, href } of recent.slice(0, 3)) {
      let row = rows.get(chapter.url);
      if (!row) {
        row = doc.createElement('li');
        const link = doc.createElement('a');
        link.href = href;
        link.textContent = chapter.title;
        const meta = doc.createElement('small');
        meta.textContent = [chapter.series, chapter.issue].filter(Boolean).join(' · ');
        row.append(link, meta);
      }
      next.set(chapter.url, row);
    }
    const children = [...next.values()];
    if (list.children.length !== children.length || children.some((row, i) => row !== list.children[i])) {
      const focused = doc.activeElement;
      list.replaceChildren(...children);
      if (focused && list.contains(focused) && doc.activeElement !== focused) focused.focus({ preventScroll: true });
    }
    section.hidden = !children.length;
    rows = next;
  });
}
