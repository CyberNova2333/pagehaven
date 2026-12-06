#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Pagehaven · 页间 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
// build:rag —— data/meta + data/text → out/rag/rag-<version>.bin（PHRG v1）+ .chunks.json
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { join, relative, sep } from 'node:path';
import { computeChunkManifest, sha256Hex } from '@gallery/core/db/chunks';
import { buildStoryChunks, decodeRagFlat, encodeRagIndex, parseRagHeader } from '@gallery/core/rag';
import { loadSiteConfig } from './lib/config.mjs';
import { loadGallery } from './lib/data.mjs';
import { galleryFingerprint, MANIFEST_FILE, readManifest, resolveVersion } from './lib/manifest.mjs';
import { DATA_DIR, OUT_DIR, OUT_RAG_DIR, ROOT } from './lib/paths.mjs';
import { createBuildEmbedder, embedChunksWithCache } from './lib/rag-embed.mjs';
import { fail, note, ok, step } from './lib/log.mjs';

const show = (p) => (p.startsWith(ROOT + sep) ? relative(ROOT, p).split(sep).join('/') : p);

step('build:rag');
const t0 = performance.now();
try {
  const config = await loadSiteConfig();
  const manifestPath = join(OUT_DIR, MANIFEST_FILE);
  const manifest = await readManifest(OUT_DIR);

  if (!config.features.semantic_search) {
    await rm(OUT_RAG_DIR, { recursive: true, force: true });
    if (manifest && Object.hasOwn(manifest, 'rag')) {
      delete manifest.rag;
      await writeFile(manifestPath, JSON.stringify(manifest, null, 2) + '\n');
    }
    ok('features.semantic_search 关：跳过构建语义向量索引');
    process.exit(0);
  }

  const version = resolveVersion();
  if (manifest && manifest.version !== version) {
    throw new Error(
      `${show(manifestPath)} 的版本是 ${JSON.stringify(manifest.version)}，本次 build:rag 的版本是 ${version}：先重跑 pnpm run build:manifest`,
    );
  }

  const gallery = await loadGallery({ dataDir: DATA_DIR, imagePrefix: config.images.prefix });
  if (manifest?.sourceSha256 && manifest.sourceSha256 !== galleryFingerprint(gallery)) {
    throw new Error('输入数据与 manifest 不一致，请重新运行 build:manifest');
  }

  const chunks = buildStoryChunks(gallery, {
    windowPages: config.rag.window_pages,
    windowStride: config.rag.window_stride,
    maxChunkChars: config.rag.max_chunk_chars,
  });
  note(`剧情滑窗切块：${chunks.length} 段（window=${config.rag.window_pages}, stride=${config.rag.window_stride}）`);

  const embedder = await createBuildEmbedder(config.rag);
  const cachePath = process.env.RAG_CACHE_FILE || join(OUT_DIR, 'rag-cache.json');
  const { vectors, cacheHits, computedCount } = await embedChunksWithCache(chunks, {
    embedder,
    modelId: embedder.modelId,
    dim: embedder.dim,
    cachePath,
  });
  note(`向量编码（${embedder.provider} / ${embedder.modelId} / ${embedder.dim}d）：缓存复用 ${cacheHits}，新计算 ${computedCount}`);

  const bytes = encodeRagIndex({
    modelId: embedder.modelId,
    dim: embedder.dim,
    chunks,
    vectors,
    ivfThreshold: config.rag.embedding.ivf_threshold,
    ivfClusters: config.rag.embedding.ivf_clusters,
  });
  const header = parseRagHeader(bytes);
  decodeRagFlat(bytes, { expectedModelId: embedder.modelId, expectedDim: embedder.dim });

  const chunksManifest = await computeChunkManifest(bytes, config.db.chunk_size);
  const ragName = `rag-${version}.bin`;
  const chunksName = `${ragName}.chunks.json`;

  await rm(OUT_RAG_DIR, { recursive: true, force: true });
  await mkdir(OUT_RAG_DIR, { recursive: true });
  const ragPath = join(OUT_RAG_DIR, ragName);
  const chunksPath = join(OUT_RAG_DIR, chunksName);
  const chunksBytes = new TextEncoder().encode(JSON.stringify(chunksManifest, null, 2) + '\n');
  await writeFile(ragPath, bytes);
  await writeFile(chunksPath, chunksBytes);

  ok(`${show(ragPath)}：${bytes.length} 字节（${header.isIvf ? `IVF-SQ8 ${header.clusterCount} 簇` : 'Flat-SQ8'}），头部复验通过`);
  ok(`${show(chunksPath)}：${chunksManifest.chunks.length} 块 × ${config.db.chunk_size}，整份 sha256 ${chunksManifest.sha256.slice(0, 12)}…`);

  if (manifest) {
    manifest.rag = {
      version,
      key: config.rag.prefix + ragName,
      size: bytes.length,
      sha256: chunksManifest.sha256,
      chunkSize: config.db.chunk_size,
      chunks: config.rag.prefix + chunksName,
      chunksSha256: await sha256Hex(chunksBytes),
      modelId: embedder.modelId,
      dim: embedder.dim,
      provider: embedder.provider,
      isIvf: header.isIvf,
      chunkCount: chunks.length,
      nprobe: config.rag.embedding.ivf_nprobe,
    };
    await writeFile(manifestPath, JSON.stringify(manifest, null, 2) + '\n');
    ok(`${show(manifestPath)}：rag 字段指向 ${manifest.rag.key}`);
  } else {
    note(`${show(manifestPath)} 不存在（build:manifest 尚未跑），跳过 rag 字段更新`);
  }
  ok(`build:rag 完成，共 ${Math.round(performance.now() - t0)} ms`);
} catch (e) {
  fail(e.message);
  if (!e.issues) console.error(e.stack);
  process.exit(1);
}
