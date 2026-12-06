// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Pagehaven · 页间 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
// Query 端向量化：支持零下载 local-hash、自托管 CDN ONNX Wasm（SHA-256 校验 + Cache API）与 OpenAI-Compatible 端点。
import { sha256Hex } from '@gallery/core/db/chunks';
import { WordPieceTokenizer, embedLocalHash, l2Normalize } from '@gallery/core/rag';
import { firstHost, readBoundedResponse } from '../whole.js';
import { embedViaEdge } from './edge.js';

export const RAG_MODEL_CACHE_NAME = 'pagehaven-rag-models-v1';
const MAX_MODEL_ASSET_BYTES = 256 * 1024 * 1024;

function normalizeHost(host) {
  if (host === '/') return '';
  return host.includes('://') ? host : `https://${host}`;
}

async function verifyAndCacheAsset({ hosts, key, expectedSha256, fetchImpl, cachesImpl, signal }) {
  const cacheUrl = `https://pagehaven.cache/${key}?sha256=${expectedSha256}`;
  let cache = null;
  try {
    if (cachesImpl?.open) {
      cache = await cachesImpl.open(RAG_MODEL_CACHE_NAME);
      const cached = await cache.match(cacheUrl);
      if (cached) {
        const buf = new Uint8Array(await cached.arrayBuffer());
        if (await sha256Hex(buf) === expectedSha256) return buf;
        await cache.delete(cacheUrl).catch(() => {});
      }
    }
  } catch {
    cache = null;
  }

  const fetched = await firstHost(hosts, async (host) => {
    const bytes = await readBoundedResponse(fetchImpl, `${host}/${key}`, {
      maxBytes: MAX_MODEL_ASSET_BYTES,
      signal,
      overflowLabel: '自托管向量模型文件上限',
    });
    const actual = await sha256Hex(bytes);
    if (actual !== expectedSha256) {
      throw new Error(`资源 ${key} 摘要 ${actual.slice(0, 12)}… 与配置 ${expectedSha256.slice(0, 12)}… 不符`);
    }
    return bytes;
  }, signal);

  if (cache) {
    try {
      await cache.put(cacheUrl, new Response(fetched.value, { headers: { 'Content-Type': 'application/octet-stream' } }));
    } catch { /* 缓存配额受限时不影响单次返回 */ }
  }
  return fetched.value;
}

function poolEmbeddings(tensorData, dims, attentionMask, pooling = 'mean') {
  const seqLen = dims[1];
  const hidden = dims[2];
  const out = new Float32Array(hidden);
  if (pooling === 'cls') {
    for (let h = 0; h < hidden; h++) out[h] = tensorData[h];
    return l2Normalize(out);
  }
  let validTokens = 0;
  for (let t = 0; t < seqLen; t++) {
    if (attentionMask[t] === 0n) continue;
    validTokens += 1;
    const base = t * hidden;
    for (let h = 0; h < hidden; h++) out[h] += tensorData[base + h];
  }
  if (validTokens > 0) {
    for (let h = 0; h < hidden; h++) out[h] /= validTokens;
  }
  return l2Normalize(out);
}

async function defaultImportOnnxRuntime(jsBytes) {
  const blobUrl = URL.createObjectURL(new Blob([jsBytes], { type: 'text/javascript' }));
  try {
    return await import(/* @vite-ignore */ blobUrl);
  } finally {
    URL.revokeObjectURL(blobUrl);
  }
}

/**
 * 构建用于查询端编码的 `embedQuery(text)` 函数。
 *
 * @param {{ config: object, ragMeta: object, fetchImpl?: typeof fetch, cachesImpl?: CacheStorage, apiKey?: string, importRuntime?: Function, signal?: AbortSignal }} opts
 */
export async function createQueryEmbedder({
  config,
  ragMeta,
  fetchImpl = fetch,
  cachesImpl = globalThis.caches,
  apiKey = '',
  importRuntime = defaultImportOnnxRuntime,
  signal,
}) {
  const localEmbedder = await buildLocalEmbedder({
    config,
    ragMeta,
    fetchImpl,
    cachesImpl,
    apiKey,
    importRuntime,
    signal,
  });

  if (!config?.features?.rag_function || !config?.rag?.function_api_path) {
    return localEmbedder;
  }

  let edgeUnavailable = false;
  const apiPath = config.rag.function_api_path;
  const expectedDim = ragMeta?.dim ?? config?.rag?.embedding?.dim ?? 256;
  return async (query, reqSignal = signal) => {
    if (!edgeUnavailable) {
      try {
        return await embedViaEdge({ apiPath, text: query, expectedDim, fetchImpl, signal: reqSignal });
      } catch (err) {
        if (err?.name === 'AbortError') throw err;
        edgeUnavailable = true;
      }
    }
    return localEmbedder(query, reqSignal);
  };
}

async function buildLocalEmbedder({
  config,
  ragMeta,
  fetchImpl = fetch,
  cachesImpl = globalThis.caches,
  apiKey = '',
  importRuntime = defaultImportOnnxRuntime,
  signal,
}) {
  const embCfg = config?.rag?.embedding ?? {};
  const provider = embCfg.provider ?? ragMeta?.provider ?? 'local-hash';
  const dim = ragMeta?.dim ?? embCfg.dim ?? 256;
  const modelId = ragMeta?.modelId ?? embCfg.model_id ?? 'pagehaven-char-ngram-v1';

  if (provider === 'local-hash') {
    return async (query) => embedLocalHash(query, dim);
  }

  if (provider === 'openai-compatible') {
    const endpoint = embCfg.endpoint;
    if (!endpoint) throw new Error('未配置语义向量接口地址（rag.embedding.endpoint）');
    return async (query, reqSignal = signal) => {
      const headers = { 'Content-Type': 'application/json' };
      if (apiKey) headers.Authorization = `Bearer ${apiKey}`;
      const res = await fetchImpl(endpoint, {
        method: 'POST',
        headers,
        body: JSON.stringify({ model: modelId, input: String(query ?? '') }),
        signal: reqSignal,
      });
      if (!res.ok) throw new Error(`向量接口返回 HTTP ${res.status}`);
      const json = await res.json();
      const raw = json?.data?.[0]?.embedding;
      if (!Array.isArray(raw) || raw.length !== dim) {
        throw new Error(`向量接口返回维度 ${raw?.length ?? 'invalid'} 与索引维度 ${dim} 不符`);
      }
      return l2Normalize(raw);
    };
  }

  if (provider === 'onnx-cdn') {
    const assets = embCfg.cdn_assets;
    if (!assets) throw new Error('onnx-cdn 模式缺少 rag.embedding.cdn_assets 清单');
    const hosts = (config?.images?.hosts ?? []).map(normalizeHost);
    if (!hosts.length) throw new Error('缺少 images.hosts 以拉取自托管模型资源');

    const [jsBytes, wasmBytes, vocabBytes, modelBytes] = await Promise.all([
      verifyAndCacheAsset({ hosts, key: assets.runtimeJs, expectedSha256: assets.runtimeJsSha256, fetchImpl, cachesImpl, signal }),
      verifyAndCacheAsset({ hosts, key: assets.runtimeWasm, expectedSha256: assets.runtimeWasmSha256, fetchImpl, cachesImpl, signal }),
      verifyAndCacheAsset({ hosts, key: assets.vocabTxt, expectedSha256: assets.vocabTxtSha256, fetchImpl, cachesImpl, signal }),
      verifyAndCacheAsset({ hosts, key: assets.modelOnnx, expectedSha256: assets.modelOnnxSha256, fetchImpl, cachesImpl, signal }),
    ]);

    const tokenizer = new WordPieceTokenizer(new TextDecoder().decode(vocabBytes));
    const ort = await importRuntime(jsBytes);
    if (ort?.env?.wasm) {
      ort.env.wasm.numThreads = 1;
      ort.env.wasm.wasmBinary = wasmBytes;
    }
    const session = await ort.InferenceSession.create(modelBytes, { executionProviders: ['wasm'] });
    const Tensor = ort.Tensor;
    const pooling = assets.pooling ?? 'mean';
    const maxTokens = assets.maxTokens ?? 256;

    return async (query) => {
      const encoded = tokenizer.encode(query, { maxTokens });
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
      const vec = poolEmbeddings(primary.data, primary.dims, encoded.attentionMask, pooling);
      if (vec.length !== dim) {
        throw new Error(`自托管模型输出维度 ${vec.length} 与索引维度 ${dim} 不符`);
      }
      return vec;
    };
  }

  throw new Error(`不支持的向量提供方：${provider}`);
}
