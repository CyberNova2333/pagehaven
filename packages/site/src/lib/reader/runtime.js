// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Pagehaven · 页间 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
import { parseHash, clampPage, pageStep, spreadStartFor, nextPage, physicalDelta } from './navigation.js';
import {
  readingMarker, findLongPage, imagePosition, longOffsetForPosition, bubbleVisible,
  captureLongGeometry, scrollDeltaForGeometry, scrollProgress,
} from './long-layout.js';
import { isLongOffset as validLongOffset } from '../reading-progress.js';
import { loadReaderSettings, saveReaderSettings, createSettingsControls, isReaderMode, isReaderFit } from './settings.js';
import { createTextCopy } from './text-copy.js';
import { createReaderOverlays } from './overlays.js';
import { bindNavigationControls, bindStageNavigation, bindFullscreenButton, bindReaderInput } from './input.js';

// 唯一阅读状态所有者：保留导航、恢复和持久化次序，输入及界面模块只发出命令。
export function mountReader() {
  var reader = document.getElementById('reader');
  if (!reader) return;
  var pages = Array.prototype.slice.call(reader.querySelectorAll('.page'));
  var total = pages.length;
  if (!total) return;
  var topbar = document.querySelector('.topbar');

  var key = reader.dataset.key;
  var progressKey = 'gallery:progress:' + key;
  var curEl = document.getElementById('page-input');
  var longNumber = document.getElementById('long-page-number');
  var prevLink = document.getElementById('page-prev');
  var nextLink = document.getElementById('page-next');
  var stageLeft = document.getElementById('stage-left');
  var stageRight = document.getElementById('stage-right');
  var fill = document.getElementById('progress-fill');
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
  const { settings, resumeInLongMode } = loadReaderSettings({
    resumeInLongMode: history.state?.pagehavenLongResume === key,
    location, total, chapterUrl: reader.dataset.url, readSavedProgress,
  });
  const settingsControls = createSettingsControls(reader);
  const textCopy = createTextCopy(reader);
  const isEnhanced = () => Boolean(enhancement);
  const overlays = createReaderOverlays(reader, { getSettings: () => ({ mode: settings.mode, fit: settings.fit }), isEnhanced, textCopy });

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
    setEnhancement: function (adapter) { enhancement = adapter; overlays.syncImmersiveState(); },
    refresh: function () { applyHash(false); },
  };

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
    settingsControls.render(settings);
    overlays.syncImmersiveState();
    updateStageNav();
    updateProgress();
    notify();
  }
  function setReaderMode(nextMode) {
    if (!isReaderMode(nextMode)) return;
    if (nextMode === settings.mode) return;
    updateLongPage();
    var target = parseHash(location.hash);
    if (!target || target.n !== cur) replacePageHash('#p' + cur);
    settings.mode = nextMode;
    saveReaderSettings(settings);
    applySettings();
    applyHash(false);
  }
  function setReaderFit(nextFit) {
    if (!isReaderFit(nextFit)) return;
    if (nextFit === settings.fit) return;
    settings.fit = nextFit;
    saveReaderSettings(settings);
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
    textCopy.hide();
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
  reader.classList.add('js');
  applySettings();
  applyHash(false, true);

  bindNavigationControls(total, {
    turnToPage, go,
    jumpLongPage(n) {
      replacePageHash('#p' + n);
      restoreLongPage(n, null, true);
    },
  });
  overlays.bindFindControls();
  textCopy.bind();
  bindStageNavigation(goPhysical);
  settingsControls.bindModeButtons({ getFit: () => settings.fit, setMode: setReaderMode, setFit: setReaderFit });
  overlays.bindPanelControls();
  bindFullscreenButton();
  settingsControls.bindPreferenceInputs({
    setMode: setReaderMode,
    setFit: setReaderFit,
    setDirection(value) {
      settings.dir = value;
      saveReaderSettings(settings);
      applySettings();
    },
    setBrightness(value) {
      settings.brightness = value;
      saveReaderSettings(settings);
      applySettings();
    },
    previewBrightness(value) {
      settings.brightness = value;
      settingsControls.renderBrightness(value);
    },
  });
  window.addEventListener('hashchange', function () { applyHash(true); });
  window.addEventListener('scroll', onScroll, { passive: true });
  window.addEventListener('resize', function () { overlays.syncHudMetrics(); onScroll(); });
  document.addEventListener('fullscreenchange', overlays.syncImmersiveState);
  overlays.bindHud();
  // 手机切到后台时也保存，避免系统回收标签页前来不及触发 pagehide。
  document.addEventListener('visibilitychange', function () {
    if (document.hidden) checkpointLongPage();
  });
  window.addEventListener('pagehide', function () {
    overlays.hideForPageExit();
    checkpointLongPage();
  });
  bindReaderInput(reader, { getMode: () => settings.mode, isEnhanced, go, goPhysical, overlays, textCopy });
}
