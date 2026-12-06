// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Pagehaven · 页间 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';
import { buildGallery, buildGalleryDb, openGalleryDb, computeChunkManifest, sha256Hex, parseSeriesMeta, parseChapterAnnotation } from '@gallery/core';
import { buildStoryChunks, embedLocalHash, encodeRagIndex, LOCAL_HASH_MODEL_ID } from '@gallery/core/rag';
import { loadGallery } from '../../../scripts/lib/data.mjs';
import {
  BYOK_STORAGE_KEY,
  buildSpoilerAllowlist,
  readOrderedChapterKeysBySeries,
  retrieveStoryWindows,
  buildRagPrompt,
  validateByokEndpoint,
  loadByokSettings,
  saveByokSettings,
  clearByokSettings,
  streamByokAnswer,
  renderCitedAnswer,
  loadRagIndex,
  createQueryEmbedder,
  embedViaEdge,
  streamEdgeAnswer,
  queryRag,
} from '../src/rag/index.js';

const FIXTURES = fileURLToPath(new URL('../../core/test/fixtures/data', import.meta.url));
const DEMO_DATA = fileURLToPath(new URL('../../../scripts/demo/data', import.meta.url));
const fixtureGallery = await loadGallery({ dataDir: FIXTURES });
const demoGallery = await loadGallery({ dataDir: DEMO_DATA });
const FIXTURE_DB_BYTES = await buildGalleryDb(fixtureGallery, { pageSize: 4096 });
const DEMO_DB_BYTES = await buildGalleryDb(demoGallery, { pageSize: 4096 });

function memoryStorage() {
  const data = new Map();
  return {
    get length() { return data.size; },
    key(i) { return [...data.keys()][i] ?? null; },
    getItem(k) { return data.has(k) ? data.get(k) : null; },
    setItem(k, v) { data.set(String(k), String(v)); },
    removeItem(k) { data.delete(String(k)); },
  };
}

test('防剧透白名单：同作品按进度放行当前话及此前章节，未读作品拦截', async () => {
  const db = await openGalleryDb(FIXTURE_DB_BYTES);
  try {
    const ordered = readOrderedChapterKeysBySeries(db);
    assert.deepEqual(ordered.get('sample'), ['sample/vol01/c001', 'sample/vol01/c002', 'sample/vol02/c003']);
    assert.deepEqual(ordered.get('zeta'), ['zeta/v1/ch1']);

    const storage = memoryStorage();
    assert.equal(buildSpoilerAllowlist(storage, ordered).allowlist.size, 0);

    storage.setItem('gallery:progress:sample/vol01/c002', JSON.stringify({ url: '/sample/vol01/c002/', n: 1, ts: 1 }));
    storage.setItem('gallery:progress:bad/key', '{broken');
    storage.setItem('gallery:progress:zeta/v1/ch1', JSON.stringify({ url: '/wrong-url/', n: 1, ts: 1 }));

    const result = buildSpoilerAllowlist(storage, ordered);
    assert.equal(result.readSeriesCount, 1);
    assert.equal(result.storageError, false);
    assert.deepEqual([...result.allowlist], ['sample/vol01/c001', 'sample/vol01/c002']);

    // 限制在已读集合时，zeta/v1/ch1 中的「再见」被拦截并统计 filteredSpoilerCount
    const blocked = retrieveStoryWindows(db, '再见', { allowedChapters: result.allowlist });
    assert.equal(blocked.chunks.length, 0);
    assert.equal(blocked.filteredSpoilerCount, 1);

    const allowed = retrieveStoryWindows(db, '绝望', { allowedChapters: result.allowlist });
    assert.equal(allowed.chunks.length, 1);
    assert.equal(allowed.chunks[0].chapterId, 'sample/vol01/c002');
  } finally {
    db.close();
  }
});

test('retrieveStoryWindows：自然语言问句可命中《潮汐手记》并拼装跨页滑窗与提问包', async () => {
  const db = await openGalleryDb(DEMO_DB_BYTES);
  try {
    const out = retrieveStoryWindows(db, '请问灯塔和回港的信号在哪一页提到？', { limit: 4, windowRadius: 1 });
    assert.ok(out.terms.includes('灯塔'));
    assert.ok(out.terms.includes('回港'));
    assert.equal(out.chunks.length, 1);
    assert.equal(out.chunks[0].chapterId, 'beacon/v1/signal');
    assert.equal(out.chunks[0].startPage, 1);
    assert.equal(out.chunks[0].endPage, 2);
    assert.match(out.chunks[0].url, /^\/beacon\/v1\/signal\/#p[12]b0$/);
    assert.match(out.chunks[0].text, /灯塔/);
    assert.match(out.chunks[0].text, /回港/);

    const prompt = buildRagPrompt('灯塔信号代表什么？', out.chunks);
    assert.equal(prompt.citations.length, 1);
    assert.match(prompt.copyText, /\[1\]/);
    assert.match(prompt.copyText, /灯塔信号代表什么/);
    assert.equal(prompt.messages.length, 2);
  } finally {
    db.close();
  }
});

test('BYOK 存储隔离、端点校验、SSE 流式问答与防 XSS 引用渲染', async (t) => {
  assert.equal(validateByokEndpoint('https://api.openai.com/v1'), 'https://api.openai.com/v1/chat/completions');
  assert.equal(validateByokEndpoint('http://127.0.0.1:11434/v1'), 'http://127.0.0.1:11434/v1/chat/completions');
  assert.throws(() => validateByokEndpoint('http://remote.example.org/v1'), /HTTPS/);
  assert.throws(() => validateByokEndpoint('https://u:p@api.openai.com/v1'), /用户名或密码/);

  const session = memoryStorage();
  const local = memoryStorage();
  saveByokSettings({ endpoint: 'https://api.example/v1', apiKey: 'sk-test-1', model: 'm1', remember: false }, { sessionStorage: session, localStorage: local });
  assert.equal(session.getItem(BYOK_STORAGE_KEY) !== null, true);
  assert.equal(local.getItem(BYOK_STORAGE_KEY), null);
  assert.equal(loadByokSettings({ sessionStorage: session, localStorage: local }).apiKey, 'sk-test-1');

  saveByokSettings({ endpoint: 'https://api.example/v1', apiKey: 'sk-test-2', model: 'm2', remember: true }, { sessionStorage: session, localStorage: local });
  assert.equal(session.getItem(BYOK_STORAGE_KEY), null);
  assert.equal(local.getItem(BYOK_STORAGE_KEY) !== null, true);
  clearByokSettings({ sessionStorage: session, localStorage: local });
  assert.equal(local.getItem(BYOK_STORAGE_KEY), null);

  // 本地假 SSE 服务端
  const server = createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Access-Control-Allow-Origin': '*' });
    res.write('data: {"choices":[{"delta":{"content":"第一页提到灯塔[1]"}}]}\n\n');
    res.write('data: {"choices":[{"delta":{"content":"，无越界链接[99]<script>bad()</script>"}}]}\n\n');
    res.write('data: [DONE]\n\n');
    res.end();
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));

  const deltas = [];
  const full = await streamByokAnswer({
    endpoint: `http://127.0.0.1:${server.address().port}/v1`,
    model: 'demo-model',
    messages: [{ role: 'user', content: 'hi' }],
    onDelta: (_d, txt) => deltas.push(txt),
  });
  assert.equal(full, '第一页提到灯塔[1]，无越界链接[99]<script>bad()</script>');
  assert.equal(deltas.length, 2);

  // 伪造最小 DOM 测试 renderCitedAnswer 绝不使用 innerHTML，且仅渲染有效编号链接
  const nodes = [];
  const fakeDoc = {
    createTextNode: (t) => ({ nodeType: 3, textContent: t }),
    createElement: (tag) => ({ tagName: tag.toUpperCase(), href: '', className: '', textContent: '', title: '' }),
  };
  const container = {
    ownerDocument: fakeDoc,
    get firstChild() { return nodes[0] ?? null; },
    removeChild(n) { nodes.splice(nodes.indexOf(n), 1); },
    appendChild(n) { nodes.push(n); },
  };
  renderCitedAnswer(container, full, [{ index: 1, url: '/beacon/v1/signal/#p1b0', seriesTitle: '潮汐手记' }], fakeDoc);
  const links = nodes.filter((n) => n.tagName === 'A');
  assert.equal(links.length, 1);
  assert.equal(links[0].href, '/beacon/v1/signal/#p1b0');
  assert.equal(links[0].textContent, '[1]');
  const plainText = nodes.filter((n) => n.nodeType === 3).map((n) => n.textContent).join('');
  assert.ok(plainText.includes('[99]<script>bad()</script>'));
  assert.equal(nodes.some((n) => n.tagName === 'SCRIPT'), false);
});

test('loadRagIndex：支持 Flat 整库校验与 IVF-SQ8 经 Range 按簇读取（含不支持 Range 时退化）', async (t) => {
  const chunks = buildStoryChunks(fixtureGallery, { windowPages: 1, windowStride: 1 });
  const vectors = chunks.map((c) => embedLocalHash(c.text, 64));

  // 1) Flat-SQ8
  const flatBytes = encodeRagIndex({ modelId: LOCAL_HASH_MODEL_ID, dim: 64, chunks, vectors, ivfThreshold: 100 });
  const flatMeta = {
    version: 't1',
    key: 'rag/rag-t1.bin',
    size: flatBytes.byteLength,
    sha256: await sha256Hex(flatBytes),
    modelId: LOCAL_HASH_MODEL_ID,
    dim: 64,
    isIvf: false,
    chunkCount: chunks.length,
  };
  const flatLoaded = await loadRagIndex({
    config: { images: { hosts: ['img.example.org'] }, rag: { prefix: 'rag/', release: flatMeta, embedding: { provider: 'local-hash', model_id: LOCAL_HASH_MODEL_ID, dim: 64 } } },
    fetchImpl: async () => new Response(flatBytes),
  });
  assert.equal(flatLoaded.mode, 'flat');
  assert.equal((await flatLoaded.search(embedLocalHash('漫画作者', 64), { topK: 3 }))[0].chapterId, 'sample/vol01/c001');

  // 2) IVF-SQ8 走真实 HTTP 206 Range（验证并未拉取整文件，只按 64KiB/切片读取）
  const ivfBytes = encodeRagIndex({ modelId: LOCAL_HASH_MODEL_ID, dim: 64, chunks, vectors, ivfThreshold: 2, ivfClusters: 2 });
  const ivfChunks = await computeChunkManifest(ivfBytes, 65536);
  const ivfChunksBytes = new TextEncoder().encode(JSON.stringify(ivfChunks));
  const ivfMeta = {
    version: 't2',
    key: 'rag/rag-t2.bin',
    size: ivfBytes.byteLength,
    sha256: ivfChunks.sha256,
    chunkSize: 65536,
    chunks: 'rag/rag-t2.bin.chunks.json',
    chunksSha256: await sha256Hex(ivfChunksBytes),
    modelId: LOCAL_HASH_MODEL_ID,
    dim: 64,
    isIvf: true,
    chunkCount: chunks.length,
  };

  let rangeCalls = 0;
  const server = createServer((req, res) => {
    if (req.url === `/${ivfMeta.chunks}`) {
      res.writeHead(200, { 'Content-Type': 'application/octet-stream' });
      res.end(ivfChunksBytes);
      return;
    }
    if (req.url === `/${ivfMeta.key}`) {
      if (req.method === 'HEAD') {
        res.writeHead(200, { 'Accept-Ranges': 'bytes', 'Content-Length': ivfBytes.byteLength });
        res.end();
        return;
      }
      const m = /^bytes=(\d+)-(\d+)$/.exec(req.headers.range || '');
      if (m) {
        rangeCalls += 1;
        const start = Number(m[1]);
        const end = Math.min(ivfBytes.byteLength - 1, Number(m[2]));
        const slice = ivfBytes.subarray(start, end + 1);
        res.writeHead(206, {
          'Accept-Ranges': 'bytes',
          'Content-Range': `bytes ${start}-${end}/${ivfBytes.byteLength}`,
          'Content-Length': slice.length,
        });
        res.end(slice);
        return;
      }
    }
    res.writeHead(404).end();
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));

  const ivfConfig = {
    images: { hosts: [`http://127.0.0.1:${server.address().port}`] },
    rag: { prefix: 'rag/', release: ivfMeta, embedding: { provider: 'local-hash', model_id: LOCAL_HASH_MODEL_ID, dim: 64, ivf_nprobe: 2 } },
  };
  const ivfLoaded = await loadRagIndex({ config: ivfConfig });
  assert.equal(ivfLoaded.mode, 'ivf-range');
  const ivfHits = await ivfLoaded.search(embedLocalHash('漫画作者', 64), { topK: 3 });
  assert.ok(rangeCalls >= 1);
  assert.equal(ivfHits[0].chapterId, 'sample/vol01/c001');
});

test('createQueryEmbedder（onnx-cdn SHA-256 校验）与 queryRag 混合检索及失败退化', async () => {
  const db = await openGalleryDb(DEMO_DB_BYTES);
  try {
    const chunks = buildStoryChunks(demoGallery, { windowPages: 2, windowStride: 1 });
    const vectors = chunks.map((c) => embedLocalHash(c.text, 64));
    const ragBytes = encodeRagIndex({ modelId: LOCAL_HASH_MODEL_ID, dim: 64, chunks, vectors, ivfThreshold: 100 });
    const ragMeta = {
      version: 'demo',
      key: 'rag/rag-demo.bin',
      size: ragBytes.byteLength,
      sha256: await sha256Hex(ragBytes),
      modelId: LOCAL_HASH_MODEL_ID,
      dim: 64,
      isIvf: false,
      chunkCount: chunks.length,
    };
    const ragIndex = await loadRagIndex({
      config: { images: { hosts: ['img.example.org'] }, rag: { prefix: 'rag/', release: ragMeta, embedding: { provider: 'local-hash', model_id: LOCAL_HASH_MODEL_ID, dim: 64 } } },
      fetchImpl: async () => new Response(ragBytes),
    });

    const hybrid = await queryRag({
      db,
      ragIndex,
      embedQuery: async (q) => embedLocalHash(q, 64),
      query: '灯塔回港',
      limit: 4,
    });
    assert.equal(hybrid.mode, 'hybrid');
    assert.equal(hybrid.chunks[0].source, 'hybrid');
    assert.equal(hybrid.chunks[0].chapterId, 'beacon/v1/signal');

    // 语义向量抛错时优雅降级到 P0 词法检索
    const degraded = await queryRag({
      db,
      ragIndex,
      embedQuery: async () => { throw new Error('模型暂不可用'); },
      query: '灯塔',
      limit: 4,
    });
    assert.equal(degraded.mode, 'lexical');
    assert.match(degraded.vectorNotice, /模型暂不可用/);
    assert.equal(degraded.chunks.length, 1);

    // 验证 onnx-cdn 资源 SHA-256 校验拦截篡改文件，并通过模拟 ORT 推理
    const vocabBytes = new TextEncoder().encode('[PAD]\n[UNK]\n[CLS]\n[SEP]\n灯\n塔\n');
    const dummy = (s) => new TextEncoder().encode(s);
    const assets = {
      runtimeJs: 'rag/ort.mjs', runtimeJsSha256: await sha256Hex(dummy('js')),
      runtimeWasm: 'rag/ort.wasm', runtimeWasmSha256: await sha256Hex(dummy('wasm')),
      modelOnnx: 'rag/model.onnx', modelOnnxSha256: await sha256Hex(dummy('onnx')),
      vocabTxt: 'rag/vocab.txt', vocabTxtSha256: await sha256Hex(vocabBytes),
      pooling: 'mean',
      maxTokens: 64,
    };
    await assert.rejects(
      createQueryEmbedder({
        config: { images: { hosts: ['img.example.org'] }, rag: { embedding: { provider: 'onnx-cdn', cdn_assets: assets } } },
        ragMeta: { dim: 4, modelId: 'bge-test' },
        fetchImpl: async () => new Response(dummy('corrupted')),
        cachesImpl: undefined,
      }),
      /摘要.*不符/,
    );

    const embedder = await createQueryEmbedder({
      config: { images: { hosts: ['img.example.org'] }, rag: { embedding: { provider: 'onnx-cdn', cdn_assets: assets } } },
      ragMeta: { dim: 4, modelId: 'bge-test' },
      fetchImpl: async (url) => {
        if (url.endsWith('ort.mjs')) return new Response(dummy('js'));
        if (url.endsWith('ort.wasm')) return new Response(dummy('wasm'));
        if (url.endsWith('model.onnx')) return new Response(dummy('onnx'));
        return new Response(vocabBytes);
      },
      cachesImpl: undefined,
      importRuntime: async () => ({
        env: { wasm: {} },
        Tensor: class { constructor(type, data, dims) { this.type = type; this.data = data; this.dims = dims; } },
        InferenceSession: {
          async create() {
            return {
              inputNames: ['input_ids', 'attention_mask', 'token_type_ids'],
              async run(feeds) {
                const seqLen = feeds.input_ids.dims[1];
                const data = new Float32Array(seqLen * 4).fill(1);
                return { last_hidden_state: { data, dims: [1, seqLen, 4] } };
              },
            };
          },
        },
      }),
    });
    const outVec = await embedder('灯塔');
    assert.equal(outVec.length, 4);
    assert.ok(Math.abs(outVec[0] - 0.5) < 1e-5);
  } finally {
    db.close();
  }
});

test('无台词画面标注：词法检索、混合 RRF 与 BYOK 安全引用支持 #p<n> 页级直达锚点', async () => {
  const silentMeta = parseSeriesMeta({
    id: 'harbor',
    title: '无声港湾',
    issues: [
      {
        id: 'v1',
        number: 1,
        title: '上篇',
        chapters: [
          {
            id: 'ep1',
            number: 1,
            title: '第一话 静止时刻',
            pages: [
              { n: 1, img: '0123456789ab', w: 800, h: 1200 },
              { n: 2, img: '123456789abc', w: 800, h: 1200 },
            ],
          },
        ],
      },
    ],
  });
  const ann = parseChapterAnnotation({
    chapter: 'harbor/v1/ep1',
    reviewed: true,
    pages: [
      { n: 2, summary: '角色默默焚毁信封看着灰烬飘向海面', setting: '石堤角落', mood: '寂静' },
    ],
  });
  const gallery = buildGallery([silentMeta], new Map(), {
    annotationsByKey: new Map([[ann.chapter, ann]]),
  });
  const dbBytes = await buildGalleryDb(gallery, { pageSize: 4096 });
  const db = await openGalleryDb(dbBytes);
  try {
    const lexical = retrieveStoryWindows(db, '焚毁信封', { limit: 4 });
    assert.equal(lexical.chunks.length, 1);
    assert.equal(lexical.chunks[0].url, '/harbor/v1/ep1/#p2');
    assert.equal(lexical.chunks[0].firstBoxI, null);
    assert.equal(lexical.chunks[0].annotationRefs.length, 1);

    const chunks = buildStoryChunks(gallery, { windowPages: 2, windowStride: 1 });
    const vectors = chunks.map((c) => embedLocalHash(c.text, 64));
    const ragBytes = encodeRagIndex({ modelId: LOCAL_HASH_MODEL_ID, dim: 64, chunks, vectors, ivfThreshold: 100 });
    const ragMeta = {
      version: 'silent',
      key: 'rag/rag-silent.bin',
      size: ragBytes.byteLength,
      sha256: await sha256Hex(ragBytes),
      modelId: LOCAL_HASH_MODEL_ID,
      dim: 64,
      isIvf: false,
      chunkCount: chunks.length,
    };
    const ragIndex = await loadRagIndex({
      config: { images: { hosts: ['img.example.org'] }, rag: { prefix: 'rag/', release: ragMeta, embedding: { provider: 'local-hash', model_id: LOCAL_HASH_MODEL_ID, dim: 64 } } },
      fetchImpl: async () => new Response(ragBytes),
    });
    const hybrid = await queryRag({
      db,
      ragIndex,
      embedQuery: async (q) => embedLocalHash(q, 64),
      query: '焚毁信封 石堤',
      limit: 4,
    });
    assert.equal(hybrid.mode, 'hybrid');
    assert.equal(hybrid.chunks[0].url, '/harbor/v1/ep1/#p2');

    // renderCitedAnswer 接受 #p2 并继续拦截非法链接
    const createdLinks = [];
    const fakeDoc = {
      createTextNode: (text) => ({ nodeType: 3, textContent: text }),
      createElement: () => ({ href: '', className: '', textContent: '', title: '' }),
    };
    const box = {
      firstChild: null,
      appendChild(child) {
        if (child.href) createdLinks.push(child);
      },
    };
    const prompt = buildRagPrompt('烧掉信件的场景在哪一页？', hybrid.chunks);
    assert.equal(prompt.citations[0].url, '/harbor/v1/ep1/#p2');
    renderCitedAnswer(box, '主角在石堤角落焚毁信封[1]，无效链接[2]。', [
      ...prompt.citations,
      { index: 2, url: 'javascript:alert(1)' },
    ], fakeDoc);
    assert.equal(createdLinks.length, 1);
    assert.equal(createdLinks[0].href, '/harbor/v1/ep1/#p2');
  } finally {
    db.close();
  }
});

test('Phase 3 边缘加速器：优先走 Workers AI，边缘 503 后会话内自动锁定退回本地向量与问答', async () => {
  let edgeCalls = 0;
  let edgeAvailable = true;
  const mockFetch = async (url, init) => {
    const pathname = new URL(url, 'https://example.org').pathname;
    if (pathname === '/api/rag/embed') {
      edgeCalls += 1;
      if (!edgeAvailable) return new Response(JSON.stringify({ error: 'edge_ai_unavailable' }), { status: 503 });
      const body = JSON.parse(init.body);
      assert.equal(body.text, '信号');
      const vec = new Array(64).fill(0);
      vec[0] = 3;
      vec[1] = 4;
      return new Response(JSON.stringify({ embedding: vec }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    if (pathname === '/api/rag/answer') {
      const enc = new TextEncoder();
      return new Response(new ReadableStream({
        start(ctrl) {
          ctrl.enqueue(enc.encode('data: {"response":"由[1]"}\n\n'));
          ctrl.enqueue(enc.encode('data: {"response":"确认归航。"}\n\n'));
          ctrl.enqueue(enc.encode('data: [DONE]\n\n'));
          ctrl.close();
        },
      }), { status: 200, headers: { 'Content-Type': 'text/event-stream' } });
    }
    return new Response('Not Found', { status: 404 });
  };

  const directVec = await embedViaEdge({ apiPath: '/api/rag', text: '信号', expectedDim: 64, fetchImpl: mockFetch });
  assert.ok(Math.abs(directVec[0] - 0.6) < 1e-5);
  assert.ok(Math.abs(directVec[1] - 0.8) < 1e-5);

  const embedder = await createQueryEmbedder({
    config: {
      features: { rag_function: true },
      rag: { function_api_path: '/api/rag', embedding: { provider: 'local-hash', model_id: LOCAL_HASH_MODEL_ID, dim: 64 } },
    },
    ragMeta: { provider: 'local-hash', modelId: LOCAL_HASH_MODEL_ID, dim: 64 },
    fetchImpl: mockFetch,
  });

  // 第一次走边缘（edgeCalls: 1 -> 2）
  const vEdge = await embedder('信号');
  assert.ok(Math.abs(vEdge[0] - 0.6) < 1e-5);
  // 边缘报错 503 后，本次及后续调用均直接退回 local-hash（edgeCalls 只会再 +1 锁定）
  edgeAvailable = false;
  const fallback1 = await embedder('灯塔');
  const callsAfterLock = edgeCalls;
  const fallback2 = await embedder('灯塔');
  assert.equal(edgeCalls, callsAfterLock);
  assert.deepEqual(fallback1, fallback2);
  assert.deepEqual(fallback1, embedLocalHash('灯塔', 64));

  const deltas = [];
  const answer = await streamEdgeAnswer({
    apiPath: '/api/rag',
    question: '信号说了什么',
    chunks: [{ text: 'p2: 看，回港的信号！' }],
    fetchImpl: mockFetch,
    onDelta(d) { deltas.push(d); },
  });
  assert.equal(answer, '由[1]确认归航。');
  assert.deepEqual(deltas, ['由[1]', '确认归航。']);
});
