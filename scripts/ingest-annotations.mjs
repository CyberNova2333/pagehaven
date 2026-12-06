#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Pagehaven · 页间 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
// 可选画面理解标注入口：默认只产出待校对草稿（JSON + 离线 HTML），只有 --accept-reviewed 才写 data/annotations。
import { ingestAnnotations, parseAnnotationArgs, requireAnnotationChapters } from './lib/annotations.mjs';
import { loadSiteConfig } from './lib/config.mjs';
import { DATA_DIR, OUT_DIR } from './lib/paths.mjs';
import { fail, note, ok, step, warn } from './lib/log.mjs';

step('ingest:annotations');
try {
  const options = parseAnnotationArgs(process.argv.slice(2));
  if (options.help) {
    console.log(`页间 · 可选画面理解标注（人工校对门禁）

用法：
  CHAPTERS=series/vol01/c001 pnpm run ingest:annotations
  CHAPTERS=series/vol01/c001 pnpm run ingest:annotations -- --with-images
  CHAPTERS=series/vol01/c001 VLM_ENDPOINT=... VLM_MODEL=... VLM_API_KEY=... pnpm run ingest:annotations -- --vlm
  CHAPTERS=series/vol01/c001 pnpm run ingest:annotations -- --accept-reviewed

可选参数：
  --with-images       拉取并校验页面 WebP（支持 IMAGES_DIR 本地目录或配置的 CDN）供离线 HTML 对照
  --vlm               基于 OpenAI-Compatible Vision 模型预填每页草稿（仍必须人工校对）
  --accept-reviewed   从 data/raw/annotations/<series>/<issue>/<chapter>.json 校验并导入（需 reviewed: true）
  --help              显示帮助`);
    process.exit(0);
  }

  const chapters = requireAnnotationChapters(process.env.CHAPTERS);
  const result = await ingestAnnotations({
    dataDir: DATA_DIR,
    outDir: OUT_DIR,
    chapters,
    config: await loadSiteConfig(),
    acceptReviewed: options.acceptReviewed,
    withImages: options.withImages,
    useVlm: options.useVlm,
    imagesDir: process.env.IMAGES_DIR || null,
    vlm: options.useVlm
      ? {
          endpoint: process.env.VLM_ENDPOINT || '',
          model: process.env.VLM_MODEL || '',
          apiKey: process.env.VLM_API_KEY || '',
        }
      : null,
  });

  for (const message of result.warnings) warn(message);
  for (const key of result.skipped) note(`${key}：已有正式画面标注，跳过`);
  for (const key of result.drafts) ok(`${key}：已生成待校对画面标注 JSON 与 HTML`);
  for (const key of result.accepted) ok(`${key}：已导入已校对画面标注`);
  for (const message of result.errors) fail(message);
  note(`待校对草稿 ${result.drafts.length} 话，导入 ${result.accepted.length} 话，跳过 ${result.skipped.length} 话`);
  if (!options.acceptReviewed) {
    note('画面标注草稿尚未纳入检索。请校对并设置 reviewed: true 后放入 data/raw/annotations，再显式 --accept-reviewed 导入。');
  }
  if (result.errors.length) process.exitCode = 1;
} catch (error) {
  fail(error.message);
  process.exitCode = 1;
}
