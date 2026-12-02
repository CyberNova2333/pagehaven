// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Pagehaven · 页间 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createReaderController } from '../src/lib/reader/controller.js';
import { createReaderProgress } from '../src/lib/reader/progress.js';
import { imagePosition, readingMarker, findLongPage, bubbleVisible } from '../src/lib/reader/long-layout.js';

// 布局输入独立于控制器：隐藏页头、改变图片宽度和页间距会同时改变实际几何。
// DOM/CSS 的真实变化另由移动浏览器回归覆盖；这里控制恢复帧和生命周期的精确交错。
function fixture({ mode = 'long', hash = '#p2', savedPage = 2, savedOffset = 3000, failedImage = false } = {}) {
  const total = 6, frames = new Map(), writes = [], preferenceWrites = [];
  const desktop = { top: 282, header: 112, height: 2548, gap: 16, name: 'desktop' };
  const mobile = { top: 0, header: 0, height: 2925, gap: 0, name: 'mobile' };
  let layout = { ...desktop }, id = 0, pendingScroll = false, highlighted = null, presented = null, reads = 0;
  let stored = { n: savedPage, url: '/sample/v/c/', longOffset: savedOffset };
  let tabSnapshot = null;
  const location = { hash, search: '?resume' };
  const history = {
    state: null,
    replaceState(state, _title, url) {
      this.state = state;
      if (url !== undefined) {
        location.hash = url.includes('#') ? url.slice(url.indexOf('#')) : '';
        if (!url.startsWith('#')) location.search = '';
      }
    },
  };
  const win = {
    innerWidth: 390, innerHeight: 844, scrollY: 0, visualViewport: { scale: 1 },
    performance: { getEntriesByType: () => [{ type: 'reload' }] },
    requestAnimationFrame(callback) { frames.set(++id, callback); return id; },
    cancelAnimationFrame(frame) { frames.delete(frame); },
    scrollBy({ top }) { scrollTo(win.scrollY + top); },
  };
  const top = (n) => layout.top + (n - 1) * (layout.height + layout.gap);
  const rect = (n) => {
    const feedback = failedImage ? (layout.name === 'desktop' ? 60 : 50) : 0;
    return { top: top(n) + feedback - win.scrollY, height: layout.height };
  };
  const position = (n = controller.getState().page) => imagePosition(rect(n), layout.header, win.innerHeight);
  function scrollTo(y) {
    win.scrollY = Math.max(0, Math.min(y, top(total) + layout.height + 844 - win.innerHeight));
    pendingScroll = true;
  }
  function bubbleRect() {
    if (!highlighted) return { top: -100, bottom: -80 };
    const y = top(highlighted.n) + layout.height / 2 - win.scrollY;
    return { top: y, bottom: y + 20 };
  }
  function centerBubble() {
    if (highlighted) scrollTo(top(highlighted.n) + layout.height / 2 + 10 - win.innerHeight / 2);
  }
  const view = {
    renderStage() {}, renderProgress() {}, resumeTip() {},
    renderPage(n, first, count) { presented = { n, first, count }; },
    setPageNumber() {},
    highlight(n, b, center = true) {
      highlighted = b === null ? null : { n, b };
      if (center) centerBubble();
      return highlighted ? 'p' + n + 'b' + b : null;
    },
    hasBubble: () => true,
    bubbleInView: () => Boolean(highlighted) && bubbleVisible(bubbleRect(), 0, win.innerHeight, layout.header),
    centerHighlight: centerBubble,
    longImagePosition: position,
    atPageStart: (n) => Math.abs(top(n) - win.scrollY - layout.header) <= 1,
    currentLongPage: () => findLongPage(total, (i) => top(i + 1) - win.scrollY,
      readingMarker(win.innerHeight, layout.header), () => false),
    scrollToPage(n) { scrollTo(top(n) - layout.header); },
    revealPageStart() {},
  };
  // 使用真实进度去重和标签快照，区分同步校准与重复写入阅读记录。
  const progress = createReaderProgress({ key: 'sample/v/c', url: '/sample/v/c/' }, {
    readLocal: () => JSON.stringify(stored),
    writeLocal(_key, value) {
      stored = JSON.parse(value);
      const pos = position(stored.n);
      writes.push({ ...stored, layout: layout.name, actualOffset: pos.offset / pos.height });
    },
    readTab: () => tabSnapshot,
    writeTab(_key, value) { tabSnapshot = value; },
    browserHistory: history, now: () => 1000, visitId: () => 'layout-visit',
  });
  const readProgress = progress.read;
  progress.read = (useTabPosition) => { reads++; return readProgress(useTabPosition); };
  const controller = createReaderController({
    dataset: { key: 'sample/v/c', url: '/sample/v/c/' }, total, view, progress, win,
    doc: { readyState: 'complete' }, browserHistory: history, browserLocation: location,
    images: { sync() {}, suspend() {}, resume() {} },
    settingsControls: { render() {}, renderBrightness() {} },
    overlays: { syncImmersiveState() {}, hideForPageExit() {}, restoreAfterPageShow() {}, closeAll() {}, hasBlockingOverlay: () => false },
    textCopy: { hide() {} },
    readSettings: () => JSON.stringify({ mode, dir: 'ltr', fit: 'screen' }),
    writeSettings: (value) => preferenceWrites.push(value),
  });
  function step() {
    if (pendingScroll) { pendingScroll = false; controller.onScroll(); }
    const batch = [...frames.values()];
    frames.clear();
    for (const callback of batch) callback();
  }
  function flush() {
    for (let count = 0; frames.size || pendingScroll; count++) {
      assert.ok(count < 20, '布局恢复必须在有限帧内收敛');
      step();
    }
  }
  function changeLayout(name, compact = true) {
    controller.bridge.updateLayout(() => { layout = { ...(name === 'mobile' ? mobile : desktop) }; }, compact);
  }
  controller.start();
  return {
    controller, location, frames, writes, preferenceWrites, win, step, flush, changeLayout, position,
    ratio: () => position().offset / position().height,
    readCount: () => reads, stored: () => stored, presented: () => presented,
    tabPosition: () => JSON.parse(tabSnapshot),
    historyState: () => history.state,
    bubbleRect, bubbleVisible: view.bubbleInView,
    scrollToRatio(n, ratio) { scrollTo(top(n) - layout.header + layout.height * ratio); },
  };
}

const close = (actual, expected, message) => assert.ok(Math.abs(actual - expected) < 0.000001, message + ': ' + actual);

test('手机布局：长图恢复完成后延迟接管及退出保持图内位置，不重读旧进度或改写偏好', () => {
  const f = fixture();
  f.flush();
  close(f.ratio(), 0.3, '初始续读位置');
  const reads = f.readCount(), count = f.writes.length;
  for (const layout of ['mobile', 'desktop', 'mobile']) {
    f.changeLayout(layout);
    f.flush();
    assert.equal(f.controller.getState().page, 2);
    assert.equal(f.location.hash, '#p2');
    close(f.ratio(), 0.3, '界面变化后的图内位置');
  }
  assert.equal(f.writes.length, count, '纯几何转换不假冒一次阅读导航');
  assert.equal(f.readCount(), reads, '不通过旧存储重新决定位置');
  assert.deepEqual(f.preferenceWrites, []);
  f.controller.checkpointLongPage();
  assert.equal(f.stored().longOffset, 3000);
});

test('手机布局：已贴顶的长图遇到不同高度的失败提示，切换后仍从页首开始', () => {
  const f = fixture({ savedOffset: 0, failedImage: true });
  f.flush();
  close(f.position().offset, -60, '普通界面的失败提示在图片上方');
  f.changeLayout('mobile');
  f.flush();
  close(f.position().offset, -50, '手机提示变矮后页首仍贴顶');
  f.changeLayout('desktop', false);
  f.flush();
  close(f.position().offset, -60, '返回普通界面也保持页首');
  assert.equal(f.controller.getState().page, 2);
  assert.equal(f.location.hash, '#p2');
});

test('手机布局：滚入失败提示后保持图片与可见顶的距离', () => {
  const f = fixture({ savedOffset: 0, failedImage: true });
  f.flush();
  f.win.scrollBy({ top: 20 });
  close(f.position().offset, -40, '读者已滚过提示的前 20px');
  f.changeLayout('mobile');
  f.flush();
  close(f.position().offset, -40, '交接后仍能看到图前的 40px');
});

test('手机布局：零滚动时区分第一页页码链接与无锚点章节开头', () => {
  for (const hash of ['#p1', '']) {
    const f = fixture({ hash, savedPage: 1, savedOffset: 0, failedImage: true });
    f.flush();
    f.changeLayout('mobile');
    f.flush();
    assert.equal(f.win.scrollY, 0, '手机第一页与文档顶重合');
    f.changeLayout('desktop', false);
    f.flush();
    if (hash) close(f.position().offset, -60, '页码链接回到普通界面时仍与顶栏对齐');
    else assert.equal(f.win.scrollY, 0, '无锚点时回到普通界面的文档顶');
    assert.equal(f.location.hash, hash);
  }
});

for (const firstFrameDone of [false, true]) {
  test('手机布局：' + (firstFrameDone ? '恢复首二帧之间' : '恢复首帧之前') + '接管重排原目标，迟到旧帧不能提交错误测量', () => {
    const f = fixture();
    if (firstFrameDone) f.step();
    const stale = [...f.frames.values()];
    const before = f.writes.length;
    f.changeLayout('mobile');
    for (const callback of stale) callback();
    assert.equal(f.writes.length, before, '已取消的旧回调不能再写进度');
    f.flush();
    assert.equal(f.controller.getState().page, 2);
    close(f.ratio(), 0.3, '新布局按原恢复目标定位');
    assert.equal(f.stored().longOffset, 3000);
    assert.ok(f.writes.slice(before).every((entry) =>
      entry.layout === 'mobile' && Math.abs(entry.actualOffset - 0.3) < 0.000001), '只提交新布局中的真实测量');
  });
}

for (const persisted of [false, true]) {
  test('长图首帧：定位后滚动并立即' + (persisted ? '进入页面缓存' : '离开') + '，不等稳定帧也保存眼前位置', () => {
    const f = fixture({ hash: '#p2b0' });
    f.step(); // 只执行定位首帧，第二帧仍在队列中。
    const stale = [...f.frames.values()];
    f.scrollToRatio(2, 0.82);
    f.controller.suspend(persisted);
    assert.equal(f.stored().n, 2);
    assert.equal(f.stored().longOffset, 8200);
    assert.deepEqual(f.tabPosition(), { n: 2, longOffset: 8200, visitId: 'layout-visit', bubble: 'p2b0' });
    assert.deepEqual(f.historyState().pagehavenBubble, f.tabPosition());
    const count = f.writes.length;
    for (const callback of stale) callback();
    assert.equal(f.writes.length, count, '迟到的稳定帧不能改回旧位置');
    f.controller.resume(persisted);
    f.flush();
    close(f.ratio(), 0.82, '缓存返回或挂起后保留实际位置');
    assert.equal(f.stored().longOffset, 8200);
  });
}

test('长图首帧：定位后的检查点保存新位置，布局交接不再重播旧气泡', () => {
  for (const action of ['checkpoint', 'layout']) {
    const f = fixture({ hash: '#p2b0' });
    f.step();
    f.scrollToRatio(2, 0.82);
    if (action === 'checkpoint') f.controller.checkpointLongPage();
    else f.changeLayout('mobile');
    assert.equal(f.stored().longOffset, 8200, action + ' 应在同一调用内提交实际位置');
    f.flush();
    close(f.ratio(), 0.82, action + ' 稳定后仍停留在新位置');
    assert.equal(f.bubbleVisible(), false);
    assert.equal(f.location.hash, '#p2b0');
  }
});

test('长图首帧：读者已滚到另一页时切换分页模式，使用眼前页而非恢复目标页', () => {
  const f = fixture({ hash: '#p2b0' });
  f.step();
  f.scrollToRatio(3, 0.42);
  f.controller.setMode('single');
  assert.equal(f.controller.getState().page, 3);
  assert.equal(f.controller.getState().mode, 'single');
  assert.equal(f.stored().n, 3);
  assert.equal(f.location.hash, '#p3');
  f.flush();
  assert.equal(f.controller.getState().page, 3);
});

test('长图首帧：尚未定位或宽度失配时不采样临时几何，缓存返回继续原恢复目标', () => {
  for (const widthChanged of [false, true]) {
    const f = fixture({ hash: '#p2b0' });
    if (widthChanged) { f.step(); f.win.innerWidth = 844; }
    const before = f.stored();
    f.scrollToRatio(3, 0.82);
    f.controller.checkpointLongPage();
    f.controller.suspend(true);
    assert.deepEqual(f.stored(), before, '未完成的定位不能保存临时画面');
    f.controller.resume(true);
    f.flush();
    assert.equal(f.controller.getState().page, 2);
    assert.equal(f.bubbleVisible(), true);
    assert.equal(f.location.hash, '#p2b0');
  }
});

test('手机布局：采样尚未派发 scroll 的真实位置，不能把读者带回此前已保存的位置', () => {
  const f = fixture();
  f.flush();
  f.scrollToRatio(3, 0.42);
  f.changeLayout('mobile');
  f.flush();
  assert.equal(f.controller.getState().page, 3);
  assert.equal(f.location.hash, '#p3');
  close(f.ratio(), 0.42, '布局变化之前的最新实际位置');
  f.controller.checkpointLongPage();
  assert.equal(f.stored().n, 3);
  assert.equal(f.stored().longOffset, 4200);
});

test('手机布局：可见台词保持居中，已离屏台词保留当前图内位置而不重新跳回', () => {
  for (const visible of [true, false]) {
    const f = fixture({ hash: '#p2b0' });
    f.flush();
    assert.equal(f.bubbleVisible(), true);
    if (!visible) {
      f.scrollToRatio(2, 0.82);
      f.controller.onScroll();
      f.flush();
      assert.equal(f.bubbleVisible(), false);
    }
    const ratio = f.ratio();
    f.changeLayout('mobile');
    f.flush();
    assert.equal(f.location.hash, '#p2b0');
    assert.equal(f.controller.getState().page, 2);
    if (visible) close((f.bubbleRect().top + f.bubbleRect().bottom) / 2, f.win.innerHeight / 2, '可见台词居中');
    else {
      close(f.ratio(), ratio, '离屏台词不覆盖新的阅读位置');
      assert.equal(f.bubbleVisible(), false);
    }
  }
});

test('手机布局：可见台词重新居中的同一帧同步续读偏移与标签快照', () => {
  const f = fixture({ hash: '#p2b0' });
  f.flush();
  const visitId = f.tabPosition().visitId;
  const observed = [];
  f.controller.bridge.subscribe(() => observed.push({ offset: f.stored().longOffset, tab: f.tabPosition().longOffset }));
  for (const layout of ['mobile', 'desktop']) {
    const before = f.stored().longOffset;
    f.changeLayout(layout);
    close((f.bubbleRect().top + f.bubbleRect().bottom) / 2, f.win.innerHeight / 2, '交接返回时台词已居中');
    const actual = Math.round(f.ratio() * 10000);
    assert.notEqual(actual, before, '居中台词在不同布局中的真实图内偏移不同');
    assert.equal(f.stored().longOffset, actual, '可见画面不能留下旧布局的续读偏移');
    assert.equal(f.stored().n, 2);
    assert.equal(f.tabPosition().longOffset, actual, '同一帧更新标签恢复快照');
    assert.equal(f.tabPosition().visitId, visitId, '几何转换仍属于同一次台词访问');
    assert.deepEqual(f.historyState().pagehavenBubble, { visitId }, '可见台词仍按台词链接恢复，不伪装为已离屏');
    assert.deepEqual(observed.at(-1), { offset: actual, tab: actual }, '通知订阅者之前已同步新位置');
    assert.equal(f.location.hash, '#p2b0');
    f.flush();
    assert.equal(f.stored().longOffset, actual, '迟到滚动不覆盖已提交的新位置');
  }
  assert.deepEqual(f.preferenceWrites, []);
});

test('手机布局：恢复重排之后立即进入 BFCache，返回仍完成同一图内目标', () => {
  const f = fixture();
  f.step();
  f.changeLayout('mobile');
  f.controller.suspend(true);
  const writes = f.writes.length;
  f.flush();
  assert.equal(f.writes.length, writes);
  f.controller.resume(true);
  f.flush();
  assert.equal(f.controller.getState().page, 2);
  close(f.ratio(), 0.3, '缓存返回恢复重排目标');
  assert.equal(f.stored().longOffset, 3000);
});

test('手机布局：窄屏双页降为单页再回宽屏，精确页与用户双页偏好互不覆盖', () => {
  const f = fixture({ mode: 'double', hash: '#p4' });
  f.flush();
  const writes = f.writes.length;
  f.changeLayout('mobile', true);
  assert.equal(f.controller.getState().mode, 'single');
  assert.equal(f.controller.getState().preferredMode, 'double');
  assert.deepEqual(f.presented(), { n: 4, first: 4, count: 1 });
  f.controller.bridge.setCompactLayout(false);
  assert.equal(f.controller.getState().mode, 'double');
  assert.deepEqual(f.presented(), { n: 4, first: 3, count: 2 });
  assert.equal(f.location.hash, '#p4');
  assert.equal(f.writes.length, writes);
  assert.deepEqual(f.preferenceWrites, []);
});
