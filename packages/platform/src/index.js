// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Pagehaven · 页间 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
// @gallery/platform —— 平台绑定层（CLAUDE.md 铁律 2）。
//
// 这里只有纯函数：配置 schema、部署目标与平台配置生成器。真正碰文件系统、跑部署命令的
// 在 scripts/（构建期，允许 Node）。保持纯函数是为了两件事：能直接单测；以及
// 任何平台的生成物都能从同一份 site.config.yaml 复现——切平台就是换一个生成器。
export { SiteConfigSchema, parseSiteConfig } from './site-config.js';
export { renderCloudflareHeaders } from './generators/headers.js';
export { renderCloudflareRedirects } from './generators/redirects.js';
export { buildEdgeoneConfig, renderEdgeoneConfig, EDGEONE_MAX_HEADERS, EDGEONE_MAX_REDIRECTS } from './generators/edgeone.js';
export { DEPLOY_TARGETS, DEFAULT_RELEASE_TARGETS, TARGET_CAPABILITIES } from './targets.js';
export { renderWorkersDeployConfig, renderEsaDeployConfig } from './generators/deploy.js';
export { createRagWorkerHandler } from './workers/rag-worker.js';
export { isDeploymentName } from './deploy-name.js';

/** 允许放进 dist 的平台响应配置。部署控制模板不得放进静态资源目录。 */
export const GENERATED_FILES = ['_headers', '_redirects', 'edgeone.json'];
export const DEPLOY_CONFIG_FILES = ['wrangler.jsonc', 'esa.jsonc'];

/**
 * @param {import('./site-config.js').SiteConfig} config
 * @param {{directory?: string}} [options] 独立构建的静态产物目录，相对于模板。
 * @returns {Promise<Record<string, string>>}
 */
export async function generateAll(config, { directory } = {}) {
  const { renderCloudflareHeaders } = await import('./generators/headers.js');
  const { renderCloudflareRedirects } = await import('./generators/redirects.js');
  const { renderEdgeoneConfig } = await import('./generators/edgeone.js');
  const { renderWorkersDeployConfig, renderEsaDeployConfig } = await import('./generators/deploy.js');
  return {
    _headers: renderCloudflareHeaders(config),
    _redirects: renderCloudflareRedirects(config),
    'edgeone.json': renderEdgeoneConfig(config),
    'wrangler.jsonc': renderWorkersDeployConfig(config, { directory }),
    'esa.jsonc': renderEsaDeployConfig(config, { directory }),
  };
}
