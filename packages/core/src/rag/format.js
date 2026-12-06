// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Pagehaven · 页间 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
// PHRG v1 紧凑二进制向量索引格式：支持 Flat-SQ8 整库加载与 IVF-SQ8 分簇 Range 按需取块。
import { sha256HexSync } from '../db/chunks.js';
import { dotSQ8, kmeansSpherical, l2Normalize, quantizeSQ8 } from './vector.js';

export const RAG_MAGIC = 'PHRG';
export const RAG_FORMAT_VERSION = 1;
export const RAG_HEADER_BYTES = 80;
export const RAG_FLAG_IVF = 1;

const decoder = new TextDecoder();
const encoder = new TextEncoder();

/** 计算模型 ID 的前 16 字节 SHA-256 指纹（同步纯 JS，不依赖 Node）。 */
export function modelIdHashBytes(modelId) {
  const hex = sha256HexSync(encoder.encode(String(modelId ?? '')));
  const out = new Uint8Array(16);
  for (let i = 0; i < 16; i++) out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return out;
}

function bytesEqual(a, b) {
  if (a.byteLength !== b.byteLength) return false;
  for (let i = 0; i < a.byteLength; i++) if (a[i] !== b[i]) return false;
  return true;
}

function packMetaTable(chunks) {
  // 紧缩存储只保留检索与跳转所需元数据；原文由 gallery.sqlite 回填。
  const rows = chunks.map((c) => [
    c.seriesId,
    c.chapterId,
    c.startPage,
    c.endPage,
    c.firstBoxPageN,
    c.firstBoxI,
  ]);
  return encoder.encode(JSON.stringify(rows));
}

/** 解码元数据表，还原每条 chunk 的章节、页码范围与首气泡锚点。 */
export function decodeRagMetaTable(metaBytes) {
  const rows = JSON.parse(decoder.decode(metaBytes));
  if (!Array.isArray(rows)) throw new Error('RAG 元数据表格式无效');
  return rows.map((r) => {
    if (!Array.isArray(r) || r.length < 6) throw new Error('RAG 元数据记录格式无效');
    return {
      seriesId: r[0],
      chapterId: r[1],
      startPage: r[2],
      endPage: r[3],
      firstBoxPageN: r[4],
      firstBoxI: r[5],
    };
  });
}

/**
 * 将剧情切块与对应向量编码为 PHRG v1 二进制索引（自动按规模选择 Flat-SQ8 或 IVF-SQ8）。
 * 布局：[Header 80B] [Centroids] [ClusterIndex] [Vectors] [MetaTable]
 * 这样 IVF 初始化只需单次前缀 Range 读即可拿到头 + 质心 + 簇目录。
 *
 * @param {{ modelId: string, dim: number, chunks: object[], vectors: Float32Array[], ivfThreshold?: number, ivfClusters?: number }} opts
 * @returns {Uint8Array}
 */
export function encodeRagIndex({
  modelId,
  dim,
  chunks,
  vectors,
  ivfThreshold = 2048,
  ivfClusters = 64,
}) {
  if (!modelId || typeof modelId !== 'string') throw new TypeError('modelId 必须是非空字符串');
  if (!Number.isInteger(dim) || dim < 16 || dim > 4096) throw new RangeError(`dim 无效：${dim}`);
  if (!Array.isArray(chunks) || !Array.isArray(vectors) || chunks.length !== vectors.length) {
    throw new RangeError('chunks 与 vectors 数量必须一致');
  }
  for (let i = 0; i < vectors.length; i++) {
    if (vectors[i].length !== dim) throw new RangeError(`第 ${i} 条向量维度为 ${vectors[i].length}，预期 ${dim}`);
  }

  const chunkCount = chunks.length;
  const useIvf = chunkCount >= ivfThreshold && chunkCount >= 2;
  const normVectors = vectors.map((v) => l2Normalize(v));
  const metaBytes = packMetaTable(chunks);
  const modelHash = modelIdHashBytes(modelId);

  let flags = 0;
  let clusterCount = 0;
  let centroidsBytes = new Uint8Array(0);
  let clusterIndexBytes = new Uint8Array(0);
  let vectorsBytes;

  if (useIvf) {
    flags = RAG_FLAG_IVF;
    const { centroids, assignments, k } = kmeansSpherical(normVectors, ivfClusters);
    clusterCount = k;
    centroidsBytes = new Uint8Array(centroids.buffer, centroids.byteOffset, centroids.byteLength);

    const buckets = Array.from({ length: k }, () => []);
    for (let i = 0; i < chunkCount; i++) buckets[assignments[i]].push(i);

    const recordBytes = 8 + dim; // chunkIdx(u32) + scale(f32) + q(int8[dim])
    vectorsBytes = new Uint8Array(chunkCount * recordBytes);
    const vView = new DataView(vectorsBytes.buffer);
    clusterIndexBytes = new Uint8Array(k * 8); // offset(u32 relative to vectorsOffset) + count(u32)
    const cView = new DataView(clusterIndexBytes.buffer);

    let vCursor = 0;
    for (let c = 0; c < k; c++) {
      const list = buckets[c];
      cView.setUint32(c * 8, vCursor, true);
      cView.setUint32(c * 8 + 4, list.length, true);
      for (const idx of list) {
        const { q, scale } = quantizeSQ8(normVectors[idx]);
        vView.setUint32(vCursor, idx, true);
        vView.setFloat32(vCursor + 4, scale, true);
        vectorsBytes.set(new Uint8Array(q.buffer, q.byteOffset, q.byteLength), vCursor + 8);
        vCursor += recordBytes;
      }
    }
  } else {
    const recordBytes = 4 + dim; // scale(f32) + q(int8[dim])
    vectorsBytes = new Uint8Array(chunkCount * recordBytes);
    const vView = new DataView(vectorsBytes.buffer);
    for (let i = 0; i < chunkCount; i++) {
      const { q, scale } = quantizeSQ8(normVectors[i]);
      const off = i * recordBytes;
      vView.setFloat32(off, scale, true);
      vectorsBytes.set(new Uint8Array(q.buffer, q.byteOffset, q.byteLength), off + 4);
    }
  }

  const centroidsOffset = RAG_HEADER_BYTES;
  const clusterIndexOffset = centroidsOffset + centroidsBytes.byteLength;
  const vectorsOffset = clusterIndexOffset + clusterIndexBytes.byteLength;
  const metaTableOffset = vectorsOffset + vectorsBytes.byteLength;
  const totalBytes = metaTableOffset + metaBytes.byteLength;

  const out = new Uint8Array(totalBytes);
  const hView = new DataView(out.buffer);
  out.set(encoder.encode(RAG_MAGIC), 0);
  hView.setUint16(4, RAG_FORMAT_VERSION, true);
  hView.setUint16(6, flags, true);
  hView.setUint16(8, dim, true);
  hView.setUint16(10, RAG_HEADER_BYTES, true);
  hView.setUint32(12, chunkCount, true);
  hView.setUint32(16, clusterCount, true);
  hView.setUint32(20, metaTableOffset, true);
  hView.setUint32(24, metaBytes.byteLength, true);
  hView.setUint32(28, centroidsOffset, true);
  hView.setUint32(32, centroidsBytes.byteLength, true);
  hView.setUint32(36, clusterIndexOffset, true);
  hView.setUint32(40, clusterIndexBytes.byteLength, true);
  hView.setUint32(44, vectorsOffset, true);
  hView.setUint32(48, vectorsBytes.byteLength, true);
  out.set(modelHash, 52);

  out.set(centroidsBytes, centroidsOffset);
  out.set(clusterIndexBytes, clusterIndexOffset);
  out.set(vectorsBytes, vectorsOffset);
  out.set(metaBytes, metaTableOffset);
  return out;
}

/**
 * 解析并校验 PHRG 文件头（允许只传入文件开头 80 字节，以便 Range 先读头）。
 * @param {Uint8Array} bytes
 * @param {{ totalBytes?: number }} [opts]
 */
export function parseRagHeader(bytes, { totalBytes = bytes.byteLength } = {}) {
  if (!(bytes instanceof Uint8Array) || bytes.byteLength < RAG_HEADER_BYTES) {
    throw new Error('RAG 索引头部不足 80 字节');
  }
  const magic = decoder.decode(bytes.subarray(0, 4));
  if (magic !== RAG_MAGIC) throw new Error(`RAG 索引魔数无效：${magic}`);
  const view = new DataView(bytes.buffer, bytes.byteOffset, RAG_HEADER_BYTES);
  const version = view.getUint16(4, true);
  if (version !== RAG_FORMAT_VERSION) throw new Error(`不支持的 RAG 索引版本：${version}`);
  const flags = view.getUint16(6, true);
  const dim = view.getUint16(8, true);
  const headerBytes = view.getUint16(10, true);
  if (headerBytes < RAG_HEADER_BYTES || dim < 16) throw new Error('RAG 索引头参数无效');

  const header = {
    version,
    flags,
    isIvf: (flags & RAG_FLAG_IVF) !== 0,
    dim,
    headerBytes,
    chunkCount: view.getUint32(12, true),
    clusterCount: view.getUint32(16, true),
    metaTableOffset: view.getUint32(20, true),
    metaTableBytes: view.getUint32(24, true),
    centroidsOffset: view.getUint32(28, true),
    centroidsBytes: view.getUint32(32, true),
    clusterIndexOffset: view.getUint32(36, true),
    clusterIndexBytes: view.getUint32(40, true),
    vectorsOffset: view.getUint32(44, true),
    vectorsBytes: view.getUint32(48, true),
    modelIdHash: bytes.slice(52, 68),
  };

  for (const [off, len, label] of [
    [header.metaTableOffset, header.metaTableBytes, 'metaTable'],
    [header.centroidsOffset, header.centroidsBytes, 'centroids'],
    [header.clusterIndexOffset, header.clusterIndexBytes, 'clusterIndex'],
    [header.vectorsOffset, header.vectorsBytes, 'vectors'],
  ]) {
    if (off < header.headerBytes || off + len > totalBytes) {
      throw new Error(`RAG 索引 ${label} 区间越界`);
    }
  }
  if (header.isIvf) {
    if (header.clusterCount === 0) throw new Error('IVF 索引缺少聚类数目');
    if (header.centroidsBytes !== header.clusterCount * header.dim * 4) throw new Error('IVF 质心长度不匹配');
    if (header.clusterIndexBytes !== header.clusterCount * 8) throw new Error('IVF 簇目录长度不匹配');
    if (header.vectorsBytes !== header.chunkCount * (8 + header.dim)) throw new Error('IVF 向量区长度不匹配');
  } else if (header.vectorsBytes !== header.chunkCount * (4 + header.dim)) {
    throw new Error('Flat 向量区长度不匹配');
  }
  return header;
}

export function assertRagModelMatch(header, { expectedModelId, expectedDim } = {}) {
  if (expectedDim !== undefined && header.dim !== expectedDim) {
    throw new Error(`RAG 索引维度 ${header.dim} 与当前配置 ${expectedDim} 不符`);
  }
  if (expectedModelId !== undefined && !bytesEqual(header.modelIdHash, modelIdHashBytes(expectedModelId))) {
    throw new Error(`RAG 索引模型指纹与当前配置 ${expectedModelId} 不符`);
  }
}

/**
 * 解析完整 Flat 或 IVF 二进制索引供内存直接检索。
 * @param {Uint8Array} bytes
 * @param {{ expectedModelId?: string, expectedDim?: number }} [opts]
 */
export function decodeRagFlat(bytes, opts = {}) {
  const header = parseRagHeader(bytes);
  assertRagModelMatch(header, opts);
  const meta = decodeRagMetaTable(bytes.subarray(header.metaTableOffset, header.metaTableOffset + header.metaTableBytes));
  if (meta.length !== header.chunkCount) throw new Error('RAG 元数据条数与 chunkCount 不符');
  const qView = new Int8Array(bytes.buffer, bytes.byteOffset + header.vectorsOffset, header.vectorsBytes);
  const scaleView = new DataView(bytes.buffer, bytes.byteOffset + header.vectorsOffset, header.vectorsBytes);

  let directory = null;
  if (header.isIvf) {
    directory = parseRagIvfDirectory(
      bytes.subarray(header.centroidsOffset, header.clusterIndexOffset + header.clusterIndexBytes),
      header,
      { relativeTo: header.centroidsOffset },
    );
  }
  return { header, meta, bytes, qView, scaleView, directory };
}

/**
 * 在内存索引（Flat 或已加载整份的 IVF）上执行量化内积检索。
 */
export function searchRagFlat(decoded, queryVec, { topK = 20, seriesId = '', allowedChapters = null, nprobe = 16 } = {}) {
  const { header, meta, qView, scaleView, directory } = decoded;
  if (header.chunkCount === 0) return [];
  const qNorm = l2Normalize(queryVec);
  if (qNorm.length !== header.dim) throw new RangeError(`查询向量维度 ${qNorm.length} 与索引 ${header.dim} 不符`);

  const hits = [];
  if (header.isIvf && directory) {
    const selected = selectIvfClusters(directory.centroids, header.clusterCount, header.dim, qNorm, nprobe);
    const recordBytes = 8 + header.dim;
    for (const clusterId of selected) {
      const { offset, count } = directory.clusters[clusterId];
      for (let i = 0; i < count; i++) {
        const recOff = offset + i * recordBytes;
        const chunkIdx = scaleView.getUint32(recOff, true);
        const item = meta[chunkIdx];
        if (!item) continue;
        if (seriesId && item.seriesId !== seriesId) continue;
        if (allowedChapters && !allowedChapters.has(item.chapterId)) continue;
        const scale = scaleView.getFloat32(recOff + 4, true);
        const score = dotSQ8(qNorm, qView, recOff + 8, scale);
        hits.push({ ...item, chunkIdx, score });
      }
    }
  } else {
    const recordBytes = 4 + header.dim;
    for (let idx = 0; idx < header.chunkCount; idx++) {
      const item = meta[idx];
      if (seriesId && item.seriesId !== seriesId) continue;
      if (allowedChapters && !allowedChapters.has(item.chapterId)) continue;
      const recOff = idx * recordBytes;
      const scale = scaleView.getFloat32(recOff, true);
      const score = dotSQ8(qNorm, qView, recOff + 4, scale);
      hits.push({ ...item, chunkIdx: idx, score });
    }
  }
  hits.sort((a, b) => b.score - a.score || a.chunkIdx - b.chunkIdx);
  return hits.slice(0, topK);
}

/** 解析 IVF 质心数组和簇偏移目录。 */
export function parseRagIvfDirectory(dirBytes, header, { relativeTo = header.centroidsOffset } = {}) {
  const centStart = header.centroidsOffset - relativeTo;
  const idxStart = header.clusterIndexOffset - relativeTo;
  const centSlice = dirBytes.slice(centStart, centStart + header.centroidsBytes);
  const centroids = new Float32Array(centSlice.buffer, centSlice.byteOffset, header.clusterCount * header.dim);
  const idxView = new DataView(dirBytes.buffer, dirBytes.byteOffset + idxStart, header.clusterIndexBytes);
  const clusters = [];
  for (let c = 0; c < header.clusterCount; c++) {
    clusters.push({
      id: c,
      offset: idxView.getUint32(c * 8, true),
      count: idxView.getUint32(c * 8 + 4, true),
    });
  }
  return { centroids, clusters };
}

/** 选出与查询最相似的 Top-nprobe 个聚类 ID。 */
export function selectIvfClusters(centroids, clusterCount, dim, queryVec, nprobe = 8) {
  const qNorm = l2Normalize(queryVec);
  const scored = [];
  for (let c = 0; c < clusterCount; c++) {
    const off = c * dim;
    let sim = 0;
    for (let d = 0; d < dim; d++) sim += qNorm[d] * centroids[off + d];
    scored.push({ c, sim });
  }
  scored.sort((a, b) => b.sim - a.sim || a.c - b.c);
  return scored.slice(0, Math.min(nprobe, clusterCount)).map((x) => x.c);
}

/** 扫描单个按 Range 读取的 IVF 聚类字节切片。 */
export function scanIvfClusterBytes(clusterBytes, count, dim, queryVec) {
  const recordBytes = 8 + dim;
  if (clusterBytes.byteLength !== count * recordBytes) {
    throw new Error(`IVF 簇字节数 ${clusterBytes.byteLength} 与预期 ${count * recordBytes} 不符`);
  }
  const qNorm = l2Normalize(queryVec);
  const view = new DataView(clusterBytes.buffer, clusterBytes.byteOffset, clusterBytes.byteLength);
  const qArray = new Int8Array(clusterBytes.buffer, clusterBytes.byteOffset, clusterBytes.byteLength);
  const out = [];
  for (let i = 0; i < count; i++) {
    const off = i * recordBytes;
    const chunkIdx = view.getUint32(off, true);
    const scale = view.getFloat32(off + 4, true);
    const score = dotSQ8(qNorm, qArray, off + 8, scale);
    out.push({ chunkIdx, score });
  }
  return out;
}
