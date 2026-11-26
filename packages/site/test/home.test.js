// 验证首页目录与浏览器阅读记录之间的边界。
import { test } from 'node:test';
import { progressCases, url as caseUrl } from '../test-support/progress-cases.js';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { mountHomeReading } from '../src/lib/continue-reading.js';

const source = readFileSync(new URL('../src/pages/index.astro', import.meta.url), 'utf8');

function home({ urls = [], chapters = urls.map((url, i) => ({ url, title: `第 ${i + 1} 话`, series: '示例作品', issue: '第一卷', pages: 4 })), records = [], denied = '', featuredUrl } = {}) {
  const node = () => ({
    children: [], hidden: true, textContent: '', listeners: new Map(),
    get firstElementChild() { return this.children[0]; },
    getAttribute(key) { return this[key]; },
    append(...children) { this.children.push(...children); },
    replaceChildren(...children) { this.children = children; },
    contains(item) { return this === item || this.children.some((child) => child.contains(item)); },
    addEventListener(name, listener) { this.listeners.set(name, listener); },
  });
  const nodes = new Map(['random-pool', 'random-btn', 'continue', 'continue-list'].map((id) => [id, node()]));
  nodes.get('random-pool').textContent = JSON.stringify(chapters);
  if (featuredUrl) {
    nodes.set('start-reading', Object.assign(node(), {
      href: chapters[0].url, textContent: '开始阅读 →', dataset: { seriesUrl: featuredUrl },
    }));
  }
  const stored = new Map(records.map((value, index) => [`gallery:progress:sample/v/c${index}`, typeof value === 'string' ? value : JSON.stringify(value)]));
  stored.set('unrelated-preference', JSON.stringify({ url: urls[0], title: '不是阅读进度' }));
  const before = [...stored];
  const context = Object.assign(new EventTarget(), {
    document: Object.assign(new EventTarget(), { getElementById: (id) => nodes.get(id), createElement: node }),
    location: { href: '/' }, setTimeout, clearTimeout,
  });
  Object.defineProperty(context, 'localStorage', {
    get() {
      if (denied === 'getter') throw new Error('Storage denied');
      return {
        get length() {
          if (denied === 'length') throw new Error('Storage length denied');
          return stored.size;
        },
        key(i) {
          if (denied === 'key' && i === 0) throw new Error('Storage key denied');
          return [...stored.keys()][i];
        },
        getItem(key) {
          if (denied === 'getItem' && key === [...stored.keys()][0]) throw new Error('Storage item denied');
          return stored.get(key);
        },
      };
    },
  });
  mountHomeReading(context);
  return { nodes, location: context.location, stored, before, win: context };
}

test('首页：空目录不再显示已移除作品的旧阅读记录', () => {
  const h = home({ records: [{ url: '/removed/v/c1/', title: '已移除的话', series: '旧作品', n: 2, ts: 10 }] });
  assert.equal(h.nodes.get('continue').hidden, true);
  assert.equal(h.nodes.get('continue-list').children.length, 0);
  assert.deepEqual([...h.stored], h.before, '只过滤显示，不清空浏览器存储');
});

test('首页续读只为当前目录中的原页和有效图内位置生成续读链接', () => {
  const url = '/sample/v/c1/';
  for (const [n, longOffset, expected] of [[2, 5700, '?resume#p2'], [2, '5700', '#p2'], [2, 10000, '#p2'], [20, 5700, '#p4']]) {
    const h = home({ urls: [url], records: [{ url, n, longOffset }] });
    assert.equal(h.nodes.get('continue-list').firstElementChild.firstElementChild.href, url + expected);
  }
});

test('首页精选作品按自己的最近进度续读，即使该话已排在全站前三之外', () => {
  const urls = ['/sample/v/one/', '/sample/v/two/', '/sample-extra/v/a/', '/sample-extra/v/b/', '/sample-extra/v/c/'];
  const records = urls.map((url, i) => ({ url, ts: i, n: 2 }));
  records[1].longOffset = 5700;
  records.push({ url: '/sample/v/removed/', ts: 100 });
  const { nodes, stored } = home({ urls, records, featuredUrl: '/sample/' });
  const link = nodes.get('start-reading');
  assert.deepEqual(nodes.get('continue-list').children.map((row) => row.firstElementChild.href),
    urls.slice(2).reverse().map((url) => url + '#p2'));
  assert.equal(link.href, urls[1] + '?resume#p2');
  assert.equal(link.textContent, '继续阅读：第 2 话 →');
  stored.set('gallery:progress:old-key', JSON.stringify({ url: urls[0], n: 3, ts: 50 }));
  link.listeners.get('auxclick')();
  assert.equal(link.href, urls[0] + '#p3');
  stored.clear();
  link.listeners.get('click')();
  assert.equal(link.href, urls[0]);
  assert.equal(link.textContent, '开始阅读 →');
});

test('首页跟随跨标签进度，同一话保留链接节点，清空后收起继续阅读', () => {
  const url = '/sample/v/c1/';
  const { win, stored, nodes } = home({ urls: [url] });
  const list = nodes.get('continue-list');
  const section = nodes.get('continue');
  const key = 'gallery:progress:sample/v/c1';
  const notify = (key) => win.dispatchEvent(Object.assign(new Event('storage'), { key }));
  let pending;
  win.setTimeout = (fn) => { assert.equal(pending, undefined); pending = fn; return 1; };
  win.clearTimeout = () => { pending = undefined; };
  function flush() { const fn = pending; pending = undefined; fn(); }

  notify('gallery:reader:settings');
  assert.equal(pending, undefined);
  stored.set(key, JSON.stringify({ url, n: 1 }));
  notify(key);
  stored.set(key, JSON.stringify({ url, n: 2 }));
  notify(key);
  flush();
  assert.equal(section.hidden, false);
  const link = list.firstElementChild.firstElementChild;
  assert.equal(link.href, url + '#p2');

  win.document.hidden = true;
  stored.set(key, JSON.stringify({ url, n: 3 }));
  notify(key);
  assert.equal(pending, undefined);
  win.document.hidden = false;
  win.document.dispatchEvent(new Event('visibilitychange'));
  assert.equal(list.firstElementChild.firstElementChild, link);
  assert.equal(link.href, url + '#p3');

  stored.clear();
  notify(null);
  list.listeners.get('click')();
  assert.equal(pending, undefined);
  assert.equal(link.href, url, '刚移除的记录也不能带旧页码打开阅读器');
  assert.equal(section.hidden, true);
  assert.equal(list.children.length, 0);
});

test('首页：只保留当前章节，坏记录跳过，正常记录仍按时间取最近三项', () => {
  const urls = Array.from({ length: 4 }, (_, i) => `/sample/v/c${i + 1}/`);
  const records = urls.map((url, i) => ({ url, title: '过期标题', series: '过期作品', issue: '过期期名', n: i + 1, ts: i }));
  records.push({ url: '/removed/v/c1/', title: '旧记录', ts: 100 }, '{broken', null, { url: 'javascript:alert(1)', ts: 200 }, { url: urls[0] + 'removed/', ts: 300 });
  const h = home({ urls, records });
  const rows = h.nodes.get('continue-list').children;
  assert.equal(h.nodes.get('continue').hidden, false);
  assert.deepEqual(rows.map((row) => row.children[0].href), ['/sample/v/c4/#p4', '/sample/v/c3/#p3', '/sample/v/c2/#p2']);
  assert.equal(rows[0].children[0].textContent, '第 4 话');
  assert.equal(rows[0].children[1].textContent, '示例作品 · 第一卷');
  assert.deepEqual([...h.stored], h.before);
});

test('首页：存储 getter 或 length 抛错时仍可随机阅读当前章节', () => {
  for (const denied of ['getter', 'length']) {
    const h = home({ urls: ['/sample/v/c1/'], denied });
    assert.equal(h.nodes.get('continue').hidden, true);
    h.nodes.get('random-btn').listeners.get('click')();
    assert.equal(h.location.href, '/sample/v/c1/');
    assert.deepEqual([...h.stored], h.before);
  }
});

test('首页：单条 key 或 getItem 读取失败后仍能显示有效记录', () => {
  for (const denied of ['key', 'getItem']) {
    const h = home({ urls: ['/sample/v/c1/'], denied, records: [null, { url: '/sample/v/c1/', n: 3, ts: 10 }] });
    assert.equal(h.nodes.get('continue-list').children[0].children[0].href, '/sample/v/c1/#p3');
    assert.deepEqual([...h.stored], h.before);
  }
});

test('首页：无效页码回第一页，删页后的旧页码限制到当前末页', () => {
  for (const [n, expected] of [[undefined, 1], [null, 1], ['3', 1], [{}, 1], [[], 1], [1.5, 1], [0, 1], [-2, 1], [99, 4], [3, 3], [Number.MAX_SAFE_INTEGER + 1, 1]]) {
    const h = home({ urls: ['/sample/v/c1/'], records: [{ url: '/sample/v/c1/', n, ts: 10 }] });
    assert.equal(h.nodes.get('continue-list').children[0].children[0].href, `/sample/v/c1/#p${expected}`);
    assert.deepEqual([...h.stored], h.before);
  }
});

test('首页：异常时间戳不抢占有效最近记录，同一章节只显示一次', () => {
  const urls = ['/sample/v/c1/', '/sample/v/c2/', '/sample/v/c3/'];
  const h = home({ urls, records: [
    { url: urls[0], ts: '999999', n: 2 },
    '{"url":"/sample/v/c2/","ts":1e309,"n":3}',
    { url: urls[2], ts: 5, n: 4 },
    { url: urls[2], ts: 2, n: 1 },
  ] });
  const rows = h.nodes.get('continue-list').children;
  assert.equal(rows.length, 3);
  assert.equal(rows[0].children[0].href, '/sample/v/c3/#p4');
  assert.deepEqual([...h.stored], h.before);
});

test('首页：按作品取目录最后一话，末尾空期不隐藏已有章节', () => {
  const chapter = (title) => ({ title, url: `/${title}/`, pages: [{}] });
  const gallery = { series: [
    { title: '甲', issues: [{ title: '一期', chapters: [chapter('甲一'), chapter('甲二')] }, { title: '二期', chapters: [] }] },
    { title: '乙', issues: [{ title: '一期', chapters: [chapter('乙一')] }, { title: '二期', chapters: [chapter('乙二')] }] },
    { title: '空作品', issues: [] },
  ] };
  const frontmatter = source.split('---')[1].replace(/^import .*;\r?\n/gm, '');
  const latest = runInNewContext(frontmatter + '\n;latest;', {
    gallery, siteConfig: { site: {}, images: {} }, chapterCount: (s) => s.issues.reduce((n, issue) => n + issue.chapters.length, 0),
  });
  assert.deepEqual(Array.from(latest, (item) => [item.series.title, item.issue.title, item.chapter.title]), [['甲', '一期', '甲二'], ['乙', '二期', '乙二']]);
  assert.match(source, /<h2>各作品最新一话<\/h2>/);
});

test('首页按记录 URL 识别旧键，恢复共享样例的页码', () => {
  for (const { raw, resume } of progressCases) {
    const h = home({ chapters: [{ url: caseUrl, pages: 5, title: '初遇' }], records: [raw] });
    const link = h.nodes.get('continue-list').children[0]?.firstElementChild;
    assert.equal(link?.href ?? null, resume && caseUrl + '#p' + resume, raw);
  }
});
