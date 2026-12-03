// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Pagehaven · 页间 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
import assert from 'node:assert/strict';
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { chromium } from 'playwright';
import { parse, stringify } from 'yaml';
import { startDemo } from '../demo.mjs';

const CHAPTER = '/beacon/v1/signal/';
const PROGRESS = 'gallery:progress:beacon/v1/signal';
const SETTINGS = 'gallery:reader:settings';
// 留出单击/双击仲裁窗口，随后核对浏览器兼容 click 没有追加第二个阅读动作。
const TAP_SETTLE_MS = 350;

async function fixture(t) {
  const dataDir = await mkdtemp(join(tmpdir(), 'pagehaven-mobile-reader-'));
  let demo;
  let browser;
  let cacheBrowser;
  t.after(async () => {
    await cacheBrowser?.close();
    await browser?.close();
    await demo?.close();
    await rm(dataDir, { recursive: true, force: true });
  });
  await cp(new URL('../demo/data/', import.meta.url), dataDir, { recursive: true });
  const metaPath = join(dataDir, 'meta/beacon.yaml');
  const meta = parse(await readFile(metaPath, 'utf8'));
  const chapter = meta.issues[0].chapters[0];
  const art = chapter.pages;
  // 从中间页验证一次翻动：两页样章会把错误的第二次翻页隐藏在末页边界上。
  chapter.pages = Array.from({ length: 6 }, (_, i) => ({ ...art[i % art.length], n: i + 1 }));
  meta.issues[0].chapters.push({
    id: 'harbor', number: 2, title: '归港',
    pages: art.map((page, i) => ({ ...page, n: i + 1 })),
  });
  await writeFile(metaPath, stringify(meta));
  demo = await startDemo({ port: 0, dataDir, mobileReader: true });
  browser = await chromium.launch();
  const origin = 'http://127.0.0.1:' + demo.port;

  async function open(t, {
    settings = {}, hash = '#p3', mobile = true, javaScriptEnabled = true,
    viewport = { width: 390, height: 844 }, useBackForwardCache = false, reducedMotion = 'reduce',
  } = {}) {
    if (useBackForwardCache && !cacheBrowser) {
      // 与既有真实 BFCache 回归相同：headless shell 不足以证明页面被原样恢复。
      cacheBrowser = await chromium.launch({
        ...(process.env.PAGEHAVEN_TEST_BFCACHE_CHROMIUM
          ? { executablePath: process.env.PAGEHAVEN_TEST_BFCACHE_CHROMIUM }
          : { channel: 'chromium' }),
        ignoreDefaultArgs: ['--disable-back-forward-cache'],
        args: [
          '--enable-features=BackForwardCache',
          // 此浏览器仅供手机 BFCache 用例。导航撤销 CDP 的临时触摸覆盖时，
          // 原生设备默认值仍须是触屏，避免 pagehide 前意外切成桌面而改变测试前提。
          // Chromium: blink/common/switches.cc 规定 --blink-settings 的 name=value 格式；
          // https://github.com/chromium/chromium/blob/main/third_party/blink/common/switches.cc
          // PointerCoarseType=2、HoverNone=1：
          // https://github.com/chromium/chromium/blob/main/third_party/blink/public/mojom/webpreferences/web_preferences.mojom
          '--blink-settings=primaryPointerType=2,availablePointerTypes=2,primaryHoverType=1,availableHoverTypes=1',
        ],
      });
    }
    const context = await (useBackForwardCache ? cacheBrowser : browser).newContext({
      viewport, isMobile: mobile, hasTouch: mobile, javaScriptEnabled, reducedMotion,
    });
    t.after(() => context.close());
    if (javaScriptEnabled) {
      await context.addInitScript(({ key, value }) => {
        if (!globalThis.localStorage.getItem(key)) globalThis.localStorage.setItem(key, JSON.stringify(value));
      }, { key: SETTINGS, value: { mode: 'single', fit: 'screen', dir: 'ltr', ...settings } });
    }
    const page = await context.newPage();
    page.setDefaultTimeout(10_000);
    const errors = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await page.goto(origin + CHAPTER + hash);
    if (javaScriptEnabled) {
      await page.waitForFunction(() => Boolean(globalThis.document.getElementById('reader')?.galleryReader));
      if (mobile) {
        await page.waitForFunction(() => globalThis.document.body.classList.contains('reader-mobile')
          && Boolean(globalThis.document.getElementById('reader')?.galleryMobileInput));
        await page.locator('#mobile-menu-btn').waitFor({ state: 'visible' });
      }
      await page.locator('.page.current[data-image-state="loaded"]').first().waitFor();
    }
    return { context, page, errors };
  }
  return { open, origin };
}

async function snapshot(page) {
  return page.evaluate((key) => ({
    page: globalThis.document.getElementById('reader').galleryReader.getState().page,
    hash: globalThis.location.hash,
    progress: JSON.parse(globalThis.localStorage.getItem(key)),
  }), PROGRESS);
}

async function expectPage(page, n) {
  await page.waitForFunction((n) => {
    const reader = globalThis.document.getElementById('reader');
    return reader?.galleryReader?.getState().page === n
      && JSON.parse(globalThis.localStorage.getItem('gallery:progress:' + reader.dataset.key))?.n === n;
  }, n).catch((error) => {
    throw new Error('期望页码 ' + n + '，实际 URL ' + page.url(), { cause: error });
  });
  assert.ok(await page.locator('#p' + n).isVisible(), '当前页必须同时呈现在画面中');
}

async function settleTap(page) {
  await page.waitForTimeout(TAP_SETTLE_MS);
}

async function menu(page, open) {
  const current = await page.locator('body').evaluate((body) => body.classList.contains('mobile-controls-open'));
  if (current !== open) await page.locator(open ? '#mobile-menu-btn' : '#mobile-close-btn').tap();
  await page.waitForFunction((wanted) =>
    globalThis.document.body.classList.contains('mobile-controls-open') === wanted, open);
}

async function canvasPoint(page, fraction = 0.5) {
  const n = (await snapshot(page)).page;
  const rect = await page.locator('#p' + n + ' .frame').boundingBox();
  assert.ok(rect && rect.width > 0 && rect.height > 0);
  const size = page.viewportSize();
  return {
    x: Math.max(8, Math.min(size.width - 8, rect.x + rect.width * fraction)),
    y: Math.max(90, Math.min(size.height - 130, rect.y + rect.height * 0.55)),
  };
}

async function touch(cdp, type, points = []) {
  await cdp.send('Input.dispatchTouchEvent', { type, touchPoints: points });
}

async function drag(cdp, from, to, { finish = true } = {}) {
  await touch(cdp, 'touchStart', [{ ...from, id: 1 }]);
  for (let i = 1; i <= 6; i++) {
    await touch(cdp, 'touchMove', [{
      x: from.x + (to.x - from.x) * i / 6,
      y: from.y + (to.y - from.y) * i / 6,
      id: 1,
    }]);
  }
  if (finish) await touch(cdp, 'touchEnd');
}

async function swipe(page, cdp, direction) {
  const center = await canvasPoint(page);
  const distance = Math.min(90, page.viewportSize().width * 0.22);
  await drag(cdp,
    { x: center.x - direction * distance, y: center.y },
    { x: center.x + direction * distance, y: center.y });
  await settleTap(page);
}

test('移动阅读真实浏览器：触摸、面板与桌面共存', { timeout: 180_000 }, async (t) => {
  const f = await fixture(t);

  await t.test('手机文字随浏览器字号放大，窄屏和横屏都能从搜索结果回到漫画', async (t) => {
    const { context, page } = await f.open(t, { viewport: { width: 320, height: 568 } });
    const cdp = await context.newCDPSession(page);
    async function fontStyle(selector) {
      return page.locator(selector).first().evaluate((el) => {
        const style = globalThis.getComputedStyle(el);
        return { size: parseFloat(style.fontSize), weight: Number(style.fontWeight) };
      });
    }
    async function assertFits(selector) {
      const bounds = await page.locator(selector).evaluate((el) => {
        const rect = el.getBoundingClientRect();
        const viewport = el.ownerDocument.documentElement;
        return { left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom,
          width: viewport.clientWidth, height: viewport.clientHeight, overflow: el.scrollWidth - el.clientWidth };
      });
      assert.ok(bounds.right > bounds.left && bounds.left >= -1 && bounds.right <= bounds.width + 1
        && bounds.top >= -1 && bounds.bottom <= bounds.height + 1 && bounds.overflow <= 1,
        selector + ' 应在视口内且无需横向滚动 ' + JSON.stringify(bounds));
    }

    for (const [width, height, font] of [[320, 568, 16], [320, 568, 24], [844, 390, 24]]) {
      await page.setViewportSize({ width, height });
      await cdp.send('Page.setFontSizes', { fontSizes: { standard: font, fixed: font } });
      // 用户打开章节前已设置好系统字号，首屏直接按该字号排版。
      await page.reload();
      await page.locator('#mobile-menu-btn').waitFor();
      assert.equal((await fontStyle('html')).size, font);
      // 让紧凑条同时出现两位数计数、前后按钮和「返回结果」。
      await page.locator('#p2 .text-layer').evaluate((layer) => {
        for (let index = 1; index <= 11; index++) {
          const box = layer.firstElementChild.cloneNode(false);
          box.id = 'p2b' + index;
          box.textContent = '灯塔已经亮了，第 ' + index + ' 次。';
          layer.append(box);
        }
      });
      await menu(page, true);
      const title = await fontStyle('.mobile-reader-title h1');
      const subtitle = await fontStyle('.mobile-reader-title p');
      const action = await fontStyle('#mobile-settings-btn span:last-child');
      assert.ok(title.size > font && title.weight > subtitle.weight, '章节标题应比正文大、比副标题更醒目');
      assert.ok(subtitle.size >= font * 0.8 && action.size >= font * 0.85);
      await assertFits('.mobile-reader-top');
      await assertFits('.mobile-reader-actions');

      await page.locator('#mobile-settings-btn').tap();
      const heading = await fontStyle('#settings h2');
      const option = await fontStyle('#settings label:has([name="reader-mode"]:not(:checked))');
      assert.ok(option.size >= font && heading.size > option.size && heading.weight > option.weight);
      assert.ok((await fontStyle('#settings label:has([name="reader-mode"]:checked)')).weight > option.weight);
      await assertFits('#settings');
      await page.locator('#mobile-settings-close').tap();

      await page.locator('#mobile-toc-btn').tap();
      await page.locator('#toc-progress-filter').waitFor();
      assert.ok((await fontStyle('#toc-progress-filter')).size >= font);
      await assertFits('#toc');
      await page.locator('#toc-close').tap();

      await page.locator('#mobile-bookmarks-btn').tap();
      await page.locator('[data-bookmark-edit]').tap();
      assert.ok((await fontStyle('#reader-bookmark-note')).size >= font);
      await assertFits('#reader-bookmarks');
      await page.locator('[data-bookmark-cancel]').tap();
      await page.locator('#mobile-bookmarks-close').tap();

      await page.locator('#mobile-find-btn').tap();
      const input = page.locator('#chapter-find-input');
      await input.fill('灯塔');
      const hit = page.locator('.chapter-find-hit').first();
      await hit.waitFor();
      assert.equal(await page.locator('#chapter-find-next').isVisible(), true);
      const inputStyle = await fontStyle('#chapter-find-input');
      const textWidth = await input.evaluate((el) => {
        const style = globalThis.getComputedStyle(el);
        return el.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
      });
      assert.ok(inputStyle.size >= font && textWidth >= 4 * inputStyle.size, '多处匹配时输入框能同时显示四个汉字');
      const line = await fontStyle('.chapter-find-snippet');
      const badge = await fontStyle('.chapter-find-page');
      assert.ok(line.size >= font && line.size > badge.size && badge.size >= font * 0.8);
      await assertFits('#chapter-find-popover');
      await hit.tap();
      await page.locator('#p1b0.hl').waitFor();
      await page.getByRole('button', { name: '上一处匹配' }).tap();
      assert.equal(await page.locator('#chapter-find-count').innerText(), '12/12');
      await assertFits('#chapter-find-popover.browsing-hits');
      await page.getByRole('button', { name: '返回结果' }).tap();
      assert.equal(await input.inputValue(), '灯塔');
      await page.locator('#chapter-find-close').tap();
    }
  });

  await t.test('中央点击与一次横划只执行一个动作，取消或第二指不会遗留翻页', async (t) => {
    const { context, page, errors } = await f.open(t);
    const cdp = await context.newCDPSession(page);
    await menu(page, false);
    const before = await snapshot(page);
    const center = await canvasPoint(page);
    await page.touchscreen.tap(center.x, center.y);
    await settleTap(page);
    assert.equal(await page.locator('body').evaluate((body) => body.classList.contains('mobile-controls-open')), true);
    assert.deepEqual(await snapshot(page), before, '中央触摸及兼容 click 都不应翻页');
    await menu(page, false);

    await swipe(page, cdp, -1);
    await expectPage(page, 4);
    await page.waitForTimeout(450);
    assert.equal((await snapshot(page)).page, 4, '一次横划后的兼容 click 不得再次翻到第 5 页');
    await swipe(page, cdp, 1);
    await expectPage(page, 3);

    const unchanged = await snapshot(page);
    const point = await canvasPoint(page);
    await drag(cdp, point, { x: point.x - 6, y: point.y - 130 });
    await settleTap(page);
    assert.deepEqual(await snapshot(page), unchanged, '竖向阅读动作不能变成横向翻页');

    await touch(cdp, 'touchStart', [{ ...point, id: 1 }]);
    await touch(cdp, 'touchMove', [{ x: point.x - 80, y: point.y, id: 1 }]);
    await touch(cdp, 'touchCancel');
    await settleTap(page);
    assert.deepEqual(await snapshot(page), unchanged, '系统取消不能提交翻页');

    // 第二个触点加入后再退出，整次动作不能重新降级成一次单指翻页。
    await touch(cdp, 'touchStart', [{ ...point, id: 1 }]);
    await touch(cdp, 'touchStart', [{ ...point, id: 1 }, { x: point.x + 40, y: point.y + 50, id: 2 }]);
    await touch(cdp, 'touchMove', [{ x: point.x - 70, y: point.y, id: 1 }, { x: point.x - 30, y: point.y + 50, id: 2 }]);
    await touch(cdp, 'touchEnd');
    await settleTap(page);
    assert.deepEqual(await snapshot(page), unchanged, '多指动作不能在结束时翻页');
    await swipe(page, cdp, -1);
    await expectPage(page, 4);
    const mousePoint = await canvasPoint(page, 0.85);
    await page.mouse.click(mousePoint.x, mousePoint.y);
    await settleTap(page);
    await expectPage(page, 5);
    assert.deepEqual(errors, []);
  });

  await t.test('双击放大后的拖动留在当前图，原生浏览器缩放同样不翻页', async (t) => {
    const { context, page, errors } = await f.open(t);
    const cdp = await context.newCDPSession(page);
    await menu(page, false);
    const before = await snapshot(page);
    const center = await canvasPoint(page);
    const image = page.locator('#p3 .frame img');
    const normalImage = await image.boundingBox();
    await page.touchscreen.tap(center.x, center.y);
    await page.touchscreen.tap(center.x, center.y);
    await page.locator('#p3 .frame.reader-zoomed').waitFor();
    assert.deepEqual(await snapshot(page), before, '双击缩放不是两次单击翻页');
    await page.waitForFunction((width) =>
      globalThis.document.querySelector('#p3 .frame img').getBoundingClientRect().width >= width * 1.9,
    normalImage.width);
    const originalImage = await image.boundingBox();
    assert.ok(originalImage.width >= normalImage.width * 1.9, '图片应实际放大，而非只更新状态类名');
    await drag(cdp, center, { x: center.x - 80, y: center.y - 45 });
    await settleTap(page);
    const movedImage = await image.boundingBox();
    assert.ok(Math.abs(movedImage.x - originalImage.x) > 10 || Math.abs(movedImage.y - originalImage.y) > 10,
      '放大后的拖动应实际移动图片，而不是完全禁用手势');
    assert.deepEqual(await snapshot(page), before);
    // 浏览器原生放大叠在图内放大之上时，单指移动仍需交还给浏览器。
    await cdp.send('Emulation.setPageScaleFactor', { pageScaleFactor: 2 });
    await page.waitForFunction(() => globalThis.visualViewport.scale > 1.5);
    const combinedPanStart = await page.evaluate(() => globalThis.visualViewport.offsetLeft);
    await drag(cdp, { x: 170, y: 220 }, { x: 70, y: 220 });
    await settleTap(page);
    assert.ok(await page.evaluate((start) => globalThis.visualViewport.offsetLeft > start + 20, combinedPanStart),
      '原生缩放与图内缩放叠加时仍能横向平移，不能把图片左右区域锁住');
    assert.deepEqual(await snapshot(page), before);
    await cdp.send('Emulation.setPageScaleFactor', { pageScaleFactor: 1 });
    await page.waitForFunction(() => globalThis.visualViewport.scale === 1);
    await page.touchscreen.tap(center.x, center.y);
    await page.touchscreen.tap(center.x, center.y);
    await page.waitForFunction(() => !globalThis.document.querySelector('.frame.reader-zoomed'));

    // 这里验证真实浏览器缩放状态下的导航边界；不把设置 scale 当作真机双指体验。
    await cdp.send('Emulation.setPageScaleFactor', { pageScaleFactor: 2 });
    await page.waitForFunction(() => globalThis.visualViewport.scale > 1.5);
    const nativePanStart = await page.evaluate(() => globalThis.visualViewport.offsetLeft);
    await drag(cdp, { x: 150, y: 220 }, { x: 65, y: 220 });
    await settleTap(page);
    assert.ok(await page.evaluate((start) => globalThis.visualViewport.offsetLeft > start + 20, nativePanStart),
      '原生缩放后可以横向查看画面，禁止翻页不应同时禁止浏览器平移');
    assert.deepEqual(await snapshot(page), before);
    await cdp.send('Emulation.setPageScaleFactor', { pageScaleFactor: 1 });
    await page.waitForFunction(() => globalThis.visualViewport.scale === 1);
    await swipe(page, cdp, -1);
    await expectPage(page, 4);
    assert.deepEqual(errors, []);
  });

  await t.test('横屏 RTL 双页的真实横划只映射一次方向并按跨页移动', async (t) => {
    const { context, page, errors } = await f.open(t, {
      settings: { mode: 'double', dir: 'rtl' }, viewport: { width: 844, height: 390 },
    });
    const cdp = await context.newCDPSession(page);
    await menu(page, false);
    assert.equal(await page.locator('.page.current').count(), 2);
    const beforeMenu = await snapshot(page);
    // 接缝旁仍属于整块画布的中央；不能按单张图左缘/右缘误判翻页区。
    await page.touchscreen.tap(page.viewportSize().width / 2 + 4, page.viewportSize().height / 2);
    await settleTap(page);
    assert.deepEqual(await snapshot(page), beforeMenu);
    assert.equal(await page.locator('body').evaluate((body) => body.classList.contains('mobile-controls-open')), true);
    await menu(page, false);
    await swipe(page, cdp, -1);
    await expectPage(page, 1);
    await swipe(page, cdp, 1);
    await expectPage(page, 3);
    assert.equal(await page.evaluate((key) => JSON.parse(globalThis.localStorage.getItem(key)).mode, SETTINGS), 'double');
    assert.deepEqual(errors, []);
  });

  await t.test('普通气泡区域仍是阅读画布，选字及浮层操作不穿透底层', async (t) => {
    const { context, page, errors } = await f.open(t, { hash: '#p1' });
    const cdp = await context.newCDPSession(page);
    await menu(page, false);
    const before = await snapshot(page);
    const box = await page.locator('#p1b0').boundingBox();
    assert.ok(box);
    // 选气泡内部且位于画布中央的位置，验证默认命中仍按阅读手势处理。
    await page.touchscreen.tap(box.x + box.width * 0.8, box.y + box.height / 2);
    await settleTap(page);
    assert.equal(await page.locator('body').evaluate((body) => body.classList.contains('mobile-controls-open')), true);
    assert.equal(await page.locator('#text-copy-popover').isVisible(), false);
    assert.deepEqual(await snapshot(page), before);

    await page.locator('#mobile-text-btn').tap();
    await page.waitForFunction(() => globalThis.document.body.classList.contains('mobile-text-mode'));
    await page.locator('#p1b0').tap();
    await page.locator('#text-copy-popover').waitFor({ state: 'visible' });
    assert.match(await page.locator('#text-copy-preview').innerText(), /灯塔/);
    const preview = await page.locator('#text-copy-preview').boundingBox();
    await drag(cdp,
      { x: preview.x + preview.width * 0.8, y: preview.y + preview.height / 2 },
      { x: preview.x + preview.width * 0.2, y: preview.y + preview.height / 2 });
    await settleTap(page);
    assert.deepEqual(await snapshot(page), before);
    await page.locator('#text-copy-close').tap();
    await menu(page, true);
    await page.locator('#mobile-text-btn').tap();
    await page.waitForFunction(() => !globalThis.document.body.classList.contains('mobile-text-mode'));

    // 在手势尚未结束时，通过另一条合法输入路径打开目录。
    await menu(page, false);
    await page.evaluate(() => globalThis.document.activeElement?.blur());
    const center = await canvasPoint(page);
    await touch(cdp, 'touchStart', [{ ...center, id: 1 }]);
    await page.keyboard.press('t');
    await page.locator('#toc').waitFor({ state: 'visible' });
    await touch(cdp, 'touchMove', [{ x: center.x - 100, y: center.y, id: 1 }]);
    await touch(cdp, 'touchEnd');
    await settleTap(page);
    assert.deepEqual(await snapshot(page), before, '中途打开面板应取消底层手势');
    await page.locator('#toc-close').tap();
    await menu(page, false);
    await swipe(page, cdp, -1);
    await expectPage(page, 2);
    assert.deepEqual(errors, []);
  });

  await t.test('进度拖动松手才提交，旋转的临时单页不覆盖双页偏好，末页可继续下一章', async (t) => {
    const { context, page, errors } = await f.open(t, { settings: { mode: 'double' }, hash: '#p2' });
    const cdp = await context.newCDPSession(page);
    await expectPage(page, 2);
    assert.equal(await page.locator('.page.current').count(), 1, '手机竖屏先呈现单页');
    assert.equal(await page.evaluate((key) => JSON.parse(globalThis.localStorage.getItem(key)).mode, SETTINGS), 'double');
    await menu(page, true);
    const range = page.locator('#mobile-page-range');
    const rect = await range.boundingBox();
    assert.ok(rect && rect.width > 0);
    const before = await snapshot(page);
    const track = { left: rect.x + 10, width: rect.width - 20, y: rect.y + rect.height / 2 };
    await drag(cdp,
      { x: track.left + track.width / 5, y: track.y },
      { x: track.left + track.width * 3 / 5, y: track.y }, { finish: false });
    await page.waitForFunction(() => globalThis.document.getElementById('mobile-page-range').value === '4');
    assert.deepEqual(await snapshot(page), before, '拖动预览期间不提交页码、hash 或进度');
    await touch(cdp, 'touchEnd');
    await expectPage(page, 4);
    assert.equal(new URL(page.url()).hash, '#p4');

    await menu(page, false);
    await page.setViewportSize({ width: 844, height: 390 });
    await page.waitForFunction(() => globalThis.document.querySelectorAll('.page.current').length === 2);
    await expectPage(page, 4);
    assert.equal(await page.evaluate((key) => JSON.parse(globalThis.localStorage.getItem(key)).mode, SETTINGS), 'double');
    await page.setViewportSize({ width: 390, height: 844 });
    await page.waitForFunction(() => globalThis.document.querySelectorAll('.page.current').length === 1);
    await expectPage(page, 4);
    assert.equal(new URL(page.url()).hash, '#p4');
    assert.equal(await page.evaluate((key) => JSON.parse(globalThis.localStorage.getItem(key)).mode, SETTINGS), 'double');

    await menu(page, true);
    await page.locator('#mobile-page-next').tap();
    await expectPage(page, 5);
    await page.locator('#mobile-page-next').tap();
    await expectPage(page, 6);
    const nextChapter = page.locator('#mobile-next-chapter');
    await nextChapter.waitFor({ state: 'visible' });
    await nextChapter.tap();
    await page.waitForURL((url) => url.pathname === '/beacon/v1/harbor/').catch((error) => {
      throw new Error('下一章导航实际 URL ' + page.url(), { cause: error });
    });
    await expectPage(page, 1);
    // 普通链接离开与连续历史导航都经过 mobile 的暂停/接管边界。
    await page.goBack({ waitUntil: 'commit' });
    await page.waitForFunction(() => globalThis.location.pathname === '/beacon/v1/signal/'
      && globalThis.document.body.classList.contains('reader-mobile'));
    await expectPage(page, 6);
    await page.goForward({ waitUntil: 'commit' });
    await page.waitForFunction(() => globalThis.location.pathname === '/beacon/v1/harbor/'
      && globalThis.document.body.classList.contains('reader-mobile'));
    await expectPage(page, 1);
    assert.deepEqual(errors, []);
  });

  await t.test('收起书签草稿后能继续翻页，保存仍写入开始编辑页', async (t) => {
    const { context, page, errors } = await f.open(t, { hash: '#p3' });
    const cdp = await context.newCDPSession(page);
    await menu(page, true);
    await page.locator('#mobile-bookmarks-btn').tap();
    await page.getByRole('button', { name: '添加备注', exact: true }).tap();
    const note = page.locator('#reader-bookmark-note');
    await note.fill('移动阅读草稿');
    await page.locator('#mobile-bookmarks-close').tap();
    await menu(page, false);
    await swipe(page, cdp, -1);
    await expectPage(page, 4);

    await menu(page, true);
    await page.locator('#mobile-bookmarks-btn').tap();
    assert.equal(await note.inputValue(), '移动阅读草稿');
    assert.equal(await page.locator('[data-bookmark-editing-page]').innerText(), '第 3 页');
    const before = await snapshot(page);
    const noteRect = await note.boundingBox();
    await drag(cdp,
      { x: noteRect.x + noteRect.width * 0.8, y: noteRect.y + noteRect.height / 2 },
      { x: noteRect.x + noteRect.width * 0.2, y: noteRect.y + noteRect.height / 2 });
    await settleTap(page);
    assert.deepEqual(await snapshot(page), before, '编辑器内部拖选不能翻背景页');
    await page.getByRole('button', { name: '保存书签和备注', exact: true }).tap();
    assert.equal(await page.locator('[data-bookmark-message]').innerText(), '已保存第 3 页书签和备注。');
    assert.equal((await snapshot(page)).page, 4);
    const savedNote = await page.evaluate(() => JSON.parse(globalThis.localStorage.getItem('gallery:bookmark-note:beacon/v1/signal/p3')));
    assert.equal(savedNote.note, '移动阅读草稿');
    assert.deepEqual(errors, []);
  });

  await t.test('长条原生滚动跨页后轻点只停止惯性，主动轻点的平滑滚动仍能继续', async (t) => {
    const { context, page, errors } = await f.open(t, {
      hash: '#p1', settings: { mode: 'long', fit: 'width' }, reducedMotion: 'no-preference',
    });
    const cdp = await context.newCDPSession(page);
    await page.evaluate(() => {
      const probe = globalThis.longTouchProbe = { moves: 0, scrolls: 0, commands: [] };
      globalThis.document.addEventListener('touchmove', () => { probe.moves++; }, { passive: true });
      globalThis.addEventListener('scroll', () => { probe.scrolls++; }, { passive: true });
      const scroll = globalThis.scrollBy.bind(globalThis);
      // 保留浏览器原生滚动，只记录用户轻点发出的命令，排除兼容 click 重复执行。
      globalThis.scrollBy = (...args) => {
        if (args[0]?.behavior === 'smooth') probe.commands.push(args[0].top);
        return scroll(...args);
      };
    });
    await touch(cdp, 'touchStart', [{ x: 195, y: 700, id: 1 }]);
    for (let i = 1; i <= 8; i++) {
      await touch(cdp, 'touchMove', [{ x: 195, y: 700 - 560 * i / 8, id: 1 }]);
    }
    await touch(cdp, 'touchEnd');
    await page.touchscreen.tap(195, 400);
    const stopped = await page.evaluate(() => ({
      ...globalThis.longTouchProbe, y: globalThis.scrollY,
      page: globalThis.document.getElementById('reader').galleryReader.getState().page,
      menu: globalThis.document.body.classList.contains('mobile-controls-open'),
    }));
    assert.ok(stopped.moves > 0 && stopped.scrolls > 0 && stopped.y > 500, '必须真的发生触摸与原生滚动');
    assert.ok(stopped.page >= 2, '自然滚动应已经跨页并发布了新页码');
    assert.equal(stopped.menu, false, '惯性中的轻点只停止，不打开菜单');
    assert.deepEqual(stopped.commands, []);
    await page.waitForTimeout(220);
    await page.touchscreen.tap(195, 400);
    await page.waitForFunction(() => globalThis.document.body.classList.contains('mobile-controls-open'));
    await page.locator('#mobile-close-btn').tap();

    const start = await page.evaluate(() => {
      globalThis.longTouchProbe.commands = [];
      return globalThis.scrollY;
    });
    await page.touchscreen.tap(350, 400);
    await page.waitForFunction((y) => globalThis.scrollY > y + 20, start);
    await page.touchscreen.tap(350, 400);
    const commands = await page.evaluate(() => globalThis.longTouchProbe.commands);
    assert.equal(commands.length, 2, '主动轻点发起的滚动不能误判成手动惯性，也不能兼容 click 双发');
    assert.ok(commands.every((distance) => distance > 0));
    assert.deepEqual(errors, []);
  });

  await t.test('真实 BFCache 返回后关闭旧浮层阻挡，未保存备注仍属于开始编辑页', async (t) => {
    const { context, page, errors } = await f.open(t, { useBackForwardCache: true });
    await menu(page, true);
    await page.locator('#mobile-bookmarks-btn').tap();
    await page.getByRole('button', { name: '添加备注', exact: true }).tap();
    const note = page.locator('#reader-bookmark-note');
    await note.fill('返回后继续编辑的草稿');
    const instance = await page.evaluate(() => {
      const probe = globalThis.mobileCacheProbe = {
        id: globalThis.crypto.randomUUID(), hidden: null, restored: null,
        mobileOnHide: null, blockedAfterHide: null, blockedOnShow: null,
        coarseOnHide: null, noHoverOnHide: null,
      };
      globalThis.addEventListener('pagehide', (event) => {
        probe.hidden = event.persisted;
        probe.coarseOnHide = globalThis.matchMedia('(pointer: coarse)').matches;
        probe.noHoverOnHide = globalThis.matchMedia('(hover: none)').matches;
        probe.mobileOnHide = globalThis.document.body.classList.contains('reader-mobile');
        probe.blockedAfterHide = globalThis.document.getElementById('reader').galleryReader.hasBlockingOverlay();
      });
      globalThis.addEventListener('pageshow', (event) => {
        probe.restored = event.persisted;
        probe.blockedOnShow = globalThis.document.getElementById('reader').galleryReader.hasBlockingOverlay();
      });
      return probe.id;
    });
    await page.goto(f.origin + '/');
    // 缓存恢复没有新的 load；必须核对同一实例和真实 persisted 事件。
    await page.goBack({ waitUntil: 'commit' });
    await page.waitForFunction(() => globalThis.mobileCacheProbe?.restored === true);
    const restored = await page.evaluate(() => globalThis.mobileCacheProbe);
    assert.equal(restored.id, instance);
    assert.equal(restored.hidden, true);
    assert.equal(restored.coarseOnHide, true, '离开时仍须是原生触屏设备，不能被 CDP 覆盖撤销改变前提');
    assert.equal(restored.noHoverOnHide, true, '离开时仍须保持手机无悬停能力');
    assert.equal(restored.mobileOnHide, true);
    assert.equal(restored.blockedAfterHide, false, '离开页面已关闭共享面板，不能遗留内部阻挡');
    assert.equal(restored.blockedOnShow, false, '恢复时不能出现视觉关闭而内部仍打开的浮层');

    // BFCache 返回后重新施加 CDP 的触摸事件注入能力。
    // 上述生命周期断言先于覆盖恢复，不能被退回桌面的清理分支掩盖。
    const cdp = await context.newCDPSession(page);
    await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 1 });
    await page.waitForFunction(() => globalThis.document.body.classList.contains('reader-mobile'));
    assert.equal(await page.locator('#reader-bookmarks').isVisible(), false);
    await expectPage(page, 3);
    await swipe(page, cdp, -1);
    await expectPage(page, 4);
    await menu(page, true);
    await page.locator('#mobile-bookmarks-btn').tap();
    assert.equal(await note.inputValue(), '返回后继续编辑的草稿');
    assert.match(await page.locator('[data-bookmark-editing-page]').innerText(), /第 3 页/);
    assert.deepEqual(errors, []);
  });

  await t.test('桌面真实 BFCache 经矮窗口恢复，书签浮层在桌面和触屏接管后均与阻挡状态一致', async (t) => {
    // 与手机缓存用例分开保留原生细指针；先完成真实桌面操作，再改变窗口与输入设备。
    const browser = await chromium.launch({
      ...(process.env.PAGEHAVEN_TEST_BFCACHE_CHROMIUM
        ? { executablePath: process.env.PAGEHAVEN_TEST_BFCACHE_CHROMIUM }
        : { channel: 'chromium' }),
      ignoreDefaultArgs: ['--disable-back-forward-cache'],
      args: ['--enable-features=BackForwardCache'],
    });
    t.after(() => browser.close());
    for (const mobile of [false, true]) {
      await t.test(mobile ? '矮窄窗口返回后实际触屏接管' : '矮窗口返回后恢复桌面高度', async (t) => {
        const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, reducedMotion: 'reduce' });
        t.after(() => context.close());
        await context.addInitScript((key) => {
          globalThis.localStorage.setItem(key, JSON.stringify({ mode: 'single', fit: 'screen', dir: 'ltr' }));
        }, SETTINGS);
        const page = await context.newPage();
        page.setDefaultTimeout(10_000);
        const errors = [];
        page.on('pageerror', (error) => errors.push(error.message));
        await page.goto(f.origin + CHAPTER + '#p3');
        await page.waitForFunction(() => Boolean(globalThis.document.getElementById('reader')?.galleryReader));
        await page.locator('.page.current[data-image-state="loaded"]').first().waitFor();
        await page.mouse.move(640, 790);
        await page.locator('#bookmarks-btn').click();
        const instance = await page.evaluate(() => {
          const probe = globalThis.desktopCacheProbe = {
            id: globalThis.crypto.randomUUID(), hidden: null, restored: null,
            mobileOnHide: null, fineOnHide: null, heightOnShow: null, blockedOnShow: null, bookmarkOnShow: null,
          };
          globalThis.addEventListener('pagehide', (event) => {
            probe.hidden = event.persisted;
            probe.mobileOnHide = globalThis.document.body.classList.contains('reader-mobile');
            probe.fineOnHide = globalThis.matchMedia('(pointer: fine)').matches;
          });
          globalThis.addEventListener('pageshow', (event) => {
            probe.restored = event.persisted;
            probe.heightOnShow = globalThis.innerHeight;
            probe.blockedOnShow = globalThis.document.getElementById('reader').galleryReader.hasBlockingOverlay();
            probe.bookmarkOnShow = globalThis.document.body.classList.contains('hud-bookmarks-open');
          });
          return probe.id;
        });
        await page.goto(f.origin + '/library/');
        await page.setViewportSize({ width: mobile ? 390 : 1280, height: 400 });
        await page.goBack({ waitUntil: 'commit' });
        await page.waitForFunction(() => globalThis.desktopCacheProbe?.restored === true);
        const restored = await page.evaluate(() => globalThis.desktopCacheProbe);
        assert.equal(restored.id, instance);
        assert.equal(restored.hidden, true);
        assert.equal(restored.mobileOnHide, false);
        assert.equal(restored.fineOnHide, true);
        assert.equal(restored.heightOnShow, 400, '必须在矮窗口中完成缓存恢复，随后再改变显示与输入');
        assert.equal(restored.blockedOnShow, true, '桌面返回保留已打开的书签状态');
        assert.equal(restored.bookmarkOnShow, true, '实际显示标记必须同步恢复，不能遗留隐藏阻挡');

        let cdp;
        if (mobile) {
          cdp = await context.newCDPSession(page);
          await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 1 });
          await page.waitForFunction(() => globalThis.document.body.classList.contains('reader-mobile')
            && Boolean(globalThis.document.getElementById('reader')?.galleryMobileInput));
          await page.waitForFunction(() => globalThis.document.getElementById('mobile-bookmarks-btn').getAttribute('aria-expanded') === 'true');
        } else {
          await page.setViewportSize({ width: 1280, height: 800 });
          await page.mouse.move(640, 400);
        }
        const displayed = await page.locator('#reader-bookmarks').evaluate((el) => {
          const style = globalThis.getComputedStyle(el);
          return { display: style.display, opacity: style.opacity, pointerEvents: style.pointerEvents };
        });
        assert.notEqual(displayed.display, 'none');
        assert.equal(displayed.opacity, '1');
        assert.equal(displayed.pointerEvents, 'auto');
        assert.equal(await page.locator('#bookmarks-btn').getAttribute('aria-expanded'), 'true');
        assert.equal(await page.evaluate(() => globalThis.document.getElementById('reader').galleryReader.hasBlockingOverlay()), true);
        await expectPage(page, 3);
        if (mobile) await page.locator('#mobile-bookmarks-close').click();
        else await page.keyboard.press('Escape');
        assert.equal(await page.evaluate(() => globalThis.document.getElementById('reader').galleryReader.hasBlockingOverlay()), false);
        assert.equal(await page.locator('#bookmarks-btn').getAttribute('aria-expanded'), 'false');
        if (mobile) {
          await swipe(page, cdp, -1);
        } else {
          // Escape 正常把焦点归还书签按钮；画布点击才是离开控件后继续阅读。
          const point = await canvasPoint(page, 0.8);
          await page.mouse.click(point.x, point.y);
        }
        await expectPage(page, 4);
        assert.deepEqual(errors, []);
      });
    }
  });

  await t.test('桌面保留原输入，无脚本手机仍能浏览六页和原生锚点', async (t) => {
    const desktop = await f.open(t, { mobile: false, viewport: { width: 1280, height: 800 } });
    assert.equal(await desktop.page.locator('body').evaluate((body) => body.classList.contains('reader-mobile')), false);
    assert.equal(await desktop.page.locator('#mobile-menu-btn').isVisible(), false);
    await desktop.page.keyboard.press('ArrowRight');
    await expectPage(desktop.page, 4);
    assert.deepEqual(desktop.errors, []);

    const plain = await f.open(t, { javaScriptEnabled: false, hash: '#p4' });
    assert.equal(await plain.page.locator('.page').count(), 6);
    assert.equal(await plain.page.locator('#mobile-menu-btn').isVisible(), false);
    assert.equal(await plain.page.locator('#reader-mobile-controls').isVisible(), false);
    assert.equal(await plain.page.locator('#p1').isVisible(), true);
    assert.equal(await plain.page.locator('#p6').isVisible(), true);
    const anchor = await plain.page.locator('#p4').boundingBox();
    assert.ok(anchor && anchor.y < 844 && anchor.y + anchor.height > 0, '无脚本原生页码锚点仍进入视口');
    assert.deepEqual(plain.errors, []);
  });
});
