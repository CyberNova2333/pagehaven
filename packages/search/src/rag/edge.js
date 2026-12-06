// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Pagehaven · 页间 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
// 可选边缘 Workers AI 推理客户端（/api/rag/{embed,answer}）：仅做无状态向量化与问答生成，不可用时交还浏览器降级。
import { l2Normalize } from '@gallery/core/rag';

function normalizeApiPath(apiPath) {
  const path = typeof apiPath === 'string' ? apiPath.trim() : '';
  if (!path.startsWith('/') || path.length < 2) {
    throw new Error('边缘推理接口路径无效');
  }
  return path.replace(/\/+$/, '');
}

function parseEdgeSseLines(chunkText, state) {
  state.buffer += chunkText;
  const deltas = [];
  let nl;
  while ((nl = state.buffer.indexOf('\n')) !== -1) {
    const line = state.buffer.slice(0, nl).replace(/\r$/, '');
    state.buffer = state.buffer.slice(nl + 1);
    if (!line.startsWith('data:')) continue;
    const data = line.slice(5).trim();
    if (!data) continue;
    if (data === '[DONE]') {
      state.done = true;
      continue;
    }
    try {
      const json = JSON.parse(data);
      const delta = json?.response ?? json?.choices?.[0]?.delta?.content ?? json?.choices?.[0]?.message?.content ?? '';
      if (typeof delta === 'string' && delta) deltas.push(delta);
    } catch {
      /* 忽略非 JSON SSE 心跳或注释 */
    }
  }
  return deltas;
}

/**
 * 调用同源边缘向量端点 `POST <apiPath>/embed`，返回 L2 归一化 Float32Array。
 * @param {{ apiPath?: string, text: string, expectedDim?: number, fetchImpl?: typeof fetch, signal?: AbortSignal }} opts
 */
export async function embedViaEdge({
  apiPath = '/api/rag',
  text,
  expectedDim = 0,
  fetchImpl = fetch,
  signal,
}) {
  const base = normalizeApiPath(apiPath);
  const res = await fetchImpl(`${base}/embed`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ text: String(text ?? '') }),
    signal,
  });
  if (!res.ok) throw new Error(`边缘向量接口返回 HTTP ${res.status}`);
  const json = await res.json();
  const raw = json?.embedding;
  if (!Array.isArray(raw) || raw.length === 0 || (expectedDim > 0 && raw.length !== expectedDim)) {
    throw new Error(`边缘向量维度 ${raw?.length ?? 'invalid'} 与预期 ${expectedDim || 'auto'} 不符`);
  }
  return l2Normalize(raw);
}

/**
 * 调用同源边缘流式问答端点 `POST <apiPath>/answer`（支持 Workers AI SSE 与 JSON 回退）。
 * @param {{ apiPath?: string, question: string, chunks?: object[], fetchImpl?: typeof fetch, signal?: AbortSignal, onDelta?: (delta: string, textSoFar: string) => void }} opts
 */
export async function streamEdgeAnswer({
  apiPath = '/api/rag',
  question,
  chunks = [],
  fetchImpl = fetch,
  signal,
  onDelta,
}) {
  const base = normalizeApiPath(apiPath);
  let res;
  try {
    res = await fetchImpl(`${base}/answer`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        question: String(question ?? ''),
        chunks: chunks.map((c, idx) => ({ index: idx + 1, text: String(c?.text ?? '') })),
      }),
      signal,
    });
  } catch (err) {
    if (err?.name === 'AbortError') throw err;
    throw new Error('无法连接边缘 AI 接口', { cause: err });
  }

  if (!res.ok) {
    throw new Error(res.status === 429 ? '边缘 AI 请求过于频繁（HTTP 429）' : `边缘 AI 返回 HTTP ${res.status}`);
  }

  const contentType = res.headers?.get('content-type')?.toLowerCase() ?? '';
  if (contentType.includes('application/json') || !res.body?.getReader) {
    const json = await res.json();
    const content = json?.response ?? json?.choices?.[0]?.message?.content ?? '';
    if (typeof content !== 'string') throw new Error('边缘 AI 响应格式无效');
    onDelta?.(content, content);
    return content;
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  const state = { buffer: '', done: false };
  let fullText = '';
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      const chunkText = decoder.decode(value, { stream: true });
      for (const delta of parseEdgeSseLines(chunkText, state)) {
        fullText += delta;
        onDelta?.(delta, fullText);
      }
      if (state.done) break;
    }
    const rest = decoder.decode();
    if (rest) {
      for (const delta of parseEdgeSseLines(rest + '\n', state)) {
        fullText += delta;
        onDelta?.(delta, fullText);
      }
    }
  } finally {
    reader.releaseLock();
  }
  return fullText;
}
