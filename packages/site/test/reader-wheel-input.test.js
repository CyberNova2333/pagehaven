// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Pagehaven · 页间 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { bindWheelNavigation } from '../src/lib/reader/wheel-input.js';

function emitter() {
  const listeners = new Map();
  return {
    listeners,
    addEventListener(type, fn, options) {
      const entries = listeners.get(type) ?? [];
      entries.push({ fn, options });
      listeners.set(type, entries);
    },
    fire(type, event = {}) {
      for (const { fn } of listeners.get(type) ?? []) fn(event);
    },
  };
}

function fixture() {
  let time = 0, scrollRoom = false, selection = false, blocked = false, copy = false;
  let mode = 'single', enhanced = false, mobile = false, bodyMobile = false;
  let geometryReads = 0;
  const turns = [];
  const stage = {};
  const target = (control = false, inStage = true) => ({
    closest: (selector) => selector === '.reader-stage' ? (inStage ? stage : null) : control ? {} : null,
  });
  const canvas = target();
  const win = {
    ...emitter(), innerHeight: 800, performance: { now: () => time },
    visualViewport: { ...emitter(), scale: 1 },
    getSelection: () => ({ isCollapsed: !selection }),
  };
  const doc = { ...emitter(), hidden: false, activeElement: null, body: { classList: { contains: () => bodyMobile } } };
  const reader = {
    ...emitter(), querySelector: () => stage,
    galleryMobileInput: { isActive: () => mobile },
  };
  let publish = () => {};
  const reset = bindWheelNavigation(reader, {
    getMode: () => mode, isEnhanced: () => enhanced,
    go: (delta) => { turns.push(delta); publish(); },
    canScrollPage: () => { geometryReads++; return scrollRoom; },
    overlays: { hasBlockingOverlay: () => blocked }, textCopy: { isOpen: () => copy }, doc, win,
  });
  return {
    doc, win, reader, turns, target, reset,
    wheel(y = 100, advance = 0, props = {}) {
      time += advance;
      const event = {
        timeStamp: time, deltaX: 0, deltaY: y, deltaMode: 0, cancelable: true,
        target: canvas, defaultPrevented: false, preventDefault() { this.defaultPrevented = true; },
        ...props,
      };
      reader.fire('wheel', event);
      return event;
    },
    advance: (value) => { time += value; },
    reads: () => geometryReads,
    setScrollRoom: (value) => { scrollRoom = value; },
    setSelection: (value) => { selection = value; },
    setBlocked: (value) => { blocked = value; },
    setCopy: (value) => { copy = value; },
    setMode: (value) => { mode = value; },
    setEnhanced: (value) => { enhanced = value; },
    setMobile: (value) => { mobile = value; },
    setBodyMobile: (value) => { bodyMobile = value; },
    setPublish: (fn) => { publish = fn; },
  };
}

test('滚轮：单个像素、单行和整屏滚动均立即翻一步，巨大位移不积欠多页', () => {
  for (const props of [{}, { deltaMode: 1, deltaY: 1 }, { deltaMode: 2, deltaY: 1 }, { deltaY: 1e8 }]) {
    const f = fixture();
    assert.equal(f.wheel(100, 0, props).defaultPrevented, true);
    assert.deepEqual(f.turns, [1]);
    f.wheel(100, 16);
    f.wheel(100, 16);
    assert.deepEqual(f.turns, [1]);
    f.wheel(-100, 120);
    assert.deepEqual(f.turns, [1, -1]);
  }
});

test('滚轮：触控板小位移累计，触发前反向不必抵消旧方向，轻刷不翻页', () => {
  const f = fixture();
  f.wheel(12);
  f.wheel(12, 16);
  assert.deepEqual(f.turns, []);
  f.wheel(-8, 16);
  f.wheel(-12, 16);
  assert.deepEqual(f.turns, []);
  f.wheel(-12, 16);
  assert.deepEqual(f.turns, [-1]);
  const light = fixture();
  light.wheel(3);
  light.wheel(3, 16);
  light.wheel(3, 120);
  assert.deepEqual(light.turns, []);
});

test('滚轮：120ms明确停顿重新响应；119ms密集事件不重新武装', () => {
  for (const interval of [120, 121, 150, 200]) {
    const f = fixture();
    for (let i = 0; i < 5; i++) f.wheel(48, i ? interval : 0);
    assert.deepEqual(f.turns, [1, 1, 1, 1, 1], String(interval));
  }
  const f = fixture();
  for (let i = 0; i < 10; i++) f.wheel(48, i ? 119 : 0);
  assert.deepEqual(f.turns, [1]);
});

test('滚轮：超过一秒的惯性、尾部反向抖动及巨大尾流只翻一页', () => {
  const f = fixture();
  f.wheel(48);
  for (let i = 0; i < 100; i++) f.wheel(i % 8 ? 8 : -1, 16);
  f.wheel(10000, 16);
  assert.deepEqual(f.turns, [1]);
  assert.equal(f.reads(), 1, '锁住后不反复读取布局');
  f.wheel(-48, 120);
  assert.deepEqual(f.turns, [1, -1]);
});

test('滚轮：主线程排队不产生虚假静默；同步发布不解开自己的惯性锁', () => {
  const f = fixture();
  f.setPublish(f.reset);
  f.wheel(100);
  f.advance(500);
  f.wheel(100, 0, { timeStamp: 16 });
  f.wheel(100, 0, { timeStamp: 32 });
  assert.deepEqual(f.turns, [1], '产生时间连续的排队事件不能二次翻页');
  f.wheel(100, 0, { timeStamp: 152 });
  assert.deepEqual(f.turns, [1, 1]);
});

test('滚轮：同步发布比事件晚几毫秒，120ms分离刻度仍逐次响应', () => {
  const f = fixture();
  f.setPublish(f.reset);
  f.advance(5);
  for (let i = 0; i < 4; i++) {
    f.wheel(48, i ? 120 : 0, { timeStamp: i * 120 });
    assert.equal(f.turns.length, i + 1, '处理时间不能缩短实际输入间隔');
  }
});

test('滚轮：原生滚图消费整次手势，滚到底后的尾流不换页', () => {
  const f = fixture();
  f.setScrollRoom(true);
  assert.equal(f.wheel(120).defaultPrevented, false);
  f.setScrollRoom(false);
  assert.equal(f.wheel(120, 16).defaultPrevented, false);
  assert.equal(f.wheel(120, 100).defaultPrevented, false);
  assert.deepEqual(f.turns, []);
  assert.equal(f.reads(), 1);
  assert.equal(f.wheel(48, 120).defaultPrevented, true);
  assert.deepEqual(f.turns, [1]);
});

test('滚轮：长条、移动端、增强、缩放、浮层、复制、选区和后台均保留原交互', () => {
  const cases = [
    [(f) => f.setMode('long'), (f) => f.setMode('single')],
    [(f) => f.setMobile(true), (f) => f.setMobile(false)],
    [(f) => f.setBodyMobile(true), (f) => f.setBodyMobile(false)],
    [(f) => f.setEnhanced(true), (f) => f.setEnhanced(false)],
    [(f) => { f.win.visualViewport.scale = 2; }, (f) => { f.win.visualViewport.scale = 1; }],
    [(f) => f.setBlocked(true), (f) => f.setBlocked(false)],
    [(f) => f.setCopy(true), (f) => f.setCopy(false)],
    [(f) => f.setSelection(true), (f) => f.setSelection(false)],
    [(f) => { f.doc.hidden = true; }, (f) => { f.doc.hidden = false; }],
  ];
  for (const [block, unblock] of cases) {
    const f = fixture();
    f.wheel(16);
    block(f);
    assert.equal(f.wheel(100, 16).defaultPrevented, false);
    unblock(f);
    f.wheel(100, 16);
    assert.deepEqual(f.turns, []);
    f.wheel(48, 120);
    assert.deepEqual(f.turns, [1]);
  }
});

test('滚轮：控件与阅读区外不接管，普通图片/透明台词仍可接收', () => {
  for (const control of [true, false]) {
    const f = fixture();
    const target = f.target(control, control);
    assert.equal(f.wheel(100, 0, { target }).defaultPrevented, false);
    f.wheel(100, 16);
    assert.deepEqual(f.turns, []);
    f.wheel(100, 120);
    assert.deepEqual(f.turns, [1]);
  }
});

test('滚轮：活动编辑框阻挡画布，按钮焦点与隐藏草稿不制造永久死区', () => {
  for (const kind of ['input', 'editable', 'button', 'hidden']) {
    const f = fixture();
    f.doc.activeElement = {
      isContentEditable: kind === 'editable',
      matches: () => kind === 'input' || kind === 'hidden',
      getClientRects: () => kind === 'hidden' ? [] : [{}],
    };
    f.wheel();
    assert.deepEqual(f.turns, kind === 'input' || kind === 'editable' ? [] : [1], kind);
  }
});

test('滚轮：修饰键、横向手势和不能取消的事件不翻页，也不遗留累计量', () => {
  const cases = [
    { ctrlKey: true }, { metaKey: true }, { altKey: true }, { shiftKey: true }, { buttons: 1 },
    { deltaX: 100, deltaY: 10 }, { deltaX: 32, deltaY: 32 }, { deltaY: 0 },
    { cancelable: false }, { defaultPrevented: true },
    { deltaX: NaN }, { deltaY: Infinity }, { deltaMode: 3 }, { timeStamp: NaN },
  ];
  for (const props of cases) {
    const f = fixture();
    f.wheel(16);
    const event = f.wheel(100, 16, props);
    assert.equal(event.defaultPrevented, props.defaultPrevented ?? false);
    f.wheel(16, 16);
    assert.deepEqual(f.turns, []);
    f.wheel(48, 120);
    assert.deepEqual(f.turns, [1]);
  }
});

test('滚轮：其它输入、模式/页面通知和生命周期交接废弃半次动作及排队尾流', () => {
  const interrupts = [
    (f) => f.reset(),
    (f) => f.doc.fire('pointerdown'),
    (f) => f.doc.fire('keydown'),
    (f) => f.doc.fire('fullscreenchange'),
    (f) => { f.doc.hidden = true; f.doc.fire('visibilitychange'); f.doc.hidden = false; },
    (f) => f.win.fire('blur'),
    (f) => f.win.fire('resize'),
    (f) => f.win.visualViewport.fire('resize'),
  ];
  for (const interrupt of interrupts) {
    const f = fixture();
    f.wheel(16);
    f.advance(50);
    interrupt(f);
    f.wheel(100, 0, { timeStamp: 20 });
    f.wheel(16, 16);
    assert.deepEqual(f.turns, []);
    f.wheel(48, 120);
    assert.deepEqual(f.turns, [1]);
  }
});

test('滚轮：一个局部非被动监听；高频尾流没有导航队列或整章布局读取', () => {
  const f = fixture();
  const listeners = f.reader.listeners.get('wheel');
  assert.equal(listeners.length, 1);
  assert.equal(listeners[0].options.passive, false);
  f.wheel();
  for (let i = 0; i < 1000; i++) f.wheel(100, 8);
  assert.deepEqual(f.turns, [1]);
  assert.equal(f.reads(), 1);
  f.advance(1000);
  assert.deepEqual(f.turns, [1], '只有新的有效事件才会再次导航');
});
