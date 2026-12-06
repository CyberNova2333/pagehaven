// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Pagehaven · 页间 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { loadGallery } from '../../../scripts/lib/data.mjs';
import {
  buildStoryChunks,
  extractQueryTerms,
  embedLocalHash,
  LOCAL_HASH_MODEL_ID,
  parseVocabTxt,
  WordPieceTokenizer,
  l2Normalize,
  quantizeSQ8,
  dotSQ8,
  kmeansSpherical,
  RAG_MAGIC,
  RAG_HEADER_BYTES,
  encodeRagIndex,
  parseRagHeader,
  decodeRagFlat,
  searchRagFlat,
  parseRagIvfDirectory,
  selectIvfClusters,
  scanIvfClusterBytes,
  decodeRagMetaTable,
  fuseRrf,
} from '../src/rag/index.js';

const FIXTURES = fileURLToPath(new URL('./fixtures/data', import.meta.url));
const DEMO_DATA = fileURLToPath(new URL('../../../scripts/demo/data', import.meta.url));
const fixtureGallery = await loadGallery({ dataDir: FIXTURES });
const demoGallery = await loadGallery({ dataDir: DEMO_DATA });

test('buildStoryChunks：同话滑动窗口不跨话、保留首个气泡锚点与全部页内文本', () => {
  const chunks = buildStoryChunks(fixtureGallery, { windowPages: 2, windowStride: 1, maxChunkChars: 1200 });
  assert.ok(chunks.length >= 3);
  const first = chunks[0];
  assert.equal(first.seriesId, 'zeta');
  assert.equal(first.chapterId, 'zeta/v1/ch1');
  assert.match(first.url, /^\/zeta\/v1\/ch1\/#p\d+b\d+$/);
  assert.match(first.text, /再见/);

  // 确认 sample/vol01/c001 与 c002 各自成块，不跨话拼接
  const c1 = chunks.filter((c) => c.chapterId === 'sample/vol01/c001');
  const c2 = chunks.filter((c) => c.chapterId === 'sample/vol01/c002');
  assert.ok(c1.length >= 1 && c2.length >= 1);
  assert.ok(c1.every((c) => c.endPage <= 3 && !c.text.includes('第二话')));
  assert.ok(c2.every((c) => c.endPage <= 2 && !c.text.includes('第一话')));

  // 空话/纯标点不产出空块，非法窗口参数拒绝
  assert.throws(() => buildStoryChunks(fixtureGallery, { windowPages: 2, windowStride: 3 }), RangeError);
  assert.throws(() => buildStoryChunks(fixtureGallery, { windowPages: 0 }), RangeError);

  // 样张《潮汐手记》两页合并为单窗口，包含灯塔与回港两页文本
  const demoChunks = buildStoryChunks(demoGallery, { windowPages: 2, windowStride: 1 });
  assert.equal(demoChunks.length, 1);
  assert.equal(demoChunks[0].url, '/beacon/v1/signal/#p1b0');
  assert.match(demoChunks[0].text, /灯塔/);
  assert.match(demoChunks[0].text, /回港/);
});

test('extractQueryTerms：去停用词并支持长短查询与繁简归一', () => {
  const terms = extractQueryTerms('请问为什么灯塔在夜晚亮起回港的信号？');
  assert.ok(terms.length > 0 && terms.length <= 16);
  const words = terms.map((t) => t.term);
  assert.ok(words.includes('灯塔'));
  assert.ok(words.includes('回港'));
  assert.ok(!words.includes('请问'));

  const trad = extractQueryTerms('契約與絕望').map((t) => t.term);
  assert.ok(trad.includes('契约'));
  assert.ok(trad.includes('绝望'));
  assert.deepEqual(extractQueryTerms(''), []);
  assert.deepEqual(extractQueryTerms('？'), []);
});

test('embedLocalHash：确定性、同义重叠高分、L2 归一化且抗空串', () => {
  const a1 = embedLocalHash('今晚，灯塔会亮吗？', 128);
  const a2 = embedLocalHash('今晚燈塔會亮嗎', 128);
  const b = embedLocalHash('完全无关的宇宙飞船引擎', 128);
  assert.equal(a1.length, 128);
  assert.deepEqual(a1, a2, '繁简与去标点归一后向量逐字节相等');

  let norm = 0;
  for (const x of a1) norm += x * x;
  assert.ok(Math.abs(norm - 1) < 1e-5);

  let simSame = 0;
  let simDiff = 0;
  for (let i = 0; i < 128; i++) {
    simSame += a1[i] * embedLocalHash('今晚灯塔信号', 128)[i];
    simDiff += a1[i] * b[i];
  }
  assert.ok(simSame > simDiff);
  assert.deepEqual(embedLocalHash('', 64), new Float32Array(64));
  assert.equal(LOCAL_HASH_MODEL_ID, 'pagehaven-char-ngram-v1');
});

test('WordPieceTokenizer：支持中文单字拆分、英文子词与最大长度截断', () => {
  const vocab = parseVocabTxt(['[PAD]', '[UNK]', '[CLS]', '[SEP]', '灯', '塔', 'hello', 'play', '##ing', 'signal'].join('\n'));
  const tok = new WordPieceTokenizer(vocab);
  const out = tok.encode('Hello, 灯塔 playing!', { maxTokens: 16 });
  assert.deepEqual(out.tokens, ['[CLS]', 'hello', '[UNK]', '灯', '塔', 'play', '##ing', '[UNK]', '[SEP]']);
  assert.equal(out.inputIds.length, out.tokens.length);
  assert.equal(out.inputIds[0], BigInt(vocab.get('[CLS]')));
  assert.equal(out.inputIds.at(-1), BigInt(vocab.get('[SEP]')));
  assert.equal(tok.encode('灯塔 playing signal', { maxTokens: 4 }).tokens.length, 4);
});

test('SQ8 量化与球面 k-means：余弦近似精确且确定性可复现', () => {
  const v = l2Normalize(embedLocalHash('看，回港的信号！', 256));
  const { q, scale } = quantizeSQ8(v);
  const approx = dotSQ8(v, q, 0, scale);
  assert.ok(approx > 0.99 && approx <= 1.01, `SQ8 自点积 ${approx}`);

  const vecs = [
    embedLocalHash('灯塔 回港 信号 夜晚 海岸', 128),
    embedLocalHash('灯塔 回港 信号 归途 海岸', 128),
    embedLocalHash('魔法 契约 绝望 诅咒 命运', 128),
    embedLocalHash('魔法 契约 希望 诅咒 故事', 128),
  ];
  const r1 = kmeansSpherical(vecs, 2);
  const r2 = kmeansSpherical(vecs, 2);
  assert.deepEqual(r1.assignments, r2.assignments);
  assert.equal(r1.k, 2);
  assert.equal(r1.assignments[0], r1.assignments[1]);
  assert.equal(r1.assignments[2], r1.assignments[3]);
  assert.notEqual(r1.assignments[0], r1.assignments[2]);
});

test('PHRG v1 编解码：Flat 与 IVF-SQ8 均能准确检索，按簇切片匹配全量结果', () => {
  const chunks = buildStoryChunks(fixtureGallery, { windowPages: 1, windowStride: 1 });
  const vectors = chunks.map((c) => embedLocalHash(c.text, 128));

  // Flat-SQ8
  const flatBytes = encodeRagIndex({ modelId: LOCAL_HASH_MODEL_ID, dim: 128, chunks, vectors, ivfThreshold: 100 });
  assert.equal(String.fromCharCode(...flatBytes.subarray(0, 4)), RAG_MAGIC);
  const flatHeader = parseRagHeader(flatBytes);
  assert.equal(flatHeader.isIvf, false);
  const flatDecoded = decodeRagFlat(flatBytes, { expectedModelId: LOCAL_HASH_MODEL_ID, expectedDim: 128 });
  const qVec = embedLocalHash('漫画作者的契约', 128);
  const flatHits = searchRagFlat(flatDecoded, qVec, { topK: 5 });
  assert.equal(flatHits[0].chapterId, 'sample/vol01/c001');

  // 作品与防剧透过滤
  assert.equal(searchRagFlat(flatDecoded, qVec, { topK: 5, seriesId: 'zeta' })[0].seriesId, 'zeta');
  assert.deepEqual(searchRagFlat(flatDecoded, qVec, { topK: 5, allowedChapters: new Set(['zeta/v1/ch1']) }).map((h) => h.chapterId), ['zeta/v1/ch1']);

  // 模型指纹不匹配拒绝
  assert.throws(() => decodeRagFlat(flatBytes, { expectedModelId: 'other-model', expectedDim: 128 }), /模型指纹/);
  assert.throws(() => decodeRagFlat(flatBytes, { expectedModelId: LOCAL_HASH_MODEL_ID, expectedDim: 256 }), /维度/);

  // IVF-SQ8（低阈值强制触发）
  const ivfBytes = encodeRagIndex({ modelId: LOCAL_HASH_MODEL_ID, dim: 128, chunks, vectors, ivfThreshold: 2, ivfClusters: 2 });
  const ivfHeader = parseRagHeader(ivfBytes.subarray(0, RAG_HEADER_BYTES), { totalBytes: ivfBytes.byteLength });
  assert.equal(ivfHeader.isIvf, true);
  assert.equal(ivfHeader.clusterCount, 2);
  const dirBytes = ivfBytes.subarray(ivfHeader.centroidsOffset, ivfHeader.clusterIndexOffset + ivfHeader.clusterIndexBytes);
  const dir = parseRagIvfDirectory(dirBytes, ivfHeader);
  const meta = decodeRagMetaTable(ivfBytes.subarray(ivfHeader.metaTableOffset, ivfHeader.metaTableOffset + ivfHeader.metaTableBytes));
  const probed = selectIvfClusters(dir.centroids, ivfHeader.clusterCount, 128, qVec, 2);
  const scanned = [];
  for (const cid of probed) {
    const c = dir.clusters[cid];
    const start = ivfHeader.vectorsOffset + c.offset;
    const len = c.count * (8 + 128);
    scanned.push(...scanIvfClusterBytes(ivfBytes.subarray(start, start + len), c.count, 128, qVec));
  }
  scanned.sort((a, b) => b.score - a.score);
  assert.equal(meta[scanned[0].chunkIdx].chapterId, 'sample/vol01/c001');

  // 空语料边界
  const emptyBytes = encodeRagIndex({ modelId: LOCAL_HASH_MODEL_ID, dim: 64, chunks: [], vectors: [] });
  assert.deepEqual(searchRagFlat(decodeRagFlat(emptyBytes), embedLocalHash('test', 64)), []);
});

test('fuseRrf：按同话重叠窗口去重合并，保留双路排名与来源标签', () => {
  const merged = fuseRrf({
    lexical: [
      { id: 'a/b/c#p1-2', chapterId: 'a/b/c', startPage: 1, endPage: 2, firstBoxPageN: 1, firstBoxI: 2, url: '/a/b/c/#p1b2', text: '词法原文', score: 10 },
      { id: 'x/y/z#p1-2', chapterId: 'x/y/z', startPage: 1, endPage: 2, firstBoxPageN: 1, firstBoxI: 0, url: '/x/y/z/#p1b0', text: '仅词法', score: 5 },
    ],
    vector: [
      { id: 'a/b/c#p2-3', chapterId: 'a/b/c', startPage: 2, endPage: 3, firstBoxPageN: 2, firstBoxI: 0, url: '/a/b/c/#p2b0', text: '', score: 0.85 },
      { id: 'm/n/o#p4-5', chapterId: 'm/n/o', startPage: 4, endPage: 5, firstBoxPageN: 4, firstBoxI: 1, url: '/m/n/o/#p4b1', text: '仅向量', score: 0.9 },
    ],
    limit: 5,
  });
  assert.equal(merged.length, 3);
  assert.equal(merged[0].chapterId, 'a/b/c');
  assert.equal(merged[0].source, 'hybrid');
  assert.equal(merged[0].text, '词法原文');
  assert.ok(merged[0].lexicalRank === 1 && merged[0].vectorRank === 1);
  assert.ok(merged.some((r) => r.chapterId === 'x/y/z' && r.source === 'lexical'));
  assert.ok(merged.some((r) => r.chapterId === 'm/n/o' && r.source === 'vector'));
});
