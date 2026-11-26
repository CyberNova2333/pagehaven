// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Pagehaven · 页间 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
// 阿里云 OpenAPI V3 的 ACS3-HMAC-SHA256 签名（纯函数，只依赖 node:crypto）。
//
// 用于 scripts/purge.mjs 调用阿里云 ESA PurgeCaches（2024-09-10），零外部 SDK 依赖。
// 步骤与官方文档及 @alicloud/openapi-core 一致：
//   1. 规范请求 = METHOD\nCanonicalURI\nCanonicalQueryString\nCanonicalHeaders\nSignedHeaders\nHashedPayload
//   2. 待签串   = ACS3-HMAC-SHA256\nhex(sha256(规范请求))
//   3. 签名     = hex(HMAC-SHA256(AccessKeySecret, 待签串))
//   4. 鉴权头   = ACS3-HMAC-SHA256 Credential=<AK>,SignedHeaders=<list>,Signature=<hex>
//
// 输入（含 timestamp 与 nonce）全部显式传入，确保确定性与固定向量单测可复算。
import { createHash, createHmac } from 'node:crypto';

export const ACS3_ALGORITHM = 'ACS3-HMAC-SHA256';
export const EMPTY_PAYLOAD_SHA256 = 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855';

const sha256Hex = (data) => createHash('sha256').update(data).digest('hex');
const hmacHex = (key, data) => createHmac('sha256', key).update(data).digest('hex');

/** RFC 3986 百分号编码（与 @alicloud/openapi-core encode() 一致）。 */
export function percentEncode(value) {
  return encodeURIComponent(String(value))
    .replace(/!/g, '%21')
    .replace(/'/g, '%27')
    .replace(/\(/g, '%28')
    .replace(/\)/g, '%29')
    .replace(/\*/g, '%2A');
}

/** 按参数名字典序拼接 RFC 3986 编码后的规范查询串。 */
export function canonicalQueryString(query = {}) {
  return Object.keys(query)
    .filter((key) => query[key] !== undefined && query[key] !== null)
    .sort()
    .map((key) => `${percentEncode(key)}=${percentEncode(query[key])}`)
    .join('&');
}

/** 时间戳（秒）对应的 UTC ISO-8601 字符串（YYYY-MM-DDTHH:mm:ssZ）。 */
export function utcIsoDate(timestamp) {
  return new Date(timestamp * 1000).toISOString().replace(/\.\d{3}Z$/, 'Z');
}

/**
 * @param {object} input
 * @param {string} input.accessKeyId
 * @param {string} input.accessKeySecret
 * @param {string} input.host           接口主机名（含可选端口）
 * @param {string} input.action         例如 PurgeCaches
 * @param {string} input.version        例如 2024-09-10
 * @param {Record<string, string | number | boolean | undefined | null>} [input.query]
 * @param {string} [input.payload]      请求正文，RPC 空正文传 ''
 * @param {string} [input.method]       默认 POST
 * @param {string} [input.pathname]     默认 /
 * @param {string} [input.contentType]  可选；有正文时传入，参与签名
 * @param {number} input.timestamp      Unix 秒（正整数）
 * @param {string} input.nonce          防重放随机串
 * @returns {{ headers: Record<string, string>, queryString: string }}
 */
export function signAcs3({
  accessKeyId,
  accessKeySecret,
  host,
  action,
  version,
  query = {},
  payload = '',
  method = 'POST',
  pathname = '/',
  contentType,
  timestamp,
  nonce,
}) {
  const missing = Object.entries({ accessKeyId, accessKeySecret, host, action, version, method, pathname, nonce })
    .filter(([, v]) => typeof v !== 'string' || v === '')
    .map(([k]) => k);
  if (typeof payload !== 'string') missing.push('payload');
  if (!Number.isInteger(timestamp) || timestamp <= 0) missing.push('timestamp');
  if (query === null || typeof query !== 'object' || Array.isArray(query)) missing.push('query');
  if (missing.length) throw new Error(`signAcs3 缺少或类型不对的参数：${missing.join(', ')}`);

  const upperMethod = method.toUpperCase();
  const canonicalUri = pathname.replace(/\+/g, '%20').replace(/\*/g, '%2A').replace(/%7E/g, '~');
  const queryString = canonicalQueryString(query);
  const hashedPayload = payload === '' ? EMPTY_PAYLOAD_SHA256 : sha256Hex(payload);
  const date = utcIsoDate(timestamp);

  const signedMap = {
    host: host.trim(),
    'x-acs-action': action.trim(),
    'x-acs-content-sha256': hashedPayload,
    'x-acs-date': date,
    'x-acs-signature-nonce': nonce.trim(),
    'x-acs-version': version.trim(),
  };
  if (typeof contentType === 'string' && contentType.trim() !== '') {
    signedMap['content-type'] = contentType.trim();
  }

  const signedKeys = Object.keys(signedMap).sort();
  const canonicalHeaders = signedKeys.map((k) => `${k}:${signedMap[k]}\n`).join('');
  const signedHeaders = signedKeys.join(';');
  const canonicalRequest = [upperMethod, canonicalUri, queryString, canonicalHeaders, signedHeaders, hashedPayload].join('\n');
  const stringToSign = `${ACS3_ALGORITHM}\n${sha256Hex(canonicalRequest)}`;
  const signature = hmacHex(accessKeySecret, stringToSign);

  const headers = {
    Host: signedMap.host,
    ...(signedMap['content-type'] ? { 'Content-Type': signedMap['content-type'] } : {}),
    'x-acs-action': signedMap['x-acs-action'],
    'x-acs-content-sha256': hashedPayload,
    'x-acs-date': date,
    'x-acs-signature-nonce': signedMap['x-acs-signature-nonce'],
    'x-acs-version': signedMap['x-acs-version'],
    Authorization: `${ACS3_ALGORITHM} Credential=${accessKeyId},SignedHeaders=${signedHeaders},Signature=${signature}`,
  };
  return { headers, queryString };
}
