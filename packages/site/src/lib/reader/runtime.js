// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Pagehaven · 页间 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
import { parseHash, clampPage, pageStep, spreadStartFor, nextPage, physicalDelta } from './navigation.js';
import {
  readingMarker, findLongPage, imagePosition, longOffsetForPosition, bubbleVisible,
  captureLongGeometry, scrollDeltaForGeometry, scrollProgress,
} from './long-layout.js';
import { isLongOffset as validLongOffset } from '../reading-progress.js';

// 保留现有控制器、生命周期和副作用次序；导航与几何计算由独立模块提供。
export function mountReader() {
  var reader = document.getElementById('reader');
  if (!reader) return;
  var pages = Array.prototype.slice.call(reader.querySelectorAll('.page'));
  var total = pages.length;
  if (!total) return;
  var topbar = document.querySelector('.topbar');
  var pagerEl = reader.querySelector('.pager');
  var bookmarksEl = document.getElementById('reader-bookmarks');

  var key = reader.dataset.key;
  var progressKey = 'gallery:progress:' + key;
  var settingsKey = 'gallery:reader:settings';
  var curEl = document.getElementById('page-input');
  var longTools = document.getElementById('long-tools');
  var longJump = document.getElementById('long-jump');
  var longPanel = document.getElementById('long-jump-panel');
  var longNumber = document.getElementById('long-page-number');
  var prevLink = document.getElementById('page-prev');
  var nextLink = document.getElementById('page-next');
  var stageLeft = document.getElementById('stage-left');
  var stageRight = document.getElementById('stage-right');
  var modeBtns = [
    { mode: 'single', el: document.getElementById('mode-single') },
    { mode: 'double', el: document.getElementById('mode-double') },
    { mode: 'long', el: document.getElementById('mode-long') },
  ];
  var fitBtn = document.getElementById('fit-btn');
  var fill = document.getElementById('progress-fill');
  var toggle = document.getElementById('text-toggle');
  var toc = document.getElementById('toc');
  var settingsPanel = document.getElementById('settings');
  var brightness = document.getElementById('brightness');
  var cur = 1;
  // 长条滚动会单独更新 cur。切换模式时按上次实际标记的页清理。
  var markedPages = [];
  var activeImages = [];
  var lookaheadImages = [];
  var hl = null;
  var scrollFrame = 0;
  var restoringLong = false;
  var longView = null;
  var savedLongOffset = 0;
  var longRestoreId = 0;
  var longRestoreFrame = 0;
  var longRestoreReady = null;
  var enhancement = null;
  var subscribers = [];
  var resumeInLongMode = history.state?.pagehavenLongResume === key;
  var settings = loadSettings();
  var hudPinned = false;
  var bookmarksPopoverOpen = false;
  var hudTopTimer = 0;
  var hudBottomTimer = 0;
  var bodyEl = document.body || null;
  var rootEl = document.documentElement || null;
  var bookmarksBtn = document.getElementById('bookmarks-btn');
  var findBtn = document.getElementById('chapter-find-btn');
  var findToolbar = findBtn?.parentNode;
  var findPopover = document.getElementById('chapter-find-popover');
  var findClose = document.getElementById('chapter-find-close');
  var findInput = document.getElementById('chapter-find-input');
  var copyPopover = document.getElementById('text-copy-popover');
  var copyPreview = document.getElementById('text-copy-preview');
  var copyBtn = document.getElementById('text-copy-btn');
  var copyLink = document.getElementById('text-copy-link');
  var copyManual = document.getElementById('text-copy-manual');
  var copyClose = document.getElementById('text-copy-close');
  var copyRevision = 0;
  var copyAnchor = null;
  var copyCurrentText = '';
  var copyActiveBox = null;
  var immersiveMql = typeof window.matchMedia === 'function'
    ? window.matchMedia('(min-height: 500px) and (hover: hover) and (pointer: fine)')
    : null;

  // 基础阅读器先于模块运行，输入法结束选词时也可能只标记键码 229。
  function isImeKey(e) { return e.isComposing || e.keyCode === 229; }

  function isImmersiveConfig() {
    return !enhancement && settings.mode !== 'long' && settings.fit === 'screen';
  }
  function isImmersiveViewport() {
    if (!isImmersiveConfig()) return false;
    if (document.fullscreenElement) return true;
    return Boolean(immersiveMql && immersiveMql.matches);
  }
  function syncHudMetrics() {
    if (!rootEl || !rootEl.style || typeof rootEl.style.setProperty !== 'function') return;
    if (topbar) rootEl.style.setProperty('--reader-topbar-h', topbar.getBoundingClientRect().height + 'px');
    if (pagerEl) rootEl.style.setProperty('--reader-pager-h', pagerEl.getBoundingClientRect().height + 'px');
  }
  function hasOpenOverlay() {
    if (toc && !toc.hidden) return true;
    if (settingsPanel && !settingsPanel.hidden) return true;
    if (findPopover && !findPopover.hidden) return true;
    if (bookmarksPopoverOpen) return true;
    if (bookmarksEl && bookmarksEl.querySelector && bookmarksEl.querySelector('[data-bookmark-editor]:not([hidden])')) return true;
    return false;
  }
  function hideCopyPopover() {
    copyRevision++;
    if (copyPopover) copyPopover.hidden = true;
    if (copyActiveBox) {
      copyActiveBox.classList.remove('copy-active');
      copyActiveBox = null;
    }
    copyCurrentText = '';
  }
  function showCopyPopover(text, anchorRect, boxEl) {
    if (!copyPopover || !copyPreview || !text) return;
    copyRevision++;
    var sel = window.getSelection();
    if (boxEl && sel && !sel.isCollapsed && (!boxEl.contains(sel.anchorNode) || !boxEl.contains(sel.focusNode))) boxEl = null;
    if (copyActiveBox && copyActiveBox !== boxEl) copyActiveBox.classList.remove('copy-active');
    copyActiveBox = boxEl || null;
    if (copyActiveBox) copyActiveBox.classList.add('copy-active');
    copyCurrentText = text;
    copyPreview.textContent = text;
    copyPreview.hidden = false;
    copyManual.hidden = true;
    copyBtn.textContent = '复制文字';
    copyLink.textContent = '复制台词链接';
    copyLink.hidden = !boxEl;
    copyPopover.hidden = false;
    copyAnchor = anchorRect;
    positionCopyPopover(anchorRect);
  }
  function positionCopyPopover(anchorRect) {
    if (anchorRect && copyPopover.style && typeof copyPopover.getBoundingClientRect === 'function') {
      var vw = window.innerWidth || 1280;
      var vh = window.innerHeight || 800;
      var box = copyPopover.getBoundingClientRect();
      var left = Math.min(Math.max(12, anchorRect.left + anchorRect.width / 2 - box.width / 2), Math.max(12, vw - box.width - 12));
      var top = anchorRect.top - box.height - 10;
      if (top < 12) top = Math.min(vh - box.height - 12, anchorRect.bottom + 10);
      copyPopover.style.left = Math.round(left) + 'px';
      copyPopover.style.top = Math.round(Math.max(12, top)) + 'px';
    }
  }
  function setBookmarksPopover(open) {
    bookmarksPopoverOpen = Boolean(open);
    if (bodyEl) bodyEl.classList.toggle('hud-bookmarks-open', bookmarksPopoverOpen);
    if (bookmarksBtn) bookmarksBtn.setAttribute('aria-expanded', String(bookmarksPopoverOpen));
    if (bookmarksPopoverOpen && isImmersiveViewport()) {
      setHudBottom(true);
    } else if (!bookmarksPopoverOpen && !hudPinned && !hasOpenOverlay()) {
      scheduleHudBottomClose();
    }
  }
  function syncBookmarkButtonState() {
    if (!bookmarksBtn || !bookmarksEl || !bookmarksEl.querySelector) return;
    var toggleBtn = bookmarksEl.querySelector('[data-bookmark-toggle]');
    if (!toggleBtn) return;
    var active = toggleBtn.getAttribute('aria-pressed') === 'true';
    bookmarksBtn.setAttribute('data-active', String(active));
    var star = bookmarksBtn.querySelector('.bookmarks-star');
    if (star) star.textContent = active ? '★' : '☆';
  }
  function setHudTop(open) {
    if (!bodyEl) return;
    if (hudTopTimer) { clearTimeout(hudTopTimer); hudTopTimer = 0; }
    bodyEl.classList.toggle('hud-top-open', Boolean(open));
  }
  function setHudBottom(open) {
    if (!bodyEl) return;
    if (hudBottomTimer) { clearTimeout(hudBottomTimer); hudBottomTimer = 0; }
    bodyEl.classList.toggle('hud-bottom-open', Boolean(open));
  }
  function scheduleHudTopClose(delay) {
    if (!bodyEl || hudPinned || hasOpenOverlay()) return;
    if (hudTopTimer) clearTimeout(hudTopTimer);
    hudTopTimer = setTimeout(function () {
      hudTopTimer = 0;
      if (!hudPinned && !hasOpenOverlay()) bodyEl.classList.remove('hud-top-open');
    }, typeof delay === 'number' ? delay : 180);
  }
  function scheduleHudBottomClose(delay) {
    if (!bodyEl || hudPinned || hasOpenOverlay()) return;
    if (hudBottomTimer) clearTimeout(hudBottomTimer);
    hudBottomTimer = setTimeout(function () {
      hudBottomTimer = 0;
      if (!hudPinned && !hasOpenOverlay()) bodyEl.classList.remove('hud-bottom-open');
    }, typeof delay === 'number' ? delay : 180);
  }
  function syncImmersiveState() {
    if (!bodyEl) return;
    var active = isImmersiveConfig();
    bodyEl.classList.toggle('reader-immersive', active);
    if (!active) {
      hudPinned = false;
      setBookmarksPopover(false);
      setHudTop(false);
      setHudBottom(false);
      bodyEl.classList.remove('hud-left-open', 'hud-right-open');
    }
    syncHudMetrics();
  }

  function readerState() {
    return { page: cur, requestedPage: cur, mode: settings.mode, dir: settings.dir, fit: settings.fit };
  }
  function notify() {
    subscribers.slice().forEach(function (fn) { fn(readerState()); });
  }
  reader.galleryReader = {
    getState: readerState,
    subscribe: function (fn) {
      subscribers.push(fn);
      return function () { subscribers = subscribers.filter(function (item) { return item !== fn; }); };
    },
    showPage: function (n) { show(n, {}); },
    showBubble: function (hash) {
      if (enhancement) location.hash = hash;
      else {
        replacePageHash(hash);
        applyHash(false);
      }
    },
    setEnhancement: function (adapter) { enhancement = adapter; syncImmersiveState(); },
    refresh: function () { applyHash(false); },
  };

  function loadSettings() {
    var d = { mode: 'single', dir: 'ltr', fit: 'screen', brightness: 100 };
    try {
      var s = JSON.parse(localStorage.getItem(settingsKey) || '{}');
      if (s.mode === 'single' || s.mode === 'long' || s.mode === 'double') d.mode = s.mode;
      else if (resumeInLongMode) d.mode = 'long';
      else if (location.search === '?resume') {
        var target = parseHash(location.hash);
        var saved = readSavedProgress(false);
        if (target && target.b === null && target.n === clamp(target.n) && saved?.url === reader.dataset.url
          && saved.n === target.n && validLongOffset(saved.longOffset)) {
          d.mode = 'long';
          // 新设备首次续读只在本次访问使用长条模式，刷新沿用，其他章节仍用原偏好。
          resumeInLongMode = true;
        }
      }
      if (s.dir === 'ltr' || s.dir === 'rtl') d.dir = s.dir;
      if (s.fit === 'screen' || s.fit === 'width') d.fit = s.fit;
      if (typeof s.brightness === 'number') d.brightness = s.brightness;
    } catch {
      /* 坏设置用默认 */
    }
    return d;
  }
  function saveSettings() {
    try {
      localStorage.setItem(settingsKey, JSON.stringify(settings));
    } catch {
      /* 隐私模式写不进去就算了 */
    }
  }
  function updateStageNav() {
    var first = spreadStart(cur);
    var atStart = first === 1;
    var atEnd = first + step() - 1 >= total;
    var isRtl = settings.dir === 'rtl';
    if (stageLeft) {
      var leftDisabled = isRtl ? atEnd : atStart;
      stageLeft.disabled = leftDisabled;
      var leftLabel = isRtl ? (leftDisabled ? '已是最后一页' : '下一页（←）') : (leftDisabled ? '已是第一页' : '上一页（←）');
      stageLeft.setAttribute('aria-label', leftLabel);
      stageLeft.title = leftLabel;
    }
    if (stageRight) {
      var rightDisabled = isRtl ? atStart : atEnd;
      stageRight.disabled = rightDisabled;
      var rightLabel = isRtl ? (rightDisabled ? '已是第一页' : '上一页（→）') : (rightDisabled ? '已是最后一页' : '下一页（→）');
      stageRight.setAttribute('aria-label', rightLabel);
      stageRight.title = rightLabel;
    }
  }
  function applySettings() {
    // 长条模式自行恢复图内位置，避免浏览器在 pageshow 后又滚到旧布局的像素坐标。
    if ('scrollRestoration' in history) history.scrollRestoration = settings.mode === 'long' ? 'manual' : 'auto';
    reader.classList.remove('mode-single', 'mode-long', 'mode-double', 'fit-screen', 'fit-width');
    reader.classList.add('mode-' + settings.mode);
    reader.classList.add('fit-' + settings.fit);
    if (settings.mode !== 'long' && longJump) longJump.open = false;
    if (findBtn && longTools) {
      var findControls = settings.mode === 'long' ? longTools : findToolbar;
      if (findBtn.parentNode !== findControls) findControls.prepend(findBtn);
    }
    // 共用同一个书签编辑器，切换模式时保留事件监听、备注草稿和目标页。
    if (bookmarksEl && longPanel) {
      if (settings.mode === 'long' && bookmarksEl.parentNode !== longPanel) longPanel.appendChild(bookmarksEl);
      else if (settings.mode !== 'long' && bookmarksEl.parentNode === longPanel) reader.insertBefore(bookmarksEl, longTools);
    }
    reader.classList.toggle('rtl', settings.dir === 'rtl');
    reader.style.setProperty('--reader-brightness', String(settings.brightness / 100));
    if (brightness) brightness.value = String(settings.brightness);
    var modeInput = settingsPanel.querySelector('input[name="reader-mode"][value="' + settings.mode + '"]');
    if (modeInput) modeInput.checked = true;
    var fitInput = settingsPanel.querySelector('input[name="reader-fit"][value="' + settings.fit + '"]');
    if (fitInput) fitInput.checked = true;
    var dirInput = settingsPanel.querySelector('input[name="reader-dir"][value="' + settings.dir + '"]');
    if (dirInput) dirInput.checked = true;
    modeBtns.forEach(function (item) {
      if (item.el) item.el.setAttribute('aria-pressed', String(item.mode === settings.mode));
    });
    if (fitBtn) {
      var isScreen = settings.fit === 'screen';
      fitBtn.setAttribute('aria-pressed', String(isScreen));
      fitBtn.textContent = isScreen ? '适应屏幕' : '适应宽度';
    }
    // 长条模式保留原生 lazy，只让浏览器加载视口附近的页。
    syncImmersiveState();
    updateStageNav();
    updateProgress();
    notify();
  }
  function setReaderMode(nextMode) {
    if (nextMode !== 'single' && nextMode !== 'double' && nextMode !== 'long') return;
    if (nextMode === settings.mode) return;
    updateLongPage();
    var target = parseHash(location.hash);
    if (!target || target.n !== cur) replacePageHash('#p' + cur);
    settings.mode = nextMode;
    saveSettings();
    applySettings();
    applyHash(false);
  }
  function setReaderFit(nextFit) {
    if (nextFit !== 'screen' && nextFit !== 'width') return;
    if (nextFit === settings.fit) return;
    settings.fit = nextFit;
    saveSettings();
    applySettings();
  }

  function replacePageHash(hash) {
    // 换页后清掉旧气泡的定位信息，保留本次续读所用的阅读模式。
    history.replaceState(resumeInLongMode ? { pagehavenLongResume: key } : null, '', hash);
  }
  function clamp(n) {
    return clampPage(n, total);
  }
  function step() {
    return pageStep(settings.mode, Boolean(enhancement));
  }
  function spreadStart(n) {
    return spreadStartFor(n, step());
  }
  function updateProgress() {
    if (!fill) return;
    var pct;
    if (settings.mode === 'long') {
      pct = scrollProgress(window.scrollY, document.documentElement.scrollHeight, window.innerHeight);
    } else {
      pct = cur / total;
    }
    fill.style.width = (pct * 100).toFixed(2) + '%';
  }
  function bubbleInView() {
    if (!hl) return false;
    var box = hl.getBoundingClientRect();
    var viewport = window.visualViewport;
    var top = viewport?.offsetTop ?? 0;
    return bubbleVisible(box, top, viewport?.height ?? window.innerHeight, topbar?.getBoundingClientRect().bottom ?? 0);
  }
  function updateLongPage() {
    if (settings.mode !== 'long' || restoringLong) return;
    // 转屏后的旧像素坐标可能已落到另一页。先找回上帧的画面，再按新布局判页。
    if (longView && longView.width !== window.innerWidth && longView.n === cur && (window.visualViewport?.scale ?? 1) === 1) {
      if (longView.bubble && longView.bubble === hl) hl.scrollIntoView({ block: 'center', behavior: 'instant' });
      else {
        var pos = longImagePosition(cur);
        window.scrollBy({ top: scrollDeltaForGeometry(pos, longView.ratio, longView.gap), behavior: 'instant' });
      }
    }
    // 台词仍在眼前时保留命中页，即使导航栏下方还能看到上一页。
    var visibleBubble = bubbleInView();
    if (!visibleBubble) updateLongPageNumber();
    return rememberLongView(visibleBubble);
  }
  function rememberLongView(visibleBubble) {
    var pos = longImagePosition(cur);
    // 只在内存记住正在看的图。页首留白按像素保留，图内画面随图高缩放。
    var geometry = captureLongGeometry(pos, { visibleBubble, scrollY: window.scrollY, scale: window.visualViewport?.scale ?? 1 });
    longView = geometry ? { n: cur, width: window.innerWidth, ...geometry, bubble: visibleBubble ? hl : null } : null;
    return pos;
  }
  function updateLongPageNumber() {
    var marker = readingMarker(window.innerHeight, topbar?.getBoundingClientRect().bottom ?? 0);
    var n = findLongPage(total, (index) => pages[index].getBoundingClientRect().top, marker,
      () => window.scrollY + window.innerHeight >= document.documentElement.scrollHeight - 1);
    if (n === cur) return;
    setCurrentPage(n);
    saveProgress(n);
    // 同一页内滚动保留检索气泡的深链，跨页后才更新 hash。
    var target = parseHash(location.hash);
    if (!target || target.n !== n) {
      highlight(n, null);
      replacePageHash('#p' + n);
    }
    notify();
  }
  function onScroll() {
    if (scrollFrame) return;
    scrollFrame = window.requestAnimationFrame(function () {
      scrollFrame = 0;
      updateLongPage();
      updateProgress();
    });
  }
  function pageImage(page) { return page.querySelector('img'); }
  function setImagePriority(img, priority) {
    var loading = priority === 'auto' ? 'lazy' : 'eager';
    if (img.fetchPriority !== priority) img.fetchPriority = priority;
    if (img.loading !== loading) img.loading = loading;
  }
  function updatePageImages() {
    var visible = settings.mode === 'long' || enhancement ? [] : markedPages.map(pageImage);
    var ahead = [];
    if (visible.length && visible.every(function (img) { return img.complete && img.naturalWidth > 0; })) {
      var start = spreadStart(cur) - 1 + visible.length;
      ahead = pages.slice(start, start + visible.length).map(pageImage);
    }
    // 只检查旧、新的两个跨页。跳页或切换模式后释放已离开范围的图片优先级。
    activeImages.concat(lookaheadImages).forEach(function (img) {
      if (!visible.includes(img) && !ahead.includes(img)) setImagePriority(img, 'auto');
    });
    activeImages = visible;
    lookaheadImages = ahead;
    visible.forEach(function (img) { setImagePriority(img, 'high'); });
    ahead.forEach(function (img) { setImagePriority(img, 'low'); });
  }
  // load 不冒泡。只在当前页成功后预读，旧请求晚到或图源重试不会抢先触发预读。
  reader.addEventListener('load', function (event) {
    if (activeImages.includes(event.target)) updatePageImages();
  }, true);
  function saveProgress(n, longOffset) {
    try {
      localStorage.setItem(
        progressKey,
        JSON.stringify({
          url: reader.dataset.url,
          title: reader.dataset.title,
          series: reader.dataset.series,
          issue: reader.dataset.issue,
          n: n,
          longOffset: longOffset || undefined,
          ts: Date.now(),
        }),
      );
      savedLongOffset = longOffset || 0;
    } catch {
      /* 写不进去就算了 */
    }
  }
  // 以图高的万分比记录导航栏下方的画面，在不同宽度下仍能找到同一格。
  function longImagePosition(n) {
    var image = pageImage(pages[n - 1]).getBoundingClientRect();
    var top = topbar?.getBoundingClientRect().bottom ?? 0;
    return imagePosition(image, top, window.innerHeight);
  }
  function checkpointLongPage() {
    if (settings.mode !== 'long' || restoringLong) return;
    var pos = updateLongPage();
    var offset = longOffsetForPosition(pos);
    if (offset !== savedLongOffset) saveProgress(cur, offset);
    rememberLongCheckpoint(pos, offset);
  }
  function rememberLongCheckpoint(pos, offset) {
    var position = { n: cur, longOffset: offset };
    // 同一标签能多次打开同一条台词。后退、前进使用各自历史条目的停留处。
    var previous = history.state?.pagehavenBubble;
    if (hl && previous?.visitId) {
      position.visitId = previous.visitId;
      if (pos.height > pos.viewportHeight && !bubbleInView()) position.bubble = hl.id;
      if (previous.bubble !== position.bubble || (position.bubble && previous.longOffset !== offset)) {
        try {
          history.replaceState({ ...history.state, pagehavenBubble: position }, '');
        } catch { /* 历史条目不可写时仍可按台词链接定位。 */ }
      }
    }
    // 刷新可能在 pagehide 前就复制了历史条目，优先读取本标签最后保存的位置。
    try {
      var snapshot = JSON.stringify(position);
      if (window.sessionStorage.getItem(progressKey) !== snapshot) window.sessionStorage.setItem(progressKey, snapshot);
    } catch { /* 标签存储不可用时仍可从本机进度恢复。 */ }
  }
  function setCurrentPage(n) {
    cur = n;
    if (curEl) curEl.value = String(n);
    if (longNumber) longNumber.textContent = String(n);
  }
  function show(n, opts) {
    opts = opts || {};
    n = clamp(n);
    var first = spreadStart(n);
    var nextPages = pages.slice(first - 1, first - 1 + step());
    markedPages.forEach(function (page) {
      if (!nextPages.includes(page)) page.classList.remove('current');
    });
    nextPages.forEach(function (page) {
      if (!markedPages.includes(page)) page.classList.add('current');
    });
    markedPages = nextPages;
    setCurrentPage(n);
    hideCopyPopover();
    var atStart = first === 1;
    var atEnd = first + step() - 1 >= total;
    if (prevLink) {
      prevLink.disabled = atStart;
      prevLink.setAttribute('aria-disabled', String(atStart));
      prevLink.title = atStart ? '已是第一页' : '上一页';
    }
    if (nextLink) {
      nextLink.disabled = atEnd;
      nextLink.setAttribute('aria-disabled', String(atEnd));
      nextLink.title = atEnd ? '已是最后一页' : '下一页';
    }
    updateStageNav();
    if (!opts.keepHash) {
      highlight(n, null);
      replacePageHash('#p' + n);
    }
    if (!restoringLong) saveProgress(n);
    updateProgress();
    updatePageImages();
    if (opts.scroll) {
      if (settings.mode === 'long') {
        if (topbar) reader.style.setProperty('--reader-header-height', topbar.getBoundingClientRect().height + 'px');
        pages[n - 1].scrollIntoView({ block: 'start' });
      } else reader.scrollIntoView();
    }
    notify();
  }
  function highlight(n, b, center = true) {
    if (hl) hl.classList.remove('hl');
    hl = b === null ? null : document.getElementById('p' + n + 'b' + b);
    if (hl) {
      hl.classList.add('hl');
      if (center) hl.scrollIntoView({ block: 'center' });
    }
  }
  function cancelLongRestore() {
    longView = null;
    longRestoreId++;
    restoringLong = false;
    if (longRestoreFrame) window.cancelAnimationFrame(longRestoreFrame);
    if (longRestoreReady) document.removeEventListener('DOMContentLoaded', longRestoreReady);
    longRestoreFrame = 0;
    longRestoreReady = null;
  }
  function restoreLongPage(n, b, scroll, longOffset) {
    cancelLongRestore();
    var restoreId = longRestoreId;
    restoringLong = true;
    n = clamp(n);
    show(n, { keepHash: true });
    // 内联脚本执行时页尾尚未解析。等完整文档布局后定位，避免短末页被旧滚动上限截住。
    var start = function () {
      longRestoreReady = null;
      longRestoreFrame = window.requestAnimationFrame(function () {
        if (restoreId !== longRestoreId) return;
        var layoutWidth = window.innerWidth;
        show(n, { keepHash: true, scroll: scroll });
        if (longOffset) {
          var pos = longImagePosition(n);
          if (pos.height > pos.viewportHeight) {
            var pixels = pos.height * longOffset / 10000;
            window.scrollBy({ top: pixels - pos.offset, behavior: 'instant' });
          }
        }
        highlight(n, b, longOffset === undefined);
        // 气泡深链没有传入偏移；以完成定位后的实际画面为准，同帧保存本机及标签进度。
        var position = longImagePosition(n);
        var offset = longOffsetForPosition(position);
        saveProgress(n, offset);
        rememberLongCheckpoint(position, offset);
        // 程序触发的 scroll 可能晚于定位到达；此帧内仍不得覆盖恢复目标。
        longRestoreFrame = window.requestAnimationFrame(function () {
          if (restoreId !== longRestoreId) return;
          // 跳页或续读尚未就绪就转屏，仍用原目标在新宽度下定位。
          if (layoutWidth !== window.innerWidth) { start(); return; }
          longRestoreFrame = 0;
          restoringLong = false;
          rememberLongView(bubbleInView());
          updateProgress();
        });
      });
    };
    if (document.readyState === 'loading') {
      longRestoreReady = start;
      document.addEventListener('DOMContentLoaded', start, { once: true });
    } else start();
  }
  function readSavedProgress(useTabPosition) {
    if (useTabPosition) {
      try {
        var tab = JSON.parse(window.sessionStorage.getItem(progressKey));
        if (tab && Number.isSafeInteger(tab.n) && tab.n > 0) return tab;
      } catch { /* 使用本机进度。 */ }
    }
    try {
      var saved = JSON.parse(localStorage.getItem(progressKey));
      if (saved && (saved.url === undefined || saved.url === reader.dataset.url)) return saved;
    } catch { /* 坏记录忽略 */ }
    return null;
  }
  function revisitedBubbleOffset(target, navType) {
    var position = history.state?.pagehavenBubble;
    if (!position?.visitId) {
      // 在文档尚未完成定位时就能刷新。先标识这次访问，避免套用同一链接上次的标签快照。
      try {
        history.replaceState({ ...history.state, pagehavenBubble: { visitId: Math.random().toString(36) } }, '');
      } catch { /* 不能写入历史时照常定位台词。 */ }
      return;
    }
    if (navType !== 'reload' && navType !== 'back_forward') return;
    if (navType === 'reload') {
      try {
        var tab = JSON.parse(window.sessionStorage.getItem(progressKey));
        if (tab?.visitId === position.visitId) position = tab;
      } catch { /* 标签存储不可用时使用历史条目。 */ }
    }
    if (position?.n === target.n && position.bubble === 'p' + target.n + 'b' + target.b &&
        (position.longOffset === 0 || validLongOffset(position.longOffset))) return position.longOffset;
  }
  function applyHash(scroll, initial) {
    cancelLongRestore();
    var t = parseHash(location.hash);
    var resumeLink = initial && location.search === '?resume';
    if (resumeLink) history.replaceState(resumeInLongMode ? { ...history.state, pagehavenLongResume: key } : history.state, '', reader.dataset.url + location.hash);
    var navType = initial && window.performance?.getEntriesByType('navigation')[0]?.type;
    var revisit = navType === 'reload' || navType === 'back_forward';
    var resumeLong = settings.mode === 'long' && (resumeLink || revisit);
    var saved = !t || (resumeLong && t.b === null) ? readSavedProgress(revisit && !resumeLink && settings.mode === 'long') : null;
    var resumed = clamp(saved?.n);
    var longOffset = saved?.n === resumed && (!t || t.n === resumed) && validLongOffset(saved.longOffset) ? saved.longOffset : 0;
    if (t) {
      if (settings.mode === 'long') {
        // 退役气泡或已不存在的页只定位页码；不能把旧气泡编号套到夹取后的另一页。
        var missingBubble = t.b !== null && (t.n !== clamp(t.n) || !document.getElementById('p' + t.n + 'b' + t.b));
        var offset = missingBubble ? 0 : t.b === null ? longOffset : revisitedBubbleOffset(t, navType);
        restoreLongPage(t.n, missingBubble ? null : t.b, true, offset);
      } else {
        show(t.n, { keepHash: true, scroll: scroll });
        highlight(t.n, t.b);
        if (!hl && spreadStart(cur) !== cur) revealPageStart(cur, true);
      }
      return;
    }
    // 没有 hash：恢复本话的上次进度（首页「继续阅读」也靠这份记录）
    if (settings.mode === 'long') restoreLongPage(resumed, null, resumed > 1 || longOffset > 0, longOffset);
    else show(resumed, { keepHash: true });
    if (resumed > 1 && settings.mode !== 'long') {
      var tip = document.getElementById('resume-tip');
      if (!tip) {
        tip = document.createElement('p');
        tip.id = 'resume-tip';
        tip.className = 'muted resume-tip';
        reader.parentNode.insertBefore(tip, reader);
      }
      tip.textContent = '已恢复到第 ' + resumed + ' 页';
      if (spreadStart(resumed) !== resumed) revealPageStart(resumed, true);
    }
  }
  function turnToPage(n) {
    var previous = cur;
    show(n);
    if (cur === previous || enhancement || settings.mode === 'long') return;
    revealPageStart(cur, spreadStart(previous) === spreadStart(cur));
  }
  function revealPageStart(n, onlyIfOutside) {
    var page = pages[n - 1];
    var image = page.querySelector('img').getBoundingClientRect();
    var viewport = window.visualViewport;
    var viewportTop = viewport?.offsetTop ?? 0;
    var visibleTop = Math.max(viewportTop, topbar?.getBoundingClientRect().bottom ?? 0);
    var visibleBottom = viewportTop + (viewport?.height ?? window.innerHeight);
    // 换跨页从新页开头读。同组内选页时，只有目标图已离开视口才移动。
    if ((onlyIfOutside ? image.bottom <= visibleTop : image.top < visibleTop) || image.top >= visibleBottom) {
      // 将页首（包括加载状态和重试按钮）放在吸顶导航下方。
      window.scrollBy({ top: page.getBoundingClientRect().top - visibleTop, behavior: 'instant' });
    }
  }
  function go(delta) {
    if (enhancement) {
      enhancement.navigate(delta);
      return;
    }
    if (settings.mode === 'long') {
      window.scrollBy({ top: delta * window.innerHeight * 0.9, behavior: 'smooth' });
      return;
    }
    // delta 永远表示章节顺序；按钮与空格不会因阅读方向而倒退。
    var n = nextPage(cur, delta, step(), total);
    if (n === null) return;
    turnToPage(n);
  }
  function goPhysical(delta) {
    // 只有左右键、点击区域、滑动需要从物理方向映射到章节顺序。
    go(physicalDelta(delta, settings.dir));
  }
  function openPanel(el, open) {
    if (!el) return;
    el.hidden = !open;
    if (el === toc && tocBtn) tocBtn.setAttribute('aria-expanded', String(Boolean(open)));
    if (el === settingsPanel && settingsBtn) settingsBtn.setAttribute('aria-expanded', String(Boolean(open)));
    if (el === findPopover && findBtn) {
      if (open && longJump) longJump.open = false;
      el.classList.remove('browsing-hits');
      findBtn.setAttribute('aria-expanded', String(Boolean(open)));
    }
    if (open && isImmersiveViewport()) {
      setHudBottom(true);
    } else if (!open && !hudPinned && !hasOpenOverlay()) {
      scheduleHudTopClose();
      scheduleHudBottomClose();
    }
  }
  function closeAll() {
    openPanel(toc, false);
    openPanel(settingsPanel, false);
    openPanel(findPopover, false);
    setBookmarksPopover(false);
    hideCopyPopover();
    hudPinned = false;
    setHudTop(false);
    setHudBottom(false);
  }

  reader.classList.add('js');
  applySettings();
  applyHash(false, true);

  if (curEl) {
    curEl.addEventListener('change', function () {
      var n = parseInt(curEl.value, 10);
      if (!isNaN(n)) turnToPage(n);
    });
  }
  if (longJump) {
    var jumpForm = longJump.querySelector('form');
    var jumpInput = jumpForm.querySelector('input');
    var jumpSummary = longJump.querySelector('summary');
    jumpForm.addEventListener('submit', function (e) {
      e.preventDefault();
      var n = jumpInput.valueAsNumber;
      if (!Number.isSafeInteger(n) || n < 1 || n > total) return;
      longJump.open = false;
      jumpSummary.focus({ preventScroll: true });
      replacePageHash('#p' + n);
      restoreLongPage(n, null, true);
    });
    longJump.addEventListener('toggle', function () {
      if (!longJump.open) jumpForm.reset();
    });
    longJump.addEventListener('keydown', function (e) {
      if (e.key !== 'Escape' || !longJump.open || isImeKey(e)) return;
      e.preventDefault();
      longJump.open = false;
      jumpSummary.focus({ preventScroll: true });
    });
  }
  if (prevLink) {
    prevLink.addEventListener('click', function (e) {
      e.preventDefault();
      if (prevLink.disabled) return;
      go(-1);
    });
  }
  if (nextLink) {
    nextLink.addEventListener('click', function (e) {
      e.preventDefault();
      if (nextLink.disabled) return;
      go(1);
    });
  }
  if (findInput) {
    findInput.addEventListener('keydown', function (e) {
      if (e.key !== 'Escape' || isImeKey(e)) return;
      openPanel(findPopover, false);
      if (findBtn) findBtn.focus({ preventScroll: true });
      e.preventDefault();
    });
    if (findBtn) {
      findBtn.addEventListener('click', function () {
        var next = Boolean(findPopover && findPopover.hidden);
        openPanel(toc, false);
        openPanel(settingsPanel, false);
        setBookmarksPopover(false);
        openPanel(findPopover, next);
        if (next) {
          findInput.focus({ preventScroll: true });
          if (typeof findInput.select === 'function') findInput.select();
        }
      });
    }
    if (findClose) {
      findClose.addEventListener('click', function () {
        openPanel(findPopover, false);
        if (findBtn) findBtn.focus({ preventScroll: true });
      });
    }
  }
  if (copyBtn && copyLink) {
    async function copyFromPopover(button, payload) {
      if (!payload) return;
      var revision = ++copyRevision;
      var isLink = button === copyLink;
      var copied = false;
      try {
        if (navigator.clipboard) {
          await navigator.clipboard.writeText(payload);
          copied = true;
        }
      } catch { /* 浏览器可能只允许通过选区复制。 */ }
      if (revision !== copyRevision) return;
      if (!copied) {
        copyManual.value = payload;
        copyManual.setAttribute('aria-label', isLink ? '手动复制台词链接' : '手动复制文字');
        copyPreview.hidden = true;
        copyManual.hidden = false;
        copyManual.focus({ preventScroll: true });
        copyManual.select();
        try { copied = document.execCommand('copy'); } catch { /* 保留选区供手动复制。 */ }
      }
      if (copied) {
        if (!copyManual.hidden) button.focus({ preventScroll: true });
        copyManual.hidden = true;
        copyPreview.hidden = false;
      }
      copyLink.textContent = '复制台词链接';
      copyBtn.textContent = '复制文字';
      if (copied) {
        button.textContent = isLink ? '链接已复制' : '已复制 ✓';
        setTimeout(function () {
          if (revision === copyRevision) button.textContent = isLink ? '复制台词链接' : '复制文字';
        }, 1500);
      } else {
        button.textContent = isLink ? '请手动复制链接' : '请手动复制文字';
      }
      positionCopyPopover(copyAnchor);
    }
    copyBtn.addEventListener('mousedown', function (e) { e.preventDefault(); });
    copyBtn.addEventListener('click', function () {
      var sel = window.getSelection();
      var picked = sel && copyPreview.contains(sel.anchorNode) && copyPreview.contains(sel.focusNode)
        ? sel.toString().trim() : '';
      copyFromPopover(copyBtn, picked || copyCurrentText);
    });
    copyLink.addEventListener('mousedown', function (e) { e.preventDefault(); });
    copyLink.addEventListener('click', function () {
      if (!copyActiveBox) return;
      var url = new URL(reader.dataset.url, location.origin);
      url.hash = copyActiveBox.id;
      copyFromPopover(copyLink, url.href);
    });
  }
  if (copyClose) {
    copyClose.addEventListener('click', hideCopyPopover);
  }
  if (copyPopover) {
    reader.addEventListener('mouseup', function () {
      var sel = window.getSelection ? window.getSelection() : null;
      if (!sel || sel.isCollapsed) return;
      var picked = sel.toString().trim();
      if (!picked) return;
      var anchor = sel.anchorNode && (sel.anchorNode.nodeType === 1 ? sel.anchorNode : sel.anchorNode.parentElement);
      if (!anchor || !anchor.closest || !anchor.closest('.text-layer')) return;
      var boxEl = anchor.closest('.box');
      var rangeRect = sel.rangeCount ? sel.getRangeAt(0).getBoundingClientRect() : anchor.getBoundingClientRect();
      showCopyPopover(picked, rangeRect, boxEl);
    });
  }
  if (stageLeft) {
    stageLeft.addEventListener('click', function () { goPhysical(-1); });
  }
  if (stageRight) {
    stageRight.addEventListener('click', function () { goPhysical(1); });
  }
  modeBtns.forEach(function (item) {
    if (item.el) item.el.addEventListener('click', function () { setReaderMode(item.mode); });
  });
  if (fitBtn) {
    fitBtn.addEventListener('click', function () { setReaderFit(settings.fit === 'screen' ? 'width' : 'screen'); });
  }
  var tocBtn = document.getElementById('toc-btn');
  var tocClose = document.getElementById('toc-close');
  var settingsBtn = document.getElementById('settings-btn');
  var fsBtn = document.getElementById('fullscreen-btn');
  if (bookmarksBtn) {
    bookmarksBtn.addEventListener('click', function () {
      var next = !bookmarksPopoverOpen;
      openPanel(toc, false);
      openPanel(settingsPanel, false);
      openPanel(findPopover, false);
      setBookmarksPopover(next);
    });
  }
  if (bookmarksEl && bookmarksEl.querySelector && typeof MutationObserver === 'function') {
    var bookmarkToggleEl = bookmarksEl.querySelector('[data-bookmark-toggle]');
    if (bookmarkToggleEl) {
      syncBookmarkButtonState();
      new MutationObserver(syncBookmarkButtonState).observe(bookmarkToggleEl, {
        attributes: true,
        attributeFilter: ['aria-pressed'],
      });
    }
  }
  if (tocBtn) tocBtn.addEventListener('click', function () { openPanel(toc, toc.hidden); openPanel(settingsPanel, false); openPanel(findPopover, false); setBookmarksPopover(false); });
  if (tocClose) tocClose.addEventListener('click', function () { openPanel(toc, false); });
  if (settingsBtn) settingsBtn.addEventListener('click', function () { openPanel(settingsPanel, settingsPanel.hidden); openPanel(toc, false); openPanel(findPopover, false); setBookmarksPopover(false); });
  if (fsBtn) {
    fsBtn.addEventListener('click', function () {
      if (document.fullscreenElement) document.exitFullscreen();
      else if (document.documentElement.requestFullscreen) document.documentElement.requestFullscreen();
    });
  }
  settingsPanel.addEventListener('change', function (e) {
    var t = e.target;
    if (t.name === 'reader-mode') {
      setReaderMode(t.value);
      return;
    }
    if (t.name === 'reader-fit') {
      setReaderFit(t.value);
      return;
    }
    if (t.name === 'reader-dir') settings.dir = t.value;
    else if (t.id === 'brightness') settings.brightness = Number(t.value);
    else return;
    saveSettings();
    applySettings();
  });
  if (brightness) {
    brightness.addEventListener('input', function () {
      settings.brightness = Number(brightness.value);
      reader.style.setProperty('--reader-brightness', String(settings.brightness / 100));
    });
  }
  window.addEventListener('hashchange', function () { applyHash(true); });
  window.addEventListener('scroll', onScroll, { passive: true });
  window.addEventListener('resize', function () { syncHudMetrics(); onScroll(); });
  document.addEventListener('fullscreenchange', syncImmersiveState);
  // 沉浸模式下鼠标靠近窗口上下边缘时即刻展开顶部导航与底部操作栏，展开后保留滞后缓冲防止误收起。
  var hasPointerMoved = false;
  var hudReadyAt = Date.now();
  var handleHudPointer = function (e) {
    if (!bodyEl || !isImmersiveViewport()) return;
    if (e.pointerType === 'touch') return;
    var y = e.clientY;
    var x = e.clientX;
    // 仅忽略页面刚加载时浏览器派发的合成 (0, 0) 事件，不阻挡用户从地址栏向下划入。
    if (!hasPointerMoved && x === 0 && y === 0 && Date.now() - hudReadyAt < 400) return;
    hasPointerMoved = true;
    var vh = window.innerHeight || 800;
    var vw = window.innerWidth || 1280;
    var topEnter = Math.min(160, Math.max(108, Math.round(vh * 0.14)));
    var bottomEnter = Math.min(176, Math.max(118, Math.round(vh * 0.16)));
    var sideEnter = Math.min(200, Math.max(132, Math.round(vw * 0.13)));
    var topZone = bodyEl.classList.contains('hud-top-open') ? topEnter + 48 : topEnter;
    var bottomZone = bodyEl.classList.contains('hud-bottom-open') ? bottomEnter + 48 : bottomEnter;
    var target = e.target;
    var inTop = y <= topZone || Boolean(target && target.closest && target.closest('.topbar, .chapter-head'));
    var inBottom = y >= vh - bottomZone || Boolean(target && target.closest && target.closest('.pager, #reader-bookmarks, #toc, #settings, #chapter-find-popover'));
    if (inTop) setHudTop(true);
    else scheduleHudTopClose();
    if (inBottom) setHudBottom(true);
    else scheduleHudBottomClose();
    bodyEl.classList.toggle('hud-left-open', x <= sideEnter);
    bodyEl.classList.toggle('hud-right-open', x >= vw - sideEnter);
  };
  if ('onpointermove' in window) {
    window.addEventListener('pointermove', handleHudPointer, { passive: true });
  } else {
    document.addEventListener('mousemove', handleHudPointer, { passive: true });
  }
  if (rootEl && typeof rootEl.addEventListener === 'function') {
    rootEl.addEventListener('pointerenter', handleHudPointer, { passive: true });
    rootEl.addEventListener('mouseleave', function (e) {
      if (!bodyEl || !isImmersiveViewport()) return;
      bodyEl.classList.remove('hud-left-open', 'hud-right-open');
      var vh = window.innerHeight || 800;
      var nearTop = typeof e.clientY === 'number' && e.clientY <= 16;
      var nearBottom = typeof e.clientY === 'number' && e.clientY >= vh - 16;
      scheduleHudTopClose(nearTop ? 420 : 180);
      scheduleHudBottomClose(nearBottom ? 420 : 180);
    });
  }
  document.addEventListener('focusin', function (e) {
    if (!isImmersiveViewport()) return;
    var target = e.target;
    if (!target || !target.closest) return;
    if (target.closest('.topbar, .chapter-head')) setHudTop(true);
    if (target.closest('.pager, #reader-bookmarks')) setHudBottom(true);
  });
  // 手机切到后台时也保存，避免系统回收标签页前来不及触发 pagehide。
  document.addEventListener('visibilitychange', function () {
    if (document.hidden) checkpointLongPage();
  });
  window.addEventListener('pagehide', function () {
    if (bodyEl) bodyEl.classList.remove('reader-immersive', 'hud-top-open', 'hud-bottom-open', 'hud-left-open', 'hud-right-open', 'hud-bookmarks-open');
    checkpointLongPage();
  });
  document.addEventListener('keydown', function (e) {
    if (enhancement) return;
    if (e.defaultPrevented || isImeKey(e) || e.altKey || e.ctrlKey || e.metaKey) return;
    if (e.key === 'Escape' && (!toc.hidden || !settingsPanel.hidden || bookmarksPopoverOpen || (findPopover && !findPopover.hidden) || (copyPopover && !copyPopover.hidden))) {
      var returnTo = !toc.hidden ? tocBtn : (!settingsPanel.hidden ? settingsBtn : ((findPopover && !findPopover.hidden) ? findBtn : (bookmarksPopoverOpen ? bookmarksBtn : null)));
      closeAll();
      if (returnTo) returnTo.focus({ preventScroll: returnTo === findBtn });
      e.preventDefault();
      return;
    }
    var t = e.target;
    if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'BUTTON' || t.tagName === 'SELECT' || t.tagName === 'A' || t.isContentEditable || t.closest?.('.toc, .settings, .long-jump, .reader-bookmarks, .chapter-find-popover, .text-copy-popover'))) return;
    if (e.key === '/' && findPopover && findInput) {
      openPanel(toc, false);
      openPanel(settingsPanel, false);
      setBookmarksPopover(false);
      openPanel(findPopover, true);
      findInput.focus({ preventScroll: true });
      if (typeof findInput.select === 'function') findInput.select();
      e.preventDefault();
      return;
    }
    if (e.key === 'ArrowLeft') goPhysical(-1);
    else if (e.key === 'ArrowRight') goPhysical(1);
    else if (e.key === ' ') go(1);
    else if (e.key === 'f') {
      if (document.fullscreenElement) document.exitFullscreen();
      else if (document.documentElement.requestFullscreen) document.documentElement.requestFullscreen();
    } else if (e.key === 't') {
      openPanel(toc, toc.hidden);
      openPanel(settingsPanel, false);
      openPanel(findPopover, false);
      setBookmarksPopover(false);
    } else if (e.key === 'Escape') closeAll();
    else return;
    e.preventDefault();
  });
  reader.addEventListener('click', function (e) {
    if (enhancement) return;
    if (e.target.closest('a') || e.target.closest('button') || e.target.closest('input') || e.target.closest('.toc') || e.target.closest('.settings') || e.target.closest('.reader-bookmarks') || e.target.closest('.chapter-find-popover') || e.target.closest('.text-copy-popover')) return;
    var boxEl = e.target.closest('.box');
    if (boxEl) {
      var boxSel = window.getSelection ? window.getSelection() : null;
      var picked = boxSel && boxSel.toString ? boxSel.toString().trim() : '';
      var text = picked || (boxEl.textContent || '').replace(/\s+/g, ' ').trim();
      if (text) showCopyPopover(text, boxEl.getBoundingClientRect(), boxEl);
      return;
    }
    if (copyPopover && !copyPopover.hidden) {
      hideCopyPopover();
      return;
    }
    var frame = e.target.closest('.frame');
    if (!frame) return;
    var sel = window.getSelection();
    if (sel && sel.toString()) return;
    if (isImmersiveViewport() && hasOpenOverlay()) {
      closeAll();
      return;
    }
    var r = frame.getBoundingClientRect();
    var rel = (e.clientX - r.left) / (r.width || 1);
    if (isImmersiveViewport() && rel >= 0.35 && rel <= 0.65) {
      hudPinned = !hudPinned;
      setHudTop(hudPinned);
      setHudBottom(hudPinned);
      return;
    }
    goPhysical(rel < 0.5 ? -1 : 1);
  });
  var swipeStart = null;
  function canSwipePage() {
    return !enhancement && settings.mode !== 'long' && (window.visualViewport?.scale ?? 1) <= 1;
  }
  // 第二根手指可能落在阅读器外，整次缩放手势都应留给浏览器。
  document.addEventListener('touchstart', function (e) {
    swipeStart = null;
    if (e.touches.length !== 1 || !canSwipePage() || e.target.closest?.('#reader') !== reader) return;
    if (e.target.closest('button, input, textarea, select, a, .toc, .settings, .box, .reader-bookmarks')) return;
    var touch = e.touches[0];
    swipeStart = { id: touch.identifier, x: touch.clientX, y: touch.clientY };
  }, { capture: true, passive: true });
  reader.addEventListener('touchcancel', function () { swipeStart = null; }, { passive: true });
  reader.addEventListener('touchend', function (e) {
    var start = swipeStart;
    swipeStart = null;
    if (!start || !canSwipePage() || e.touches.length || e.changedTouches.length !== 1) return;
    var touch = e.changedTouches[0];
    if (touch.identifier !== start.id) return;
    var dx = touch.clientX - start.x;
    var dy = touch.clientY - start.y;
    if (Math.abs(dx) < 50 || Math.abs(dx) <= Math.abs(dy)) return;
    goPhysical(dx < 0 ? 1 : -1);
  }, { passive: true });
  if (toggle) {
    toggle.addEventListener('change', function () {
      reader.classList.toggle('show-text', toggle.checked);
    });
  }
}
