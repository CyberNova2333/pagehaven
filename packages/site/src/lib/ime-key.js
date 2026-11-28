// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Pagehaven · 页间 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).

// 部分输入法在候选确认或取消时只保留兼容键码 229。
export function isImeKey(event) {
  return event.isComposing || event.keyCode === 229;
}
