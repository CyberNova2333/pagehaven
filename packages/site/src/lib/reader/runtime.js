// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Pagehaven · 页间 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
import { createReaderController } from './controller.js';
import { createReaderPresentation } from './presentation.js';
import { createImagePriority } from './image-priority.js';
import { createSettingsControls } from './settings.js';
import { createTextCopy } from './text-copy.js';
import { createReaderOverlays } from './overlays.js';
import { bindNavigationControls, bindStageNavigation, bindFullscreenButton, bindReaderInput } from './input.js';
import { createReaderProgress } from './progress.js';
import { bindWheelNavigation } from './wheel-input.js';

// 同步组合根：只查找 DOM、组装模块、挂载桥接和注册事件。
export function mountReader() {
  const reader = document.getElementById('reader');
  if (!reader) return;
  const pages = Array.from(reader.querySelectorAll('.page'));
  if (!pages.length) return;
  const view = createReaderPresentation(reader, pages);
  const images = createImagePriority(reader, pages);
  const progress = createReaderProgress(reader.dataset);
  const settingsControls = createSettingsControls(reader);
  const textCopy = createTextCopy(reader);
  const overlays = createReaderOverlays(reader, {
    getSettings: () => controller.getState(), isEnhanced: () => controller.isEnhanced(), textCopy,
  });
  const controller = createReaderController({ dataset: reader.dataset, total: pages.length, view, images, progress, settingsControls, overlays, textCopy });
  reader.galleryReader = controller.bridge;
  reader.classList.add('js');
  controller.start();

  bindNavigationControls(pages.length, controller);
  overlays.bindFindControls();
  textCopy.bind();
  bindStageNavigation(controller.goPhysical);
  settingsControls.bindModeButtons({ getFit: () => controller.getState().fit, setMode: controller.setMode, setFit: controller.setFit });
  overlays.bindPanelControls();
  bindFullscreenButton();
  settingsControls.bindPreferenceInputs(controller);
  window.addEventListener('hashchange', () => controller.applyHash(true));
  window.addEventListener('scroll', controller.onScroll, { passive: true });
  window.addEventListener('resize', () => { overlays.syncHudMetrics(); controller.onScroll(); });
  document.addEventListener('fullscreenchange', overlays.syncImmersiveState);
  overlays.bindHud();
  document.addEventListener('visibilitychange', () => { if (document.hidden) controller.checkpointLongPage(); });
  const resetInput = bindReaderInput(reader, {
    getMode: () => controller.getState().mode, isEnhanced: controller.isEnhanced,
    go: controller.go, goPhysical: controller.goPhysical, overlays, textCopy,
  });
  const resetWheel = bindWheelNavigation(reader, {
    getMode: () => controller.getState().mode, isEnhanced: controller.isEnhanced, go: controller.go,
    canScrollPage: (delta) => !overlays.isImmersiveViewport() && view.canScrollPage(delta), overlays, textCopy,
  });
  controller.bridge.subscribe(resetWheel);
  window.addEventListener('pagehide', (event) => { controller.suspend(event.persisted); resetInput(); resetWheel(); });
  window.addEventListener('pageshow', (event) => controller.resume(event.persisted));
}
