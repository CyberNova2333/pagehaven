// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Pagehaven · 页间 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
// RAG 工作台浏览器端到端验收（Playwright Chromium）：懒加载、语义跳页、Copy Prompt、CORS SSE + XSS、防剧透与 BYOK 隔离。
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { chromium } from 'playwright';
import { startDemo } from '../demo.mjs';

async function startMockLlmServer(t) {
  const received = [];
  const server = createServer((req, res) => {
    const cors = {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type, Authorization',
    };
    if (req.method === 'OPTIONS') {
      res.writeHead(204, cors);
      res.end();
      return;
    }
    if (req.method === 'POST' && req.url === '/v1/chat/completions') {
      const chunks = [];
      req.on('data', (c) => chunks.push(c));
      req.on('end', () => {
        received.push({
          auth: req.headers.authorization,
          body: JSON.parse(Buffer.concat(chunks).toString('utf8')),
        });
        res.writeHead(200, { ...cors, 'Content-Type': 'text/event-stream; charset=utf-8' });
        res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: '<script>window.__xss=1</script>依据' } }] })}\n\n`);
        res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: '[1]与不存在的[99]。' } }] })}\n\n`);
        res.end('data: [DONE]\n\n');
      });
      return;
    }
    res.writeHead(404, cors);
    res.end();
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  return { port: server.address().port, received };
}

test('RAG 工作台浏览器端到端：懒加载、检索跳页、复制 Prompt、BYOK SSE 安全渲染、防剧透与密钥隔离', { timeout: 120_000 }, async (t) => {
  const demo = await startDemo({ port: 0, rag: true, semanticSearch: true });
  t.after(demo.close);
  const llm = await startMockLlmServer(t);
  const browser = await chromium.launch();
  t.after(() => browser.close());

  const origin = `http://127.0.0.1:${demo.port}`;
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin });
  const page = await context.newPage();

  const pageErrors = [];
  const requestedUrls = [];
  page.on('pageerror', (err) => pageErrors.push(err.message));
  page.on('request', (req) => requestedUrls.push(req.url()));

  // (a) 首屏零 RAG / SQLite 请求
  await page.goto(`${origin}/search/`);
  await page.locator('#search-modes').waitFor({ state: 'visible' });
  assert.equal(requestedUrls.some((u) => /\.sqlite|rag-.*\.bin|chunks\.json/.test(u)), false, '首屏不能加载 SQLite 或向量索引');

  await page.getByRole('link', { name: '剧情问答' }).click();
  await page.locator('#rag-input').waitFor({ state: 'visible' });
  await page.locator('#rag-input').fill('灯塔 回港');
  await page.locator('#rag-form button[type="submit"]').click();
  await page.locator('#rag-results li a[href*="#p"]').first().waitFor({ state: 'visible' });

  assert.equal(requestedUrls.some((u) => u.endsWith('.sqlite')), true, '检索后应按需加载 sqlite');
  assert.equal(requestedUrls.some((u) => /rag-.*\.bin$/.test(u)), true, '开启 semantic_search 时检索后应按需加载向量索引');

  // (b) 零成本复制提问包与剪贴板降级文本框
  await page.locator('#rag-copy-btn').waitFor({ state: 'visible' });
  await page.locator('#rag-copy-btn').click();
  await page.getByText('已复制带原漫出处的提问包，可粘贴到任意 AI 工具。').waitFor();
  const copiedText = await page.evaluate(() => navigator.clipboard.readText());
  assert.ok(copiedText.includes('[1]') && copiedText.includes('灯塔') && copiedText.includes('回港'));

  await page.evaluate(() => {
    navigator.clipboard.writeText = async () => { throw new Error('denied'); };
  });
  await page.locator('#rag-copy-btn').click();
  await page.locator('#rag-copy-fallback').waitFor({ state: 'visible' });
  assert.ok((await page.locator('#rag-copy-fallback').inputValue()).includes('[1]'));

  // (c) 防剧透开关（空进度拦截 -> 写入第 1 话进度放行）
  await page.evaluate(() => {
    for (const k of Object.keys(globalThis.localStorage)) {
      if (k.startsWith('gallery:progress:')) globalThis.localStorage.removeItem(k);
    }
  });
  await page.locator('#rag-spoiler').check();
  await page.getByText(/防剧透已开启且当前没有本地阅读进度/).waitFor();
  assert.equal(await page.locator('#rag-results li').count(), 0);

  await page.evaluate(() => {
    globalThis.localStorage.setItem(
      'gallery:progress:beacon/v1/signal',
      JSON.stringify({ url: '/beacon/v1/signal/', n: 1, ts: Date.now() }),
    );
  });
  await page.locator('#rag-form button[type="submit"]').click();
  await page.locator('#rag-results li a[href*="#p"]').first().waitFor({ state: 'visible' });

  // (d) BYOK CORS SSE 流式回答 + 防 XSS + 出处边界校验
  await page.locator('.rag-byok summary').click();
  await page.locator('#rag-byok-endpoint').fill(`http://127.0.0.1:${llm.port}/v1`);
  await page.locator('#rag-byok-model').fill('mock-model');
  await page.locator('#rag-byok-key').fill('sk-secret-do-not-backup');
  await page.locator('#rag-byok-remember').check();
  await page.locator('#rag-byok-save').click();
  await page.getByText('已保存到本机 localStorage（不会进入书架备份）。').waitFor();

  await page.locator('#rag-ask-btn').click();
  await page.getByText('AI 回答生成完成，点击 [编号] 可直达原漫页码。').waitFor();

  assert.equal(llm.received.length, 1);
  assert.equal(llm.received[0].auth, 'Bearer sk-secret-do-not-backup');
  assert.equal(await page.evaluate(() => globalThis.__xss), undefined);
  assert.equal(await page.locator('#rag-answer script').count(), 0);
  const answerText = await page.locator('#rag-answer').innerText();
  assert.ok(answerText.includes('<script>window.__xss=1</script>'));
  assert.ok(answerText.includes('[99]'));
  assert.equal(await page.locator('#rag-answer a.rag-cite').count(), 1);
  const citeHref = await page.locator('#rag-answer a.rag-cite').first().getAttribute('href');
  assert.match(citeHref, /^\/beacon\/v1\/signal\/#p\d+b\d+$/);

  // 点击 AI 出处引用直接跳页高亮对应气泡
  await page.locator('#rag-answer a.rag-cite').first().click();
  await page.locator('.box.hl').first().waitFor({ state: 'visible' });
  assert.match(new URL(page.url()).hash, /^#p\d+b\d+$/);

  // (e) /library/ 书架备份导出绝不泄露 BYOK 配置或 API Key
  await page.goto(`${origin}/library/`);
  const dlPromise = page.waitForEvent('download');
  await page.getByRole('button', { name: '下载备份' }).click();
  const download = await dlPromise;
  const backupText = await readFile(await download.path(), 'utf8');
  const backupJson = JSON.parse(backupText);
  assert.equal(backupJson.format, 'pagehaven-reading-backup');
  assert.equal(backupText.includes('sk-secret-do-not-backup'), false);
  assert.equal(backupText.includes('pagehaven:rag-byok'), false);
  assert.equal(backupText.includes('mock-model'), false);
  assert.deepEqual(pageErrors, []);
});

test('默认配置（features.rag=false）：/search/ 不输出 RAG 标签与工作台 DOM', { timeout: 60_000 }, async (t) => {
  const demo = await startDemo({ port: 0 });
  t.after(demo.close);
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.goto(`http://127.0.0.1:${demo.port}/search/`);
  await page.locator('#search-modes').waitFor({ state: 'visible' });

  assert.equal(await page.locator('#rag').count(), 0);
  assert.equal(await page.locator('#rag-search').count(), 0);
  const cfg = JSON.parse(await page.locator('#search-config').innerText());
  assert.equal(cfg.features.rag, undefined);
  assert.equal(cfg.rag, undefined);
});
