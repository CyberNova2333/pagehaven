// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Pagehaven · 页间 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).

const MOBILE_QUERY = '(max-width: 64rem) and (pointer: coarse), (max-width: 64rem) and (hover: none)';

// 小屏与触摸能力同时匹配时才加载手机界面，失败时原阅读器仍可使用。
export function installMobileReader(reader) {
  if (!reader || reader.dataset.mobileReader !== '1' || reader.galleryMobileLoader) return;
  const win = reader.ownerDocument.defaultView;
  if (!win?.matchMedia || !reader.galleryReader) return;
  const media = win.matchMedia(MOBILE_QUERY);
  let pending = null, module = null, suspended = false, mounted = false;
  reader.galleryMobileLoader = true;
  async function load() {
    if (suspended || mounted || !media.matches) return;
    if (!module) {
      pending ||= import('./mobile-controls.js').catch(() => null);
      module = await pending;
      pending = null;
    }
    if (!module || suspended || mounted || !media.matches) return;
    module.mountMobileControls(reader, media);
    mounted = true;
  }
  media.addEventListener('change', load);
  win.addEventListener('pagehide', () => { suspended = true; });
  win.addEventListener('pageshow', () => { suspended = false; load(); });
  load();
}
