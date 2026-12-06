// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Pagehaven · 页间 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildGallery,
  buildGalleryDb,
  openGalleryDb,
  tableCounts,
  parseSeriesMeta,
  parseChapterAnnotation,
  formatPageAnnotation,
  hasAnnotationContent,
} from '../src/index.js';
import { buildStoryChunks } from '../src/rag/index.js';

const seriesMeta = parseSeriesMeta({
  id: 'silent-tale',
  title: '无声之海',
  issues: [
    {
      id: 'v1',
      number: 1,
      title: '第一卷',
      chapters: [
        {
          id: 'c001',
          number: 1,
          title: '第一话 雾港',
          pages: [
            { n: 1, img: '0123456789ab', w: 800, h: 1200 },
            { n: 2, img: '123456789abc', w: 800, h: 1200 },
          ],
        },
      ],
    },
  ],
});

test('ChapterAnnotationSchema 与 formatPageAnnotation：严格校验结构并折叠可检索中文', () => {
  const ann = parseChapterAnnotation({
    chapter: 'silent-tale/v1/c001',
    reviewed: true,
    source: 'human-edit',
    pages: [
      {
        n: 2,
        summary: '灯塔熄灭后码头上空海鸥盘旋',
        characters: ['小满', '老船长'],
        setting: '清晨旧码头',
        mood: '沉静',
        tags: ['无台词分镜', '日出'],
        notes: '第 2 页无对话气泡',
      },
    ],
  });
  assert.equal(hasAnnotationContent(ann.pages[0]), true);
  assert.equal(hasAnnotationContent({ n: 1, summary: '  ', characters: [], setting: '', mood: '', tags: [], notes: '' }), false);
  const formatted = formatPageAnnotation(ann.pages[0]);
  assert.match(formatted, /灯塔熄灭后码头上空海鸥盘旋/);
  assert.match(formatted, /人物：小满、老船长/);
  assert.match(formatted, /场景：清晨旧码头/);
  assert.match(formatted, /氛围：沉静/);
  assert.match(formatted, /标签：无台词分镜、日出/);
  assert.match(formatted, /补充：第 2 页无对话气泡/);

  assert.throws(
    () => parseChapterAnnotation({ chapter: 'bad', pages: [] }),
    /data\/annotations不合法/,
  );
  assert.throws(
    () => parseChapterAnnotation({
      chapter: 'silent-tale/v1/c001',
      pages: [
        { n: 1, summary: 'a' },
        { n: 1, summary: 'b' },
      ],
    }),
    /页码 n 重复/,
  );
});

test('buildGallery：挂载已校对标注并拒绝 reviewed=false、页码越界与孤儿标注', () => {
  const validAnn = parseChapterAnnotation({
    chapter: 'silent-tale/v1/c001',
    reviewed: true,
    pages: [
      { n: 1, summary: '' },
      { n: 2, summary: '少女站在长堤尽头凝望海面' },
    ],
  });
  const gallery = buildGallery([seriesMeta], new Map(), {
    annotationsByKey: new Map([[validAnn.chapter, validAnn]]),
  });
  assert.deepEqual(gallery.totals, { series: 1, issues: 1, chapters: 1, pages: 2, boxes: 0 });
  assert.equal(Object.hasOwn(gallery.chapters[0].pages[0], 'annotation'), false);
  assert.equal(gallery.chapters[0].pages[1].annotation.summary, '少女站在长堤尽头凝望海面');

  const unreviewed = parseChapterAnnotation({
    chapter: 'silent-tale/v1/c001',
    reviewed: false,
    pages: [{ n: 1, summary: '草稿' }],
  });
  assert.throws(
    () => buildGallery([seriesMeta], new Map(), { annotationsByKey: new Map([[unreviewed.chapter, unreviewed]]) }),
    /尚未完成人工校对/,
  );

  const overflow = parseChapterAnnotation({
    chapter: 'silent-tale/v1/c001',
    reviewed: true,
    pages: [{ n: 3, summary: '不存在的第 3 页' }],
  });
  assert.throws(
    () => buildGallery([seriesMeta], new Map(), { annotationsByKey: new Map([[overflow.chapter, overflow]]) }),
    /第 3 页/,
  );

  const orphan = parseChapterAnnotation({
    chapter: 'silent-tale/v1/missing',
    reviewed: true,
    pages: [{ n: 1, summary: 'x' }],
  });
  assert.throws(
    () => buildGallery([seriesMeta], new Map(), { annotationsByKey: new Map([[orphan.chapter, orphan]]) }),
    /没有对应的话/,
  );
});

test('buildGalleryDb 与 buildStoryChunks：无标注保持旧表结构，有标注入库并产出 #p<n> 无气泡锚点', async () => {
  const plainGallery = buildGallery([seriesMeta]);
  const plainBytes = await buildGalleryDb(plainGallery, { pageSize: 4096 });
  const plainDb = await openGalleryDb(plainBytes);
  try {
    assert.deepEqual(tableCounts(plainDb), { series: 1, issues: 1, chapters: 1, pages: 2, lines: 0 });
    assert.equal(plainDb.selectValue("SELECT count(*) FROM sqlite_master WHERE name = 'annotations'"), 0);
  } finally {
    plainDb.close();
  }
  assert.equal(buildStoryChunks(plainGallery).length, 0);

  const ann = parseChapterAnnotation({
    chapter: 'silent-tale/v1/c001',
    reviewed: true,
    pages: [
      { n: 2, summary: '暴雨倾盆时主角折断钥匙丢进礁石缝隙', mood: '决绝' },
    ],
  });
  const annGallery = buildGallery([seriesMeta], new Map(), {
    annotationsByKey: new Map([[ann.chapter, ann]]),
  });
  const annBytes = await buildGalleryDb(annGallery, { pageSize: 4096 });
  const annDb = await openGalleryDb(annBytes);
  try {
    assert.deepEqual(tableCounts(annDb), { series: 1, issues: 1, chapters: 1, pages: 2, lines: 0 });
    assert.equal(annDb.selectValue('SELECT count(*) FROM annotations'), 1);
    assert.equal(annDb.selectValue("SELECT count(*) FROM annotations_fts WHERE annotations_fts MATCH '\"礁石缝隙\"'"), 1);
  } finally {
    annDb.close();
  }

  const chunks = buildStoryChunks(annGallery, { windowPages: 1, windowStride: 1 });
  assert.equal(chunks.length, 1);
  assert.equal(chunks[0].url, '/silent-tale/v1/c001/#p2');
  assert.equal(chunks[0].firstBoxPageN, 2);
  assert.equal(chunks[0].firstBoxI, null);
  assert.match(chunks[0].text, /p2 \[画面\]: 暴雨倾盆时主角折断钥匙丢进礁石缝隙；氛围：决绝/);
});
