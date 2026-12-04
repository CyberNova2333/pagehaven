// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Pagehaven · 页间 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
// 真实回环握手验证传输边界；测试证书即时生成，私钥不进入仓库，子进程只收到虚构凭据。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile, chmod } from 'node:fs/promises';
import { createServer as createHttpServer } from 'node:http';
import { createServer as createHttpsServer } from 'node:https';
import { connect as connectTcp } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';

const exec = promisify(execFile);
const moduleUrl = new URL('../lib/r2.mjs', import.meta.url).href;
const hybrid = { minVersion: 'TLSv1.3', maxVersion: 'TLSv1.3', ecdhCurve: 'X25519MLKEM768' };
const classical = { minVersion: 'TLSv1.3', maxVersion: 'TLSv1.3', ecdhCurve: 'X25519' };

// 用独立进程隔离环境代理的启动快照、CA、模块缓存和全局 fetch。
async function requestInChild() {
  const { channel } = await import('node:diagnostics_channel');
  const [endpoint, mode, module] = process.argv.slice(1);
  const connections = [];
  const errors = [];
  channel('undici:client:connected').subscribe(({ socket }) => {
    connections.push({
      protocol: socket.getProtocol?.() ?? null,
      authorized: socket.authorized ?? null,
      group: socket.getEphemeralKeyInfo?.()?.name ?? null,
    });
  });
  channel('undici:client:connectError').subscribe(({ error }) => {
    for (const value of [error?.code, error?.cause?.code]) {
      if (value) errors.push(value);
    }
  });
  try {
    if (mode === 'continuity') {
      const before = await fetch(endpoint + '/before', { signal: AbortSignal.timeout(5000) });
      await before.text();
      const symbols = [Symbol.for('undici.globalDispatcher.1'), Symbol.for('undici.globalDispatcher.2')];
      const dispatchers = symbols.map((key) => globalThis[key]);
      await import(module);
      const after = await fetch(endpoint + '/after', { signal: AbortSignal.timeout(5000) });
      await after.text();
      process.stdout.write(JSON.stringify({
        ok: true,
        beforeStatus: before.status,
        afterStatus: after.status,
        sameDispatchers: symbols.every((key, i) => globalThis[key] === dispatchers[i]),
      }));
      return;
    }
    const { createStorage } = await import(module);
    const client = createStorage({
      endpoint,
      accessKeyId: 'test-access',
      secretAccessKey: 'test-secret',
      timeoutMs: 5000,
    });
    const upload = ['put', 'utf8-put', 'signed-put', 'empty-put', 'empty-post'].includes(mode);
    const empty = mode === 'empty-put' || mode === 'empty-post';
    const body = empty ? new Uint8Array() : mode === 'utf8-put' ? '中文 页面' : new Uint8Array([1, 2, 3, 255]);
    const response = await client.request(mode === 'empty-post' ? 'POST' : upload ? 'PUT' : 'GET', 'test-bucket', 'test-key', upload ? {
      body, ...(mode === 'signed-put' ? { headers: { 'Content-Length': String(body.length) } } : {}),
    } : {});
    process.stdout.write(JSON.stringify({
      ok: true, status: response.status, body: await response.text(), connections, errors,
    }));
  } catch (error) {
    process.stdout.write(JSON.stringify({
      ok: false, message: error.message, status: error.status, connections, errors,
    }));
  }
}

test('存储传输：真实 TLS、代理与其他 fetch 的边界', { timeout: 180_000 }, async (t) => {
  const temp = await mkdtemp(join(tmpdir(), 'pagehaven-r2-tls-'));
  t.after(() => rm(temp, { recursive: true, force: true }));
  const certificates = {};
  for (const [name, hostname] of [['valid', 'localhost'], ['wrong', 'wrong.invalid']]) {
    const keyFile = join(temp, name + '-key.pem');
    const certFile = join(temp, name + '-cert.pem');
    await exec('openssl', [
      'req', '-x509', '-newkey', 'rsa:2048', '-nodes',
      '-keyout', keyFile, '-out', certFile, '-days', '1',
      '-subj', '/CN=' + hostname, '-addext', 'subjectAltName=DNS:' + hostname,
    ], { env: { PATH: process.env.PATH }, timeout: 20_000 });
    await chmod(keyFile, 0o600);
    certificates[name] = { key: await readFile(keyFile), cert: await readFile(certFile) };
  }
  const trustFile = join(temp, 'trust.pem');
  await writeFile(trustFile, Buffer.concat([certificates.valid.cert, certificates.wrong.cert]));
  const proxyPorts = new Set();

  async function openServer(ctx, { secure = true, tls = hybrid, wrongName = false, target } = {}) {
    const options = { ...certificates[wrongName ? 'wrong' : 'valid'], ...tls };
    const server = secure ? createHttpsServer(options) : createHttpServer();
    const sockets = new Set();
    const requests = [];
    const tunnels = [];
    server.on('connection', (socket) => {
      sockets.add(socket);
      socket.on('close', () => sockets.delete(socket));
    });
    // 负例会在 HTTP 请求前关闭 TLS 握手；由请求计数和客户端结果验证。
    server.on('tlsClientError', () => {});
    server.on('request', (req, res) => {
      const entry = { url: req.url, method: req.method, headers: req.headers, viaProxy: proxyPorts.has(req.socket.remotePort) };
      requests.push(entry);
      const chunks = [];
      req.on('data', (chunk) => chunks.push(chunk));
      req.on('end', () => {
        entry.body = Buffer.concat(chunks);
        res.end('storage');
      });
    });
    server.on('connect', (req, socket, head) => {
      tunnels.push({ target: req.url, headers: req.headers });
      if (!target || req.url !== new URL(target.endpoint).host) {
        socket.destroy();
        return;
      }
      // 测试代理只连接本轮创建的回环服务，不能成为任意地址转发器。
      const upstream = connectTcp({ host: '127.0.0.1', port: target.port }, () => {
        const localPort = upstream.localPort;
        proxyPorts.add(localPort);
        upstream.once('close', () => proxyPorts.delete(localPort));
        socket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
        if (head.length) upstream.write(head);
        socket.pipe(upstream).pipe(socket);
      });
      sockets.add(upstream);
      upstream.on('close', () => sockets.delete(upstream));
      upstream.on('error', () => socket.destroy());
      socket.on('error', () => upstream.destroy());
      socket.on('close', () => upstream.destroy());
    });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    ctx.after(async () => {
      for (const socket of sockets) socket.destroy();
      await new Promise((resolve) => server.close(resolve));
    });
    const port = server.address().port;
    return { requests, tunnels, port, endpoint: (secure ? 'https://localhost:' : 'http://127.0.0.1:') + port };
  }

  const cases = [
    { name: '直连只协商混合 TLS 1.3', ok: true },
    { name: '混合 TLS 上传保留正文和唯一正确的 Content-Length', upload: 'put', ok: true },
    { name: '中文正文使用 UTF-8 字节长度上传', upload: 'utf8-put', ok: true },
    { name: '显式签名 Content-Length 的上传保持有效', upload: 'signed-put', ok: true },
    { name: '空对象上传保持 Content-Length 为零', upload: 'empty-put', ok: true },
    { name: '空 POST 请求保持 Content-Length 为零', upload: 'empty-post', ok: true },
    { name: '拒绝仅支持经典组的存储端点', tls: classical, ok: false },
    { name: '拒绝仅支持 TLS 1.2 的存储端点', tls: { maxVersion: 'TLSv1.2' }, ok: false },
    { name: '拒绝不受信任的存储证书', trust: false, ok: false, certError: 'DEPTH_ZERO_SELF_SIGNED_CERT' },
    { name: '受信证书的域名不符仍拒绝', wrongName: true, ok: false, certError: 'ERR_TLS_CERT_ALTNAME_INVALID' },
    { name: 'HTTP CONNECT 代理只收到代理认证，存储签名留在 TLS 内', proxy: 'http', auth: true, ok: true, tunnels: 1 },
    { name: 'HTTPS 代理与存储的两层 TLS 都使用混合组', proxy: 'https', auth: true, ok: true, tunnels: 1 },
    { name: 'HTTPS 代理不支持混合组时不能降级', proxy: 'https', proxyTls: classical, ok: false, tunnels: 0 },
    { name: 'HTTPS 代理只支持 TLS 1.2 时不能降级', proxy: 'https', proxyTls: { maxVersion: 'TLSv1.2' }, ok: false, tunnels: 0 },
    { name: '经混合 HTTPS 代理仍拒绝经典组存储', proxy: 'https', tls: classical, ok: false, tunnels: 1 },
    { name: '经 HTTPS 代理仍校验存储证书域名', proxy: 'https', wrongName: true, ok: false, tunnels: 1, certError: 'ERR_TLS_CERT_ALTNAME_INVALID' },
    { name: 'HTTPS 代理证书域名不符时不发 CONNECT', proxy: 'https', proxyWrongName: true, ok: false, tunnels: 0, certError: 'ERR_TLS_CERT_ALTNAME_INVALID' },
    { name: '不信任 HTTPS 代理证书时不发 CONNECT', proxy: 'https', trust: false, ok: false, tunnels: 0, certError: 'DEPTH_ZERO_SELF_SIGNED_CERT' },
    { name: 'NO_PROXY 绕过代理并保留存储 TLS 约束', proxy: 'https', proxyTls: classical, noProxy: 'localhost', ok: true, tunnels: 0 },
    { name: '未启用环境代理时忽略代理变量', proxy: 'https', proxyTls: classical, enabled: false, ok: true, tunnels: 0 },
    { name: 'NODE_USE_ENV_PROXY 同样保留安全代理传输', proxy: 'http', envFlag: true, ok: true, tunnels: 1 },
    { name: 'HTTP 回环模拟端点不把签名发送给环境代理', secure: false, proxy: 'http', ok: true, tunnels: 0 },
    { name: '导入存储模块前后的普通 fetch 都继续经过原代理', proxy: 'http', continuity: true, ok: true },
    { name: '导入部署验证模块前后的普通 fetch 都继续经过原代理', proxy: 'http', continuity: true, module: 'deploy-ready.mjs', ok: true },
    { name: '导入发布调用链前后的普通 fetch 都继续经过原代理', proxy: 'http', continuity: true, module: 'release.mjs', ok: true },
  ];
  for (const spec of cases) {
    await t.test(spec.name, async (ctx) => {
      const origin = await openServer(ctx, { secure: spec.secure, tls: spec.tls, wrongName: spec.wrongName });
      const proxy = spec.proxy && await openServer(ctx, {
        secure: spec.proxy === 'https', tls: spec.proxyTls, wrongName: spec.proxyWrongName, target: origin,
      });
      const env = { no_proxy: spec.noProxy ?? '' };
      if (spec.trust !== false) env.NODE_EXTRA_CA_CERTS = trustFile;
      if (proxy) {
        const url = new URL(proxy.endpoint);
        if (spec.auth) { url.username = 'proxy-user'; url.password = 'proxy-pass'; }
        env.http_proxy = url.href;
        env.https_proxy = url.href;
      }
      if (spec.envFlag) env.NODE_USE_ENV_PROXY = '1';
      const flags = proxy && spec.enabled !== false && !spec.envFlag ? ['--use-env-proxy'] : [];
      const { stdout } = await exec(process.execPath, [
        ...flags, '--input-type=module', '-e', '(' + requestInChild.toString() + ')()',
        origin.endpoint, spec.continuity ? 'continuity' : (spec.upload ?? 'storage'),
        spec.module ? new URL('../lib/' + spec.module, import.meta.url).href : moduleUrl,
      ], { env, timeout: 15_000, maxBuffer: 100_000 });
      const result = JSON.parse(stdout);
      assert.equal(result.ok, spec.ok, JSON.stringify(result));
      if (spec.continuity) {
        assert.equal(result.beforeStatus, 200);
        assert.equal(result.afterStatus, 200);
        assert.equal(result.sameDispatchers, true, '导入存储模块不得替换其他请求的 dispatcher');
        assert.deepEqual(origin.requests.map((req) => req.url), ['/before', '/after']);
        assert.ok(origin.requests.every((req) => req.viaProxy), '导入前后均须真正走 CONNECT 隧道');
        assert.ok(proxy.tunnels.length > 0);
        return;
      }
      if (spec.ok) {
        assert.equal(result.status, 200);
        assert.equal(result.body, 'storage');
        assert.equal(origin.requests.length, 1);
        assert.match(origin.requests[0].headers.authorization, /^AWS4-HMAC-SHA256 /);
        assert.equal(origin.requests[0].headers['proxy-authorization'], undefined);
        if (spec.upload) {
          const empty = spec.upload === 'empty-put' || spec.upload === 'empty-post';
          const body = empty ? Buffer.alloc(0) : spec.upload === 'utf8-put' ? Buffer.from('中文 页面') : Buffer.from([1, 2, 3, 255]);
          assert.equal(origin.requests[0].method, spec.upload === 'empty-post' ? 'POST' : 'PUT');
          assert.deepEqual(origin.requests[0].body, body);
          assert.equal(origin.requests[0].headers['content-length'], String(body.length));
          assert.equal(origin.requests[0].headers['x-amz-content-sha256'], createHash('sha256').update(body).digest('hex'));
          if (spec.upload === 'signed-put') assert.match(origin.requests[0].headers.authorization, /SignedHeaders=content-length;/);
        }
        if (spec.secure !== false) {
          const tlsConnections = result.connections.filter((connection) => connection.protocol);
          assert.ok(tlsConnections.length >= (spec.proxy === 'https' && spec.tunnels ? 2 : 1));
          for (const connection of tlsConnections) {
            assert.equal(connection.protocol, 'TLSv1.3');
            assert.equal(connection.authorized, true);
            // Node 22 尚不报告混合组名称；服务端也只启用这一组，成功握手仍是实证。
            if (connection.group) assert.equal(connection.group, 'X25519MLKEM768');
          }
        }
      } else {
        assert.equal(result.status, 0);
        assert.match(result.message, /存储 HTTPS/);
        assert.equal(origin.requests.length, 0, 'TLS 校验失败前不得向端点发送存储签名');
        assert.doesNotMatch(result.message, /test-access|test-secret|proxy-user|proxy-pass/);
        if (spec.certError) assert.ok(result.errors.includes(spec.certError), JSON.stringify(result.errors));
      }
      if (proxy) {
        assert.equal(proxy.requests.length, 0, '代理不能收到明文对象请求');
        assert.equal(proxy.tunnels.length, spec.tunnels);
        for (const tunnel of proxy.tunnels) {
          assert.equal(tunnel.headers.authorization, undefined);
          assert.equal(tunnel.headers['x-amz-date'], undefined);
          if (spec.auth) assert.equal(tunnel.headers['proxy-authorization'], 'Basic ' + Buffer.from('proxy-user:proxy-pass').toString('base64'));
        }
      }
    });
  }
});
