import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseHash, clampPage, pageStep, spreadStartFor, nextPage, physicalDelta } from '../src/lib/reader/navigation.js';

test('阅读导航：仅识别页码和永久气泡深链；编号 0 与稀疏编号不被归并', () => {
  assert.deepEqual(parseHash('#p2'), { n: 2, b: null });
  assert.deepEqual(parseHash('#p4b0'), { n: 4, b: 0 });
  assert.deepEqual(parseHash('#p4b35'), { n: 4, b: 35 });
  for (const hash of ['', '#p', '#p-1', '#p1b', '#p1b2more', '#other']) assert.equal(parseHash(hash), null);
});

test('阅读导航：精确页码与双页展示起点分离，增强分页不跨两页', () => {
  assert.equal(clampPage(4, 7), 4);
  assert.equal(clampPage(100, 7), 7);
  assert.equal(clampPage(0, 7), 1);
  assert.equal(clampPage(1.5, 7), 1);
  assert.equal(clampPage(Number.MAX_SAFE_INTEGER + 1, 7), 1);
  assert.equal(pageStep('double', false), 2);
  assert.equal(pageStep('double', true), 1);
  assert.equal(pageStep('long', false), 1);
  assert.equal(spreadStartFor(4, 2), 3);
  assert.equal(spreadStartFor(4, 1), 4);
  assert.equal(nextPage(4, 1, 2, 7), 5);
  assert.equal(nextPage(4, -1, 2, 7), 1);
  assert.equal(nextPage(7, 1, 2, 7), null);
  assert.equal(nextPage(2, -1, 2, 7), null);
});

test('阅读导航：物理方向只映射一次，逻辑翻页不依赖 RTL', () => {
  assert.equal(physicalDelta(-1, 'ltr'), -1);
  assert.equal(physicalDelta(-1, 'rtl'), 1);
  assert.equal(physicalDelta(1, 'rtl'), -1);
  assert.equal(nextPage(3, physicalDelta(-1, 'rtl'), 1, 7), 4);
});
