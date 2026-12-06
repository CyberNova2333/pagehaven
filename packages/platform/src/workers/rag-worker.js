// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Pagehaven · 页间 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
// 可选 Cloudflare Workers AI 无状态推理壳（仅处理 /api/rag/{embed,answer}，检索与索引读取始终留在浏览器端）。

const SECURITY_HEADERS = {
  'Cache-Control': 'no-store',
  'X-Content-Type-Options': 'nosniff',
};

const SYSTEM_PROMPT = [
  '你是漫画书库阅读助手。请严格且仅依据下方提供的新近检索漫画摘录回答读者问题。',
  '规则：',
  '1. 事实与剧情只能出自带编号的摘录；若摘录不足以回答，请明确说明“当前收录摘录中未提及”，禁止编造剧情、人物或链接。',
  '2. 每项结论尽量在句末用方括号标注对应出处编号，例如 [1]、[2]。',
  '3. 使用简练自然的中文作答，保留台词与画面标注原意。',
].join('\n');

function jsonResponse(data, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      ...SECURITY_HEADERS,
      ...extraHeaders,
    },
  });
}

function sameOriginAllowed(request) {
  const originHeader = request.headers.get('origin');
  if (!originHeader) return true;
  try {
    return new URL(originHeader).origin === new URL(request.url).origin;
  } catch {
    return false;
  }
}

function l2NormalizeArray(vec) {
  let sumSq = 0;
  for (let i = 0; i < vec.length; i++) {
    const v = Number(vec[i]);
    if (!Number.isFinite(v)) return null;
    sumSq += v * v;
  }
  const norm = Math.sqrt(sumSq);
  if (norm <= 0) return null;
  const out = new Array(vec.length);
  for (let i = 0; i < vec.length; i++) out[i] = Number(vec[i]) / norm;
  return out;
}

async function readJsonBody(request, maxBytes) {
  const contentType = (request.headers.get('content-type') || '').toLowerCase();
  if (!/^application\/json(?:\s*;|$)/.test(contentType)) {
    return { error: jsonResponse({ error: 'unsupported_media_type' }, 415) };
  }
  const contentLengthHeader = request.headers.get('content-length');
  if (contentLengthHeader !== null && Number(contentLengthHeader) > maxBytes) {
    return { error: jsonResponse({ error: 'payload_too_large' }, 413) };
  }
  if (!request.body?.getReader) {
    const text = await request.text();
    const byteLen = new TextEncoder().encode(text).byteLength;
    if (byteLen > maxBytes) return { error: jsonResponse({ error: 'payload_too_large' }, 413) };
    try {
      return { data: JSON.parse(text) };
    } catch {
      return { error: jsonResponse({ error: 'invalid_json' }, 400) };
    }
  }

  const reader = request.body.getReader();
  const chunks = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => {});
        return { error: jsonResponse({ error: 'payload_too_large' }, 413) };
      }
      chunks.push(value);
    }
  } finally {
    try { reader.releaseLock(); } catch { /* noop */ }
  }

  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  try {
    return { data: JSON.parse(new TextDecoder().decode(merged)) };
  } catch {
    return { error: jsonResponse({ error: 'invalid_json' }, 400) };
  }
}

/**
 * 构造无状态 Cloudflare Workers AI 推理处理器；任何非 RAG 路由直接交给静态资源绑定。
 *
 * @param {{
 *   maxRequestsPerMinute?: number,
 *   maxQuestionChars?: number,
 *   maxEmbedTextChars?: number,
 *   maxChunks?: number,
 *   maxTotalContextChars?: number,
 *   maxBodyBytes?: number,
 *   now?: () => number,
 * }} [opts]
 */
export function createRagWorkerHandler({
  maxRequestsPerMinute = 20,
  maxQuestionChars = 400,
  maxEmbedTextChars = 512,
  maxChunks = 6,
  maxTotalContextChars = 8000,
  maxBodyBytes = 16 * 1024,
  now = () => Date.now(),
} = {}) {
  const rateWindows = new Map();

  function takeRateSlot(request) {
    const t = now();
    const cutoff = t - 60_000;
    const rawIp = request.headers.get('cf-connecting-ip')
      || request.headers.get('x-forwarded-for')?.split(',')[0]?.trim()
      || 'anon';
    let list = rateWindows.get(rawIp);
    if (!list) {
      list = [];
      rateWindows.set(rawIp, list);
    }
    const fresh = list.filter((ts) => ts > cutoff);
    if (fresh.length >= maxRequestsPerMinute) {
      rateWindows.set(rawIp, fresh);
      return false;
    }
    fresh.push(t);
    rateWindows.set(rawIp, fresh);
    if (rateWindows.size > 2000) {
      for (const [key, entries] of rateWindows) {
        if (!entries.some((ts) => ts > cutoff)) rateWindows.delete(key);
      }
    }
    return true;
  }

  return async function fetchHandler(request, env = {}, _ctx) {
    const url = new URL(request.url);
    const rawApiPath = typeof env?.RAG_API_PATH === 'string' && env.RAG_API_PATH.startsWith('/')
      ? env.RAG_API_PATH.replace(/\/+$/, '')
      : '/api/rag';
    const embedRoute = `${rawApiPath}/embed`;
    const answerRoute = `${rawApiPath}/answer`;

    if (url.pathname !== embedRoute && url.pathname !== answerRoute) {
      if (env?.ASSETS?.fetch) return env.ASSETS.fetch(request);
      return new Response('Not Found', { status: 404, headers: SECURITY_HEADERS });
    }

    if (request.method !== 'POST') {
      return jsonResponse({ error: 'method_not_allowed' }, 405, { Allow: 'POST' });
    }
    if (!sameOriginAllowed(request)) {
      return jsonResponse({ error: 'cross_origin_forbidden' }, 403);
    }
    if (!takeRateSlot(request)) {
      return jsonResponse({ error: 'rate_limited' }, 429, { 'Retry-After': '60' });
    }

    const parsed = await readJsonBody(request, maxBodyBytes);
    if (parsed.error) return parsed.error;
    const body = parsed.data;
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      return jsonResponse({ error: 'invalid_payload' }, 400);
    }
    if (typeof env?.AI?.run !== 'function') {
      return jsonResponse({ error: 'edge_ai_unavailable' }, 503);
    }

    if (url.pathname === embedRoute) {
      const text = typeof body.text === 'string' ? body.text.trim() : '';
      if (!text || text.length > maxEmbedTextChars) {
        return jsonResponse({ error: 'invalid_text' }, 400);
      }
      const embedModel = String(env.RAG_EMBED_MODEL || '@cf/baai/bge-m3');
      const aiOut = await env.AI.run(embedModel, { text: [text] });
      const rawVec = Array.isArray(aiOut?.data?.[0])
        ? aiOut.data[0]
        : Array.isArray(aiOut?.embedding)
          ? aiOut.embedding
          : Array.isArray(aiOut)
            ? aiOut
            : null;
      if (!Array.isArray(rawVec) || !rawVec.length) {
        return jsonResponse({ error: 'invalid_ai_embedding' }, 502);
      }
      const expectedDim = Number(env.RAG_EXPECTED_DIM || 0);
      if (Number.isSafeInteger(expectedDim) && expectedDim > 0 && rawVec.length !== expectedDim) {
        return jsonResponse({ error: 'embedding_dim_mismatch', expectedDim, actualDim: rawVec.length }, 502);
      }
      const normalized = l2NormalizeArray(rawVec);
      if (!normalized) return jsonResponse({ error: 'invalid_ai_embedding' }, 502);
      return jsonResponse({ model: embedModel, dim: normalized.length, embedding: normalized }, 200);
    }

    // POST <apiPath>/answer：只接受结构化 { question, chunks }，绝不接受客户端覆盖 system prompt。
    const question = typeof body.question === 'string' ? body.question.trim() : '';
    if (!question || question.length > maxQuestionChars) {
      return jsonResponse({ error: 'invalid_question' }, 400);
    }
    if (!Array.isArray(body.chunks) || body.chunks.length === 0 || body.chunks.length > maxChunks) {
      return jsonResponse({ error: 'invalid_chunks' }, 400);
    }

    const blocks = [];
    let contextChars = 0;
    for (let i = 0; i < body.chunks.length; i++) {
      const item = body.chunks[i];
      const idx = Number.isInteger(item?.index) && item.index > 0 ? item.index : i + 1;
      const chunkText = typeof item?.text === 'string' ? item.text.trim() : '';
      if (!chunkText) return jsonResponse({ error: 'empty_chunk' }, 400);
      contextChars += chunkText.length;
      if (contextChars > maxTotalContextChars) {
        return jsonResponse({ error: 'context_too_large' }, 413);
      }
      blocks.push(`[${idx}] ${chunkText}`);
    }

    const userContent = `读者问题：${question}\n\n漫画摘录：\n${blocks.join('\n\n')}`;
    const chatModel = String(env.RAG_CHAT_MODEL || '@cf/meta/llama-3.1-8b-instruct-fast');
    const aiStream = await env.AI.run(chatModel, {
      messages: [
        { role: 'system', content: SYSTEM_PROMPT },
        { role: 'user', content: userContent },
      ],
      stream: true,
      max_tokens: 512,
    });

    if (aiStream && typeof aiStream.getReader === 'function') {
      return new Response(aiStream, {
        status: 200,
        headers: {
          'Content-Type': 'text/event-stream; charset=utf-8',
          ...SECURITY_HEADERS,
        },
      });
    }
    if (aiStream && typeof aiStream.response === 'string') {
      return jsonResponse({ response: aiStream.response }, 200);
    }
    return jsonResponse({ error: 'invalid_ai_response' }, 502);
  };
}

export default {
  fetch: createRagWorkerHandler(),
};
