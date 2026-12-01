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
import { createReaderProgress } from './progress.js';
import { createLongRestoration } from './restoration.js';

// 唯一阅读状态所有者：保留导航、恢复和持久化次序，输入及界面模块只发出命令。
export function mountReader() {
  var reader = document.getElementById('reader');
  if (!reader) return;
  var pages = Array.prototype.slice.call(reader.querySelectorAll('.page'));
  var total = pages.length;
  if (!total) return;
  var topbar = document.querySelector('.topbar');

  var key = reader.dataset.key;
  const progress = createReaderProgress(reader.dataset);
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
  var longView = null;
  let suspended = false;
  let resumeTarget = null;
  const restoration = createLongRestoration({
    prepare: (target) => show(target.n, { keepHash: true }),
    position: positionLongPage,
    commit: (target, pos) => commitLongPosition(target.n, pos, true),
    settle() {
      rememberLongView(bubbleInView());
      updateProgress();
    },
  });
  var enhancement = null;
  var subscribers = [];
  const { settings, resumeInLongMode } = loadReaderSettings({
    resumeInLongMode: history.state?.pagehavenLongResume === key,
    location, total, chapterUrl: reader.dataset.url, readSavedProgress: progress.read,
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
    showPage: function (n) {
      if (suspended) return;
      if (settings.mode === 'long') jumpLongPage(n);
      else show(n, { commit: true });
    },
    showBubble: function (hash) {
      if (suspended) return;
      if (enhancement) location.hash = hash;
      else {
        replacePageHash(hash);
        applyHash(false);
      }
    },
    setEnhancement: function (adapter) { enhancement = adapter; if (!suspended) overlays.syncImmersiveState(); },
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
    if (settings.mode !== 'long' || suspended || restoration.isActive()) return;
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
    if (settings.mode !== 'long' || suspended || restoration.isActive()) return;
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
    progress.commit(n);
    // 同一页内滚动保留检索气泡的深链，跨页后才更新 hash。
    var target = parseHash(location.hash);
    if (!target || target.n !== n) {
      highlight(n, null);
      replacePageHash('#p' + n);
    }
    notify();
  }
  function onScroll() {
    if (scrollFrame || suspended) return;
    const frame = window.requestAnimationFrame(() => {
      if (scrollFrame !== frame) return;
      scrollFrame = 0;
      if (suspended) return;
      updateLongPage();
      updateProgress();
    });
    scrollFrame = frame;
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
  // 以图高的万分比记录导航栏下方的画面，在不同宽度下仍能找到同一格。
  function longImagePosition(n) {
    var image = pageImage(pages[n - 1]).getBoundingClientRect();
    var top = topbar?.getBoundingClientRect().bottom ?? 0;
    return imagePosition(image, top, window.innerHeight);
  }
  function commitLongPosition(n, pos, force, reclaim = false) {
    const bubble = hl ? { id: hl.id, outsideView: pos.height > pos.viewportHeight && !bubbleInView() } : null;
    progress.commit(n, longOffsetForPosition(pos), { force, snapshot: true, bubble, reclaim });
  }
  function checkpointLongPage(reclaim = false) {
    if (settings.mode !== 'long' || suspended || restoration.isActive()) return;
    const pos = updateLongPage();
    // 判页通知期间可能已经切换模式或发起另一恢复事务。
    if (!pos || settings.mode !== 'long' || suspended || restoration.isActive()) return;
    commitLongPosition(cur, pos, false, reclaim);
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
    if (opts.commit) progress.commit(n);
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
    restoration.cancel();
  }
  function restoreLongPage(n, b, scroll, longOffset) {
    cancelLongRestore();
    restoration.start({ n: clamp(n), b, scroll, longOffset });
  }
  function positionLongPage({ n, b, scroll, longOffset }, isCurrent) {
    show(n, { keepHash: true, scroll });
    if (!isCurrent()) return;
    if (longOffset) {
      const pos = longImagePosition(n);
      if (pos.height > pos.viewportHeight) {
        window.scrollBy({ top: pos.height * longOffset / 10000 - pos.offset, behavior: 'instant' });
      }
    }
    highlight(n, b, longOffset === undefined);
    // 首帧按定位后真实布局保存，不等待恢复事务稳定。
    return longImagePosition(n);
  }
  function jumpLongPage(n) {
    n = clamp(n);
    replacePageHash('#p' + n);
    restoreLongPage(n, null, true);
  }
  function applyHash(scroll, initial) {
    if (suspended) return;
    cancelLongRestore();
    var t = parseHash(location.hash);
    var resumeLink = initial && location.search === '?resume';
    if (resumeLink) history.replaceState(resumeInLongMode ? { ...history.state, pagehavenLongResume: key } : history.state, '', reader.dataset.url + location.hash);
    var navType = initial && window.performance?.getEntriesByType('navigation')[0]?.type;
    var revisit = navType === 'reload' || navType === 'back_forward';
    var resumeLong = settings.mode === 'long' && (resumeLink || revisit);
    var saved = !t || (resumeLong && t.b === null) ? progress.read(revisit && !resumeLink && settings.mode === 'long') : null;
    var resumed = clamp(saved?.n);
    var longOffset = saved?.n === resumed && (!t || t.n === resumed) && validLongOffset(saved.longOffset) ? saved.longOffset : 0;
    if (t) {
      if (settings.mode === 'long') {
        // 退役气泡或已不存在的页只定位页码；不能把旧气泡编号套到夹取后的另一页。
        var missingBubble = t.b !== null && (t.n !== clamp(t.n) || !document.getElementById('p' + t.n + 'b' + t.b));
        var offset = missingBubble ? 0 : t.b === null ? longOffset : progress.revisitedBubbleOffset(t, navType);
        restoreLongPage(t.n, missingBubble ? null : t.b, true, offset);
      } else {
        show(t.n, { keepHash: true, scroll: scroll, commit: true });
        highlight(t.n, t.b);
        if (!hl && spreadStart(cur) !== cur) revealPageStart(cur, true);
      }
      return;
    }
    // 没有 hash：恢复本话的上次进度（首页「继续阅读」也靠这份记录）
    if (settings.mode === 'long') restoreLongPage(resumed, null, resumed > 1 || longOffset > 0, longOffset);
    else show(resumed, { keepHash: true, commit: true });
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
    if (settings.mode === 'long') { jumpLongPage(n); return; }
    show(n, { commit: true });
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
    turnToPage, go, jumpLongPage,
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
  window.addEventListener('pagehide', function (event) {
    if (suspended) return;
    checkpointLongPage();
    const interrupted = restoration.interrupt();
    if (event.persisted && interrupted) {
      if (interrupted.positioned) rememberLongView(bubbleInView());
      else resumeTarget = interrupted.target;
    }
    suspended = true;
    if (scrollFrame) window.cancelAnimationFrame(scrollFrame);
    scrollFrame = 0;
    overlays.hideForPageExit();
    textCopy.hide();
    resetInput();
  });
  window.addEventListener('pageshow', function (event) {
    if (!event.persisted || !suspended) return;
    suspended = false;
    overlays.restoreAfterPageShow();
    if (resumeTarget) {
      const { n, b, scroll, longOffset } = resumeTarget;
      resumeTarget = null;
      restoreLongPage(n, b, scroll, longOffset);
    } else {
      // BFCache 恢复的是本标签的画面，不从其他标签共享的进度重新选页。
      checkpointLongPage(true);
      updateProgress();
    }
  });
  const resetInput = bindReaderInput(reader, { getMode: () => settings.mode, isEnhanced, go, goPhysical, overlays, textCopy });
}
