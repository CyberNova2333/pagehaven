// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Pagehaven · 页间 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadReaderSettings, saveReaderSettings, isReaderMode, isReaderFit } from '../src/lib/reader/settings.js';

const url = '/sample/v/c/';
const progress = { url, n: 2, longOffset: 5280 };
const defaults = { mode: 'single', dir: 'ltr', fit: 'screen', brightness: 100 };
function load(options = {}) {
  return loadReaderSettings({
    resumeInLongMode: false, location: { search: '?resume', hash: '#p2' },
    total: 6, chapterUrl: url, readSavedProgress: () => progress,
    read: () => '{}', ...options,
  });
}

test('阅读偏好：显式模式优先，不因长图续读或历史标记而改写', () => {
  const saved = { mode: 'double', dir: 'rtl', fit: 'width', brightness: 68 };
  const result = load({
    resumeInLongMode: true, read: () => JSON.stringify(saved),
    readSavedProgress: () => assert.fail('显式模式时不读取续读记录'),
  });
  assert.deepEqual(result, { settings: saved, resumeInLongMode: true });
  assert.equal(isReaderMode('long'), true);
  assert.equal(isReaderMode('unknown'), false);
  assert.equal(isReaderFit('width'), true);
  assert.equal(isReaderFit('unknown'), false);
});

test('阅读偏好：无显式模式且精确匹配长图续读时只在本次访问用长条模式', () => {
  assert.deepEqual(load(), { settings: { ...defaults, mode: 'long' }, resumeInLongMode: true });
  assert.deepEqual(load({ resumeInLongMode: true, location: { search: '', hash: '#p2' } }),
    { settings: { ...defaults, mode: 'long' }, resumeInLongMode: true });
  for (const location of [
    { search: '', hash: '#p2' }, { search: '?resume', hash: '#p2b0' },
    { search: '?resume', hash: '#p7' }, { search: '?resume', hash: '#p1' },
  ]) assert.deepEqual(load({ location }), { settings: defaults, resumeInLongMode: false });
  for (const record of [null, { ...progress, url: '/other/' }, { ...progress, longOffset: 0 },
    { ...progress, longOffset: 10000 }, { ...progress, longOffset: 1.5 }]) {
    assert.deepEqual(load({ readSavedProgress: () => record }), { settings: defaults, resumeInLongMode: false });
  }
});

test('阅读偏好：损坏/不可用的存储降级，保存不修改输入', () => {
  for (const read of [() => '{broken', () => 'null', () => { throw Error('storage denied'); }]) {
    assert.deepEqual(load({ read }), { settings: defaults, resumeInLongMode: false });
  }
  const settings = { ...defaults, mode: 'long', fit: 'width' };
  let written;
  saveReaderSettings(settings, (value) => { written = value; });
  assert.deepEqual(JSON.parse(written), settings);
  assert.doesNotThrow(() => saveReaderSettings(settings, () => { throw Error('quota'); }));
});
