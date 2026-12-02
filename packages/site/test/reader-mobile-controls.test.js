// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Pagehaven · 页间 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mountMobileControls } from '../src/lib/reader/mobile-controls.js';

function fixture({ scale = 2, mode = 'long' } = {}) {
  const nodes = new Map(), jobs = [], subscribers = [], layoutChanges = [];
  const observers = new Set(), mutations = [], closeCalls = [], layoutAttempts = [], lifecycle = [];
  let enhanced = false, doc, coreSuspended = false;
  function mutate(target, attribute) {
    for (const observer of observers) {
      const options = observer.targets.get(target);
      if (!options?.attributes || (options.attributeFilter && !options.attributeFilter.includes(attribute))) continue;
      mutations.push({ target: target.id, attribute });
      if (observer.pending) continue;
      observer.pending = true;
      jobs.push(() => { observer.pending = false; observer.callback(); });
    }
  }
  function element(id) {
    const classes = new Set(), attrs = new Map(), listeners = new Map();
    let hidden = true;
    const el = {
      id, value: '1', textContent: '', checked: false,
      get hidden() { return hidden; },
      // 与 DOM 属性相同，重复写 hidden 仍通知观察器，不能掩盖微任务循环。
      set hidden(value) { hidden = Boolean(value); mutate(el, 'hidden'); },
      style: { removeProperty() {} },
      classList: {
        contains: (name) => classes.has(name),
        remove(...names) {
          if (names.map((name) => classes.delete(name)).some(Boolean)) mutate(el, 'class');
        },
        toggle(name, force = !classes.has(name)) {
          if (classes.has(name) === force) return;
          if (force) classes.add(name); else classes.delete(name);
          mutate(el, 'class');
        },
      },
      getAttribute: (name) => attrs.get(name) ?? null,
      setAttribute(name, value) { attrs.set(name, String(value)); mutate(el, name); },
      removeAttribute(name) { if (attrs.delete(name)) mutate(el, name); },
      addEventListener(name, fn, options) {
        if (!listeners.has(name)) listeners.set(name, []);
        listeners.get(name).push({ fn, capture: options === true || Boolean(options?.capture) });
      },
      removeEventListener(name, fn) { listeners.set(name, (listeners.get(name) ?? []).filter((item) => item.fn !== fn)); },
      fire(name, props = {}, checkpoint) {
        const handlers = [...(listeners.get(name) ?? [])];
        for (const capture of [true, false]) for (const handler of handlers) {
          if (handler.capture !== capture) continue;
          handler.fn({ target: el, ...props });
          checkpoint?.();
        }
      },
      querySelectorAll: () => [],
      getClientRects() { return this.hidden ? [] : [{}]; },
      contains: (node) => node === el,
      focus() { doc.activeElement = el; },
    };
    nodes.set(id, el);
    return el;
  }
  const body = element('body'), reader = element('reader');
  reader.dataset = { total: '6' };
  doc = { ...element('document'), body, getElementById: (id) => nodes.get(id) ?? null };
  const media = { ...element('media'), matches: true };
  const compact = { ...element('compact'), matches: true };
  const viewport = { ...element('viewport'), scale };
  const win = {
    ...element('window'), visualViewport: viewport,
    matchMedia: () => compact, getSelection: () => null,
    setTimeout(fn) { jobs.push(fn); return jobs.length; }, clearTimeout() {},
    queueMicrotask: (fn) => jobs.push(fn),
    MutationObserver: class {
      constructor(callback) { this.callback = callback; this.targets = new Map(); this.pending = false; observers.add(this); }
      observe(target, options) { this.targets.set(target, options); }
    },
  };
  doc.defaultView = win;
  reader.ownerDocument = doc;
  const state = { mode, preferredMode: mode, page: 2, dir: 'ltr', fit: 'screen' };
  const core = {
    getState: () => ({ ...state }), isEnhanced: () => enhanced,
    hasBlockingOverlay: () => !nodes.get('toc').hidden,
    closePanels() {
      closeCalls.push({ suspended: coreSuspended });
      nodes.get('toc').hidden = true;
    },
    setCompactLayout() {},
    updateLayout(change, compactLayout) {
      layoutAttempts.push({ accepted: !coreSuspended });
      if (coreSuspended) return;
      layoutChanges.push({ compact: compactLayout, scale: viewport.scale });
      change();
      for (const fn of subscribers) fn();
    },
    subscribe: (fn) => subscribers.push(fn),
    goPhysical() {}, turnToPage() {},
  };
  reader.galleryReader = core;
  for (const id of ['reader-mobile-controls', 'mobile-menu-btn', 'mobile-page-range', 'mobile-page-output',
    'mobile-page-prev', 'mobile-page-next', 'mobile-close-btn', 'mobile-layout-note',
    'toc', 'toc-btn', 'mobile-toc-btn']) element(id);
  // 同步核心早于异步手机模块安装普通监听器；浏览器会在各回调之间运行微任务。
  win.addEventListener('pagehide', () => {
    lifecycle.push({ owner: 'core', mobileActive: reader.galleryMobileInput.isActive() });
    coreSuspended = true;
  });
  win.addEventListener('pageshow', () => { coreSuspended = false; });
  function flush() {
    for (let count = 0; jobs.length; count++) {
      assert.ok(count < 30, '控制器发布后不能造成移动界面循环接管');
      jobs.shift()();
    }
  }
  mountMobileControls(reader, media);
  return { reader, doc, body, win, viewport, media, state, layoutChanges, layoutAttempts, closeCalls, mutations, lifecycle,
    flush, node: (id) => nodes.get(id), setCoreSuspended(value) { coreSuspended = value; },
    enhanced(value) { enhanced = value; for (const fn of subscribers) fn(); } };
}

test('手机控制：长条原生放大中延期接管，还原后的重复 resize 只进行一次布局事务', () => {
  const f = fixture();
  assert.ok(f.reader.galleryMobileInput);
  assert.equal(f.reader.galleryMobileInput.isActive(), false);
  assert.equal(f.body.classList.contains('reader-mobile'), false);
  assert.deepEqual(f.layoutChanges, []);
  assert.equal(f.node('mobile-menu-btn').hidden, true);
  f.viewport.fire('resize');
  f.flush();
  assert.deepEqual(f.layoutChanges, [], '原生缩放仍未还原时不改几何');
  f.viewport.scale = 1;
  f.viewport.fire('resize');
  f.viewport.fire('resize');
  f.media.fire('change');
  f.flush();
  assert.deepEqual(f.layoutChanges, [{ compact: true, scale: 1 }]);
  assert.equal(f.body.classList.contains('reader-mobile'), true);
  assert.equal(f.reader.galleryMobileInput.isActive(), true);
  f.viewport.fire('resize');
  f.flush();
  assert.equal(f.layoutChanges.length, 1);
});

test('手机控制：已接管长条在原生放大期间也延期退出，回到原比例再恢复基础布局', () => {
  const f = fixture({ scale: 1 });
  f.flush();
  assert.equal(f.layoutChanges.length, 1);
  f.viewport.scale = 2;
  f.media.matches = false;
  f.media.fire('change');
  f.flush();
  assert.equal(f.layoutChanges.length, 1);
  assert.equal(f.body.classList.contains('reader-mobile'), true);
  f.viewport.scale = 1;
  f.viewport.fire('resize');
  f.flush();
  assert.deepEqual(f.layoutChanges, [{ compact: true, scale: 1 }, { compact: false, scale: 1 }]);
  assert.equal(f.body.classList.contains('reader-mobile'), false);
  assert.equal(f.reader.galleryMobileInput.isActive(), false);
});

test('手机控制：等待原生缩放时离开页面，后台 resize 不接管，返回后仅接管一次', () => {
  const f = fixture();
  f.win.fire('pagehide');
  f.viewport.scale = 1;
  f.viewport.fire('resize');
  f.flush();
  assert.equal(f.layoutChanges.length, 0);
  f.win.fire('pageshow');
  f.flush();
  assert.equal(f.layoutChanges.length, 1);
  assert.equal(f.reader.galleryMobileInput.isActive(), true);
});

test('手机控制：分页增强接管仍及时退出，不能被长条的原生缩放等待条件阻挡', () => {
  const f = fixture({ scale: 1, mode: 'single' });
  f.flush();
  f.viewport.scale = 2;
  f.enhanced(true);
  f.flush();
  assert.equal(f.layoutChanges.length, 2);
  assert.equal(f.body.classList.contains('reader-mobile'), false);
  assert.equal(f.reader.galleryMobileInput.isActive(), false);
});

test('手机控制：核心拒绝退出事务时不先关闭浮层，观察器必须能够安静下来', () => {
  const f = fixture({ scale: 1 });
  f.flush();
  f.node('toc').hidden = false;
  f.flush();
  const mutations = f.mutations.length;
  f.setCoreSuspended(true);
  f.media.matches = false;
  f.media.fire('change');
  f.flush();
  assert.equal(f.closeCalls.length, 0);
  assert.equal(f.node('toc').hidden, false);
  assert.equal(f.body.classList.contains('reader-mobile'), true);
  assert.equal(f.mutations.length, mutations, '事务未执行时不能反复写入被观察的状态');
  assert.deepEqual(f.layoutAttempts, [{ accepted: true }, { accepted: false }]);
  f.setCoreSuspended(false);
  f.media.fire('change');
  f.flush();
  assert.deepEqual(f.closeCalls, [{ suspended: false }]);
  assert.equal(f.node('toc').hidden, true);
  assert.equal(f.body.classList.contains('reader-mobile'), false);
  assert.equal(f.layoutChanges.length, 2);
});

test('手机控制：pagehide 在旧核心监听前暂停，监听器之间的微任务不能再次交接布局', () => {
  const f = fixture({ scale: 1 });
  f.flush();
  // 保留待投递的 DOM 变化，再模拟导航时媒体查询变化及监听器之间的 checkpoint。
  f.node('toc').hidden = false;
  f.media.matches = false;
  f.win.fire('pagehide', {}, f.flush);
  assert.deepEqual(f.lifecycle, [{ owner: 'core', mobileActive: false }]);
  assert.deepEqual(f.layoutAttempts, [{ accepted: true }]);
  assert.deepEqual(f.closeCalls, [{ suspended: false }]);
  assert.equal(f.reader.galleryMobileInput.isActive(), false);
  assert.equal(f.node('toc').hidden, true);
  f.win.fire('pageshow', {}, f.flush);
  assert.equal(f.layoutChanges.length, 2, '返回后按当前媒体状态只退出一次');
  assert.equal(f.body.classList.contains('reader-mobile'), false);
});
