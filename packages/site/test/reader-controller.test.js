// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Pagehaven · 页间 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createReaderController } from '../src/lib/reader/controller.js';

function fixture({ mode = 'single', hash = '#p1' } = {}) {
  const log = [];
  const browserLocation = { hash, search: '' };
  const browserHistory = {
    state: null, replaceState(state, _title, value) {
      this.state = state;
      if (value !== undefined) browserLocation.hash = value;
      log.push(['hash', value]);
    },
  };
  let stored = null, presented = null, highlighted = null, preference = null;
  const images = { sync: (...args) => log.push(['images', ...args]), suspend() {}, resume() {} };
  const view = {
    renderStage() {}, renderProgress() {}, scrollToPage() {}, resumeTip() {},
    renderPage(n, first, count, dir) { presented = { n, first, count, dir }; log.push(['render', n]); },
    setPageNumber() {},
    highlight(n, b) { highlighted = b === null ? null : 'p' + n + 'b' + b; return highlighted; },
    hasBubble: () => true, bubbleInView: () => false, centerHighlight() {},
    longImagePosition: () => ({ height: 5000, offset: 0, viewportHeight: 800 }),
    currentLongPage: () => presented?.n ?? 1,
    revealPageStart: (n) => log.push(['reveal', n]),
  };
  const progress = { read: () => stored, commit(n, offset, options) { stored = { n, longOffset: offset }; log.push(['commit', n, options]); },
    revisitedBubbleOffset() {} };
  const overlays = { syncImmersiveState() {}, hideForPageExit() {}, restoreAfterPageShow() {} };
  const controller = createReaderController({
    dataset: { key: 'sample/v/c', url: '/sample/v/c/' }, total: 5, view, images, progress,
    settingsControls: { render() {}, renderBrightness() {} }, overlays, textCopy: { hide() {} },
    doc: { readyState: 'complete' }, win: { innerWidth: 390, scrollY: 0 },
    browserHistory, browserLocation, readSettings: () => JSON.stringify({ mode }),
    writeSettings: (value) => { preference = JSON.parse(value); },
  });
  controller.start();
  return { controller, log, browserLocation, getPresented: () => presented, getHighlighted: () => highlighted,
    getStored: () => stored, getPreference: () => preference };
}

test('控制器：深链提交后才发布完整状态，嵌套导航后不再向其他订阅者发送旧状态', () => {
  const f = fixture();
  const { bridge } = f.controller;
  const seen = [];
  const off = bridge.subscribe((snapshot) => {
    assert.equal(f.getPresented().n, 4);
    assert.equal(f.getHighlighted(), 'p4b35');
    assert.equal(f.getStored().n, 4);
    snapshot.page = 99;
    off();
    bridge.showPage(2);
  });
  bridge.subscribe((snapshot) => seen.push(snapshot.page));
  bridge.showBubble('#p4b35');
  assert.deepEqual(seen, [2]);
  assert.equal(bridge.getState().page, 2);
  assert.equal(f.getHighlighted(), null);
  assert.equal(f.browserLocation.hash, '#p2');
  assert.equal(f.getStored().n, 2);
});

test('控制器：切换双页只发布完成状态，精确页码与跨页起点保持独立', () => {
  const f = fixture({ hash: '#p4' });
  const { bridge } = f.controller;
  const seen = [];
  bridge.subscribe((state) => seen.push([state.mode, state.page, f.getPresented().first]));
  f.controller.setMode('double');
  assert.deepEqual(seen, [['double', 4, 3]]);
  assert.equal(f.getPreference().mode, 'double');
  assert.equal(bridge.getState().requestedPage, 4);
  f.controller.go(1);
  assert.equal(bridge.getState().page, 5);
  assert.equal(f.getStored().n, 5);
  f.controller.setFit('width');
  assert.equal(bridge.getState().fit, 'width');
  assert.equal(f.getPreference().fit, 'width');
});

test('控制器：挂起期间不受外部翻页命令影响，缓存返回提交当前精确页且不重复挂载', () => {
  const f = fixture({ mode: 'double', hash: '#p4' });
  const { bridge } = f.controller;
  const before = f.log.length;
  f.controller.suspend(true);
  bridge.showPage(1);
  bridge.showBubble('#p1b0');
  f.controller.setMode('long');
  assert.equal(f.log.length, before);
  assert.equal(bridge.getState().page, 4);
  f.controller.resume(true);
  assert.equal(f.getStored().n, 4);
  assert.deepEqual(f.log.at(-1), ['commit', 4, { force: false, reclaim: true }]);
  const after = f.log.length;
  f.controller.resume(true);
  assert.equal(f.log.length, after);
  f.controller.go(-1);
  assert.equal(bridge.getState().page, 1);
});
