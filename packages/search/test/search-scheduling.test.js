import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { buildGalleryDb, initSqlite } from '@gallery/core/db/build';
import { sha256Hex } from '@gallery/core/db/chunks';
import { loadGallery } from '../../../scripts/lib/data.mjs';
import { mountSearch } from '../src/mount.js';

const gallery = await loadGallery({ dataDir: fileURLToPath(new URL('../../core/test/fixtures/data', import.meta.url)) });
const bytes = await buildGalleryDb(gallery, { pageSize: 4096 });
const sqlite = await initSqlite();
const config = {
  images: { hosts: ['cdn.example'] },
  db: { prefix: 'db/', release: { key: 'db/test.sqlite', size: bytes.length, sha256: await sha256Hex(bytes) } },
  coverage: { chapters: 4, withText: 2, boxes: 5 },
};

function deferred() {
  let resolve;
  const promise = new Promise((done) => { resolve = done; });
  return { promise, resolve };
}

class Element {
  children = [];
  listeners = new Map();
  textContent = '';
  value = '';
  hidden = false;
  disabled = false;
  get firstChild() { return this.children[0] ?? null; }
  append(...items) { this.children.push(...items); }
  removeChild(item) { this.children.splice(this.children.indexOf(item), 1); }
  addEventListener(type, callback) { this.listeners.set(type, callback); }
  removeEventListener(type, callback) {
    if (this.listeners.get(type) === callback) this.listeners.delete(type);
  }
}

function createPage(t, deps = {}) {
  const nodes = new Map(['config', 'form', 'input', 'status', 'results', 'more', 'series', 'coverage']
    .map((name) => ['search-' + name, new Element()]));
  nodes.get('search-config').textContent = JSON.stringify(config);
  const search = mountSearch({
    document: { getElementById: (id) => nodes.get(id), createElement: () => new Element() },
    location: { href: 'https://gallery.example/search/', search: '' },
    ...deps,
  });
  t.after(() => search.destroy());
  return { search, nodes };
}

function countQueries(t) {
  const original = sqlite.oo1.DB.prototype.selectObjects;
  const queries = [];
  t.mock.method(sqlite.oo1.DB.prototype, 'selectObjects', function (sql, ...args) {
    if (sql.includes('FROM lines l')) queries.push(args[0][0]);
    return original.call(this, sql, ...args);
  });
  return queries;
}

function controlledWorker() {
  const listeners = new Map();
  const messages = [];
  const waiters = new Map();
  let terminated = 0;
  return {
    messages,
    get terminated() { return terminated; },
    factory() {
      return {
        addEventListener(type, callback) { listeners.set(type, callback); },
        postMessage(message) {
          const index = messages.length;
          messages.push(message);
          waiters.get(index)?.resolve(message);
        },
        terminate() { terminated++; },
      };
    },
    message(index) {
      if (messages[index]) return Promise.resolve(messages[index]);
      if (!waiters.has(index)) waiters.set(index, deferred());
      return waiters.get(index).promise;
    },
    reply(message, result) { listeners.get('message')({ data: { id: message.id, ok: true, result } }); },
    reject(message) { listeners.get('message')({ data: { id: message.id, ok: false, error: '查询失败' } }); },
    failStartup() { listeners.get('error')({ message: 'Worker 无法启动' }); },
  };
}

const result = (text, hasMore = false) => ({
  rows: [{ text, url: '/sample/vol01/c001/#p1b1', seriesTitle: '示例', chapterTitle: '第一话', pageN: 1 }],
  hasMore,
});

test('首次加载期间的连续提交只执行最新 SQL，共用一次受控下载', { timeout: 5000 }, async (t) => {
  const queries = countQueries(t);
  const started = deferred();
  const release = deferred();
  let downloads = 0;
  const { search, nodes } = createPage(t, {
    fetchImpl: async () => {
      downloads++;
      started.resolve();
      await release.promise;
      return new Response(bytes);
    },
  });
  const jobs = [search.run('契約')];
  await started.promise;
  for (let i = 0; i < 10; i++) jobs.push(search.run('契約'));
  jobs.push(search.run('漫画作者'));
  release.resolve();
  const replies = await Promise.all(jobs);
  assert.equal(downloads, 1);
  assert.deepEqual(queries, ['"漫画作者"'], '旧查询不应执行 LIKE 扫表');
  assert.ok(replies.slice(0, -1).every((rows) => rows.length === 0));
  assert.equal(replies.at(-1).length, 1);
  assert.equal(nodes.get('search-results').children.length, 1);
  assert.match(nodes.get('search-status').textContent, /找到 1 条台词/);
});

test('空输入或短词淘汰加载中的旧查询，随后仍可复用已加载数据库', { timeout: 5000 }, async (t) => {
  const queries = countQueries(t);
  for (const invalid of ['', '字']) {
    const started = deferred();
    const release = deferred();
    let downloads = 0;
    const { search, nodes } = createPage(t, {
      fetchImpl: async () => {
        downloads++;
        started.resolve();
        await release.promise;
        return new Response(bytes);
      },
    });
    const first = search.run('契約');
    await started.promise;
    const queued = search.run('漫画作者');
    await search.run(invalid);
    assert.deepEqual(await queued, [], '失效的待执行请求应立即结束');
    release.resolve();
    assert.deepEqual(await first, []);
    assert.equal(queries.length, invalid ? 1 : 0);
    assert.equal(nodes.get('search-results').children.length, 0);
    assert.match(nodes.get('search-status').textContent, /至少.*2 个字/);
    assert.equal((await search.run('漫画作者')).length, 1);
    assert.equal(downloads, 1);
    search.destroy();
  }
  assert.deepEqual(queries, ['"漫画作者"', '"漫画作者"']);
});

test('Worker 仅保留在途查询和最新待执行查询，不积压过期消息', { timeout: 5000 }, async (t) => {
  const worker = controlledWorker();
  const { search, nodes } = createPage(t, { workerFactory: worker.factory });
  const jobs = [search.run('最初查询')];
  const first = await worker.message(0);
  for (let i = 0; i < 10; i++) jobs.push(search.run('过期查询'));
  jobs.push(search.run('最新查询'));
  assert.equal(worker.messages.length, 1);
  worker.reply(first, result('旧结果'));
  const latest = await worker.message(1);
  assert.equal(latest.query, '最新查询');
  worker.reply(latest, result('最新结果'));
  const replies = await Promise.all(jobs);
  assert.equal(worker.messages.length, 2);
  assert.ok(replies.slice(0, -1).every((rows) => rows.length === 0));
  assert.equal(replies.at(-1)[0].text, '最新结果');
  assert.equal(nodes.get('search-results').children[0].children[0].textContent, '最新结果');
});

test('旧 Worker 启动失败只回退最新查询，失败请求不额外执行 SQL', { timeout: 5000 }, async (t) => {
  const queries = countQueries(t);
  const worker = controlledWorker();
  let downloads = 0;
  const { search } = createPage(t, {
    workerFactory: worker.factory,
    fetchImpl: async () => { downloads++; return new Response(bytes); },
  });
  const first = search.run('契約');
  await worker.message(0);
  const latest = search.run('漫画作者');
  worker.failStartup();
  assert.deepEqual(await first, []);
  assert.equal((await latest).length, 1);
  assert.equal(worker.messages.length, 1);
  assert.equal(worker.terminated, 1);
  assert.equal(downloads, 1);
  assert.deepEqual(queries, ['"漫画作者"']);
});

test('Worker 查询失败后继续处理最新请求，不锁死调度器', { timeout: 5000 }, async (t) => {
  const worker = controlledWorker();
  const { search } = createPage(t, { workerFactory: worker.factory });
  const first = search.run('旧查询');
  const message = await worker.message(0);
  const latest = search.run('新查询');
  worker.reject(message);
  const next = await worker.message(1);
  assert.equal(next.query, '新查询');
  worker.reply(next, result('新结果'));
  assert.deepEqual(await first, []);
  assert.equal((await latest)[0].text, '新结果');
  assert.equal(worker.terminated, 0);
});

test('销毁同时结束在途与待执行查询，不发送迟到的 Worker 请求', { timeout: 5000 }, async (t) => {
  const worker = controlledWorker();
  const { search } = createPage(t, { workerFactory: worker.factory });
  const first = search.run('旧查询');
  await worker.message(0);
  const queued = search.run('新查询');
  search.destroy();
  assert.deepEqual(await Promise.all([first, queued]), [[], []]);
  assert.equal(worker.messages.length, 1);
  assert.equal(worker.terminated, 1);
});

test('加载更多被新搜索替代时，旧分页结果不混入新列表', { timeout: 5000 }, async (t) => {
  const worker = controlledWorker();
  const { search, nodes } = createPage(t, { workerFactory: worker.factory });
  const initial = search.run('原查询');
  worker.reply(await worker.message(0), result('首条结果', true));
  await initial;
  const more = nodes.get('search-more');
  const appended = more.listeners.get('click')();
  const moreRequest = await worker.message(1);
  assert.equal(moreRequest.offset, 1);
  const latest = search.run('新查询');
  worker.reply(moreRequest, result('旧分页结果'));
  const latestRequest = await worker.message(2);
  assert.equal(latestRequest.query, '新查询');
  assert.equal(latestRequest.offset, 0);
  worker.reply(latestRequest, result('新结果'));
  assert.deepEqual(await appended, []);
  assert.equal((await latest)[0].text, '新结果');
  assert.equal(nodes.get('search-results').children.length, 1);
  assert.equal(nodes.get('search-results').children[0].children[0].textContent, '新结果');
  assert.equal(more.disabled, false);
});
