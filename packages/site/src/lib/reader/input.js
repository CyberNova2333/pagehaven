// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Pagehaven · 页间 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
import { isImeKey } from '../ime-key.js';

// 输入只发出导航/界面命令，不直接写页码、URL 或阅读进度。
export function bindNavigationControls(total, { turnToPage, jumpLongPage, go }) {
  const curEl = document.getElementById('page-input');
  const longJump = document.getElementById('long-jump');
  const prevLink = document.getElementById('page-prev');
  const nextLink = document.getElementById('page-next');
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
      jumpLongPage(n);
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
}

export function bindStageNavigation(goPhysical) {
  const stageLeft = document.getElementById('stage-left');
  const stageRight = document.getElementById('stage-right');
  if (stageLeft) {
    stageLeft.addEventListener('click', function () { goPhysical(-1); });
  }
  if (stageRight) {
    stageRight.addEventListener('click', function () { goPhysical(1); });
  }
}

function toggleFullscreen() {
  if (document.fullscreenElement) document.exitFullscreen();
  else if (document.documentElement.requestFullscreen) document.documentElement.requestFullscreen();
}

export function bindFullscreenButton() {
  const fsBtn = document.getElementById('fullscreen-btn');
  if (fsBtn) fsBtn.addEventListener('click', toggleFullscreen);
}

export function bindReaderInput(reader, { getMode, isEnhanced, go, goPhysical, overlays, textCopy }) {
  const toggle = document.getElementById('text-toggle');
  document.addEventListener('keydown', function (e) {
    if (e.defaultPrevented || isImeKey(e) || e.altKey || e.ctrlKey || e.metaKey) return;
    // 共享面板始终由同一所有者关闭；增强接管不跳过显隐、ARIA 与焦点同步。
    if (e.key === 'Escape' && overlays.closeOnEscape()) {
      e.preventDefault();
      return;
    }
    if (isEnhanced()) return;
    var t = e.target;
    if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'BUTTON' || t.tagName === 'SELECT' || t.tagName === 'A' || t.isContentEditable || t.closest?.('.toc, .settings, .long-jump, .reader-bookmarks, .chapter-find-popover, .text-copy-popover'))) return;
    if (e.key === '/' && overlays.openFind()) {
      e.preventDefault();
      return;
    }
    if (e.key === 'ArrowLeft') goPhysical(-1);
    else if (e.key === 'ArrowRight') goPhysical(1);
    else if (e.key === ' ') go(1);
    else if (e.key === 'f') toggleFullscreen();
    else if (e.key === 't') overlays.toggleToc();
    else if (e.key === 'Escape') overlays.closeAll();
    else return;
    e.preventDefault();
  });
  reader.addEventListener('click', function (e) {
    if (reader.galleryMobileInput?.handleClick(e)) return;
    if (isEnhanced()) return;
    if (e.target.closest('a') || e.target.closest('button') || e.target.closest('input') || e.target.closest('.toc') || e.target.closest('.settings') || e.target.closest('.reader-bookmarks') || e.target.closest('.chapter-find-popover') || e.target.closest('.text-copy-popover')) return;
    var boxEl = e.target.closest('.box');
    if (boxEl) {
      textCopy.showFromBox(boxEl);
      return;
    }
    if (textCopy.isOpen()) {
      textCopy.hide();
      return;
    }
    var frame = e.target.closest('.frame');
    if (!frame) return;
    var sel = window.getSelection();
    if (sel && sel.toString()) return;
    if ((window.visualViewport?.scale ?? 1) > 1) return;
    if (overlays.isImmersiveViewport() && overlays.hasBlockingOverlay()) {
      overlays.closeAll();
      return;
    }
    var r = frame.getBoundingClientRect();
    var rel = (e.clientX - r.left) / (r.width || 1);
    if (overlays.isImmersiveViewport() && rel >= 0.35 && rel <= 0.65) {
      overlays.togglePinnedHud();
      return;
    }
    goPhysical(rel < 0.5 ? -1 : 1);
  });
  var swipeStart = null;
  function canSwipePage() {
    // 首尾均检查浮层状态，手势开始后打开的面板也不能被底层翻页穿透。
    return !reader.galleryMobileInput?.isActive() && !isEnhanced() && getMode() !== 'long' && !overlays.hasBlockingOverlay() && !textCopy.isOpen()
      && (window.visualViewport?.scale ?? 1) <= 1;
  }
  // 第二根手指可能落在阅读器外，整次缩放手势都应留给浏览器。
  document.addEventListener('touchstart', function (e) {
    swipeStart = null;
    if (e.touches.length !== 1 || !canSwipePage() || e.target.closest?.('#reader') !== reader) return;
    if (e.target.closest('button, input, textarea, select, a, .toc, .settings, .long-jump, .box, .reader-bookmarks, .chapter-find-popover, .text-copy-popover')) return;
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
  return () => { swipeStart = null; };
}
