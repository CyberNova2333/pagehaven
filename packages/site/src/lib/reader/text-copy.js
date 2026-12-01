// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Pagehaven · 页间 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
// 浮窗独占选区、气泡与异步复制版本号，不读取或修改阅读进度。
export function createTextCopy(reader, {
  doc = document, win = window,
  getClipboard = () => navigator.clipboard,
  getOrigin = () => location.origin,
  schedule = (callback, delay) => setTimeout(callback, delay),
  cancel = (timer) => clearTimeout(timer),
} = {}) {
  var copyPopover = doc.getElementById('text-copy-popover');
  var copyPreview = doc.getElementById('text-copy-preview');
  var copyBtn = doc.getElementById('text-copy-btn');
  var copyLink = doc.getElementById('text-copy-link');
  var copyManual = doc.getElementById('text-copy-manual');
  var copyClose = doc.getElementById('text-copy-close');
  var copyRevision = 0;
  let feedbackTimer = 0;
  function invalidateCopy() {
    if (feedbackTimer) cancel(feedbackTimer);
    feedbackTimer = 0;
    return ++copyRevision;
  }
  var copyAnchor = null;
  var copyCurrentText = '';
  var copyActiveBox = null;

  function hide() {
    invalidateCopy();
    if (copyPopover) copyPopover.hidden = true;
    if (copyActiveBox) {
      copyActiveBox.classList.remove('copy-active');
      copyActiveBox = null;
    }
    copyCurrentText = '';
  }
  function show(text, anchorRect, boxEl) {
    if (!copyPopover || !copyPreview || !text) return;
    invalidateCopy();
    var sel = win.getSelection();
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
      var vw = win.innerWidth || 1280;
      var vh = win.innerHeight || 800;
      var box = copyPopover.getBoundingClientRect();
      var left = Math.min(Math.max(12, anchorRect.left + anchorRect.width / 2 - box.width / 2), Math.max(12, vw - box.width - 12));
      var top = anchorRect.top - box.height - 10;
      if (top < 12) top = Math.min(vh - box.height - 12, anchorRect.bottom + 10);
      copyPopover.style.left = Math.round(left) + 'px';
      copyPopover.style.top = Math.round(Math.max(12, top)) + 'px';
    }
  }
  function isOpen() {
    return Boolean(copyPopover && !copyPopover.hidden);
  }
  function showFromBox(boxEl) {
    const selection = win.getSelection ? win.getSelection() : null;
    const picked = selection && selection.toString ? selection.toString().trim() : '';
    const text = picked || (boxEl.textContent || '').replace(/\s+/g, ' ').trim();
    if (text) show(text, boxEl.getBoundingClientRect(), boxEl);
  }

  function bind() {
    if (copyBtn && copyLink) {
      async function copyFromPopover(button, payload) {
        if (!payload) return;
        var revision = invalidateCopy();
        var isLink = button === copyLink;
        var copied = false;
        try {
          var clipboard = getClipboard();
          if (clipboard) {
            await clipboard.writeText(payload);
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
          try { copied = doc.execCommand('copy'); } catch { /* 保留选区供手动复制。 */ }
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
          feedbackTimer = schedule(function () {
            if (revision !== copyRevision) return;
            feedbackTimer = 0;
            button.textContent = isLink ? '复制台词链接' : '复制文字';
          }, 1500);
        } else {
          button.textContent = isLink ? '请手动复制链接' : '请手动复制文字';
        }
        positionCopyPopover(copyAnchor);
      }
      copyBtn.addEventListener('mousedown', function (e) { e.preventDefault(); });
      copyBtn.addEventListener('click', function () {
        var sel = win.getSelection();
        var picked = sel && copyPreview.contains(sel.anchorNode) && copyPreview.contains(sel.focusNode)
          ? sel.toString().trim() : '';
        copyFromPopover(copyBtn, picked || copyCurrentText);
      });
      copyLink.addEventListener('mousedown', function (e) { e.preventDefault(); });
      copyLink.addEventListener('click', function () {
        if (!copyActiveBox) return;
        var url = new URL(reader.dataset.url, getOrigin());
        url.hash = copyActiveBox.id;
        copyFromPopover(copyLink, url.href);
      });
    }
    if (copyClose) {
      copyClose.addEventListener('click', hide);
    }
    if (copyPopover) {
      reader.addEventListener('mouseup', function () {
        var sel = win.getSelection ? win.getSelection() : null;
        if (!sel || sel.isCollapsed) return;
        var picked = sel.toString().trim();
        if (!picked) return;
        var anchor = sel.anchorNode && (sel.anchorNode.nodeType === 1 ? sel.anchorNode : sel.anchorNode.parentElement);
        if (!anchor || !anchor.closest || !anchor.closest('.text-layer')) return;
        var boxEl = anchor.closest('.box');
        var rangeRect = sel.rangeCount ? sel.getRangeAt(0).getBoundingClientRect() : anchor.getBoundingClientRect();
        show(picked, rangeRect, boxEl);
      });
    }
  }
  return { hide, isOpen, showFromBox, bind };
}
