// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Pagehaven · 页间 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createReaderProgress } from '../src/lib/reader/progress.js';

const key = 'gallery:progress:sample/v/c';
const dataset = { key: 'sample/v/c', url: '/sample/v/c/', title: '测试', series: '作品', issue: '期' };
function fixture(options = {}) {
  const local = new Map(), tab = new Map(), writes = [], historyWrites = [];
  const history = { state: { unrelated: true }, replaceState(state) { this.state = state; historyWrites.push(state); } };
  const progress = createReaderProgress(dataset, {
    readLocal: (k) => local.get(k) ?? null,
    writeLocal: (k, v) => { writes.push([k, v]); local.set(k, v); },
    readTab: (k) => tab.get(k) ?? null, writeTab: (k, v) => tab.set(k, v),
    browserHistory: history, now: () => 42, visitId: () => 'visit-a', ...options,
  });
  return { progress, local, tab, history, writes, historyWrites };
}

test('进度仓库：保留旧键和格式，定位强制提交，普通检查点去重并在缓存返回时核对共享记录', () => {
  const f = fixture();
  f.progress.commit(2, 5280, { snapshot: true });
  assert.deepEqual(JSON.parse(f.local.get(key)), { url: dataset.url, title: '测试', series: '作品', issue: '期', n: 2, longOffset: 5280, ts: 42 });
  assert.deepEqual(JSON.parse(f.tab.get(key)), { n: 2, longOffset: 5280 });
  f.progress.commit(2, 5280, { force: false, snapshot: true });
  assert.equal(f.writes.length, 1);
  f.local.set(key, JSON.stringify({ url: dataset.url, n: 1 }));
  f.progress.commit(2, 5280, { force: false, reclaim: true, snapshot: true });
  assert.equal(f.writes.length, 2);
  f.progress.commit(2, 5280, { force: false, reclaim: true, snapshot: true });
  assert.equal(f.writes.length, 2);
  f.progress.commit(3);
  assert.equal(JSON.parse(f.local.get(key)).longOffset, undefined);
});

test('进度仓库：标签快照只匹配当前历史访问，刷新与前进后退各自恢复', () => {
  const f = fixture();
  const target = { n: 2, b: 35 };
  assert.equal(f.progress.revisitedBubbleOffset(target, 'navigate'), undefined);
  assert.deepEqual(f.history.state, { unrelated: true, pagehavenBubble: { visitId: 'visit-a' } });
  f.progress.commit(2, 4200, { snapshot: true, bubble: { id: 'p2b35', outsideView: true } });
  f.tab.set(key, JSON.stringify({ n: 2, longOffset: 5700, visitId: 'visit-a', bubble: 'p2b35' }));
  assert.equal(f.progress.revisitedBubbleOffset(target, 'reload'), 5700);
  assert.equal(f.progress.revisitedBubbleOffset(target, 'back_forward'), 4200);
  f.tab.set(key, JSON.stringify({ n: 2, longOffset: 9000, visitId: 'other', bubble: 'p2b35' }));
  assert.equal(f.progress.revisitedBubbleOffset(target, 'reload'), 4200);
  assert.equal(f.progress.revisitedBubbleOffset({ n: 2, b: 1 }, 'reload'), undefined);
  assert.equal(f.progress.revisitedBubbleOffset(target, 'navigate'), undefined);
  f.progress.commit(2, 1200, { snapshot: true, bubble: { id: 'p2b35', outsideView: false } });
  assert.equal(f.history.state.pagehavenBubble.bubble, undefined);
  assert.equal(f.progress.revisitedBubbleOffset(target, 'reload'), undefined);
});

test('进度仓库：旧记录兼容、错误章节和坏标签回退、写入失败不被误认为已保存', () => {
  const f = fixture();
  f.local.set(key, JSON.stringify({ n: 3 }));
  assert.deepEqual(f.progress.read(false), { n: 3 });
  f.tab.set(key, JSON.stringify({ n: -1 }));
  assert.deepEqual(f.progress.read(true), { n: 3 });
  f.local.set(key, JSON.stringify({ url: '/other/', n: 3 }));
  assert.equal(f.progress.read(false), null);
  let attempts = 0;
  const denied = fixture({
    writeLocal: () => { if (++attempts === 1) throw Error('quota'); },
    readTab: () => { throw Error('denied'); },
    writeTab: () => { throw Error('denied'); },
  });
  denied.progress.commit(2, 0, { snapshot: true });
  denied.progress.commit(2, 0, { force: false, snapshot: true });
  denied.progress.commit(2, 0, { force: false, snapshot: true });
  assert.equal(attempts, 2, '首次写入失败后重试，成功后才去重');
});
