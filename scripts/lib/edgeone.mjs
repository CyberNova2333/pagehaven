// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Pagehaven · 页间 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
// Makers 直传项目的预检、静态目录上传与部署结果核对。
//
// 按 ID 核对名称和直传类型，再按名称核对唯一性。上传端使用同一项目 ID。
// 区域注意：API 端点由 **token 的签发区域** 决定，不是项目的 Area。
// 腾讯云登录拿到的 token 走 china（ap-guangzhou）；global 账号的 token 走 ap-singapore。
// 项目自己可以是 global 区——两者互不影响。

import { basename } from 'node:path';
import { combineFetchSignal } from './fetch-signal.mjs';
import { isApiEndpoint } from './api-endpoint.mjs';
import { redactText } from './redact.mjs';

export const EDGEONE_API_REGIONS = {
  china: { baseUrl: 'https://pages-api.cloud.tencent.com/v1', region: 'ap-guangzhou' },
  global: { baseUrl: 'https://pages-api.edgeone.ai/v1', region: 'ap-singapore' },
};

export const DEFAULT_EDGEONE_API_REGION = 'china';

/** EdgeOne Pages API 请求的默认超时（毫秒），防止外部接口卡死阻塞部署。 */
export const DEFAULT_EDGEONE_TIMEOUT_MS = 15_000;

/** EDGEONE_API_REGION → 端点；未知区域返回问题。baseUrl 可覆盖（测试用假服务器）。 */
export function edgeoneApiTarget(region, baseUrl) {
  const key = String(region || DEFAULT_EDGEONE_API_REGION).toLowerCase();
  const target = Object.hasOwn(EDGEONE_API_REGIONS, key) && EDGEONE_API_REGIONS[key];
  if (!target) {
    return { ok: false, problem: `EDGEONE_API_REGION 只能是 ${Object.keys(EDGEONE_API_REGIONS).join(' | ')}，现在是 ${JSON.stringify(region)}` };
  }
  const endpoint = baseUrl || target.baseUrl;
  if (!URL.canParse(endpoint) || !isApiEndpoint(new URL(endpoint))) {
    return { ok: false, problem: 'Pages API 端点需要 HTTPS 或本机 HTTP 地址' };
  }
  return { ok: true, key, baseUrl: endpoint, region: target.region };
}

async function postPagesApi({ token, target, body, fetchImpl, signal, timeoutMs = DEFAULT_EDGEONE_TIMEOUT_MS }) {
  const fetchSignal = combineFetchSignal(signal, timeoutMs);
  const res = await fetchImpl(target.baseUrl, {
    method: 'POST',
    redirect: 'error',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify({ ...body, Region: target.region }),
    ...(fetchSignal ? { signal: fetchSignal } : {}),
  });
  let json = null;
  try {
    json = await res.json();
  } catch {
    /* 非 JSON 响应：下面按 HTTP 状态报 */
  }
  return { status: res.status, json };
}

/**
 * 调 DescribePagesProjects（只读）。按 ID 或按名字过滤，两者可同时给。
 * @returns {{ ok: true, projects: object[] } | { ok: false, problems: string[] }}
 */
export async function describePagesProjects({
  token,
  region,
  baseUrl,
  projectIds,
  name,
  fetchImpl = fetch,
  signal,
  timeoutMs = DEFAULT_EDGEONE_TIMEOUT_MS,
}) {
  const target = edgeoneApiTarget(region, baseUrl);
  if (!target.ok) return { ok: false, problems: [target.problem] };
  if (!token) return { ok: false, problems: ['缺 EDGEONE_API_TOKEN（EdgeOne 的 API Token，不是登录态 token 文件）'] };

  const filters = [];
  if (projectIds?.length) filters.push({ Name: 'ProjectId', Values: projectIds });
  if (name) filters.push({ Name: 'Name', Values: [name] });
  const body = { Action: 'DescribePagesProjects', Offset: 0, Limit: 100, Filters: filters };

  const scrub = (text) => redactText(text, { literals: [token, ...(projectIds ?? []), name] });
  const safeBaseUrl = redactText(target.baseUrl, { redactUrls: false, literals: [token] });

  let res;
  try {
    res = await postPagesApi({ token, target, body, fetchImpl, signal, timeoutMs });
  } catch (e) {
    return { ok: false, problems: [`Pages API 请求失败（${safeBaseUrl}）：${scrub(e?.message ?? e)}`] };
  }
  if (res.status !== 200) {
    return { ok: false, problems: [`Pages API 返回 HTTP ${res.status}（${safeBaseUrl}）`] };
  }
  const code = res.json?.Code;
  if (code !== 0) {
    const hint = code === 109 ? '；token 与 EDGEONE_API_REGION 对不上（token 是哪个区域签发的，就要用哪个端点）' : '';
    return { ok: false, problems: [`Pages API 返回 Code=${code}：${scrub(res.json?.Message ?? '未知错误')}${hint}`] };
  }
  const response = res.json?.Data?.Response ?? res.json?.Data;
  const projects = Array.isArray(response?.Projects) ? response.Projects : [];
  if (response?.TotalCount > projects.length) {
    return { ok: false, problems: ['Pages API 的项目查询结果不完整，无法核对唯一性'] };
  }
  return { ok: true, projects };
}

/**
 * 部署前校验：ID 必须存在、名字必须与 ID 对应、同名项目必须唯一、项目必须是直传类型。
 * 报错文案省略原始 projectId / projectName，仅保留结构化状态与核对结论。
 * @returns {Promise<string[]>} 问题列表；空数组即通过
 */
export async function verifyEdgeoneProject({
  token,
  region,
  baseUrl,
  projectId,
  projectName,
  fetchImpl = fetch,
  signal,
  timeoutMs = DEFAULT_EDGEONE_TIMEOUT_MS,
}) {
  if (!projectId) return ['缺 EDGEONE_PROJECT_ID（EdgeOne 项目 ID，形如 makers-…）'];
  if (!projectName) return ['缺 EDGEONE_PROJECT_NAME（EdgeOne 项目名，用于部署前核对）'];

  const scrubProblems = (items) => items.map((item) => redactText(item, { literals: [token, projectId, projectName] }));

  const byId = await describePagesProjects({ token, region, baseUrl, projectIds: [projectId], fetchImpl, signal, timeoutMs });
  if (!byId.ok) return scrubProblems(byId.problems);
  const hit = byId.projects.find((p) => p.ProjectId === projectId);
  if (!hit) {
    return ['Pages API 按 EDGEONE_PROJECT_ID 查不到对应项目：项目被删了，或 EDGEONE_API_REGION 与 token 的区域对不上'];
  }

  const problems = [];
  if (hit.Name !== projectName) {
    problems.push('EDGEONE_PROJECT_ID 对应的项目名与 EDGEONE_PROJECT_NAME 不一致');
  }
  if (hit.Provider && hit.Provider !== 'Upload') {
    problems.push(`EDGEONE_PROJECT_ID 对应项目的 Provider 是 ${hit.Provider}，Makers 只支持直传（Upload）项目`);
  }

  const byName = await describePagesProjects({ token, region, baseUrl, name: projectName, fetchImpl, signal, timeoutMs });
  if (!byName.ok) return [...problems, ...scrubProblems(byName.problems)];
  const sameName = byName.projects.filter((p) => p.Name === projectName);
  if (sameName.length === 0) {
    problems.push('Pages API 按 EDGEONE_PROJECT_NAME 查不到对应项目');
  } else if (sameName.length > 1) {
    problems.push(
      `存在 ${sameName.length} 个与 EDGEONE_PROJECT_NAME 同名的项目（已省略项目 ID）：` +
        '请核对同名项目后再部署',
    );
  } else if (sameName[0].ProjectId !== projectId) {
    problems.push('EDGEONE_PROJECT_NAME 对应的项目 ID 与 EDGEONE_PROJECT_ID 不一致');
  }
  return problems;
}

function sdkFailureType(error) {
  const types = ['AuthError', 'RateLimitError', 'TimeoutError', 'UploadError', 'DeploymentTimeoutError', 'ValidationError', 'NotFoundError'];
  return types.includes(error?.name) ? error.name : '请求失败';
}

/** 上传已构建的目录，只接受本次提交在目标项目和环境中的成功终态。 */
export async function deployMakers({ token, projectId, region, sdkEnv, distDir }) {
  // SDK 会把名为 .edgeone 的目录当作框架构建产物，并读取其父目录的配置。
  if (basename(distDir) === '.edgeone') throw new Error('Makers 静态产物目录不能命名为 .edgeone');
  const { Makers, ValidationError } = await import('@edgeone/makers-sdk');
  let submitted;
  let result;
  try {
    const client = new Makers({ token, region });
    submitted = await client.deployments.deploy({ projectId, env: sdkEnv, artifact: { directory: distDir } });
    result = await client.deployments.wait({ projectId, deploymentId: submitted.deploymentId });
  } catch (error) {
    const reason = error instanceof ValidationError && error.message.includes('Preview deployment requires an existing production deployment')
      ? '预览需要该项目已有生产部署'
      : sdkFailureType(error);
    // 发布入口只打印外层消息与栈。SDK 原始异常可能带临时凭据或签名地址。
    throw new Error(`Makers 部署未获确认（${reason}），请在平台控制台核对`, { cause: error });
  }
  if (!submitted.deploymentId || result.deploymentId !== submitted.deploymentId || result.projectId !== projectId || result.env !== sdkEnv) {
    throw new Error('Makers 返回的部署、项目或环境与本次提交不符');
  }
  if (result.status !== 'Success' || (result.code != null && result.code !== 0)) {
    const status = ['Failed', 'Timeout', 'Cancelled', 'Invalid'].includes(result.status) ? result.status : '未成功';
    throw new Error(`Makers 部署未成功（${status}）`);
  }
}
