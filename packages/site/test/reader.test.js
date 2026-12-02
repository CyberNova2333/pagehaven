// 执行页面真实的内联脚本，模拟 DOM 事件、视口与存储；不复制翻页/进度算法。
// CSS 排版由浏览器验收，下面专门守住多页交互，避免单页内容掩盖回归。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { bundleReaderRuntime } from '../build/reader-runtime.mjs';
import { runInNewContext } from 'node:vm';

const { code: script } = bundleReaderRuntime();
assert.ok(script, '阅读器同步打包产物必须存在');

function readerFixture({
  mode = 'single', dir = 'ltr', saved = 1, savedUrl, savedOffset, hash = '', search = '', total = 6,
  pageHeight = 1000, pageGap = 0, readerTop = 100, viewportHeight = 800,
  documentHeight, readyState = 'complete', bubbleTop = 30, missingBubble = false, bookmarkDraft = false, copyPopover = false,
} = {}) {
  const nodes = new Map();
  const frames = new Map();
  const writes = [];
  const scrolls = [];
  let frameId = 0;
  let scrollPending = false;
  let window;

  function element(id, tagName = 'DIV') {
    const classes = new Set();
    const listeners = new Map();
    const attrs = new Map();
    const el = {
      id, tagName, dataset: {}, value: '', hidden: false,
      style: { setProperty(name, value) { this[name] = value; } },
      setAttribute(name, value) { attrs.set(name, String(value)); },
      getAttribute(name) { return attrs.get(name) ?? null; },
      classList: {
        add: (...names) => names.forEach((name) => classes.add(name)),
        remove: (...names) => names.forEach((name) => classes.delete(name)),
        contains: (name) => classes.has(name),
        toggle(name, force = !classes.has(name)) {
          if (force) classes.add(name);
          else classes.delete(name);
        },
      },
      addEventListener(type, listener, options = {}) {
        if (!listeners.has(type)) listeners.set(type, []);
        listeners.get(type).push({ listener, once: options.once });
      },
      removeEventListener(type, listener) {
        listeners.set(type, (listeners.get(type) ?? []).filter((entry) => entry.listener !== listener));
      },
      fire(type, props = {}) {
        const event = { target: el, defaultPrevented: false, preventDefault() { this.defaultPrevented = true; }, ...props };
        for (const { listener, once } of [...(listeners.get(type) ?? [])]) {
          if (once) el.removeEventListener(type, listener);
          listener(event);
        }
        return event;
      },
      closest(selector) { return selector === `#${id}` ? el : null; },
      querySelector() { return null; },
      getBoundingClientRect() { return { top: 0, left: 0, width: 1000, height: 1000 }; },
      scrollIntoView() { scrolls.push(id); },
      focus() { this.focused = true; },
    };
    if (id) nodes.set(id, el);
    return el;
  }

  const reader = element('reader');
  reader.dataset = { key: 'sample/v/c', url: '/sample/v/c/', title: '测试章节', series: '测试作品', issue: '第一卷' };
  reader.parentNode = { insertBefore(el) { nodes.set(el.id, el); } };
  const pages = Array.from({ length: total }, (_,i) => {
    const page = element(`p${i + 1}`, 'SECTION');
    const img = element('', 'IMG');
    img.loading = 'lazy';
    img.fetchPriority = 'auto';
    page.img = img;
    page.querySelector = (selector) => selector === 'img' ? img : null;
    page.getBoundingClientRect = () => ({ top: readerTop + i * (pageHeight + pageGap) - window.scrollY, left: 0, width: 1000, height: pageHeight });
    // 夹具使用相同尺寸，页和图片仍是两个独立的布局读取目标。
    img.getBoundingClientRect = page.getBoundingClientRect;
    page.scrollIntoView = () => {
      scrolls.push(page.id);
      scrollTo(readerTop + i * (pageHeight + pageGap) - 64);
    };
    return page;
  });
  reader.querySelectorAll = () => pages;
  for (const id of ['page-input', 'page-prev', 'page-next', 'stage-left', 'stage-right', 'mode-single', 'mode-double', 'mode-long', 'fit-btn', 'progress-fill', 'text-toggle', 'toc', 'settings', 'brightness', 'toc-btn', 'toc-close', 'settings-btn', 'fullscreen-btn']) element(id);
  const settings = nodes.get('settings');
  settings.querySelector = () => element('', 'INPUT');
  nodes.get('toc').hidden = true;
  settings.hidden = true;
  if (copyPopover) {
    for (const id of ['text-copy-popover', 'text-copy-preview', 'text-copy-btn', 'text-copy-link', 'text-copy-manual', 'text-copy-close']) element(id);
    nodes.get('text-copy-popover').hidden = true;
    nodes.get('text-copy-manual').hidden = true;
  }
  if (bookmarkDraft) {
    element('bookmarks-btn', 'BUTTON');
    const bookmarks = element('reader-bookmarks');
    const editor = element('bookmark-editor');
    const note = element('reader-bookmark-note', 'TEXTAREA');
    note.value = '这一格还想再看';
    bookmarks.querySelector = (selector) => selector === '[data-bookmark-editor]:not([hidden])' && !editor.hidden ? editor : null;
  }

  const location = { hash, search };
  const history = { replaceState(state, _title, url) {
    this.state = state;
    if (url !== undefined) {
      location.hash = url.includes('#') ? url.slice(url.indexOf('#')) : '';
      if (!url.startsWith('#')) location.search = '';
    }
  } };
  const data = new Map([
    ['gallery:reader:settings', JSON.stringify({ mode, dir, brightness: 100 })],
    ['gallery:progress:sample/v/c', JSON.stringify({ n: saved, url: savedUrl, longOffset: savedOffset })],
  ]);
  const localStorage = {
    getItem: (key) => data.get(key) ?? null,
    setItem(key, value) { data.set(key, value); writes.push({ key, value }); },
  };
  const document = element('document');
  document.readyState = readyState;
  document.documentElement = { scrollHeight: documentHeight ?? readerTop + total * (pageHeight + pageGap) + 100 };
  document.getElementById = (id) => nodes.get(id) ?? null;
  document.createElement = (tag) => element('', tag.toUpperCase());
  window = element('window');
  window.innerWidth = 1000;
  window.innerHeight = viewportHeight;
  window.scrollY = 0;
  window.getSelection = () => null;
  const tabData = new Map();
  window.sessionStorage = { getItem: (key) => tabData.get(key) ?? null, setItem: (key, value) => tabData.set(key, value) };
  window.requestAnimationFrame = (callback) => { frames.set(++frameId, callback); return frameId; };
  window.cancelAnimationFrame = (id) => frames.delete(id);
  function scrollTo(top) {
    window.scrollY = Math.min(Math.max(0, document.documentElement.scrollHeight - window.innerHeight), Math.max(0, top));
    // 浏览器在脚本结束后才派发滚动事件，且 scrollIntoView 会受当前文档最大滚动位置限制。
    scrollPending = true;
  }
  window.scrollBy = ({ top }) => scrollTo(window.scrollY + top);
  const hit = /^#p(\d+)b(\d+)$/.exec(hash);
  if (hit && !missingBubble) {
    const page = pages[Number(hit[1]) - 1];
    const box = element(hash.slice(1), 'SPAN');
    box.getBoundingClientRect = () => ({ top: page.getBoundingClientRect().top + bubbleTop, bottom: page.getBoundingClientRect().top + bubbleTop + 20 });
    box.scrollIntoView = () => {
      scrolls.push(box.id);
      scrollTo(window.scrollY + box.getBoundingClientRect().top + 10 - window.innerHeight / 2);
    };
  }

  runInNewContext(script, { document, window, location, history, localStorage });

  const flushFrame = () => {
    if (scrollPending) {
      scrollPending = false;
      window.fire('scroll');
    }
    const pending = [...frames.values()];
    frames.clear();
    pending.forEach((callback) => callback());
  };
  const flush = () => {
    for (let i = 0; frames.size || scrollPending; i++) {
      assert.ok(i < 20, '动画帧应在有限次内稳定');
      flushFrame();
    }
  };
  const key = (value, target = element('', 'BODY')) => document.fire('keydown', { key: value, target });
  return {
    nodes, pages, reader, window, document, location, writes, scrolls, flush, flushFrame, key,
    current: () => Number(nodes.get('page-input').value),
    progress: () => JSON.parse(data.get('gallery:progress:sample/v/c')),
    tabProgress: () => JSON.parse(tabData.get('gallery:progress:sample/v/c') ?? 'null'),
    setExternalProgress(record) { data.set('gallery:progress:sample/v/c', JSON.stringify(record)); },
    visible: () => pages.filter((page) => page.classList.contains('current')).map((page) => page.id),
    click: (id) => nodes.get(id).fire('click'),
    changeMode(value) { settings.fire('change', { target: { name: 'reader-mode', value } }); },
    scrollTo(top) { scrollTo(top); flush(); },
    scrollToPage(n) { scrollTo(readerTop + (n - 1) * (pageHeight + pageGap)); flush(); },
    completeDocument(addedHeight = 0) {
      document.documentElement.scrollHeight += addedHeight;
      document.readyState = 'interactive';
      document.fire('DOMContentLoaded');
      document.readyState = 'complete';
    },
    clickHalf(side) {
      const frame = element('', 'DIV');
      frame.closest = (selector) => selector === '.frame' ? frame : null;
      reader.fire('click', { target: frame, clientX: side === 'left' ? 100 : side === 'center' ? 500 : 900 });
    },
    swipe(dx, dy = 0, target = reader) {
      document.fire('touchstart', { target, touches: [finger(500, 400)] });
      reader.fire('touchend', { touches: [], changedTouches: [finger(500 + dx, 400 + dy)] });
    },
  };
}

function finger(clientX, clientY, identifier = 1) {
  return { clientX, clientY, identifier };
}

test('双页翻面和跳页从新跨页开头读，同一跨页和已可见的画面保持位置', () => {
  const r = readerFixture({ mode: 'double', total: 6 });
  r.window.visualViewport = { offsetTop: 32, height: 420, scale: 1 };
  for (const page of r.pages) {
    // 并排的两页共享页首高度，换跨页后仍在同一位置。
    page.getBoundingClientRect = () => ({ top: 160 - r.window.scrollY });
    page.img.getBoundingClientRect = () => ({ top: 220 - r.window.scrollY, bottom: 1220 - r.window.scrollY });
  }
  r.scrollTo(500);
  r.swipe(-100);
  assert.deepEqual(r.visible(), ['p3', 'p4']);
  assert.equal(r.window.scrollY, 128);
  r.scrollTo(500);
  const input = r.nodes.get('page-input');
  input.value = '4';
  input.fire('change');
  assert.equal(r.window.scrollY, 500, '输入同一跨页的另一页时无需移动');
  input.value = '6';
  input.fire('change');
  assert.deepEqual(r.visible(), ['p5', 'p6']);
  assert.equal(r.current(), 6);
  assert.equal(r.progress().n, 6);
  assert.equal(r.location.hash, '#p6');
  assert.equal(r.window.scrollY, 128);
  r.scrollTo(110);
  r.key('ArrowLeft');
  assert.equal(r.current(), 3);
  assert.equal(r.window.scrollY, 110, '新画面开头已可见');
  r.scrollTo(0);
  r.window.visualViewport.height = 160;
  r.click('page-prev');
  assert.equal(r.current(), 1);
  assert.equal(r.window.scrollY, 128, '画面开头低于可见视口时也要带入');
});

for (const dir of ['ltr', 'rtl']) {
  test(`双页 ${dir}：切换模式保留偶数页气泡，前后翻动仍按整组`, () => {
    const r = readerFixture({ mode: 'double', dir, hash: '#p4b0', total: 5 });
    const bubble = r.nodes.get('p4b0');
    for (const mode of ['double', 'single', 'long', 'double']) {
      r.changeMode(mode);
      r.flush();
      assert.equal(r.current(), 4);
      assert.equal(r.progress().n, 4);
      assert.equal(r.location.hash, '#p4b0');
      assert.equal(bubble.classList.contains('hl'), true);
      if (mode === 'double') assert.deepEqual(r.visible(), ['p3', 'p4']);
      if (mode === 'single') assert.deepEqual(r.visible(), ['p4']);
    }
    r.key(dir === 'rtl' ? 'ArrowLeft' : 'ArrowRight');
    assert.deepEqual(r.visible(), ['p5']);
    assert.equal(r.current(), 5);
    assert.equal(r.location.hash, '#p5');
    assert.equal(r.nodes.get('page-next').disabled, true);
    assert.equal(bubble.classList.contains('hl'), false);
    r.click('page-prev');
    assert.equal(r.current(), 3);
    r.click('page-prev');
    assert.equal(r.current(), 1);
    assert.equal(r.nodes.get('page-prev').disabled, true);
  });
}

test('显式输入同组另一页后，切换模式不会再显示旧气泡', () => {
  const r = readerFixture({ mode: 'double', hash: '#p2b0' });
  const input = r.nodes.get('page-input');
  input.value = '1';
  input.fire('change');
  assert.deepEqual(r.visible(), ['p1', 'p2']);
  assert.equal(r.location.hash, '#p1');
  assert.equal(r.nodes.get('p2b0').classList.contains('hl'), false);
  r.changeMode('long');
  r.changeMode('single');
  r.flush();
  assert.deepEqual(r.visible(), ['p1']);
  assert.equal(r.progress().n, 1);
  assert.equal(r.location.hash, '#p1');
});

test('损坏或遗留的非整数进度回到第一页，不生成空白页或继续保存非法值', () => {
  for (const mode of ['single', 'double', 'long']) {
    for (const saved of [2.5, 'bad', '3', null, {}, [2], Number.MAX_SAFE_INTEGER + 1]) {
      const r = readerFixture({ mode, saved });
      assert.doesNotThrow(() => r.flush());
      assert.equal(r.current(), 1, `${mode}: ${JSON.stringify(saved)}`);
      assert.ok(r.visible().includes('p1'));
      assert.equal(r.progress().n, 1);
      if (mode === 'long') {
        r.scrollToPage(3);
        assert.equal(r.progress().n, 3, '恢复结束后滚动仍能保存进度');
      } else {
        r.click('page-next');
        assert.ok(Number.isSafeInteger(r.progress().n));
      }
    }
  }
});

test('恢复只接受本章地址，保留没有地址字段的旧整数记录及正常越界裁剪', () => {
  for (const [options, expected] of [
    [{ saved: 4 }, 4],
    [{ saved: 4, savedUrl: '/sample/v/c/' }, 4],
    [{ saved: 4, savedUrl: '/other/v/c/' }, 1],
    [{ saved: 99, savedUrl: '/sample/v/c/' }, 6],
    [{ saved: -2 }, 1],
  ]) {
    const r = readerFixture(options);
    assert.equal(r.current(), expected);
    assert.deepEqual(r.visible(), [`p${expected}`]);
  }
});

test('核心翻页入口拒绝非整数与非有限页码，超长 hash 不污染后续导航', () => {
  const r = readerFixture();
  for (const n of [NaN, Infinity, 2.5, '3', null, {}, Number.MAX_SAFE_INTEGER + 1]) {
    r.reader.galleryReader.showPage(n);
    assert.equal(r.current(), 1);
    assert.equal(r.location.hash, '#p1');
    assert.deepEqual(r.visible(), ['p1']);
  }
  const hash = readerFixture({ hash: '#p' + '9'.repeat(400) });
  assert.equal(hash.current(), 1);
  hash.click('page-next');
  assert.equal(hash.current(), 2);
});

for (const dir of ['ltr', 'rtl']) {
  test(`阅读器 ${dir}：下一页/上一页与空格始终按章节顺序`, () => {
    const r = readerFixture({ dir });
    r.click('page-next');
    assert.equal(r.current(), 2);
    assert.equal(r.location.hash, '#p2');
    r.click('page-prev');
    assert.equal(r.current(), 1);
    r.key(' ');
    assert.equal(r.current(), 2);
    assert.equal(r.progress().n, 2);
  });

  test(`阅读器 ${dir}：左右键、点击与滑动只映射一次方向`, () => {
    const advance = dir === 'ltr' ? 'ArrowRight' : 'ArrowLeft';
    const retreat = dir === 'ltr' ? 'ArrowLeft' : 'ArrowRight';
    const r = readerFixture({ dir, saved: 3 });
    r.key(advance);
    assert.equal(r.current(), 4);
    r.key(retreat);
    assert.equal(r.current(), 3);
    r.clickHalf(dir === 'ltr' ? 'right' : 'left');
    assert.equal(r.current(), 4);
    r.clickHalf(dir === 'ltr' ? 'left' : 'right');
    assert.equal(r.current(), 3);
    r.swipe(dir === 'ltr' ? -100 : 100);
    assert.equal(r.current(), 4);
    r.swipe(dir === 'ltr' ? 100 : -100);
    assert.equal(r.current(), 3);
  });

  test(`阅读器 ${dir}：双页按跨页前进，奇数末页与上一跨页正确`, () => {
    const r = readerFixture({ dir, mode: 'double', total: 5 });
    assert.deepEqual(r.visible(), ['p1', 'p2']);
    assert.equal(r.nodes.get('page-prev').disabled, true);
    assert.equal(r.nodes.get('page-next').disabled, false);
    r.click('page-next');
    assert.deepEqual(r.visible(), ['p3', 'p4']);
    assert.equal(r.nodes.get('page-prev').disabled, false);
    r.click('page-next');
    assert.deepEqual(r.visible(), ['p5']);
    assert.equal(r.nodes.get('page-next').disabled, true);
    r.click('page-prev');
    assert.deepEqual(r.visible(), ['p3', 'p4']);
    assert.equal(r.nodes.get('page-next').disabled, false);
    assert.equal(r.reader.classList.contains('rtl'), dir === 'rtl');
  });

  test(`阅读器 ${dir}：工具栏模式/缩放按钮与左右翻页按钮同步状态`, () => {
    const r = readerFixture({ dir, total: 4 });
    assert.equal(r.reader.classList.contains('fit-screen'), true);
    assert.equal(r.nodes.get('fit-btn').textContent, '适应屏幕');
    assert.equal(r.nodes.get('stage-left').disabled, dir === 'ltr');
    assert.equal(r.nodes.get('stage-right').disabled, dir === 'rtl');

    r.click(dir === 'ltr' ? 'stage-right' : 'stage-left');
    assert.equal(r.current(), 2);
    assert.equal(r.nodes.get('stage-left').disabled, false);
    assert.equal(r.nodes.get('stage-right').disabled, false);

    r.click('mode-double');
    assert.equal(r.reader.galleryReader.getState().mode, 'double');
    assert.deepEqual(r.visible(), ['p1', 'p2']);
    assert.equal(r.nodes.get('mode-double').getAttribute('aria-pressed'), 'true');
    assert.equal(r.nodes.get('mode-single').getAttribute('aria-pressed'), 'false');

    r.click('fit-btn');
    assert.equal(r.reader.galleryReader.getState().fit, 'width');
    assert.equal(r.reader.classList.contains('fit-width'), true);
    assert.equal(r.nodes.get('fit-btn').textContent, '适应宽度');
  });
}

test('1000 页章节翻页只访问进出当前视图的页，重复定位不触碰页标记', () => {
  const r = readerFixture({ total: 1000 });
  const touched = new Set();
  for (const page of r.pages) {
    const classes = page.classList;
    Object.defineProperty(page, 'classList', { get() { touched.add(page.id); return classes; } });
  }
  function checkTurn(action, visible, changed) {
    touched.clear();
    action();
    assert.equal(touched.size, changed.length, '触及的页数');
    assert.deepEqual(touched, new Set(changed));
    assert.deepEqual(r.visible(), visible);
  }
  const api = r.reader.galleryReader;
  checkTurn(() => api.showPage(900), ['p900'], ['p1', 'p900']);
  checkTurn(() => r.changeMode('double'), ['p899', 'p900'], ['p899']);
  checkTurn(() => r.click('page-next'), ['p901', 'p902'], ['p899', 'p900', 'p901', 'p902']);
  checkTurn(() => api.showPage(902), ['p901', 'p902'], []);
  r.changeMode('long');
  r.flush();
  r.scrollToPage(999);
  checkTurn(() => r.changeMode('single'), ['p999'], ['p902', 'p999']);
});

test('阅读器：按钮上的空格保留原生操作，不劫持成翻页', () => {
  const r = readerFixture();
  const event = r.key(' ', { tagName: 'BUTTON' });
  assert.equal(event.defaultPrevented, false);
  assert.equal(r.current(), 1);
});

test('阅读器：目录输入框按 Escape 关闭面板并返回目录按钮，不翻页', () => {
  const r = readerFixture();
  r.click('toc-btn');
  assert.equal(r.nodes.get('toc').hidden, false);
  const event = r.key('Escape', { tagName: 'INPUT' });
  assert.equal(event.defaultPrevented, true);
  assert.equal(r.nodes.get('toc').hidden, true);
  assert.equal(r.nodes.get('toc-btn').focused, true);
  assert.equal(r.current(), 1);
});

for (const panel of ['toc', 'settings']) {
  test(`增强分页接管时，共享 ${panel} 的 Escape 同步显隐、展开状态和焦点，不改阅读位置`, () => {
    const r = readerFixture({ mode: 'double', hash: '#p4b0' });
    r.reader.galleryReader.setEnhancement({ navigate() { assert.fail('关闭面板不能触发增强翻页'); } });
    const trigger = r.nodes.get(panel + '-btn');
    r.click(trigger.id);
    assert.equal(r.nodes.get(panel).hidden, false);
    assert.equal(trigger.getAttribute('aria-expanded'), 'true');
    const before = { page: r.current(), hash: r.location.hash, writes: r.writes.length, visible: r.visible() };
    for (const ime of [{ isComposing: true }, { keyCode: 229 }]) {
      const event = r.document.fire('keydown', { key: 'Escape', target: { tagName: 'INPUT' }, ...ime });
      assert.equal(event.defaultPrevented, false);
      assert.equal(r.nodes.get(panel).hidden, false);
      assert.equal(trigger.getAttribute('aria-expanded'), 'true');
    }
    for (const modifier of [{ altKey: true }, { ctrlKey: true }, { metaKey: true }]) {
      const event = r.document.fire('keydown', { key: 'Escape', target: { tagName: 'INPUT' }, ...modifier });
      assert.equal(event.defaultPrevented, false);
      assert.equal(r.nodes.get(panel).hidden, false);
      assert.equal(trigger.getAttribute('aria-expanded'), 'true');
    }
    const event = r.key('Escape', { tagName: 'INPUT' });
    assert.equal(event.defaultPrevented, true);
    assert.equal(r.nodes.get(panel).hidden, true);
    assert.equal(trigger.getAttribute('aria-expanded'), 'false');
    assert.equal(trigger.focused, true);
    assert.deepEqual({ page: r.current(), hash: r.location.hash, writes: r.writes.length, visible: r.visible() }, before);
    assert.equal(r.nodes.get('p4b0').classList.contains('hl'), true);
  });
}

for (const panel of ['toc', 'settings']) {
  test(`阅读器：画布手势途中打开 ${panel} 后取消翻页，关闭面板后可重新横划`, () => {
    const r = readerFixture({ hash: '#p2b0' });
    const writes = r.writes.length;
    r.document.fire('touchstart', { target: r.reader, touches: [finger(300, 400)] });
    r.click(panel + '-btn');
    r.reader.fire('touchend', { touches: [], changedTouches: [finger(150, 400)] });
    r.swipe(-150);
    assert.equal(r.current(), 2);
    assert.equal(r.location.hash, '#p2b0');
    assert.equal(r.writes.length, writes);
    r.key('Escape', { tagName: 'INPUT' });
    assert.equal(r.nodes.get(panel).hidden, true);
    r.swipe(-150);
    assert.equal(r.current(), 3);
    assert.equal(r.location.hash, '#p3');
    assert.equal(r.writes.length, writes + 1);
  });
}

test('阅读器：未保存书签草稿不阻止关闭浮窗后的画布横划，打开浮窗及编辑区域仍隔离手势', () => {
  const r = readerFixture({ hash: '#p2b0', bookmarkDraft: true });
  const trigger = r.nodes.get('bookmarks-btn');
  const editor = r.nodes.get('bookmark-editor');
  const note = r.nodes.get('reader-bookmark-note');
  const draft = note.value;
  // 草稿可以留在手机文档流中，或位于已收起的沉浸式浮窗内。
  r.swipe(-150);
  assert.equal(r.current(), 3);
  assert.equal(editor.hidden, false);
  assert.equal(note.value, draft);
  r.click('bookmarks-btn');
  assert.equal(trigger.getAttribute('aria-expanded'), 'true');
  const writes = r.writes.length;
  r.swipe(-150);
  assert.equal(r.current(), 3);
  assert.equal(r.writes.length, writes);
  r.click('bookmarks-btn');
  assert.equal(trigger.getAttribute('aria-expanded'), 'false');
  const content = { closest(selector) {
    if (selector === '#reader') return r.reader;
    return selector.split(',').map((item) => item.trim()).includes('.reader-bookmarks') ? r.nodes.get('reader-bookmarks') : null;
  } };
  r.swipe(-150, 0, content);
  assert.equal(r.current(), 3, '编辑器内手势不能变成画布翻页');
  assert.equal(r.writes.length, writes);
  r.swipe(-150);
  assert.equal(r.current(), 4);
  assert.equal(r.location.hash, '#p4');
  assert.equal(r.writes.length, writes + 1);
  assert.equal(editor.hidden, false);
  assert.equal(note.value, draft, '翻页与关闭浮窗都保留原草稿');
});

test('沉浸画布：首次点击关闭书签浮窗，保留草稿后的左右点击可翻页，中央只切换 HUD', () => {
  const r = readerFixture({ hash: '#p2b0', bookmarkDraft: true });
  r.document.fullscreenElement = {};
  const trigger = r.nodes.get('bookmarks-btn');
  const note = r.nodes.get('reader-bookmark-note');
  const draft = note.value;
  r.click('bookmarks-btn');
  const writes = r.writes.length;
  r.clickHalf('right');
  assert.equal(trigger.getAttribute('aria-expanded'), 'false');
  assert.equal(r.current(), 2, '浮窗打开时首次点击只收起浮窗');
  assert.equal(r.writes.length, writes);
  assert.equal(note.value, draft);
  r.clickHalf('right');
  assert.equal(r.current(), 3, '已收起的草稿不能吞掉后续画布点击');
  r.clickHalf('left');
  assert.equal(r.current(), 2);
  const afterTurns = r.writes.length;
  r.clickHalf('center');
  r.clickHalf('center');
  assert.equal(r.current(), 2);
  assert.equal(r.writes.length, afterTurns);
  assert.equal(r.nodes.get('bookmark-editor').hidden, false);
  assert.equal(note.value, draft);
});

for (const overlayClass of ['text-copy-popover', 'chapter-find-popover']) {
  test(`阅读器：${overlayClass} 内的文字与选区横划不穿透翻页，离开浮层后可正常横划`, () => {
    const r = readerFixture({ hash: '#p2b0' });
    const overlay = { className: overlayClass };
    const content = { closest(selector) {
      if (selector === '#reader') return r.reader;
      return selector.split(',').map((item) => item.trim()).includes('.' + overlayClass) ? overlay : null;
    } };
    const writes = r.writes.length;
    for (const selected of [false, true]) {
      r.window.getSelection = () => ({ isCollapsed: !selected, toString: () => selected ? '选中的文字' : '' });
      r.swipe(-150, 0, content);
      assert.equal(r.current(), 2);
      assert.equal(r.location.hash, '#p2b0');
      assert.equal(r.writes.length, writes);
      assert.equal(r.nodes.get('p2b0').classList.contains('hl'), true);
    }
    r.window.getSelection = () => null;
    r.swipe(-150);
    assert.equal(r.current(), 3);
    assert.equal(r.location.hash, '#p3');
    assert.equal(r.writes.length, writes + 1);
  });
}

test('阅读器：目录或重试控件上的触摸手势不翻页，下一次正常滑动仍可用', () => {
  const r = readerFixture();
  const control = { closest: (selector) => selector === '#reader' ? r.reader : control };
  r.swipe(-150, 0, control);
  assert.equal(r.current(), 1);
  r.swipe(-100);
  assert.equal(r.current(), 2);
});

test('单页和双页：纵向滚动、对角线和短距离拖动保留深链和进度，横划按阅读方向翻页', () => {
  for (const mode of ['single', 'double']) {
    for (const dir of ['ltr', 'rtl']) {
      const r = readerFixture({ mode, dir, hash: '#p3b1' });
      const writes = r.writes.length;
      const sign = dir === 'ltr' ? -1 : 1;
      for (const [dx, dy] of [[85, -215], [-90, 220], [75, -75], [49, 0]]) {
        r.swipe(dx, dy);
        assert.equal(r.current(), 3);
        assert.equal(r.location.hash, '#p3b1');
        assert.equal(r.writes.length, writes);
      }
      r.swipe(sign * 50, 12);
      assert.equal(r.current(), mode === 'single' ? 4 : 5);
    }
  }
});

test('缩放、被系统取消或触点不匹配的手势不触发翻页，随后可重新横划', () => {
  const r = readerFixture({ hash: '#p2' });
  const start = () => r.document.fire('touchstart', { target: r.reader, touches: [finger(200, 200)] });
  const end = (id = 1) => r.reader.fire('touchend', { touches: [], changedTouches: [finger(100, 200, id)] });
  const writes = r.writes.length;
  start();
  r.document.fire('touchstart', { touches: [finger(200, 200), finger(30, 30, 2)] });
  end();
  start();
  r.reader.fire('touchcancel');
  end();
  start();
  end(2);
  start();
  r.window.visualViewport = { scale: 2 };
  end();
  r.swipe(-110);
  assert.equal(r.writes.length, writes);
  assert.equal(r.location.hash, '#p2');
  r.window.visualViewport.scale = 1;
  r.swipe(-110);
  assert.equal(r.current(), 3);
});

test('原生放大：手机接管等待期间的基础画布点击不翻页，主动气泡复制和还原后导航仍可用', () => {
  for (const mode of ['single', 'long']) {
    const r = readerFixture({ mode, hash: '#p2b0', copyPopover: true });
    r.flush();
    r.reader.galleryMobileInput = { isActive: () => false, handleClick: () => false };
    r.window.visualViewport = { scale: 2 };
    const writes = r.writes.length, beforeScroll = r.window.scrollY;
    for (const side of ['right', 'left']) {
      r.clickHalf(side);
      assert.equal(r.current(), 2);
      assert.equal(r.location.hash, '#p2b0');
      assert.equal(r.window.scrollY, beforeScroll);
      assert.equal(r.writes.length, writes);
    }
    const box = r.nodes.get('p2b0');
    box.textContent = '原生放大后仍可复制台词';
    box.closest = (selector) => selector === '.box' ? box : null;
    r.reader.fire('click', { target: box });
    assert.equal(r.nodes.get('text-copy-popover').hidden, false);
    assert.equal(r.nodes.get('text-copy-preview').textContent, box.textContent);
    assert.equal(r.current(), 2);
    r.clickHalf('center');
    assert.equal(r.nodes.get('text-copy-popover').hidden, true, '空白点击仍可以关闭复制浮窗');
    assert.equal(r.writes.length, writes);
    r.window.visualViewport.scale = 1;
    r.clickHalf('right');
    if (mode === 'single') assert.equal(r.current(), 3);
    else assert.ok(r.window.scrollY > beforeScroll, '还原后长条轻点继续滚动');
  }
});

test('阅读器：定位到目录链接后，空格与方向键不改漫画页码', () => {
  const r = readerFixture();
  r.click('toc-btn');
  for (const key of [' ', 'ArrowRight', 'ArrowLeft']) {
    const event = r.key(key, { tagName: 'A' });
    assert.equal(event.defaultPrevented, false);
    assert.equal(r.current(), 1);
  }
  r.key('ArrowRight', { tagName: 'DIV', closest: () => r.nodes.get('toc') });
  assert.equal(r.current(), 1);
});

test('单页深链：订阅者重入新导航后，旧命令不得重新高亮旧气泡', () => {
  const r = readerFixture({ mode: 'single', hash: '#p4b0' });
  const api = r.reader.galleryReader;
  api.showPage(1);
  const observed = [];
  const unsubscribe = api.subscribe((state) => {
    observed.push([state.page, r.nodes.get('p4b0').classList.contains('hl')]);
    unsubscribe();
    api.showPage(2);
  });
  api.showBubble('#p4b0');
  assert.deepEqual(observed, [[4, true]], '通知时画面和页码必须一致');
  assert.equal(api.getState().page, 2);
  assert.equal(r.progress().n, 2);
  assert.equal(r.location.hash, '#p2');
  assert.equal(r.nodes.get('p4b0').classList.contains('hl'), false);
});

test('增强双页：缓存返回后基础跨页立即与精确页码一致，不等待增强模块重载', () => {
  const r = readerFixture({ mode: 'double', hash: '#p4', total: 6 });
  const api = r.reader.galleryReader;
  api.setEnhancement({ navigate() {} });
  api.showPage(4);
  assert.deepEqual(r.visible(), ['p4']);
  r.window.fire('pagehide', { persisted: true });
  api.setEnhancement(null); // 增强阅读器 suspend: deactivate({ refresh: false })
  r.setExternalProgress({ n: 1 });
  r.window.fire('pageshow', { persisted: true });
  assert.deepEqual(r.visible(), ['p3', 'p4']);
  assert.equal(api.getState().requestedPage, 4);
  assert.equal(r.progress().n, 4);
  assert.equal(r.location.hash, '#p4');
});

test('阅读器桥接：增强阅读器接管双页导航，偶数页不再归并且不发生二次翻页', () => {
  const r = readerFixture({ mode: 'double', total: 4 });
  const api = r.reader.galleryReader;
  const navigations = [];
  const updates = [];
  const unsubscribe = api.subscribe((state) => updates.push({ ...state }));
  api.setEnhancement({ navigate: (delta) => navigations.push(delta) });
  assert.equal(updates.length, 0, '设置增强句柄不能递归触发订阅');
  api.showPage(4);
  assert.equal(r.current(), 4);
  assert.equal(r.progress().n, 4);
  assert.equal(r.location.hash, '#p4');
  assert.equal(updates.at(-1).page, 4);
  assert.equal(api.getState().mode, 'double');

  api.showPage(3);
  assert.equal(r.nodes.get('page-next').disabled, false, '窄屏原生单页必须仍能进入第4页');
  r.click('page-next');
  r.click('page-prev');
  assert.deepEqual(navigations, [1, -1]);
  assert.equal(r.current(), 3, '由增强阅读器回报页码，旧脚本不能额外推进');
  r.key('ArrowRight');
  const space = r.key(' ');
  r.clickHalf('right');
  r.swipe(-100);
  assert.equal(space.defaultPrevented, false);
  assert.equal(r.current(), 3);
  assert.deepEqual(navigations, [1, -1]);

  r.changeMode('single');
  assert.equal(updates.at(-1).mode, 'single');
  unsubscribe();
  const count = updates.length;
  api.showPage(4);
  assert.equal(updates.length, count);
  api.setEnhancement(null);
  api.refresh();
  assert.equal(r.current(), 4);
  r.click('page-prev');
  assert.equal(r.current(), 3, '卸载增强后恢复原阅读器导航');
});

for (const initial of [{ saved: 4 }, { saved: 1, hash: '#p4' }]) {
  test(`阅读器桥接：双页启动保留${initial.hash ? '深链' : '旧进度'}请求的偶数页供增强接管`, () => {
    const r = readerFixture({ mode: 'double', total: 4, ...initial });
    const api = r.reader.galleryReader;
    assert.deepEqual(r.visible(), ['p3', 'p4']);
    assert.equal(api.getState().page, 4);
    assert.equal(api.getState().requestedPage, 4);
    assert.equal(r.progress().n, 4);
    api.setEnhancement({ navigate() {} });
    api.showPage(api.getState().requestedPage);
    assert.equal(api.getState().page, 4);
    assert.equal(api.getState().requestedPage, 4);
    assert.equal(r.progress().n, 4);
  });
}

test('双页：当前两张图都成功后才预读下一跨页，重试成功也能启动预读', () => {
  const r = readerFixture({ mode: 'double', dir: 'rtl', hash: '#p4b0', total: 7 });
  const images = r.pages.map((page) => page.img);
  const priorities = () => images.map((img) => img.fetchPriority);
  assert.deepEqual(priorities(), ['auto', 'auto', 'high', 'high', 'auto', 'auto', 'auto']);
  assert.deepEqual(images.filter((img) => img.loading === 'eager'), images.slice(2, 4));

  Object.assign(images[2], { complete: true, naturalWidth: 0 });
  r.reader.fire('error', { target: images[2] });
  Object.assign(images[3], { complete: true, naturalWidth: 800 });
  r.reader.fire('load', { target: images[3] });
  assert.equal(images[4].loading, 'lazy');
  images[2].naturalWidth = 800;
  r.reader.fire('load', { target: images[2] });
  assert.deepEqual(priorities(), ['auto', 'auto', 'high', 'high', 'low', 'low', 'auto']);
  assert.deepEqual(images.filter((img) => img.loading === 'eager'), images.slice(2, 6));

  r.reader.galleryReader.showPage(7);
  assert.deepEqual(priorities(), ['auto', 'auto', 'auto', 'auto', 'auto', 'auto', 'high']);
  r.changeMode('long');
  assert.ok(images.every((img) => img.loading === 'lazy' && img.fetchPriority === 'auto'));
});

test('单页：快速跳页后忽略旧图的加载事件，返回已加载页可立即预读', () => {
  const r = readerFixture();
  const images = r.pages.map((page) => page.img);
  const api = r.reader.galleryReader;
  api.showPage(4);
  Object.assign(images[0], { complete: true, naturalWidth: 800 });
  r.reader.fire('load', { target: images[0] });
  assert.deepEqual(images.filter((img) => img.loading === 'eager'), [images[3]]);
  api.showPage(1);
  assert.deepEqual(images.map((img) => img.fetchPriority), ['high', 'low', 'auto', 'auto', 'auto', 'auto']);
});

test('长条：恢复保存页并滚动定位，全章图片仍保留 lazy', () => {
  const r = readerFixture({ mode: 'long', saved: 4 });
  r.flush();
  assert.equal(r.current(), 4);
  assert.equal(r.progress().n, 4);
  assert.deepEqual(r.scrolls, ['p4']);
  assert.ok(r.pages.every((page) => page.img.loading === 'lazy'));
  r.scrollToPage(6);
  assert.equal(r.current(), 6);
  assert.equal(r.reader.galleryReader.getState().requestedPage, 6);
  assert.equal(r.progress().n, 6);
  assert.equal(r.location.hash, '#p6');
  r.changeMode('single');
  assert.deepEqual(r.visible(), ['p6']);
});

test('长条：短末页等页尾解析后恢复，刚看到目标就离开也按目标页续读', () => {
  const r = readerFixture({
    mode: 'long', saved: 1, hash: '#p4', total: 4, readyState: 'loading',
    readerTop: 400, pageHeight: 520, pageGap: 20, viewportHeight: 844, documentHeight: 2640,
  });
  assert.equal(r.current(), 4);
  assert.equal(r.progress().n, 1);
  assert.deepEqual(r.scrolls, [], '不能按尚未解析完的文档高度定位');
  // 旧版此时会被 2640 - 844 的滚动上限截住，末页顶部 224px 超过判页标记 200px。
  r.window.scrollY = 2640 - 844;
  assert.equal(r.pages[3].getBoundingClientRect().top, 224);
  r.window.fire('scroll');
  r.window.fire('pagehide', { persisted: true });
  r.flush();
  assert.equal(r.writes.length, 0);
  assert.equal(r.progress().n, 1);

  r.window.fire('pageshow', { persisted: true });
  r.completeDocument(220);
  r.flushFrame();
  assert.deepEqual(r.scrolls, ['p4']);
  assert.equal(r.pages[3].getBoundingClientRect().top, 64, '完整文档允许正确定位最后一页');
  r.window.fire('pagehide', { persisted: true });
  assert.equal(r.progress().n, 4, '首页续读应使用已经恢复的目标，哪怕读者在下一帧前离开');
  assert.equal(r.writes.length, 1);
  r.window.fire('pageshow', { persisted: true });
  r.flush();
  r.window.fire('scroll');
  r.flush();
  assert.equal(r.current(), 4);
  assert.equal(r.progress().n, 4);
  assert.equal(r.writes.length, 1);
  assert.notEqual(r.location.hash, '#p3');
});

test('长条高图：恢复首帧覆盖其他标签的旧页并保留图内位置，立即切后台或离开不丢失', () => {
  const r = readerFixture({
    mode: 'long', saved: 2, savedOffset: 5700, search: '?resume', hash: '#p2', pageHeight: 5000,
  });
  // 读完恢复目标后，另一标签可能在首帧之前更新共享进度。
  r.setExternalProgress({ n: 1 });
  r.document.hidden = true;
  r.document.fire('visibilitychange');
  assert.equal(r.progress().n, 1);
  assert.equal(r.writes.length, 0, '定位前不覆盖其他标签');

  r.flushFrame();
  assert.equal(r.pages[1].img.getBoundingClientRect().top, -2850, '恢复到第二页的 57%');
  r.window.fire('pagehide');
  assert.equal(r.progress().n, 2);
  assert.equal(r.progress().longOffset, 5700);
  assert.equal(r.writes.length, 1, '首帧写入后，恢复期间的离开事件不重复写入');
  r.flush();
  assert.equal(r.progress().n, 2);
  assert.equal(r.progress().longOffset, 5700);
  assert.equal(r.writes.length, 1);
});

test('长条台词深链：首帧定位后立即离开仍保存实际图内偏移', () => {
  const r = readerFixture({ mode: 'long', hash: '#p2b0', pageHeight: 5000, bubbleTop: 3030 });
  r.flushFrame();
  assert.equal(r.nodes.get('p2b0').classList.contains('hl'), true);
  const actualOffset = Math.round(-r.pages[1].img.getBoundingClientRect().top / 5000 * 10000);
  assert.ok(actualOffset > 0 && actualOffset < 10000);
  r.window.fire('pagehide');
  assert.equal(r.progress().n, 2);
  assert.equal(r.progress().longOffset, actualOffset);
  assert.equal(r.writes.length, 1);
  r.flush();
  assert.equal(r.progress().longOffset, actualOffset);
});

test('长条：已退役的气泡链接回到页首，不高亮其他台词', () => {
  const r = readerFixture({ mode: 'long', hash: '#p2b0', pageHeight: 5000, missingBubble: true });
  r.flush();
  assert.deepEqual(r.scrolls, ['p2']);
  assert.equal(r.progress().n, 2);
  assert.equal(r.progress().longOffset, undefined);
});

test('长条：完整文档中末页仍无法置顶时按文末保留末页，用户滚回后正常保存', () => {
  const r = readerFixture({
    mode: 'long', saved: 4, total: 4,
    readerTop: 400, pageHeight: 520, pageGap: 20, viewportHeight: 844, documentHeight: 2640,
  });
  r.flush();
  assert.equal(r.pages[3].getBoundingClientRect().top, 224);
  assert.equal(r.window.scrollY + r.window.innerHeight, r.document.documentElement.scrollHeight);
  r.window.fire('scroll');
  r.flush();
  assert.equal(r.progress().n, 4);
  r.scrollToPage(3);
  assert.equal(r.progress().n, 3);
});

test('长条：解析期间气泡深链优先，完成定位前不把旧进度写成其他页', () => {
  const r = readerFixture({ mode: 'long', saved: 2, hash: '#p4b0', readyState: 'loading' });
  assert.equal(r.current(), 4);
  assert.equal(r.progress().n, 2);
  assert.deepEqual(r.scrolls, []);
  r.window.fire('scroll');
  r.flush();
  assert.equal(r.progress().n, 2);
  r.completeDocument(220);
  r.flush();
  assert.deepEqual(r.scrolls, ['p4', 'p4b0']);
  assert.equal(r.nodes.get('p4b0').classList.contains('hl'), true);
  assert.equal(r.progress().n, 4);
  assert.equal(r.location.hash, '#p4b0');
});

test('长条：解析期间更新深链只恢复最新目标', () => {
  const r = readerFixture({ mode: 'long', saved: 4, readyState: 'loading' });
  r.location.hash = '#p2';
  r.window.fire('hashchange');
  r.completeDocument();
  r.flush();
  assert.deepEqual(r.scrolls, ['p2']);
  assert.equal(r.current(), 2);
  assert.equal(r.progress().n, 2);
});

test('长条：首帧通知期间订阅者请求新页，旧定位不得写入或继续滚动', () => {
  const r = readerFixture({ mode: 'long', hash: '#p4', saved: 1 });
  const api = r.reader.galleryReader;
  const unsubscribe = api.subscribe(() => {
    unsubscribe();
    api.showPage(2);
  });
  r.flushFrame();
  assert.equal(r.writes.length, 0, '旧目标首帧已被取消，新的目标尚未定位');
  r.flush();
  assert.equal(r.progress().n, 2);
  assert.equal(r.location.hash, '#p2');
  assert.equal(r.current(), 2);
  assert.deepEqual(r.writes.map(({ value }) => JSON.parse(value).n), [2]);
});

test('长条：BFCache 返回保留本标签的画面，覆盖其他标签旧进度且不重复绑定输入', () => {
  const r = readerFixture({ mode: 'long', saved: 2, savedOffset: 5700, search: '?resume', hash: '#p2', pageHeight: 5000 });
  r.flushFrame();
  assert.equal(r.tabProgress().longOffset, 5700);
  r.window.fire('pagehide', { persisted: true });
  r.setExternalProgress({ n: 1 });
  r.flush();
  assert.equal(r.progress().n, 1, '挂起状态不得继续写进度');
  r.window.fire('pageshow', { persisted: true });
  assert.equal(r.progress().n, 2);
  assert.equal(r.progress().longOffset, 5700);
  assert.equal(r.tabProgress().longOffset, 5700);
  const writes = r.writes.length;
  r.window.fire('pageshow', { persisted: true });
  r.flush();
  assert.equal(r.writes.length, writes, '重复 pageshow 不重复提交');
  r.scrollToPage(3);
  assert.equal(r.current(), 3);
  assert.equal(r.progress().n, 3);
});

test('长条：非缓存离开取消尚未定位的事务，迟到的解析与滚动不写进度', () => {
  const r = readerFixture({ mode: 'long', saved: 1, hash: '#p4', readyState: 'loading' });
  r.window.fire('pagehide', { persisted: false });
  r.completeDocument(220);
  r.window.fire('scroll');
  r.flush();
  assert.equal(r.writes.length, 0);
  assert.deepEqual(r.scrolls, []);
  assert.equal(r.progress().n, 1);
});

test('长条：恢复前切换单页会取消待执行定位，单页不等待文档解析', () => {
  const r = readerFixture({ mode: 'long', saved: 4, readyState: 'loading' });
  r.changeMode('single');
  r.click('page-next');
  assert.equal(r.current(), 5);
  assert.equal(r.progress().n, 5);
  r.completeDocument();
  r.flush();
  assert.deepEqual(r.visible(), ['p5']);
  assert.ok(!r.scrolls.includes('p4'));

  const single = readerFixture({ saved: 3, readyState: 'loading' });
  single.click('page-next');
  assert.equal(single.current(), 4);
  assert.equal(single.progress().n, 4);
});

test('长条：深链优先于旧进度，同页滚动保留气泡 hash，仅跨页写存储', () => {
  const r = readerFixture({ mode: 'long', saved: 2, hash: '#p4b0' });
  r.flush();
  assert.deepEqual(r.scrolls, ['p4', 'p4b0']);
  assert.equal(r.current(), 4);
  assert.equal(r.nodes.get('p4b0').classList.contains('hl'), true);
  const writes = r.writes.length;
  r.window.scrollY += 100;
  r.window.fire('scroll');
  r.window.fire('scroll');
  r.flush();
  assert.equal(r.writes.length, writes);
  assert.equal(r.location.hash, '#p4b0');
  r.scrollToPage(5);
  assert.equal(r.writes.length, writes + 1);
  assert.equal(r.location.hash, '#p5');
});

test('长条：刚定位就转屏仍对准目标气泡，页首未滚动时也保留台词', () => {
  const r = readerFixture({ mode: 'long', hash: '#p1b0', viewportHeight: 1280 });
  const bubble = r.nodes.get('p1b0');
  r.flushFrame();
  assert.equal(r.window.scrollY, 0);
  bubble.getBoundingClientRect = () => ({ top: 420 - r.window.scrollY, bottom: 440 - r.window.scrollY });
  r.window.innerWidth = 1200;
  r.window.innerHeight = 320;
  r.window.fire('resize');
  r.flush();
  assert.equal(bubble.getBoundingClientRect().top, 150);
  assert.equal(r.location.hash, '#p1b0');

  r.window.innerHeight = 1280;
  r.scrollTo(0);
  const writes = r.writes.length;
  r.window.innerWidth = 800;
  r.window.innerHeight = 400;
  r.window.fire('resize');
  r.flush();
  assert.equal(bubble.getBoundingClientRect().top, 190);
  assert.equal(r.writes.length, writes);
});

test('长条：离开页面前保存尚未执行下一帧的滚动，文末记最后一页', () => {
  const r = readerFixture({ mode: 'long' });
  r.flush();
  r.window.scrollY = 4100;
  r.window.fire('scroll');
  r.window.fire('pagehide', { persisted: true });
  assert.equal(r.progress().n, 5);
  r.window.fire('pageshow', { persisted: true });
  r.window.scrollY = 5400;
  r.window.fire('scroll');
  r.flush();
  assert.equal(r.progress().n, 6);
});

test('长条高图在切到后台时记录图内位置，同一位置离开只写一次', () => {
  const r = readerFixture({ mode: 'long', pageHeight: 5000 });
  r.flush();
  r.scrollTo(3100);
  assert.equal(r.progress().longOffset, undefined);
  r.document.hidden = true;
  r.document.fire('visibilitychange');
  assert.equal(r.progress().longOffset, 6000);
  const writes = r.writes.length;
  r.window.fire('pagehide', { persisted: true });
  assert.equal(r.writes.length, writes);
  r.window.fire('pageshow', { persisted: true });
  r.document.hidden = false;
  r.scrollTo(0);
  r.window.fire('pagehide', { persisted: true });
  assert.equal(r.progress().longOffset, undefined);
});

test('只有长条续读采用合法的图内进度，页码和气泡链接各自定位', () => {
  const saved = { mode: 'long', saved: 2, savedOffset: 6000, pageHeight: 5000 };
  for (const options of [{}, { search: '?resume', hash: '#p2' }]) {
    const r = readerFixture({ ...saved, ...options });
    r.flush();
    assert.equal(r.window.scrollY, 8100);
    assert.equal(r.location.search, '');
  }
  for (const options of [{ hash: '#p2' }, { savedOffset: -5 }, { savedOffset: 10000 }, { savedOffset: '6000' },
    { saved: 1, hash: '#p2', search: '?resume' }]) {
    const r = readerFixture({ ...saved, ...options });
    r.flush();
    assert.equal(r.window.scrollY, 5036);
  }
  const mismatch = readerFixture({ ...saved, savedUrl: '/other/v/c/' });
  mismatch.flush();
  assert.equal(mismatch.window.scrollY, 0);
  const hit = readerFixture({ ...saved, hash: '#p2b0', search: '?resume' });
  hit.flush();
  assert.equal(hit.nodes.get('p2b0').classList.contains('hl'), true);
  assert.equal(hit.scrolls.at(-1), 'p2b0');
});

test('长条：判页标记到达页顶才换页，页间空隙归前页，首尾边界正确', () => {
  const r = readerFixture({ mode: 'long', total: 4, readerTop: 500, pageHeight: 1000, pageGap: 100 });
  r.flush();
  const initialWrites = r.writes.length;
  r.scrollTo(0);
  assert.equal(r.current(), 1, '尚未滚到第一张图时仍是第一页');
  assert.equal(r.writes.length, initialWrites);
  // 第1页占文档500..1500，第2页从1600开始；判页标记位于视口顶部200px。
  r.scrollTo(1350);
  assert.equal(r.current(), 1, '标记落在1550px的页间空隙时保留前页');
  r.scrollTo(1399);
  assert.equal(r.current(), 1, '标记距第2页顶部还差1px');
  assert.equal(r.writes.length, initialWrites, '同一页内滚动不重复写存储');
  r.scrollTo(1400);
  assert.equal(r.current(), 2, '页顶恰好达到标记时进入下一页');
  assert.equal(r.progress().n, 2);
  assert.equal(r.location.hash, '#p2');
  assert.equal(r.writes.length, initialWrites + 1);
  r.scrollTo(1399);
  assert.equal(r.current(), 1, '向上跨回边界时恢复前页');
  assert.equal(r.writes.length, initialWrites + 2);
  r.scrollTo(3600);
  assert.equal(r.current(), 4, '末页顶部达到标记时进入末页');
  assert.equal(r.progress().n, 4);
  assert.equal(r.location.hash, '#p4');
});

test('长条：单页章节无需查询页位置，滚动仍保持第一页', () => {
  const r = readerFixture({ mode: 'long', total: 1 });
  r.flush();
  let reads = 0;
  const measure = r.pages[0].getBoundingClientRect;
  r.pages[0].getBoundingClientRect = () => { reads++; return measure(); };
  const writes = r.writes.length;
  r.scrollTo(200);
  r.scrollTo(1000);
  r.scrollTo(0);
  assert.equal(reads, 0);
  assert.equal(r.current(), 1);
  assert.equal(r.progress().n, 1);
  assert.equal(r.writes.length, writes);
});

test('长条：不同页高与布局变化后仍按实时位置判页', () => {
  const r = readerFixture({ mode: 'long', total: 5 });
  r.flush();
  const tops = [100, 450, 2000, 2400, 4000];
  r.pages.forEach((page, i) => {
    page.getBoundingClientRect = () => ({ top: tops[i] - r.window.scrollY });
  });
  r.scrollTo(1800);
  assert.equal(r.current(), 3);
  tops[2] = 2300;
  r.window.fire('resize');
  r.flush();
  assert.equal(r.current(), 2, '前页变高后不沿用陈旧坐标');
  r.scrollTo(2100);
  assert.equal(r.current(), 3);
  r.scrollTo(3800);
  assert.equal(r.current(), 5);
});

test('长条：1000页章节每次判页最多读取10个页位置，同页滚动不写存储', (t) => {
  const r = readerFixture({ mode: 'long', total: 1000 });
  r.flush();
  let reads = 0;
  const measuredImages = [];
  for (const page of r.pages) {
    const measure = page.getBoundingClientRect;
    page.getBoundingClientRect = () => { reads++; return measure(); };
    const measureImage = page.img.getBoundingClientRect;
    page.img.getBoundingClientRect = () => { measuredImages.push(page.id); return measureImage(); };
  }
  r.scrollToPage(900);
  const firstReads = reads;
  assert.equal(r.current(), 900);
  assert.equal(r.progress().n, 900);
  assert.deepEqual(measuredImages, ['p900']);
  assert.ok(reads > 0 && reads <= 10, `第900页判页读取了${reads}次`);
  const writes = r.writes.length;
  reads = 0;
  measuredImages.length = 0;
  r.scrollTo(r.window.scrollY + 10);
  const samePageReads = reads;
  assert.equal(r.current(), 900);
  assert.equal(r.writes.length, writes);
  assert.equal(r.location.hash, '#p900');
  assert.deepEqual(measuredImages, ['p900']);
  assert.ok(reads > 0 && reads <= 10, `同页滚动读取了${reads}次`);
  for (const n of [1, 500, 999, 1000]) {
    reads = 0;
    r.scrollToPage(n);
    assert.equal(r.current(), n);
    assert.ok(reads <= 10, `第${n}页判页读取了${reads}次`);
  }
  assert.ok(r.pages.every((page) => page.img.loading === 'lazy'));
  t.diagnostic(`1000页夹具：第900页读取${firstReads}次；同页再滚10px读取${samePageReads}次`);
});

test('新设备仅在续读精确命中长图进度时使用长条模式，显式模式优先', () => {
  const saved = { mode: null, saved: 2, savedUrl: '/sample/v/c/', savedOffset: 5700, search: '?resume', hash: '#p2' };
  const resumed = readerFixture(saved);
  resumed.flush();
  assert.ok(resumed.reader.classList.contains('mode-long'));
  for (const options of [{ mode: 'single' }, { mode: 'double' }, { search: '' }, { hash: '#p2b0' },
    { hash: '#p1' }, { savedUrl: '/else/' }, { savedOffset: 10000 }]) {
    const r = readerFixture({ ...saved, ...options });
    r.flush();
    assert.ok(r.reader.classList.contains('mode-' + (options.mode || 'single')), JSON.stringify(options));
  }
});
