// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Pagehaven · 页间 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
// 免模型下载的确定性字符 n-gram / 词投影向量化（纯 JS，构建端与浏览器逐字节同构）。
import { normalizeText } from '../normalize.js';
import { l2Normalize } from './vector.js';

export const LOCAL_HASH_MODEL_ID = 'pagehaven-char-ngram-v1';

function fnv1a(str, seed) {
  let h = seed >>> 0;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h >>> 0;
}

function addFeature(counts, key, weight) {
  counts.set(key, (counts.get(key) ?? 0) + weight);
}

/**
 * 计算确定性字符 n-gram 随机投影向量。无外部模型依赖，适合轻量语义/模糊匹配。
 *
 * @param {string} text
 * @param {number} [dim]
 * @returns {Float32Array}
 */
export function embedLocalHash(text, dim = 256) {
  if (!Number.isInteger(dim) || dim < 16 || dim > 4096) {
    throw new RangeError(`向量维度 dim 必须在 16–4096 之间，收到 ${dim}`);
  }
  const vec = new Float32Array(dim);
  const norm = normalizeText(String(text ?? ''));
  if (!norm) return vec;

  const counts = new Map();
  const chars = [...norm];
  for (let i = 0; i < chars.length; i++) {
    if (i + 1 < chars.length) addFeature(counts, `b:${chars[i]}${chars[i + 1]}`, 1.0);
    if (i + 2 < chars.length) addFeature(counts, `t:${chars[i]}${chars[i + 1]}${chars[i + 2]}`, 1.4);
  }
  for (const token of norm.match(/[a-z0-9]{2,}/g) ?? []) {
    addFeature(counts, `w:${token}`, 1.6);
  }
  if (counts.size === 0) addFeature(counts, `u:${norm}`, 1.0);

  for (const [feat, tf] of counts) {
    const h1 = fnv1a(feat, 0x811c9dc5);
    const h2 = fnv1a(feat, 0x9e3779b9);
    const idx = h1 % dim;
    const sign = (h2 & 1) === 0 ? 1 : -1;
    vec[idx] += sign * (1 + Math.log(tf));
  }
  return l2Normalize(vec);
}
