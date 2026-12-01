import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseChapterText } from '../src/schema.js';
import { reconcileTextAnchors, boxesInReadingOrder } from '../src/text-anchors.js';

const key = 'sample/v/c';
const box = (i, t, x = 0.1) => ({ i, x, y: 0.3, w: 0, h: 0, t, tn: t });
const draft = (...boxes) => parseChapterText({ chapter: key, pages: [{ n: 1, boxes }] });

test('前插、重排、删除及重新导入不复用锚点，数组顺序独立于编号', () => {
  const a = box(0, '原句甲'), b = box(1, '原句乙', 0.2);
  const initial = draft(a, b);
  assert.deepEqual(reconcileTextAnchors(initial, initial), initial);
  const next = reconcileTextAnchors(initial, draft(box(0, '新增'), { ...b, i: 1 }, { ...a, i: 2 }));
  assert.deepEqual(boxesInReadingOrder(next.pages[0]).map((b) => [b.i, b.t]), [[2, '新增'], [1, '原句乙'], [0, '原句甲']]);
  assert.equal(next.pages[0].nextBoxId, 3);
  assert.deepEqual(reconcileTextAnchors(next, draft(box(0, '新增'), { ...b, i: 1 }, { ...a, i: 2 })), next);
  const removed = reconcileTextAnchors(next, draft(box(0, '新增'), { ...a, i: 1 }));
  const readded = reconcileTextAnchors(removed, draft({ ...b, i: 0 }, { ...a, i: 1 }));
  assert.deepEqual(readded.pages[0].boxes.map((b) => b.i), [3, 0]);
  assert.equal(readded.pages[0].nextBoxId, 4);
});

test('整页撤稿后保留游标；恢复原句时也不复用已经退役的锚点', () => {
  const a = box(5, '旧台词');
  const old = draft(a);
  const empty = reconcileTextAnchors(old, { chapter: key, pages: [] });
  assert.deepEqual(empty.pages, [{ n: 1, nextBoxId: 6, boxes: [] }]);
  assert.deepEqual(reconcileTextAnchors(empty, { chapter: key, pages: [] }), empty);
  const newText = reconcileTextAnchors(empty, draft(box(0, '旧台词')));
  assert.equal(newText.pages[0].boxes[0].i, 6);
});

test('歧义重复、文字修改及移动都保守分配新编号；旧链接不猜测', () => {
  const initial = draft(box(0, '重复'), box(1, '重复'), box(2, '待修改'), box(3, '移动', 0.4));
  const edited = reconcileTextAnchors(initial, draft(box(0, '重复'), box(1, '已修改'), box(2, '移动', 0.5)));
  assert.deepEqual(edited.pages[0].boxes.map((b) => b.i), [4, 5, 6]);
  assert.equal(edited.pages[0].nextBoxId, 7);
  assert.deepEqual(reconcileTextAnchors(initial, initial), initial);
});

test('拒绝游标回退至现存编号及跨章节匹配；安全整数耗尽时拒绝导入', () => {
  assert.throws(() => parseChapterText({ chapter: key, pages: [{ n: 1, nextBoxId: 2, boxes: [box(2, 'a')] }] }), /nextBoxId/);
  assert.throws(() => reconcileTextAnchors(draft(), { chapter: 'other/v/c', pages: [] }), /跨章节/);
  assert.throws(() => reconcileTextAnchors(draft(box(Number.MAX_SAFE_INTEGER - 1, 'a')), draft(box(0, 'b'))), /耗尽/);
});
