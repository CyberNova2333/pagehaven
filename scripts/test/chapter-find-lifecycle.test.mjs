// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Pagehaven · 页间 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { chromium } from 'playwright';

const requireSite = createRequire(new URL('../../packages/site/package.json', import.meta.url));
const { build } = requireSite('esbuild');

async function fixture(t) {
  const source = (path) => readFile(new URL('../../' + path, import.meta.url), 'utf8');
  const [find, overlays, ime, fold, normalized] = await Promise.all([
    source('packages/site/src/lib/chapter-find.js'),
    source('packages/site/src/lib/reader/overlays.js'),
    source('packages/site/src/lib/ime-key.js'),
    source('packages/core/src/fold-text.js'),
    build({
      entryPoints: [fileURLToPath(new URL('../../packages/core/src/normalize.js', import.meta.url))],
      bundle: true, format: 'esm', platform: 'browser', write: false, logLevel: 'silent',
    }),
  ]);
  const html = (hasText) => [
    '<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">',
    '<main id="reader"><button id="chapter-find-btn">查找</button>',
    '<aside id="toc" hidden></aside><aside id="settings" hidden></aside>',
    '<section id="chapter-find-popover" hidden><button id="chapter-find-close">关闭</button>',
    '<form id="chapter-find-form" action="/search/" method="get" data-has-text="' + Number(hasText) + '" data-series-id="sample" data-series-title="样例">',
    '<input id="chapter-find-input" name="q"><button type="button" id="chapter-find-clear">清空</button>',
    '<button type="button" id="chapter-find-expand">展开</button><span id="chapter-find-count"></span>',
    '<button type="button" id="chapter-find-prev">前</button><button type="button" id="chapter-find-next">后</button></form>',
    '<div id="chapter-find-groups"><button id="chapter-find-group-prev">前组</button><button id="chapter-find-group-next">后组</button></div>',
    '<p id="chapter-find-status">输入台词</p><ol id="chapter-find-list"></ol>',
    '<div id="chapter-find-more"><a id="chapter-find-series"></a><a id="chapter-find-all"></a></div></section>',
    hasText ? '<div class="page" data-n="2"><div class="text-layer"><span class="box" id="p2b0" data-tn="灯塔">灯塔</span></div></div>' : '',
    '</main><script type="module">',
    'import { mountChapterFind } from "/find.js"; import { createReaderOverlays } from "/overlays.js";',
    'const reader = document.getElementById("reader"); globalThis.jumps = []; globalThis.navigations = [];',
    'reader.galleryReader = { showBubble(hash) { globalThis.jumps.push(hash); } };',
    // 只记录两个外部导航边界；查询、词典、表单事件和面板关闭均使用真实模块。
    'document.getElementById("chapter-find-form").submit = () => globalThis.navigations.push(document.getElementById("chapter-find-input").value);',
    'const overlays = createReaderOverlays(reader, { getSettings: () => ({ mode: "long", fit: "width" }), isEnhanced: () => false, textCopy: { hide() {}, isOpen: () => false } });',
    'overlays.bindFindControls(); mountChapterFind(reader); globalThis.ready = true;',
    '</script>',
  ].join('\n');
  let active;
  const gates = [];
  const server = createServer(async (req, res) => {
    const url = new URL(req.url, 'http://localhost');
    let text;
    if (url.pathname === '/') text = html(url.searchParams.get('text') !== '0');
    else if (url.pathname === '/find.js') text = find
      .replace("'@gallery/core/fold-text'", "'/fold-text.js'")
      .replace("'@gallery/core/normalize'", "'/normalize.js'");
    else if (url.pathname === '/overlays.js') text = overlays.replace("'../ime-key.js'", "'/ime-key.js'");
    else if (url.pathname === '/ime-key.js') text = ime;
    else if (url.pathname === '/fold-text.js') text = fold;
    else if (url.pathname === '/normalize.js') {
      const gate = active;
      gate.requests++;
      gate.requested.resolve();
      await gate.release.promise;
      if (gate.fail) { res.writeHead(503); res.end('unavailable'); return; }
      text = normalized.outputFiles[0].text;
    } else { res.writeHead(404); res.end(); return; }
    res.setHeader('Content-Type', url.pathname === '/' ? 'text/html; charset=utf-8' : 'text/javascript; charset=utf-8');
    res.end(text);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  let browser;
  t.after(async () => {
    for (const gate of gates) gate.release.resolve();
    try { await browser?.close(); }
    finally { await new Promise((resolve) => server.close(resolve)); }
  });
  browser = await chromium.launch();
  return async (subtest, { hasText = true } = {}) => {
    const gate = { requested: Promise.withResolvers(), release: Promise.withResolvers(), requests: 0, fail: false };
    active = gate;
    gates.push(gate);
    const context = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', (error) => errors.push(error.message));
    subtest.after(async () => {
      gate.release.resolve();
      await context.close();
      assert.deepEqual(errors, [], '不得出现未处理页面异常');
    });
    await page.goto('http://127.0.0.1:' + server.address().port + '/?text=' + Number(hasText));
    await page.waitForFunction(() => globalThis.ready);
    await page.locator('#chapter-find-btn').click();
    const input = page.locator('#chapter-find-input');
    return {
      page, input, gate,
      async search(query = '灯塔') {
        await input.fill(query);
        if (hasText) await gate.requested.promise;
      },
      release(fail = false) { gate.fail = fail; gate.release.resolve(); },
      async settled() {
        await page.waitForFunction(() => /本话找到|本话未找到|话内查找加载失败/.test(globalThis.document.getElementById('chapter-find-status').textContent));
        // 查询与提交的 Promise 链均已完成，再读取焦点和导航边界。
        await page.evaluate(() => new Promise((resolve) => globalThis.requestAnimationFrame(resolve)));
      },
      async closeAndReopen() {
        await page.evaluate(() => {
          globalThis.document.getElementById('chapter-find-close').click();
          globalThis.document.getElementById('chapter-find-btn').click();
        });
      },
      snapshot() {
        return page.evaluate(() => ({
          jumps: globalThis.jumps, navigations: globalThis.navigations,
          status: globalThis.document.getElementById('chapter-find-status').textContent,
          count: globalThis.document.getElementById('chapter-find-count').textContent,
          focus: globalThis.document.activeElement.id,
          browsing: globalThis.document.getElementById('chapter-find-popover').classList.contains('browsing-hits'),
        }));
      },
    };
  };
}

test('话内查找：词典晚到、面板周期与失败不得混淆导航', { timeout: 30_000 }, async (t) => {
  const open = await fixture(t);

  await t.test('首次回车等待词典后仍定位当前查询', async (t) => {
    const f = await open(t);
    await f.search();
    await f.input.press('Enter');
    f.release();
    await f.settled();
    const state = await f.snapshot();
    assert.deepEqual(state.jumps, ['#p2b0']);
    assert.deepEqual(state.navigations, []);
    assert.equal(state.count, '1/1');
  });

  await t.test('同任务关闭再打开，旧回车失效且加载结果不抢焦点', async (t) => {
    const f = await open(t);
    await f.search();
    await f.input.press('Enter');
    await f.closeAndReopen();
    f.release();
    await f.settled();
    const state = await f.snapshot();
    assert.deepEqual(state.jumps, []);
    assert.deepEqual(state.navigations, []);
    assert.equal(state.count, '0/1', '结果可以继续加载，但不自动选中');
    assert.equal(state.focus, 'chapter-find-input');
    assert.equal(state.browsing, false);
  });

  await t.test('重开期间再次回车，只执行新周期的提交', async (t) => {
    const f = await open(t);
    await f.search();
    await f.input.press('Enter');
    await f.closeAndReopen();
    await f.input.press('Enter');
    f.release();
    await f.settled();
    assert.deepEqual((await f.snapshot()).jumps, ['#p2b0']);
  });

  await t.test('离站使旧回车失效，即使查找面板仍可见', async (t) => {
    const f = await open(t);
    await f.search();
    await f.input.press('Enter');
    await f.page.evaluate(() => globalThis.dispatchEvent(new globalThis.PageTransitionEvent('pagehide', { persisted: true })));
    assert.equal(await f.page.locator('#chapter-find-popover').isVisible(), true);
    f.release();
    await f.settled();
    const state = await f.snapshot();
    assert.deepEqual(state.jumps, []);
    assert.deepEqual(state.navigations, []);
  });

  await t.test('词典失败保留提示，不把等待中的旧新回车当作无匹配扩搜', async (t) => {
    const f = await open(t);
    await f.search();
    await f.input.press('Enter');
    await f.search('回港');
    await f.input.press('Enter');
    f.release(true);
    await f.settled();
    const state = await f.snapshot();
    assert.match(state.status, /加载失败，请刷新后重试/);
    assert.deepEqual(state.jumps, []);
    assert.deepEqual(state.navigations, []);
    await f.input.press('Enter');
    assert.deepEqual((await f.snapshot()).navigations, [], '失败后的再次提交仍不得误判为无匹配');

    f.release();
    await f.page.reload();
    await f.page.waitForFunction(() => globalThis.ready);
    await f.page.locator('#chapter-find-btn').click();
    await f.search();
    await f.input.press('Enter');
    await f.settled();
    const recovered = await f.snapshot();
    assert.deepEqual(recovered.jumps, ['#p2b0'], '按提示刷新后仍可重新查找并定位');
    assert.deepEqual(recovered.navigations, []);
  });

  await t.test('查询成功且确实无结果时，回车仍可在全作中搜索', async (t) => {
    const f = await open(t);
    await f.search('回港');
    await f.input.press('Enter');
    f.release();
    await f.settled();
    const state = await f.snapshot();
    assert.match(state.status, /本话未找到匹配/);
    assert.deepEqual(state.jumps, []);
    assert.deepEqual(state.navigations, ['回港']);
  });

  await t.test('已知本话没有台词时，可直接扩搜且不加载词典', async (t) => {
    const f = await open(t, { hasText: false });
    await f.search('回港');
    await f.input.press('Enter');
    await f.page.waitForFunction(() => globalThis.navigations.length === 1);
    assert.equal(f.gate.requests, 0);
    assert.deepEqual((await f.snapshot()).navigations, ['回港']);
  });
});
