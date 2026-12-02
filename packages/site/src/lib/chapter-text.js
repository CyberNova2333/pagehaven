// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Pagehaven · 页间 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
// 仅由章节页面的构建期 frontmatter 导入。全站分片的懒加载映射只建一次，
// 不放进每话都会执行的 frontmatter；正文仍在页面选择自己的分片后才读取。
export const chapterTextModules = import.meta.glob('/src/generated/text/**/*.json', { import: 'default' });
