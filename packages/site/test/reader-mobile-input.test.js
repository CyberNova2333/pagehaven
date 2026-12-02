// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Pagehaven · 页间 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createMobileInput } from '../src/lib/reader/mobile-input.js';

function element(tag = 'div', classes = [], parentElement = null) {
  const names = new Set(classes), listeners = new Map(), properties = new Map();
  const node = {
    tagName: tag.toUpperCase(), parentElement, isConnected: true,
    classList: {
      contains: (name) => names.has(name),
      add: (...values) => values.forEach((value) => names.add(value)),
      remove: (...values) => values.forEach((value) => names.delete(value)),
    },
    style: {
      setProperty: (name, value) => properties.set(name, value),
      removeProperty: (name) => properties.delete(name),
      getPropertyValue: (name) => properties.get(name) ?? '',
    },
    closest(selector) {
      const selectors = selector.split(',').map((part) => part.trim());
      for (let current = this; current; current = current.parentElement) {
        if (selectors.some((part) => part.startsWith('.') ? current.classList.contains(part.slice(1)) :
          part === '[contenteditable]' ? Boolean(current.isContentEditable) : current.tagName.toLowerCase() === part)) return current;
      }
      return null;
    },
    contains(other) {
      for (let current = other; current; current = current.parentElement) if (current === this) return true;
      return false;
    },
    addEventListener(name, callback, options = {}) {
      if (!listeners.has(name)) listeners.set(name, []);
      listeners.get(name).push({ callback, options });
    },
    removeEventListener(name, callback) {
      listeners.set(name, (listeners.get(name) ?? []).filter((entry) => entry.callback !== callback));
    },
    listenerOptions(name) { return (listeners.get(name) ?? []).map((entry) => entry.options); },
    fire(name, event) {
      for (const { callback, options } of [...(listeners.get(name) ?? [])]) {
        const prevented = event.defaultPrevented;
        callback(event);
        if (options.passive) assert.equal(event.defaultPrevented, prevented, '被动监听不得取消浏览器原生行为');
      }
    },
    getBoundingClientRect: () => ({ left: 20, top: 100, width: 320, height: 480 }),
  };
  return node;
}

function fixture(mode = 'single') {
  let time = 0, nextTimer = 0, active = true, blocked = false, selection = '', menu = false;
  const timers = new Map(), turns = [];
  const state = { page: 3, mode, dir: 'ltr', fit: 'screen' };
  const body = element('body'), reader = element('div', ['reader'], body);
  const frame = element('div', ['frame'], reader), image = element('img', [], frame);
  const box = element('span', ['box'], element('div', ['text-layer'], frame));
  const doc = { ...element('document'), body };
  const win = {
    ...element('window'), visualViewport: { scale: 1 }, scrollY: 0,
    performance: { now: () => time }, getSelection: () => ({ toString: () => selection }),
    setTimeout(callback, delay) { timers.set(++nextTimer, { callback, at: time + delay }); return nextTimer; },
    clearTimeout(id) { timers.delete(id); },
  };
  const input = createMobileInput(reader, {
    getState: () => ({ ...state }), isActive: () => active, isBlocked: () => blocked,
    goPhysical(delta) {
      turns.push(delta);
      if (state.mode !== 'long') state.page += delta * (state.dir === 'rtl' ? -1 : 1);
      input.sync();
    },
    toggleMenu: () => { menu = !menu; }, hideMenu: () => { menu = false; }, doc, win,
  });
  function advance(ms) {
    const limit = time + ms;
    for (;;) {
      const entry = [...timers].filter(([, value]) => value.at <= limit).sort((a, b) => a[1].at - b[1].at)[0];
      if (!entry) break;
      timers.delete(entry[0]);
      time = entry[1].at;
      entry[1].callback();
    }
    time = limit;
  }
  function event(target, props = {}) {
    return { target, defaultPrevented: false, cancelable: true, preventDefault() { this.defaultPrevented = true; }, ...props };
  }
  const finger = (x, y, identifier = 1) => ({ clientX: x, clientY: y, identifier });
  function touch(type, touches, changedTouches = [], target = image) {
    const e = event(target, { touches, changedTouches });
    doc.fire(type, e);
    if (reader.contains(target)) reader.fire(type, e);
    return e;
  }
  function click(x, y, target = image, touchOrigin = true) {
    const e = event(target, { clientX: x, clientY: y, sourceCapabilities: { firesTouchEvents: touchOrigin } });
    return { handled: input.handleClick(e), event: e };
  }
  function tap(x = 180, y = 300, target = image) {
    touch('touchstart', [finger(x, y)], [], target);
    touch('touchend', [], [finger(x, y)], target);
    return click(x, y, target);
  }
  function swipe(dx, dy = 0, target = image) {
    touch('touchstart', [finger(180, 300)], [], target);
    const moved = touch('touchmove', [finger(180 + dx, 300 + dy)], [], target);
    touch('touchend', [], [finger(180 + dx, 300 + dy)], target);
    return moved;
  }
  function zoom() { tap(260, 300); advance(100); tap(260, 300); advance(300); }
  return {
    input, state, body, reader, frame, image, box, doc, win, turns, timers, advance, finger, touch, tap, swipe, click, zoom,
    menu: () => menu,
    active(value) { active = value; },
    blocked(value) { blocked = value; },
    select(value) { selection = value; doc.fire('selectionchange', event(doc)); },
    notify(name) { win.fire(name, event(win)); },
    pan: () => [frame.style.getPropertyValue('--reader-pan-x'), frame.style.getPropertyValue('--reader-pan-y')],
  };
}

test('手机输入：中央单击只切菜单，左右轻点只发物理命令，兼容 click 不重复导航', () => {
  const f = fixture();
  f.tap();
  assert.equal(f.menu(), false, '等待双击判定');
  f.advance(300);
  assert.equal(f.menu(), true);
  assert.deepEqual(f.turns, []);
  f.tap(310);
  f.advance(300);
  assert.deepEqual(f.turns, [1]);
  assert.equal(f.menu(), false);
  f.state.dir = 'rtl';
  f.input.sync();
  f.tap(40);
  f.advance(300);
  assert.deepEqual(f.turns, [1, -1], '输入不再单独反转 RTL，交给已有物理方向命令');
  assert.equal(f.state.page, 5);
  const replacement = element('img', [], element('div', ['frame'], f.reader));
  assert.equal(f.click(40, 300, replacement).handled, true);
  f.advance(300);
  assert.deepEqual(f.turns, [1, -1], '兼容 click 即使命中新页也不能翻第二次');
});

test('手机输入：横屏双页按整块阅读区域划分轻点，接缝开菜单而每张图中心不重复充当中区', () => {
  for (const dir of ['ltr', 'rtl']) {
    const f = fixture('double');
    const otherFrame = element('div', ['frame'], f.reader), otherImage = element('img', [], otherFrame);
    const rect = (left, width) => ({ left, top: 0, width, height: 390 });
    f.reader.getBoundingClientRect = () => rect(0, 844);
    f.frame.getBoundingClientRect = () => rect(133, 289);
    otherFrame.getBoundingClientRect = () => rect(422, 289);
    f.state.dir = dir;
    f.input.sync();
    f.tap(421, 195);
    f.advance(300);
    assert.equal(f.menu(), true, '接缝左侧属于整体中央菜单区');
    assert.deepEqual(f.turns, []);
    f.tap(423, 195, otherImage);
    f.advance(300);
    assert.equal(f.menu(), false, '接缝右侧同样切换整体中央菜单');
    assert.deepEqual(f.turns, []);
    f.tap(277.5, 195);
    f.advance(300);
    f.tap(566.5, 195, otherImage);
    f.advance(300);
    assert.deepEqual(f.turns, [-1, 1], '左右图中心按整体位置发出物理方向命令，不在输入层再次反转 RTL');
    assert.equal(f.menu(), false);
    f.tap(500, 195, otherImage);
    f.advance(100);
    f.tap(500, 195, otherImage);
    assert.equal(otherFrame.classList.contains('reader-zoomed'), true);
    assert.equal(f.frame.classList.contains('reader-zoomed'), false);
    assert.equal(otherFrame.style.getPropertyValue('--reader-pan-x'), '-78px', '缩放锚点仍相对命中的第二张图');
    assert.equal(otherFrame.style.getPropertyValue('--reader-pan-y'), '-195px');
    assert.deepEqual(f.turns, [-1, 1]);
  }
});

test('手机输入：双击只缩放，第二次触摸尚未抬起时首个单击不提前翻页', () => {
  const f = fixture();
  f.tap(260);
  f.advance(230);
  f.touch('touchstart', [f.finger(260, 300)]);
  f.advance(100);
  assert.deepEqual(f.turns, []);
  f.touch('touchend', [], [f.finger(260, 300)]);
  f.advance(400);
  assert.equal(f.frame.classList.contains('reader-zoomed'), true);
  assert.deepEqual(f.pan(), ['-240px', '-200px']);
  assert.deepEqual(f.turns, []);
  f.tap(260);
  f.advance(100);
  f.tap(260);
  assert.equal(f.frame.classList.contains('reader-zoomed'), false);
  assert.deepEqual(f.pan(), ['', '']);
  assert.deepEqual(f.turns, []);
});

test('手机输入：图内拖动有界且不翻页，普通纵向滚动保留原生行为', () => {
  const f = fixture();
  assert.equal(f.swipe(0, 80).defaultPrevented, false);
  f.advance(200);
  f.zoom();
  assert.equal(f.frame.classList.contains('reader-zoomed'), true);
  assert.equal(f.swipe(2000, 2000).defaultPrevented, true);
  assert.deepEqual(f.pan(), ['0px', '0px']);
  assert.equal(f.swipe(-2000, -2000).defaultPrevented, true);
  assert.deepEqual(f.pan(), ['-320px', '-480px']);
  assert.deepEqual(f.turns, []);
  f.tap(310);
  f.advance(300);
  assert.equal(f.menu(), true, '放大时边缘轻点也只显示菜单');
  assert.deepEqual(f.turns, []);
});

test('手机输入：双页中的另一张图片可接替缩放目标，旧图片完整复位', () => {
  const f = fixture('double');
  const otherFrame = element('div', ['frame'], f.reader), otherImage = element('img', [], otherFrame);
  f.zoom();
  assert.equal(f.frame.classList.contains('reader-zoomed'), true);
  f.tap(260, 300, otherImage);
  f.advance(100);
  f.tap(260, 300, otherImage);
  assert.equal(f.frame.classList.contains('reader-zoomed'), false);
  assert.deepEqual(f.pan(), ['', '']);
  assert.equal(otherFrame.classList.contains('reader-zoomed'), true);
  assert.equal(otherFrame.style.getPropertyValue('--reader-pan-x'), '-240px');
  assert.deepEqual(f.turns, []);
  f.state.page++;
  f.input.sync();
  assert.equal(otherFrame.classList.contains('reader-zoomed'), false);
});

test('手机输入：分页横划、纵滚、斜划与返回起点具有不同结果', () => {
  const f = fixture();
  assert.equal(f.swipe(-80, 8).defaultPrevented, true);
  assert.deepEqual(f.turns, [1]);
  f.swipe(80, 75);
  f.swipe(0, -100);
  f.touch('touchstart', [f.finger(180, 300)]);
  f.touch('touchmove', [f.finger(180, 350)]);
  f.touch('touchmove', [f.finger(180, 300)]);
  f.touch('touchend', [], [f.finger(180, 300)]);
  f.advance(300);
  assert.deepEqual(f.turns, [1]);
  assert.equal(f.menu(), false);
  f.swipe(70);
  assert.deepEqual(f.turns, [1, -1]);
});

test('手机输入：分页只有认领横向移动后才取消原生动作，结束后新轻点立即可用', () => {
  for (const mode of ['single', 'double']) {
    const f = fixture(mode);
    assert.equal(f.reader.listenerOptions('touchmove').length, 0);
    f.touch('touchstart', [f.finger(180, 300)]);
    assert.equal(f.touch('touchmove', [f.finger(170, 303)]).defaultPrevented, false, '未越过轻点阈值');
    assert.equal(f.touch('touchmove', [f.finger(160, 304)]).defaultPrevented, true, '已认领横向手势不能再触发原生 fling');
    assert.deepEqual(f.reader.listenerOptions('touchmove'), [{ passive: false }]);
    assert.deepEqual(f.turns, []);
    assert.equal(f.touch('touchmove', [f.finger(100, 304)]).defaultPrevented, true);
    assert.equal(f.touch('touchend', [], [f.finger(100, 304)]).defaultPrevented, false);
    assert.deepEqual(f.turns, [1]);
    assert.equal(f.reader.listenerOptions('touchmove').length, 0);
    f.tap();
    f.advance(300);
    assert.equal(f.menu(), true);
    assert.deepEqual(f.turns, [1]);
  }
});

test('手机输入：纵向、长条与不属于阅读器的手势不取消原生移动', () => {
  const vertical = fixture();
  vertical.touch('touchstart', [vertical.finger(180, 300)]);
  assert.equal(vertical.touch('touchmove', [vertical.finger(178, 330)]).defaultPrevented, false);
  assert.equal(vertical.reader.listenerOptions('touchmove').length, 0, '识别纵向后立即解除非被动监听');
  assert.equal(vertical.touch('touchmove', [vertical.finger(80, 340)]).defaultPrevented, false);
  vertical.touch('touchend', [], [vertical.finger(80, 340)]);
  assert.deepEqual(vertical.turns, []);
  for (const change of [
    (f) => { f.state.mode = 'long'; },
    (f) => { f.win.visualViewport.scale = 2; },
    (f) => f.blocked(true),
    (f) => f.active(false),
    (f) => f.body.classList.add('mobile-text-mode'),
    (f) => f.select('台词'),
  ]) {
    for (const during of [false, true]) {
      const f = fixture();
      if (!during) change(f);
      f.touch('touchstart', [f.finger(180, 300)]);
      if (during) change(f);
      assert.equal(f.touch('touchmove', [f.finger(80, 305)]).defaultPrevented, false);
      assert.equal(f.reader.listenerOptions('touchmove').length, 0);
      f.touch('touchend', [], [f.finger(80, 305)]);
      assert.deepEqual(f.turns, []);
    }
  }
});

test('手机输入：横向临时监听随结束或生命周期卸载，不夺取图内缩放的拖动监听', () => {
  for (const finish of [
    (f) => f.touch('touchend', [], [f.finger(150, 300)]),
    (f) => f.touch('touchcancel', []),
    (f) => f.touch('touchstart', [f.finger(150, 300), f.finger(10, 10, 2)], [], f.body),
    (f) => f.input.reset(),
    (f) => f.notify('pagehide'),
    (f) => f.notify('resize'),
    (f) => { f.doc.hidden = true; f.doc.fire('visibilitychange', { target: f.doc }); },
  ]) {
    const f = fixture();
    f.touch('touchstart', [f.finger(180, 300)]);
    assert.equal(f.touch('touchmove', [f.finger(150, 300)]).defaultPrevented, true);
    finish(f);
    assert.equal(f.reader.listenerOptions('touchmove').length, 0);
    assert.equal(f.touch('touchmove', [f.finger(100, 300), f.finger(10, 10, 2)]).defaultPrevented, false);
    f.touch('touchend', [], [f.finger(100, 300), f.finger(10, 10, 2)]);
    assert.deepEqual(f.turns, []);
  }
  const f = fixture();
  f.zoom();
  assert.equal(f.reader.listenerOptions('touchmove').length, 1);
  f.touch('touchstart', [f.finger(180, 300)]);
  assert.equal(f.reader.listenerOptions('touchmove').length, 1, '放大后仅保留原来的 pan 监听');
  assert.equal(f.touch('touchmove', [f.finger(150, 330)]).defaultPrevented, true);
  f.touch('touchend', [], [f.finger(150, 330)]);
  assert.equal(f.reader.listenerOptions('touchmove').length, 1, '拖动结束不能卸载图内缩放所有者');
  f.input.reset();
  assert.equal(f.reader.listenerOptions('touchmove').length, 0);
});

test('手机输入：第二指即使落在画布外也取消整次翻页，结束后下一手势恢复', () => {
  const f = fixture();
  f.touch('touchstart', [f.finger(180, 300)]);
  f.touch('touchstart', [f.finger(180, 300), f.finger(10, 10, 2)], [], f.body);
  const move = f.touch('touchmove', [f.finger(100, 300), f.finger(10, 10, 2)]);
  assert.equal(move.defaultPrevented, false);
  f.touch('touchend', [f.finger(100, 300)], [f.finger(10, 10, 2)], f.body);
  f.touch('touchend', [], [f.finger(80, 300)]);
  f.advance(300);
  assert.deepEqual(f.turns, []);
  f.swipe(-100);
  assert.deepEqual(f.turns, [1]);
  f.touch('touchstart', [f.finger(180, 300)]);
  f.touch('touchcancel', []);
  f.touch('touchend', [], [f.finger(80, 300)]);
  assert.deepEqual(f.turns, [1]);
  f.swipe(-100);
  assert.deepEqual(f.turns, [1, 1]);
});

test('手机输入：原生 pinch 放大后既不单击导航也不横划；放大图仍允许第二指', () => {
  const f = fixture();
  f.zoom();
  f.touch('touchstart', [f.finger(180, 300)]);
  f.touch('touchstart', [f.finger(180, 300), f.finger(220, 300, 2)]);
  assert.equal(f.touch('touchmove', [f.finger(100, 300), f.finger(260, 300, 2)]).defaultPrevented, false);
  f.touch('touchend', [], [f.finger(100, 300), f.finger(260, 300, 2)]);
  f.win.visualViewport.scale = 2;
  f.tap(310);
  f.swipe(-100);
  f.advance(400);
  assert.deepEqual(f.turns, []);
  f.win.visualViewport.scale = 1;
  f.input.reset();
  f.swipe(-100);
  assert.deepEqual(f.turns, [1]);
});

test('手机输入：取消和多指后的迟到触摸 click 不复活导航，真实鼠标及选字复制仍可使用', () => {
  for (const cancel of [
    (f) => f.touch('touchcancel', []),
    (f) => {
      f.touch('touchstart', [f.finger(180, 300), f.finger(220, 300, 2)]);
      f.touch('touchend', [], [f.finger(180, 300), f.finger(220, 300, 2)]);
    },
  ]) {
    const f = fixture();
    f.touch('touchstart', [f.finger(310, 300)]);
    cancel(f);
    f.advance(1500);
    assert.equal(f.click(310, 300).handled, true);
    f.advance(300);
    assert.deepEqual(f.turns, [], '主线程延迟不能让已取消的触摸 click 变成新导航');
    f.click(310, 300, f.image, false);
    f.advance(300);
    assert.deepEqual(f.turns, [1], '真实鼠标 click 仍可发命令');
    f.body.classList.add('mobile-text-mode');
    f.input.sync();
    assert.equal(f.tap(310, 300, f.box).handled, false, '新一轮主动气泡轻点仍交给合法复制');
  }
});

test('手机输入：长条轻点滚动可连续执行，程序滚动不被误认成手动惯性', () => {
  const f = fixture('long');
  f.tap(310);
  f.advance(80);
  f.notify('scroll');
  f.tap(310);
  f.advance(80);
  f.notify('scroll');
  f.tap(40);
  assert.deepEqual(f.turns, [1, 1, -1]);
  f.swipe(-100);
  assert.deepEqual(f.turns, [1, 1, -1], '长条横划不切页');
  assert.equal(f.frame.classList.contains('reader-zoomed'), false);
  f.tap();
  assert.equal(f.menu(), true, '长条没有双击图内缩放，不增加单击延迟');
});

test('手机输入：长条停止手动惯性的 tap 不导航，跨过页边界仍保持该判据', () => {
  const f = fixture('long');
  f.swipe(0, -140);
  f.advance(40);
  f.notify('scroll');
  f.state.page++;
  f.input.sync();
  f.advance(30);
  f.notify('scroll');
  f.tap(310);
  assert.deepEqual(f.turns, []);
  f.advance(50);
  f.tap(310);
  assert.deepEqual(f.turns, [1], '停止后的下一次轻点可以前进');
  assert.equal(f.menu(), false);
});

test('手机输入：所有面板和编辑控件都原生处理，默认气泡落到画布、选字时交给复制', () => {
  const f = fixture();
  for (const selector of ['button', 'input', 'textarea', 'select', 'a', 'summary',
    '.toc', '.settings', '.long-jump', '.reader-bookmarks', '.chapter-find-popover', '.text-copy-popover']) {
    const target = selector.startsWith('.') ? element('div', [selector.slice(1)], f.frame) : element(selector, [], f.frame);
    f.swipe(-100, 0, target);
    assert.equal(f.click(310, 300, target).handled, false, selector);
  }
  const editable = element('div', [], f.frame);
  editable.isContentEditable = true;
  f.swipe(-100, 0, editable);
  assert.equal(f.click(310, 300, editable).handled, false);
  assert.deepEqual(f.turns, []);
  f.tap(310, 300, f.box);
  f.advance(300);
  assert.deepEqual(f.turns, [1]);
  f.body.classList.add('mobile-text-mode');
  f.input.sync();
  f.swipe(-100, 0, f.box);
  assert.equal(f.click(310, 300, f.box).handled, false, '选字气泡保留原复制入口');
  assert.equal(f.click(310, 300).handled, true, '选字模式空白画布也不能退回旧翻页');
  f.select('选中的台词');
  f.body.classList.remove('mobile-text-mode');
  f.tap(310);
  f.advance(300);
  assert.deepEqual(f.turns, [1], '活动选区本身也阻止导航');
});

test('手机输入：手势期间打开浮层、原生缩放或切换接管都取消操作且不会留下残余', () => {
  for (const alter of [
    (f) => f.blocked(true),
    (f) => { f.win.visualViewport.scale = 2; },
    (f) => f.active(false),
  ]) {
    const f = fixture();
    f.touch('touchstart', [f.finger(180, 300)]);
    alter(f);
    f.touch('touchend', [], [f.finger(80, 300)]);
    f.advance(300);
    assert.deepEqual(f.turns, []);
    f.blocked(false);
    f.active(true);
    f.win.visualViewport.scale = 1;
    f.input.sync();
    f.swipe(-100);
    assert.deepEqual(f.turns, [1]);
  }
});

test('手机输入：待确认轻点不能越过页码、模式、方向、适配、选字及浮层状态变化', () => {
  for (const alter of [
    (f) => { f.state.page++; },
    (f) => { f.state.mode = 'long'; },
    (f) => { f.state.dir = 'rtl'; },
    (f) => { f.state.fit = 'width'; },
    (f) => f.body.classList.add('mobile-text-mode'),
    (f) => f.blocked(true),
    (f) => f.select('台词'),
    (f) => f.active(false),
    (f) => { f.frame.isConnected = false; },
  ]) {
    const f = fixture();
    f.tap(310);
    alter(f);
    f.advance(300);
    assert.deepEqual(f.turns, [], '延迟回调执行时重新检查实时状态');
  }
  const f = fixture();
  f.tap(310);
  f.blocked(true);
  f.input.sync();
  f.blocked(false);
  f.input.sync();
  f.advance(300);
  assert.deepEqual(f.turns, [], '面板即使在延迟期内又关闭也不能复活旧轻点');
  f.tap(310);
  f.advance(300);
  assert.deepEqual(f.turns, [1]);
});

test('手机输入：生命周期和布局变化清除待确认动作、缩放及拖动状态', () => {
  for (const reset of [(f) => f.input.reset(), (f) => f.notify('pagehide'), (f) => f.notify('resize')]) {
    const f = fixture();
    f.zoom();
    f.touch('touchstart', [f.finger(180, 300)]);
    reset(f);
    f.touch('touchend', [], [f.finger(80, 300)]);
    f.advance(300);
    assert.equal(f.frame.classList.contains('reader-zoomed'), false);
    assert.deepEqual(f.pan(), ['', '']);
    assert.deepEqual(f.turns, []);
    f.tap(310);
    reset(f);
    f.advance(300);
    assert.deepEqual(f.turns, []);
    f.swipe(-100);
    assert.deepEqual(f.turns, [1]);
  }
});

test('手机输入：长按、无坐标 click 和非活动阅读器不产生隐藏导航', () => {
  const f = fixture();
  f.touch('touchstart', [f.finger(310, 300)]);
  f.advance(500);
  f.touch('touchend', [], [f.finger(310, 300)]);
  f.advance(300);
  assert.deepEqual(f.turns, []);
  assert.equal(f.input.handleClick({ target: f.image }), true);
  f.advance(300);
  assert.deepEqual(f.turns, []);
  f.active(false);
  assert.equal(f.click(310, 300).handled, false);
  f.swipe(-100);
  f.advance(300);
  assert.deepEqual(f.turns, []);
});

test('手机输入：只切到后台而未 pagehide 时也取消待确认轻点和图内缩放', () => {
  const f = fixture();
  f.tap(310);
  f.doc.hidden = true;
  f.doc.fire('visibilitychange', { target: f.doc });
  f.advance(300);
  assert.deepEqual(f.turns, []);
  f.doc.hidden = false;
  f.doc.fire('visibilitychange', { target: f.doc });
  f.zoom();
  assert.equal(f.frame.classList.contains('reader-zoomed'), true);
  f.doc.hidden = true;
  f.doc.fire('visibilitychange', { target: f.doc });
  assert.equal(f.frame.classList.contains('reader-zoomed'), false);
  f.doc.hidden = false;
  f.swipe(-100);
  assert.deepEqual(f.turns, [1]);
});

test('手机输入：选字气泡上的多指或取消兼容 click 不开复制，新一轮主动点击仍交给复制', () => {
  for (const cancel of [
    (f) => f.touch('touchcancel', [], [], f.box),
    (f) => {
      f.touch('touchstart', [f.finger(180, 300), f.finger(10, 10, 2)], [], f.body);
      f.touch('touchend', [], [f.finger(180, 300), f.finger(10, 10, 2)], f.box);
    },
  ]) {
    const f = fixture();
    f.body.classList.add('mobile-text-mode');
    f.input.sync();
    f.touch('touchstart', [f.finger(180, 300)], [], f.box);
    cancel(f);
    assert.equal(f.click(180, 300, f.box).handled, true, '取消序列不能穿透旧气泡复制');
    f.win.visualViewport.scale = 2;
    assert.equal(f.tap(180, 300, f.box).handled, false, '主动单指点气泡保留放大后的复制');
    assert.deepEqual(f.turns, []);
  }
});
