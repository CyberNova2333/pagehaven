#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Pagehaven · 页间 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
// purge —— 清 CDN 缓存。救火工具，可选：修图走「新 key + 重建」，不靠它（ARCHITECTURE §7）。
//
// 支持两家 CDN（均纯 fetch + node:crypto 签名，零外部 SDK 依赖）：
//   1. EdgeOne：腾讯云 API 3.0 CreatePurgeTask（服务 teo，版本 2022-09-01，TC3-HMAC-SHA256，
//      签名见 scripts/lib/tc3-sign.mjs）。
//      凭据：EDGEONE_SECRET_ID / EDGEONE_SECRET_KEY / EDGEONE_ZONE_ID（与 Makers token 不同）；
//      可选：EDGEONE_API_ENDPOINT（仅协议 + 主机名）、EDGEONE_API_REGION。
//   2. ESA：阿里云 OpenAPI V3 PurgeCaches（版本 2024-09-10，ACS3-HMAC-SHA256，
//      签名见 scripts/lib/acs3-sign.mjs）。
//      凭据：ESA_ACCESS_KEY_ID / ESA_ACCESS_KEY_SECRET / ESA_SITE_ID（ESA 站点数字 ID）；
//      可选：ESA_API_ENDPOINT（默认 https://esa.cn-hangzhou.aliyuncs.com/，仅协议 + 主机名）。
//
// 任一家缺凭据就提示跳过——purge 是可选救火工具，没配不算失败。配了凭据就必须「真清成」才算成功：
// 非 2xx、非预期 JSON、返回错误码、无任务 ID 或目标被拒，一律报错并以 1 退出。两家都配时分别执行，
// 避免一家失败阻断另一家备份 CDN 的应急刷新。
//
// 用法：node scripts/purge.mjs [--prefix] [<url> …]
//   · 目标默认是 manifest.json 的 CDN 地址（切版本后最该立刻失效的就是它）；
//   · --prefix：EdgeOne 切为 purge_prefix，ESA 切为 directory（目录 URL 建议以 / 结尾）；
//   · PURGE_DRY_RUN=1 打印将发的请求（不含凭据与签名）不真发。
import { randomUUID } from 'node:crypto';
import { loadSiteConfig } from './lib/config.mjs';
import { signTc3 } from './lib/tc3-sign.mjs';
import { signAcs3 } from './lib/acs3-sign.mjs';
import { combineFetchSignal } from './lib/fetch-signal.mjs';
import { isApiEndpoint } from './lib/api-endpoint.mjs';
import { redactText } from './lib/redact.mjs';
import { step, ok, fail, note, warn } from './lib/log.mjs';

const PURGE_TIMEOUT_MS = 30_000;

const EDGEONE_SERVICE = 'teo';
const EDGEONE_ACTION = 'CreatePurgeTask';
const EDGEONE_VERSION = '2022-09-01';
const EDGEONE_DEFAULT_ENDPOINT = 'https://teo.tencentcloudapi.com/';
const EDGEONE_CRED_KEYS = ['EDGEONE_SECRET_ID', 'EDGEONE_SECRET_KEY', 'EDGEONE_ZONE_ID'];

const ESA_ACTION = 'PurgeCaches';
const ESA_VERSION = '2024-09-10';
const ESA_DEFAULT_ENDPOINT = 'https://esa.cn-hangzhou.aliyuncs.com/';
const ESA_CRED_KEYS = ['ESA_ACCESS_KEY_ID', 'ESA_ACCESS_KEY_SECRET', 'ESA_SITE_ID'];

/** 用法错误（退 2）与预期中的接口 / 配置错误（退 1，不打栈）：信息本身已说清，栈只会把手机上的日志推出屏幕。 */
const usageError = (msg) => Object.assign(new Error(msg), { usage: true });
const expectedError = (msg) => Object.assign(new Error(msg), { expected: true });

/** 命令行：--prefix 开关，其余是目标 URL；兼容 pnpm 透传的单个前导 `--`，其余未知选项直接拒绝。 */
function parseArgs(rawArgv) {
  const argv = rawArgv[0] === '--' ? rawArgv.slice(1) : rawArgv;
  let prefix = false;
  const targets = [];
  for (const a of argv) {
    if (a === '--prefix') prefix = true;
    else if (a.startsWith('-')) throw usageError(`不认识的选项 ${a}；用法：node scripts/purge.mjs [--prefix] [<url> …]`);
    else targets.push(a);
  }
  for (const t of targets) {
    if (!/^https?:\/\/\S+$/.test(t)) throw usageError(`目标必须是完整 URL（http:// 或 https://）：${t}`);
  }
  return { prefix, targets };
}

function parseEndpoint(raw, envKey, defaultUrl) {
  let endpoint;
  try {
    endpoint = new URL(raw || defaultUrl);
  } catch {
    throw expectedError(`${envKey} 不是合法 URL`);
  }
  if (endpoint.pathname !== '/' || !isApiEndpoint(endpoint)) {
    throw expectedError(`${envKey} 只能是协议 + 主机名，远程端点必须使用 HTTPS，本机测试可使用 HTTP`);
  }
  return endpoint;
}

function safeExcerpt(text, secrets) {
  return redactText(text.slice(0, 200), { literals: secrets, redactUrls: false });
}

/**
 * 接口的 FailedList 按文档是 [{ Reason, Targets: [url…] }]（一条原因对应若干目标）；展平成逐目标一条，
 * 也容忍直接给字符串的形状——数「被拒的目标」而不是「原因条数」，与命令行给的目标数才对得上。
 * @param {unknown} failedList
 * @returns {{ target: string, reason: string }[]}
 */
function rejectedTargets(failedList) {
  const out = [];
  for (const f of Array.isArray(failedList) ? failedList : []) {
    if (typeof f === 'string') out.push({ target: f, reason: '' });
    else if (f && Array.isArray(f.Targets)) for (const t of f.Targets) out.push({ target: String(t), reason: f.Reason ? String(f.Reason) : '' });
    else out.push({ target: JSON.stringify(f), reason: '' });
  }
  return out;
}

/**
 * 把 EdgeOne 回应翻成「成功（JobId）」或抛错。云 API 的业务错误（鉴权、参数）是 HTTP 200 + Response.Error；
 * 非 2xx 来自网关 / 代理 / 指错的端点，正文多半不是云 API 的形状——两种都不能当成功。
 * @param {{ ok: boolean, status: number }} res
 * @param {string} text  响应正文
 * @param {number} targetCount
 * @param {string[]} secrets
 * @returns {{ jobId: string, requestId: string }}
 */
function readEdgeoneResponse(res, text, targetCount, secrets) {
  const excerpt = safeExcerpt(text, secrets);
  if (!res.ok) throw expectedError(`EdgeOne 接口回 HTTP ${res.status}（EDGEONE_API_ENDPOINT 指错地方、或被网关 / 代理挡住？）：${excerpt}`);
  let body;
  try {
    body = JSON.parse(text);
  } catch {
    throw expectedError(`EdgeOne 接口回了非 JSON（HTTP ${res.status}）：${excerpt}`);
  }
  const r = body?.Response;
  if (!r || typeof r !== 'object') throw expectedError(`EdgeOne 接口回的 JSON 没有 Response 字段（不是云 API 的回应；EDGEONE_API_ENDPOINT 指错地方了？）：${excerpt}`);
  const requestId = r.RequestId ?? '—';
  if (r.Error) throw expectedError(`${EDGEONE_ACTION} 失败：${r.Error.Code}：${safeExcerpt(String(r.Error.Message ?? ''), secrets)}（RequestId ${requestId}）`);
  // 成功的回应一定带 JobId（任务 ID）；没有就不是我们认识的成功，不能猜
  if (typeof r.JobId !== 'string' || r.JobId === '') throw expectedError(`${EDGEONE_ACTION} 的回应里没有 JobId，无法确认任务已提交（RequestId ${requestId}）：${excerpt}`);
  const rejected = rejectedTargets(r.FailedList);
  if (rejected.length) {
    fail(`任务 ${r.JobId} 已提交，但 ${rejected.length}/${targetCount} 个目标未被接受（RequestId ${requestId}）：`);
    for (const { target, reason } of rejected) note(`  ${target}${reason ? `：${reason}` : ''}`);
    throw expectedError('有目标未被接受：purge 是指定目标的救火命令，目标被拒就是没清成，不算成功');
  }
  return { jobId: r.JobId, requestId };
}

/**
 * 把阿里云 ESA PurgeCaches 回应翻成「成功（TaskId）」或抛错。
 * 阿里云 OpenAPI V3 错误通常为 4xx/5xx + { Code, Message, RequestId }；成功为 200 + { TaskId, RequestId }。
 * @param {{ ok: boolean, status: number }} res
 * @param {string} text
 * @param {string[]} secrets
 * @returns {{ taskId: string, requestId: string }}
 */
function readEsaResponse(res, text, secrets) {
  const excerpt = safeExcerpt(text, secrets);
  let body;
  try {
    body = JSON.parse(text);
  } catch {
    if (!res.ok) throw expectedError(`ESA 接口回 HTTP ${res.status}（ESA_API_ENDPOINT 指错地方、或被网关 / 代理挡住？）：${excerpt}`);
    throw expectedError(`ESA 接口回了非 JSON（HTTP ${res.status}）：${excerpt}`);
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw expectedError(`ESA 接口回了非对象 JSON（HTTP ${res.status}）：${excerpt}`);
  }
  const requestId = body.RequestId ?? '—';
  if (body.Code) {
    throw expectedError(`${ESA_ACTION} 失败：${body.Code}：${safeExcerpt(String(body.Message ?? ''), secrets)}（RequestId ${requestId}）`);
  }
  if (!res.ok) {
    throw expectedError(`ESA 接口回 HTTP ${res.status}（RequestId ${requestId}）：${excerpt}`);
  }
  const taskId = typeof body.TaskId === 'number' && Number.isSafeInteger(body.TaskId) ? String(body.TaskId) : body.TaskId;
  if (typeof taskId !== 'string' || taskId === '') {
    throw expectedError(`${ESA_ACTION} 的回应里没有 TaskId，无法确认任务已提交（RequestId ${requestId}）：${excerpt}`);
  }
  return { taskId, requestId };
}

async function purgeEdgeone(env, { prefix, targets }) {
  const missing = EDGEONE_CRED_KEYS.filter((k) => !env[k]);
  if (missing.length) {
    warn(`未清 EdgeOne 缓存：缺 ${missing.join(' / ')}（purge 是可选的救火工具，没配不算失败）`);
    return;
  }
  const endpoint = parseEndpoint(env.EDGEONE_API_ENDPOINT, 'EDGEONE_API_ENDPOINT', EDGEONE_DEFAULT_ENDPOINT);
  const type = prefix ? 'purge_prefix' : 'purge_url';
  const payload = JSON.stringify({ ZoneId: env.EDGEONE_ZONE_ID, Type: type, Targets: targets });
  const timestamp = Math.floor(Date.now() / 1000);
  const { headers } = signTc3({
    secretId: env.EDGEONE_SECRET_ID,
    secretKey: env.EDGEONE_SECRET_KEY,
    service: EDGEONE_SERVICE,
    host: endpoint.host,
    action: EDGEONE_ACTION,
    version: EDGEONE_VERSION,
    region: env.EDGEONE_API_REGION || undefined,
    payload,
    timestamp,
  });
  note(`EdgeOne ${EDGEONE_ACTION}（${EDGEONE_SERVICE} ${EDGEONE_VERSION}，Type=${type}）→ ${endpoint.host}，ZoneId 与签名不打印`);
  if (env.PURGE_DRY_RUN === '1') {
    ok('PURGE_DRY_RUN=1：EdgeOne 只打印，不发请求');
    return;
  }
  // Host 由 fetch 按 URL 自己带；签名里用的就是同一个 endpoint.host
  const { Host: _host, ...sendHeaders } = headers;
  const secrets = [env.EDGEONE_SECRET_ID, env.EDGEONE_SECRET_KEY, env.EDGEONE_ZONE_ID];
  const res = await fetch(endpoint, {
    redirect: 'error',
    method: 'POST',
    headers: sendHeaders,
    body: payload,
    signal: combineFetchSignal(undefined, PURGE_TIMEOUT_MS),
  });
  const { jobId, requestId } = readEdgeoneResponse(res, await res.text(), targets.length, secrets);
  ok(`EdgeOne 清缓存任务已提交：JobId ${jobId}（RequestId ${requestId}），${targets.length} 个目标全部接受`);
}

async function purgeEsa(env, { prefix, targets }) {
  const missing = ESA_CRED_KEYS.filter((k) => !env[k]);
  if (missing.length) {
    warn(`未清 ESA 缓存：缺 ${missing.join(' / ')}（purge 是可选的救火工具，没配不算失败）`);
    return;
  }
  const siteId = String(env.ESA_SITE_ID).trim();
  if (!/^[1-9]\d*$/.test(siteId) || !Number.isSafeInteger(Number(siteId))) {
    throw expectedError('ESA_SITE_ID 必须是正整数站点 ID（可在阿里云 ESA 控制台或 ListSites 接口获取）');
  }
  const endpoint = parseEndpoint(env.ESA_API_ENDPOINT, 'ESA_API_ENDPOINT', ESA_DEFAULT_ENDPOINT);
  const type = prefix ? 'directory' : 'file';
  const content = JSON.stringify(prefix ? { Directories: targets } : { Files: targets });
  const timestamp = Math.floor(Date.now() / 1000);
  const nonce = randomUUID();
  const { headers, queryString } = signAcs3({
    accessKeyId: env.ESA_ACCESS_KEY_ID,
    accessKeySecret: env.ESA_ACCESS_KEY_SECRET,
    host: endpoint.host,
    action: ESA_ACTION,
    version: ESA_VERSION,
    query: { Content: content, SiteId: siteId, Type: type },
    payload: '',
    method: 'POST',
    pathname: '/',
    timestamp,
    nonce,
  });
  note(`ESA ${ESA_ACTION}（${ESA_VERSION}，Type=${type}）→ ${endpoint.host}，SiteId 与签名不打印`);
  if (env.PURGE_DRY_RUN === '1') {
    ok('PURGE_DRY_RUN=1：ESA 只打印，不发请求');
    return;
  }
  const { Host: _host, ...sendHeaders } = headers;
  const secrets = [env.ESA_ACCESS_KEY_ID, env.ESA_ACCESS_KEY_SECRET, siteId];
  const url = `${endpoint.origin}/?${queryString}`;
  const res = await fetch(url, {
    redirect: 'error',
    method: 'POST',
    headers: sendHeaders,
    signal: combineFetchSignal(undefined, PURGE_TIMEOUT_MS),
  });
  const { taskId, requestId } = readEsaResponse(res, await res.text(), secrets);
  ok(`ESA 清缓存任务已提交：TaskId ${taskId}（RequestId ${requestId}），${targets.length} 个目标已提交`);
}

step('purge');
try {
  const config = await loadSiteConfig();
  const { prefix, targets } = parseArgs(process.argv.slice(2));
  if (targets.length === 0) targets.push(`https://${config.images.hosts[0]}/${config.db.prefix}manifest.json`);
  note(`模式=${prefix ? '前缀/目录' : '精确 URL'}；目标 ${targets.length} 个：`);
  for (const t of targets) note(`  ${t}`);

  const env = process.env;
  const errors = [];
  for (const runProvider of [purgeEdgeone, purgeEsa]) {
    try {
      await runProvider(env, { prefix, targets });
    } catch (e) {
      errors.push(e);
      fail(e.message);
      if (!e.usage && !e.expected) console.error(e.stack);
    }
  }
  if (errors.length) process.exit(1);
} catch (e) {
  fail(e.message);
  if (!e.usage && !e.expected) console.error(e.stack);
  process.exit(e.usage ? 2 : 1);
}
