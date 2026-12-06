// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Pagehaven · 页间 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
// 纯 JS 向量归一化、SQ8 标量量化与确定性球面 k-means 聚类。

/**
 * L2 归一化；零向量原样返回全零而不产生 NaN。
 * @param {ArrayLike<number>} vec
 * @returns {Float32Array}
 */
export function l2Normalize(vec) {
  const out = new Float32Array(vec.length);
  let sum = 0;
  for (let i = 0; i < vec.length; i++) {
    const v = Number(vec[i]) || 0;
    sum += v * v;
  }
  if (sum <= 0) return out;
  const inv = 1 / Math.sqrt(sum);
  for (let i = 0; i < vec.length; i++) out[i] = (Number(vec[i]) || 0) * inv;
  return out;
}

/**
 * 对向量执行对称 int8 标量量化（SQ8）。
 * @param {ArrayLike<number>} vec
 * @returns {{ q: Int8Array, scale: number }}
 */
export function quantizeSQ8(vec) {
  const n = vec.length;
  const q = new Int8Array(n);
  let maxAbs = 0;
  for (let i = 0; i < n; i++) {
    const a = Math.abs(vec[i]);
    if (a > maxAbs) maxAbs = a;
  }
  if (maxAbs === 0) return { q, scale: 0 };
  const scale = maxAbs / 127;
  const inv = 127 / maxAbs;
  for (let i = 0; i < n; i++) {
    q[i] = Math.max(-127, Math.min(127, Math.round(vec[i] * inv)));
  }
  return { q, scale };
}

/**
 * 计算查询浮点向量与 SQ8 向量的内积近似值。
 * @param {Float32Array} queryVec
 * @param {Int8Array} qArray
 * @param {number} offset
 * @param {number} scale
 * @returns {number}
 */
export function dotSQ8(queryVec, qArray, offset, scale) {
  if (scale === 0) return 0;
  let acc = 0;
  for (let i = 0; i < queryVec.length; i++) {
    acc += queryVec[i] * qArray[offset + i];
  }
  return acc * scale;
}

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * 确定性球面 k-means 聚类，用于构建 IVF 聚类质心与簇分配表。
 *
 * @param {Float32Array[]} vectors  已 L2 归一化的等长向量数组
 * @param {number} requestedK
 * @param {{ maxIter?: number, seed?: number }} [opts]
 * @returns {{ centroids: Float32Array, assignments: Uint32Array, k: number }}
 */
export function kmeansSpherical(vectors, requestedK, { maxIter = 15, seed = 0x50485247 } = {}) {
  const n = vectors.length;
  if (n === 0) throw new RangeError('聚类输入向量不能为空');
  const dim = vectors[0].length;
  const k = Math.max(1, Math.min(requestedK, n));
  const rng = mulberry32(seed);

  const normVecs = vectors.map((v) => l2Normalize(v));
  const centroids = new Float32Array(k * dim);
  const firstIdx = Math.floor(rng() * n);
  centroids.set(normVecs[firstIdx], 0);

  // k-means++ 初始化：按与最近质心的余弦距离平方采样
  const minDist = new Float64Array(n).fill(Infinity);
  for (let c = 1; c < k; c++) {
    const prevOff = (c - 1) * dim;
    let total = 0;
    for (let i = 0; i < n; i++) {
      const v = normVecs[i];
      let sim = 0;
      for (let d = 0; d < dim; d++) sim += v[d] * centroids[prevOff + d];
      const dist = Math.max(0, 2 - 2 * sim);
      if (dist < minDist[i]) minDist[i] = dist;
      total += minDist[i];
    }
    let chosen = Math.floor(rng() * n);
    if (total > 0) {
      let target = rng() * total;
      for (let i = 0; i < n; i++) {
        target -= minDist[i];
        if (target <= 0) { chosen = i; break; }
      }
    }
    centroids.set(normVecs[chosen], c * dim);
  }

  const assignments = new Uint32Array(n);
  const sums = new Float64Array(k * dim);
  const counts = new Uint32Array(k);

  for (let iter = 0; iter < maxIter; iter++) {
    let changed = 0;
    sums.fill(0);
    counts.fill(0);

    for (let i = 0; i < n; i++) {
      const v = normVecs[i];
      let bestC = 0;
      let bestSim = -Infinity;
      for (let c = 0; c < k; c++) {
        const cOff = c * dim;
        let sim = 0;
        for (let d = 0; d < dim; d++) sim += v[d] * centroids[cOff + d];
        if (sim > bestSim) {
          bestSim = sim;
          bestC = c;
        }
      }
      if (assignments[i] !== bestC) {
        assignments[i] = bestC;
        changed += 1;
      }
      counts[bestC] += 1;
      const sOff = bestC * dim;
      for (let d = 0; d < dim; d++) sums[sOff + d] += v[d];
    }

    for (let c = 0; c < k; c++) {
      const cOff = c * dim;
      if (counts[c] === 0) {
        // 空簇回填：选取全局最弱关联向量，避免聚类退化
        const fallback = normVecs[(iter * 131 + c) % n];
        centroids.set(fallback, cOff);
        continue;
      }
      let normSq = 0;
      for (let d = 0; d < dim; d++) normSq += sums[cOff + d] * sums[cOff + d];
      const inv = normSq > 0 ? 1 / Math.sqrt(normSq) : 0;
      for (let d = 0; d < dim; d++) centroids[cOff + d] = sums[cOff + d] * inv;
    }

    if (iter > 0 && changed === 0) break;
  }

  return { centroids, assignments, k };
}
