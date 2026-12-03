// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Pagehaven · 页间 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
import { isImeKey } from '../ime-key.js';

// HUD、面板、焦点与计时器属于此实例；阅读器只调用明确的界面命令。
export function createReaderOverlays(reader, {
  getSettings, isEnhanced, textCopy,
  doc = document, win = window,
  schedule = (callback, delay) => setTimeout(callback, delay),
  cancel = (timer) => clearTimeout(timer),
}) {
  const topbar = doc.querySelector('.topbar');
  const pagerEl = reader.querySelector('.pager');
  const bookmarksEl = doc.getElementById('reader-bookmarks');
  const bookmarksBtn = doc.getElementById('bookmarks-btn');
  const toc = doc.getElementById('toc');
  const tocBtn = doc.getElementById('toc-btn');
  const tocClose = doc.getElementById('toc-close');
  const settingsPanel = doc.getElementById('settings');
  const settingsBtn = doc.getElementById('settings-btn');
  const findBtn = doc.getElementById('chapter-find-btn');
  const findPopover = doc.getElementById('chapter-find-popover');
  const findClose = doc.getElementById('chapter-find-close');
  const findInput = doc.getElementById('chapter-find-input');
  const longJump = doc.getElementById('long-jump');
  const bodyEl = doc.body || null;
  const rootEl = doc.documentElement || null;
  let hudPinned = false;
  let bookmarksPopoverOpen = false;
  let hudTopTimer = 0;
  let hudBottomTimer = 0;
  var immersiveMql = typeof win.matchMedia === 'function'
    ? win.matchMedia('(min-height: 500px) and (hover: hover) and (pointer: fine)')
    : null;

  function isImmersiveConfig() {
    const { mode, fit } = getSettings();
    return !isEnhanced() && mode !== 'long' && fit === 'screen';
  }
  function isImmersiveViewport() {
    if (bodyEl?.classList.contains('reader-mobile')) return false;
    if (!isImmersiveConfig()) return false;
    if (doc.fullscreenElement) return true;
    return Boolean(immersiveMql && immersiveMql.matches);
  }
  function syncHudMetrics() {
    if (!rootEl || !rootEl.style || typeof rootEl.style.setProperty !== 'function') return;
    if (topbar) rootEl.style.setProperty('--reader-topbar-h', topbar.getBoundingClientRect().height + 'px');
    if (pagerEl) rootEl.style.setProperty('--reader-pager-h', pagerEl.getBoundingClientRect().height + 'px');
  }
  function hasBlockingOverlay() {
    return Boolean((toc && !toc.hidden) || (settingsPanel && !settingsPanel.hidden)
      || (findPopover && !findPopover.hidden) || bookmarksPopoverOpen);
  }
  function hasOpenOverlay() {
    if (hasBlockingOverlay()) return true;
    // 编辑草稿用于保持 HUD，收起或行内的编辑器不阻挡漫画画布手势。
    if (bookmarksEl && bookmarksEl.querySelector && bookmarksEl.querySelector('[data-bookmark-editor]:not([hidden])')) return true;
    return false;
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
    if (hudTopTimer) { cancel(hudTopTimer); hudTopTimer = 0; }
    bodyEl.classList.toggle('hud-top-open', Boolean(open));
  }
  function setHudBottom(open) {
    if (!bodyEl) return;
    if (hudBottomTimer) { cancel(hudBottomTimer); hudBottomTimer = 0; }
    bodyEl.classList.toggle('hud-bottom-open', Boolean(open));
  }
  function scheduleHudTopClose(delay) {
    if (!bodyEl || hudPinned || hasOpenOverlay()) return;
    if (hudTopTimer) cancel(hudTopTimer);
    hudTopTimer = schedule(function () {
      hudTopTimer = 0;
      if (!hudPinned && !hasOpenOverlay()) bodyEl.classList.remove('hud-top-open');
    }, typeof delay === 'number' ? delay : 180);
  }
  function scheduleHudBottomClose(delay) {
    if (!bodyEl || hudPinned || hasOpenOverlay()) return;
    if (hudBottomTimer) cancel(hudBottomTimer);
    hudBottomTimer = schedule(function () {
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

  function openPanel(el, open) {
    if (!el) return;
    const closedFind = el === findPopover && !open && !el.hidden;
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
    // 同步终止本次面板会话的待提交操作；在显示状态提交后通知，允许监听者重新打开。
    if (closedFind) el.dispatchEvent(new win.Event('pagehaven:chapter-find-close'));
  }
  function closeAll() {
    openPanel(toc, false);
    openPanel(settingsPanel, false);
    openPanel(findPopover, false);
    setBookmarksPopover(false);
    textCopy.hide();
    hudPinned = false;
    setHudTop(false);
    setHudBottom(false);
  }

  function focusFind() {
    findInput.focus({ preventScroll: true });
    if (typeof findInput.select === 'function') findInput.select();
  }
  function returnFocus(button) {
    if (!button) return;
    const mobileId = button === findBtn ? 'mobile-find-btn' : 'mobile-' + button.id;
    const target = bodyEl?.classList.contains('reader-mobile') ? doc.getElementById(mobileId) || button : button;
    target.focus({ preventScroll: true });
  }
  function openFind() {
    if (!findPopover || !findInput) return false;
    openPanel(toc, false);
    openPanel(settingsPanel, false);
    setBookmarksPopover(false);
    openPanel(findPopover, true);
    focusFind();
    return true;
  }
  function toggleToc() {
    openPanel(toc, toc.hidden);
    openPanel(settingsPanel, false);
    openPanel(findPopover, false);
    setBookmarksPopover(false);
  }
  function closeOnEscape() {
    const open = !toc.hidden || !settingsPanel.hidden || bookmarksPopoverOpen || (findPopover && !findPopover.hidden) || textCopy.isOpen();
    if (!open) return false;
    const returnTo = !toc.hidden ? tocBtn : (!settingsPanel.hidden ? settingsBtn : ((findPopover && !findPopover.hidden) ? findBtn : (bookmarksPopoverOpen ? bookmarksBtn : null)));
    closeAll();
    returnFocus(returnTo);
    return true;
  }
  function togglePinnedHud() {
    hudPinned = !hudPinned;
    setHudTop(hudPinned);
    setHudBottom(hudPinned);
  }
  function hideForPageExit() {
    if (hudTopTimer) cancel(hudTopTimer);
    if (hudBottomTimer) cancel(hudBottomTimer);
    hudTopTimer = hudBottomTimer = 0;
    if (bodyEl) bodyEl.classList.remove('reader-immersive', 'hud-top-open', 'hud-bottom-open', 'hud-left-open', 'hud-right-open', 'hud-bookmarks-open');
  }
  function restoreAfterPageShow() {
    syncImmersiveState();
    // 缓存返回时可能暂处于矮窗口；仍打开的书签状态不能只在沉浸视口恢复。
    if (bookmarksPopoverOpen) setBookmarksPopover(true);
    if (isImmersiveViewport()) {
      if (hudPinned) setHudTop(true);
      if (hudPinned || hasOpenOverlay()) setHudBottom(true);
    }
  }

  function bindFindControls() {
    if (findInput) {
      findInput.addEventListener('keydown', function (e) {
        if (e.key !== 'Escape' || isImeKey(e)) return;
        openPanel(findPopover, false);
        returnFocus(findBtn);
        e.preventDefault();
      });
      if (findBtn) {
        findBtn.addEventListener('click', function () {
          var next = Boolean(findPopover && findPopover.hidden);
          openPanel(toc, false);
          openPanel(settingsPanel, false);
          setBookmarksPopover(false);
          openPanel(findPopover, next);
          if (next) focusFind();
        });
      }
      if (findClose) {
        findClose.addEventListener('click', function () {
          openPanel(findPopover, false);
          returnFocus(findBtn);
        });
      }
    }
  }
  function bindPanelControls() {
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
    if (tocBtn) tocBtn.addEventListener('click', toggleToc);
    if (tocClose) tocClose.addEventListener('click', function () { openPanel(toc, false); });
    if (settingsBtn) settingsBtn.addEventListener('click', function () { openPanel(settingsPanel, settingsPanel.hidden); openPanel(toc, false); openPanel(findPopover, false); setBookmarksPopover(false); });
  }
  function bindHud() {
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
      var vh = win.innerHeight || 800;
      var vw = win.innerWidth || 1280;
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
    if ('onpointermove' in win) {
      win.addEventListener('pointermove', handleHudPointer, { passive: true });
    } else {
      doc.addEventListener('mousemove', handleHudPointer, { passive: true });
    }
    if (rootEl && typeof rootEl.addEventListener === 'function') {
      rootEl.addEventListener('pointerenter', handleHudPointer, { passive: true });
      rootEl.addEventListener('mouseleave', function (e) {
        if (!bodyEl || !isImmersiveViewport()) return;
        bodyEl.classList.remove('hud-left-open', 'hud-right-open');
        var vh = win.innerHeight || 800;
        var nearTop = typeof e.clientY === 'number' && e.clientY <= 16;
        var nearBottom = typeof e.clientY === 'number' && e.clientY >= vh - 16;
        scheduleHudTopClose(nearTop ? 420 : 180);
        scheduleHudBottomClose(nearBottom ? 420 : 180);
      });
    }
    doc.addEventListener('focusin', function (e) {
      if (!isImmersiveViewport()) return;
      var target = e.target;
      if (!target || !target.closest) return;
      if (target.closest('.topbar, .chapter-head')) setHudTop(true);
      if (target.closest('.pager, #reader-bookmarks')) setHudBottom(true);
    });
  }

  return {
    syncImmersiveState, syncHudMetrics, isImmersiveViewport, hasOpenOverlay, hasBlockingOverlay,
    closeAll, closeOnEscape, openFind, toggleToc, togglePinnedHud, hideForPageExit, restoreAfterPageShow,
    bindFindControls, bindPanelControls, bindHud,
  };
}
