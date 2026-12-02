// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Pagehaven · 页间 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
import { readingMarker, findLongPage, imagePosition, bubbleVisible, scrollProgress } from './long-layout.js';

// DOM 适配层：只呈现控制器的决定和读取实时布局，不保存进度、不通知业务订阅者。
export function createReaderPresentation(reader, pages, { doc = document, win = window } = {}) {
  const total = pages.length;
  const topbar = doc.querySelector('.topbar');
  const pageInput = doc.getElementById('page-input');
  const longNumber = doc.getElementById('long-page-number');
  const previous = doc.getElementById('page-prev');
  const next = doc.getElementById('page-next');
  const stageLeft = doc.getElementById('stage-left');
  const stageRight = doc.getElementById('stage-right');
  const fill = doc.getElementById('progress-fill');
  let marked = [];
  let highlighted = null;

  function setPageNumber(n) {
    if (pageInput) pageInput.value = String(n);
    if (longNumber) longNumber.textContent = String(n);
  }
  function button(el, disabled, label, ariaLabel = false) {
    if (!el) return;
    el.disabled = disabled;
    el.setAttribute(ariaLabel ? 'aria-label' : 'aria-disabled', ariaLabel ? label : String(disabled));
    el.title = label;
  }
  function renderStage(first, count, dir) {
    const atStart = first === 1;
    const atEnd = first + count - 1 >= total;
    const rtl = dir === 'rtl';
    const left = rtl ? atEnd : atStart, right = rtl ? atStart : atEnd;
    button(stageLeft, left, rtl ? (left ? '已是最后一页' : '下一页（←）') : (left ? '已是第一页' : '上一页（←）'), true);
    button(stageRight, right, rtl ? (right ? '已是第一页' : '上一页（→）') : (right ? '已是最后一页' : '下一页（→）'), true);
  }
  function renderPage(n, first, count, dir) {
    const wanted = pages.slice(first - 1, first - 1 + count);
    // 只操作进出当前跨页的节点，千页章节不扫描整章。
    for (const page of marked) if (!wanted.includes(page)) page.classList.remove('current');
    for (const page of wanted) if (!marked.includes(page)) page.classList.add('current');
    marked = wanted;
    setPageNumber(n);
    const atStart = first === 1, atEnd = first + count - 1 >= total;
    button(previous, atStart, atStart ? '已是第一页' : '上一页');
    button(next, atEnd, atEnd ? '已是最后一页' : '下一页');
    renderStage(first, count, dir);
  }
  function renderProgress(n, mode) {
    if (!fill) return;
    const pct = mode === 'long' ? scrollProgress(win.scrollY, doc.documentElement.scrollHeight, win.innerHeight) : n / total;
    fill.style.width = (pct * 100).toFixed(2) + '%';
  }
  function bubbleNode(n, b) {
    return b === null ? null : doc.getElementById('p' + n + 'b' + b);
  }
  function highlight(n, b, center = true) {
    if (highlighted) highlighted.classList.remove('hl');
    highlighted = bubbleNode(n, b);
    if (highlighted) {
      highlighted.classList.add('hl');
      if (center) highlighted.scrollIntoView({ block: 'center' });
    }
    return highlighted?.id ?? null;
  }
  function headerBottom() { return topbar?.getBoundingClientRect().bottom ?? 0; }
  function bubbleInView() {
    if (!highlighted) return false;
    const box = highlighted.getBoundingClientRect(), viewport = win.visualViewport;
    return bubbleVisible(box, viewport?.offsetTop ?? 0, viewport?.height ?? win.innerHeight, headerBottom());
  }
  function longImagePosition(n) {
    return imagePosition(pages[n - 1].querySelector('img').getBoundingClientRect(), headerBottom(), win.innerHeight);
  }
  function currentLongPage() {
    const marker = readingMarker(win.innerHeight, headerBottom());
    return findLongPage(total, (index) => pages[index].getBoundingClientRect().top, marker,
      () => win.scrollY + win.innerHeight >= doc.documentElement.scrollHeight - 1);
  }
  function scrollToPage(n, mode) {
    if (mode === 'long') {
      if (topbar) reader.style.setProperty('--reader-header-height', topbar.getBoundingClientRect().height + 'px');
      pages[n - 1].scrollIntoView({ block: 'start' });
    } else reader.scrollIntoView();
  }
  function revealPageStart(n, onlyIfOutside) {
    const page = pages[n - 1], image = page.querySelector('img').getBoundingClientRect();
    const viewport = win.visualViewport, top = viewport?.offsetTop ?? 0;
    const visibleTop = Math.max(top, headerBottom()), visibleBottom = top + (viewport?.height ?? win.innerHeight);
    if ((onlyIfOutside ? image.bottom <= visibleTop : image.top < visibleTop) || image.top >= visibleBottom) {
      win.scrollBy({ top: page.getBoundingClientRect().top - visibleTop, behavior: 'instant' });
    }
  }
  function canScrollPage(direction) {
    const viewport = win.visualViewport, top = viewport?.offsetTop ?? 0;
    const visibleTop = Math.max(top, headerBottom()), visibleBottom = top + (viewport?.height ?? win.innerHeight);
    // 只读当前一页/跨页的图像边界，页尾工具与整章页数不参与判定。
    return marked.some((page) => {
      const image = page.querySelector('img').getBoundingClientRect();
      return direction > 0 ? image.bottom > visibleBottom + 1 : image.top < visibleTop - 1;
    });
  }
  function resumeTip(n) {
    let tip = doc.getElementById('resume-tip');
    if (!tip) {
      tip = doc.createElement('p');
      tip.id = 'resume-tip';
      tip.className = 'muted resume-tip';
      reader.parentNode.insertBefore(tip, reader);
    }
    tip.textContent = '已恢复到第 ' + n + ' 页';
  }
  return {
    setPageNumber, renderStage, renderPage, renderProgress, highlight, bubbleInView, longImagePosition, currentLongPage,
    hasBubble: (n, b) => Boolean(bubbleNode(n, b)),
    atPageStart: (n) => Math.abs(pages[n - 1].getBoundingClientRect().top - headerBottom()) <= 1,
    centerHighlight: () => highlighted?.scrollIntoView({ block: 'center', behavior: 'instant' }),
    scrollToPage, revealPageStart, canScrollPage, resumeTip,
  };
}
