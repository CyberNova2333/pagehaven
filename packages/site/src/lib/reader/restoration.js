// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Pagehaven · 页间 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
// 长图恢复事务只负责调度和身份检查；页面状态、布局与提交仍由运行时提供。
export function createLongRestoration({ prepare, position, commit, settle, doc = document, win = window }) {
  let current = null;

  function cancel() {
    const tx = current;
    current = null; // 先令所有已经进入事件队列的回调失效。
    if (!tx) return;
    if (tx.frame) win.cancelAnimationFrame(tx.frame);
    if (tx.ready) doc.removeEventListener('DOMContentLoaded', tx.ready);
  }

  function start(target) {
    cancel();
    const tx = { target, frame: 0, ready: null, positionedWidth: null };
    current = tx;
    const isCurrent = () => current === tx;
    function schedule() {
      if (!isCurrent()) return;
      tx.ready = null;
      tx.frame = win.requestAnimationFrame(() => {
        if (!isCurrent()) return;
        tx.frame = 0;
        const width = win.innerWidth;
        tx.positionedWidth = null; // position 内的同步订阅仍处于未完成定位的边界。
        const actual = position(target, isCurrent);
        // DOM 呈现会通知订阅者；订阅者可同步切换模式或请求另一页。
        if (!isCurrent()) return;
        tx.positionedWidth = width;
        commit(target, actual);
        if (!isCurrent()) return;
        // 真实位置已在首帧提交；第二帧只稳定程序触发的滚动与转屏。
        tx.frame = win.requestAnimationFrame(() => {
          if (!isCurrent()) return;
          tx.frame = 0;
          if (width !== win.innerWidth) { schedule(); return; }
          current = null;
          settle();
        });
      });
    }

    prepare(target);
    if (!isCurrent()) return;
    if (doc.readyState === 'loading') {
      tx.ready = schedule;
      doc.addEventListener('DOMContentLoaded', schedule, { once: true });
    } else schedule();
  }

  function isPositioned() {
    return current !== null && current.positionedWidth === win.innerWidth;
  }

  function interrupt() {
    if (!current) return null;
    const state = { target: current.target, positioned: isPositioned() };
    cancel();
    return state;
  }

  return { start, cancel, interrupt, isPositioned, isActive: () => current !== null };
}
