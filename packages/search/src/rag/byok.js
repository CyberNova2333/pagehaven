// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Pagehaven · 页间 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
// 前端 BYOK（自带 OpenAI-Compatible 模型密钥）：独立存储键（绝不混入 reading-backup）、SSE 流式回答与防 XSS 引用渲染。

export const BYOK_STORAGE_KEY = 'pagehaven:rag-byok';
const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]', '::1']);
const VALID_CITE_URL_RE = /^\/[a-z0-9][a-z0-9-]{0,62}\/[a-z0-9][a-z0-9-]{0,62}\/[a-z0-9][a-z0-9-]{0,62}\/#p\d+(?:b\d+)?$/;

/**
 * 校验并规范化 OpenAI-Compatible Chat Completions 接口地址。
 * @param {string} rawUrl
 */
export function validateByokEndpoint(rawUrl) {
  const text = String(rawUrl ?? '').trim();
  if (!text) throw new Error('请填写模型接口地址（例如 https://api.openai.com/v1）');
  let url;
  try {
    url = new URL(text);
  } catch {
    throw new Error('模型接口地址不是合法的 URL');
  }
  if (url.username || url.password) throw new Error('模型接口地址不能包含用户名或密码');
  const isHttps = url.protocol === 'https:';
  const isLoopbackHttp = url.protocol === 'http:' && LOOPBACK_HOSTS.has(url.hostname.toLowerCase());
  if (!isHttps && !isLoopbackHttp) {
    throw new Error('远程模型接口必须使用 HTTPS（本机测试可使用 http://127.0.0.1 或 localhost）');
  }
  const cleanPath = url.pathname.replace(/\/+$/, '');
  if (!cleanPath) url.pathname = '/v1/chat/completions';
  else if (cleanPath === '/v1') url.pathname = '/v1/chat/completions';
  return url.toString();
}

export function isLoopbackEndpoint(endpointUrl) {
  try {
    const url = new URL(endpointUrl);
    return LOOPBACK_HOSTS.has(url.hostname.toLowerCase());
  } catch {
    return false;
  }
}

/**
 * 读取 BYOK 配置，优先 sessionStorage，其次显式勾选记住的 localStorage。
 */
export function loadByokSettings({ sessionStorage = globalThis.sessionStorage, localStorage = globalThis.localStorage } = {}) {
  for (const [storage, remember] of [[sessionStorage, false], [localStorage, true]]) {
    if (!storage) continue;
    try {
      const raw = storage.getItem(BYOK_STORAGE_KEY);
      if (!raw) continue;
      const parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== 'object') continue;
      return {
        endpoint: typeof parsed.endpoint === 'string' ? parsed.endpoint : '',
        apiKey: typeof parsed.apiKey === 'string' ? parsed.apiKey : '',
        model: typeof parsed.model === 'string' ? parsed.model : '',
        remember: Boolean(parsed.remember ?? remember),
      };
    } catch {
      /* 存储受限或坏数据直接忽略 */
    }
  }
  return { endpoint: '', apiKey: '', model: '', remember: false };
}

export function saveByokSettings(settings, { sessionStorage = globalThis.sessionStorage, localStorage = globalThis.localStorage } = {}) {
  const payload = JSON.stringify({
    endpoint: String(settings.endpoint ?? '').trim(),
    apiKey: String(settings.apiKey ?? ''),
    model: String(settings.model ?? '').trim(),
    remember: Boolean(settings.remember),
  });
  const target = settings.remember ? localStorage : sessionStorage;
  const other = settings.remember ? sessionStorage : localStorage;
  try {
    other?.removeItem?.(BYOK_STORAGE_KEY);
  } catch { /* ignore */ }
  if (!target?.setItem) throw new Error('当前浏览器存储不可用');
  target.setItem(BYOK_STORAGE_KEY, payload);
}

export function clearByokSettings({ sessionStorage = globalThis.sessionStorage, localStorage = globalThis.localStorage } = {}) {
  for (const storage of [sessionStorage, localStorage]) {
    try {
      storage?.removeItem?.(BYOK_STORAGE_KEY);
    } catch { /* ignore */ }
  }
}

function parseSseDataLines(chunkText, state) {
  state.buffer += chunkText;
  const events = [];
  let newlineIdx;
  while ((newlineIdx = state.buffer.indexOf('\n')) !== -1) {
    const line = state.buffer.slice(0, newlineIdx).replace(/\r$/, '');
    state.buffer = state.buffer.slice(newlineIdx + 1);
    if (!line.startsWith('data:')) continue;
    const data = line.slice(5).trim();
    if (!data) continue;
    if (data === '[DONE]') {
      state.done = true;
      continue;
    }
    try {
      const json = JSON.parse(data);
      const delta = json?.choices?.[0]?.delta?.content ?? json?.choices?.[0]?.message?.content ?? '';
      if (typeof delta === 'string' && delta) events.push(delta);
    } catch {
      /* 忽略非 JSON SSE 注释或心跳帧 */
    }
  }
  return events;
}

/**
 * 通过浏览器直连 OpenAI-Compatible API 进行流式问答。
 *
 * @param {{ endpoint: string, apiKey?: string, model: string, messages: object[], fetchImpl?: typeof fetch, signal?: AbortSignal, onDelta?: (delta: string, fullText: string) => void }} opts
 */
export async function streamByokAnswer({
  endpoint,
  apiKey = '',
  model,
  messages,
  fetchImpl = fetch,
  signal,
  onDelta,
}) {
  const url = validateByokEndpoint(endpoint);
  const modelName = String(model ?? '').trim();
  if (!modelName) throw new Error('请填写模型名称（例如 gpt-4o-mini / deepseek-chat）');
  const trimmedKey = String(apiKey ?? '').trim();
  if (!trimmedKey && !isLoopbackEndpoint(url)) {
    throw new Error('请填写 API Key（本机环回接口可留空）');
  }

  const headers = { 'Content-Type': 'application/json' };
  if (trimmedKey) headers.Authorization = `Bearer ${trimmedKey}`;

  let res;
  try {
    res = await fetchImpl(url, {
      method: 'POST',
      headers,
      body: JSON.stringify({ model: modelName, messages, stream: true, temperature: 0.2 }),
      signal,
    });
  } catch (err) {
    if (err?.name === 'AbortError') throw err;
    throw new Error('无法连接模型接口：请检查地址、网络或目标服务是否支持浏览器跨域（CORS）请求', { cause: err });
  }

  if (!res.ok) {
    let hint = `模型接口返回 HTTP ${res.status}`;
    if (res.status === 401 || res.status === 403) hint = '模型接口鉴权失败（HTTP 401/403），请核对 API Key';
    else if (res.status === 429) hint = '模型接口触发限流（HTTP 429），请稍后重试';
    throw new Error(hint);
  }

  const contentType = res.headers?.get('content-type')?.toLowerCase() ?? '';
  if (contentType.includes('application/json') || !res.body?.getReader) {
    const json = await res.json();
    const content = json?.choices?.[0]?.message?.content ?? '';
    if (typeof content !== 'string') throw new Error('模型响应格式不含有效文本');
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
      const text = decoder.decode(value, { stream: true });
      for (const delta of parseSseDataLines(text, state)) {
        fullText += delta;
        onDelta?.(delta, fullText);
      }
      if (state.done) break;
    }
    const rest = decoder.decode();
    if (rest) {
      for (const delta of parseSseDataLines(rest + '\n', state)) {
        fullText += delta;
        onDelta?.(delta, fullText);
      }
    }
  } finally {
    reader.releaseLock();
  }
  return fullText;
}

/**
 * 纯 DOM 文本节点渲染带安全站内出处链接的回答（绝不使用 innerHTML）。
 *
 * @param {HTMLElement} container
 * @param {string} text
 * @param {{ index: number, url: string, seriesTitle?: string, chapterTitle?: string, pageLabel?: string }[]} citations
 * @param {Document} [doc]
 */
export function renderCitedAnswer(container, text, citations = [], doc = container?.ownerDocument ?? globalThis.document) {
  if (!container) return;
  while (container.firstChild) container.removeChild(container.firstChild);
  const byIndex = new Map();
  for (const c of citations) {
    if (Number.isInteger(c?.index) && typeof c?.url === 'string' && VALID_CITE_URL_RE.test(c.url)) {
      byIndex.set(c.index, c);
    }
  }

  const content = String(text ?? '');
  const citeRe = /\[(\d+)\]/g;
  let last = 0;
  for (const match of content.matchAll(citeRe)) {
    const start = match.index ?? 0;
    if (start > last) container.appendChild(doc.createTextNode(content.slice(last, start)));
    const num = Number(match[1]);
    const cite = byIndex.get(num);
    if (cite) {
      const a = doc.createElement('a');
      a.href = cite.url;
      a.className = 'rag-cite';
      a.textContent = `[${num}]`;
      const desc = [cite.seriesTitle, cite.chapterTitle, cite.pageLabel].filter(Boolean).join(' · ');
      if (desc) a.title = desc;
      container.appendChild(a);
    } else {
      container.appendChild(doc.createTextNode(match[0]));
    }
    last = start + match[0].length;
  }
  if (last < content.length) container.appendChild(doc.createTextNode(content.slice(last)));
}
