// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Pagehaven · 页间 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
// P1 向量索引加载：Flat 模式走受控整份下载 + SHA-256，IVF 模式优先经 @gallery/core/chunkfetch 按 64 KiB Range 校验拉取。
import { CHUNK_MANIFEST_VERSION, ChunkedFile, SourceSet, normalizeChunkManifest, sha256Hex } from '@gallery/core';
import { isSafeObjectKey, isSafeObjectPrefix } from '@gallery/core/object-path';
import {
  RAG_HEADER_BYTES,
  assertRagModelMatch,
  decodeRagFlat,
  decodeRagMetaTable,
  parseRagHeader,
  parseRagIvfDirectory,
  scanIvfClusterBytes,
  searchRagFlat,
  selectIvfClusters,
} from '@gallery/core/rag';
import { FETCH_TIMEOUT_MS, firstHost, readBoundedResponse } from '../whole.js';

export const DEFAULT_RAG_WHOLE_MAX_BYTES = 20 * 1024 * 1024;
const DEFAULT_RAG_CHUNKS_MANIFEST_MAX_BYTES = 16 * 1024 * 1024;

function normalizeHost(host) {
  if (host === '/') return '';
  return host.includes('://') ? host : `https://${host}`;
}

function validateRagReleaseMeta(meta, prefix, maxBytes, { allowLargeWithChunks = true } = {}) {
  if (!meta || typeof meta !== 'object' || Array.isArray(meta)) throw new Error('尚未构建语义向量索引');
  if (!isSafeObjectKey(meta.key) || !meta.key.startsWith(prefix) || !meta.key.endsWith('.bin')) {
    throw new Error('rag.key 必须是 rag 前缀下的相对 .bin 对象路径');
  }
  if (!Number.isSafeInteger(meta.size) || meta.size < RAG_HEADER_BYTES) {
    throw new Error('rag.size 必须是有效的字节长度');
  }
  if (typeof meta.sha256 !== 'string' || !/^[a-fA-F0-9]{64}$/.test(meta.sha256)) {
    throw new Error('rag.sha256 必须是 64 位十六进制摘要');
  }
  if (meta.chunks !== undefined && meta.chunks !== null) {
    if (!isSafeObjectKey(meta.chunks) || !meta.chunks.startsWith(prefix) || !meta.chunks.endsWith('.chunks.json')) {
      throw new Error('rag.chunks 必须是 rag 前缀下的相对 .chunks.json 对象路径');
    }
  }
  if (meta.chunksSha256 !== undefined && (typeof meta.chunksSha256 !== 'string' || !/^[a-f0-9]{64}$/.test(meta.chunksSha256))) {
    throw new Error('rag.chunksSha256 必须是 64 位小写 SHA-256 摘要');
  }
  const hasChunks = Boolean(meta.chunks && meta.chunksSha256);
  if (meta.size > maxBytes && !(allowLargeWithChunks && hasChunks && meta.isIvf)) {
    throw new Error(`语义索引 ${meta.size} 字节超过整份下载上限 ${maxBytes} 字节`);
  }
  return { ...meta, sha256: meta.sha256.toLowerCase() };
}

async function fetchRagChunksManifest({ hosts, meta, fetchImpl, signal }) {
  const res = await firstHost(hosts, async (host) => {
    const raw = await readBoundedResponse(fetchImpl, `${host}/${meta.chunks}`, {
      maxBytes: DEFAULT_RAG_CHUNKS_MANIFEST_MAX_BYTES,
      signal,
      overflowLabel: '向量分块清单上限',
    });
    if (await sha256Hex(raw) !== meta.chunksSha256) throw new Error('向量分块清单 SHA-256 与构建清单不符');
    const json = JSON.parse(new TextDecoder().decode(raw));
    if (json.version !== CHUNK_MANIFEST_VERSION) throw new Error('不支持的向量分块清单版本');
    const parsed = normalizeChunkManifest(json);
    if (parsed.totalBytes !== meta.size || parsed.sha256 !== meta.sha256) {
      throw new Error('向量分块清单的长度或摘要与发布清单不符');
    }
    return parsed;
  }, signal);
  return res.value;
}

async function loadWholeRag({ hosts, meta, maxBytes, expectedModelId, expectedDim, fetchImpl, signal }) {
  if (meta.size > maxBytes) throw new Error(`语义索引 ${meta.size} 字节超过整份下载上限 ${maxBytes} 字节`);
  const fetched = await firstHost(hosts, async (host) => {
    const bytes = await readBoundedResponse(fetchImpl, `${host}/${meta.key}`, {
      maxBytes,
      exactLength: meta.size,
      signal,
      overflowLabel: '语义索引下载上限',
    });
    const actual = await sha256Hex(bytes);
    if (actual !== meta.sha256) throw new Error(`语义索引 sha256 ${actual.slice(0, 12)}… 与清单不符`);
    return bytes;
  }, signal);

  const decoded = decodeRagFlat(fetched.value, { expectedModelId, expectedDim });
  const defaultProbe = meta.nprobe ?? 8;
  return {
    mode: 'flat',
    meta,
    host: fetched.host,
    async search(queryVec, { topK = 20, seriesId = '', allowedChapters = null, nprobe = defaultProbe } = {}) {
      return searchRagFlat(decoded, queryVec, { topK, seriesId, allowedChapters, nprobe });
    },
  };
}

/**
 * 加载固定版本发布的 PHRG v1 向量索引。
 * @param {{ config: object, fetchImpl?: typeof fetch, signal?: AbortSignal }} opts
 */
export async function loadRagIndex({ config, fetchImpl = fetch, signal } = {}) {
  signal?.throwIfAborted();
  const hosts = (config?.images?.hosts ?? []).map(normalizeHost);
  if (!hosts.length) throw new Error('site.config.yaml 没有配置 images.hosts');
  const ragCfg = config?.rag ?? {};
  const prefix = ragCfg.prefix ?? 'rag/';
  if (!isSafeObjectPrefix(prefix)) throw new Error('rag.prefix 必须是安全对象前缀');
  const maxBytes = ragCfg.whole_download_max_bytes ?? DEFAULT_RAG_WHOLE_MAX_BYTES;
  const meta = validateRagReleaseMeta(ragCfg.release, prefix, maxBytes);

  const expectedModelId = ragCfg.embedding?.model_id ?? meta.modelId;
  const expectedDim = ragCfg.embedding?.dim ?? meta.dim;
  const defaultNprobe = ragCfg.embedding?.ivf_nprobe ?? 8;

  const fallbackWhole = () => loadWholeRag({ hosts, meta, maxBytes, expectedModelId, expectedDim, fetchImpl, signal });
  if (!meta.isIvf || !meta.chunks || !meta.chunksSha256) {
    return fallbackWhole();
  }

  const chunkManifest = await fetchRagChunksManifest({ hosts, meta, fetchImpl, signal });
  const sources = new SourceSet(hosts.map((host, i) => ({ id: String(i), url: `${host}/${meta.key}` })));
  const chunked = new ChunkedFile({ sources, manifest: chunkManifest, fetch: fetchImpl, timeoutMs: FETCH_TIMEOUT_MS });
  const probe = await chunked.probeAll({ signal, verifyRange: true });
  if (probe.needsWhole) return fallbackWhole();

  const headerBytes = await chunked.read(0, RAG_HEADER_BYTES, { signal });
  const header = parseRagHeader(headerBytes, { totalBytes: meta.size });
  assertRagModelMatch(header, { expectedModelId, expectedDim });
  if (!header.isIvf) return fallbackWhole();

  const dirLen = header.centroidsBytes + header.clusterIndexBytes;
  const dirBytes = await chunked.read(header.centroidsOffset, dirLen, { signal });
  const directory = parseRagIvfDirectory(dirBytes, header, { relativeTo: header.centroidsOffset });
  let cachedMeta = null;

  async function ensureMeta(reqSignal) {
    if (!cachedMeta) {
      const metaRaw = await chunked.read(header.metaTableOffset, header.metaTableBytes, { signal: reqSignal });
      cachedMeta = decodeRagMetaTable(metaRaw);
    }
    return cachedMeta;
  }

  return {
    mode: 'ivf-range',
    meta,
    async search(queryVec, { topK = 20, seriesId = '', allowedChapters = null, nprobe = defaultNprobe, signal: qSignal } = {}) {
      if (header.chunkCount === 0) return [];
      const effSignal = qSignal ?? signal;
      const selected = selectIvfClusters(directory.centroids, header.clusterCount, header.dim, queryVec, nprobe);
      const recordBytes = 8 + header.dim;
      const nonEmpty = selected.map((id) => directory.clusters[id]).filter((c) => c.count > 0);
      if (!nonEmpty.length) return [];

      try {
        const [metaRows, ...clusterSlices] = await Promise.all([
          ensureMeta(effSignal),
          ...nonEmpty.map((c) => chunked.read(header.vectorsOffset + c.offset, c.count * recordBytes, { signal: effSignal })),
        ]);
        const hits = [];
        for (let i = 0; i < nonEmpty.length; i++) {
          const scored = scanIvfClusterBytes(clusterSlices[i], nonEmpty[i].count, header.dim, queryVec);
          for (const { chunkIdx, score } of scored) {
            const item = metaRows[chunkIdx];
            if (!item) continue;
            if (seriesId && item.seriesId !== seriesId) continue;
            if (allowedChapters && !allowedChapters.has(item.chapterId)) continue;
            hits.push({ ...item, chunkIdx, score });
          }
        }
        hits.sort((a, b) => b.score - a.score || a.chunkIdx - b.chunkIdx);
        return hits.slice(0, topK);
      } catch (err) {
        if (err?.code === 'needs-whole' && meta.size <= maxBytes) {
          const whole = await fallbackWhole();
          return whole.search(queryVec, { topK, seriesId, allowedChapters, nprobe });
        }
        throw err;
      }
    },
  };
}
