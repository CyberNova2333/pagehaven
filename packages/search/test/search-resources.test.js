// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Pagehaven · 页间 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
import assert from 'node:assert/strict';
import test from 'node:test';
import { loadSearchResources } from '../src/resources.js';

const settle = () => new Promise((resolve) => setImmediate(resolve));
const options = { timeout: 5_000 };
const queryLines = () => ({ rows: [] });
function database() {
  return { closes: 0, close() { this.closes++; } };
}

test('检索资源：取库不等待查询模块，成功后数据库所有权交给调用方', options, async () => {
  const query = Promise.withResolvers();
  const started = Promise.withResolvers();
  const controller = new AbortController();
  const db = database();
  const loading = loadSearchResources({ config: {}, signal: controller.signal }, {
    importWhole: async () => ({ loadWholeDb: async ({ signal }) => {
      started.resolve(signal);
      return { db };
    } }),
    importQuery: () => query.promise,
  });
  let finished = false;
  const observed = loading.then((value) => { finished = true; return value; });
  const signal = await started.promise;
  await settle();
  assert.equal(finished, false, '查询模块仍被门闩阻挡');
  assert.equal(signal.aborted, false);
  assert.equal(db.closes, 0);
  query.resolve({ queryLines });
  assert.deepEqual(await observed, { db, queryLines });
  controller.abort();
  assert.equal(db.closes, 0, '交接后的数据库只由调用方关闭');
  db.close();
  assert.equal(db.closes, 1);
});

test('检索资源：查询模块失败取消本次下载，晚到数据库不会影响新尝试', options, async () => {
  const query = Promise.withResolvers();
  const download = Promise.withResolvers();
  const started = Promise.withResolvers();
  const controller = new AbortController();
  const oldDb = database(), newDb = database();
  const failure = new Error('查询模块下载失败');
  const loading = loadSearchResources({ config: {}, signal: controller.signal }, {
    importWhole: async () => ({ loadWholeDb: ({ signal }) => {
      started.resolve(signal);
      // 模拟忽略取消、稍后才返回资源的依赖。
      return download.promise;
    } }),
    importQuery: () => query.promise,
  });
  const rejected = assert.rejects(loading, (error) => error === failure);
  const signal = await started.promise;
  query.reject(failure);
  await rejected;
  assert.equal(signal.aborted, true);
  assert.equal(controller.signal.aborted, false, '单次失败不能取消整个页面的生命周期');

  const replacement = await loadSearchResources({ config: {}, signal: controller.signal }, {
    importWhole: async () => ({ loadWholeDb: async () => ({ db: newDb }) }),
    importQuery: async () => ({ queryLines }),
  });
  download.resolve({ db: oldDb });
  await settle();
  assert.equal(oldDb.closes, 1, '失败尝试晚到的数据库必须被关闭');
  assert.equal(replacement.db, newDb);
  assert.equal(newDb.closes, 0, '旧尝试不能误关已经成功的重试');
  newDb.close();
});

test('检索资源：数据库已打开后查询模块失败，只关闭本次资源一次', options, async () => {
  const query = Promise.withResolvers();
  const started = Promise.withResolvers();
  const db = database();
  const failure = new Error('查询模块解析失败');
  const loading = loadSearchResources({ config: {} }, {
    importWhole: async () => ({ loadWholeDb: async () => {
      started.resolve();
      return { db };
    } }),
    importQuery: () => query.promise,
  });
  const rejected = assert.rejects(loading, (error) => error === failure);
  await started.promise;
  await settle();
  query.reject(failure);
  await rejected;
  await settle();
  assert.equal(db.closes, 1);
});

test('检索资源：页面销毁立即释放已打开数据库，不等待仍未返回的查询模块', options, async () => {
  const query = Promise.withResolvers();
  const started = Promise.withResolvers();
  const controller = new AbortController();
  const db = database();
  const loading = loadSearchResources({ config: {}, signal: controller.signal }, {
    importWhole: async () => ({ loadWholeDb: async () => {
      started.resolve();
      return { db };
    } }),
    importQuery: () => query.promise,
  });
  const rejected = assert.rejects(loading, { name: 'AbortError' });
  await started.promise;
  await settle();
  controller.abort();
  assert.equal(db.closes, 1, '销毁同步关闭已归本次尝试持有的数据库');
  await rejected;
  query.resolve({ queryLines });
  await settle();
  assert.equal(db.closes, 1);
});

test('检索资源：预先取消不启动重型模块加载', options, async () => {
  const controller = new AbortController();
  controller.abort();
  let imports = 0;
  await assert.rejects(loadSearchResources({ config: {}, signal: controller.signal }, {
    importWhole() { imports++; throw new Error('不得导入'); },
    importQuery() { imports++; throw new Error('不得导入'); },
  }), { name: 'AbortError' });
  assert.equal(imports, 0);
});

test('检索资源：导入期间销毁，迟到的加载器不能再请求数据库', options, async () => {
  const whole = Promise.withResolvers();
  const query = Promise.withResolvers();
  const controller = new AbortController();
  let downloads = 0;
  const loading = loadSearchResources({ config: {}, signal: controller.signal }, {
    importWhole: () => whole.promise,
    importQuery: () => query.promise,
  });
  const rejected = assert.rejects(loading, { name: 'AbortError' });
  controller.abort();
  await rejected;
  whole.resolve({ loadWholeDb() { downloads++; throw new Error('不得下载'); } });
  query.resolve({ queryLines });
  await settle();
  assert.equal(downloads, 0);
});

test('检索资源：取库失败后的查询模块迟到拒绝也被处理', options, async () => {
  const query = Promise.withResolvers();
  const download = Promise.withResolvers();
  const started = Promise.withResolvers();
  const failure = new Error('数据库校验失败');
  const loading = loadSearchResources({ config: {} }, {
    importWhole: async () => ({ loadWholeDb: ({ signal }) => {
      started.resolve(signal);
      return download.promise;
    } }),
    importQuery: () => query.promise,
  });
  const rejected = assert.rejects(loading, (error) => error === failure);
  const signal = await started.promise;
  download.reject(failure);
  await rejected;
  assert.equal(signal.aborted, true);
  query.reject(new Error('另一个模块随后失败'));
  await settle(); // node:test 会把未处理拒绝直接判为测试失败。
});
