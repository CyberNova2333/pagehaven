// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Pagehaven · 页间 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
import { parseHash, clampPage, pageStep, spreadStartFor, nextPage, physicalDelta } from './navigation.js';
import { longOffsetForPosition, captureLongGeometry, scrollDeltaForGeometry } from './long-layout.js';
import { isLongOffset } from '../reading-progress.js';
import { loadReaderSettings, saveReaderSettings, isReaderMode, isReaderFit } from './settings.js';
import { createLongRestoration } from './restoration.js';

// 单一业务所有者。其余模块只接收状态快照或命令，不自行改写页码、hash 或进度。
export function createReaderController({
  dataset, total, view, images, progress, settingsControls, overlays, textCopy,
  win = window, doc = document, browserHistory = history, browserLocation = location,
  readSettings, writeSettings,
}) {
  let page = 1, bubble = null, enhancement = null;
  let longView = null, scrollFrame = 0, suspended = false, resumeTarget = null;
  let subscribers = [], publication = 0, compactLayout = false;
  const { settings, resumeInLongMode } = loadReaderSettings({
    resumeInLongMode: browserHistory.state?.pagehavenLongResume === dataset.key,
    location: browserLocation, total, chapterUrl: dataset.url, readSavedProgress: progress.read, read: readSettings,
  });
  const isEnhanced = () => Boolean(enhancement);
  const effectiveMode = () => compactLayout && settings.mode === 'double' ? 'single' : settings.mode;
  const getState = () => ({ page, requestedPage: page, mode: effectiveMode(), preferredMode: settings.mode, dir: settings.dir, fit: settings.fit });
  const clamp = (n) => clampPage(n, total);
  const step = () => pageStep(effectiveMode(), isEnhanced());
  const spread = (n = page) => spreadStartFor(n, step());
  const renderProgress = () => view.renderProgress(page, effectiveMode());
  const syncImages = () => images.sync(spread(), step(), effectiveMode() !== 'long' && !enhancement);
  const highlight = (n, b, center) => { bubble = view.highlight(n, b, center); };

  function publish() {
    // 每次发布一个完整状态；若订阅者同步触发新导航，停止旧批次通知。
    const revision = ++publication;
    const snapshot = getState();
    for (const fn of subscribers.slice()) {
      if (revision !== publication) return false;
      fn({ ...snapshot });
    }
    return revision === publication;
  }

  function replaceHash(hash) {
    browserHistory.replaceState(resumeInLongMode ? { pagehavenLongResume: dataset.key } : null, '', hash);
  }

  function renderSettings() {
    settingsControls.render({ ...settings, mode: effectiveMode(), preferredMode: settings.mode });
    overlays.syncImmersiveState();
    view.renderStage(spread(), step(), settings.dir);
    renderProgress();
  }

  // 只呈现目标。提交、URL 和订阅通知由具体导航命令决定。
  function display(n) {
    page = clamp(n);
    view.renderPage(page, spread(), step(), settings.dir);
    textCopy.hide();
    renderProgress();
    syncImages();
  }

  function rememberLongView(visibleBubble) {
    const pos = view.longImagePosition(page);
    const geometry = captureLongGeometry(pos, { visibleBubble, scrollY: win.scrollY, scale: win.visualViewport?.scale ?? 1 });
    longView = geometry ? { n: page, width: win.innerWidth, ...geometry, bubble: visibleBubble ? bubble : null } : null;
    return pos;
  }

  function updateLongPage(notify = true) {
    if (settings.mode !== 'long' || suspended) return;
    if (restoration.isActive()) {
      // 首帧定位已提交后，读者可能在稳定帧之前继续滚动、切模式或离开。
      // 此时采样眼前画面；尚未定位或宽度已变时仍由原恢复目标负责。
      if (!restoration.isPositioned()) return;
      restoration.cancel();
    }
    if (longView && longView.width !== win.innerWidth && longView.n === page && (win.visualViewport?.scale ?? 1) === 1) {
      if (longView.bubble && longView.bubble === bubble) view.centerHighlight();
      else {
        const pos = view.longImagePosition(page);
        win.scrollBy({ top: scrollDeltaForGeometry(pos, longView.ratio, longView.gap), behavior: 'instant' });
      }
    }
    const visibleBubble = view.bubbleInView();
    const n = visibleBubble ? page : view.currentLongPage();
    const changed = n !== page;
    if (changed) {
      page = n;
      view.setPageNumber(n);
      progress.commit(n);
      const target = parseHash(browserLocation.hash);
      if (!target || target.n !== n) {
        highlight(n, null);
        replaceHash('#p' + n);
      }
    }
    const pos = rememberLongView(visibleBubble);
    if (changed && notify && !publish()) return;
    if (settings.mode === 'long' && !suspended && !restoration.isActive()) return pos;
  }

  function onScroll() {
    if (scrollFrame || suspended) return;
    const frame = win.requestAnimationFrame(() => {
      if (scrollFrame !== frame) return;
      scrollFrame = 0;
      if (suspended) return;
      updateLongPage();
      renderProgress();
    });
    scrollFrame = frame;
  }

  function commitLongPosition(n, pos, force, reclaim = false) {
    const anchor = bubble ? { id: bubble, outsideView: pos.height > pos.viewportHeight && !view.bubbleInView() } : null;
    progress.commit(n, longOffsetForPosition(pos), { force, snapshot: true, bubble: anchor, reclaim });
  }

  function checkpointLongPage(reclaim = false) {
    if (settings.mode !== 'long' || suspended) return;
    const pos = updateLongPage();
    if (pos && settings.mode === 'long' && !suspended && !restoration.isActive()) commitLongPosition(page, pos, false, reclaim);
  }

  const restoration = createLongRestoration({
    doc, win,
    prepare(target) { display(target.n); publish(); },
    position({ n, b, scroll, longOffset }, isCurrent) {
      display(n);
      if (scroll) view.scrollToPage(n, 'long');
      // 保留恢复首帧的通知边界，让订阅者有机会取消旧目标。
      publish();
      if (!isCurrent()) return;
      if (longOffset) {
        const pos = view.longImagePosition(n);
        if (pos.height > pos.viewportHeight) win.scrollBy({ top: pos.height * longOffset / 10000 - pos.offset, behavior: 'instant' });
      }
      highlight(n, b, longOffset === undefined);
      return view.longImagePosition(n);
    },
    commit: (target, pos) => commitLongPosition(target.n, pos, true),
    settle() { rememberLongView(view.bubbleInView()); renderProgress(); },
  });

  function cancelRestore() { longView = null; restoration.cancel(); }
  function restoreLongPage(n, b, scroll, longOffset) {
    cancelRestore();
    restoration.start({ n: clamp(n), b, scroll, longOffset });
  }

  function jumpLongPage(n) {
    if (suspended) return;
    n = clamp(n);
    replaceHash('#p' + n);
    restoreLongPage(n, null, true);
  }

  function applyHash(scroll = false, initial = false) {
    if (suspended) return;
    cancelRestore();
    const target = parseHash(browserLocation.hash);
    const resumeLink = initial && browserLocation.search === '?resume';
    if (resumeLink) browserHistory.replaceState(resumeInLongMode
      ? { ...browserHistory.state, pagehavenLongResume: dataset.key } : browserHistory.state, '', dataset.url + browserLocation.hash);
    const navType = initial && win.performance?.getEntriesByType('navigation')[0]?.type;
    const revisit = navType === 'reload' || navType === 'back_forward';
    const resumeLong = settings.mode === 'long' && (resumeLink || revisit);
    const saved = !target || (resumeLong && target.b === null) ? progress.read(revisit && !resumeLink && settings.mode === 'long') : null;
    const resumed = clamp(saved?.n);
    const offset = saved?.n === resumed && (!target || target.n === resumed) && isLongOffset(saved.longOffset) ? saved.longOffset : 0;

    if (target && settings.mode === 'long') {
      const missing = target.b !== null && (target.n !== clamp(target.n) || !view.hasBubble(target.n, target.b));
      const longOffset = missing ? 0 : target.b === null ? offset : progress.revisitedBubbleOffset(target, navType);
      restoreLongPage(target.n, missing ? null : target.b, true, longOffset);
      return;
    }
    if (settings.mode === 'long') {
      restoreLongPage(resumed, null, resumed > 1 || offset > 0, offset);
      return;
    }
    display(target ? target.n : resumed);
    progress.commit(page);
    if (target) {
      if (scroll) view.scrollToPage(page, settings.mode);
      highlight(target.n, target.b);
      if (!bubble && spread() !== page) view.revealPageStart(page, true);
    } else if (resumed > 1) {
      view.resumeTip(resumed);
      if (spread() !== page) view.revealPageStart(page, true);
    }
    publish();
  }

  function selectPage(n, reveal = false) {
    if (suspended) return;
    if (settings.mode === 'long') { jumpLongPage(n); return; }
    const previous = page;
    cancelRestore();
    display(n);
    highlight(page, null);
    replaceHash('#p' + page);
    progress.commit(page);
    if (reveal && previous !== page && !enhancement) view.revealPageStart(page, spread(previous) === spread());
    publish();
  }

  function showBubble(hash) {
    if (suspended) return;
    if (enhancement) browserLocation.hash = hash;
    else { replaceHash(hash); applyHash(); }
  }

  function setMode(mode) {
    if (suspended || !isReaderMode(mode) || mode === settings.mode) return;
    updateLongPage(false);
    const target = parseHash(browserLocation.hash);
    if (!target || target.n !== page) replaceHash('#p' + page);
    settings.mode = mode;
    saveReaderSettings(settings, writeSettings);
    renderSettings();
    applyHash();
  }

  function setPreference(name, value) {
    if (suspended || (name === 'fit' && (!isReaderFit(value) || settings.fit === value))) return;
    settings[name] = value;
    saveReaderSettings(settings, writeSettings);
    renderSettings();
    publish();
  }

  // 当前可用宽度只约束呈现，不改写用户选择，也不重新解释旧 hash 或续读记录。
  function setCompactLayout(value) {
    if (suspended || compactLayout === Boolean(value)) return;
    const previousMode = effectiveMode();
    compactLayout = Boolean(value);
    if (previousMode === effectiveMode()) return;
    renderSettings();
    display(page);
    if (bubble) view.centerHighlight();
    else view.revealPageStart(page, true);
    publish();
  }

  // 异步界面改变文档几何时，采样眼前的位置，再一次性换布局并归位。
  // 尚未定位时重排同一目标；已经定位后，以读者眼前的最新画面交接布局。
  function updateLayout(change, compact = compactLayout) {
    if (suspended) return;
    const isLong = settings.mode === 'long';
    const transaction = isLong ? restoration.interrupt() : null;
    const interrupted = transaction?.positioned ? null : transaction;
    let geometry = null;
    let atPageStart = false;
    if (isLong && !interrupted) {
      updateLongPage(false);
      const visibleBubble = view.bubbleInView();
      rememberLongView(visibleBubble);
      geometry = longView;
      // 手机第一页可与文档顶重合；零滚动时由页码锚点区分页首和普通章节开头。
      const target = parseHash(browserLocation.hash);
      const pageAnchor = target?.n === page && target.b === null;
      atPageStart = !visibleBubble && (win.visualViewport?.scale ?? 1) === 1 &&
        (win.scrollY > 0 || pageAnchor) && view.atPageStart(page);
    }
    change();
    compactLayout = Boolean(compact);
    renderSettings();
    if (interrupted) {
      const { n, b, scroll, longOffset } = interrupted.target;
      restoreLongPage(n, b, scroll, longOffset);
      return;
    }
    display(page);
    if (geometry || atPageStart) {
      if (geometry?.bubble) view.centerHighlight();
      else if (atPageStart) view.scrollToPage(page, 'long');
      else win.scrollBy({ top: scrollDeltaForGeometry(view.longImagePosition(page), geometry.ratio, geometry.gap), behavior: 'instant' });
      const pos = rememberLongView(view.bubbleInView());
      // 居中台词在新布局中的图内偏移会变化；可见画面与续读快照同帧更新。
      // 相同比例的纯几何转换由进度仓库去重，不新增一次阅读记录。
      commitLongPosition(page, pos, false);
    } else if (bubble && !isLong) view.centerHighlight();
    else if (!isLong) view.revealPageStart(page, true);
    renderProgress();
    publish();
  }

  function go(delta) {
    if (suspended) return;
    if (enhancement) { enhancement.navigate(delta); return; }
    if (settings.mode === 'long') { win.scrollBy({ top: delta * win.innerHeight * 0.9, behavior: 'smooth' }); return; }
    const n = nextPage(page, delta, step(), total);
    if (n !== null) selectPage(n, true);
  }

  function suspend(persisted) {
    if (suspended) return;
    checkpointLongPage();
    const interrupted = restoration.interrupt();
    if (persisted && interrupted) {
      if (interrupted.positioned) rememberLongView(view.bubbleInView());
      else resumeTarget = interrupted.target;
    }
    suspended = true;
    if (scrollFrame) win.cancelAnimationFrame(scrollFrame);
    scrollFrame = 0;
    images.suspend();
    overlays.hideForPageExit();
    textCopy.hide();
  }

  function resume(persisted) {
    if (!persisted || !suspended) return;
    suspended = false;
    overlays.restoreAfterPageShow();
    images.resume();
    if (resumeTarget) {
      const { n, b, scroll, longOffset } = resumeTarget;
      resumeTarget = null;
      restoreLongPage(n, b, scroll, longOffset);
    } else {
      if (settings.mode === 'long') checkpointLongPage(true);
      else {
        // 增强组件可能在挂起时释放接管；先恢复基础跨页，再让增强组件异步重建。
        view.renderPage(page, spread(), step(), settings.dir);
        progress.commit(page, 0, { force: false, reclaim: true });
      }
      renderProgress();
    }
  }

  const bridge = {
    getState,
    isEnhanced,
    setCompactLayout,
    updateLayout,
    closePanels: () => overlays.closeAll(),
    hasBlockingOverlay: () => overlays.hasBlockingOverlay(),
    turnToPage: (n) => selectPage(n, true),
    goPhysical: (delta) => go(physicalDelta(delta, settings.dir)),
    subscribe(fn) {
      subscribers.push(fn);
      return () => { subscribers = subscribers.filter((item) => item !== fn); };
    },
    showPage: (n) => selectPage(n),
    showBubble,
    setEnhancement(adapter) {
      if (enhancement === adapter) return;
      enhancement = adapter;
      if (!suspended) overlays.syncImmersiveState();
      syncImages();
    },
    refresh: () => applyHash(),
  };

  return {
    bridge, getState, isEnhanced,
    start() { renderSettings(); applyHash(false, true); },
    turnToPage: (n) => selectPage(n, true), jumpLongPage, go, goPhysical: (delta) => go(physicalDelta(delta, settings.dir)),
    setMode, setFit: (value) => setPreference('fit', value),
    setDirection: (value) => setPreference('dir', value), setBrightness: (value) => setPreference('brightness', value),
    previewBrightness(value) {
      if (suspended) return;
      settings.brightness = value;
      settingsControls.renderBrightness(value);
    },
    applyHash, onScroll, checkpointLongPage, suspend, resume,
  };
}
