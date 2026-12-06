// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Pagehaven · 页间 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { createServer } from 'node:http';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ingestAnnotations, parseAnnotationArgs, requireAnnotationChapters, validateReviewedAnnotation } from '../lib/annotations.mjs';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const image = Buffer.from('RIFF\x08\x00\x00\x00WEBPfakeann');
const hash = createHash('sha256').update(image).digest('hex').slice(0, 12);
const chapterKey = 'sample/v/c';
const config = { images: { prefix: 'img/', hosts: ['images.example.invalid'] } };

async function setupWorkspace(t, { withExistingAnnotation = false } = {}) {
  const root = await mkdtemp(join(tmpdir(), 'gallery-ann-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const dataDir = join(root, 'data');
  const outDir = join(root, 'out');
  const imagesDir = join(root, 'images');
  await mkdir(join(dataDir, 'meta'), { recursive: true });
  await mkdir(join(imagesDir, 'img', 'sample', 'v', 'c'), { recursive: true });
  await writeFile(
    join(dataDir, 'meta', 'sample.yaml'),
    JSON.stringify({
      id: 'sample',
      title: '测试无声漫画',
      issues: [{
        id: 'v',
        number: 1,
        title: '第一卷',
        chapters: [{
          id: 'c',
          number: 1,
          title: '测试话',
          pages: [
            { n: 1, img: hash, w: 120, h: 160 },
            { n: 2, img: hash, w: 120, h: 160 },
          ],
        }],
      }],
    }),
  );
  await writeFile(join(imagesDir, 'img', 'sample', 'v', 'c', `1-${hash}.webp`), image);
  await writeFile(join(imagesDir, 'img', 'sample', 'v', 'c', `2-${hash}.webp`), image);

  const formalPath = join(dataDir, 'annotations', 'sample', 'v', 'c.json');
  if (withExistingAnnotation) {
    await mkdir(dirname(formalPath), { recursive: true });
    await writeFile(formalPath, JSON.stringify({
      chapter: chapterKey,
      reviewed: true,
      pages: [
        { n: 1, summary: '第1页既有标注' },
        { n: 2, summary: '' },
      ],
    }));
  }
  return { root, dataDir, outDir, imagesDir, formalPath };
}

test('ingest:annotations 参数校验与显式 CHAPTERS 门禁', () => {
  assert.throws(() => requireAnnotationChapters(''), /必须显式/);
  assert.throws(() => requireAnnotationChapters('../v/c'), /无效/);
  assert.deepEqual(requireAnnotationChapters('sample/v/c, sample/v/c'), [chapterKey]);

  assert.deepEqual(parseAnnotationArgs(['--', '--with-images']), {
    acceptReviewed: false,
    withImages: true,
    useVlm: false,
    help: false,
  });
  assert.throws(() => parseAnnotationArgs(['--accept-reviewed', '--vlm']), /只能单独使用/);
  assert.throws(() => parseAnnotationArgs(['--unknown']));
});

test('离线空白模板草稿：写出 JSON (reviewed=false) + 自包含 HTML，绝不触碰 data/annotations', async (t) => {
  const ws = await setupWorkspace(t);
  const res = await ingestAnnotations({
    dataDir: ws.dataDir,
    outDir: ws.outDir,
    chapters: [chapterKey],
    config,
  });
  assert.deepEqual(res.drafts, [chapterKey]);
  assert.deepEqual(res.errors, []);
  assert.equal(existsSync(ws.formalPath), false);

  const draftJsonPath = join(ws.outDir, 'annotations-review', 'sample', 'v', 'c.json');
  const draftHtmlPath = join(ws.outDir, 'annotations-review', 'sample', 'v', 'c.html');
  const draft = JSON.parse(await readFile(draftJsonPath, 'utf8'));
  assert.equal(draft.reviewed, false);
  assert.equal(draft.pages.length, 2);
  const html = await readFile(draftHtmlPath, 'utf8');
  assert.match(html, /画面标注待校对/);
  assert.equal(html.includes('<script'), false);

  // 重复执行保留已有草稿并不覆盖
  const second = await ingestAnnotations({
    dataDir: ws.dataDir,
    outDir: ws.outDir,
    chapters: [chapterKey],
    config,
  });
  assert.equal(second.warnings.length, 1);
  assert.equal(second.drafts.length, 0);
});

test('--vlm 预填草稿：校对本地 WebP 摘要、调用 OpenAI-Compatible Vision 并仅输出待校对稿', async (t) => {
  const ws = await setupWorkspace(t);
  const seen = [];
  const server = createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      seen.push({ auth: req.headers.authorization, body: JSON.parse(Buffer.concat(chunks).toString('utf8')) });
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        choices: [{
          message: {
            content: '```json\n{"summary":"雨中人物举伞走向码头","characters":["林"],"setting":"雨夜码头","mood":"惆怅","tags":["暴雨"],"notes":""}\n```',
          },
        }],
      }));
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));

  const res = await ingestAnnotations({
    dataDir: ws.dataDir,
    outDir: ws.outDir,
    chapters: [chapterKey],
    config,
    useVlm: true,
    imagesDir: ws.imagesDir,
    vlm: {
      endpoint: `http://127.0.0.1:${server.address().port}/v1`,
      model: 'mock-vlm',
      apiKey: 'vlm-secret',
    },
  });
  assert.deepEqual(res.drafts, [chapterKey]);
  assert.equal(seen.length, 2);
  assert.equal(seen[0].auth, 'Bearer vlm-secret');
  assert.equal(existsSync(ws.formalPath), false);

  const draft = JSON.parse(await readFile(join(ws.outDir, 'annotations-review', 'sample', 'v', 'c.json'), 'utf8'));
  assert.equal(draft.reviewed, false);
  assert.equal(draft.source, 'vlm-draft');
  assert.equal(draft.pages[0].summary, '雨中人物举伞走向码头');
  assert.ok(existsSync(join(ws.outDir, 'annotations-review', 'sample', 'v', 'c.images', '1.webp')));
  const html = await readFile(join(ws.outDir, 'annotations-review', 'sample', 'v', 'c.html'), 'utf8');
  assert.match(html, /c\.images\/1\.webp/);
});

test('--accept-reviewed 门禁：拒绝未校对或残缺页码，验收通过后写入 data/annotations 并被 data/check 认可', async (t) => {
  const ws = await setupWorkspace(t);
  const rawDir = join(ws.dataDir, 'raw', 'annotations', 'sample', 'v');
  await mkdir(rawDir, { recursive: true });
  const rawPath = join(rawDir, 'c.json');

  await writeFile(rawPath, JSON.stringify({
    chapter: chapterKey,
    reviewed: false,
    pages: [
      { n: 1, summary: '草稿未改状态' },
      { n: 2, summary: '' },
    ],
  }));
  const rejectedUnreviewed = await ingestAnnotations({
    dataDir: ws.dataDir,
    outDir: ws.outDir,
    chapters: [chapterKey],
    config,
    acceptReviewed: true,
  });
  assert.equal(rejectedUnreviewed.errors.length, 1);
  assert.match(rejectedUnreviewed.errors[0], /reviewed 必须为 true/);
  assert.equal(existsSync(ws.formalPath), false);

  assert.throws(
    () => validateReviewedAnnotation(
      { chapter: chapterKey, reviewed: true, pages: [{ n: 1, summary: '漏第 2 页' }] },
      { key: chapterKey, pages: [{ n: 1 }, { n: 2 }] },
    ),
    /页码必须与元数据完全一致/,
  );

  await writeFile(rawPath, JSON.stringify({
    chapter: chapterKey,
    reviewed: true,
    source: 'manual',
    pages: [
      { n: 1, summary: '清晨薄雾中的石堤与渔船', characters: ['阿海'], setting: '旧渔港', mood: '安宁', tags: ['无台词开场'] },
      { n: 2, summary: '' },
    ],
  }));
  const accepted = await ingestAnnotations({
    dataDir: ws.dataDir,
    outDir: ws.outDir,
    chapters: [chapterKey],
    config,
    acceptReviewed: true,
  });
  assert.deepEqual(accepted.accepted, [chapterKey]);
  assert.deepEqual(accepted.errors, []);
  assert.equal(existsSync(ws.formalPath), true);

  // 已有正式标注时再次运行自动跳过
  const skipped = await ingestAnnotations({
    dataDir: ws.dataDir,
    outDir: ws.outDir,
    chapters: [chapterKey],
    config,
  });
  assert.deepEqual(skipped.skipped, [chapterKey]);

  // check-data.mjs 对含 reviewed:true 标注的数据应通过，对 reviewed:false 正式文件应拒绝
  const okCheck = spawnSync(process.execPath, [join(ROOT, 'scripts', 'check-data.mjs')], {
    cwd: ROOT,
    encoding: 'utf8',
    env: { ...process.env, DATA_DIR: ws.dataDir },
  });
  assert.equal(okCheck.status, 0, okCheck.stdout + okCheck.stderr);

  await writeFile(ws.formalPath, JSON.stringify({
    chapter: chapterKey,
    reviewed: false,
    pages: [{ n: 1, summary: '非法潜入' }, { n: 2, summary: '' }],
  }));
  const badCheck = spawnSync(process.execPath, [join(ROOT, 'scripts', 'check-data.mjs')], {
    cwd: ROOT,
    encoding: 'utf8',
    env: { ...process.env, DATA_DIR: ws.dataDir },
  });
  assert.equal(badCheck.status, 1);
  assert.match(badCheck.stdout + badCheck.stderr, /reviewed/);
});
