// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Pagehaven · 页间 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createServer } from 'node:http';
import { readFile, readdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve, relative, sep, extname } from 'node:path';
import { gzipSync } from 'node:zlib';
import { chromium } from 'playwright';
import { exportPublicDemo } from '../demo.mjs';

test('公开样本站仅包含原创示例、同源素材、静态检索与许可，保留实际浏览器阅读功能', { timeout: 90_000 }, async (t) => {
  const temp = await mkdtemp(join(tmpdir(), 'pagehaven-public-demo-test-'));
  t.after(() => rm(temp, { recursive: true, force: true }));
  const out = process.env.PUBLIC_DEMO_DIR ? resolve(process.env.PUBLIC_DEMO_DIR) : join(temp, 'site');
  if (!process.env.PUBLIC_DEMO_DIR) await exportPublicDemo(out);
  assert.equal((await readFile(join(out, 'CNAME'), 'utf8')).trim(), 'pagehaven.cbnv.me');
  const index = await readFile(join(out, 'index.html'), 'utf8');
  assert.match(index, /在线体验/);
  assert.match(index, /潮汐手记/);
  assert.match(index, /noindex/);
  assert.match(index, /docs\.cbnv\.me\/pagehaven\//);
  const info = JSON.parse(await readFile(join(out, 'demo-info.json'), 'utf8'));
  assert.equal(info.mode, 'native');
  assert.match(info.sourceCommit, /^[0-9a-f]{40}$/);
  const files = await readdir(out, { recursive: true, withFileTypes: true });
  assert.deepEqual(files.filter(f => f.isFile() && f.name.endsWith('.webp')).map(f => relative(out, join(f.parentPath, f.name)).split(sep).join('/')).sort(), ['img/beacon/cover-f7071d5a9cee.webp', 'img/beacon/v1/signal/1-f7071d5a9cee.webp', 'img/beacon/v1/signal/2-34a3b6369c1f.webp']);
  assert.equal(files.filter(f => f.isFile() && f.name.endsWith('.sqlite')).length, 1);
  assert.ok(!files.some(f => f.isSymbolicLink() || ['.git', '.env', '_headers', '_redirects', 'manifest.json', 'wrangler.jsonc'].includes(f.name)));
  assert.ok(files.some(f => f.name === 'LICENSE.txt'));
  const mime = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.wasm': 'application/wasm', '.webp': 'image/webp', '.woff2': 'font/woff2', '.svg': 'image/svg+xml' };
  const server = createServer(async (req, res) => {
    try {
      let pathname = new URL(req.url, 'http://localhost').pathname;
      if (pathname.endsWith('/')) pathname += 'index.html';
      const file = resolve(out, '.' + pathname);
      if (!file.startsWith(out + sep)) throw new Error('path');
      const body = await readFile(file);
      const headers = { 'Content-Type': mime[extname(file)] ?? 'application/octet-stream' };
      if (extname(file) === '.sqlite') {
        // 静态托管按压缩体长度发送整库，浏览器的 Fetch 流提供解压后的字节。
        const compressed = gzipSync(body);
        res.writeHead(200, { ...headers, 'Content-Encoding': 'gzip', 'Content-Length': compressed.length }).end(compressed);
      } else {
        res.writeHead(200, headers).end(body);
      }
    } catch { if (!res.headersSent) res.writeHead(404); res.end(); }
  });
  await new Promise((ok, fail) => server.once('error', fail).listen(0, '127.0.0.1', ok));
  t.after(() => { server.closeAllConnections(); return new Promise(ok => server.close(ok)); });
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  const origin = 'http://127.0.0.1:' + server.address().port;
  const errors = [];
  page.on('pageerror', e => errors.push(String(e)));
  await page.route('**/*', route => {
    if (!route.request().url().startsWith(origin + '/')) { errors.push('外部请求：' + route.request().url()); return route.abort(); }
    return route.continue();
  });
  await page.goto(origin + '/beacon/v1/signal/', { waitUntil: 'networkidle' });
  await page.waitForFunction(() => globalThis.document.getElementById('reader')?.galleryReader?.getState().page === 1);
  await page.evaluate(() => globalThis.document.getElementById('reader').galleryReader.showPage(2));
  await page.waitForFunction(() => globalThis.document.getElementById('reader')?.galleryReader?.getState().page === 2);
  await page.locator('#p2[data-image-state="loaded"]').waitFor();
  assert.equal(await page.locator('#p2 img').evaluate(img => img.naturalWidth), 800);
  await page.goto(origin + '/search/', { waitUntil: 'networkidle' });
  await page.getByRole('link', { name: '搜台词', exact: true }).click();
  await page.locator('#search-input').fill('灯塔');
  const fetched = page.waitForResponse(r => r.url().endsWith('.sqlite'));
  await page.locator('#search-form button').click();
  const dbResponse = await fetched;
  assert.equal(dbResponse.status(), 200);
  assert.equal(await dbResponse.headerValue('content-encoding'), 'gzip');
  const encodedSize = Number(await dbResponse.headerValue('content-length'));
  const { db } = JSON.parse(await page.locator('#search-config').textContent());
  assert.ok(encodedSize > 0 && encodedSize < db.release.size);
  const resultStatus = page.locator('#search-status').filter({ hasText: /找到|没有匹配|暂不可用/ });
  await resultStatus.waitFor();
  assert.match(await resultStatus.textContent(), /找到 1 条台词/);
  await page.locator('#search-results a').first().click();
  await page.locator('#p1b0.hl').waitFor();
  assert.equal(await page.locator('#p1b0').innerText(), '今晚，灯塔会亮吗？');
  assert.deepEqual(errors, []);
});
