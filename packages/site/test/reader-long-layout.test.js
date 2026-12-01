import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  readingMarker, findLongPage, imagePosition, longOffsetForPosition, bubbleVisible,
  captureLongGeometry, scrollDeltaForGeometry, scrollProgress,
} from '../src/lib/reader/long-layout.js';

test('长图几何：判页标记、页间空隙、短末页和实时布局', () => {
  assert.equal(readingMarker(900, 64), 200);
  assert.equal(readingMarker(300, 150), 151);
  const tops = [-350, 250, 1300];
  assert.equal(findLongPage(3, (i) => tops[i], 200, () => false), 1);
  tops[1] = 200;
  assert.equal(findLongPage(3, (i) => tops[i], 200, () => false), 2);
  assert.equal(findLongPage(3, (i) => tops[i], 200, () => true), 3);
  assert.equal(findLongPage(1, () => assert.fail('单页不应读取其他页'), 200, () => false), 1);
});

test('长图几何：千页章节最多读取十个页位置', () => {
  let reads = 0;
  assert.equal(findLongPage(1000, (i) => { reads++; return (i - 899) * 500; }, 200, () => false), 900);
  assert.ok(reads > 0 && reads <= 10, '实际读取 ' + reads + ' 次');
});

test('长图几何：进度万分比、图尾回退、短图与页首', () => {
  const pos = imagePosition({ height: 5000, top: -2580 }, 60, 800);
  assert.deepEqual(pos, { height: 5000, offset: 2640, viewportHeight: 740 });
  assert.equal(longOffsetForPosition(pos), 5280);
  assert.equal(longOffsetForPosition({ ...pos, offset: 5000 }), 8520);
  assert.equal(longOffsetForPosition({ ...pos, offset: -30 }), 0);
  assert.equal(longOffsetForPosition({ height: 500, offset: 100, viewportHeight: 740 }), 0);
  assert.equal(longOffsetForPosition({ height: 5000, offset: 4999.99, viewportHeight: 740 }), 9999);
  assert.equal(scrollProgress(800, 1800, 800), 0.8);
  assert.equal(scrollProgress(-10, 1800, 800), 0);
  assert.equal(scrollProgress(1200, 1800, 800), 1);
  assert.equal(scrollProgress(0, 500, 800), 0);
});

test('长图几何：气泡可见、旋转保持比例及像素留白；缩放不记旧画面', () => {
  assert.equal(bubbleVisible({ top: 70, bottom: 100 }, 0, 800, 64), true);
  assert.equal(bubbleVisible({ top: 30, bottom: 64 }, 0, 800, 64), false);
  assert.equal(bubbleVisible({ top: 800, bottom: 850 }, 0, 800, 64), false);
  assert.equal(bubbleVisible({ top: 120, bottom: 140 }, 150, 600, 64), false);
  const pos = { height: 5000, offset: 2640, viewportHeight: 740 };
  const context = { visibleBubble: true, scrollY: 1000, scale: 1 };
  assert.deepEqual(captureLongGeometry(pos, context), { ratio: 0.528, gap: 0 });
  assert.deepEqual(captureLongGeometry({ ...pos, offset: -50 }, context), { ratio: 0, gap: 50 });
  assert.equal(captureLongGeometry(pos, { ...context, scale: 2 }), null);
  assert.equal(captureLongGeometry(pos, { visibleBubble: false, scrollY: 0, scale: 1 }), null);
  assert.equal(captureLongGeometry({ ...pos, offset: NaN }, context), null);
  assert.equal(scrollDeltaForGeometry({ height: 10000, offset: 5000 }, 0.528), 280);
  assert.equal(scrollDeltaForGeometry({ height: 10000, offset: -30 }, 0, 50), -20);
});
