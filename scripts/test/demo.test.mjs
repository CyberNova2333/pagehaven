// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Pagehaven · 页间 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
import assert from 'node:assert/strict';
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { connect } from 'node:net';
import { once } from 'node:events';
import { join } from 'node:path';
import test from 'node:test';
import { chromium } from 'playwright';
import { parse, stringify } from 'yaml';
import { parseByteRange, parseDemoArgs, startDemo } from '../demo.mjs';

// 手机入口经由真实可见控件进入共享控制器；不调用桥接绕过 UI。
async function openMobileMenu(page) {
  if (await page.locator('#mobile-close-btn').isVisible()) return;
  await page.locator('#mobile-menu-btn').tap();
}
async function closeMobileMenu(page) {
  if (await page.locator('#mobile-close-btn').isVisible()) await page.locator('#mobile-close-btn').tap();
}
async function mobileAction(page, action) {
  await openMobileMenu(page);
  await page.locator('#mobile-' + action + '-btn').tap();
}
async function setMobileMode(page, mode) {
  await mobileAction(page, 'settings');
  await page.locator('#settings input[name="reader-mode"][value="' + mode + '"]').check();
  await page.locator('#mobile-settings-close').tap();
}
async function mobileTurn(page, delta) {
  await openMobileMenu(page);
  await page.locator(delta > 0 ? '#mobile-page-next' : '#mobile-page-prev').tap();
}

test('关闭本地预览会释放浏览器预连接，重复关闭可等待同一次清理', { timeout: 30_000 }, async (t) => {
  const demo = await startDemo({ port: 0 });
  const socket = connect(demo.port, '127.0.0.1');
  t.after(() => { socket.destroy(); return demo.close(); });
  await once(socket, 'connect');
  const disconnected = once(socket, 'close');
  const closing = demo.close();
  assert.equal(demo.close(), closing);
  await Promise.all([closing, disconnected]);
});

test('阅读器同步入口：延迟加载增强模块时仍能首次定位和建立桥接', { timeout: 60_000 }, async (t) => {
  const demo = await startDemo({ port: 0 });
  t.after(demo.close);
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  let blocked = 0;
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  await page.route(/\/_astro\/[^?]+\.js(?:\?.*)?$/, async (route) => {
    blocked++;
    await gate;
    await route.continue();
  });
  try {
    const origin = 'http://127.0.0.1:' + demo.port;
    await page.goto(origin + '/beacon/v1/signal/#p2b0', { waitUntil: 'commit' });
    await page.waitForFunction(() => globalThis.document.getElementById('reader')?.galleryReader?.getState().page === 2);
    assert.ok(blocked > 0, '必须实际延迟站点模块请求');
    const state = await page.evaluate(() => {
      const doc = globalThis.document;
      return {
        readyState: doc.readyState,
        bridge: Object.keys(doc.getElementById('reader').galleryReader).sort(),
        pages: [...doc.querySelectorAll('.page.current')].map((p) => p.id),
        bubble: doc.querySelector('.box.hl')?.id,
      };
    });
    assert.notEqual(state.readyState, 'complete');
    assert.deepEqual(state.bridge, ['closePanels', 'getState', 'goPhysical', 'hasBlockingOverlay', 'isEnhanced',
      'refresh', 'setCompactLayout', 'setEnhancement', 'showBubble', 'showPage', 'subscribe', 'turnToPage', 'updateLayout']);
    assert.deepEqual(state.pages, ['p2']);
    assert.equal(state.bubble, 'p2b0');
  } finally {
    release();
  }
  await page.waitForLoadState('load');
  assert.equal(await page.locator('.page.current').getAttribute('id'), 'p2');
});

test('阅读器布局契约：手机、平板与桌面的模式、锚点和无脚本 DOM', { timeout: 120_000 }, async (t) => {
  const demo = await startDemo({ port: 0 });
  t.after(demo.close);
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const url = 'http://127.0.0.1:' + demo.port + '/beacon/v1/signal/';
  const cases = [
    { name: '手机竖屏单页', width: 390, height: 844, touch: true, mode: 'single' },
    { name: '手机竖屏保留双页偏好', width: 390, height: 844, touch: true, mode: 'double' },
    { name: '手机横屏单页', width: 844, height: 390, touch: true, mode: 'single' },
    { name: '平板竖屏双页', width: 820, height: 1180, touch: true, mode: 'double' },
    { name: '平板横屏 RTL 双页', width: 1180, height: 820, touch: true, mode: 'double', dir: 'rtl' },
    { name: '平板长条', width: 820, height: 1180, touch: true, mode: 'long' },
    { name: '桌面沉浸双页', width: 1440, height: 900, touch: false, mode: 'double' },
    { name: '手机无脚本', width: 390, height: 844, touch: true },
    { name: '平板无脚本', width: 820, height: 1180, touch: true },
    { name: '桌面无脚本', width: 1440, height: 900, touch: false },
  ];
  for (const { name, width, height, touch, mode, dir = 'ltr' } of cases) {
    const mobile = Boolean(mode && touch && width <= 1024);
    const effectiveMode = mobile && width < 800 && mode === 'double' ? 'single' : mode;
    const context = await browser.newContext({
      viewport: { width, height }, isMobile: touch, hasTouch: touch,
      javaScriptEnabled: Boolean(mode), reducedMotion: 'reduce',
    });
    try {
      const page = await context.newPage();
      const errors = [];
      page.on('pageerror', (error) => errors.push(error.message));
      if (mode) await page.addInitScript(({ mode, dir }) => {
        globalThis.localStorage.setItem('gallery:reader:settings', JSON.stringify({ mode, dir, fit: 'screen' }));
      }, { mode, dir });
      await page.goto(url + '#p2b0');
      if (mobile) await page.locator('#mobile-menu-btn').waitFor({ state: 'visible' });
      if (mode) {
        await page.locator('#p2b0.hl').waitFor({ state: 'visible' });
        if (mode === 'long') await page.waitForFunction(() => {
          const key = 'gallery:progress:beacon/v1/signal';
          return JSON.parse(globalThis.localStorage.getItem(key))?.n === 2;
        });
      } else await page.locator('#p2b0:target').waitFor({ state: 'visible' });
      const actual = await page.evaluate(async () => {
        const doc = globalThis.document;
        const reader = doc.getElementById('reader');
        const pages = [...reader.querySelectorAll('.reader-pages > .page')];
        const visible = (el) => el.getBoundingClientRect().width > 0 && el.getBoundingClientRect().height > 0;
        const box = doc.getElementById('p2b0');
        const css = globalThis.getComputedStyle(box);
        // :target 的颜色有短暂过渡，检查样式终态，不靠固定 sleep。
        void css.outlineColor;
        await Promise.all(box.getAnimations().map((animation) => animation.finished.catch(() => {})));
        const rect = (el) => {
          const { x, y, width, height } = el.getBoundingClientRect();
          return { x, y, width, height };
        };
        const ids = [...reader.querySelectorAll('[id]')].map((el) => el.id);
        return {
          state: reader.galleryReader?.getState() ?? null,
          idsUnique: new Set(ids).size === ids.length,
          validControls: [...reader.querySelectorAll('[aria-controls]')].every((el) =>
            el.getAttribute('aria-controls').split(/\s+/).every((id) => doc.getElementById(id))),
          visiblePages: pages.filter(visible).map((el) => el.id),
          pageRects: pages.map(rect),
          imageRects: pages.map((el) => rect(el.querySelector('img'))),
          boxRect: rect(box),
          nativeTarget: box.matches(':target'),
          highlight: globalThis.getComputedStyle(box).outlineWidth,
          outlineColor: globalThis.getComputedStyle(box).outlineColor,
          selection: globalThis.getComputedStyle(box).userSelect,
          toolbar: visible(reader.querySelector('.pager')),
          arrows: ['stage-left', 'stage-right'].map((id) => rect(doc.getElementById(id))),
          longTools: visible(doc.getElementById('long-tools')),
          overflow: doc.documentElement.scrollWidth > globalThis.innerWidth,
          scopeAttrs: [...pages, ...reader.querySelectorAll('.box')].some((el) =>
            [...el.attributes].some((a) => a.name.startsWith('data-astro-cid'))),
          directPage: box.closest('.page')?.id,
          findParent: doc.getElementById('chapter-find-btn')?.parentElement?.id,
          findInPager: Boolean(doc.getElementById('chapter-find-btn')?.closest('.pager')),
          mobileBadge: visible(doc.getElementById('mobile-menu-btn')),
          bookmarksParent: doc.getElementById('reader-bookmarks')?.parentElement?.id,
        };
      });
      assert.deepEqual(errors, [], name);
      assert.equal(actual.idsUnique, true, name + '：DOM ID 唯一');
      assert.equal(actual.validControls, true, name + '：aria-controls 目标存在');
      assert.equal(actual.scopeAttrs, false, name + '：页和气泡不能引入逐节点作用域属性');
      assert.equal(actual.directPage, 'p2', name);
      assert.equal(actual.selection, 'text', name);
      assert.equal(actual.overflow, false, name + '：不应横向溢出');
      assert.equal(actual.highlight, '2px', name + '：原生或增强高亮');
      assert.notEqual(actual.outlineColor, 'rgba(0, 0, 0, 0)', name);
      const frame = actual.imageRects[1], box = actual.boxRect;
      assert.ok(box.x >= frame.x && box.y >= frame.y && box.x + box.width <= frame.x + frame.width + 1 &&
        box.y + box.height <= frame.y + frame.height + 1, name + '：台词框仍在漫画图内');
      if (!mode) {
        assert.equal(actual.state, null, name);
        assert.equal(actual.nativeTarget, true, name);
        assert.deepEqual(actual.visiblePages, ['p1', 'p2'], name);
        assert.equal(actual.toolbar, false, name);
      } else {
        assert.equal(actual.state.requestedPage, 2, name);
        assert.equal(actual.state.preferredMode, mode, name + '：保留读者选择');
        assert.equal(actual.state.mode, effectiveMode, name);
        assert.equal(actual.mobileBadge, mobile, name);
        if (mobile) {
          assert.equal(actual.toolbar, false, name + '：使用手机专用控制');
          assert.ok(actual.arrows.every((r) => r.width === 0 && r.height === 0), name);
          assert.equal(actual.longTools, false, name);
          assert.equal(actual.findInPager, true, name + '：共享搜索所有者不搬进隐藏长条工具');
          assert.equal(actual.bookmarksParent, 'reader', name);
        }
        if (effectiveMode === 'single') {
          assert.deepEqual(actual.visiblePages, ['p2'], name);
          if (!mobile && width < 768) assert.ok(actual.arrows.every((r) => r.y >= actual.pageRects[1].y + actual.pageRects[1].height), name);
        } else if (effectiveMode === 'double') {
          assert.deepEqual(actual.visiblePages, ['p1', 'p2'], name);
          const [p1, p2] = actual.pageRects;
          assert.ok(dir === 'rtl' ? p1.x > p2.x : p1.x < p2.x, name + '：跨页方向');
          assert.ok(Math.abs(p1.y - p2.y) < 2, name + '：同一跨页');
          if (!touch) assert.ok(actual.imageRects.every((r) => r.height >= height - 4), name + '：沉浸式顶满视口');
        } else {
          assert.deepEqual(actual.visiblePages, ['p1', 'p2'], name);
          assert.ok(actual.pageRects[1].y > actual.pageRects[0].y, name);
          if (!mobile) {
            assert.equal(actual.longTools, true, name);
            assert.equal(actual.findParent, 'long-tools', name);
            assert.equal(actual.bookmarksParent, 'long-jump-panel', name);
          }
        }
      }
    } finally {
      await context.close();
    }
  }
});

test('本地样本站：手机视口从台词跳到气泡，翻页后由首页续读', { timeout: 120_000 }, async (t) => {
  const demo = await startDemo({ port: 0 });
  t.after(demo.close);
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  const origin = 'http://127.0.0.1:' + demo.port;
  const external = [];
  const failures = [];
  page.on('pageerror', (error) => failures.push(error.message));
  await page.route('**/*', (route) => {
    if (new URL(route.request().url()).origin === origin) return route.continue();
    external.push(route.request().url());
    return route.abort();
  });
  await page.goto(origin + '/search/');
  await page.getByRole('link', { name: '找作品' }).click();
  await page.locator('#meta-q').fill('不存在的作品');
  await page.getByText('没有匹配的作品', { exact: true }).waitFor();
  await page.locator('#meta-q').fill('归航灯');
  await page.locator('#meta-results a[href="/beacon/"]').waitFor();
  assert.equal(await page.locator('#meta-results a').innerText(), '潮汐手记');
  await page.getByRole('link', { name: '搜台词', exact: true }).click();
  await page.locator('#search-input').fill('灯塔');
  const fetched = page.waitForResponse((r) => r.url().endsWith('.sqlite'));
  await page.locator('#search-form button').click();
  const db = await fetched;
  assert.equal(db.status(), 200);
  assert.equal((await db.body()).subarray(0, 16).toString(), 'SQLite format 3\0');
  await page.locator('#search-results a').first().click();
  const chapter = '/beacon/v1/signal/';
  assert.equal(new URL(page.url()).hash, '#p1b0');
  await page.locator('#p1b0.hl').waitFor();
  assert.equal(await page.locator('#p1b0').innerText(), '今晚，灯塔会亮吗？');
  await page.locator('#p1[data-image-state="loaded"]').waitFor();
  await mobileTurn(page, 1);
  await page.locator('#p2[data-image-state="loaded"]').waitFor();
  assert.equal(await page.locator('#p2 img').evaluate((img) => img.naturalWidth), 800);
  await openMobileMenu(page);
  await page.locator('.mobile-reader-top a').tap();
  await page.locator('a[href="/"]').first().click();
  const resume = page.locator('#continue-list a');
  await resume.waitFor();
  assert.equal(await resume.getAttribute('href'), chapter + '#p2');
  await resume.click();
  await page.waitForFunction(() => globalThis.document.querySelector('#reader')?.galleryReader?.getState().page === 2);
  assert.deepEqual(external, []);
  assert.deepEqual(failures, []);
});

test('台词链接：从画面复制气泡，在新浏览器直接定位，剪贴板受限时可手动复制', { timeout: 120_000 }, async (t) => {
  const demo = await startDemo({ port: 0 });
  t.after(demo.close);
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const origin = 'http://127.0.0.1:' + demo.port;
  const chapter = origin + '/beacon/v1/signal/';
  const page = await browser.newPage({ viewport: { width: 320, height: 640 }, isMobile: true, hasTouch: true });
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write'], { origin });
  await page.goto(chapter + '?from=shelf#p2');
  await page.locator('#p2[data-image-state="loaded"]').waitFor();
  await mobileAction(page, 'text');
  await closeMobileMenu(page);
  await page.locator('#p2b0').tap();
  const share = page.getByRole('button', { name: '复制台词链接' });
  assert.equal(await share.isVisible(), true);
  const view = () => page.evaluate(() => [globalThis.location.href, globalThis.history.length, globalThis.scrollY]);
  const before = await view();
  await share.tap();
  await page.getByRole('button', { name: '链接已复制' }).waitFor();
  const link = await page.evaluate(() => navigator.clipboard.readText());
  assert.equal(link, chapter + '#p2b0');
  assert.deepEqual(await view(), before);

  const recipient = await browser.newPage();
  await recipient.goto(link);
  await recipient.locator('#p2.current #p2b0.hl').waitFor();
  assert.equal(await recipient.locator('#p2b0').innerText(), '看，回港的信号！');
  await recipient.context().grantPermissions(['clipboard-read', 'clipboard-write'], { origin });
  await recipient.locator('#p2b0').evaluate((box) => {
    globalThis.getSelection().setBaseAndExtent(box.firstChild, 2, box.firstChild, 4);
    box.dispatchEvent(new globalThis.MouseEvent('mouseup', { bubbles: true }));
  });
  assert.equal(await recipient.locator('#text-copy-preview').innerText(), '回港');
  await recipient.getByRole('button', { name: '复制文字', exact: true }).click();
  await recipient.getByRole('button', { name: '已复制 ✓' }).waitFor();
  assert.equal(await recipient.evaluate(() => navigator.clipboard.readText()), '回港');
  await recipient.getByRole('button', { name: '复制台词链接' }).click();
  await recipient.getByRole('button', { name: '链接已复制' }).waitFor();
  assert.equal(await recipient.evaluate(() => navigator.clipboard.readText()), link);

  await page.evaluate(() => {
    navigator.clipboard.writeText = () => new Promise((_, reject) => { globalThis.rejectCopy = reject; });
    globalThis.document.execCommand = () => false;
  });
  await page.locator('#text-copy-link').tap();
  await page.getByRole('button', { name: '关闭文字浮窗' }).tap();
  await mobileTurn(page, -1);
  await closeMobileMenu(page);
  await page.locator('#p1b0').tap();
  await page.evaluate(() => {
    globalThis.rejectCopy(new Error('旧气泡的复制请求已拒绝'));
    navigator.clipboard.writeText = async () => { throw new Error('读者已禁用剪贴板'); };
  });
  const manual = page.getByRole('textbox', { name: '手动复制台词链接' });
  assert.equal(await manual.isVisible(), false);
  await share.tap();
  await manual.waitFor();
  assert.deepEqual(await manual.evaluate((el) => [
    el.value, el.value.slice(el.selectionStart, el.selectionEnd), el === el.ownerDocument.activeElement,
  ]), [chapter + '#p1b0', chapter + '#p1b0', true]);
  await page.getByRole('button', { name: '关闭文字浮窗' }).tap();
  await page.locator('#p1b0').tap();
  assert.equal(await manual.isVisible(), false);
  assert.equal(await share.isVisible(), true);
});

test('手机书库排版：放大默认字号后仍能浏览、搜索并管理收藏', { timeout: 120_000 }, async (t) => {
  const demo = await startDemo({ port: 0 });
  t.after(demo.close);
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const origin = 'http://127.0.0.1:' + demo.port;
  const viewport = { width: 320, height: 568 };
  async function type(page, selector) {
    return page.locator(selector).first().evaluate((el) => {
      const style = globalThis.getComputedStyle(el);
      return { size: parseFloat(style.fontSize), weight: Number(style.fontWeight) };
    });
  }
  async function checkPage(page, font, body, caption, readingText) {
    const heading = await type(page, 'main h1');
    const entry = await type(page, body);
    const meta = await type(page, caption);
    const text = await type(page, readingText);
    assert.ok(heading.size > entry.size && heading.weight > meta.weight, page.url() + ' 主标题层级');
    assert.ok(entry.size >= font, body + ' 应随默认字号放大');
    assert.ok(meta.size >= font * .8 && meta.size < entry.size, caption + ' 应可读且与正文区分');
    assert.ok(text.size >= font, readingText + ' 应随默认字号放大');
    const width = await page.evaluate(() => globalThis.document.documentElement.scrollWidth);
    assert.ok(width <= viewport.width, page.url() + ' 页面宽度 ' + width);
  }
  const desktop = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  await desktop.goto(origin + '/search/');
  const wideInput = await type(desktop, '#search-input');
  await desktop.setViewportSize(viewport);
  assert.deepEqual(await type(desktop, '#search-input'), wideInput, '细指针缩窄窗口沿用桌面排版');
  for (const font of [16, 24, 32]) {
    const context = await browser.newContext({ viewport, isMobile: true, hasTouch: true });
    const page = await context.newPage();
    const cdp = await context.newCDPSession(page);
    await cdp.send('Page.setFontSizes', { fontSizes: { standard: font, fixed: font } });
    await page.goto(origin);
    await checkPage(page, font, '.series-title', '.series-meta', '.hero .lede');
    await page.locator('.series-card').first().tap();
    if (font === 32) {
      const fullTitleFits = await page.locator('.series-body h1').evaluate((heading) => {
        const title = '潮汐手记' + 'LighthouseChronicles'.repeat(12);
        heading.textContent = title;
        heading.ownerDocument.querySelector('.crumb-current').textContent = title;
        const range = heading.ownerDocument.createRange();
        range.selectNodeContents(heading);
        const lines = [...range.getClientRects()];
        const box = heading.getBoundingClientRect();
        // 字形边界可略高于行框，用行中心辨别是否整行被截断。
        return lines.length > 1 && lines.every((line) => line.left >= box.left - 1 && line.right <= box.right + 1
          && line.top + line.height / 2 < box.bottom);
      });
      assert.ok(fullTitleFits, '超长书名在作品正文完整换行');
    }
    await page.locator('[data-library-add]').tap({ timeout: 5000 });
    await checkPage(page, font, '.row-title', '.meta', '[data-library-status]');
    await page.locator('[data-library-status]').selectOption({ label: '在读' });

    await page.goto(origin + '/search/');
    assert.ok((await type(page, '#search-input')).size > wideInput.size, '手机输入框使用独立字号');
    const active = await type(page, '#lines');
    const other = await type(page, '#titles');
    assert.ok(active.weight > other.weight && other.size >= font * .85, '当前搜索类型更醒目，切换入口随字号放大');
    await page.locator('#search-input').fill('灯塔');
    await page.locator('#search-form button').tap();
    await page.locator('#search-results a').first().waitFor();
    await checkPage(page, font, '#search-results a', '#search-results small', '#search-input');
    await page.locator('#titles').tap();
    await page.locator('#meta-q').fill('归航灯');
    await page.locator('#meta-form button').tap();
    await page.locator('#meta-results a').first().waitFor();
    await checkPage(page, font, '#meta-results a', '#meta-results small', '#meta-q');

    await page.goto(origin + '/library/');
    await page.locator('#library-search').fill('潮汐');
    const row = page.locator('.library-item').filter({ hasText: '潮汐手记' });
    await row.waitFor();
    assert.equal(await row.locator('select option:checked').textContent(), '在读');
    await checkPage(page, font, '.library-item h2', '.library-item-body .muted', '#library-search');
    await context.close();
  }
});

test('首页精选作品：首次一键开读，从另一标签翻页后可直接续读，无脚本也能打开第一话', { timeout: 120_000 }, async (t) => {
  const demo = await startDemo({ port: 0 });
  t.after(demo.close);
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const origin = 'http://127.0.0.1:' + demo.port;
  const chapter = origin + '/beacon/v1/signal/';
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  const home = await context.newPage();
  await home.goto(origin);
  const readerTab = await context.newPage();
  await readerTab.goto(origin);
  await readerTab.getByRole('link', { name: '开始阅读' }).tap();
  await readerTab.waitForURL(chapter);
  await mobileTurn(readerTab, 1);
  await readerTab.locator('#p2.current').waitFor();
  const resume = home.getByRole('link', { name: '继续阅读：晚潮' });
  await resume.waitFor();
  await resume.tap();
  await home.waitForURL(chapter + '#p2');
  await home.locator('#p2.current').waitFor();

  const staticPage = await browser.newPage({ javaScriptEnabled: false });
  await staticPage.goto(origin);
  await staticPage.getByRole('link', { name: '开始阅读' }).press('Enter');
  await staticPage.waitForURL(chapter);
  assert.equal(await staticPage.getByRole('img', { name: '晚潮 第 1 页' }).isVisible(), true);
});

test('本期目录：按话显示阅读页码，从本期最近一话续读，清空进度后恢复静态入口', { timeout: 120_000 }, async (t) => {
  const dataDir = await mkdtemp(join(tmpdir(), 'pagehaven-issue-reading-'));
  t.after(() => rm(dataDir, { recursive: true, force: true }));
  await cp(new URL('../demo/data/', import.meta.url), dataDir, { recursive: true });
  const meta = join(dataDir, 'meta/beacon.yaml');
  const series = parse(await readFile(meta, 'utf8'));
  const issue = series.issues[0];
  const first = issue.chapters[0];
  issue.chapters.push({ id: 'return', number: 2, title: '归航', pages: [...first.pages, { ...first.pages[0], n: 3 }] });
  series.issues.push({ id: 'v2', number: 2, title: '远海', chapters: [first] });
  await writeFile(meta, stringify(series, { aliasDuplicateObjects: false }));
  const demo = await startDemo({ port: 0, dataDir });
  t.after(demo.close);
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const origin = 'http://127.0.0.1:' + demo.port;
  const volume = '/beacon/v1/';
  const chapter = volume + 'return/';
  const context = await browser.newContext({ viewport: { width: 320, height: 640 }, isMobile: true, hasTouch: true });
  const catalog = await context.newPage();
  await catalog.goto(origin + volume);
  const action = catalog.locator('#start-reading');
  const row = catalog.locator('#issue-chapters').getByRole('link', { name: /归航/ });
  assert.equal(await action.getAttribute('href'), volume + 'signal/');
  assert.equal(await row.getAttribute('href'), chapter);

  const reader = await context.newPage();
  await reader.goto(origin + chapter);
  await mobileTurn(reader, 1);
  await row.getByText('读至第 2 页').waitFor();
  assert.equal(await row.getAttribute('href'), chapter + '#p2');
  await reader.goto(origin + '/beacon/v2/signal/');
  await reader.locator('#p1.current').waitFor();
  await action.tap();
  await catalog.waitForURL(origin + chapter + '#p2');
  await catalog.locator('#p2.current').waitFor();
  await catalog.goBack();

  // 旧键与当前键指向同一话，最新记录有效。旧页超出范围时回到现有末页。
  await reader.evaluate((url) => globalThis.localStorage.setItem('gallery:progress:旧键',
    JSON.stringify({ url, n: 99, ts: Date.now() + 1000 })), chapter);
  await row.getByText('已到末页').waitFor();
  assert.equal(await row.getAttribute('href'), chapter + '#p3');
  await row.focus();
  await reader.evaluate(() => globalThis.localStorage.clear());
  await catalog.getByRole('link', { name: '开始阅读' }).waitFor();
  assert.equal(await row.getAttribute('href'), chapter);
  assert.equal(await row.locator('.chapter-progress').textContent(), '');
  assert.equal(await row.evaluate((node) => node === node.ownerDocument.activeElement), true);

  const staticPage = await browser.newPage({ javaScriptEnabled: false });
  await staticPage.goto(origin + volume);
  await staticPage.getByRole('link', { name: /归航/ }).press('Enter');
  await staticPage.waitForURL(origin + chapter);
  assert.equal(await staticPage.getByRole('img', { name: '归航 第 1 页' }).isVisible(), true);
});

test('顺序阅读：末页和末组可跨期进入下一话第一页，即使搜索曾定位到后面的气泡', { timeout: 120_000 }, async (t) => {
  const dataDir = await mkdtemp(join(tmpdir(), 'pagehaven-next-chapter-'));
  t.after(() => rm(dataDir, { recursive: true, force: true }));
  await cp(new URL('../demo/data/', import.meta.url), dataDir, { recursive: true });
  const meta = join(dataDir, 'meta/beacon.yaml');
  const series = parse(await readFile(meta, 'utf8'));
  const issue = series.issues[0];
  issue.number = 2;
  series.issues.unshift({ id: 'prologue', number: 1, title: '序卷', chapters: [
    { ...issue.chapters[0], id: 'departure', title: '启航' },
  ] });
  await writeFile(meta, stringify(series, { aliasDuplicateObjects: false }));
  const demo = await startDemo({ port: 0, dataDir });
  t.after(demo.close);
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const origin = 'http://127.0.0.1:' + demo.port;
  const previous = origin + '/beacon/prologue/departure/';
  const opening = origin + '/beacon/v1/signal/#p1';
  const page = await browser.newPage({ viewport: { width: 320, height: 640 }, isMobile: true, hasTouch: true });
  await page.goto(origin + '/search/?q=回港');
  await page.getByRole('link', { name: '看，回港的信号！' }).tap();
  await page.locator('#p2b0.hl').waitFor();
  await page.goto(previous);
  await openMobileMenu(page);
  const next = page.locator('#mobile-next-chapter');
  assert.equal(await next.isVisible(), false);
  await mobileTurn(page, 1);
  await next.waitFor();
  await mobileTurn(page, -1);
  assert.equal(await next.isVisible(), false);
  await mobileTurn(page, 1);
  // 末页入口位于手机操作区末尾；按 Tab 可到达，并且没有被画布或面板遮挡。
  await page.locator('#mobile-settings-btn').focus();
  await page.keyboard.press('Tab');
  assert.equal(await next.evaluate((link) => {
    const rect = link.getBoundingClientRect();
    return link === globalThis.document.activeElement && link.contains(globalThis.document.elementFromPoint(
      rect.left + rect.width / 2, rect.top + rect.height / 2));
  }), true);
  await page.keyboard.press('Enter');
  await page.waitForURL(opening);
  await page.locator('#p1.current').waitFor();
  function openingInView() {
    const image = globalThis.document.querySelector('#p1 img').getBoundingClientRect();
    const header = globalThis.document.querySelector('.topbar').getBoundingClientRect();
    return image.top >= header.bottom && image.top < globalThis.innerHeight;
  }
  await page.waitForFunction(openingInView);
  assert.equal(await page.locator('#reader').evaluate((reader) => reader.galleryReader.getState().page), 1);
  assert.equal(await page.locator('.box.hl').count(), 0);
  assert.equal(await page.locator('a[rel="next"]').count(), 0);

  await page.setViewportSize({ width: 844, height: 390 });
  await page.goto(previous + '#p1');
  await setMobileMode(page, 'double');
  assert.equal(await page.locator('#reader').evaluate((reader) => reader.galleryReader.getState().mode), 'double');
  assert.equal(await page.locator('#reader').evaluate((reader) => reader.galleryReader.getState().page), 1);
  await next.tap();
  await page.waitForURL(opening);
  assert.equal(await page.locator('#reader').evaluate((reader) => reader.galleryReader.getState().page), 1);

  const staticPage = await browser.newPage({ javaScriptEnabled: false, viewport: { width: 320, height: 640 } });
  await staticPage.goto(previous);
  const links = staticPage.getByRole('link', { name: /下一话/ });
  assert.equal(await links.count(), 2);
  for (const link of await links.all()) assert.equal(await link.getAttribute('href'), '/beacon/v1/signal/#p1');
  await links.last().press('Enter');
  await staticPage.waitForURL(opening);
  assert.equal(await staticPage.locator('#p1:target').isVisible(), true);
  assert.equal(await staticPage.evaluate(openingInView), true);
});

test('手机单页：当前图片响应未到时，下一页不会抢先请求', { timeout: 120_000 }, async (t) => {
  const demo = await startDemo({ port: 0 });
  t.after(demo.close);
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  const requests = [];
  page.on('request', (request) => {
    if (request.url().endsWith('.webp')) requests.push(request.url());
  });
  const firstImage = '**/1-*.webp';
  const gate = Promise.withResolvers();
  await page.route(firstImage, async (route) => {
    await gate.promise;
    await route.continue();
  });
  const first = page.locator('#p1 img');
  const second = page.locator('#p2 img');
  try {
    await Promise.all([
      page.waitForRequest(firstImage),
      page.goto('http://127.0.0.1:' + demo.port + '/beacon/v1/signal/', { waitUntil: 'domcontentloaded' }),
    ]);
    assert.equal(await first.evaluate((img) => img.fetchPriority), 'high');
    assert.equal(await second.getAttribute('loading'), 'lazy');
    assert.deepEqual(requests, [await first.evaluate((img) => img.src)]);
  } finally {
    gate.resolve();
  }
  await page.locator('#p2[data-image-state="loaded"]').waitFor({ state: 'attached' });
  assert.deepEqual(requests, [await first.evaluate((img) => img.src), await second.evaluate((img) => img.src)]);
  assert.equal(await second.evaluate((img) => img.fetchPriority), 'low');
  await mobileTurn(page, 1);
  assert.equal(await second.evaluate((img) => img.fetchPriority), 'high');
  assert.equal(await first.getAttribute('loading'), 'lazy');
});

test('手机找作品：从详情后退恢复筛选、展开数量与原作品焦点', { timeout: 120_000 }, async (t) => {
  const demo = await startDemo({ port: 0 });
  t.after(demo.close);
  const browser = await chromium.launch({ args: ['--disable-features=BackForwardCache'] });
  t.after(() => browser.close());
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  const origin = 'http://127.0.0.1:' + demo.port;
  const url = origin + '/search/?q=回港#titles';
  const catalog = Array.from({ length: 122 }, (_, i) => ({
    title: '作品 ' + i, url: '/sample-' + i + '/', tags: ['海岸'], chapters: 1,
  }));
  const beacon = { title: '潮汐手记', url: '/beacon/', tags: ['海岸'], chapters: 1 };
  catalog.splice(68, 0, beacon);
  catalog.unshift({ title: '山间', url: '/hill/', chapters: 1 });
  await context.route('**/index/series.json', (route) => route.fulfill({ json: catalog }));
  const page = await context.newPage();
  let dbRequests = 0;
  page.on('request', (request) => { if (request.url().endsWith('.sqlite')) dbRequests++; });
  await page.goto(url);
  const input = page.locator('#meta-q');
  const rows = page.locator('#meta-results a');
  const selected = page.getByRole('link', { name: '潮汐手记', exact: true });
  const more = page.getByRole('button', { name: '加载更多作品' });
  await input.fill('海岸');
  await more.tap();
  await selected.tap();
  await page.waitForURL(origin + '/beacon/');
  await page.goBack();
  await page.getByText('已显示 100 / 123 部作品').waitFor();
  assert.equal(await input.inputValue(), '海岸');
  assert.equal(await rows.count(), 100);
  assert.equal(await page.locator(':focus').getAttribute('href'), '/beacon/');
  assert.equal(await selected.evaluate((link) => {
    const rect = link.getBoundingClientRect();
    return link === link.ownerDocument.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2);
  }), true);
  await page.keyboard.press('Tab');
  assert.equal(await page.locator(':focus').textContent(), '作品 68');

  // 发布后目录排序改变，返回时还是定位同一部作品。
  await selected.press('Enter');
  await page.waitForURL(origin + '/beacon/');
  catalog.splice(catalog.indexOf(beacon), 1);
  catalog.push(beacon);
  await page.goBack();
  await page.getByText('已显示 123 / 123 部作品').waitFor();
  assert.equal(await page.locator(':focus').getAttribute('href'), '/beacon/');
  assert.equal(await more.isVisible(), false);

  // 返回时目录若还在路上，刚输入的新条件与焦点应当优先。
  await selected.tap();
  await page.waitForURL(origin + '/beacon/');
  const gate = Promise.withResolvers();
  await page.route('**/index/series.json', async (route) => {
    await gate.promise;
    await route.fulfill({ json: catalog });
  }, { times: 1 });
  try {
    await Promise.all([page.waitForRequest('**/index/series.json'), page.goBack({ waitUntil: 'domcontentloaded' })]);
    await input.fill('山间');
  } finally { gate.resolve(); }
  await page.getByRole('link', { name: '山间', exact: true }).waitFor();
  assert.equal(await rows.count(), 1);
  assert.equal(await page.locator(':focus').getAttribute('id'), 'meta-q');
  assert.equal(dbRequests, 0);

  const fresh = await context.newPage();
  await fresh.goto(url);
  await fresh.locator('#meta-results li').nth(49).waitFor();
  assert.equal(await fresh.locator('#meta-q').inputValue(), '');
  assert.equal(await fresh.locator('#meta-results li').count(), 50);
});

test('大书库手机搜索：首屏可搜台词，按需找作品，两处结果可用浏览器前进后退恢复', { timeout: 120_000 }, async (t) => {
  const demo = await startDemo({ port: 0 });
  t.after(demo.close);
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  const origin = 'http://127.0.0.1:' + demo.port;
  const catalog = Array.from({ length: 200 }, (_, i) => ({ title: '作品 ' + (i + 1), url: '/test-' + (i + 1) + '/', chapters: 1 }));
  const requests = { catalog: 0, db: 0 };
  page.on('request', (req) => { if (req.url().endsWith('.sqlite')) requests.db++; });
  await page.route('**/index/series.json', (route) => {
    requests.catalog++;
    return route.fulfill({ json: catalog });
  });
  await page.goto(origin);
  await page.getByRole('link', { name: '搜索台词' }).first().click();
  const modes = page.getByRole('navigation', { name: '搜索类型' });
  await modes.waitFor();
  const input = page.getByRole('searchbox', { name: '台词片段' });
  const rect = await input.boundingBox();
  assert.ok(rect && rect.y >= 0 && rect.y + rect.height <= 844, '台词输入框应在手机首屏内');
  assert.deepEqual(requests, { catalog: 0, db: 0 });

  const titles = modes.getByRole('link', { name: '找作品' });
  const lines = modes.getByRole('link', { name: '搜台词' });
  await titles.focus();
  await page.keyboard.press('Enter');
  await page.locator('#meta-results a').nth(49).waitFor();
  assert.equal(await titles.getAttribute('aria-current'), 'true');
  assert.equal(await page.locator('#meta-results a').count(), 50);
  const more = page.getByRole('button', { name: '加载更多作品' });
  await more.focus();
  await page.keyboard.press('Enter');
  await page.locator('#meta-results a').nth(99).waitFor();
  assert.equal(await page.locator(':focus').textContent(), '作品 51');
  await page.locator('#meta-q').fill('作品 200');
  await page.locator('#meta-results a[href="/test-200/"]').waitFor();
  assert.deepEqual(requests, { catalog: 1, db: 0 });

  await page.goBack();
  await input.waitFor();
  await page.goForward();
  await page.locator('#meta-results a[href="/test-200/"]').waitFor();
  assert.equal(await page.locator('#meta-q').inputValue(), '作品 200');
  assert.deepEqual(requests, { catalog: 1, db: 0 });

  await page.goto(origin + '/search/?q=灯塔&series=beacon#titles');
  await page.locator('#meta-results a').first().waitFor();
  assert.equal(requests.db, 0, '作品直达链接不执行隐藏的台词查询');
  await lines.click();
  const hit = page.locator('#search-results a').first();
  await hit.waitFor();
  assert.equal(await hit.textContent(), '今晚，灯塔会亮吗？');
  assert.equal(await page.locator('#search-series').inputValue(), 'beacon');
  await titles.click();
  await lines.click();
  await input.fill('回港');
  await page.locator('#search-form button').click();
  await page.getByRole('link', { name: '看，回港的信号！' }).waitFor();
  await page.goBack();
  await page.getByRole('link', { name: '今晚，灯塔会亮吗？' }).waitFor();
  assert.equal(await input.inputValue(), '灯塔');
  await page.goBack();
  await page.locator('#meta-q').waitFor();
  await page.goBack();
  await page.getByRole('link', { name: '今晚，灯塔会亮吗？' }).waitFor();
  assert.equal(await input.inputValue(), '灯塔');
  assert.equal(requests.db, 1);
});

test('手机搜索：后退和前进恢复关键词、作品范围与结果，重复提交只占一项历史', { timeout: 120_000 }, async (t) => {
  const demo = await startDemo({ port: 0 });
  t.after(demo.close);
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true });
  let databases = 0;
  page.on('request', (request) => { if (request.url().endsWith('.sqlite')) databases++; });
  await page.goto('http://127.0.0.1:' + demo.port);
  await page.getByRole('link', { name: '搜索台词' }).first().click();
  const input = page.getByRole('searchbox', { name: '台词片段' });
  const scope = page.getByRole('combobox', { name: '限定作品' });
  const result = page.locator('#search-results a');
  const entries = () => page.evaluate(() => globalThis.history.length);
  const check = async (q, series, text) => {
    await page.getByRole('link', { name: text, exact: true }).waitFor();
    const params = new URL(page.url()).searchParams;
    assert.equal(params.get('q'), q);
    assert.equal(params.get('series') ?? '', series);
    assert.equal(await input.inputValue(), q);
    assert.equal(await scope.inputValue(), series);
    assert.deepEqual(await result.allTextContents(), [text]);
  };
  const lamp = '今晚，灯塔会亮吗？';
  const signal = '看，回港的信号！';
  const emptyUrl = page.url();
  const initialEntries = await entries();
  await input.fill('灯塔');
  assert.equal(page.url(), emptyUrl);
  await input.press('Enter');
  await check('灯塔', '', lamp);
  await scope.selectOption('beacon');
  await check('灯塔', 'beacon', lamp);
  await input.fill('回港');
  await input.press('Enter');
  await check('回港', 'beacon', signal);
  await input.press('Enter');
  await check('回港', 'beacon', signal);
  assert.equal(await entries(), initialEntries + 3);

  await page.goBack();
  await check('灯塔', 'beacon', lamp);
  await page.goBack();
  await check('灯塔', '', lamp);
  await page.goBack();
  assert.equal(page.url(), emptyUrl);
  assert.equal(await input.inputValue(), '');
  assert.equal(await result.count(), 0);
  await page.goForward();
  await check('灯塔', '', lamp);
  await page.goForward();
  await check('灯塔', 'beacon', lamp);
  await page.goForward();
  await check('回港', 'beacon', signal);
  assert.equal(databases, 1);
  await result.click();
  await page.locator('#p2b0.hl').waitFor();
  await page.goBack();
  await check('回港', 'beacon', signal);
});

async function startDemoWithRepeatedLines(t, count) {
  const dataDir = await mkdtemp(join(tmpdir(), 'pagehaven-search-data-'));
  t.after(() => rm(dataDir, { recursive: true, force: true }));
  await cp(new URL('../demo/data/', import.meta.url), dataDir, { recursive: true });
  const script = join(dataDir, 'text/beacon/v1/signal.json');
  const chapter = JSON.parse(await readFile(script, 'utf8'));
  const box = chapter.pages[1].boxes[0];
  chapter.pages[1].boxes = Array.from({ length: count }, (_, i) => {
    const text = '灯塔来信' + (i + 1);
    return { ...box, i, t: text, tn: text };
  });
  await writeFile(script, JSON.stringify(chapter));
  const demo = await startDemo({ port: 0, dataDir });
  t.after(demo.close);
  return demo;
}

test('手机搜索：打开第二批台词后返回，恢复已展开的批次并定位原结果', { timeout: 120_000 }, async (t) => {
  const demo = await startDemoWithRepeatedLines(t, 122);
  // 模拟手机已释放上一个文档的情形，后退时必须从静态 HTML 重新挂载。
  const browser = await chromium.launch({ args: ['--disable-features=BackForwardCache'] });
  t.after(() => browser.close());
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  const page = await context.newPage();
  const searchUrl = 'http://127.0.0.1:' + demo.port + '/search/?q=灯塔&series=beacon';
  await page.goto(searchUrl);
  const links = page.locator('#search-results a');
  const more = page.getByRole('button', { name: '加载更多台词' });
  await more.tap();
  const selected = links.nth(54);
  await selected.tap();
  await page.locator('#p2b53.hl').waitFor();
  await page.goBack();
  await page.getByText('已显示 100 条台词，还有更多结果。').waitFor();
  assert.equal(await links.count(), 100);
  assert.equal(await page.locator(':focus').getAttribute('href'), '/beacon/v1/signal/#p2b53');
  assert.ok(await selected.evaluate((link) => {
    const rect = link.getBoundingClientRect();
    return link.contains(link.ownerDocument.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2));
  }), '返回后原结果可直接点到');
  await page.keyboard.press('Tab');
  assert.equal(await page.locator(':focus').textContent(), '灯塔来信55');
  await more.tap();
  await links.nth(122).waitFor();
  assert.equal(new Set(await links.evaluateAll((items) => items.map((link) => link.href))).size, 123);

  const fresh = await context.newPage();
  await fresh.goto(searchUrl);
  await fresh.locator('#search-results a').nth(49).waitFor();
  assert.equal(await fresh.locator('#search-results a').count(), 50);

  await selected.tap();
  await page.locator('#p2b53.hl').waitFor();
  const gate = Promise.withResolvers();
  await page.route('**/*.sqlite', async (route) => {
    await gate.promise;
    await route.continue();
  }, { times: 1 });
  const input = page.getByRole('searchbox', { name: '台词片段' });
  try {
    await Promise.all([page.waitForRequest('**/*.sqlite'), page.goBack({ waitUntil: 'domcontentloaded' })]);
    await input.fill('今晚');
    await input.press('Enter');
  } finally {
    gate.resolve();
  }
  await page.getByText('找到 1 条台词').waitFor();
  assert.deepEqual(await links.allTextContents(), ['今晚，灯塔会亮吗？']);
  assert.equal(await input.evaluate((el) => el === el.ownerDocument.activeElement), true);
});

test('手机横屏读高图：从页中点到下一页能看见开头，开头已可见时保持位置', { timeout: 120_000 }, async (t) => {
  const demo = await startDemo({ port: 0 });
  t.after(demo.close);
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({
    viewport: { width: 844, height: 390 }, isMobile: true, hasTouch: true, reducedMotion: 'reduce',
  });
  await page.addInitScript(() => globalThis.localStorage.setItem('gallery:reader:settings', JSON.stringify({ fit: 'width' })));
  await page.goto('http://127.0.0.1:' + demo.port + '/beacon/v1/signal/');
  await page.locator('#mobile-menu-btn').waitFor({ state: 'visible' });
  await page.locator('#p1[data-image-state="loaded"]').waitFor();
  const frame = page.locator('.page.current .frame');
  // 将已显示的画面移到固定位置，再走真实触屏或键盘入口。
  const placeTop = (top) => frame.evaluate((node, y) => {
    globalThis.scrollBy(0, node.getBoundingClientRect().top - y);
  }, top);
  const headerBottom = await page.locator('.topbar').evaluate((bar) => bar.getBoundingClientRect().bottom);
  assert.ok((await frame.boundingBox()).height > 900);

  await placeTop(-500);
  await page.touchscreen.tap(700, 180);
  await page.locator('#p2.current[data-image-state="loaded"]').waitFor();
  assert.equal(new URL(page.url()).hash, '#p2');
  const opening = await frame.boundingBox();
  assert.ok(opening.y >= headerBottom && opening.y < 390, '新画面开头应在吸顶栏下面且位于首屏');

  await placeTop(-300);
  const atEnd = await page.evaluate(() => globalThis.scrollY);
  await page.keyboard.press('ArrowRight');
  assert.equal(await page.evaluate(() => globalThis.scrollY), atEnd, '已到末页时不跳回顶部');
  await page.keyboard.press('ArrowLeft');
  await page.locator('#p1.current').waitFor();
  assert.ok((await frame.boundingBox()).y >= headerBottom, '往回翻也能看到上一页的开头');

  await placeTop(headerBottom + 24);
  const before = await page.evaluate(() => globalThis.scrollY);
  await page.keyboard.press('ArrowRight');
  await page.locator('#p2.current').waitFor();
  assert.equal(await page.evaluate(() => globalThis.scrollY), before);
  const saved = await page.evaluate(() => JSON.parse(globalThis.localStorage.getItem('gallery:progress:beacon/v1/signal')));
  assert.equal(saved.n, 2);
});

test('手机双页偏好：窄屏暂用单页，搜索命中页在模式、收藏和续读间保持一致', { timeout: 120_000 }, async (t) => {
  const demo = await startDemo({ port: 0 });
  t.after(demo.close);
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  await page.addInitScript(() => {
    if (!globalThis.localStorage.getItem('gallery:reader:settings')) {
      globalThis.localStorage.setItem('gallery:reader:settings', JSON.stringify({ mode: 'double', dir: 'rtl' }));
    }
  });
  const origin = 'http://127.0.0.1:' + demo.port;
  const chapter = '/beacon/v1/signal/';
  await page.goto(origin + '/search/?q=回港');
  await page.getByRole('link', { name: '看，回港的信号！' }).tap();
  async function checkBubble(mode) {
    await page.locator('#mobile-menu-btn').waitFor({ state: 'visible' });
    await page.waitForFunction(() => {
      const box = globalThis.document.querySelector('#p2b0.hl')?.getBoundingClientRect();
      const header = globalThis.document.querySelector('.topbar').getBoundingClientRect();
      return box?.height > 0 && box.top >= header.bottom && box.bottom <= globalThis.innerHeight;
    });
    const state = await page.locator('#reader').evaluate((reader) => reader.galleryReader.getState());
    assert.equal(state.preferredMode, mode);
    assert.equal(state.mode, mode === 'double' ? 'single' : mode);
    assert.equal(state.page, 2);
    assert.equal(new URL(page.url()).hash, '#p2b0');
    assert.equal(await page.locator('#p1').isVisible(), mode === 'long');
  }
  await checkBubble('double');
  await openMobileMenu(page);
  assert.equal(await page.locator('#mobile-layout-note').isVisible(), true);
  await mobileAction(page, 'bookmarks');
  await page.getByRole('button', { name: '收藏当前页' }).tap();
  assert.equal(await page.locator('[data-bookmark-message]').innerText(), '已收藏第 2 页。');
  await page.locator('#mobile-bookmarks-close').tap();
  for (const mode of ['single', 'double', 'long']) {
    await setMobileMode(page, mode);
    await closeMobileMenu(page);
    await checkBubble(mode);
  }
  await page.goto(origin);
  const resume = page.locator('#continue-list a');
  assert.equal(await resume.getAttribute('href'), chapter + '#p2');
  await resume.tap();
  await mobileAction(page, 'bookmarks');
  await page.getByRole('link', { name: '查看全部书签' }).tap();
  const saved = page.locator('[data-bookmark-id] a');
  assert.equal(await saved.getAttribute('href'), chapter + '#p2');
  await saved.tap();
  await page.locator('#mobile-menu-btn').waitFor({ state: 'visible' });
  assert.equal(await page.locator('#reader').evaluate((reader) => reader.galleryReader.getState().page), 2);
});

test('关闭手机界面后：旧长条跳页入口保留草稿，并从气泡精确跳到目标页', { timeout: 120_000 }, async (t) => {
  const demo = await startDemo({ port: 0, mobileReader: false });
  t.after(demo.close);
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  const chapter = 'http://127.0.0.1:' + demo.port + '/beacon/v1/signal/';
  await page.goto(chapter);
  const summary = page.locator('#long-jump summary');
  const input = page.getByRole('spinbutton', { name: '目标页码' });
  assert.equal(await summary.isVisible(), false);
  await page.locator('#settings-btn').tap();
  await page.getByRole('radio', { name: '长条' }).check();
  await page.goto(chapter + '#p1b0');
  await page.locator('#p1b0.hl').waitFor();
  await summary.tap();
  await input.fill('3');
  await input.press('Enter');
  assert.equal(await input.evaluate((el) => el.validity.rangeOverflow), true);
  assert.equal(new URL(page.url()).hash, '#p1b0');
  await input.fill('2');
  await input.press('Enter');
  const progressKey = 'gallery:progress:beacon/v1/signal';
  await page.waitForFunction((key) => JSON.parse(globalThis.localStorage.getItem(key)).n === 2, progressKey);
  assert.equal(new URL(page.url()).hash, '#p2');
  assert.equal(await page.locator('.box.hl').count(), 0);
  const pageTop = (await page.locator('#p2').boundingBox()).y;
  const barBottom = await page.locator('.topbar').evaluate((bar) => bar.getBoundingClientRect().bottom);
  assert.ok(Math.abs(pageTop - barBottom) <= 1, '第 2 页页首应贴在实际导航栏下方');
  assert.equal(await summary.evaluate((el) => el === el.ownerDocument.activeElement), true);

  const control = await summary.boundingBox();
  assert.ok(control.y >= barBottom && control.y + control.height <= 844, '途中可直接操作跳页入口');
  assert.ok((await page.locator('.pager').boundingBox()).y < 0, '原工具栏已在视口外');
  await summary.press('Space');
  await input.fill('2');
  await page.locator('#p1').evaluate((p) => p.scrollIntoView());
  await page.waitForFunction(() => globalThis.document.getElementById('long-page-number').textContent === '1');
  assert.equal(await input.inputValue(), '2', '滚动更新当前页时保留尚未提交的目标');
  await input.press('Escape');
  assert.equal(await input.isVisible(), false);
  assert.equal(new URL(page.url()).hash, '#p1');
  await summary.tap();
  assert.equal(await input.inputValue(), '');
  await input.fill('2');
  await page.getByRole('button', { name: '跳转', exact: true }).tap();
  await page.waitForFunction((key) => JSON.parse(globalThis.localStorage.getItem(key)).n === 2, progressKey);
  await page.goto(chapter);
  await page.waitForFunction(() => Math.abs(globalThis.document.getElementById('p2').getBoundingClientRect().top -
    globalThis.document.querySelector('.topbar').getBoundingClientRect().bottom) <= 1);
  assert.match(await summary.innerText(), /第 2 \/ 2 页/);
});

test('手机长条阅读途中可以原地查台词，取消保留画面，选中结果才跳页', { timeout: 120_000 }, async (t) => {
  const demo = await startDemo({ port: 0 });
  t.after(demo.close);
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 390, height: 640 }, isMobile: true, hasTouch: true });
  await page.addInitScript(() => globalThis.localStorage.setItem('gallery:reader:settings', JSON.stringify({ mode: 'long' })));
  await page.goto('http://127.0.0.1:' + demo.port + '/beacon/v1/signal/#p2b0');
  await page.locator('#p2b0.hl').waitFor();
  await page.locator('#mobile-menu-btn').waitFor({ state: 'visible' });
  const trigger = page.locator('#mobile-find-btn');
  const input = page.getByRole('searchbox', { name: '搜索漫画内容' });
  const waitForProgress = (n) => page.waitForFunction((expected) =>
    JSON.parse(globalThis.localStorage.getItem('gallery:progress:beacon/v1/signal'))?.n === expected, n);
  const scrollY = () => page.evaluate(() => globalThis.scrollY);
  const readingY = await scrollY();
  assert.equal(await page.locator('.pager').isVisible(), false, '手机画布隐藏旧工具栏');
  await openMobileMenu(page);
  assert.ok(await trigger.evaluate((button) => {
    const rect = button.getBoundingClientRect();
    return button.contains(button.ownerDocument.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2));
  }), '搜索按钮应在当前视口内且可直接点到');

  await mobileAction(page, 'bookmarks');
  await page.getByRole('button', { name: '添加备注' }).tap();
  const note = page.locator('#reader-bookmark-note');
  await note.fill('再看这一格');
  await page.locator('#mobile-bookmarks-close').tap();
  await mobileAction(page, 'find');
  assert.equal(await note.isVisible(), false);
  await input.fill('不存在的台词');
  await page.getByText('本话未找到匹配，回车可在全作中搜索。').waitFor();
  assert.equal(await scrollY(), readingY);
  await page.getByRole('button', { name: '关闭内容搜索' }).tap();
  assert.equal(await trigger.evaluate((el) => el === el.ownerDocument.activeElement), true);
  assert.equal(await scrollY(), readingY);
  await waitForProgress(2);
  assert.equal(new URL(page.url()).hash, '#p2b0');
  await mobileAction(page, 'bookmarks');
  assert.equal(await note.inputValue(), '再看这一格');

  await page.locator('#mobile-bookmarks-close').tap();
  await mobileAction(page, 'find');
  await input.fill('今晚燈塔');
  await page.locator('#chapter-find-list button').first().tap();
  await page.locator('#p1b0.hl').waitFor();
  await page.getByRole('button', { name: '返回结果' }).press('Escape');
  await waitForProgress(1);
  assert.equal(await trigger.evaluate((el) => el === el.ownerDocument.activeElement), true);
  assert.equal(new URL(page.url()).hash, '#p1b0');
  for (const mode of ['single', 'long']) {
    await setMobileMode(page, mode);
    assert.equal(await trigger.isVisible(), true);
    assert.equal(await page.locator('.pager #chapter-find-btn').count(), 1);
    assert.equal(await page.locator('#long-tools').isVisible(), false);
    assert.equal(await page.locator('#reader-bookmarks').evaluate((panel) => panel.parentElement.id), 'reader');
  }
  assert.equal(await trigger.count(), 1);
});

test('手机长条书签：在当前画面收藏，滚动后仍将备注保存到开始编辑的页', { timeout: 120_000 }, async (t) => {
  const demo = await startDemo({ port: 0 });
  t.after(demo.close);
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 390, height: 640 }, isMobile: true, hasTouch: true });
  await page.addInitScript(() => globalThis.localStorage.setItem('gallery:reader:settings', JSON.stringify({ mode: 'long' })));
  const chapter = '/beacon/v1/signal/';
  await page.goto('http://127.0.0.1:' + demo.port + chapter + '#p1b0');
  await page.locator('#p1b0.hl').waitFor();
  await page.locator('#mobile-menu-btn').waitFor({ state: 'visible' });
  const readingY = await page.evaluate(() => globalThis.scrollY);
  await mobileAction(page, 'bookmarks');
  const toggle = page.getByRole('button', { name: '收藏当前页' });
  assert.ok(await toggle.evaluate((el) => {
    const rect = el.getBoundingClientRect();
    return el.contains(el.ownerDocument.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2));
  }), '可以直接点到当前页的收藏按钮');
  await toggle.tap();
  assert.equal(await page.locator('[data-bookmark-message]').innerText(), '已收藏第 1 页。');
  assert.equal(new URL(page.url()).hash, '#p1b0');
  assert.equal(await page.evaluate(() => globalThis.scrollY), readingY);

  await page.getByRole('button', { name: '添加备注' }).tap();
  const note = page.locator('#reader-bookmark-note');
  await note.fill('回来看这一格');
  await page.locator('#mobile-bookmarks-close').tap();
  await closeMobileMenu(page);
  await page.locator('#p2').evaluate((p) => p.scrollIntoView());
  await page.waitForFunction(() => globalThis.document.getElementById('reader').galleryReader.getState().page === 2);
  await mobileAction(page, 'bookmarks');
  assert.equal(await note.inputValue(), '回来看这一格');
  assert.equal(await page.locator('[data-bookmark-editing-page]').innerText(), '第 1 页');
  await page.getByRole('button', { name: '保存书签和备注' }).tap();
  assert.equal(await page.locator('[data-bookmark-message]').innerText(), '已保存第 1 页书签和备注。');
  await page.getByRole('link', { name: '查看全部书签' }).tap();
  const saved = page.locator('[data-bookmark-id]').filter({ hasText: '回来看这一格' });
  assert.equal(await saved.locator('a').getAttribute('href'), chapter + '#p1');
  await saved.locator('a').tap();
  await mobileAction(page, 'bookmarks');
  assert.equal(await page.locator('[data-bookmark-current-note]').innerText(), '回来看这一格');
  assert.equal(await page.locator('[data-bookmark-toggle]').getAttribute('aria-pressed'), 'true');
});

async function tallChapterFixture(t, { useBackForwardCache = false } = {}) {
  const dataDir = await mkdtemp(join(tmpdir(), 'pagehaven-tall-pages-'));
  t.after(() => rm(dataDir, { recursive: true, force: true }));
  await cp(new URL('../demo/data/', import.meta.url), dataDir, { recursive: true });
  const meta = join(dataDir, 'meta/beacon.yaml');
  await writeFile(meta, (await readFile(meta, 'utf8')).replaceAll('"h": 1080', '"h": 12800'));
  const demo = await startDemo({ port: 0, dataDir });
  t.after(demo.close);
  const browser = await chromium.launch(useBackForwardCache
    ? { ...(process.env.PAGEHAVEN_TEST_BFCACHE_CHROMIUM
      ? { executablePath: process.env.PAGEHAVEN_TEST_BFCACHE_CHROMIUM }
      : { channel: 'chromium' }),
      ignoreDefaultArgs: ['--disable-back-forward-cache'], args: ['--enable-features=BackForwardCache'] }
    : { args: ['--disable-features=BackForwardCache'] });
  t.after(() => browser.close());
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  const page = await context.newPage();
  await page.addInitScript(() => globalThis.localStorage.setItem('gallery:reader:settings', JSON.stringify({ mode: 'long' })));
  const origin = 'http://127.0.0.1:' + demo.port;
  const chapter = '/beacon/v1/signal/';
  const image = page.locator('#p2 img');
  async function scrollToArt(fraction) {
    await image.evaluate((img, ratio) => {
      const rect = img.getBoundingClientRect();
      globalThis.scrollBy(0, rect.top + rect.height * ratio - globalThis.document.querySelector('.topbar').getBoundingClientRect().bottom);
    }, fraction);
    await waitForArt(fraction);
  }
  function waitForArt(fraction, readingPage = page, captureProgress = false) {
    return readingPage.waitForFunction(({ ratio, capture }) => {
      const doc = globalThis.document;
      const rect = doc.querySelector('#p2 img')?.getBoundingClientRect();
      if (!rect || Math.abs(doc.querySelector('.topbar').getBoundingClientRect().bottom - rect.top - rect.height * ratio) >= 2) return false;
      // 在首次看到目标画面时读取快照，不等待存储更新才通过定位条件。
      return capture ? { saved: JSON.parse(globalThis.localStorage.getItem('gallery:progress:beacon/v1/signal')) } : true;
    }, { ratio: fraction, capture: captureProgress });
  }
  return { context, page, origin, chapter, scrollToArt, waitForArt };
}

test('手机长条阅读：横竖屏切换保留正在看的画面和台词，继续滚动后从新位置续读', { timeout: 120_000 }, async (t) => {
  const { page, origin, chapter, scrollToArt, waitForArt } = await tallChapterFixture(t);
  const portrait = { width: 390, height: 844 };
  const landscape = { width: 844, height: 390 };
  await page.goto(origin + chapter + '#p2b0');
  const bubble = page.locator('#p2b0.hl');
  async function waitForBubble() {
    await bubble.waitFor();
    await page.waitForFunction(() => {
      const box = globalThis.document.querySelector('#p2b0.hl')?.getBoundingClientRect();
      return box && Math.abs((box.top + box.bottom) / 2 - globalThis.innerHeight / 2) < 2;
    });
  }
  async function rotateTo(size) {
    // 先让浏览器画出读者正在看的那一格，再旋转。同步读取到的滚动坐标可能还没有上屏。
    await page.evaluate(() => new Promise((resolve) => {
      globalThis.requestAnimationFrame(() => globalThis.requestAnimationFrame(resolve));
    }));
    await page.setViewportSize(size);
  }
  async function waitForPaintedArt(fraction) {
    await waitForArt(fraction);
    // 全宽长图可能先被浏览器按比例缩放，DOM 已命中但 resize 尚未派发。
    // 看见新方向的画面后才驱动下一次滚动，并再次守住同一 2px 几何条件。
    await page.evaluate(() => new Promise((resolve) => {
      globalThis.requestAnimationFrame(() => globalThis.requestAnimationFrame(resolve));
    }));
    await waitForArt(fraction);
  }
  await waitForBubble();
  await rotateTo(landscape);
  await waitForBubble();
  assert.equal(new URL(page.url()).hash, '#p2b0');
  await scrollToArt(0.57);
  await rotateTo(portrait);
  await waitForPaintedArt(0.57);
  assert.equal(await page.locator('#long-page-number').innerText(), '2');
  assert.equal(new URL(page.url()).hash, '#p2b0');

  await scrollToArt(0.68);
  await rotateTo(landscape);
  await waitForPaintedArt(0.68);
  await page.goto(origin);
  await page.getByRole('link', { name: '继续阅读：晚潮' }).tap();
  await waitForArt(0.68);
  assert.equal(new URL(page.url()).hash, '#p2');
});

test('手机长条高图：刷新、后退和换宽度续读都回到图内停留处，页码深链仍到页首', { timeout: 120_000 }, async (t) => {
  const { context, page, origin, chapter, scrollToArt, waitForArt } = await tallChapterFixture(t);
  // 首次加载失败的图片带有重试提示，刷新成功后同一格的文档坐标会改变。
  const secondImage = '**/2-*.webp';
  await page.route(secondImage, (route) => route.abort());
  // 让普通界面先完成页首恢复，再交给高度不同的手机失败提示。
  const controls = Promise.withResolvers();
  await page.route('**/mobile-controls.*.js', async (route) => {
    await controls.promise;
    await route.continue();
  }, { times: 1 });
  const atPageStart = () => Math.abs(globalThis.document.getElementById('p2').getBoundingClientRect().top -
    globalThis.document.querySelector('.topbar').getBoundingClientRect().bottom) <= 1;
  try {
    await page.goto(origin + chapter + '#p2', { waitUntil: 'domcontentloaded' });
    await page.locator('#p2[data-image-state="failed"]').waitFor();
    await page.waitForFunction(atPageStart);
    await page.evaluate(() => new Promise((resolve) => {
      globalThis.requestAnimationFrame(() => globalThis.requestAnimationFrame(resolve));
    }));
  } finally {
    controls.resolve();
  }
  await page.locator('body.reader-mobile').waitFor();
  await page.waitForFunction(atPageStart);
  await scrollToArt(0.57);
  await page.unroute(secondImage);
  await page.reload();
  await page.locator('#p2[data-image-state="loaded"]').waitFor();
  assert.equal(await page.evaluate(() => globalThis.history.scrollRestoration), 'manual');
  await waitForArt(0.57);
  await page.goto(origin);
  const resume = page.locator('#continue-list a');
  assert.equal(await resume.getAttribute('href'), chapter + '?resume#p2');
  const other = await context.newPage();
  await other.goto(origin + chapter + '#p1b0');
  await other.locator('#p1b0.hl').waitFor();
  await other.waitForFunction(() => JSON.parse(globalThis.localStorage.getItem('gallery:progress:beacon/v1/signal'))?.n === 1);
  await other.close();
  await page.goBack();
  const snapshot = await (await waitForArt(0.57, page, true)).jsonValue();
  await page.goto(origin);
  assert.equal(snapshot.saved?.n, 2, '恢复画面时已保存第 2 页');
  assert.ok(Math.abs(snapshot.saved.longOffset - 5700) <= 10, '恢复画面时已保存图内偏移');
  await page.setViewportSize({ width: 430, height: 780 });
  const featured = page.getByRole('link', { name: '继续阅读：晚潮' });
  assert.equal(await featured.getAttribute('href'), chapter + '?resume#p2');
  await featured.tap();
  await waitForArt(0.57);
  assert.equal(page.url(), origin + chapter + '#p2');
  await page.goto(origin + '/beacon/');
  assert.equal(await page.locator('#start-reading').getAttribute('href'), chapter + '?resume#p2');
  await page.goto(origin + '/library/');
  assert.equal(await page.locator('[data-history-action="read"]').getAttribute('href'), chapter + '?resume#p2');
  await page.goto(origin + '/beacon/v1/');
  const row = page.locator('#issue-chapters a');
  assert.equal(await row.getAttribute('href'), chapter + '?resume#p2');
  await row.tap();
  await waitForArt(0.57);
  await page.goto(origin + '/beacon/v1/');
  await page.goto(origin + chapter + '#p2');
  await page.waitForFunction(atPageStart);
});

test('从台词接着读长图：刷新和前进后退恢复各次停留处，重新打开台词链接仍定位气泡', { timeout: 120_000 }, async (t) => {
  const { page, origin, chapter, scrollToArt, waitForArt } = await tallChapterFixture(t);
  const target = origin + chapter + '#p2b0';
  const bubble = page.locator('#p2b0.hl');
  async function atBubble() {
    await bubble.waitFor();
    await page.waitForFunction(() => {
      const rect = globalThis.document.getElementById('p2b0').getBoundingClientRect();
      return Math.abs((rect.top + rect.bottom) / 2 - globalThis.innerHeight / 2) < 2;
    });
  }
  async function atPosition(fraction) {
    await bubble.waitFor();
    await waitForArt(fraction);
    assert.equal(page.url(), target);
  }
  await page.goto(origin + '/search/?q=回港');
  await page.getByRole('link', { name: '看，回港的信号！' }).tap();
  const first = await (await page.waitForFunction(() => {
    const doc = globalThis.document;
    const bubble = doc.getElementById('p2b0');
    if (!bubble?.classList.contains('hl')) return false;
    const rect = bubble.getBoundingClientRect();
    if (Math.abs((rect.top + rect.bottom) / 2 - globalThis.innerHeight / 2) >= 2) return false;
    const image = doc.querySelector('#p2 img').getBoundingClientRect();
    return {
      offset: Math.round((doc.querySelector('.topbar').getBoundingClientRect().bottom - image.top) / image.height * 10000),
      record: JSON.parse(globalThis.localStorage.getItem('gallery:progress:beacon/v1/signal')),
    };
  })).jsonValue();
  assert.ok(first.offset > 0);
  assert.equal(first.record.n, 2);
  assert.ok(Math.abs(first.record.longOffset - first.offset) <= 2, '画面首次出现时已保存实际图内偏移');
  await scrollToArt(0.65);
  await page.reload();
  await atPosition(0.65);

  await page.goto(origin);
  await page.goto(target);
  await atBubble();
  await scrollToArt(0.42);
  await page.goBack();
  await page.goBack();
  await atPosition(0.65);
  await page.goForward();
  await page.goForward();
  await atPosition(0.42);

  // 再次选中同一句台词时，回到气泡。下次刷新也要尊重这次选择。
  await mobileAction(page, 'find');
  await page.locator('#chapter-find-input').fill('回港');
  await page.locator('#chapter-find-list button').tap();
  await atBubble();
  await page.reload();
  await atBubble();

  // 新访问尚未画出气泡就刷新时，上一条历史记录中的 65% 仍不属于它。
  await scrollToArt(0.65);
  await page.goto(origin);
  await page.addInitScript(() => {
    if (globalThis.location.hash === '#p2b0' && globalThis.performance.getEntriesByType('navigation')[0]?.type === 'navigate') {
      globalThis.document.addEventListener('DOMContentLoaded', () => globalThis.location.reload(), { once: true });
    }
  });
  await page.goto(target, { waitUntil: 'commit' });
  await page.waitForFunction(() => globalThis.performance.getEntriesByType('navigation')[0]?.type === 'reload');
  await atBubble();
});

test('长条真实 BFCache：缓存返回保留标签画面与进度，立即离开仍可续读', { timeout: 90_000 }, async (t) => {
  const { page, origin, chapter, scrollToArt, waitForArt } = await tallChapterFixture(t, { useBackForwardCache: true });
  t.diagnostic('BFCache Chromium: ' + page.context().browser().version());
  const target = origin + chapter + '#p2b0';
  await page.goto(target);
  await page.locator('#p2b0.hl').waitFor();
  await scrollToArt(0.57);
  const probe = await page.evaluate(() => {
    const id = String(Math.random());
    globalThis.readerCacheProbe = { id, restored: false, hidden: false };
    globalThis.addEventListener('pagehide', (event) => { globalThis.readerCacheProbe.hidden = event.persisted; });
    globalThis.addEventListener('pageshow', (event) => { globalThis.readerCacheProbe.restored = event.persisted; });
    return id;
  });
  await page.goto(origin);
  await page.evaluate(() => {
    globalThis.localStorage.setItem('gallery:progress:beacon/v1/signal', JSON.stringify({
      url: '/beacon/v1/signal/', n: 1, ts: Date.now(),
    }));
  });
  const cdp = await page.context().newCDPSession(page);
  const cacheFailures = [];
  await cdp.send('Page.enable');
  cdp.on('Page.backForwardCacheNotUsed', (event) => cacheFailures.push(event));
  // BFCache 恢复不重新触发 load，按 commit 等待并核对真实 pageshow。
  await page.goBack({ waitUntil: 'commit' });
  const actual = await page.evaluate(() => globalThis.readerCacheProbe ?? null);
  if (!actual) {
    const timing = await page.evaluate(() => globalThis.performance.getEntriesByType('navigation')[0]?.notRestoredReasons?.toJSON());
    t.diagnostic(JSON.stringify({ cacheFailures, timing }));
  }
  await cdp.detach();
  assert.deepEqual(actual, { id: probe, restored: true, hidden: true }, '必须真实命中 BFCache，不能把重新加载当作通过');
  const snapshot = await (await waitForArt(0.57, page, true)).jsonValue();
  assert.equal(snapshot.saved.n, 2);
  assert.ok(Math.abs(snapshot.saved.longOffset - 5700) <= 10);
  assert.equal(page.url(), target);
  await page.goto(origin);
  const resume = page.locator('#continue-list a');
  assert.equal(await resume.getAttribute('href'), chapter + '?resume#p2');
  await resume.tap();
  await waitForArt(0.57);
});

test('parseByteRange：解析标准单段字节区间并拒绝越界与非法头', () => {
  assert.deepEqual(parseByteRange('bytes=0-0', 100), { start: 0, end: 0 });
  assert.deepEqual(parseByteRange('bytes=10-500', 100), { start: 10, end: 99 });
  assert.deepEqual(parseByteRange('bytes=90-', 100), { start: 90, end: 99 });
  assert.deepEqual(parseByteRange('bytes=-15', 100), { start: 85, end: 99 });
  assert.deepEqual(parseByteRange('bytes=100-120', 100), { invalid: true });
  assert.deepEqual(parseByteRange('bytes=20-10', 100), { invalid: true });
  assert.deepEqual(parseByteRange('bytes=-0', 100), { invalid: true });
  assert.equal(parseByteRange('bytes=0-1, 2-3', 100), null);
  assert.equal(parseByteRange(undefined, 100), null);
});

test('parseDemoArgs：支持 --range / --rag / --rag-function 与 pnpm 透传的前导 --，拒绝非法端口', () => {
  assert.deepEqual(parseDemoArgs([]), { host: '127.0.0.1', port: 4321, range: false, rag: false, ragFunction: false, help: false });
  assert.deepEqual(parseDemoArgs(['--', '--range', '--rag', '--rag-function', '--host', '0.0.0.0', '--port', '4399']), {
    host: '0.0.0.0',
    port: 4399,
    range: true,
    rag: true,
    ragFunction: true,
    help: false,
  });
  assert.throws(() => parseDemoArgs(['--port', '70000']), /--port/);
});

test('本地样本站 --range：Worker 通过 HTTP 206 分块检索台词并定位气泡，不整库下载', { timeout: 120_000 }, async (t) => {
  const demo = await startDemo({ port: 0, rangeSearch: true });
  t.after(demo.close);
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  const origin = 'http://127.0.0.1:' + demo.port;
  const external = [];
  const failures = [];
  const dbResponses = [];
  let chunksStatus = null;
  page.on('pageerror', (error) => failures.push(error.message));
  page.on('response', (res) => {
    const url = res.url();
    if (url.endsWith('.chunks.json')) chunksStatus = res.status();
    if (url.endsWith('.sqlite')) {
      dbResponses.push({
        method: res.request().method(),
        status: res.status(),
        contentRange: res.headers()['content-range'] ?? null,
      });
    }
  });
  await page.route('**/*', (route) => {
    if (new URL(route.request().url()).origin === origin) return route.continue();
    external.push(route.request().url());
    return route.abort();
  });

  await page.goto(origin + '/search/');
  await page.locator('#search-input').fill('灯塔');
  await page.locator('#search-form button').click();
  await page.locator('#search-results a').first().waitFor();
  assert.equal(chunksStatus, 200, '应先拉取并校验 .chunks.json');
  assert.ok(dbResponses.some((r) => r.method === 'GET' && r.status === 206 && r.contentRange), '应通过 HTTP 206 分块读取 .sqlite');
  assert.equal(
    dbResponses.filter((r) => r.method === 'GET' && r.status === 200).length,
    0,
    'Range 模式下不应发生整库 GET 200 下载',
  );

  await page.locator('#search-results a').first().click();
  assert.equal(new URL(page.url()).hash, '#p1b0');
  await page.locator('#p1b0.hl').waitFor();
  assert.equal(await page.locator('#p1b0').innerText(), '今晚，灯塔会亮吗？');
  assert.deepEqual(external, []);
  assert.deepEqual(failures, []);
});

test('入场浮现动画：动画结束后清除内联样式并保持完全可见，减弱动效模式直接可见', { timeout: 120_000 }, async (t) => {
  const demo = await startDemo({ port: 0 });
  t.after(demo.close);
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const origin = 'http://127.0.0.1:' + demo.port;
  const selector = 'main > h1, main > p.eyebrow, .hero-body, .series-grid > li';

  const page = await browser.newPage({ viewport: { width: 1280, height: 800 }, reducedMotion: 'no-preference' });
  for (const path of ['/', '/search/']) {
    await page.goto(origin + path, { waitUntil: 'networkidle' });
    await page.waitForFunction(
      (sel) => {
        const els = [...globalThis.document.querySelectorAll(sel)];
        return els.length > 0 && els.every((el) => el.getAttribute('style') === null && !el.hasAttribute('data-page-motion-animating'));
      },
      selector,
      { timeout: 5_000 },
    );
    const states = await page.evaluate((sel) =>
      [...globalThis.document.querySelectorAll(sel)].map((el) => ({
        tag: el.tagName,
        style: el.getAttribute('style'),
        opacity: globalThis.getComputedStyle(el).opacity,
        transform: globalThis.getComputedStyle(el).transform,
      })),
    selector);
    assert.ok(states.length > 0, `${path} 应存在入场动画目标`);
    for (const s of states) {
      assert.equal(s.style, null, `${path} ${s.tag} 动画完成后不应残留内联样式`);
      assert.equal(s.opacity, '1', `${path} ${s.tag} 动画完成后必须保持完全可见`);
      assert.equal(s.transform, 'none', `${path} ${s.tag} 动画完成后不应残留位移`);
    }
  }

  const reduced = await browser.newPage({ viewport: { width: 1280, height: 800 }, reducedMotion: 'reduce' });
  await reduced.goto(origin + '/', { waitUntil: 'networkidle' });
  const reducedStates = await reduced.evaluate((sel) =>
    [...globalThis.document.querySelectorAll(sel)].map((el) => ({
      style: el.getAttribute('style'),
      opacity: globalThis.getComputedStyle(el).opacity,
    })),
  selector);
  assert.ok(reducedStates.length > 0);
  for (const s of reducedStates) {
    assert.equal(s.style, null);
    assert.equal(s.opacity, '1');
  }
});

test('桌面沉浸阅读器：图片默认顶满视口高度，上下操作栏悬停展开/移开收起，支持双页与适应宽度切换', { timeout: 120_000 }, async (t) => {
  const demo = await startDemo({ port: 0 });
  t.after(demo.close);
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 }, reducedMotion: 'reduce' });
  await page.goto('http://127.0.0.1:' + demo.port + '/beacon/v1/signal/', { waitUntil: 'networkidle' });
  await page.locator('#p1[data-image-state="loaded"]').waitFor();

  const frameBox = await page.locator('#p1 .frame').boundingBox();
  assert.ok(frameBox.y <= 2 && frameBox.height >= 796, `单页沉浸模式应顶满 800px 视口高度，实际 y=${frameBox.y}, h=${frameBox.height}`);
  const initialTop = await page.locator('.topbar').boundingBox();
  const initialPager = await page.locator('.pager').boundingBox();
  assert.ok(initialTop.y + initialTop.height <= 2, '默认阅读时顶部导航应自动收起');
  assert.ok(initialPager.y >= 798, '默认阅读时底部操作栏应自动收起');

  await page.mouse.move(640, 100);
  await page.waitForFunction(() => globalThis.document.body.classList.contains('hud-top-open'));
  await page.waitForFunction(() => {
    const r = globalThis.document.querySelector('.topbar').getBoundingClientRect();
    return r.top >= -1 && r.top <= 2;
  });

  await page.mouse.move(640, 685);
  await page.waitForFunction(() => globalThis.document.body.classList.contains('hud-bottom-open'));
  await page.waitForFunction(() => {
    const r = globalThis.document.querySelector('.pager').getBoundingClientRect();
    return r.bottom <= 801 && r.top >= 700;
  });
  assert.equal(await page.locator('#page-prev').isVisible(), true, '第一页时底栏上一页按钮应常驻显示');
  assert.equal(await page.locator('#page-prev').isDisabled(), true, '第一页时底栏上一页按钮应处于禁用态');
  assert.equal(await page.locator('#page-next').isVisible(), true, '第一页时底栏下一页按钮应常驻显示');
  assert.equal(await page.locator('#page-next').isDisabled(), false, '第一页时底栏下一页按钮应可用');
  const bookmarksRestOpacity = await page.locator('#reader-bookmarks').evaluate((el) => Number(globalThis.getComputedStyle(el).opacity));
  assert.equal(bookmarksRestOpacity, 0, '悬停底栏时书签浮层应默认收起，不遮挡漫画');
  await page.locator('#bookmarks-btn').click();
  await page.waitForFunction(() => globalThis.document.body.classList.contains('hud-bookmarks-open'));
  await page.locator('#bookmarks-btn').click();
  await page.waitForFunction(() => !globalThis.document.body.classList.contains('hud-bookmarks-open'));

  assert.equal(await page.locator('#stage-left').isDisabled(), true);
  assert.equal(await page.locator('#stage-right').isDisabled(), false);
  await page.mouse.move(1240, 400);
  await page.waitForFunction(() => Number(globalThis.getComputedStyle(globalThis.document.querySelector('#stage-right')).opacity) >= 0.9);
  await page.locator('#stage-right').click();
  await page.locator('#p2.current').waitFor();
  assert.equal(await page.locator('#stage-left').isDisabled(), false);
  assert.equal(await page.locator('#stage-right').isDisabled(), true);
  await page.mouse.move(640, 790);
  await page.waitForFunction(() => globalThis.document.body.classList.contains('hud-bottom-open'));
  assert.equal(await page.locator('#page-prev').isDisabled(), false, '末页时底栏上一页按钮应可用');
  assert.equal(await page.locator('#page-next').isVisible(), true, '末页时底栏下一页按钮应仍显示');
  assert.equal(await page.locator('#page-next').isDisabled(), true, '末页时底栏下一页按钮应处于禁用态');

  await page.locator('#chapter-find-btn').click();
  await page.locator('#chapter-find-popover').waitFor({ state: 'visible' });
  await page.locator('#chapter-find-input').fill('灯塔');
  await page.locator('#chapter-find-list button').first().waitFor();
  assert.equal(await page.locator('#chapter-find-count').innerText(), '0/1');
  await page.locator('#chapter-find-list button').first().click();
  await page.locator('#p1.current').waitFor();
  await page.locator('#p1b0.hl').waitFor();
  assert.equal(await page.locator('#chapter-find-count').innerText(), '1/1');
  assert.equal(
    await page.locator('#chapter-find-series').getAttribute('href'),
    '/search/?q=%E7%81%AF%E5%A1%94&series=beacon',
  );
  await page.locator('#chapter-find-close').click();
  await page.locator('#chapter-find-popover').waitFor({ state: 'hidden' });

  await page.locator('#p1b0').hover();
  await page.locator('#p1b0').click();
  await page.locator('#text-copy-popover').waitFor({ state: 'visible' });
  assert.equal(await page.locator('#text-copy-preview').innerText(), '今晚，灯塔会亮吗？');
  await page.locator('#text-copy-btn').click();
  await page.waitForFunction(() => /已复制|请手动复制文字/.test(globalThis.document.querySelector('#text-copy-btn').textContent));
  await page.locator('#text-copy-close').click();
  await page.locator('#text-copy-popover').waitFor({ state: 'hidden' });

  await page.mouse.move(640, 790);
  await page.locator('#mode-double').click();
  await page.locator('#p1.current').waitFor();
  await page.locator('#p2.current').waitFor();
  const spread1 = await page.locator('#p1 .frame').boundingBox();
  const spread2 = await page.locator('#p2 .frame').boundingBox();
  assert.ok(spread1.x + spread1.width <= spread2.x, '双页应左右并排显示');
  assert.ok(spread1.height >= 796 && spread2.height >= 796, '双页沉浸模式两页均应顶满 800px 视口高度');

  await page.mouse.move(640, 400);
  await page.waitForFunction(() => !globalThis.document.body.classList.contains('hud-bottom-open'));

  await page.mouse.move(640, 790);
  await page.waitForFunction(() => globalThis.document.body.classList.contains('hud-bottom-open'));
  await page.locator('#mode-single').click();
  await page.locator('#fit-btn').click();
  assert.equal(await page.locator('#fit-btn').innerText(), '适应宽度');
  await page.waitForFunction(() => !globalThis.document.body.classList.contains('reader-immersive'));
  const fitWidthWidth = (await page.locator('#p1 .frame').boundingBox()).width;
  assert.ok(fitWidthWidth > frameBox.width + 200, '切换到适应宽度后应退出沉浸模式并按主栏宽展开');
});

test('「今晚燈塔」在话内和全站定位同一原文气泡，短词和纯标点不触发检索', { timeout: 120_000 }, async (t) => {
  const demo = await startDemo({ port: 0 });
  t.after(demo.close);
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  const chapter = 'http://127.0.0.1:' + demo.port + '/beacon/v1/signal/';
  const query = '今晚燈塔';
  const raw = '今晚，灯塔会亮吗？';
  await page.goto(chapter + '#p2', { waitUntil: 'networkidle' });
  const requests = [];
  page.on('request', (request) => requests.push(request.url()));
  await page.keyboard.press('/');
  const input = page.locator('#chapter-find-input');
  const count = page.locator('#chapter-find-count');
  const status = page.locator('#chapter-find-status');
  for (const short of ['！ ？', '𠮷。']) {
    await input.fill(short);
    await input.press('Enter');
    assert.match(await status.innerText(), /至少输入 2 个字/);
    assert.equal(await count.innerText(), '0');
    assert.equal(page.url(), chapter + '#p2');
  }
  assert.equal(requests.filter((url) => /\.(js|wasm|sqlite)$/.test(url)).length, 0);

  // 放慢首次词典读取，模拟输入完立即回车。不得用尚未就绪的结果跳去全作搜索。
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  await page.route('**/*.js', async (route) => {
    await gate;
    await route.continue();
  });
  try {
    await input.fill('回港');
    await input.press('Enter');
    await input.fill(query);
    await input.press('Enter');
    assert.equal(page.url(), chapter + '#p2');
  } finally {
    release();
  }
  await page.locator('#p1b0.hl').waitFor();
  const target = page.url();
  assert.equal(target, chapter + '#p1b0');
  assert.equal(await count.innerText(), '1/1');
  assert.equal(await page.locator('.chapter-find-snippet').innerText(), raw);
  assert.ok(requests.every((url) => !/\.(wasm|sqlite)$/.test(url)));

  await page.locator('#chapter-find-all').click();
  const result = page.locator('#search-results a').first();
  assert.equal(await result.textContent(), raw);
  await result.click();
  await page.locator('#p1b0.hl').waitFor();
  assert.equal(page.url(), target);
});

test('手机话内查找：选中结果后可直接阅读气泡，保留逐处翻阅和返回列表', { timeout: 120_000 }, async (t) => {
  const demo = await startDemo({ port: 0 });
  t.after(demo.close);
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  await page.goto('http://127.0.0.1:' + demo.port + '/beacon/v1/signal/#p2');
  // 为同一张样页补入重复出现的台词，让结果列表足以遮住屏幕中央。
  await page.locator('#p2 .text-layer').evaluate((layer) => {
    for (let i = 1; i <= 43; i++) {
      const box = layer.firstElementChild.cloneNode(false);
      box.id = 'p2b' + i;
      box.textContent = '今晚出发，第 ' + i + ' 次';
      layer.append(box);
    }
  });
  const open = page.locator('#mobile-find-btn');
  const panel = page.locator('#chapter-find-popover');
  const input = page.locator('#chapter-find-input');
  const results = page.locator('#chapter-find-list button');
  const expand = page.getByRole('button', { name: '返回结果' });
  const count = page.locator('#chapter-find-count');
  const next = page.getByRole('button', { name: '下一处匹配' });
  await mobileAction(page, 'find');
  await input.fill('今晚');
  await results.nth(39).waitFor();
  const full = await panel.boundingBox();
  await results.first().tap();
  await page.locator('#p1b0.hl').waitFor();
  const compact = await panel.boundingBox();
  assert.ok(compact.height < full.height / 2);
  assert.equal(await count.innerText(), '1/44');
  assert.ok(await page.locator('#p1b0').evaluate((box) => {
    const rect = box.getBoundingClientRect();
    return box.closest('.frame').contains(box.ownerDocument.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2));
  }), '命中气泡的中心应在视口中，未选字时点击仍落在画布上');
  await page.getByRole('button', { name: '上一处匹配' }).tap();
  await page.locator('#p2b43.hl').waitFor();
  assert.equal(await count.innerText(), '44/44');
  await expand.tap();
  assert.equal(await results.count(), 4);
  assert.equal(await results.last().getAttribute('aria-current'), 'true');
  assert.equal(await results.last().evaluate((el) => el === el.ownerDocument.activeElement), true);
  await results.last().tap();
  await next.tap();
  await page.locator('#p1b0.hl').waitFor();
  await expand.tap();
  assert.equal(await input.inputValue(), '今晚');
  assert.equal(await results.first().getAttribute('aria-current'), 'true');
  assert.equal(await results.first().evaluate((el) => el === el.ownerDocument.activeElement), true);

  await input.fill('回港');
  await input.press('Enter');
  await page.locator('#p2b0.hl').waitFor();
  assert.equal(await count.innerText(), '1/1');
  assert.equal(await expand.evaluate((el) => el === el.ownerDocument.activeElement), true);
  const readingY = await page.evaluate(() => globalThis.scrollY);
  await expand.press('Escape');
  assert.equal(await panel.isVisible(), false);
  assert.equal(await open.getAttribute('aria-expanded'), 'false');
  assert.equal(await page.evaluate(() => globalThis.scrollY), readingY);
  await mobileAction(page, 'find');
  assert.equal(await input.inputValue(), '回港');
  assert.equal(await results.first().isVisible(), true);
});

test('话内搜索：分组查看全部匹配，选中结果后可逐处跨组定位', { timeout: 120_000 }, async (t) => {
  const demo = await startDemoWithRepeatedLines(t, 85);
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.addInitScript(() => globalThis.localStorage.setItem('gallery:reader:settings', JSON.stringify({ mode: 'long' })));
  await page.goto('http://127.0.0.1:' + demo.port + '/beacon/v1/signal/#p1b0');
  await page.locator('#p1b0.hl').waitFor();
  await page.keyboard.press('/');
  const input = page.locator('#chapter-find-input');
  const list = page.locator('#chapter-find-list');
  const groups = page.getByRole('group', { name: '匹配结果分组' });
  const nextGroup = groups.getByRole('button', { name: '下一组' });
  const prevGroup = groups.getByRole('button', { name: '上一组' });
  async function checkGroup(start, end) {
    await page.getByText(`第 ${start}–${end} 处，共 85 处匹配`, { exact: true }).waitFor();
    assert.deepEqual(await list.locator('.chapter-find-snippet').allTextContents(),
      Array.from({ length: end - start + 1 }, (_, i) => '灯塔来信' + (start + i)));
    assert.equal(await list.evaluate((el) => el.start), start);
  }
  await input.fill('燈塔來信');
  await checkGroup(1, 40);
  assert.equal(await prevGroup.isDisabled(), true);
  const readingY = await page.evaluate(() => globalThis.scrollY);
  await nextGroup.press('Enter');
  await checkGroup(41, 80);
  assert.equal(await list.locator('button:focus').innerText(), '第 2 页\n灯塔来信41');
  await page.keyboard.press('Tab');
  assert.equal(await list.locator('button:focus').getAttribute('data-hit-index'), '41');
  await nextGroup.click();
  await checkGroup(81, 85);
  assert.equal(await nextGroup.isDisabled(), true);
  await prevGroup.click();
  await checkGroup(41, 80);
  assert.equal(new URL(page.url()).hash, '#p1b0');
  assert.equal(await page.evaluate(() => globalThis.scrollY), readingY);
  assert.equal(await page.locator('#chapter-find-count').innerText(), '0/85');
  await list.getByRole('button').last().press('Enter');
  await page.locator('#p2b79.hl').waitFor();
  await page.getByRole('button', { name: '下一处匹配' }).click();
  await checkGroup(81, 85);
  await page.locator('#p2b80.hl').waitFor();
  assert.equal(await list.locator('[aria-current="true"] .chapter-find-snippet').innerText(), '灯塔来信81');
  await page.setViewportSize({ width: 520, height: 700 });
  await page.getByRole('button', { name: '上一处匹配' }).click();
  await page.locator('#p2b79.hl').waitFor();
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.waitForFunction(() => {
    const hit = globalThis.document.querySelector('#chapter-find-list [aria-current="true"]');
    const rect = hit.getBoundingClientRect();
    return hit.dataset.hitIndex === '79' && hit.contains(globalThis.document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2));
  });
  await input.fill('今晚燈塔');
  await page.getByText('本话找到 1 处匹配', { exact: true }).waitFor();
  assert.equal(await groups.isVisible(), false);
  await input.fill('燈塔來信');
  await checkGroup(1, 40);
  assert.equal(await list.locator('[aria-current="true"]').count(), 0);
});

test('书架备份迁移：新浏览器导入后可在不同宽度接着读同一格长图', { timeout: 120_000 }, async (t) => {
  const { context, page, origin, chapter, scrollToArt, waitForArt } = await tallChapterFixture(t);
  await page.goto(origin + chapter + '#p2');
  await scrollToArt(0.57);
  await page.goto(origin + '/library/');
  const ready = page.waitForEvent('download');
  await page.getByRole('button', { name: '下载备份' }).click();
  const download = await ready;
  const path = await download.path();
  const record = await page.evaluate(() => JSON.parse(localStorage.getItem('gallery:progress:beacon/v1/signal')));
  assert.ok(Math.abs(record.longOffset - 5700) <= 2);
  const { progress } = JSON.parse(await readFile(path, 'utf8'));
  assert.equal(progress[0].longOffset, record.longOffset);

  const other = await context.browser().newContext({ viewport: { width: 700, height: 700 } });
  t.after(() => other.close());
  const receiver = await other.newPage();
  await receiver.goto(origin + '/library/');
  await receiver.locator('#backup-file').setInputFiles(path);
  await receiver.locator('#backup-preview').waitFor();
  assert.equal(await receiver.evaluate(() => localStorage.getItem('gallery:progress:beacon/v1/signal')), null);
  await receiver.getByRole('button', { name: '确认导入' }).click();
  await receiver.locator('#history-list a').first().click();
  await waitForArt(record.longOffset / 10000, receiver);
  assert.equal(new URL(receiver.url()).hash, '#p2');
  await receiver.reload();
  await waitForArt(record.longOffset / 10000, receiver);
  assert.equal(await receiver.evaluate(() => localStorage.getItem('gallery:reader:settings')), null);
});

test('手机书架：从漫画返回时找回筛选后的书签、已展开的列表和焦点', { timeout: 120_000 }, async (t) => {
  const dataDir = await mkdtemp(join(tmpdir(), 'pagehaven-bookmark-list-'));
  t.after(() => rm(dataDir, { recursive: true, force: true }));
  await cp(new URL('../demo/data/', import.meta.url), dataDir, { recursive: true });
  const meta = join(dataDir, 'meta/beacon.yaml');
  const series = parse(await readFile(meta, 'utf8'));
  const chapter = series.issues[0].chapters[0];
  chapter.pages = Array.from({ length: 64 }, (_, i) => ({ ...chapter.pages[i % 2], n: i + 1 }));
  await writeFile(meta, stringify(series));
  const demo = await startDemo({ port: 0, dataDir });
  t.after(demo.close);
  const browser = await chromium.launch({ args: ['--disable-features=BackForwardCache'] });
  t.after(() => browser.close());
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  const page = await context.newPage();
  const origin = 'http://127.0.0.1:' + demo.port;
  const library = origin + '/library/#library-bookmarks';
  await page.goto(origin);
  await page.evaluate(() => {
    const ids = Array.from({ length: 64 }, (_, i) => 'beacon/v1/signal/p' + (i + 1));
    globalThis.localStorage.setItem('gallery:favorites:beacon/v1/signal', JSON.stringify(ids));
    for (const id of ids.slice(2)) globalThis.localStorage.setItem('gallery:bookmark-note:' + id,
      JSON.stringify({ version: 1, note: '海岸线', updatedAt: 10 }));
  });
  await page.goto(library);
  const search = page.getByRole('searchbox', { name: '查找书签' });
  const filter = page.locator('#bookmark-filter');
  const rows = page.locator('#bookmark-list > li');
  const selected = page.getByRole('link', { name: '潮汐手记 · 晚潮 · 第 57 页' });
  await filter.selectOption('beacon');
  await search.fill('海岸线');
  await page.getByRole('button', { name: '显示更多书签' }).tap();
  const firstNew = rows.nth(50).getByRole('link');
  assert.equal(await page.locator(':focus').getAttribute('href'), '/beacon/v1/signal/#p53');
  assert.equal(await firstNew.evaluate((link) => {
    const rect = link.getBoundingClientRect();
    return link === link.ownerDocument.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2);
  }), true);
  await page.keyboard.press('Tab');
  assert.equal(await page.locator(':focus').textContent(), '编辑备注');
  await selected.tap();
  await page.waitForURL(origin + '/beacon/v1/signal/#p57');
  await page.goBack();
  await rows.first().waitFor();
  assert.equal(await search.inputValue(), '海岸线');
  assert.equal(await filter.inputValue(), 'beacon');
  assert.equal(await rows.count(), 62);
  assert.equal(await page.locator(':focus').getAttribute('href'), '/beacon/v1/signal/#p57');
  assert.equal(await selected.evaluate((link) => {
    const rect = link.getBoundingClientRect();
    return link === link.ownerDocument.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2);
  }), true);
  assert.equal(page.url(), library);
  await page.goForward();
  await page.waitForURL(origin + '/beacon/v1/signal/#p57');
  await page.goBack();
  await selected.waitFor();
  assert.equal(await page.locator(':focus').getAttribute('href'), '/beacon/v1/signal/#p57');
  await selected.press('Enter');
  await page.waitForURL(origin + '/beacon/v1/signal/#p57');
  await page.evaluate(() => globalThis.localStorage.removeItem('gallery:bookmark-note:beacon/v1/signal/p57'));
  await page.goBack();
  await rows.first().waitFor();
  assert.equal(await rows.count(), 61);
  assert.equal(await selected.count(), 0);
  assert.equal(await page.locator(':focus').getAttribute('id'), 'bookmark-search');

  const fresh = await context.newPage();
  await fresh.goto(library);
  await fresh.locator('#bookmark-list > li').first().waitFor();
  assert.equal(await fresh.locator('#bookmark-search').inputValue(), '');
  assert.equal(await fresh.locator('#bookmark-filter').inputValue(), '');
  assert.equal(await fresh.locator('#bookmark-list > li').count(), 50);
});

test('中文输入：取消候选时保留阅读器、书架备注草稿和话内搜索', { timeout: 120_000 }, async (t) => {
  const demo = await startDemo({ port: 0 });
  t.after(demo.close);
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  const ime = await page.context().newCDPSession(page);
  async function cancelCandidate(input, draft) {
    await input.fill(draft);
    await input.press('End');
    await ime.send('Input.imeSetComposition', { text: 'deng', selectionStart: 4, selectionEnd: 4 });
    assert.equal(await input.inputValue(), draft + 'deng');
    await page.keyboard.press('Escape');
    assert.equal(await input.isVisible(), true, '取消候选时输入框仍然可见');
    assert.equal(await input.evaluate((field) => field === field.ownerDocument.activeElement), true);
    // 没有系统候选窗的 Chromium 用输入法协议结束组合，撤去尚未上屏的拼音。
    await ime.send('Input.imeSetComposition', { text: '', selectionStart: 0, selectionEnd: 0 });
    assert.equal(await input.inputValue(), draft);
  }

  await page.addInitScript(() => globalThis.localStorage.setItem('gallery:reader:settings', JSON.stringify({ mode: 'long' })));
  await page.goto('http://127.0.0.1:' + demo.port + '/beacon/v1/signal/#p2b0');
  await page.locator('#p2b0.hl').waitFor();
  await mobileAction(page, 'bookmarks');
  await page.getByRole('button', { name: '添加备注' }).tap();
  await cancelCandidate(page.locator('#reader-bookmark-note'), '回港');
  await page.getByRole('button', { name: '保存书签和备注' }).tap();
  assert.equal(await page.locator('[data-bookmark-current-note]').innerText(), '回港');

  await page.locator('#mobile-bookmarks-close').tap();
  const trigger = page.locator('#mobile-find-btn');
  await mobileAction(page, 'find');
  const query = page.getByRole('searchbox', { name: '搜索漫画内容' });
  const clear = page.getByRole('button', { name: '清空搜索词' });
  await query.fill('回');
  await clear.tap();
  assert.equal(await clear.isVisible(), false);
  await cancelCandidate(query, '回港');
  await clear.tap();
  assert.equal(await query.inputValue(), '');
  assert.equal(await query.evaluate((field) => field === field.ownerDocument.activeElement), true);
  await query.fill('今');
  await ime.send('Input.imeSetComposition', { text: '晚', selectionStart: 1, selectionEnd: 1 });
  await page.locator('#chapter-find-list button').first().waitFor();
  await page.keyboard.press('Enter');
  await ime.send('Input.insertText', { text: '晚' });
  assert.equal(await query.inputValue(), '今晚');
  assert.equal(await page.locator('#chapter-find-count').innerText(), '0/1');
  assert.equal(new URL(page.url()).hash, '#p2b0', '确认候选词保留原页，等待读者主动跳转');
  await query.press('Escape');
  assert.equal(await query.isVisible(), false);
  assert.equal(await trigger.evaluate((button) => button === button.ownerDocument.activeElement), true);
  assert.equal(new URL(page.url()).hash, '#p2b0');
  await mobileAction(page, 'find');
  await query.press('Enter');
  await page.locator('#p1b0.hl').waitFor();
  await page.getByRole('button', { name: '返回结果' }).press('Escape');

  await mobileAction(page, 'bookmarks');
  await page.getByRole('link', { name: '查看全部书签' }).tap();
  const edit = page.getByRole('button', { name: '编辑备注' });
  await edit.tap();
  const note = page.locator('#library-bookmark-note');
  await cancelCandidate(note, '准备补充的备注');
  await note.press('Escape');
  assert.equal(await note.isVisible(), false);
  await edit.tap();
  assert.equal(await note.inputValue(), '回港', '普通 Esc 仍会取消未保存的修改');
});
