// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Pagehaven · 页间 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createLongRestoration } from '../src/lib/reader/restoration.js';

function fixture({ readyState = 'complete', onPrepare, onPosition, onCommit } = {}) {
  const frames = new Map(), callbacks = [], log = [];
  let ready, next = 0;
  const win = {
    innerWidth: 390,
    requestAnimationFrame(fn) { frames.set(++next, fn); callbacks.push(fn); return next; },
    cancelAnimationFrame(id) { frames.delete(id); },
  };
  const doc = {
    readyState,
    addEventListener(_name, fn) { ready = fn; },
    removeEventListener(_name, fn) { if (ready === fn) ready = null; },
  };
  const controller = createLongRestoration({
    doc, win,
    prepare(target) { log.push(['prepare', target.n]); onPrepare?.(controller, target); },
    position(target, isCurrent) {
      log.push(['position', target.n]);
      onPosition?.(controller, target);
      return isCurrent() ? { offset: target.n * 100 } : null;
    },
    commit(target, pos) { log.push(['commit', target.n, pos.offset]); onCommit?.(controller, target); },
    settle() { log.push(['settle']); },
  });
  return {
    controller, win, doc, frames, callbacks, log,
    ready: () => ready,
    complete() { doc.readyState = 'complete'; const fn = ready; ready = null; fn?.(); },
    frame() { const pending = [...frames.values()]; frames.clear(); pending.forEach((fn) => fn()); },
  };
}

test('恢复事务：旧 DOMContentLoaded 和已入队的旧动画帧即使迟到也失效', () => {
  const f = fixture({ readyState: 'loading' });
  f.controller.start({ n: 4 });
  const staleReady = f.ready();
  f.controller.start({ n: 2 });
  staleReady();
  assert.equal(f.frames.size, 0);
  f.complete();
  const staleFrame = f.callbacks.at(-1);
  f.controller.start({ n: 3 });
  staleFrame();
  f.frame();
  assert.deepEqual(f.log, [['prepare', 4], ['prepare', 2], ['prepare', 3], ['position', 3], ['commit', 3, 300]]);
  assert.equal(f.controller.isActive(), true);
  f.frame();
  assert.deepEqual(f.log.at(-1), ['settle']);
  assert.equal(f.controller.isActive(), false);
});

test('恢复事务：仅完整定位后可采样，重新定位的同步回调不能沿用旧完成标记', () => {
  const f = fixture({ onPosition(controller) { assert.equal(controller.isPositioned(), false); } });
  assert.equal(f.controller.isPositioned(), false);
  f.controller.start({ n: 2 });
  assert.equal(f.controller.isPositioned(), false);
  f.frame();
  assert.equal(f.controller.isPositioned(), true);
  f.win.innerWidth = 844;
  assert.equal(f.controller.isPositioned(), false);
  f.frame(); // 宽度变化排入下一次定位。
  f.win.innerWidth = 390; // 再次定位时宽度恰好回到旧值，回调中仍须视为未定位。
  f.frame();
  assert.equal(f.controller.isPositioned(), true);
  f.frame();
  assert.equal(f.controller.isPositioned(), false);
});

test('恢复事务：prepare、position 或 commit 重入均不会继续调度旧事务', () => {
  for (const boundary of ['onPrepare', 'onPosition', 'onCommit']) {
    const f = fixture({ [boundary]: (controller, target) => { if (target.n === 4) controller.start({ n: 2 }); } });
    f.controller.start({ n: 4 });
    f.frame();
    f.frame();
    f.frame();
    assert.equal(f.controller.isActive(), false);
    assert.deepEqual(f.log.filter(([event]) => event === 'commit').map((entry) => entry[1]),
      boundary === 'onCommit' ? [4, 2] : [2]);
    assert.equal(f.log.filter(([event]) => event === 'settle').length, 1);
  }
});

test('恢复事务：定位首帧提交、转屏重新定位、退出取消且保留未完成目标', () => {
  const f = fixture();
  const target = { n: 2, b: 35, longOffset: 5280 };
  f.controller.start(target);
  f.frame();
  assert.deepEqual(f.log.at(-1), ['commit', 2, 200]);
  f.win.innerWidth = 844;
  f.frame(); // 转屏后重新调度，而非立即稳定。
  assert.equal(f.controller.isActive(), true);
  assert.deepEqual(f.controller.interrupt(), { target, positioned: false });
  f.callbacks.at(-1)(); // 已取消的旧帧不能提交。
  assert.equal(f.log.filter(([event]) => event === 'commit').length, 1);
  f.controller.start(target);
  f.frame();
  assert.deepEqual(f.controller.interrupt(), { target, positioned: true });
  f.callbacks.at(-1)(); // 已定位的稳定帧也已取消。
  assert.equal(f.log.filter(([event]) => event === 'settle').length, 0);
  assert.equal(f.controller.isActive(), false);
});
