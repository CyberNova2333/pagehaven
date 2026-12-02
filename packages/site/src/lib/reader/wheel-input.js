// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Pagehaven · 页间 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).

// 滚轮没有可靠的设备/惯性标记：以短暂静默区分动作，不用大 delta 猜鼠标型号。
const INTENT_DISTANCE = 32;
const IDLE_GAP = 120;
const CONTROLS = 'a, button, input, textarea, select, summary, [role="button"], [role="slider"], [contenteditable]:not([contenteditable="false"])';

export function bindWheelNavigation(reader, {
  getMode, isEnhanced, go, canScrollPage, overlays, textCopy,
  doc = document, win = window,
}) {
  const stage = reader.querySelector('.reader-stage');
  if (!stage) return () => {};
  let lastTime = -Infinity, distance = 0, direction = 0;
  let consumed = false, nativeScroll = false, turning = false;

  // 状态/生命周期交接只废弃旧输入，不把已翻页的手势重新武装。
  function reset() {
    // 自身翻页同步发布不能把输入时间改成处理时间，正常分离的刻度仍要响应。
    if (turning) return;
    distance = 0;
    direction = 0;
    consumed = true;
    nativeScroll = false;
    lastTime = win.performance.now();
  }
  function leaveToNative() {
    distance = 0;
    consumed = true;
    nativeScroll = true;
  }
  function editing() {
    const active = doc.activeElement;
    return Boolean(active && (active.isContentEditable || active.matches?.('input, textarea, select')) && active.getClientRects().length);
  }

  reader.addEventListener('wheel', (event) => {
    // 用输入产生时间，不把主线程处理积压的间隔误当作手势已经停止。
    const time = event.timeStamp;
    if (!Number.isFinite(time) || time < 0) { leaveToNative(); return; }
    if (time - lastTime >= IDLE_GAP) {
      distance = 0;
      direction = 0;
      consumed = false;
      nativeScroll = false;
    }
    lastTime = Math.max(lastTime, time);
    // 先读单位；有些浏览器会据此决定随后返回的 delta 单位。
    const mode = event.deltaMode;
    const x = event.deltaX, y = event.deltaY;
    const target = event.target;
    if (event.defaultPrevented || !event.cancelable || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey || event.buttons ||
      !Number.isFinite(x) || !Number.isFinite(y) || ![0, 1, 2].includes(mode) || !y || Math.abs(x) >= Math.abs(y) ||
      doc.hidden || getMode() === 'long' || isEnhanced() || reader.galleryMobileInput?.isActive() ||
      doc.body?.classList.contains('reader-mobile') || (win.visualViewport?.scale ?? 1) > 1 ||
      target?.closest?.('.reader-stage') !== stage || target.closest(CONTROLS) || target.isContentEditable ||
      overlays.hasBlockingOverlay() || textCopy.isOpen() || editing() || win.getSelection()?.isCollapsed === false) {
      leaveToNative();
      return;
    }
    // 图内或控件已消费的动作，即使中途滚到底/移回画布也不接管尾流。
    if (nativeScroll) return;
    if (consumed) { event.preventDefault(); return; }
    const nextDirection = Math.sign(y);
    if (canScrollPage(nextDirection)) { leaveToNative(); return; }
    event.preventDefault();
    if (nextDirection !== direction) distance = 0;
    direction = nextDirection;
    const unit = mode === 1 ? 40 : mode === 2 ? win.innerHeight : 1;
    distance += Math.min(INTENT_DISTANCE, Math.abs(y) * unit);
    if (distance < INTENT_DISTANCE) return;
    // 不保留多余位移、不循环、不定时补翻；双页步长和进度仍由控制器决定。
    consumed = true;
    distance = 0;
    turning = true;
    try { go(direction); } finally { turning = false; }
  }, { passive: false });

  doc.addEventListener('pointerdown', reset, { capture: true, passive: true });
  doc.addEventListener('keydown', reset, { capture: true });
  doc.addEventListener('fullscreenchange', reset);
  doc.addEventListener('visibilitychange', () => { if (doc.hidden) reset(); });
  win.addEventListener('blur', reset);
  win.addEventListener('resize', reset);
  win.visualViewport?.addEventListener('resize', reset);
  return reset;
}
