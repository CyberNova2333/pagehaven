// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Pagehaven · 页间 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createReaderController } from '../src/lib/reader/controller.js';

// 与 reader-controller.test.js 一样直接调用正式控制器；替身只记录呈现和副作用，不实现导航算法。
function fixture({ mode = 'double', hash = '#p4b35', total = 7, dir = 'ltr' } = {}) {
  const commits = [];
  const hashes = [];
  const settingsWrites = [];
  const publications = [];
  let presented = null;
  let highlighted = null;
  let renderedSettings = null;
  let centers = 0;
  const browserLocation = { hash, search: '' };
  const browserHistory = {
    state: null,
    replaceState(state, _title, value) {
      this.state = state;
      browserLocation.hash = value;
      hashes.push(value);
    },
  };
  const view = {
    renderStage() {}, renderProgress() {}, scrollToPage() {}, resumeTip() {}, setPageNumber() {},
    renderPage(n, first, count, direction) { presented = { n, first, count, direction }; },
    highlight(n, b) { highlighted = b === null ? null : 'p' + n + 'b' + b; return highlighted; },
    hasBubble: () => true,
    bubbleInView: () => false,
    centerHighlight() { centers++; },
    revealPageStart() {},
    longImagePosition: () => ({ height: 5000, offset: 0, viewportHeight: 844 }),
    currentLongPage: () => presented?.n ?? 1,
  };
  const controller = createReaderController({
    dataset: { key: 'sample/v/c', url: '/sample/v/c/' }, total, view,
    images: { sync() {}, suspend() {}, resume() {} },
    progress: {
      read: () => null,
      commit: (...args) => commits.push(args),
      revisitedBubbleOffset() {},
    },
    settingsControls: {
      render(value) { renderedSettings = { ...value }; },
      renderBrightness() {},
    },
    overlays: { syncImmersiveState() {}, hideForPageExit() {}, restoreAfterPageShow() {}, closeAll() {}, hasBlockingOverlay: () => false },
    textCopy: { hide() {} },
    doc: { readyState: 'complete' }, win: { innerWidth: 390, innerHeight: 844, scrollY: 0 },
    browserHistory, browserLocation,
    readSettings: () => JSON.stringify({ mode, dir }),
    writeSettings: (value) => settingsWrites.push(JSON.parse(value)),
  });
  controller.start();
  controller.bridge.subscribe((state) => publications.push({ ...state }));
  return {
    controller, bridge: controller.bridge, commits, hashes, settingsWrites, publications, browserLocation,
    presented: () => presented, highlighted: () => highlighted,
    renderedSettings: () => renderedSettings, centers: () => centers,
  };
}

test('移动临时单页：保留偶数页与精确气泡，旋转不写入偏好、URL 或进度', () => {
  const f = fixture();
  const before = { commits: f.commits.length, hashes: f.hashes.length };
  assert.deepEqual(f.presented(), { n: 4, first: 3, count: 2, direction: 'ltr' });

  f.bridge.setCompactLayout(true);
  assert.equal(f.bridge.getState().mode, 'single');
  assert.equal(f.bridge.getState().preferredMode, 'double');
  assert.equal(f.bridge.getState().requestedPage, 4);
  assert.deepEqual(f.presented(), { n: 4, first: 4, count: 1, direction: 'ltr' });
  assert.equal(f.highlighted(), 'p4b35');
  assert.equal(f.centers(), 1);
  assert.equal(f.renderedSettings().mode, 'single');
  assert.equal(f.renderedSettings().preferredMode, 'double');

  f.bridge.setCompactLayout(false);
  assert.equal(f.bridge.getState().mode, 'double');
  assert.equal(f.bridge.getState().requestedPage, 4);
  assert.deepEqual(f.presented(), { n: 4, first: 3, count: 2, direction: 'ltr' });
  assert.equal(f.highlighted(), 'p4b35');
  assert.equal(f.centers(), 2);
  assert.equal(f.browserLocation.hash, '#p4b35');
  assert.equal(f.commits.length, before.commits);
  assert.equal(f.hashes.length, before.hashes);
  assert.deepEqual(f.settingsWrites, []);
  assert.deepEqual(f.publications.map((state) => [state.mode, state.preferredMode, state.page]), [
    ['single', 'double', 4], ['double', 'double', 4],
  ]);
});

test('移动临时单页：修改其他偏好仍保存双页意图，重复布局通知没有额外副作用', () => {
  const f = fixture({ hash: '#p4' });
  f.bridge.setCompactLayout(true);
  const count = f.publications.length;
  f.bridge.setCompactLayout(true);
  assert.equal(f.publications.length, count);
  f.controller.setFit('width');
  assert.equal(f.settingsWrites.at(-1).mode, 'double');
  assert.equal(f.settingsWrites.at(-1).fit, 'width');
  assert.equal(f.bridge.getState().mode, 'single');
  assert.equal(f.bridge.getState().preferredMode, 'double');
  assert.equal(f.bridge.getState().page, 4);
  assert.equal(f.browserLocation.hash, '#p4');
});

test('移动临时单页：翻页采用当前呈现步长，恢复双页后按跨页且守住首尾边界', () => {
  const f = fixture({ hash: '#p4' });
  f.bridge.setCompactLayout(true);
  f.controller.go(1);
  assert.equal(f.bridge.getState().page, 5);
  assert.equal(f.commits.at(-1)[0], 5);

  f.bridge.setCompactLayout(false);
  f.controller.go(1);
  assert.equal(f.bridge.getState().page, 7);
  assert.deepEqual(f.presented(), { n: 7, first: 7, count: 2, direction: 'ltr' });
  const endCommits = f.commits.length;
  f.controller.go(1);
  assert.equal(f.bridge.getState().page, 7);
  assert.equal(f.commits.length, endCommits);

  f.controller.go(-1);
  assert.equal(f.bridge.getState().page, 5);
  f.bridge.setCompactLayout(true);
  f.controller.go(-1);
  assert.equal(f.bridge.getState().page, 4);
  f.bridge.setCompactLayout(false);
  f.controller.go(-1);
  assert.equal(f.bridge.getState().page, 1);
  const startCommits = f.commits.length;
  f.controller.go(-1);
  assert.equal(f.bridge.getState().page, 1);
  assert.equal(f.commits.length, startCommits);
});

test('移动临时单页：RTL 只转换物理方向一次，布局变化不改阅读方向', () => {
  const f = fixture({ hash: '#p4', dir: 'rtl' });
  f.bridge.setCompactLayout(true);
  f.bridge.goPhysical(1);
  assert.equal(f.bridge.getState().page, 3);
  f.bridge.goPhysical(-1);
  assert.equal(f.bridge.getState().page, 4);
  f.bridge.setCompactLayout(false);
  f.bridge.goPhysical(1);
  assert.equal(f.bridge.getState().page, 1);
  assert.equal(f.bridge.getState().dir, 'rtl');
  assert.deepEqual(f.settingsWrites, []);
});

test('移动临时单页：当前单页时记录宽度约束，后选双页保留偏好，显式改单页不被转屏撤销', () => {
  const f = fixture({ mode: 'single', hash: '#p4' });
  f.bridge.setCompactLayout(true);
  f.controller.setMode('double');
  assert.equal(f.bridge.getState().mode, 'single');
  assert.equal(f.bridge.getState().preferredMode, 'double');
  assert.equal(f.settingsWrites.at(-1).mode, 'double');
  assert.equal(f.bridge.getState().requestedPage, 4);
  f.bridge.setCompactLayout(false);
  assert.equal(f.bridge.getState().mode, 'double');

  f.bridge.setCompactLayout(true);
  f.controller.setMode('single');
  assert.equal(f.settingsWrites.at(-1).mode, 'single');
  f.bridge.setCompactLayout(false);
  assert.equal(f.bridge.getState().mode, 'single');
  assert.equal(f.bridge.getState().preferredMode, 'single');
});

test('移动临时单页：BFCache 挂起时拒绝布局变化，恢复后才应用新宽度且保留精确目标', () => {
  const f = fixture();
  f.controller.suspend(true);
  const state = { ...f.bridge.getState() };
  const presented = { ...f.presented() };
  const commits = f.commits.length;
  f.bridge.setCompactLayout(true);
  assert.deepEqual(f.bridge.getState(), state);
  assert.deepEqual(f.presented(), presented);
  assert.equal(f.commits.length, commits);
  assert.deepEqual(f.publications, []);
  assert.deepEqual(f.settingsWrites, []);

  f.controller.resume(true);
  assert.equal(f.bridge.getState().mode, 'double');
  assert.equal(f.bridge.getState().page, 4);
  assert.equal(f.commits.at(-1)[0], 4);
  f.bridge.setCompactLayout(true);
  assert.equal(f.bridge.getState().mode, 'single');
  assert.equal(f.bridge.getState().requestedPage, 4);
  assert.equal(f.highlighted(), 'p4b35');
  assert.equal(f.browserLocation.hash, '#p4b35');
  assert.deepEqual(f.settingsWrites, []);
});
