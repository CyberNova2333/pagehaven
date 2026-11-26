// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Pagehaven · 页间 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
// ACS3-HMAC-SHA256 签名的单测 + purge 脚本对阿里云 ESA（及双 CDN 协同）的端到端测试。
//
// 固定向量由独立 Python 实现按阿里云 OpenAPI V3 规范（@alicloud/openapi-core 算法）对同一组输入算出，
// 跨 UTC 午夜钉住 x-acs-date 取 UTC 且 RFC 3986 编码正确。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  ACS3_ALGORITHM,
  EMPTY_PAYLOAD_SHA256,
  canonicalQueryString,
  percentEncode,
  signAcs3,
  utcIsoDate,
} from '../lib/acs3-sign.mjs';
import { loadSiteConfig } from '../lib/config.mjs';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const SCRIPT = join(ROOT, 'scripts', 'purge.mjs');
const HOST = (await loadSiteConfig()).images.hosts[0];

const VECTOR_INPUT = {
  accessKeyId: 'LTAIEXAMPLE',
  accessKeySecret: 'EXAMPLESECRET',
  host: 'esa.cn-hangzhou.aliyuncs.com',
  action: 'PurgeCaches',
  version: '2024-09-10',
  query: {
    SiteId: '1234567890',
    Type: 'file',
    Content: '{"Files":["https://img.example.org/db/manifest.json"]}',
  },
  nonce: 'nonce-fixed-001',
};

const EXPECTED_QS =
  'Content=%7B%22Files%22%3A%5B%22https%3A%2F%2Fimg.example.org%2Fdb%2Fmanifest.json%22%5D%7D&SiteId=1234567890&Type=file';

const VECTORS = [
  [
    1788393599,
    '2026-09-02T23:59:59Z',
    'ACS3-HMAC-SHA256 Credential=LTAIEXAMPLE,SignedHeaders=host;x-acs-action;x-acs-content-sha256;x-acs-date;x-acs-signature-nonce;x-acs-version,Signature=247e2c339847758f3ddafbd3f79506347c26e2b7517c1c5349b98838c260e5b3',
  ],
  [
    1788393600,
    '2026-09-03T00:00:00Z',
    'ACS3-HMAC-SHA256 Credential=LTAIEXAMPLE,SignedHeaders=host;x-acs-action;x-acs-content-sha256;x-acs-date;x-acs-signature-nonce;x-acs-version,Signature=7af86f163180c18f2f6125eb615776d7fce1f5b3c6f93eeea5a2079b38f614e4',
  ],
];

const AUTH_RE =
  /^ACS3-HMAC-SHA256 Credential=([^,]+),SignedHeaders=host;x-acs-action;x-acs-content-sha256;x-acs-date;x-acs-signature-nonce;x-acs-version,Signature=[0-9a-f]{64}$/;

test('signAcs3：固定输入匹配阿里云 OpenAPI V3 独立向量，跨 UTC 午夜日期正确', () => {
  for (const [timestamp, isoDate, authorization] of VECTORS) {
    const res = signAcs3({ ...VECTOR_INPUT, timestamp });
    assert.equal(res.queryString, EXPECTED_QS);
    assert.equal(res.headers['x-acs-date'], isoDate);
    assert.equal(res.headers['x-acs-content-sha256'], EMPTY_PAYLOAD_SHA256);
    assert.equal(res.headers.Authorization, authorization, `timestamp=${timestamp}`);
    assert.equal(utcIsoDate(timestamp), isoDate);
  }
});

test('signAcs3：RFC 3986 编码、字典序查询串、可选 contentType 与敏感性校验', () => {
  assert.equal(percentEncode("a b!c'd(e)f*g~h-i_j.k"), 'a%20b%21c%27d%28e%29f%2Ag~h-i_j.k');
  assert.equal(canonicalQueryString({ b: '2', a: '1', skip: undefined, nil: null }), 'a=1&b=2');

  const a = signAcs3({ ...VECTOR_INPUT, timestamp: 1788393600 });
  const b = signAcs3({ ...VECTOR_INPUT, timestamp: 1788393600 });
  assert.deepEqual(a, b);
  assert.equal(ACS3_ALGORITHM, 'ACS3-HMAC-SHA256');
  assert.match(a.headers.Authorization, AUTH_RE);

  const sig = (res) => res.headers.Authorization.split('Signature=')[1];
  assert.notEqual(sig(signAcs3({ ...VECTOR_INPUT, timestamp: 1788393600, accessKeySecret: 'OTHER' })), sig(a));
  assert.notEqual(sig(signAcs3({ ...VECTOR_INPUT, timestamp: 1788393600, nonce: 'nonce-fixed-002' })), sig(a));
  assert.notEqual(sig(signAcs3({ ...VECTOR_INPUT, timestamp: 1788393600, host: 'esa.ap-southeast-1.aliyuncs.com' })), sig(a));
  assert.notEqual(sig(signAcs3({ ...VECTOR_INPUT, timestamp: 1788393601 })), sig(a));
  assert.notEqual(
    sig(signAcs3({ ...VECTOR_INPUT, timestamp: 1788393600, query: { ...VECTOR_INPUT.query, Type: 'directory' } })),
    sig(a),
  );

  const withBody = signAcs3({
    ...VECTOR_INPUT,
    timestamp: 1788393600,
    payload: '{"a":1}',
    contentType: 'application/json; charset=utf-8',
  });
  assert.equal(withBody.headers['Content-Type'], 'application/json; charset=utf-8');
  assert.match(withBody.headers.Authorization, /SignedHeaders=content-type;host;/);
  assert.notEqual(withBody.headers['x-acs-content-sha256'], EMPTY_PAYLOAD_SHA256);
});

test('signAcs3：缺参数或非法类型一次列全并抛出', () => {
  assert.throws(() => signAcs3({ ...VECTOR_INPUT, timestamp: 1788393600, accessKeySecret: '' }), /accessKeySecret/);
  assert.throws(() => signAcs3({ ...VECTOR_INPUT, timestamp: 0 }), /timestamp/);
  assert.throws(() => signAcs3({ ...VECTOR_INPUT, timestamp: 1788393600, query: ['bad'] }), /query/);
  assert.throws(
    () => signAcs3({ timestamp: 1788393600 }),
    (e) => /accessKeyId, accessKeySecret, host, action, version, nonce/.test(e.message),
  );
});

// ── purge 脚本：ESA 与双 CDN 端到端 ────────────────────────────────

function cleanEnv() {
  const env = { ...process.env };
  for (const k of Object.keys(env)) if (/^(EDGEONE_|ESA_|PURGE_|R2_|RELEASE_)/.test(k)) delete env[k];
  return env;
}

function run(args, env) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [SCRIPT, ...args], {
      cwd: ROOT,
      env: { ...cleanEnv(), ...env },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let out = '';
    child.stdout.on('data', (d) => (out += d));
    child.stderr.on('data', (d) => (out += d));
    child.on('close', (status) => resolve({ status, out }));
  });
}

const ESA_CREDS = {
  ESA_ACCESS_KEY_ID: 'LTAI_TEST_ID',
  ESA_ACCESS_KEY_SECRET: 'esa-test-secret-value',
  ESA_SITE_ID: '28501891234',
};

const EDGEONE_CREDS = {
  EDGEONE_SECRET_ID: 'AKIDTEST',
  EDGEONE_SECRET_KEY: 'edgeone-test-secret',
  EDGEONE_ZONE_ID: 'zone-test-id',
};

async function fakeServer(responses) {
  const requests = [];
  const server = createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      requests.push({ method: req.method, url: req.url, headers: req.headers, body });
      const entry = responses.shift() ?? { httpStatus: 500, httpBody: { Code: 'Test.NoMoreResponses', Message: 'none' } };
      const status = entry.httpStatus ?? 200;
      const payload = entry.httpBody ?? entry;
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(typeof payload === 'string' ? payload : JSON.stringify(payload));
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const host = `127.0.0.1:${server.address().port}`;
  return { requests, host, close: () => new Promise((resolve) => server.close(resolve)) };
}

test('purge ESA：缺任一凭据时提示跳过并退出 0', async () => {
  const r = await run([], { ESA_ACCESS_KEY_ID: 'x', ESA_ACCESS_KEY_SECRET: 'y' });
  assert.equal(r.status, 0, r.out);
  assert.match(r.out, /未清 ESA 缓存：缺 ESA_SITE_ID/);
});

test('purge ESA：真发请求——头、查询串与签名可复算；--prefix 走 directory；dry-run 不发请求', { timeout: 20_000 }, async (t) => {
  const api = await fakeServer([
    { TaskId: '15940956620', RequestId: 'ET5BF670-09D5-4D0B-BEBY-D96A2A528000' },
    { TaskId: '15940956621', RequestId: 'ET5BF670-09D5-4D0B-BEBY-D96A2A528001' },
  ]);
  t.after(api.close);
  const env = { ...ESA_CREDS, ESA_API_ENDPOINT: `http://${api.host}/` };

  await t.test('默认 URL 刷新：PurgeCaches / 2024-09-10 / Type=file / 服务端复算签名', async () => {
    const r = await run([], env);
    assert.equal(r.status, 0, r.out);
    assert.match(r.out, /ESA 清缓存任务已提交：TaskId 15940956620/);
    assert.equal(api.requests.length, 1);
    const req = api.requests[0];
    assert.equal(req.method, 'POST');
    assert.equal(req.body, '');
    assert.equal(req.headers['x-acs-action'], 'PurgeCaches');
    assert.equal(req.headers['x-acs-version'], '2024-09-10');
    assert.equal(req.headers['x-acs-content-sha256'], EMPTY_PAYLOAD_SHA256);
    assert.equal(req.headers.host, api.host);
    const parsedUrl = new URL(`http://${api.host}${req.url}`);
    assert.equal(parsedUrl.pathname, '/');
    assert.equal(parsedUrl.searchParams.get('SiteId'), ESA_CREDS.ESA_SITE_ID);
    assert.equal(parsedUrl.searchParams.get('Type'), 'file');
    assert.deepEqual(JSON.parse(parsedUrl.searchParams.get('Content')), {
      Files: [`https://${HOST}/db/manifest.json`],
    });

    assert.match(req.headers.authorization, AUTH_RE);
    const ts = Math.floor(Date.parse(req.headers['x-acs-date']) / 1000);
    assert.ok(Math.abs(ts - Date.now() / 1000) < 60, 'x-acs-date 应为当前 UTC 时间');
    const expected = signAcs3({
      accessKeyId: ESA_CREDS.ESA_ACCESS_KEY_ID,
      accessKeySecret: ESA_CREDS.ESA_ACCESS_KEY_SECRET,
      host: api.host,
      action: 'PurgeCaches',
      version: '2024-09-10',
      query: {
        Content: parsedUrl.searchParams.get('Content'),
        SiteId: parsedUrl.searchParams.get('SiteId'),
        Type: parsedUrl.searchParams.get('Type'),
      },
      payload: '',
      method: 'POST',
      pathname: '/',
      timestamp: ts,
      nonce: req.headers['x-acs-signature-nonce'],
    });
    assert.equal(req.headers.authorization, expected.headers.Authorization);
    assert.doesNotMatch(
      r.out,
      /28501891234|esa-test-secret-value|LTAI_TEST_ID|Signature=/,
      '日志中不得出现 SiteId、AccessKey、Secret 或签名',
    );
  });

  await t.test('--prefix 与多目标 → Type=directory 与 Content.Directories', async () => {
    const r = await run(['--prefix', 'https://img.example.org/db/', 'https://img.example.org/img/a/'], env);
    assert.equal(r.status, 0, r.out);
    assert.match(r.out, /TaskId 15940956621/);
    const parsedUrl = new URL(`http://${api.host}${api.requests[1].url}`);
    assert.equal(parsedUrl.searchParams.get('Type'), 'directory');
    assert.deepEqual(JSON.parse(parsedUrl.searchParams.get('Content')), {
      Directories: ['https://img.example.org/db/', 'https://img.example.org/img/a/'],
    });
  });

  await t.test('PURGE_DRY_RUN=1：不发任何请求', async () => {
    const before = api.requests.length;
    const r = await run([], { ...env, PURGE_DRY_RUN: '1' });
    assert.equal(r.status, 0, r.out);
    assert.match(r.out, /PURGE_DRY_RUN=1：ESA 只打印，不发请求/);
    assert.equal(api.requests.length, before);
  });
});

test('purge ESA：非法 ESA_SITE_ID 或带路径的 ESA_API_ENDPOINT 直接退 1 且不发请求', async (t) => {
  const api = await fakeServer([]);
  t.after(api.close);

  for (const badId of ['abc', '0', '-10', '9007199254740992']) {
    const r = await run([], { ...ESA_CREDS, ESA_SITE_ID: badId, ESA_API_ENDPOINT: `http://${api.host}/` });
    assert.equal(r.status, 1, badId);
    assert.match(r.out, /ESA_SITE_ID 必须是正整数/);
    assert.doesNotMatch(r.out, /\n\s+at /);
  }
  const withPath = await run([], { ...ESA_CREDS, ESA_API_ENDPOINT: `http://${api.host}/v1/` });
  assert.equal(withPath.status, 1, withPath.out);
  assert.match(withPath.out, /ESA_API_ENDPOINT 只能是协议 \+ 主机名/);
  assert.doesNotMatch(withPath.out, /\n\s+at /);
  assert.equal(api.requests.length, 0);
});

test('purge ESA：错误路径绝不静默成功（4xx/5xx、Code、非 JSON、缺 TaskId 均退 1 且脱敏）', { timeout: 20_000 }, async (t) => {
  const api = await fakeServer([
    {
      httpStatus: 400,
      httpBody: {
        Code: 'InvalidSiteId.NotFound',
        Message: `site ${ESA_CREDS.ESA_SITE_ID} not found for ${ESA_CREDS.ESA_ACCESS_KEY_SECRET}`,
        RequestId: 'req-esa-400',
      },
    },
    { httpStatus: 200, httpBody: 'not json at all' },
    { httpStatus: 200, httpBody: { RequestId: 'req-esa-notask' } },
  ]);
  t.after(api.close);
  const env = { ...ESA_CREDS, ESA_API_ENDPOINT: `http://${api.host}/` };

  const r1 = await run([], env);
  assert.equal(r1.status, 1, r1.out);
  assert.match(r1.out, /InvalidSiteId\.NotFound/);
  assert.match(r1.out, /req-esa-400/);
  assert.doesNotMatch(r1.out, /28501891234|esa-test-secret-value/, '错误摘要必须脱敏 SiteId 与 Secret');
  assert.doesNotMatch(r1.out, /✔/);

  const r2 = await run([], env);
  assert.equal(r2.status, 1, r2.out);
  assert.match(r2.out, /ESA 接口回了非 JSON/);
  assert.doesNotMatch(r2.out, /✔/);

  const r3 = await run([], env);
  assert.equal(r3.status, 1, r3.out);
  assert.match(r3.out, /没有 TaskId/);
  assert.match(r3.out, /req-esa-notask/);
  assert.doesNotMatch(r3.out, /✔/);
  assert.equal(api.requests.length, 3);
});

test('purge 双 CDN 协同：两家均配时全部刷新；一家失败不阻断另一家备份 CDN，最终仍退 1', { timeout: 20_000 }, async (t) => {
  const edgeone = await fakeServer([
    { Response: { JobId: 'job-both', FailedList: [], RequestId: 'eo-1' } },
    { Response: { Error: { Code: 'InternalError', Message: 'eo down' }, RequestId: 'eo-2' } },
  ]);
  const esa = await fakeServer([
    { TaskId: 'esa-both', RequestId: 'esa-1' },
    { TaskId: 'esa-still-ok', RequestId: 'esa-2' },
  ]);
  t.after(edgeone.close);
  t.after(esa.close);

  const env = {
    ...EDGEONE_CREDS,
    ...ESA_CREDS,
    EDGEONE_API_ENDPOINT: `http://${edgeone.host}/`,
    ESA_API_ENDPOINT: `http://${esa.host}/`,
  };

  const okBoth = await run([], env);
  assert.equal(okBoth.status, 0, okBoth.out);
  assert.match(okBoth.out, /JobId job-both/);
  assert.match(okBoth.out, /TaskId esa-both/);

  const partial = await run([], env);
  assert.equal(partial.status, 1, partial.out);
  assert.match(partial.out, /InternalError/);
  assert.match(partial.out, /TaskId esa-still-ok/, 'EdgeOne 报错不应阻断 ESA 备份刷新');
  assert.equal(edgeone.requests.length, 2);
  assert.equal(esa.requests.length, 2);
});
