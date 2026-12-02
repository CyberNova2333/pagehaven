// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Pagehaven · 页间 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
import assert from 'node:assert/strict';
import test from 'node:test';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { chromium } from 'playwright';

const catalog = Array.from({ length: 123 }, (_, index) => {
  const id = 's' + String(index + 1).padStart(3, '0');
  return {
    id, title: '样本作品 ' + (index + 1), url: '/' + id + '/', authors: ['样本作者'], coverUrl: null,
    issues: [{ id: 'v', title: '第一卷', chapters: [{ key: id + '/v/c', title: '第一话', url: '/' + id + '/v/c/', pages: 4 }] }],
  };
});

// 直接使用真实浏览器模块；夹具不依赖已有 dist，也不额外运行整站构建。
async function serveFixture(t) {
  const modules = new Map(await Promise.all(['library-controls.js', 'library.js', 'reading-progress.js', 'storage-refresh.js']
    .map(async (name) => ['/lib/' + name, await readFile(new URL('../../packages/site/src/lib/' + name, import.meta.url), 'utf8')])));
  const html = [
    '<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>书架批量回归</title>',
    '<link rel="icon" href="data:,">',
    '<style>[hidden]{display:none!important}body{margin:16px;font:16px sans-serif}',
    'ul{padding:0;list-style:none}.library-item{display:flex;min-height:180px;gap:12px;padding:12px;border-bottom:1px solid}',
    '.library-cover{display:block;min-width:80px;min-height:120px}.library-item-body{flex:1}',
    'button,select,input{font:inherit;padding:8px}a{display:inline-block;padding:8px}</style>',
    '<section id="library-root"><div data-library-toolbar hidden>',
    '<label>阅读状态<select id="library-filter"><option value="all">全部</option><option value="want">想读</option>',
    '<option value="reading">在读</option><option value="read">已读</option></select></label>',
    '<label>查找作品<input id="library-search" type="search"></label>',
    '<label>排列顺序<select id="library-sort"><option value="updated">最近更新书架</option><option value="recent">最近阅读</option></select></label>',
    '<p id="library-count" role="status"></p></div>',
    '<p id="library-storage-note" hidden></p><p id="library-feedback"></p><p id="library-empty"></p>',
    '<ul id="library-list" hidden></ul><button id="library-more" type="button" hidden>显示更多作品</button>',
    '<script id="library-catalog" type="application/json">' + JSON.stringify(catalog) + '</script></section>',
    '<script>globalThis.__libraryDocument=crypto.randomUUID();globalThis.__pageShows=[];',
    'addEventListener("pageshow",event=>globalThis.__pageShows.push(event.persisted));</script>',
    '<script type="module">import {mountLibrary} from "/lib/library-controls.js";',
    'mountLibrary(document.getElementById("library-root"));globalThis.__libraryReady=true;</script></html>',
  ].join('');
  const destination = '<!doctype html><meta charset="utf-8"><link rel="icon" href="data:,"><title>作品入口</title><h1>作品入口</h1>';
  const server = createServer((request, response) => {
    const pathname = new URL(request.url, 'http://localhost').pathname;
    if (modules.has(pathname)) {
      response.setHeader('Content-Type', 'text/javascript; charset=utf-8');
      response.end(modules.get(pathname));
    } else if (pathname === '/library/' || /^\/s\d{3}\/(?:v\/c\/)?$/.test(pathname)) {
      response.setHeader('Content-Type', 'text/html; charset=utf-8');
      response.end(pathname === '/library/' ? html : destination);
    } else {
      response.statusCode = 404;
      response.end();
    }
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  return 'http://127.0.0.1:' + server.address().port;
}

test('书架批量显示：完整筛选与原生非 BFCache 返回', { timeout: 45_000 }, async (t) => {
  const origin = await serveFixture(t);
  const browser = await chromium.launch({ args: ['--disable-features=BackForwardCache'] });
  t.after(() => browser.close());

  for (const action of ['read', 'cover']) {
    await t.test(action === 'read' ? '第二批续读入口返回原位置' : '第二批封面入口返回对应标题', async (t) => {
      const context = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
      t.after(() => context.close());
      await context.addInitScript((catalog) => {
        if (globalThis.location.pathname !== '/library/' || globalThis.sessionStorage.getItem('library-fixture-ready')) return;
        for (const [index, series] of catalog.entries()) {
          globalThis.localStorage.setItem('gallery:library:' + series.id,
            JSON.stringify({ version: 1, status: index < 120 ? 'want' : 'read', updatedAt: 123 - index }));
          const chapter = series.issues[0].chapters[0];
          globalThis.localStorage.setItem('gallery:progress:' + chapter.key,
            JSON.stringify({ url: chapter.url, n: 2, ts: index + 1 }));
        }
        globalThis.sessionStorage.setItem('library-fixture-ready', '1');
      }, catalog);
      const page = await context.newPage();
      page.setDefaultTimeout(10_000);
      const errors = [];
      page.on('pageerror', (error) => errors.push(error.message));
      page.on('console', (message) => { if (message.type() === 'error' || message.type() === 'warning') errors.push(message.text()); });
      page.on('request', (request) => {
        if (new URL(request.url()).origin !== origin) errors.push('出现外部请求：' + request.url());
      });
      await page.goto(origin + '/library/');
      await page.waitForFunction(() => globalThis.__libraryReady && globalThis.__pageShows.length > 0);
      const cards = page.locator('#library-list > li');
      const ids = () => cards.evaluateAll((nodes) => nodes.map((node) => node.dataset.seriesId));
      assert.equal(await cards.count(), 50);
      assert.match(await page.locator('#library-count').textContent(), /共 123 部作品.*显示 50 \/ 123 部/);

      await page.locator('#library-search').fill('123');
      assert.deepEqual(await ids(), ['s123'], '搜索必须覆盖尚未渲染的后续作品');
      await page.locator('#library-search').fill('样本');
      await page.locator('#library-filter').selectOption('read');
      assert.deepEqual(await ids(), ['s121', 's122', 's123'], '状态筛选同样覆盖全目录');
      await page.locator('#library-filter').selectOption('want');
      await page.locator('#library-sort').selectOption('recent');
      assert.equal(await cards.count(), 50);
      assert.equal((await ids())[0], 's120', '最近阅读按全部匹配作品的进度排序');
      await page.evaluate(() => { globalThis.__firstLibraryCard = globalThis.document.querySelector('#library-list > li'); });
      await page.locator('#library-more').click();
      assert.equal(await cards.count(), 100);
      assert.equal(await page.evaluate(() => globalThis.__firstLibraryCard === globalThis.document.querySelector('#library-list > li')), true,
        '加载更多只追加，不重建已有卡片');
      assert.match(await page.locator('#library-count').textContent(), /共 123 部作品.*显示 100 \/ 120 部/);
      const originalIds = await ids();
      assert.equal(new Set(originalIds).size, 100, '追加结果不能重复');
      const target = cards.nth(80);
      assert.equal(await target.getAttribute('data-series-id'), 's040');
      const link = action === 'cover' ? target.locator('.library-cover') : target.locator('[data-library-action="read"]');
      const href = await link.getAttribute('href');
      assert.equal(href, action === 'cover' ? '/s040/' : '/s040/v/c/#p2');
      const documentId = await page.evaluate(() => globalThis.__libraryDocument);
      await Promise.all([page.waitForURL(new URL(href, origin).href), link.click()]);
      assert.equal(await page.locator('h1').textContent(), '作品入口');

      await page.goBack();
      await page.waitForFunction(() => globalThis.__libraryReady && globalThis.__pageShows.length > 0);
      assert.notEqual(await page.evaluate(() => globalThis.__libraryDocument), documentId, '必须重建文档，不能仅依赖 BFCache 中的旧 DOM');
      assert.deepEqual(await page.evaluate(() => globalThis.__pageShows), [false], '返回必须经过非 BFCache 加载');
      assert.equal(await page.locator('#library-search').inputValue(), '样本');
      assert.equal(await page.locator('#library-filter').inputValue(), 'want');
      assert.equal(await page.locator('#library-sort').inputValue(), 'recent');
      assert.deepEqual(await ids(), originalIds, '返回恢复相同筛选顺序及已展开的 100 条');
      const expectedAction = action === 'cover' ? 'title' : 'read';
      assert.deepEqual(await page.evaluate(() => {
        const active = globalThis.document.activeElement;
        return { id: active.closest('[data-series-id]')?.dataset.seriesId, action: active.dataset.libraryAction };
      }), { id: 's040', action: expectedAction });
      const rect = await page.locator('[data-series-id="s040"] [data-library-action="' + expectedAction + '"]').boundingBox();
      assert.ok(rect && rect.y >= 0 && rect.y + rect.height <= 844, '原入口恢复到可见区域');
      await page.locator('#library-more').click();
      assert.equal(await cards.count(), 120, '返回后仍可继续追加余下作品');
      assert.equal(await page.locator('#library-more').isHidden(), true);
      await page.locator('#library-search').fill('不存在');
      assert.equal(await cards.count(), 0);
      assert.equal(await page.locator('#library-empty').isVisible(), true);
      assert.equal(await page.locator('#library-more').isHidden(), true);
      assert.deepEqual(errors, [], '不应出现浏览器异常、告警或外部请求');
    });
  }
});
