// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Pagehaven · 页间 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createTextCopy } from '../src/lib/reader/text-copy.js';
import { createReaderOverlays } from '../src/lib/reader/overlays.js';

function element(id) {
  const classes = new Set(), attributes = new Map(), listeners = new Map();
  return {
    id, hidden: true, textContent: '', value: '', style: {},
    classList: {
      add: (...values) => values.forEach((v) => classes.add(v)),
      remove: (...values) => values.forEach((v) => classes.delete(v)),
      contains: (value) => classes.has(value),
      toggle(value, force = !classes.has(value)) { if (force) classes.add(value); else classes.delete(value); },
    },
    setAttribute: (name, value) => attributes.set(name, value),
    getAttribute: (name) => attributes.get(name),
    addEventListener: (name, fn) => {
      if (!listeners.has(name)) listeners.set(name, []);
      listeners.get(name).push(fn);
    },
    fire(name, props = {}) {
      const event = { target: this, defaultPrevented: false, preventDefault() { this.defaultPrevented = true; }, ...props };
      for (const fn of listeners.get(name) ?? []) fn(event);
      return event;
    },
    focus(options) { this.focused = options ?? true; },
    select() { this.selected = true; },
    contains(node) { return node === this; },
    querySelector() { return null; },
    getBoundingClientRect() { return { top: 200, bottom: 250, left: 50, width: 100, height: 50 }; },
  };
}

function fixture(ids) {
  const nodes = new Map(ids.map((id) => [id, element(id)]));
  const doc = { ...element('document'), getElementById: (id) => nodes.get(id) ?? null,
    querySelector: () => null, execCommand: () => false, body: element('body'), documentElement: element('root') };
  const win = { ...element('window'), innerWidth: 800, innerHeight: 600, matchMedia: () => ({ matches: true }), getSelection: () => null };
  const reader = { ...element('reader'), dataset: { url: '/sample/v/c/' } };
  return { get: (id) => nodes.get(id), doc, win, reader };
}

function copyFixture(options = {}) {
  const f = fixture(['text-copy-popover', 'text-copy-preview', 'text-copy-btn', 'text-copy-link', 'text-copy-manual', 'text-copy-close']);
  const timeouts = [], cancelled = [];
  const copy = createTextCopy(f.reader, { doc: f.doc, win: f.win, getOrigin: () => 'https://example.test',
    schedule: (fn) => timeouts.push(fn), cancel: (id) => cancelled.push(id), ...options });
  copy.bind();
  const box = (id, textContent) => ({ ...element(id), textContent });
  return { ...f, copy, box, timeouts, cancelled, preview: f.get('text-copy-preview'), link: f.get('text-copy-link'),
    button: f.get('text-copy-btn'), manual: f.get('text-copy-manual') };
}

const settle = async () => { await Promise.resolve(); await Promise.resolve(); };

test('复制模块：迟到的剪贴板失败不能覆盖新气泡，旧成功计时器也不能重置新状态', async () => {
  let failFirst;
  const writes = [];
  const f = copyFixture({ getClipboard: () => ({ writeText(value) {
    writes.push(value);
    if (writes.length === 1) return new Promise((_resolve, reject) => { failFirst = reject; });
    return Promise.resolve();
  } }) });
  const a = f.box('p1b0', '第一句'), b = f.box('p2b35', '第二句');
  f.copy.showFromBox(a);
  f.link.fire('click');
  f.copy.showFromBox(b);
  failFirst(Error('denied'));
  await settle();
  assert.equal(f.preview.textContent, '第二句');
  assert.equal(f.link.textContent, '复制台词链接');
  assert.equal(f.manual.hidden, true);
  assert.equal(a.classList.contains('copy-active'), false);
  assert.equal(b.classList.contains('copy-active'), true);
  f.link.fire('click');
  await settle();
  assert.equal(f.link.textContent, '链接已复制');
  const oldTimer = f.timeouts[0];
  f.copy.showFromBox(a);
  f.link.fire('click');
  await settle();
  oldTimer();
  assert.deepEqual(f.cancelled, [1]);
  assert.equal(f.link.textContent, '链接已复制');
  assert.deepEqual(writes, [
    'https://example.test/sample/v/c/#p1b0',
    'https://example.test/sample/v/c/#p2b35',
    'https://example.test/sample/v/c/#p1b0',
  ]);
  f.copy.hide();
  assert.deepEqual(f.cancelled, [1, 2]);
  assert.equal(f.copy.isOpen(), false);
  assert.equal(a.classList.contains('copy-active'), false);
});

test('复制模块：跨气泡选区只复制文字；剪贴板拒绝时保留手动选区', async () => {
  const f = copyFixture({ getClipboard: () => { throw Error('denied'); } });
  const a = f.box('p1b0', '第一句'), b = f.box('p1b1', '第二句');
  f.win.getSelection = () => ({ isCollapsed: false, anchorNode: a, focusNode: b, toString: () => '一句第二' });
  f.copy.showFromBox(a);
  assert.equal(f.link.hidden, true);
  assert.equal(f.preview.textContent, '一句第二');
  f.button.fire('click');
  await settle();
  assert.equal(f.button.textContent, '请手动复制文字');
  assert.equal(f.manual.value, '一句第二');
  assert.equal(f.manual.selected, true);
  f.win.getSelection = () => null;
  f.copy.showFromBox(b);
  f.link.fire('click');
  await settle();
  assert.equal(f.link.hidden, false);
  assert.equal(f.link.textContent, '请手动复制链接');
  assert.equal(f.manual.value, 'https://example.test/sample/v/c/#p1b1');
  assert.equal(f.manual.getAttribute('aria-label'), '手动复制台词链接');
});

test('面板模块：目录、设置、书签、话内搜索互斥，Escape 恢复焦点并保护输入法', () => {
  const f = fixture(['toc', 'toc-btn', 'toc-close', 'settings', 'settings-btn', 'bookmarks-btn',
    'reader-bookmarks', 'chapter-find-btn', 'chapter-find-popover', 'chapter-find-close', 'chapter-find-input']);
  const state = { mode: 'single', fit: 'screen' };
  const timers = new Map();
  let id = 0, enhanced = false, copyOpen = false;
  const overlays = createReaderOverlays(f.reader, {
    doc: f.doc, win: f.win, getSettings: () => state, isEnhanced: () => enhanced,
    textCopy: { isOpen: () => copyOpen, hide: () => { copyOpen = false; } },
    schedule: (fn) => { timers.set(++id, fn); return id; }, cancel: (n) => timers.delete(n),
  });
  overlays.bindFindControls();
  overlays.bindPanelControls();
  overlays.syncImmersiveState();
  assert.equal(f.doc.body.classList.contains('reader-immersive'), true);
  f.get('toc-btn').fire('click');
  assert.equal(f.get('toc').hidden, false);
  f.get('settings-btn').fire('click');
  assert.equal(f.get('toc').hidden, true);
  assert.equal(f.get('settings').hidden, false);
  f.get('bookmarks-btn').fire('click');
  assert.equal(f.get('settings').hidden, true);
  assert.equal(f.get('bookmarks-btn').getAttribute('aria-expanded'), 'true');
  assert.equal(overlays.openFind(), true);
  assert.equal(f.get('bookmarks-btn').getAttribute('aria-expanded'), 'false');
  assert.equal(f.get('chapter-find-popover').hidden, false);
  assert.equal(f.get('chapter-find-input').selected, true);
  assert.equal(f.get('chapter-find-input').fire('keydown', { key: 'Escape', keyCode: 229 }).defaultPrevented, false);
  assert.equal(f.get('chapter-find-popover').hidden, false);
  assert.equal(overlays.closeOnEscape(), true);
  assert.equal(f.get('chapter-find-popover').hidden, true);
  assert.deepEqual(f.get('chapter-find-btn').focused, { preventScroll: true });
  assert.equal(overlays.closeOnEscape(), false);
  copyOpen = true;
  assert.equal(overlays.closeOnEscape(), true);
  assert.equal(copyOpen, false);
  overlays.togglePinnedHud();
  assert.equal(f.doc.body.classList.contains('hud-top-open'), true);
  enhanced = true;
  overlays.syncImmersiveState();
  assert.equal(f.doc.body.classList.contains('reader-immersive'), false);
  assert.equal(f.doc.body.classList.contains('hud-top-open'), false);
  assert.equal(timers.size, 0);
});

test('面板模块：关闭书签浮窗保留备注草稿和 HUD 状态，但只有打开的共享浮层阻挡画布导航', () => {
  const f = fixture(['toc', 'toc-btn', 'toc-close', 'settings', 'settings-btn', 'bookmarks-btn',
    'reader-bookmarks', 'chapter-find-btn', 'chapter-find-popover', 'chapter-find-close', 'chapter-find-input']);
  const editor = { ...element('bookmark-editor'), hidden: false, value: '保留第 4 页的备注草稿' };
  f.get('reader-bookmarks').querySelector = (selector) =>
    selector === '[data-bookmark-editor]:not([hidden])' && !editor.hidden ? editor : null;
  let timer = 0;
  const overlays = createReaderOverlays(f.reader, {
    doc: f.doc, win: f.win, getSettings: () => ({ mode: 'single', fit: 'screen' }), isEnhanced: () => false,
    textCopy: { isOpen: () => false, hide() {} }, schedule: () => ++timer, cancel() {},
  });
  overlays.bindPanelControls();
  overlays.syncImmersiveState();
  const assertDraftOnly = () => {
    assert.equal(overlays.hasOpenOverlay(), true, '原 HUD 判据继续识别未结束的编辑草稿');
    assert.equal(overlays.hasBlockingOverlay(), false, '隐藏或行内草稿不成为全局导航浮层');
    assert.equal(editor.hidden, false, '关闭浮层不能取消备注编辑');
    assert.equal(editor.value, '保留第 4 页的备注草稿');
  };
  assertDraftOnly();
  for (const id of ['toc', 'settings']) {
    f.get(id + '-btn').fire('click');
    assert.equal(overlays.hasBlockingOverlay(), true, id + ' 打开时阻挡画布');
    assert.equal(overlays.closeOnEscape(), true);
    assert.equal(f.get(id).hidden, true);
    assertDraftOnly();
  }
  assert.equal(overlays.openFind(), true);
  assert.equal(overlays.hasBlockingOverlay(), true, '话内搜索打开时阻挡画布');
  assert.equal(overlays.closeOnEscape(), true);
  assertDraftOnly();
  f.get('bookmarks-btn').fire('click');
  assert.equal(overlays.hasBlockingOverlay(), true, '书签浮窗打开时阻挡画布');
  assert.equal(f.get('bookmarks-btn').getAttribute('aria-expanded'), 'true');
  f.get('bookmarks-btn').fire('click');
  assert.equal(f.get('bookmarks-btn').getAttribute('aria-expanded'), 'false');
  assert.equal(f.doc.body.classList.contains('hud-bookmarks-open'), false);
  assertDraftOnly();
  editor.hidden = true;
  assert.equal(overlays.hasOpenOverlay(), false, '结束草稿后原 HUD 判据也恢复');
  assert.equal(overlays.hasBlockingOverlay(), false);
});
