// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Pagehaven · 页间 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
import assert from 'node:assert/strict';
import test from 'node:test';
import { chromium } from 'playwright';
import { startDemo } from '../demo.mjs';

test('首次台词检索：无效输入保持轻量，词典与数据库被阻挡时仍并行启动 Wasm', { timeout: 90_000 }, async (t) => {
  const demo = await startDemo({ port: 0 });
  t.after(demo.close);
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  page.setDefaultTimeout(10_000);
  const origin = 'http://127.0.0.1:' + demo.port;
  const queryGate = Promise.withResolvers(), databaseGate = Promise.withResolvers();
  const heavyRequests = [], errors = [];
  const queryPattern = /\/_astro\/(?:query|normalize)\.[^/]+\.js$/;
  const heavyPattern = /(?:\.(?:wasm|sqlite)$|\/_astro\/(?:whole|query|normalize)\.[^/]+\.js$)/;
  let blockedQueries = 0, blockedDatabases = 0;
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('request', (request) => {
    if (heavyPattern.test(new URL(request.url()).pathname)) heavyRequests.push(request.url());
  });
  await page.route('**/*', async (route) => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) {
      errors.push('出现外部请求：' + url.href);
      return route.abort();
    }
    if (queryPattern.test(url.pathname)) {
      blockedQueries++;
      await queryGate.promise;
    } else if (url.pathname.endsWith('.sqlite')) {
      blockedDatabases++;
      await databaseGate.promise;
    }
    return route.continue();
  });

  try {
    await page.goto(origin + '/search/');
    await page.locator('#search-modes').waitFor({ state: 'visible' });
    assert.deepEqual(heavyRequests, [], '空搜索页不下载重型检索资源');
    const input = page.locator('#search-input');
    await input.fill('灯');
    await page.locator('#search-form button').click();
    await page.locator('#search-status').filter({ hasText: '请至少输入 2 个字' }).waitFor();
    assert.deepEqual(heavyRequests, [], '不足两字不加载数据库或引擎');

    // 两个响应一直由门闩持有。若仍是旧的串行链，Wasm 请求根本无法出现。
    const requests = Promise.all([
      page.waitForRequest((request) => queryPattern.test(new URL(request.url()).pathname)),
      page.waitForRequest((request) => new URL(request.url()).pathname.endsWith('.sqlite')),
      page.waitForRequest((request) => new URL(request.url()).pathname.endsWith('.wasm')),
    ]);
    await input.fill('灯塔');
    await page.locator('#search-form button').click();
    const [query, database, wasm] = await requests;
    assert.ok(query.url().startsWith(origin + '/'));
    assert.ok(database.url().startsWith(origin + '/'));
    assert.ok(wasm.url().startsWith(origin + '/'));
    assert.ok(blockedQueries > 0);
    assert.equal(blockedDatabases, 1);
    assert.equal(await page.locator('#search-results a').count(), 0, '依赖尚未齐备时不得生成结果');
    assert.match(await page.locator('#search-status').textContent(), /正在加载台词检索/);
  } finally {
    queryGate.resolve();
    databaseGate.resolve();
  }

  await page.locator('#search-status').filter({ hasText: '找到 1 条台词' }).waitFor();
  const loaded = heavyRequests.slice();
  await page.locator('#search-form button').click();
  await page.locator('#search-status').filter({ hasText: '找到 1 条台词' }).waitFor();
  assert.deepEqual(heavyRequests, loaded, '同页再次检索复用已就绪资源');
  await page.locator('#search-results a').first().click();
  await page.locator('#p1b0.hl').waitFor();
  assert.equal(new URL(page.url()).hash, '#p1b0');
  assert.equal(await page.locator('#p1b0').innerText(), '今晚，灯塔会亮吗？');
  assert.deepEqual(errors, []);
});
