// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Pagehaven · 页间 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
import { animate, createScope, stagger, utils } from "animejs";

// 只增强目录和标题；漫画坐标、文字层和分页插件不参与动画。
export function mountPageMotion() {
  let motion;
  let activeTargets = [];
  let clearFrame = 0;

  const clearFlags = () => {
    if (clearFrame) {
      cancelAnimationFrame(clearFrame);
      clearFrame = 0;
    }
    for (const el of activeTargets) el.removeAttribute("data-page-motion-animating");
    activeTargets = [];
  };

  const reveal = () => {
    clearFlags();
    motion?.revert();
    motion = createScope({
      mediaQueries: { reduced: "(prefers-reduced-motion: reduce)" },
    }).add((self) => {
      if (!self || self.matches["reduced"]) return;
      const targets = Array.from(
        document.querySelectorAll(
          "main > h1, main > p.eyebrow, .hero-body, .series-grid > li",
        ),
      ).slice(0, 16);
      if (targets.length) {
        // 动画期间禁用目标上的 CSS transition，避免卡片 hover 的 transform 过渡与逐帧动画互相拉扯；
        // 且绝不在 animate() 前手动写入 opacity/transform 内联样式，以免 cleanInlineStyles/revert 还原成透明。
        activeTargets = targets;
        for (const el of targets) el.setAttribute("data-page-motion-animating", "");
        animate(targets, {
          opacity: [0, 1],
          y: [12, 0],
          duration: 1100,
          delay: stagger(90),
          ease: "out(2)",
          onComplete: (anim) => {
            utils.cleanInlineStyles(anim);
            clearFrame = requestAnimationFrame(clearFlags);
          },
        });
      }
    });
  };
  reveal();
  window.addEventListener("pagehide", () => {
    clearFlags();
    motion?.revert();
  });
  window.addEventListener("pageshow", (event) => {
    if (event.persisted) reveal();
  });
}
