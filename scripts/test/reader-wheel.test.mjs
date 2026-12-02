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

async function fixture(t) {
  const dataDir = await mkdtemp(join(tmpdir(), 'pagehaven-reader-wheel-'));
  let demo, browser;
  t.after(async () => {
    await browser?.close();
    await demo?.close();
    await rm(dataDir, { recursive: true, force: true });
  });
  await cp(new URL('../demo/data/', import.meta.url), dataDir, { recursive: true });
  const metaPath = join(dataDir, 'meta/beacon.yaml');
  const meta = parse(await readFile(metaPath, 'utf8'));
  const chapter = meta.issues[0].chapters[0], art = chapter.pages;
  // 中间页后仍留有多页，错误的二次翻页不能被章末边界隐藏；双页另覆盖不同图高。
  chapter.pages = Array.from({ length: 8 }, (_, i) => ({
    ...art[i % art.length], n: i + 1, h: i % 2 ? 2160 : 1080,
  }));
  await writeFile(metaPath, stringify(meta));
  const textPath = join(dataDir, 'text/beacon/v1/signal.json');
  const text = JSON.parse(await readFile(textPath, 'utf8'));
  const lines = text.pages;
  text.pages = chapter.pages.map((page, i) => ({ n: page.n, boxes: lines[i % lines.length].boxes }));
  await writeFile(textPath, JSON.stringify(text));
  demo = await startDemo({ port: 0, dataDir, mobileReader: true });
  browser = await chromium.launch();

  async function open(t, {
    mode = 'single', fit = 'screen', dir = 'ltr', mobile = false, clock = false,
    viewport = mobile ? { width: 390, height: 844 } : { width: 1280, height: 800 },
  } = {}) {
    const context = await browser.newContext({ viewport, isMobile: mobile, hasTouch: mobile, reducedMotion: 'reduce' });
    const errors = [];
    t.after(async () => {
      try { assert.deepEqual(errors, [], '浏览器不得出现未处理异常'); }
      finally { await context.close(); }
    });
    await context.addInitScript(({ settings, progressKey }) => {
      globalThis.localStorage.setItem('gallery:reader:settings', JSON.stringify(settings));
      globalThis.__wheelWrites = [];
      const original = globalThis.Storage.prototype.setItem;
      globalThis.Storage.prototype.setItem = function (key, value) {
        if (key === progressKey) globalThis.__wheelWrites.push(JSON.parse(value));
        return original.call(this, key, value);
      };
    }, { settings: { mode, fit, dir }, progressKey: PROGRESS });
    const page = await context.newPage();
    page.setDefaultTimeout(10_000);
    page.on('pageerror', (error) => errors.push(error.message));
    if (clock) await page.clock.install({ time: new Date('2024-01-01T00:00:00Z') });
    await page.goto('http://127.0.0.1:' + demo.port + CHAPTER + '#p3');
    await page.waitForFunction(() => Boolean(globalThis.document.getElementById('reader')?.galleryReader));
    if (mobile) await page.waitForFunction(() => globalThis.document.body.classList.contains('reader-mobile'));
    await page.locator('.page.current[data-image-state="loaded"]').first().waitFor();
    await page.evaluate((progressKey) => {
      const reader = globalThis.document.getElementById('reader');
      const snapshot = () => ({
        page: reader.galleryReader.getState().page,
        hash: globalThis.location.hash,
        saved: JSON.parse(globalThis.localStorage.getItem(progressKey))?.n,
        writes: globalThis.__wheelWrites.length,
      });
      globalThis.__wheelSnapshot = snapshot;
      globalThis.__wheelEvents = [];
      globalThis.__wheelPublications = [];
      // 冒泡到 document 时输入处理已返回；在同一次事件里核对页码、URL 与存储。
      globalThis.document.addEventListener('wheel', (event) => globalThis.__wheelEvents.push({
        ...snapshot(), prevented: event.defaultPrevented, trusted: event.isTrusted,
        time: event.timeStamp, scrollY: globalThis.scrollY,
      }));
      reader.galleryReader.subscribe(() => globalThis.__wheelPublications.push(snapshot()));
    }, PROGRESS);
    if (clock) await page.clock.pauseAt(new Date('2024-01-01T01:00:00Z'));
    return page;
  }
  return { open };
}

const snapshot = (page) => page.evaluate(() => globalThis.__wheelSnapshot());

async function canvasPoint(page) {
  return page.evaluate(() => {
    const visible = Array.from(globalThis.document.querySelectorAll('.page.current .frame'))
      .map((node) => node.getBoundingClientRect())
      .filter((rect) => rect.bottom > 100 && rect.top < globalThis.innerHeight - 60)
      .sort((a, b) => b.height - a.height)[0];
    if (!visible) throw Error('没有可见漫画画布');
    return {
      x: visible.left + visible.width / 2,
      y: Math.max(110, Math.min(globalThis.innerHeight - 90, (Math.max(visible.top, 100) + Math.min(visible.bottom, globalThis.innerHeight - 60)) / 2)),
    };
  });
}

async function nativeWheel(page, deltaY, point = null) {
  const target = point || await canvasPoint(page);
  await page.mouse.move(target.x, target.y);
  const count = await page.evaluate(() => globalThis.__wheelEvents.length);
  await page.mouse.wheel(0, deltaY);
  await page.waitForFunction((count) => globalThis.__wheelEvents.length > count, count);
  const event = await page.evaluate(() => globalThis.__wheelEvents.at(-1));
  assert.equal(event.trusted, true, '必须经过浏览器真实滚轮入口');
  return event;
}

async function syntheticWheel(page, props = {}, selector = '.reader-stage') {
  return page.evaluate(({ props, selector }) => {
    const { time, ...options } = props;
    const event = new globalThis.WheelEvent('wheel', { bubbles: true, cancelable: true, deltaY: 120, ...options });
    if (time !== undefined) Object.defineProperty(event, 'timeStamp', { value: time });
    globalThis.document.querySelector(selector).dispatchEvent(event);
    return globalThis.__wheelEvents.at(-1);
  }, { props, selector });
}

function expectTurn(event, n, writes) {
  assert.deepEqual({ page: event.page, hash: event.hash, saved: event.saved, writes: event.writes },
    { page: n, hash: '#p' + n, saved: n, writes });
  assert.equal(event.prevented, true, '已认领的翻页不能同时触发原生滚动');
}

async function expectPublication(page, n, writes) {
  assert.deepEqual(await page.evaluate(() => globalThis.__wheelPublications.at(-1)),
    { page: n, hash: '#p' + n, saved: n, writes }, '同步订阅者应立即看到已提交的同一页');
}

test('桌面滚轮：真实输入与手势边界', { timeout: 180_000 }, async (t) => {
  const f = await fixture(t);

  for (const mode of ['single', 'double']) {
    for (const dir of ['ltr', 'rtl']) {
      await t.test(mode + ' / ' + dir + '：真实向下、向上每次只翻一页或一跨页', async (t) => {
        const page = await f.open(t, { mode, dir });
        const start = await snapshot(page), next = mode === 'double' ? 5 : 4;
        expectTurn(await nativeWheel(page, 120), next, start.writes + 1);
        await expectPublication(page, next, start.writes + 1);
        await page.waitForTimeout(160); // 下一次独立滚轮动作。
        expectTurn(await nativeWheel(page, -120), 3, start.writes + 2);
        await expectPublication(page, 3, start.writes + 2);
      });
    }
  }

  await t.test('透明台词与导航按钮保留焦点：画布滚轮仍可用', async (t) => {
    const page = await f.open(t);
    const start = await snapshot(page);
    const box = await page.locator('#p3b0').boundingBox();
    assert.ok(box && box.height > 0);
    expectTurn(await nativeWheel(page, 120, { x: box.x + box.width / 2, y: box.y + box.height / 2 }), 4, start.writes + 1);
    await page.mouse.move(640, 795);
    await page.locator('#page-next').click();
    assert.equal(await page.locator('#page-next').evaluate((node) => node === node.ownerDocument.activeElement), true);
    assert.equal((await snapshot(page)).page, 5);
    await page.waitForTimeout(160);
    expectTurn(await nativeWheel(page, 120), 6, start.writes + 3);
  });

  await t.test('定序事件：低幅累积、长惯性尾流、单行和整页单位', async (t) => {
    const page = await f.open(t, { clock: true });
    const start = await snapshot(page);
    // 合成事件只验证输入仲裁；原生滚动另由 mouse.wheel 用例证明。
    for (let i = 0; i < 3; i++) {
      const event = await syntheticWheel(page, { deltaY: 10 });
      assert.equal(event.page, 3);
      assert.equal(event.writes, start.writes);
      await page.clock.runFor(16);
    }
    expectTurn(await syntheticWheel(page, { deltaY: 10 }), 4, start.writes + 1);
    for (const deltaY of [800, 400, 200, 100, 80, 50, 20, 10, 5, 2, 1]) {
      await page.clock.runFor(60);
      const event = await syntheticWheel(page, { deltaY });
      assert.equal(event.page, 4, '持续超过普通冷却窗口的同一尾流也不能连翻');
      assert.equal(event.writes, start.writes + 1);
    }
    await page.clock.runFor(160);
    expectTurn(await syntheticWheel(page, { deltaY: -1, deltaMode: 1 }), 3, start.writes + 2);
    await page.clock.runFor(160);
    expectTurn(await syntheticWheel(page, { deltaY: 1, deltaMode: 2 }), 4, start.writes + 3);
    await page.clock.runFor(160);
    expectTurn(await syntheticWheel(page, { deltaY: 100_000 }), 5, start.writes + 4);
  });

  for (const options of [
    { mode: 'single', fit: 'width', viewport: { width: 1280, height: 800 } },
    { mode: 'double', fit: 'screen', viewport: { width: 1280, height: 390 } },
  ]) {
    await t.test(options.mode + ' 高图：先原生滚图，边界后的新动作才翻页', async (t) => {
      const page = await f.open(t, options);
      await page.evaluate(() => {
        const frames = Array.from(globalThis.document.querySelectorAll('.page.current .frame'));
        const top = Math.min(...frames.map((node) => node.getBoundingClientRect().top));
        globalThis.scrollBy({ top: top - 96, behavior: 'instant' });
      });
      const start = await snapshot(page);
      const geometry = await page.evaluate(() => ({
        y: globalThis.scrollY,
        bottom: Math.max(...Array.from(globalThis.document.querySelectorAll('.page.current .frame'),
          (node) => node.getBoundingClientRect().bottom)),
        height: globalThis.innerHeight,
      }));
      assert.ok(geometry.bottom > geometry.height + 100, '夹具必须确有未读完的纵向漫画内容');
      const scroll = await nativeWheel(page, geometry.bottom - geometry.height + 8);
      assert.equal(scroll.prevented, false, '当前图片仍有内容时由浏览器滚动');
      assert.equal(scroll.page, 3);
      await page.waitForFunction((before) => globalThis.scrollY > before + 50, geometry.y);
      await page.waitForFunction(() =>
        Math.max(...Array.from(globalThis.document.querySelectorAll('.page.current .frame'),
          (node) => node.getBoundingClientRect().bottom)) <= globalThis.innerHeight + 1);
      const tail = await syntheticWheel(page, { deltaY: 80, time: scroll.time + 30 });
      assert.equal(tail.page, 3, '滚到图片边界的同次尾流不能翻页');
      assert.equal(tail.writes, start.writes);
      await page.waitForTimeout(160);
      expectTurn(await nativeWheel(page, 120), options.mode === 'double' ? 5 : 4, start.writes + 1);
    });
  }

  await t.test('长条和浮层：真实滚轮仍执行浏览器滚动', async (t) => {
    const long = await f.open(t, { mode: 'long' });
    const before = await long.evaluate(() => globalThis.scrollY);
    const event = await nativeWheel(long, 200);
    assert.equal(event.prevented, false);
    await long.waitForFunction((before) => globalThis.scrollY > before + 50, before);
    assert.equal((await snapshot(long)).page, 3);

    const panelPage = await f.open(t, { viewport: { width: 1280, height: 260 } });
    await panelPage.locator('#settings-btn').evaluate((node) => node.click());
    const panel = panelPage.locator('#settings');
    assert.ok(await panel.evaluate((node) => node.scrollHeight > node.clientHeight), '矮视口设置面板应可滚动');
    const rect = await panel.boundingBox();
    const initial = await snapshot(panelPage);
    const inside = await nativeWheel(panelPage, 160, { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 });
    assert.equal(inside.prevented, false);
    await panelPage.waitForFunction(() => globalThis.document.getElementById('settings').scrollTop > 0);
    assert.deepEqual(await snapshot(panelPage), initial);
  });

  await t.test('面板、真实选区和编辑焦点不会被画布滚轮穿透', async (t) => {
    const page = await f.open(t, { clock: true });
    const start = await snapshot(page);
    await page.locator('#settings-btn').evaluate((node) => node.click());
    assert.equal((await syntheticWheel(page)).prevented, false);
    assert.deepEqual(await snapshot(page), start);
    await page.keyboard.press('Escape');
    await page.evaluate(() => {
      const box = globalThis.document.getElementById('p3b0'), range = globalThis.document.createRange();
      range.selectNodeContents(box);
      globalThis.getSelection().addRange(range);
    });
    assert.equal((await syntheticWheel(page)).prevented, false);
    assert.deepEqual(await snapshot(page), start);
    await page.evaluate(() => globalThis.getSelection().removeAllRanges());
    await page.locator('#page-input').evaluate((node) => node.focus({ preventScroll: true }));
    assert.equal((await syntheticWheel(page)).prevented, false);
    assert.deepEqual(await snapshot(page), start);
    await page.locator('#page-input').evaluate((node) => node.blur());
    await page.clock.runFor(160);
    expectTurn(await syntheticWheel(page), 4, start.writes + 1);
  });

  await t.test('修饰键、横滚、手机接管与增强接管保留各自所有权', async (t) => {
    const page = await f.open(t, { clock: true });
    const start = await snapshot(page);
    for (const props of [{ ctrlKey: true }, { metaKey: true }, { altKey: true }, { shiftKey: true }, { deltaX: 120, deltaY: 10 }]) {
      assert.equal((await syntheticWheel(page, props)).prevented, false);
      assert.deepEqual(await snapshot(page), start);
    }
    await page.evaluate(() => globalThis.document.getElementById('reader').galleryReader.setEnhancement({ navigate() { throw Error('基础滚轮不应调用增强导航'); } }));
    assert.equal((await syntheticWheel(page)).prevented, false);
    assert.deepEqual(await snapshot(page), start);
    await page.evaluate(() => globalThis.document.getElementById('reader').galleryReader.setEnhancement(null));
    await page.clock.runFor(160);
    expectTurn(await syntheticWheel(page), 4, start.writes + 1);

    const mobile = await f.open(t, { mobile: true });
    const mobileStart = await snapshot(mobile);
    assert.equal((await nativeWheel(mobile, 120)).prevented, false);
    assert.deepEqual(await snapshot(mobile), mobileStart);
  });

  await t.test('其他导航与页面恢复不会继承半次滚轮累积', async (t) => {
    const page = await f.open(t, { clock: true });
    const start = await snapshot(page);
    await syntheticWheel(page, { deltaY: 20 });
    await page.keyboard.press('ArrowRight');
    assert.equal((await snapshot(page)).page, 4);
    await page.clock.runFor(20);
    const afterKey = await syntheticWheel(page, { deltaY: 20 });
    assert.equal(afterKey.page, 4);
    assert.equal(afterKey.writes, start.writes + 1);
    await page.clock.runFor(160);
    await syntheticWheel(page, { deltaY: 20 });
    await page.evaluate(() => {
      globalThis.dispatchEvent(new globalThis.PageTransitionEvent('pagehide', { persisted: true }));
      globalThis.dispatchEvent(new globalThis.PageTransitionEvent('pageshow', { persisted: true }));
    });
    const resumed = await snapshot(page);
    await page.clock.runFor(20);
    const first = await syntheticWheel(page, { deltaY: 20 });
    assert.equal(first.page, resumed.page);
    assert.equal(first.writes, resumed.writes);
    await page.clock.runFor(20);
    assert.equal((await syntheticWheel(page, { deltaY: 20 })).page, resumed.page, '恢复时不能重新认领旧轮次的余量');
    await page.clock.runFor(160);
    assert.equal((await syntheticWheel(page, { deltaY: 20 })).page, resumed.page);
    await page.clock.runFor(20);
    expectTurn(await syntheticWheel(page, { deltaY: 20 }), 5, resumed.writes + 1);
  });
});
