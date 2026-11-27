// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Pagehaven · 页间 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
// 部署命令的拼装与 GitHub Pages 基线校验（纯函数）。
//
// deploy.mjs 只做三件事：读配置与环境、来这里换成「命令行或问题列表」、执行。凭据只从环境来
// （铁律 7），缺了就是配置错误——返回问题让脚本以非零退出，不能让 CLI 自己去交互式登录，
// 那在 CI 里只会挂住。命令行本身是文档约定（ARCHITECTURE §3 三平台矩阵），抽成纯函数是为了
// 能逐个参数单测，而不用真跑一次部署。
//
// ESA 和 Cloudflare 的部署 CLI 通过 pnpm dlx 启动。Makers 由工作区锁定的 SDK 按项目 ID 上传。
// GitHub Pages 校验静态基线后，由 deploy.mjs 直接推送 gh-pages。

import { DEPLOY_TARGETS, isDeploymentName } from '@gallery/platform';
import { isIP } from 'node:net';
import { edgeoneApiTarget } from './edgeone.mjs';
import { deploymentRoot } from './deploy-ready.mjs';

export const TARGETS = DEPLOY_TARGETS;
export const DEPLOY_ENVS = ['production', 'preview'];
export const WRANGLER_SPEC = 'wrangler@4';
// 此版本的官方 CLI 支持环境凭据和 --no-preview，防止预览访问令牌进入日志。
export const ESA_CLI_SPEC = 'esa-cli@1.0.13';
/** 没有这三个文件 GitHub Pages 就不完整：.nojekyll 防 _ 开头的路径被吞、404 页、首页。 */
export const GITHUB_BASELINE_FILES = ['.nojekyll', '404.html', 'index.html'];
/**
 * cloudflare 生产部署用的分支名。wrangler 只认「等于 Pages 项目的 production branch」为生产，所以项目的
 * production branch 必须是它（首次真实部署时验证：不是的话 CLI 照样退 0，只是发成了预览、URL 是 *.pages.dev）。
 */
export const CLOUDFLARE_PRODUCTION_BRANCH = 'main';
export const CLOUDFLARE_PREVIEW_BRANCH = 'preview';

const REQUIRED_ENV = {
  cloudflare: ['CLOUDFLARE_API_TOKEN', 'CLOUDFLARE_ACCOUNT_ID'],
  // EdgeOne 三件套：ID 是权威定位（部署前由 lib/edgeone.mjs 校验），同时核对项目名
  edgeone: ['EDGEONE_API_TOKEN', 'EDGEONE_PROJECT_ID', 'EDGEONE_PROJECT_NAME'],
  github: [],
  workers: ['CLOUDFLARE_API_TOKEN', 'CLOUDFLARE_ACCOUNT_ID', 'CLOUDFLARE_WORKER_NAME', 'WORKERS_DEPLOY_URL'],
  esa: ['ESA_ACCESS_KEY_ID', 'ESA_ACCESS_KEY_SECRET', 'ESA_PROJECT_NAME', 'ESA_DEPLOY_URL'],
};

/** 该目标必须有的环境变量（凭据）。 */
export function requiredEnv(target) {
  return [...(REQUIRED_ENV[target] ?? [])];
}

/**
 * @typedef {object} DeployCommand
 * @property {true} ok
 * @property {string[]} pnpmArgs   传给 pnpm 的参数（启动器区分脚本与原生程序）
 * @property {string} display     给日志看的命令行，凭据已打码
 * @property {Record<string, string>} env  执行时额外注入的环境变量
 * @property {string[]} unsetEnv  执行前要从继承的环境里删掉的变量：只经我们选定的通道交给 CLI，
 *   不让它顺手把 secrets 当别的东西再读一次
 */

/**
 * config + env → 部署命令行；缺凭据或目标不对 → 问题列表。
 * @param {{ target: string, config: import('@gallery/platform').SiteConfig, env: Record<string, string|undefined>, distDir: string }} input
 * @returns {DeployCommand | { ok: true, sdkEnv: string, region: string, display: string } | { ok: false, problems: string[] }}
 */
export function planDeployCommand({ target, config, env, distDir }) {
  if (target === 'github') {
    return { ok: false, problems: ['github 目标由 deploy.mjs 直接校验基线并推 gh-pages，不走这里拼 CLI 命令'] };
  }
  if (!REQUIRED_ENV[target]) {
    return { ok: false, problems: [`未知的部署目标 ${JSON.stringify(target)}，只认 ${TARGETS.join(' | ')}`] };
  }
  const missing = REQUIRED_ENV[target].filter((k) => !env[k]);
  if (missing.length) {
    return { ok: false, problems: [`缺少 ${missing.join('、')}（deploy:${target} 的凭据只从 secrets 来，缺了是配置错误，不能静默成功）`] };
  }
  const deployEnv = env.DEPLOY_ENV || 'production';
  if (!DEPLOY_ENVS.includes(deployEnv)) {
    return { ok: false, problems: [`DEPLOY_ENV 只能是 ${DEPLOY_ENVS.join(' | ')}，现在是 ${JSON.stringify(deployEnv)}`] };
  }

  if (target === 'workers' || target === 'esa') {
    const preview = deployEnv === 'preview';
    const name = target === 'workers'
      ? env[preview ? 'CLOUDFLARE_PREVIEW_WORKER_NAME' : 'CLOUDFLARE_WORKER_NAME']
      : env.ESA_PROJECT_NAME;
    if (!isDeploymentName(target, name)) {
      return { ok: false, problems: [`${target} 部署项目名缺失或格式无效`] };
    }
    if (target === 'workers' && preview && name.toLowerCase() === env.CLOUDFLARE_WORKER_NAME.toLowerCase()) {
      return { ok: false, problems: ['预览 Worker 必须使用不同于生产的独立名称'] };
    }
    const urlKey = target === 'workers' ? 'WORKERS_DEPLOY_URL' : 'ESA_DEPLOY_URL';
    let verifyUrl;
    try {
      const productionUrl = deploymentRoot(env[urlKey]);
      verifyUrl = target === 'workers' && preview ? deploymentRoot(env.WORKERS_PREVIEW_DEPLOY_URL) : productionUrl;
      if (target === 'workers' && preview && verifyUrl === productionUrl) throw new Error('预览验证地址必须与生产不同');
      if (target === 'esa' && preview && !isIP(env.ESA_PREVIEW_IP || '')) throw new Error('ESA_PREVIEW_IP 必须是控制台提供的测试环境 IP');
    } catch (e) { return { ok: false, problems: [e.message] }; }
    const configFile = target === 'workers' ? 'wrangler.jsonc' : 'esa.jsonc';
    const pnpmArgs = target === 'workers'
      ? [`--package=${WRANGLER_SPEC}`, 'dlx', 'wrangler', 'deploy', '--config', configFile]
      : [`--package=${ESA_CLI_SPEC}`, 'dlx', 'esa-cli', 'deploy', '--environment', preview ? 'staging' : 'production', '--no-preview'];
    return {
      ok: true, pnpmArgs, display: `pnpm ${pnpmArgs.join(' ')}`, env: { CI: 'true' },
      unsetEnv: target === 'esa' ? ['ALIBABA_CLOUD_ACCESS_KEY_ID', 'ALIBABA_CLOUD_ACCESS_KEY_SECRET', 'ALIBABA_CLOUD_SECURITY_TOKEN'] : [],
      configFile, configName: name, verifyUrl, ...(target === 'esa' && preview ? { verifyAddress: env.ESA_PREVIEW_IP } : {}),
    };
  }

  if (target === 'cloudflare') {
    // --commit-dirty=true 让 wrangler 别因工作区脏而问（CI 里 STATUS.md 会先写）
    const branch = deployEnv === 'production' ? CLOUDFLARE_PRODUCTION_BRANCH : CLOUDFLARE_PREVIEW_BRANCH;
    const pnpmArgs = [`--package=${WRANGLER_SPEC}`, 'dlx', 'wrangler', 'pages', 'deploy', distDir, '--project-name', config.deploy.cloudflare.project, '--branch', branch, '--commit-dirty=true'];
    return { ok: true, pnpmArgs, display: `pnpm ${pnpmArgs.join(' ')}`, env: {}, unsetEnv: [] };
  }

  const api = edgeoneApiTarget(env.EDGEONE_API_REGION, env.EDGEONE_API_BASE_URL);
  if (!api.ok) return { ok: false, problems: [api.problem] };
  const sdkEnv = deployEnv === 'preview' ? 'Preview' : 'Production';
  return { ok: true, sdkEnv, region: api.key, display: `Makers SDK 上传静态目录至 ${sdkEnv}` };
}

/**
 * GitHub Pages 基线：dist 里必须有 .nojekyll / 404.html / index.html；deploy.github.cname 为真时
 * CNAME 内容必须等于 site.domain（CNAME 写错，Pages 会把站点绑到别的域名或直接拒绝）；为假时
 * 不该有 CNAME（残留的 CNAME 会让 Pages 认一个不归我们管的域名）。
 * @param {{ config: import('@gallery/platform').SiteConfig, files: Record<string, string|null> }} input
 *   files：文件名 → 内容；不存在给 null
 * @returns {string[]} 问题列表，空数组即通过
 */
export function checkGithubBaseline({ config, files }) {
  const problems = [];
  for (const name of GITHUB_BASELINE_FILES) {
    const content = files[name];
    if (content == null) problems.push(`dist/${name} 不存在（GitHub Pages 基线文件，build:site 应生成）`);
    else if (name !== '.nojekyll' && content.trim() === '') problems.push(`dist/${name} 是空文件`);
  }
  const cname = files.CNAME;
  if (config.deploy.github.cname) {
    if (cname == null) problems.push('dist/CNAME 不存在，但 deploy.github.cname 为 true');
    else if (cname.trim() !== config.site.domain) {
      problems.push(`dist/CNAME 内容是 ${JSON.stringify(cname.trim())}，应等于 site.domain（${config.site.domain}）`);
    }
  } else if (cname != null) {
    problems.push('deploy.github.cname 为 false 但 dist/CNAME 存在（残留的 CNAME 会让 Pages 绑到别的域名）');
  }
  return problems;
}
