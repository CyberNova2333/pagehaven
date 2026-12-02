// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Pagehaven · 页间 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).

const CONTROLS = 'a, button, input, textarea, select, summary, [contenteditable], .toc, .settings, .long-jump, .reader-bookmarks, .chapter-find-popover, .text-copy-popover';
const TAP_DELAY = 260, TAP_SLOP = 12, DOUBLE_TAP_SLOP = 32, SWIPE_DISTANCE = 50;

// 触摸只产生阅读/菜单命令。页码、URL 和进度仍由控制器统一提交。
// 多指始终留给浏览器；分页的图内 2 倍缩放只变换 frame 内图片和文字层。
export function createMobileInput(reader, {
  getState, isActive, isBlocked, goPhysical, toggleMenu, hideMenu,
  doc = document, win = window,
}) {
  const now = () => win.performance?.now?.() ?? Date.now();
  const textMode = () => Boolean(doc.body?.classList.contains('mobile-text-mode'));
  const selected = () => Boolean(win.getSelection?.()?.toString());
  const nativeZoom = () => (win.visualViewport?.scale ?? 1) > 1;
  let gesture = null, pendingTap = null, tapTimer = 0, zoom = null;
  let multiple = false, canceledTouchClick = false, suppressClickUntil = -Infinity;
  let manualScroll = false, lastManualScroll = -Infinity;
  let stateKey = '', configKey = '';

  function configuration() {
    const state = getState();
    return [state.mode, state.dir, state.fit, isActive(), isBlocked(), textMode()].join(':');
  }
  function key() { return getState().page + ':' + configuration(); }
  function cancelTap() {
    if (tapTimer) win.clearTimeout(tapTimer);
    tapTimer = 0;
    pendingTap = null;
  }
  function clearZoom() {
    if (!zoom) return;
    zoom.frame.classList.remove('reader-zoomed');
    zoom.frame.style.removeProperty('--reader-pan-x');
    zoom.frame.style.removeProperty('--reader-pan-y');
    reader.removeEventListener('touchmove', pan);
    zoom = null;
  }
  function clearSwipeListener() { reader.removeEventListener('touchmove', preventSwipeScroll); }
  function reset() {
    if (gesture || pendingTap) canceledTouchClick = true;
    cancelTap();
    clearSwipeListener();
    gesture = null;
    multiple = false;
    manualScroll = false;
    lastManualScroll = -Infinity;
    clearZoom();
    configKey = configuration();
    stateKey = key();
  }
  function sync() {
    if (stateKey === key()) return;
    // 长条自然滚过页边界会发布新页码，不能因此忘记正在衰减的手动惯性。
    const keepScroll = getState().mode === 'long' && configKey === configuration();
    const wasManual = manualScroll, lastScroll = lastManualScroll;
    reset();
    if (keepScroll) { manualScroll = wasManual; lastManualScroll = lastScroll; }
  }
  function frameFor(target) {
    if (!target?.closest || target.closest(CONTROLS)) return null;
    if (target.closest('.box') && textMode()) return null;
    const frame = target.closest('.frame');
    return frame && reader.contains(frame) ? frame : null;
  }
  function allowed() {
    return isActive() && !doc.hidden && !isBlocked() && !textMode() && !selected() && !nativeZoom();
  }
  function current(tap) {
    return allowed() && tap.key === key() && tap.frame.isConnected !== false;
  }
  function rememberTouch() {
    // touchend 后的兼容 click 可能落到刚显示的新一页，不能只按旧 frame 身份过滤。
    suppressClickUntil = now() + 750;
  }
  function consume(event) {
    event.preventDefault?.();
    return true;
  }
  function setPan(x, y) {
    zoom.x = Math.min(0, Math.max(-zoom.width, x));
    zoom.y = Math.min(0, Math.max(-zoom.height, y));
    zoom.frame.style.setProperty('--reader-pan-x', zoom.x + 'px');
    zoom.frame.style.setProperty('--reader-pan-y', zoom.y + 'px');
  }
  function toggleZoom(tap) {
    if (!current(tap) || getState().mode === 'long') return;
    if (zoom?.frame === tap.frame) clearZoom();
    else {
      clearZoom();
      const rect = tap.frame.getBoundingClientRect();
      if (!(rect.width > 0 && rect.height > 0)) return;
      zoom = { frame: tap.frame, width: rect.width, height: rect.height, x: 0, y: 0 };
      zoom.frame.classList.add('reader-zoomed');
      setPan(rect.left - tap.x, rect.top - tap.y);
      // 图内拖动取消单指原生平移；普通长条滚动始终使用被动监听。
      reader.addEventListener('touchmove', pan, { passive: false });
    }
    hideMenu();
  }
  function commitTap(tap) {
    if (!current(tap)) return;
    if (zoom || (tap.relative >= 0.35 && tap.relative <= 0.65)) toggleMenu();
    else {
      hideMenu();
      goPhysical(tap.relative < 0.5 ? -1 : 1);
    }
  }
  function queueTap(tap) {
    if (getState().mode === 'long') {
      commitTap(tap);
      return;
    }
    const previous = pendingTap;
    if (previous) {
      cancelTap();
      if (previous.frame === tap.frame && previous.key === tap.key &&
          (tap.paired || now() - previous.time <= TAP_DELAY) &&
          Math.hypot(tap.x - previous.x, tap.y - previous.y) <= DOUBLE_TAP_SLOP) {
        toggleZoom(tap);
        return;
      }
      commitTap(previous);
      if (!current(tap)) return;
    }
    pendingTap = tap;
    tapTimer = win.setTimeout(() => {
      tapTimer = 0;
      const pending = pendingTap;
      pendingTap = null;
      if (pending) commitTap(pending);
    }, TAP_DELAY);
  }
  function tapAt(frame, x, y) {
    // 双页共用一组屏幕分区；frame 只决定双击缩放的目标与锚点。
    const rect = reader.getBoundingClientRect();
    return { frame, x, y, relative: (x - rect.left) / (rect.width || 1), key: key(), time: now() };
  }
  function touchById(event, id, changed = false) {
    return Array.from(changed ? event.changedTouches : event.touches).find((touch) => touch.identifier === id);
  }
  function cancelTouches() {
    canceledTouchClick = true;
    clearSwipeListener();
    gesture = null;
    cancelTap();
    rememberTouch();
  }
  function start(event) {
    sync();
    clearSwipeListener();
    if (event.touches.length !== 1) {
      multiple = true;
      cancelTouches();
      return;
    }
    if (!multiple) canceledTouchClick = false;
    const frame = frameFor(event.target);
    if (multiple || !frame || !allowed() || event.defaultPrevented) {
      gesture = null;
      cancelTap();
      return;
    }
    const touch = event.touches[0];
    const paired = pendingTap && pendingTap.frame === frame && pendingTap.key === key() &&
      now() - pendingTap.time <= TAP_DELAY &&
      Math.hypot(touch.clientX - pendingTap.x, touch.clientY - pendingTap.y) <= DOUBLE_TAP_SLOP;
    if (paired && tapTimer) { win.clearTimeout(tapTimer); tapTimer = 0; }
    const stopped = manualScroll && now() - lastManualScroll < 150;
    // 只有手动拖动后的滚动属于惯性；轻点触发的 smooth scroll 不进入此状态。
    manualScroll = false;
    gesture = {
      ...tapAt(frame, touch.clientX, touch.clientY), id: touch.identifier,
      maxMove: 0, axis: null, stopped, paired, panX: zoom?.x ?? 0, panY: zoom?.y ?? 0,
    };
    if (!zoom && getState().mode !== 'long') reader.addEventListener('touchmove', preventSwipeScroll, { passive: false });
  }
  function move(event) {
    if (event.touches.length !== 1) {
      multiple = true;
      cancelTouches();
      return;
    }
    if (!gesture) return;
    if (!current(gesture)) { cancelTouches(); return; }
    const touch = touchById(event, gesture.id);
    if (!touch) { cancelTouches(); return; }
    const dx = touch.clientX - gesture.x, dy = touch.clientY - gesture.y;
    gesture.maxMove = Math.max(gesture.maxMove, Math.abs(dx), Math.abs(dy));
    if (gesture.maxMove > TAP_SLOP) cancelTap();
    if (!gesture.axis && gesture.maxMove > TAP_SLOP) gesture.axis = Math.abs(dx) > Math.abs(dy) * 1.2 ? 'x' : 'y';
    if (gesture.axis === 'y') clearSwipeListener();
    if (!zoom && gesture.axis === 'y') {
      manualScroll = true;
      lastManualScroll = now();
      cancelTap();
    }
  }
  function preventSwipeScroll(event) {
    if (zoom || !gesture || gesture.axis !== 'x' || event.touches.length !== 1 || !current(gesture)) return;
    // 横向已由阅读器接管；不让原生 fling 吞掉紧随其后的菜单按钮轻点。
    if (event.cancelable) event.preventDefault();
  }
  function pan(event) {
    if (!zoom || !gesture || gesture.frame !== zoom.frame || event.touches.length !== 1 || !current(gesture)) return;
    const touch = touchById(event, gesture.id);
    if (!touch) return;
    const dx = touch.clientX - gesture.x, dy = touch.clientY - gesture.y;
    if (Math.max(Math.abs(dx), Math.abs(dy)) <= TAP_SLOP) return;
    if (event.cancelable) event.preventDefault();
    setPan(gesture.panX + dx, gesture.panY + dy);
  }
  function end(event) {
    clearSwipeListener();
    if (event.touches.length) return;
    const start = gesture;
    gesture = null;
    if (multiple) { multiple = false; cancelTouches(); return; }
    if (!start) return;
    rememberTouch();
    const touch = touchById(event, start.id, true);
    if (!touch || event.changedTouches.length !== 1 || !current(start) || event.defaultPrevented) {
      cancelTap();
      return;
    }
    if (start.stopped) { cancelTap(); return; }
    const dx = touch.clientX - start.x, dy = touch.clientY - start.y;
    const moved = Math.max(start.maxMove, Math.abs(dx), Math.abs(dy));
    if (!zoom && getState().mode !== 'long' && start.axis !== 'y' &&
        Math.abs(dx) >= SWIPE_DISTANCE && Math.abs(dx) > Math.abs(dy) * 1.2) {
      cancelTap();
      hideMenu();
      goPhysical(dx < 0 ? 1 : -1);
      return;
    }
    if (moved > TAP_SLOP || now() - start.time > 450) { cancelTap(); return; }
    queueTap({ ...start, x: touch.clientX, y: touch.clientY, time: now() });
  }
  function handleClick(event) {
    sync();
    if (!isActive()) return false;
    const touchClick = event.sourceCapabilities?.firesTouchEvents === true || event.pointerType === 'touch';
    const compatibilityClick = touchClick || (now() <= suppressClickUntil && event.sourceCapabilities?.firesTouchEvents !== false);
    // 气泡继续交给原复制模块，但不能把已取消的多指动作解释为一次复制。
    if (canceledTouchClick && compatibilityClick && event.target?.closest?.('.box') && textMode()) return consume(event);
    const frame = frameFor(event.target);
    if (!frame) return false;
    // 选字、原生缩放和面板状态都不能落回旧的左右点击翻页逻辑。
    if (!allowed()) return true;
    // 能识别来源时不依赖计时窗口，主线程繁忙也不能让迟到的触摸 click 翻第二次。
    if (compatibilityClick) return consume(event);
    if (!Number.isFinite(event.clientX) || !Number.isFinite(event.clientY)) return true;
    queueTap(tapAt(frame, event.clientX, event.clientY));
    return consume(event);
  }

  doc.addEventListener('touchstart', start, { capture: true, passive: true });
  doc.addEventListener('touchmove', move, { capture: true, passive: true });
  doc.addEventListener('touchend', end, { capture: true, passive: true });
  doc.addEventListener('touchcancel', () => { multiple = false; cancelTouches(); }, { capture: true, passive: true });
  doc.addEventListener('selectionchange', () => { if (selected()) reset(); });
  doc.addEventListener('visibilitychange', () => { if (doc.hidden) reset(); });
  win.addEventListener('scroll', () => { if (manualScroll) lastManualScroll = now(); }, { passive: true });
  win.addEventListener('resize', reset, { passive: true });
  win.addEventListener('pagehide', reset);
  sync();
  return { isActive, handleClick, reset, sync };
}
