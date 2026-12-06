// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Pagehaven · 页间 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
// build:rag、check.mjs out/rag 守卫、IVF/OpenAI 适配器与 publish:r2 可选 rag 上传端到端测试。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { chmod, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { assertRagModelMatch, parseRagHeader } from '@gallery/core/rag';
import { loadSiteConfig } from '../lib/config.mjs';
import { loadGallery } from '../lib/data.mjs';
import { buildManifest } from '../lib/manifest.mjs';
import { archiveFileName } from '../lib/publish-plan.mjs';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const FIXTURES = join(ROOT, 'packages', 'core', 'test', 'fixtures', 'data');
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');
const OUT_RAG_SECTION_OK = /── out\/rag[^\n]*──\n(?: [^\n]*\n)*✔ 通过/;
const CREDS = { R2_ACCOUNT_ID: 'acc', R2_ENDPOINT: '', R2_BUCKET: 'comics-media', R2_ACCESS_KEY_ID: 'k', R2_SECRET_ACCESS_KEY: 's' };
const baseConfig = await loadSiteConfig();

function cleanEnv() {
  const env = { ...process.env };
  for (const k of Object.keys(env)) {
    if (/^(R2_|RELEASE_|PUBLISH_|IMAGES_DIR$|DATA_DIR$|DIST_DIR$|OUT_DIR$|BUILD_WORK_DIR$|CONFIG_FILE$|RAG_CACHE_FILE$)/.test(k)) {
      delete env[k];
    }
  }
  return env;
}

function runSync(script, env) {
  const r = spawnSync(process.execPath, [join(ROOT, 'scripts', script)], {
    cwd: ROOT,
    encoding: 'utf8',
    env: { ...cleanEnv(), ...env },
  });
  return { status: r.status, out: (r.stdout || '') + (r.stderr || '') };
}

function runAsync(script, env) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [join(ROOT, 'scripts', script)], {
      cwd: ROOT,
      env: { ...cleanEnv(), ...env },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let out = '';
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => { out += d; });
    child.on('close', (status) => resolve({ status, out }));
  });
}

async function writeConfig(dir, patch = {}) {
  const cfg = structuredClone(baseConfig);
  cfg.features = { ...cfg.features, ...patch.features };
  cfg.rag = {
    ...cfg.rag,
    ...patch.rag,
    embedding: { ...cfg.rag.embedding, ...patch.rag?.embedding },
  };
  const file = join(dir, 'site.config.yaml');
  await writeFile(file, JSON.stringify(cfg, null, 2));
  return { file, config: cfg };
}

async function seedManifest(outDir, config, version) {
  const gallery = await loadGallery({ dataDir: FIXTURES, imagePrefix: config.images.prefix });
  const manifest = buildManifest(gallery, config, { version });
  await mkdir(outDir, { recursive: true });
  await writeFile(join(outDir, 'manifest.json'), JSON.stringify(manifest, null, 2));
  return manifest;
}

async function fakeS3(seed = {}) {
  const objects = new Map(Object.entries(seed).map(([k, v]) => [k, { body: Buffer.from(v), contentType: null, cacheControl: null }]));
  const requests = [];
  const server = createServer((req, res) => {
    const url = new URL(req.url, 'http://localhost');
    const m = url.pathname.match(new RegExp(`^/${CREDS.R2_BUCKET}/(.+)$`));
    const key = m ? decodeURIComponent(m[1]) : null;
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      requests.push(`${req.method} ${key ?? url.pathname}`);
      if (!key) {
        res.writeHead(404);
        res.end();
        return;
      }
      if (req.method === 'PUT') {
        assert.equal(req.headers['if-none-match'], '*');
        if (objects.has(key)) {
          res.writeHead(412);
          res.end('<Error><Code>PreconditionFailed</Code></Error>');
          return;
        }
        objects.set(key, {
          body: Buffer.concat(chunks),
          contentType: req.headers['content-type'] ?? null,
          cacheControl: req.headers['cache-control'] ?? null,
        });
        res.writeHead(200, { etag: '"put"' });
        res.end();
        return;
      }
      if (req.method === 'HEAD' || req.method === 'GET') {
        const o = objects.get(key);
        if (!o) {
          res.writeHead(404);
          res.end();
          return;
        }
        res.writeHead(200, { 'content-length': o.body.length, 'content-type': o.contentType ?? 'application/octet-stream', etag: '"e"' });
        res.end(req.method === 'GET' ? o.body : undefined);
        return;
      }
      res.writeHead(405);
      res.end();
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return {
    objects,
    requests,
    env: { ...CREDS, R2_ENDPOINT: `http://127.0.0.1:${server.address().port}` },
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

test('build:rag：semantic_search=false 时退出 0 并清理陈旧 out/rag 与 manifest.rag', async (t) => {
  const tmp = await mkdtemp(join(tmpdir(), 'gallery-rag-off-'));
  t.after(() => rm(tmp, { recursive: true, force: true }));
  const OUT = join(tmp, 'out');
  const { file: CONFIG_FILE } = await writeConfig(tmp, { features: { rag: true, semantic_search: false } });
  await mkdir(join(OUT, 'rag'), { recursive: true });
  await writeFile(join(OUT, 'rag', 'rag-stale.bin'), 'stale');
  await writeFile(join(OUT, 'manifest.json'), JSON.stringify({ version: '2026-12-06', rag: { key: 'rag/rag-stale.bin' } }));

  const r = runSync('build-rag.mjs', { BUILD_WORK_DIR: tmp, CONFIG_FILE, OUT_DIR: OUT, DATA_DIR: FIXTURES });
  assert.equal(r.status, 0, r.out);
  assert.match(r.out, /features\.semantic_search 关/);
  assert.equal(existsSync(join(OUT, 'rag')), false);
  const manifest = JSON.parse(await readFile(join(OUT, 'manifest.json'), 'utf8'));
  assert.equal(Object.hasOwn(manifest, 'rag'), false);
});

test('build:rag：local-hash 全量构建、增量缓存 100% 命中与 IVF 阈值切换', { timeout: 60_000 }, async (t) => {
  const tmp = await mkdtemp(join(tmpdir(), 'gallery-rag-local-'));
  t.after(() => rm(tmp, { recursive: true, force: true }));
  const OUT = join(tmp, 'out');
  const CACHE = join(tmp, 'rag-cache.json');
  const VERSION = '2026-12-06';
  const { file: CONFIG_FILE, config } = await writeConfig(tmp, {
    features: { rag: true, semantic_search: true },
  });
  await seedManifest(OUT, config, VERSION);
  const env = {
    BUILD_WORK_DIR: tmp,
    CONFIG_FILE,
    DATA_DIR: FIXTURES,
    OUT_DIR: OUT,
    DIST_DIR: join(tmp, 'dist'),
    RELEASE_VERSION: VERSION,
    RAG_CACHE_FILE: CACHE,
  };

  assert.equal(runSync('build-config.mjs', env).status, 0);
  const r1 = runSync('build-rag.mjs', env);
  assert.equal(r1.status, 0, r1.out);
  assert.match(r1.out, /Flat-SQ8/);
  assert.match(r1.out, /缓存复用 0，新计算 [1-9]\d*/);

  const ragName = `rag-${VERSION}.bin`;
  const ragPath = join(OUT, 'rag', ragName);
  const chunksPath = `${ragPath}.chunks.json`;
  assert.deepEqual((await readdir(join(OUT, 'rag'))).sort(), [ragName, `${ragName}.chunks.json`]);
  const bytes = await readFile(ragPath);
  const header = parseRagHeader(bytes);
  assert.equal(header.isIvf, false);
  assert.equal(header.dim, config.rag.embedding.dim);
  assertRagModelMatch(header, { expectedModelId: config.rag.embedding.model_id, expectedDim: config.rag.embedding.dim });
  const manifest = JSON.parse(await readFile(join(OUT, 'manifest.json'), 'utf8'));
  assert.equal(manifest.rag.key, `rag/${ragName}`);
  assert.equal(manifest.rag.sha256, sha256(bytes));
  assert.equal(manifest.rag.chunks, `rag/${ragName}.chunks.json`);
  assert.equal(manifest.rag.chunksSha256, sha256(await readFile(chunksPath)));
  assert.equal(manifest.rag.isIvf, false);
  assert.ok(manifest.rag.chunkCount > 0);

  const chk1 = runSync('check.mjs', env);
  assert.equal(chk1.status, 0, chk1.out);
  assert.match(chk1.out, OUT_RAG_SECTION_OK, chk1.out);

  // 二次运行同输入：命中全部增量缓存
  const r2 = runSync('build-rag.mjs', env);
  assert.equal(r2.status, 0, r2.out);
  assert.match(r2.out, new RegExp(`缓存复用 ${manifest.rag.chunkCount}，新计算 0`));

  // 强制触发 IVF-SQ8（ivf_threshold=1, ivf_clusters=2）
  const { file: ivfConfigFile } = await writeConfig(tmp, {
    features: { rag: true, semantic_search: true },
    rag: { embedding: { ivf_threshold: 1, ivf_clusters: 2, ivf_nprobe: 2 } },
  });
  const ivfEnv = { ...env, CONFIG_FILE: ivfConfigFile };
  assert.equal(runSync('build-config.mjs', ivfEnv).status, 0);
  const r3 = runSync('build-rag.mjs', ivfEnv);
  assert.equal(r3.status, 0, r3.out);
  assert.match(r3.out, /IVF-SQ8 2 簇/);
  const ivfBytes = await readFile(ragPath);
  assert.equal(parseRagHeader(ivfBytes).isIvf, true);
  const chk2 = runSync('check.mjs', ivfEnv);
  assert.equal(chk2.status, 0, chk2.out);
});

test('build:rag：openai-compatible 适配器支持正常编码并拒绝维度不匹配', { timeout: 60_000 }, async (t) => {
  let returnDim = 64;
  const server = createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      assert.equal(req.url, '/v1/embeddings');
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      const inputs = Array.isArray(body.input) ? body.input : [body.input];
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        data: inputs.map((_, index) => {
          const vec = new Array(returnDim).fill(0);
          vec[index % returnDim] = 1;
          return { index, embedding: vec };
        }),
      }));
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const port = server.address().port;

  const tmp = await mkdtemp(join(tmpdir(), 'gallery-rag-openai-'));
  t.after(() => rm(tmp, { recursive: true, force: true }));
  const OUT = join(tmp, 'out');
  const VERSION = '2026-12-06';
  const { file: CONFIG_FILE, config } = await writeConfig(tmp, {
    features: { rag: true, semantic_search: true },
    rag: {
      embedding: {
        provider: 'openai-compatible',
        model_id: 'mock-emb-64',
        dim: 64,
        endpoint: `http://127.0.0.1:${port}/v1/embeddings`,
      },
    },
  });
  await seedManifest(OUT, config, VERSION);
  const env = {
    BUILD_WORK_DIR: tmp,
    CONFIG_FILE,
    DATA_DIR: FIXTURES,
    OUT_DIR: OUT,
    DIST_DIR: join(tmp, 'dist'),
    RELEASE_VERSION: VERSION,
    RAG_CACHE_FILE: join(tmp, 'rag-cache.json'),
  };

  assert.equal(runSync('build-config.mjs', env).status, 0);
  const okRes = await runAsync('build-rag.mjs', env);
  assert.equal(okRes.status, 0, okRes.out);
  const manifest = JSON.parse(await readFile(join(OUT, 'manifest.json'), 'utf8'));
  assert.equal(manifest.rag.provider, 'openai-compatible');
  assert.equal(manifest.rag.dim, 64);

  returnDim = 32;
  const badRes = await runAsync('build-rag.mjs', { ...env, RAG_CACHE_FILE: join(tmp, 'rag-cache-bad.json') });
  assert.equal(badRes.status, 1, badRes.out);
  assert.match(badRes.out, /维度 32 与配置的 64 不符/);
});

test('check.mjs：dist/ 中出现 .bin / .onnx 文件必须失败拦截', async (t) => {
  const tmp = await mkdtemp(join(tmpdir(), 'gallery-rag-dist-'));
  t.after(() => rm(tmp, { recursive: true, force: true }));
  const DIST = join(tmp, 'dist');
  await mkdir(join(DIST, 'assets'), { recursive: true });
  await writeFile(join(DIST, 'index.html'), '<!doctype html><title>ok</title>');
  await writeFile(join(DIST, 'assets', 'model.onnx'), 'binary');
  await writeFile(join(DIST, 'assets', 'rag-test.bin'), 'binary');

  const { file: CONFIG_FILE } = await writeConfig(tmp);
  const env = { BUILD_WORK_DIR: tmp, CONFIG_FILE, DATA_DIR: FIXTURES, DIST_DIR: DIST, OUT_DIR: join(tmp, 'out') };
  assert.equal(runSync('build-config.mjs', env).status, 0);
  const r = runSync('check.mjs', env);
  assert.equal(r.status, 1, r.out);
  assert.match(r.out, /图片与 DB 不进 dist/);
});

test('publish:r2：包含 manifest.rag 时上传 rag 与 rag-chunks 且篡改字节在上传前拒绝', { timeout: 60_000 }, async (t) => {
  const tmp = await mkdtemp(join(tmpdir(), 'gallery-rag-pub-'));
  t.after(() => rm(tmp, { recursive: true, force: true }));
  const OUT = join(tmp, 'out');
  const DIST = join(tmp, 'dist');
  const VERSION = '2026-12-06';
  const { file: CONFIG_FILE, config } = await writeConfig(tmp, {
    features: { rag: true, semantic_search: true },
  });
  const seeded = await seedManifest(OUT, config, VERSION);
  const shim = join(tmp, 'bin');
  await mkdir(shim, { recursive: true });
  if (process.platform !== 'win32') {
    await writeFile(join(shim, 'zstd'), '#!/bin/sh\nexec cat\n');
    await chmod(join(shim, 'zstd'), 0o755);
  }
  await mkdir(DIST, { recursive: true });
  await writeFile(join(DIST, 'index.html'), '<!doctype html><title>ok</title>\n');

  const buildEnv = {
    BUILD_WORK_DIR: tmp,
    CONFIG_FILE,
    DATA_DIR: FIXTURES,
    OUT_DIR: OUT,
    DIST_DIR: DIST,
    RELEASE_VERSION: VERSION,
    RAG_CACHE_FILE: join(tmp, 'rag-cache.json'),
    PATH: `${shim}${delimiter}${process.env.PATH}`,
  };
  assert.equal(runSync('build-config.mjs', buildEnv).status, 0);
  assert.equal(runSync('build-db.mjs', buildEnv).status, 0);
  assert.equal(runSync('build-rag.mjs', buildEnv).status, 0);

  const seedImages = Object.fromEntries(seeded.imageKeys.map((k) => [k, 'img']));
  const s3 = await fakeS3(seedImages);
  t.after(s3.close);

  const pub = await runAsync('publish-r2.mjs', { ...buildEnv, ...s3.env });
  assert.equal(pub.status, 0, pub.out);
  const ragObj = s3.objects.get(`rag/rag-${VERSION}.bin`);
  const ragChunksObj = s3.objects.get(`rag/rag-${VERSION}.bin.chunks.json`);
  assert.ok(ragObj && ragChunksObj);
  assert.equal(ragObj.contentType, 'application/octet-stream');
  assert.equal(ragObj.cacheControl, 'public, max-age=31536000, immutable');
  assert.equal(ragChunksObj.contentType, 'application/octet-stream');
  assert.equal(ragChunksObj.cacheControl, 'public, max-age=31536000, immutable');
  assert.ok(s3.objects.has(`archive/${archiveFileName(VERSION)}`));

  // 单字节损坏（等长）必须在访问存储前拒绝
  const ragPath = join(OUT, 'rag', `rag-${VERSION}.bin`);
  const orig = await readFile(ragPath);
  const tampered = Buffer.from(orig);
  tampered[tampered.length - 1] ^= 0xff;
  await writeFile(ragPath, tampered);
  const reqBefore = s3.requests.length;
  const badPub = await runAsync('publish-r2.mjs', { ...buildEnv, ...s3.env });
  assert.equal(badPub.status, 1, badPub.out);
  assert.match(badPub.out, /发布完整性校验失败/);
  assert.equal(s3.requests.length, reqBefore, '校验失败前不该发任何存储请求');
});
