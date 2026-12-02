import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FAVORITES_PREFIX, NOTE_PREFIX, MAX_NOTE_LENGTH, createBookmarkStore, getReaderBookmarkStore } from '../src/lib/bookmarks.js';
import { planReadingImport, applyReadingImport, exportReadingBackup } from '../src/lib/reading-backup.js';

const chapter = 'sample/v/c';
const favoriteKey = FAVORITES_PREFIX + chapter;
const id = (n) => `${chapter}/p${n}`;
const noteKey = (n) => NOTE_PREFIX + id(n);
const noteRecord = (note, updatedAt = 10, version = 1) => JSON.stringify({ version, note, updatedAt });

function fixture(records = {}) {
  const data = new Map(Object.entries(records));
  const operations = [];
  const f = { data, operations, readDenied: false, writeDenied: false, removeDenied: false, deniedKey: '', writeDeniedKey: '' };
  f.storage = {
    get length() { return data.size; },
    key(index) { return [...data.keys()][index] ?? null; },
    getItem(key) {
      operations.push(['get', key]);
      if (f.readDenied || key === f.deniedKey) throw new Error('read denied');
      return data.get(key) ?? null;
    },
    setItem(key, value) {
      operations.push(['set', key]);
      if (f.writeDenied || key === f.deniedKey || key === f.writeDeniedKey) throw new Error('quota exceeded');
      data.set(key, value);
    },
    removeItem(key) {
      operations.push(['remove', key]);
      if (f.removeDenied || key === f.deniedKey) throw new Error('remove denied');
      data.delete(key);
    },
  };
  f.store = createBookmarkStore({ getStorage: () => f.storage, now: () => 25 });
  return f;
}

test('页码书签兼容旧收藏，仅返回当前话有效页，读取不写入或迁移记录', () => {
  const f = fixture({
    [favoriteKey]: JSON.stringify([id(3), id(1), id(3), 'other/v/c/p2', id(0), id(7), id('01'), id('1.5'), id('2#x'), 2, null]),
    [noteKey(1)]: noteRecord('旧收藏的新备注', 5),
    [noteKey(3)]: noteRecord('未来版本', 5, 2),
  });
  const before = new Map(f.data);
  assert.deepEqual(f.store.list(chapter, 6), [
    { n: 1, note: '旧收藏的新备注', updatedAt: 5 }, { n: 3, note: '', updatedAt: 0 },
  ]);
  assert.deepEqual(f.data, before);
  assert.ok(f.operations.every(([operation]) => operation === 'get'));
  assert.equal(f.store.limited, false);
});

test('书签备注按页保存原文并限制为 200 字符，返回对象不能修改保存内容', () => {
  const f = fixture();
  const text = '<script>保留为文字</script>\n下一行';
  assert.deepEqual(f.store.set(chapter, 6, 2, text), { persisted: true });
  assert.deepEqual(JSON.parse(f.data.get(favoriteKey)), [id(2)]);
  assert.deepEqual(JSON.parse(f.data.get(noteKey(2))), { version: 1, note: text, updatedAt: 25 });
  const entry = f.store.list(chapter, 6)[0];
  entry.note = '不能改写';
  assert.equal(f.store.list(chapter, 6)[0].note, text);
  assert.equal(MAX_NOTE_LENGTH, 200);
  f.store.set(chapter, 6, 2, '字'.repeat(200));
  const before = new Map(f.data);
  assert.throws(() => f.store.set(chapter, 6, 2, '字'.repeat(201)), TypeError);
  assert.deepEqual(f.data, before);
});

test('取消书签同时移除备注，保留其他页、进度、作品收藏和其他章节', () => {
  const f = fixture({
    [favoriteKey]: JSON.stringify([id(1), id(2)]), [noteKey(1)]: noteRecord('删除'), [noteKey(2)]: noteRecord('保留'),
    'gallery:progress:sample/v/c': '{"n":4}', 'gallery:library:sample': '{"status":"reading"}',
    'gallery:favorites:other/v/c': '["other/v/c/p1"]',
  });
  const before = new Map(f.data);
  assert.deepEqual(f.store.remove(chapter, 6, 1), { persisted: true });
  before.set(favoriteKey, JSON.stringify([id(2)]));
  before.delete(noteKey(1));
  assert.deepEqual(f.data, before);
  assert.deepEqual(f.store.list(chapter, 6), [{ n: 2, note: '保留', updatedAt: 10 }]);
});

test('增强收藏替换复用成员数组，保留仍收藏页备注并删除被取消页备注', () => {
  const f = fixture({
    [favoriteKey]: JSON.stringify([id(1), id(2)]), [noteKey(1)]: noteRecord('删掉'), [noteKey(2)]: noteRecord('留下', 15),
  });
  assert.deepEqual(f.store.replace(chapter, 6, [id(3), id(2), id(3), 'https://outside.example.org/', id(9)]), { persisted: true });
  assert.deepEqual(JSON.parse(f.data.get(favoriteKey)), [id(2), id(3)]);
  assert.equal(f.data.has(noteKey(1)), false);
  assert.deepEqual(f.store.list(chapter, 6), [{ n: 2, note: '留下', updatedAt: 15 }, { n: 3, note: '', updatedAt: 0 }]);
  assert.ok(!f.operations.some(([operation, key]) => operation === 'remove' && key === noteKey(3)));
});

test('无效章节、页数、页码和备注在访问存储前被拒绝', () => {
  const f = fixture();
  for (const key of ['', 'sample/v', '../v/c', 'Sample/v/c', 'a'.repeat(64) + '/v/c', null, {}]) {
    assert.deepEqual(f.store.list(key, 6), []);
    assert.throws(() => f.store.set(key, 6, 1), TypeError);
    assert.throws(() => f.store.remove(key, 6, 1), TypeError);
    assert.throws(() => f.store.replace(key, 6, []), TypeError);
  }
  for (const total of [0, -1, 1.5, '6', Infinity, Number.MAX_SAFE_INTEGER + 1]) {
    assert.deepEqual(f.store.list(chapter, total), []);
    assert.throws(() => f.store.set(chapter, total, 1), TypeError);
  }
  for (const n of [undefined, null, 0, -1, 7, 1.5, '1', Infinity, Number.MAX_SAFE_INTEGER + 1]) {
    assert.throws(() => f.store.set(chapter, 6, n), TypeError);
    assert.throws(() => f.store.remove(chapter, 6, n), TypeError);
  }
  assert.throws(() => f.store.set(chapter, 6, 1, null), TypeError);
  assert.throws(() => f.store.replace(chapter, 6, {}), TypeError);
  assert.deepEqual(f.operations, []);
});

test('坏成员数组与无效备注分别忽略，不阻断其他页也不清理原始记录', () => {
  for (const raw of ['{broken', '{}', 'null', '1']) {
    const f = fixture({ [favoriteKey]: raw });
    assert.deepEqual(f.store.list(chapter, 6), []);
    assert.equal(f.data.get(favoriteKey), raw);
  }
  for (const raw of ['{broken', '[]', 'null', noteRecord('未来', 1, 3), noteRecord('长'.repeat(201)), noteRecord('时间', -1)]) {
    const f = fixture({ [favoriteKey]: JSON.stringify([id(1), id(2)]), [noteKey(1)]: raw, [noteKey(2)]: noteRecord('有效') });
    assert.deepEqual(f.store.list(chapter, 6), [{ n: 1, note: '', updatedAt: 0 }, { n: 2, note: '有效', updatedAt: 10 }]);
    assert.equal(f.data.get(noteKey(1)), raw);
    assert.ok(f.operations.every(([operation]) => operation === 'get'));
  }
});

test('存储 getter 或读取失败时仅在本页修改，不盲目覆盖不可读取的旧收藏', () => {
  const denied = createBookmarkStore({ getStorage: () => { throw new Error('denied'); }, now: () => 2 });
  assert.deepEqual(denied.list(chapter, 6), []);
  assert.deepEqual(denied.set(chapter, 6, 1, '临时'), { persisted: false });
  assert.deepEqual(denied.list(chapter, 6), [{ n: 1, note: '临时', updatedAt: 2 }]);
  assert.deepEqual(denied.remove(chapter, 6, 1), { persisted: false });
  assert.deepEqual(denied.list(chapter, 6), []);
  assert.equal(denied.limited, true);
  const f = fixture({ [favoriteKey]: JSON.stringify([id(4)]) });
  f.readDenied = true;
  assert.deepEqual(f.store.set(chapter, 6, 2, '新增'), { persisted: false });
  assert.equal(f.data.get(favoriteKey), JSON.stringify([id(4)]));
  assert.ok(!f.operations.some(([operation]) => operation !== 'get'));
  f.readDenied = false;
  assert.deepEqual(f.store.list(chapter, 6).map((entry) => entry.n), [2, 4]);
  assert.deepEqual(f.store.set(chapter, 6, 2, '重试'), { persisted: true });
  assert.deepEqual(JSON.parse(f.data.get(favoriteKey)), [id(2), id(4)]);
});

test('成员写入失败保留本页结果，重试合并其他标签页的新收藏，成功后不遮挡新持久值', () => {
  const f = fixture({ [favoriteKey]: JSON.stringify([id(1)]) });
  f.writeDeniedKey = favoriteKey;
  assert.deepEqual(f.store.set(chapter, 6, 2, '临时新增'), { persisted: false });
  assert.deepEqual(f.store.list(chapter, 6).map((entry) => entry.n), [1, 2]);
  f.data.set(favoriteKey, JSON.stringify([id(1), id(3)]));
  f.writeDeniedKey = '';
  assert.deepEqual(f.store.set(chapter, 6, 2, '重试'), { persisted: true });
  assert.deepEqual(JSON.parse(f.data.get(favoriteKey)), [id(1), id(2), id(3)]);
  f.data.set(favoriteKey, JSON.stringify([id(4)]));
  assert.deepEqual(f.store.list(chapter, 6), [{ n: 4, note: '', updatedAt: 0 }]);
});

test('部分备注保存失败时显示完整本页结果，成功重试后读取其他标签页的备注', () => {
  const f = fixture();
  f.writeDeniedKey = noteKey(2);
  assert.deepEqual(f.store.set(chapter, 6, 2, '未完全保存'), { persisted: false });
  assert.deepEqual(JSON.parse(f.data.get(favoriteKey)), [id(2)]);
  assert.deepEqual(f.store.list(chapter, 6), [{ n: 2, note: '未完全保存', updatedAt: 25 }]);
  f.writeDeniedKey = '';
  assert.deepEqual(f.store.set(chapter, 6, 2, '已重试'), { persisted: true });
  f.data.set(noteKey(2), noteRecord('其他标签页', 30));
  assert.deepEqual(f.store.list(chapter, 6), [{ n: 2, note: '其他标签页', updatedAt: 30 }]);
});

test('删除失败在本页隐藏旧书签与备注，其他标签页的独立书签仍能显示', () => {
  const f = fixture({ [favoriteKey]: JSON.stringify([id(1)]), [noteKey(1)]: noteRecord('旧备注') });
  f.writeDenied = true;
  f.removeDenied = true;
  assert.deepEqual(f.store.remove(chapter, 6, 1), { persisted: false });
  assert.deepEqual(f.store.list(chapter, 6), []);
  f.data.set(favoriteKey, JSON.stringify([id(1), id(3)]));
  assert.deepEqual(f.store.list(chapter, 6), [{ n: 3, note: '', updatedAt: 0 }]);
  f.writeDenied = false;
  f.removeDenied = false;
  assert.deepEqual(f.store.remove(chapter, 6, 1), { persisted: true });
  assert.equal(f.data.has(noteKey(1)), false);
  assert.deepEqual(JSON.parse(f.data.get(favoriteKey)), [id(3)]);
});

test('操作通知、解绑和阅读页共享实例不引入初始化写入', () => {
  const f = fixture();
  const reader = { ownerDocument: { defaultView: { localStorage: f.storage } } };
  const shared = getReaderBookmarkStore(reader);
  assert.equal(getReaderBookmarkStore(reader), shared);
  assert.deepEqual(f.operations, []);
  const events = [];
  const unsubscribe = shared.subscribe((event) => events.push(event));
  shared.subscribe(() => { throw new Error('失效视图'); });
  assert.throws(() => shared.subscribe(null), TypeError);
  shared.list(chapter, 6);
  assert.deepEqual(events, []);
  shared.replace(chapter, 6, [id(1)]);
  shared.set(chapter, 6, 1, '编辑');
  assert.deepEqual(events, [{ chapterKey: chapter }, { chapterKey: chapter }]);
  unsubscribe();
  shared.remove(chapter, 6, 1);
  assert.equal(events.length, 2);
});

test('备份恢复的合法旧页只在显示时过滤，备注编辑、移除与可见收藏替换均保留旧成员', () => {
  const f = fixture();
  const backup = { format: 'pagehaven-reading-backup', version: 1, createdAt: 1,
    library: [], progress: [], bookmarks: [{ chapterKey: chapter, pages: [2, 99] }],
    notes: [{ chapterKey: chapter, n: 99, note: '旧页备注', updatedAt: 1 }] };
  assert.equal(applyReadingImport(planReadingImport(backup, f.storage), f.storage).ok, true);
  assert.deepEqual(f.store.list(chapter, 3).map(({ n }) => n), [2]);
  f.store.set(chapter, 3, 2, '只编辑当前页');
  assert.deepEqual(JSON.parse(f.data.get(favoriteKey)), [id(2), id(99)]);
  f.store.replace(chapter, 3, [id(1)]);
  assert.deepEqual(JSON.parse(f.data.get(favoriteKey)), [id(1), id(99)]);
  f.store.remove(chapter, 3, 1);
  assert.deepEqual(f.store.list(chapter, 3), []);
  assert.deepEqual(exportReadingBackup(f.storage).backup.bookmarks, [{ chapterKey: chapter, pages: [99] }]);
  assert.equal(JSON.parse(f.data.get(noteKey(99))).note, '旧页备注');
});

test('增强收藏差量与最新持久成员合并，不删除外部新增页也不复活外部删除页', () => {
  const f = fixture({ [favoriteKey]: JSON.stringify([id(2), id(3), id(99)]),
    [noteKey(2)]: noteRecord('明确取消'), [noteKey(3)]: noteRecord('外部新增备注') });
  f.store.updateFavorites(chapter, 6, [id(1), id(2)], [id(1), id(2), id(4)]);
  assert.deepEqual(JSON.parse(f.data.get(favoriteKey)), [id(2), id(3), id(4), id(99)]);
  assert.equal(JSON.parse(f.data.get(noteKey(3))).note, '外部新增备注');
  f.store.updateFavorites(chapter, 6, [id(2), id(3), id(4)], [id(3), id(4)]);
  assert.deepEqual(JSON.parse(f.data.get(favoriteKey)), [id(3), id(4), id(99)]);
  assert.equal(f.data.has(noteKey(2)), false);
  assert.equal(f.data.has(noteKey(3)), true);
  assert.throws(() => f.store.updateFavorites(chapter, 6, null, []), TypeError);
});

test('全局重试能保存已从列表消失的删除，合并外部成员并只通知一次', () => {
  const f = fixture({ [favoriteKey]: JSON.stringify([id(1), id(99)]), [noteKey(1)]: noteRecord('待删除') });
  f.writeDenied = f.removeDenied = true;
  f.store.remove(chapter, 6, 1);
  assert.equal(f.store.hasPending, true);
  assert.deepEqual(f.store.list(chapter, 6), []);
  assert.deepEqual(f.store.retryPending(), { persisted: false });
  f.writeDenied = f.removeDenied = false;
  f.data.set(favoriteKey, JSON.stringify([id(1), id(3), id(99)]));
  const changes = [];
  f.store.subscribe((change) => changes.push(change));
  assert.deepEqual(f.store.retryPending(), { persisted: true });
  assert.equal(f.store.hasPending, false);
  assert.deepEqual(JSON.parse(f.data.get(favoriteKey)), [id(3), id(99)]);
  assert.equal(f.data.has(noteKey(1)), false);
  assert.deepEqual(changes, [{ chapterKey: chapter }]);
  f.store.retryPending();
  assert.equal(changes.length, 1, '没有待保存项时不重新通知');
});

test('重试跨章节的部分备注失败保留原始时间，不重写无关备注', () => {
  const other = 'other/v/c';
  const otherNote = `${NOTE_PREFIX}${other}/p1`;
  const f = fixture({ [favoriteKey]: JSON.stringify([id(1)]), [noteKey(1)]: noteRecord('外部保留') });
  f.writeDenied = true;
  f.store.set(chapter, 6, 2, '本页待保存');
  f.store.set(other, 2, 1, '另一章待保存');
  f.writeDenied = false;
  f.writeDeniedKey = otherNote;
  const changes = [];
  f.store.subscribe((change) => changes.push(change.chapterKey));
  assert.deepEqual(f.store.retryPending(), { persisted: false });
  assert.equal(f.store.hasPending, true);
  assert.deepEqual(new Set(changes), new Set([chapter, other]));
  assert.equal(changes.length, 2);
  assert.deepEqual(JSON.parse(f.data.get(noteKey(2))), { version: 1, note: '本页待保存', updatedAt: 25 });
  assert.equal(JSON.parse(f.data.get(noteKey(1))).note, '外部保留');
  f.writeDeniedKey = '';
  f.store.retryPending();
  assert.equal(f.store.hasPending, false);
  assert.equal(JSON.parse(f.data.get(otherNote)).updatedAt, 25);
});

test('放弃临时修改清除隐藏删除与备注覆盖，仅通知不写存储', () => {
  const f = fixture({ [favoriteKey]: JSON.stringify([id(1), id(2)]), [noteKey(1)]: noteRecord('原始备注') });
  f.writeDenied = f.removeDenied = true;
  f.store.remove(chapter, 6, 1);
  f.store.set(chapter, 6, 2, '临时备注');
  const writes = f.operations.filter(([kind]) => kind !== 'get').length;
  const changes = [];
  f.store.subscribe((change) => changes.push(change));
  f.store.discardPending();
  assert.equal(f.store.hasPending, false);
  assert.deepEqual(changes, [{ chapterKey: chapter }]);
  assert.equal(f.operations.filter(([kind]) => kind !== 'get').length, writes);
  assert.deepEqual(f.store.list(chapter, 6), [{ n: 1, note: '原始备注', updatedAt: 10 }, { n: 2, note: '', updatedAt: 0 }]);
});

test('只取收藏 ID 和当前页备注不读取其他页的备注', () => {
  const f = fixture({ [favoriteKey]: JSON.stringify([id(1), id(2), id(99)]), [noteKey(2)]: noteRecord('当前页') });
  assert.deepEqual(f.store.ids(chapter, 6), [id(1), id(2)]);
  assert.deepEqual(f.operations, [['get', favoriteKey]]);
  f.operations.length = 0;
  assert.deepEqual(f.store.get(chapter, 6, 2), { n: 2, note: '当前页', updatedAt: 10 });
  assert.deepEqual(f.operations, [['get', favoriteKey], ['get', noteKey(2)]]);
  f.operations.length = 0;
  assert.equal(f.store.get(chapter, 6, 3), null);
  assert.deepEqual(f.operations, [['get', favoriteKey]]);
  assert.equal(f.store.get(chapter, 6, 99), null);
  assert.deepEqual(f.store.ids('../v/c', 6), []);
});

test('连续翻页复用整章收藏解析，每次仍读取存储且公开结果不能污染缓存', (t) => {
  const raw = JSON.stringify(Array.from({ length: 1000 }, (_, i) => id(i + 1)));
  const f = fixture({ [favoriteKey]: raw });
  const parse = JSON.parse;
  let parses = 0;
  t.mock.method(JSON, 'parse', (value) => {
    if (value === raw) parses++;
    return parse(value);
  });
  for (let n = 1; n <= 100; n++) assert.equal(f.store.get(chapter, 1000, n)?.n, n);
  assert.equal(parses, 1, '相同收藏字节只解析一次，不随翻页重复整章工作');
  assert.equal(f.operations.filter(([kind, key]) => kind === 'get' && key === favoriteKey).length, 100,
    '缓存不跳过原始存储读取或掩盖跨标签更新');
  const ids = f.store.ids(chapter, 2);
  ids.splice(0, ids.length, id(999));
  const list = f.store.list(chapter, 2);
  list[0].n = 999;
  assert.deepEqual(f.store.ids(chapter, 2), [id(1), id(2)]);
  assert.equal(f.store.get(chapter, 2, 1000), null, '总页数限制继续在读取时生效');
  assert.equal(f.store.get(chapter, 1000, 1000)?.n, 1000);
  assert.equal(parses, 1);
});

test('收藏解析缓存由章节和原字节共同限定，外部更新删除和坏记录立即生效', (t) => {
  const other = 'other/v/c';
  const raw = JSON.stringify([id(1), `${other}/p2`]);
  const f = fixture({ [favoriteKey]: raw, [FAVORITES_PREFIX + other]: raw });
  const parse = JSON.parse;
  let parses = 0;
  t.mock.method(JSON, 'parse', (value) => {
    if (value === raw) parses++;
    return parse(value);
  });
  assert.deepEqual(f.store.ids(chapter, 6), [id(1)]);
  assert.deepEqual(f.store.ids(other, 6), [`${other}/p2`]);
  assert.deepEqual(f.store.ids(chapter, 6), [id(1)]);
  assert.equal(parses, 3, '只保留最近一章，且同字节不能跨章复用成员集合');
  f.data.set(favoriteKey, JSON.stringify([id(3), id('03'), id(99)]));
  assert.deepEqual(f.store.ids(chapter, 6), [id(3)]);
  assert.deepEqual(f.store.ids(chapter, 99), [id(3), id(99)]);
  f.data.delete(favoriteKey);
  assert.deepEqual(f.store.ids(chapter, 6), []);
  f.data.set(favoriteKey, 'bad json');
  assert.deepEqual(f.store.ids(chapter, 6), []);
  f.data.set(favoriteKey, raw);
  assert.deepEqual(f.store.ids(chapter, 6), [id(1)]);
  assert.ok(f.operations.every(([kind]) => kind === 'get'), '缓存读取不清理或改写外部记录');
});

test('已有收藏缓存后读取受限仍报告失败并保留待保存操作，恢复后合并新持久值', () => {
  const f = fixture({ [favoriteKey]: JSON.stringify([id(1)]) });
  assert.deepEqual(f.store.ids(chapter, 6), [id(1)]);
  f.readDenied = true;
  f.data.set(favoriteKey, JSON.stringify([id(2)]));
  assert.deepEqual(f.store.set(chapter, 6, 3, '临时'), { persisted: false });
  assert.equal(f.store.limited, true);
  assert.deepEqual(f.store.ids(chapter, 6), [id(1), id(3)]);
  assert.ok(f.operations.every(([kind]) => kind === 'get'), '已缓存不等于当前可读取，不能盲目写入');
  f.readDenied = false;
  assert.deepEqual(f.store.ids(chapter, 6), [id(2), id(3)]);
  assert.deepEqual(f.store.retryPending(), { persisted: true });
  assert.deepEqual(JSON.parse(f.data.get(favoriteKey)), [id(2), id(3)]);
});

test('待保存成员的添加与删除不污染解析缓存，放弃后还原持久快照', () => {
  const raw = JSON.stringify([id(1), id(2)]);
  const f = fixture({ [favoriteKey]: raw });
  assert.deepEqual(f.store.ids(chapter, 6), [id(1), id(2)]);
  f.writeDenied = true;
  assert.deepEqual(f.store.set(chapter, 6, 3, '临时新增'), { persisted: false });
  assert.deepEqual(f.store.remove(chapter, 6, 1), { persisted: false });
  assert.deepEqual(f.store.ids(chapter, 6), [id(2), id(3)]);
  f.store.discardPending();
  assert.deepEqual(f.store.ids(chapter, 6), [id(1), id(2)]);
  assert.equal(f.data.get(favoriteKey), raw);
});

test('仅备注删除失败时重试拒绝覆盖外部重新收藏的新备注，放弃后重读完整外部记录', () => {
  const f = fixture({ [favoriteKey]: JSON.stringify([id(1), id(99)]), [noteKey(1)]: noteRecord('原备注') });
  f.removeDenied = true;
  assert.deepEqual(f.store.remove(chapter, 6, 1), { persisted: false });
  assert.deepEqual(JSON.parse(f.data.get(favoriteKey)), [id(99)]);
  f.data.set(favoriteKey, JSON.stringify([id(1), id(3), id(99)]));
  f.data.set(noteKey(1), noteRecord('外部重新收藏的新备注', 100));
  f.removeDenied = false;
  const before = new Map(f.data);
  const writes = f.operations.filter(([type]) => type !== 'get').length;
  for (let i = 0; i < 2; i++) {
    assert.deepEqual(f.store.retryPending(), { persisted: false, conflict: true });
    assert.equal(f.store.hasPending, true);
    assert.equal(f.store.hasConflict, true);
    assert.deepEqual(f.data, before);
  }
  f.store.discardPending();
  assert.equal(f.store.hasPending, false);
  assert.equal(f.store.hasConflict, false);
  assert.equal(f.store.get(chapter, 6, 1).note, '外部重新收藏的新备注');
  assert.equal(f.operations.filter(([type]) => type !== 'get').length, writes);
});

test('仅备注保存失败后外部取消该页，重试不创建孤立备注且保留待处理修改', () => {
  const f = fixture();
  f.writeDeniedKey = noteKey(2);
  f.store.set(chapter, 6, 2, '待保存备注');
  assert.deepEqual(JSON.parse(f.data.get(favoriteKey)), [id(2)]);
  f.data.set(favoriteKey, '[]');
  f.writeDeniedKey = '';
  const before = new Map(f.data);
  assert.deepEqual(f.store.retryPending(), { persisted: false, conflict: true });
  assert.deepEqual(f.data, before);
  assert.equal(f.store.hasPending, true);
  assert.equal(f.store.get(chapter, 6, 2).note, '待保存备注', '待处理意图仍在本页，不能误称已经保存');
  f.store.discardPending();
  assert.deepEqual(f.store.list(chapter, 6), []);
  assert.deepEqual(exportReadingBackup(f.storage).counts, { library: 0, progress: 0, bookmarks: 0, notes: 0 });
});

test('成员写入失败时不提前保存或删除备注，重试合并无关外部新增', () => {
  const f = fixture({ [favoriteKey]: JSON.stringify([id(1), id(99)]), [noteKey(1)]: noteRecord('成员未删除前保留') });
  f.writeDeniedKey = favoriteKey;
  f.store.remove(chapter, 6, 1);
  f.store.set(chapter, 6, 2, '成员保存后再写');
  assert.equal(JSON.parse(f.data.get(noteKey(1))).note, '成员未删除前保留');
  assert.equal(f.data.has(noteKey(2)), false);
  f.data.set(favoriteKey, JSON.stringify([id(1), id(3), id(99)]));
  f.writeDeniedKey = '';
  assert.deepEqual(f.store.retryPending(), { persisted: true });
  assert.deepEqual(JSON.parse(f.data.get(favoriteKey)), [id(2), id(3), id(99)]);
  assert.equal(f.data.has(noteKey(1)), false);
  assert.deepEqual(JSON.parse(f.data.get(noteKey(2))), { version: 1, note: '成员保存后再写', updatedAt: 25 });
});

test('同章多个页部分失败时冲突页保留，其他页重试完成且不重复改写已保存数据', () => {
  const f = fixture({ [favoriteKey]: JSON.stringify([id(1), id(2), id(99)]),
    [noteKey(1)]: noteRecord('原一'), [noteKey(2)]: noteRecord('原二') });
  f.removeDenied = true;
  f.store.remove(chapter, 6, 1);
  f.store.remove(chapter, 6, 2);
  f.data.set(favoriteKey, JSON.stringify([id(1), id(99)]));
  f.data.set(noteKey(1), noteRecord('外部一', 100));
  f.removeDenied = false;
  const events = [];
  f.store.subscribe((event) => events.push(event));
  assert.deepEqual(f.store.retryPending(), { persisted: false, conflict: true });
  assert.equal(f.data.has(noteKey(2)), false);
  assert.equal(JSON.parse(f.data.get(noteKey(1))).note, '外部一');
  assert.deepEqual(JSON.parse(f.data.get(favoriteKey)), [id(1), id(99)]);
  assert.deepEqual(events, [{ chapterKey: chapter }]);
  const writes = f.operations.filter(([type]) => type !== 'get').length;
  f.store.retryPending();
  assert.equal(f.operations.filter(([type]) => type !== 'get').length, writes);
  assert.deepEqual(f.store.set(chapter, 6, 3, '独立的新操作'), { persisted: true });
  assert.equal(f.store.hasConflict, true);
  assert.deepEqual(JSON.parse(f.data.get(favoriteKey)), [id(1), id(3), id(99)]);
  assert.equal(JSON.parse(f.data.get(noteKey(1))).note, '外部一');
  f.store.discardPending();
  assert.equal(f.store.get(chapter, 6, 1).note, '外部一');
});

test('明确再次编辑冲突页建立新上下文，旧失败意图不再回放', () => {
  const f = fixture({ [favoriteKey]: JSON.stringify([id(1)]), [noteKey(1)]: noteRecord('原备注') });
  f.removeDenied = true;
  f.store.remove(chapter, 6, 1);
  f.data.set(favoriteKey, JSON.stringify([id(1)]));
  f.data.set(noteKey(1), noteRecord('外部新备注', 100));
  f.removeDenied = false;
  f.store.retryPending();
  assert.equal(f.store.hasConflict, true);
  assert.deepEqual(f.store.set(chapter, 6, 1, '明确重新编辑'), { persisted: true });
  assert.equal(f.store.hasPending, false);
  assert.equal(f.store.hasConflict, false);
  assert.equal(f.store.get(chapter, 6, 1).note, '明确重新编辑');
  assert.deepEqual(f.store.retryPending(), { persisted: true });
});

test('最初读取失败且没有已知快照时，重试不能把未知现存备注当成空值覆盖', () => {
  const f = fixture({ [favoriteKey]: JSON.stringify([id(1)]), [noteKey(1)]: noteRecord('不可读取的原备注') });
  f.readDenied = true;
  f.store.set(chapter, 6, 1, '本页意图');
  f.readDenied = false;
  const before = new Map(f.data);
  assert.deepEqual(f.store.retryPending(), { persisted: false, conflict: true });
  assert.deepEqual(f.data, before);
  f.store.discardPending();
  assert.equal(f.store.get(chapter, 6, 1).note, '不可读取的原备注');
});

test('备注已保存而成员仍失败时，外部取消该页后重试也不回放旧成员意图', () => {
  const f = fixture({ [favoriteKey]: '[]', [noteKey(2)]: noteRecord('已经保存的部分', 25) });
  f.writeDeniedKey = favoriteKey;
  f.store.set(chapter, 6, 2, '已经保存的部分');
  assert.equal(f.store.hasPending, true);
  f.data.delete(noteKey(2));
  f.writeDeniedKey = '';
  const before = new Map(f.data);
  assert.deepEqual(f.store.retryPending(), { persisted: false, conflict: true });
  assert.deepEqual(f.data, before);
});

test('外部已完成完全相同的成员和备注时，重试只解除待保存状态而不重写', () => {
  const f = fixture();
  f.writeDenied = true;
  f.store.set(chapter, 6, 2, '相同结果');
  f.data.set(favoriteKey, JSON.stringify([id(2), id(99)]));
  f.data.set(noteKey(2), noteRecord('相同结果', 25));
  f.writeDenied = false;
  const writes = f.operations.filter(([type]) => type !== 'get').length;
  assert.deepEqual(f.store.retryPending(), { persisted: true });
  assert.equal(f.store.hasPending, false);
  assert.equal(f.store.hasConflict, false);
  assert.equal(f.operations.filter(([type]) => type !== 'get').length, writes);
  assert.deepEqual(JSON.parse(f.data.get(favoriteKey)), [id(2), id(99)]);
});

test('只有收藏成员的增量添加保留同页待保存备注与时间，不借此清除外部冲突', () => {
  const f = fixture();
  f.writeDeniedKey = noteKey(1);
  f.store.set(chapter, 6, 1, '不能被成员增量丢弃的备注');
  assert.deepEqual(f.store.updateFavorites(chapter, 6, [], [id(1)]), { persisted: false });
  assert.equal(f.store.get(chapter, 6, 1).note, '不能被成员增量丢弃的备注');
  assert.equal(f.store.hasPending, true);
  f.data.set(noteKey(1), noteRecord('外部修改', 100));
  f.writeDeniedKey = '';
  const before = new Map(f.data);
  assert.deepEqual(f.store.updateFavorites(chapter, 6, [], [id(1)]), { persisted: false, conflict: true });
  assert.deepEqual(f.data, before);
  assert.equal(f.store.get(chapter, 6, 1).note, '不能被成员增量丢弃的备注');
  f.store.discardPending();
  assert.equal(f.store.get(chapter, 6, 1).note, '外部修改');

  const recoverable = fixture();
  recoverable.writeDeniedKey = noteKey(1);
  recoverable.store.set(chapter, 6, 1, '原时间仍保留');
  recoverable.writeDeniedKey = '';
  assert.deepEqual(recoverable.store.updateFavorites(chapter, 6, [], [id(1)]), { persisted: true });
  assert.deepEqual(JSON.parse(recoverable.data.get(noteKey(1))), { version: 1, note: '原时间仍保留', updatedAt: 25 });
});

test('成员添加可撤销未冲突的失败移除，但不能借反向添加丢弃移除冲突', () => {
  const f = fixture({ [favoriteKey]: JSON.stringify([id(1)]), [noteKey(1)]: noteRecord('未删掉的备注') });
  f.removeDenied = true;
  f.store.remove(chapter, 6, 1);
  f.removeDenied = false;
  assert.deepEqual(f.store.updateFavorites(chapter, 6, [], [id(1)]), { persisted: true });
  assert.equal(f.store.hasPending, false);
  assert.equal(f.store.get(chapter, 6, 1).note, '未删掉的备注');

  f.removeDenied = true;
  f.store.remove(chapter, 6, 1);
  f.data.set(favoriteKey, JSON.stringify([id(1)]));
  f.data.set(noteKey(1), noteRecord('外部重新收藏', 100));
  f.removeDenied = false;
  const before = new Map(f.data);
  assert.deepEqual(f.store.updateFavorites(chapter, 6, [], [id(1)]), { persisted: false, conflict: true });
  assert.deepEqual(f.data, before);
  assert.equal(f.store.hasPending, true);
});
