// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Pagehaven · 页间 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createImagePriority } from '../src/lib/reader/image-priority.js';

function fixture(total = 1000) {
  let onLoad, reads = 0;
  const reader = { addEventListener(name, fn, capture) { assert.equal(name, 'load'); assert.equal(capture, true); onLoad = fn; } };
  const images = Array.from({ length: total }, () => ({ loading: 'lazy', fetchPriority: 'auto', complete: false, naturalWidth: 0 }));
  const pages = images.map((img) => ({ querySelector(selector) { assert.equal(selector, 'img'); reads++; return img; } }));
  const priority = createImagePriority(reader, pages);
  return { images, priority, reads: () => reads, load(index) { const img = images[index]; img.complete = true; img.naturalWidth = 800; onLoad({ target: img }); } };
}
const high = (images) => images.flatMap((img, i) => img.fetchPriority === 'high' ? [i + 1] : []);
const low = (images) => images.flatMap((img, i) => img.fetchPriority === 'low' ? [i + 1] : []);

test('图片优先级：只触及当前跨页与下一组，旧加载事件不抢占新目标', () => {
  const f = fixture();
  f.priority.sync(899, 2, true);
  assert.equal(f.reads(), 2);
  f.load(898);
  assert.deepEqual(low(f.images), []);
  f.load(899);
  assert.deepEqual(high(f.images), [899, 900]);
  assert.deepEqual(low(f.images), [901, 902]);
  f.priority.sync(5, 2, true);
  const before = f.reads();
  f.load(900);
  assert.equal(f.reads(), before);
  assert.deepEqual(high(f.images), [5, 6]);
  assert.deepEqual(low(f.images), []);
  assert.equal(f.images[898].loading, 'lazy');
  assert.ok(f.reads() < 12);
});

test('图片优先级：挂起时忽略加载，缓存返回根据实际已加载图重新预读；关闭标准分页释放优先级', () => {
  const f = fixture(5);
  f.priority.sync(1, 2, true);
  f.priority.suspend();
  const reads = f.reads();
  f.load(0); f.load(1);
  assert.equal(f.reads(), reads);
  assert.deepEqual(low(f.images), []);
  f.priority.resume();
  assert.deepEqual(low(f.images), [3, 4]);
  f.priority.sync(1, 2, false);
  assert.deepEqual(high(f.images), []);
  assert.deepEqual(low(f.images), []);
  assert.ok(f.images.every((img) => img.loading === 'lazy'));
});
