// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Pagehaven · 页间 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
import { createMobileInput } from './mobile-input.js';
import { isImeKey } from '../ime-key.js';

const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex="0"]';

// 这里只持有菜单、选字和拖动预览；持久设置、页码、书签与进度继续由原所有者管理。
export function mountMobileControls(reader, media) {
  if (reader.galleryMobileInput) return;
  const doc = reader.ownerDocument, win = doc.defaultView, core = reader.galleryReader;
  const byId = (id) => doc.getElementById(id);
  const controls = byId('reader-mobile-controls'), badge = byId('mobile-menu-btn');
  if (!core || !controls || !badge) return;
  const total = Number(reader.dataset.total);
  const range = byId('mobile-page-range'), output = byId('mobile-page-output');
  const previous = byId('mobile-page-prev'), next = byId('mobile-page-next');
  const textToggle = byId('text-toggle'), textButton = byId('mobile-text-btn');
  const copy = byId('text-copy-popover');
  const compact = win.matchMedia('(max-width: 799px)');
  const panels = [
    ['toc', 'toc-btn', 'mobile-toc-btn'],
    ['settings', 'settings-btn', 'mobile-settings-btn'],
    ['chapter-find-popover', 'chapter-find-btn', 'mobile-find-btn'],
    ['reader-bookmarks', 'bookmarks-btn', 'mobile-bookmarks-btn'],
  ].map(([id, oldId, newId]) => ({
    el: byId(id), owner: byId(oldId), trigger: byId(newId),
    role: byId(id)?.getAttribute('role'), tabindex: byId(id)?.getAttribute('tabindex'),
  })).filter((panel) => panel.el);
  let active = false, suspended = false, menuOpen = false, queued = false;
  let preview = null, releaseTimer = 0, currentPanel = null, returnTo = null;

  const attr = (el, name, value) => {
    if (el && el.getAttribute(name) !== String(value)) el.setAttribute(name, String(value));
  };
  const text = (el, value) => { if (el && el.textContent !== value) el.textContent = value; };
  const panelOpen = (panel) => panel.el.id === 'reader-bookmarks'
    ? doc.body.classList.contains('hud-bookmarks-open') : !panel.el.hidden;
  const copyOpen = () => Boolean(copy && !copy.hidden);
  const visible = (el) => Boolean(el && !el.hidden && el.getClientRects().length);
  const focus = (el) => { if (visible(el)) el.focus({ preventScroll: true }); };
  const input = createMobileInput(reader, {
    getState: core.getState,
    isActive: () => active && !suspended && !core.isEnhanced(),
    isBlocked: () => core.hasBlockingOverlay() || copyOpen(),
    goPhysical: core.goPhysical,
    toggleMenu: () => setMenu(!menuOpen),
    hideMenu: () => setMenu(false),
    doc, win,
  });
  reader.galleryMobileInput = input;

  function renderRange() {
    const page = preview ?? core.getState().page;
    range.value = String(page);
    text(output, page + ' / ' + total);
    attr(range, 'aria-valuetext', '第 ' + page + ' 页，共 ' + total + ' 页');
  }
  function cancelPreview() {
    if (releaseTimer) win.clearTimeout(releaseTimer);
    releaseTimer = 0;
    preview = null;
    renderRange();
  }
  function setMenu(open) {
    menuOpen = active && Boolean(open);
    controls.hidden = !menuOpen;
    doc.body.classList.toggle('mobile-controls-open', menuOpen);
    attr(badge, 'aria-expanded', menuOpen);
    if (!menuOpen) cancelPreview();
  }
  function closePanels(restoreFocus = true) {
    input.reset();
    const target = returnTo || badge;
    core.closePanels();
    syncPanels();
    if (restoreFocus) focus(menuOpen ? target : badge);
  }
  function syncText() {
    const enabled = active && Boolean(textToggle?.checked);
    if (doc.body.classList.contains('mobile-text-mode') !== enabled) {
      doc.body.classList.toggle('mobile-text-mode', enabled);
      input.reset();
    }
    attr(textButton, 'aria-pressed', enabled);
    attr(textButton, 'aria-label', enabled ? '退出选字模式' : '选择画面文字');
    const pageLabel = '第 ' + core.getState().page + ' 页，共 ' + total + ' 页，打开阅读控制';
    attr(badge, 'aria-label', pageLabel + (enabled ? '，当前为选字模式' : ''));
  }
  function syncPanels() {
    const open = active ? panels.find(panelOpen) : null;
    for (const panel of panels) {
      const expanded = active && panelOpen(panel);
      attr(panel.trigger, 'aria-expanded', expanded);
      if (expanded) {
        attr(panel.el, 'role', 'dialog');
        attr(panel.el, 'aria-modal', 'true');
        attr(panel.el, 'tabindex', '-1');
      } else {
        panel.el.removeAttribute('aria-modal');
        if (panel.role === null) panel.el.removeAttribute('role');
        else attr(panel.el, 'role', panel.role);
        if (panel.tabindex === null) panel.el.removeAttribute('tabindex');
        else attr(panel.el, 'tabindex', panel.tabindex);
      }
    }
    const bookmark = byId('bookmarks-btn');
    attr(byId('mobile-bookmarks-btn'), 'data-active', bookmark?.getAttribute('data-active') === 'true');
    if (open !== currentPanel) {
      input.reset();
      currentPanel = open;
      if (open) {
        setMenu(true);
        returnTo = open.trigger;
        if (!open.el.contains(doc.activeElement)) {
          focus(Array.from(open.el.querySelectorAll(FOCUSABLE)).find(visible) || open.el);
        }
      } else if (active && panels.some((panel) => panel.el.contains(doc.activeElement))) {
        focus(menuOpen ? returnTo : badge);
      }
    }
    input.sync();
  }
  function render() {
    if (suspended) return;
    const desired = media.matches && !core.isEnhanced();
    const nativeZoom = (win.visualViewport?.scale ?? 1) > 1;
    if (reader.classList.contains('reader-native-zoom') !== nativeZoom) reader.classList.toggle('reader-native-zoom', nativeZoom);
    // 原生放大时几何坐标属于 visualViewport；等还原后再交接长条布局。
    if (desired !== active && core.getState().mode === 'long' && nativeZoom) return;
    if (desired !== active) {
      input.reset();
      cancelPreview();
      core.updateLayout(() => {
        // 控制器挂起时不会执行此事务；不能先改浮层再反复观察同一个未完成交接。
        if (!desired) core.closePanels();
        active = desired;
        doc.body.classList.toggle('reader-mobile', active);
        badge.hidden = !active;
        setMenu(false);
      }, desired && compact.matches);
    } else core.setCompactLayout(active && compact.matches);
    syncText();
    syncPanels();
    if (!active) return;
    const state = core.getState();
    text(badge, state.page + ' / ' + total);
    renderRange();
    previous.disabled = state.mode === 'long' ? state.page <= 1 : Boolean(byId('page-prev')?.disabled);
    next.disabled = state.mode === 'long' ? state.page >= total : Boolean(byId('page-next')?.disabled);
    const note = byId('mobile-layout-note');
    if (note) note.hidden = state.preferredMode !== 'double' || state.mode !== 'single';
    const nextChapter = byId('mobile-next-chapter');
    if (nextChapter) nextChapter.hidden = !next.disabled;
    input.sync();
  }
  function schedule() {
    if (queued || suspended) return;
    queued = true;
    win.queueMicrotask(() => { queued = false; render(); });
  }
  function navigate(delta) {
    if (!active || suspended) return;
    input.reset();
    cancelPreview();
    const state = core.getState();
    if (state.mode === 'long') core.turnToPage(state.page + delta);
    else core.goPhysical(state.dir === 'rtl' ? -delta : delta);
  }
  badge.addEventListener('click', () => { input.reset(); setMenu(true); });
  byId('mobile-close-btn').addEventListener('click', () => {
    closePanels(false);
    setMenu(false);
    focus(badge);
  });
  previous.addEventListener('click', () => navigate(-1));
  next.addEventListener('click', () => navigate(1));
  for (const panel of panels) {
    panel.trigger?.addEventListener('click', () => {
      input.reset();
      cancelPreview();
      returnTo = panel.trigger;
      panel.owner?.click();
      syncPanels();
    });
  }
  for (const id of ['mobile-settings-close', 'mobile-bookmarks-close', 'toc-close', 'chapter-find-close']) {
    byId(id)?.addEventListener('click', () => closePanels());
  }
  textButton?.addEventListener('click', () => {
    if (!textToggle) return;
    input.reset();
    core.closePanels();
    textToggle.checked = !textToggle.checked;
    if (!textToggle.checked) {
      const selection = win.getSelection();
      if (selection && reader.contains(selection.anchorNode)) selection.removeAllRanges();
    }
    textToggle.dispatchEvent(new win.Event('change', { bubbles: true }));
    syncText();
    syncPanels();
  });
  textToggle?.addEventListener('change', syncText);
  range.addEventListener('input', () => {
    if (!active || suspended) return;
    input.reset();
    preview = Math.max(1, Math.min(total, range.valueAsNumber));
    renderRange();
  });
  range.addEventListener('change', () => {
    if (!active || suspended) return;
    const page = range.valueAsNumber;
    if (releaseTimer) win.clearTimeout(releaseTimer);
    releaseTimer = 0;
    preview = null;
    if (Number.isSafeInteger(page) && page >= 1 && page <= total && page !== core.getState().page) core.turnToPage(page);
    renderRange();
  });
  range.addEventListener('pointerup', () => {
    // 无变化的松手也结束预览；等待浏览器先派发本次 change。
    if (releaseTimer) win.clearTimeout(releaseTimer);
    releaseTimer = win.setTimeout(cancelPreview, 0);
  });
  range.addEventListener('pointercancel', cancelPreview);
  range.addEventListener('touchcancel', cancelPreview, { passive: true });
  range.addEventListener('blur', cancelPreview);

  doc.addEventListener('click', (event) => {
    if (!active || suspended || !event.target?.closest?.('.frame')) return;
    if (core.hasBlockingOverlay() || (copyOpen() && !event.target.closest('.box'))) {
      event.preventDefault();
      event.stopPropagation();
      closePanels();
    }
  }, true);
  doc.addEventListener('keydown', (event) => {
    if (!active || suspended || event.defaultPrevented || isImeKey(event) || event.altKey || event.ctrlKey || event.metaKey) return;
    // 编辑器先处理自身 Escape（例如取消备注）；共享面板仍由原冒泡处理器关闭。
    if (event.key === 'Escape' && !currentPanel && !copyOpen() && menuOpen) {
      event.preventDefault();
      event.stopPropagation();
      setMenu(false);
      focus(badge);
    } else if (event.key === 'Tab' && currentPanel) {
      const items = Array.from(currentPanel.el.querySelectorAll(FOCUSABLE)).filter(visible);
      const first = items[0], last = items.at(-1);
      if (!first || (event.shiftKey ? doc.activeElement === first : doc.activeElement === last) ||
          !currentPanel.el.contains(doc.activeElement)) {
        event.preventDefault();
        focus(event.shiftKey ? last || currentPanel.el : first || currentPanel.el);
      }
    }
  }, true);

  const observer = new win.MutationObserver(schedule);
  for (const panel of panels) observer.observe(panel.el, { attributes: true, attributeFilter: ['hidden'] });
  if (copy) observer.observe(copy, { attributes: true, attributeFilter: ['hidden'] });
  const bookmarkOwner = byId('bookmarks-btn');
  if (bookmarkOwner) observer.observe(bookmarkOwner, { attributes: true, attributeFilter: ['data-active', 'aria-expanded'] });
  observer.observe(doc.body, { attributes: true, attributeFilter: ['class'] });
  // 增强组件在 ready/deactivate 后切换此类；不改变核心 setEnhancement 的无递归通知契约。
  observer.observe(reader, { attributes: true, attributeFilter: ['class'] });
  core.subscribe(schedule);
  media.addEventListener('change', schedule);
  compact.addEventListener('change', () => { cancelPreview(); schedule(); });
  win.visualViewport?.addEventListener('resize', schedule);
  win.addEventListener('pagehide', () => {
    suspended = true;
    // 临时面板随离开关闭，草稿仍在原编辑器；不能留下不可见的阻挡状态。
    if (active) core.closePanels();
    input.reset();
    cancelPreview();
    setMenu(false);
  }, { capture: true });
  win.addEventListener('pageshow', () => { suspended = false; schedule(); });
  render();
}
