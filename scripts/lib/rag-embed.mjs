// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Pagehaven · 页间 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
// 构建期剧情片段向量化与内容摘要增量缓存。
import { createHash } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { WordPieceTokenizer, embedLocalHash, l2Normalize } from '@gallery/core/rag';

const BATCH_SIZE = 32;
const CACHE_VERSION = 1;

function sha256HexNode(input) {
  return createHash('sha256').update(input).digest('hex');
}

function encodeFloat32Base64(vec) {
  const f32 = vec instanceof Float32Array ? vec : new Float32Array(vec);
  return Buffer.from(f32.buffer, f32.byteOffset, f32.byteLength).toString('base64');
}

function decodeFloat32Base64(b64, dim) {
  const buf = Buffer.from(b64, 'base64');
  if (buf.byteLength !== dim * 4) return null;
  const aligned = new Uint8Array(buf.byteLength);
  aligned.set(buf);
  return new Float32Array(aligned.buffer);
}

function poolOnnxTensor(tensorData, dims, attentionMask, pooling = 'mean') {
  const seqLen = dims[1];
  const hidden = dims[2];
  const out = new Float32Array(hidden);
  if (pooling === 'cls') {
    for (let h = 0; h < hidden; h++) out[h] = tensorData[h];
    return l2Normalize(out);
  }
  let valid = 0;
  for (let t = 0; t < seqLen; t++) {
    if (attentionMask[t] === 0n) continue;
    valid += 1;
    const base = t * hidden;
    for (let h = 0; h < hidden; h++) out[h] += tensorData[base + h];
  }
  if (valid > 0) for (let h = 0; h < hidden; h++) out[h] /= valid;
  return l2Normalize(out);
}

/**
 * 构建期编码器工厂：支持 `local-hash`、`openai-compatible` 与自托管本地目录 `onnx-cdn`。
 *
 * @param {import('@gallery/platform').SiteConfig['rag']} ragConfig
 * @param {{ env?: Record<string, string|undefined>, fetchImpl?: typeof fetch }} [opts]
 */
export async function createBuildEmbedder(ragConfig, { env = process.env, fetchImpl = fetch } = {}) {
  const emb = ragConfig?.embedding ?? {};
  const provider = emb.provider ?? 'local-hash';
  const modelId = emb.model_id ?? 'pagehaven-char-ngram-v1';
  const dim = emb.dim ?? 256;

  if (provider === 'local-hash') {
    return {
      provider,
      modelId,
      dim,
      async embedBatch(texts) {
        return texts.map((t) => embedLocalHash(t, dim));
      },
    };
  }

  if (provider === 'openai-compatible') {
    const endpoint = emb.endpoint || env.RAG_EMBEDDING_ENDPOINT || '';
    if (!endpoint) throw new Error('openai-compatible 构建需要配置 rag.embedding.endpoint');
    const url = new URL(endpoint);
    const isLoopback = ['localhost', '127.0.0.1', '[::1]', '::1'].includes(url.hostname.toLowerCase());
    const apiKey = env.RAG_EMBEDDING_API_KEY?.trim() ?? '';
    if (!apiKey && !isLoopback) {
      throw new Error('构建远程 openai-compatible 向量索引需设置环境变量 RAG_EMBEDDING_API_KEY');
    }
    return {
      provider,
      modelId,
      dim,
      async embedBatch(texts) {
        const out = [];
        for (let i = 0; i < texts.length; i += BATCH_SIZE) {
          const slice = texts.slice(i, i + BATCH_SIZE);
          const headers = { 'Content-Type': 'application/json' };
          if (apiKey) headers.Authorization = `Bearer ${apiKey}`;
          const res = await fetchImpl(endpoint, {
            method: 'POST',
            headers,
            body: JSON.stringify({ model: modelId, input: slice }),
            signal: AbortSignal.timeout(60_000),
          });
          if (!res.ok) throw new Error(`构建向量接口返回 HTTP ${res.status}`);
          const json = await res.json();
          const data = json?.data;
          if (!Array.isArray(data) || data.length !== slice.length) {
            throw new Error(`向量接口返回条数 ${data?.length ?? 'invalid'} 与批大小 ${slice.length} 不符`);
          }
          const ordered = [...data].sort((a, b) => (a.index ?? 0) - (b.index ?? 0));
          for (const item of ordered) {
            if (!Array.isArray(item?.embedding) || item.embedding.length !== dim) {
              throw new Error(`向量维度 ${item?.embedding?.length ?? 'invalid'} 与配置的 ${dim} 不符`);
            }
            out.push(l2Normalize(item.embedding));
          }
        }
        return out;
      },
    };
  }

  if (provider === 'onnx-cdn') {
    const assets = emb.cdn_assets;
    if (!assets) throw new Error('onnx-cdn 构建缺少 rag.embedding.cdn_assets');
    const modelDir = env.RAG_MODEL_DIR ? resolve(env.RAG_MODEL_DIR) : '';
    if (!modelDir) {
      throw new Error('onnx-cdn 构建期向量化需设置本地资源目录 RAG_MODEL_DIR（包含校验和一致的 runtimeJs/wasm/model/vocab）');
    }
    const readChecked = async (key, expectedSha256) => {
      const file = join(modelDir, key);
      const bytes = await readFile(file);
      const actual = sha256HexNode(bytes);
      if (actual !== expectedSha256) {
        throw new Error(`RAG_MODEL_DIR/${key} 的 SHA-256 与配置不符（实际 ${actual.slice(0, 12)}…，预期 ${expectedSha256.slice(0, 12)}…）`);
      }
      return { file, bytes };
    };

    const [jsAsset, wasmAsset, vocabAsset, modelAsset] = await Promise.all([
      readChecked(assets.runtimeJs, assets.runtimeJsSha256),
      readChecked(assets.runtimeWasm, assets.runtimeWasmSha256),
      readChecked(assets.vocabTxt, assets.vocabTxtSha256),
      readChecked(assets.modelOnnx, assets.modelOnnxSha256),
    ]);
    const ort = await import(pathToFileURL(jsAsset.file).href);
    if (ort?.env?.wasm) {
      ort.env.wasm.numThreads = 1;
      ort.env.wasm.wasmBinary = wasmAsset.bytes;
    }
    const tokenizer = new WordPieceTokenizer(vocabAsset.bytes.toString('utf8'));
    const session = await ort.InferenceSession.create(modelAsset.bytes, { executionProviders: ['wasm'] });
    const Tensor = ort.Tensor;
    const pooling = assets.pooling ?? 'mean';
    const maxTokens = assets.maxTokens ?? 256;

    return {
      provider,
      modelId,
      dim,
      async embedBatch(texts) {
        const out = [];
        for (const text of texts) {
          const encoded = tokenizer.encode(text, { maxTokens });
          const shape = [1, encoded.inputIds.length];
          const feeds = {
            input_ids: new Tensor('int64', encoded.inputIds, shape),
            attention_mask: new Tensor('int64', encoded.attentionMask, shape),
          };
          if (session.inputNames?.includes('token_type_ids')) {
            feeds.token_type_ids = new Tensor('int64', encoded.tokenTypeIds, shape);
          }
          const outputs = await session.run(feeds);
          const primary = outputs.last_hidden_state ?? outputs[Object.keys(outputs)[0]];
          const vec = poolOnnxTensor(primary.data, primary.dims, encoded.attentionMask, pooling);
          if (vec.length !== dim) throw new Error(`ONNX 输出维度 ${vec.length} 与配置 ${dim} 不符`);
          out.push(vec);
        }
        return out;
      },
    };
  }

  throw new Error(`不支持的向量提供方：${provider}`);
}

/**
 * 按内容摘要（modelId + dim + text）增量复用已缓存的剧情块向量。
 *
 * @param {object[]} chunks
 * @param {{ embedder: { embedBatch: (texts: string[]) => Promise<Float32Array[]> }, modelId: string, dim: number, cachePath?: string }} opts
 */
export async function embedChunksWithCache(chunks, { embedder, modelId, dim, cachePath = '' }) {
  let cachedVectors = {};
  if (cachePath) {
    try {
      const raw = JSON.parse(await readFile(cachePath, 'utf8'));
      if (raw?.version === CACHE_VERSION && raw.modelId === modelId && raw.dim === dim && raw.vectors && typeof raw.vectors === 'object') {
        cachedVectors = raw.vectors;
      }
    } catch {
      /* 缓存文件不存在或损坏时安全忽略并重算 */
    }
  }

  const hashes = chunks.map((c) => sha256HexNode(`${modelId}\0${dim}\0${c.text}`));
  const results = new Array(chunks.length);
  const missingIndices = [];
  const missingTexts = [];
  let cacheHits = 0;

  for (let i = 0; i < chunks.length; i++) {
    const encoded = cachedVectors[hashes[i]];
    const decoded = typeof encoded === 'string' ? decodeFloat32Base64(encoded, dim) : null;
    if (decoded) {
      results[i] = decoded;
      cacheHits += 1;
    } else {
      missingIndices.push(i);
      missingTexts.push(chunks[i].text);
    }
  }

  if (missingTexts.length > 0) {
    const computed = await embedder.embedBatch(missingTexts);
    if (!Array.isArray(computed) || computed.length !== missingTexts.length) {
      throw new Error(`向量批处理返回数量 ${computed?.length ?? 'invalid'} 与待算条数 ${missingTexts.length} 不符`);
    }
    for (let j = 0; j < missingIndices.length; j++) {
      const idx = missingIndices[j];
      const vec = l2Normalize(computed[j]);
      if (vec.length !== dim) throw new Error(`第 ${idx} 条向量维度 ${vec.length} 与 ${dim} 不符`);
      results[idx] = vec;
    }
  }

  if (cachePath) {
    const nextMap = {};
    for (let i = 0; i < chunks.length; i++) {
      nextMap[hashes[i]] = encodeFloat32Base64(results[i]);
    }
    await mkdir(dirname(cachePath), { recursive: true });
    const tmp = `${cachePath}.${process.pid}.${Date.now()}.tmp`;
    try {
      await writeFile(tmp, JSON.stringify({ version: CACHE_VERSION, modelId, dim, vectors: nextMap }) + '\n');
      await rename(tmp, cachePath);
    } catch (err) {
      await rm(tmp, { force: true }).catch(() => {});
      throw err;
    }
  }

  return {
    vectors: results,
    cacheHits,
    computedCount: missingTexts.length,
  };
}
