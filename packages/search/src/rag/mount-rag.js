// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Pagehaven · 页间 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
// RAG 工作台页面挂载（仅在开启 features.rag 且用户切换到 #rag 标签时动态初始化）。
import { loadSearchResources } from '../resources.js';
import { buildRagPrompt } from './prompt.js';
import {
  clearByokSettings,
  loadByokSettings,
  renderCitedAnswer,
  saveByokSettings,
  streamByokAnswer,
} from './byok.js';
import { buildSpoilerAllowlist, readOrderedChapterKeysBySeries } from './spoiler.js';
import { queryRag } from './engine.js';
import { streamEdgeAnswer } from './edge.js';

/**
 * @param {{ document?: Document, location?: Location, fetchImpl?: typeof fetch,
 *   sessionStorage?: Storage, localStorage?: Storage, navigator?: Navigator, cachesImpl?: CacheStorage }} [deps]
 */
export function mountRag({
  document: doc = globalThis.document,
  location = globalThis.location,
  fetchImpl = globalThis.fetch,
  sessionStorage = globalThis.sessionStorage,
  localStorage = globalThis.localStorage,
  navigator = globalThis.navigator,
  cachesImpl = globalThis.caches,
} = {}) {
  const configEl = doc?.getElementById?.('search-config');
  const form = doc?.getElementById?.('rag-form');
  const input = doc?.getElementById?.('rag-input');
  const status = doc?.getElementById?.('rag-status');
  const results = doc?.getElementById?.('rag-results');
  if (!configEl || !form || !input || !status || !results) return null;

  const config = JSON.parse(configEl.textContent);
  if (!config.features?.rag) return null;

  const series = doc.getElementById('rag-series');
  const spoilerToggle = doc.getElementById('rag-spoiler');
  const actions = doc.getElementById('rag-actions');
  const copyBtn = doc.getElementById('rag-copy-btn');
  const copyFallback = doc.getElementById('rag-copy-fallback');
  const askBtn = doc.getElementById('rag-ask-btn');
  const stopBtn = doc.getElementById('rag-stop-btn');
  const answerEl = doc.getElementById('rag-answer');
  const vectorEnableBtn = doc.getElementById('rag-vector-enable');
  const vectorStatus = doc.getElementById('rag-vector-status');

  const endpointInput = doc.getElementById('rag-byok-endpoint');
  const apiKeyInput = doc.getElementById('rag-byok-key');
  const modelInput = doc.getElementById('rag-byok-model');
  const rememberInput = doc.getElementById('rag-byok-remember');
  const saveByokBtn = doc.getElementById('rag-byok-save');
  const clearByokBtn = doc.getElementById('rag-byok-clear');
  const byokStatus = doc.getElementById('rag-byok-status');

  const coverage = config.coverage;
  const noText = coverage && (coverage.withText === 0 || coverage.boxes === 0) && !(config.rag?.annotatedPages > 0);
  const emptyMessage = coverage?.chapters === 0
    ? '当前还没有作品，内容发布后即可使用剧情问答。'
    : '当前尚未收录可检索的台词，作品和漫画仍可正常浏览。';

  const setStatus = (text) => { status.textContent = text; };
  const setVectorStatus = (text) => { if (vectorStatus) vectorStatus.textContent = text; };
  const setByokStatus = (text) => { if (byokStatus) byokStatus.textContent = text; };

  const initialByok = loadByokSettings({ sessionStorage, localStorage });
  if (endpointInput) endpointInput.value = initialByok.endpoint;
  if (apiKeyInput) apiKeyInput.value = initialByok.apiKey;
  if (modelInput) modelInput.value = initialByok.model;
  if (rememberInput) rememberInput.checked = initialByok.remember;

  const controller = new AbortController();
  let destroyed = false;
  let dbPromise = null;
  let loadedDb = null;
  let vectorPromise = null;
  let vectorConfirmed = (config.rag?.embedding?.provider ?? 'local-hash') !== 'onnx-cdn';
  let activeStream = null;
  let querySeq = 0;
  let lastQuestion = '';
  let lastChunks = [];
  let lastPrompt = null;

  const semanticEnabled = Boolean(config.features?.semantic_search && config.rag?.release);
  const edgeFunctionEnabled = Boolean(config.features?.rag_function && config.rag?.function_api_path);
  if (vectorEnableBtn) {
    vectorEnableBtn.hidden = !(semanticEnabled && !vectorConfirmed);
  }
  if (vectorStatus) {
    if (!config.features?.semantic_search) setVectorStatus('当前为纯静态词法剧情检索模式。');
    else if (!config.rag?.release) setVectorStatus('语义向量索引尚未构建，当前自动使用词法检索。');
    else if (!vectorConfirmed) setVectorStatus('已就绪自托管语义模型（按需下载后启用混合检索）。');
    else if (edgeFunctionEnabled) setVectorStatus('混合语义检索已就绪（优先边缘推理，不可用时自动退回浏览器本地）。');
    else setVectorStatus('混合语义检索已就绪（按需加载向量索引）。');
  }

  function getDb() {
    if (!dbPromise) {
      const attempt = loadSearchResources({ config, fetchImpl, signal: controller.signal })
        .then(({ db }) => {
          if (controller.signal.aborted) {
            db.close();
            controller.signal.throwIfAborted();
          }
          loadedDb = db;
          return db;
        })
        .catch((err) => {
          if (dbPromise === attempt) dbPromise = null;
          throw err;
        });
      dbPromise = attempt;
    }
    return dbPromise;
  }

  function getVectorRuntime() {
    if (!semanticEnabled || !vectorConfirmed) return Promise.resolve(null);
    if (!vectorPromise) {
      const attempt = Promise.all([
        import('./vector-load.js'),
        import('./onnx-embedder.js'),
      ]).then(async ([{ loadRagIndex }, { createQueryEmbedder }]) => {
        const ragIndex = await loadRagIndex({ config, fetchImpl, signal: controller.signal });
        const embedQuery = await createQueryEmbedder({
          config,
          ragMeta: ragIndex.meta,
          fetchImpl,
          cachesImpl,
          apiKey: apiKeyInput?.value?.trim() ?? '',
          signal: controller.signal,
        });
        setVectorStatus(`混合检索已连接（${ragIndex.mode === 'ivf-range' ? 'IVF Range 分块' : 'SQ8 向量'}）。`);
        return { ragIndex, embedQuery };
      }).catch((err) => {
        if (vectorPromise === attempt) vectorPromise = null;
        throw err;
      });
      vectorPromise = attempt;
    }
    return vectorPromise;
  }

  function renderChunks(chunks) {
    while (results.firstChild) results.removeChild(results.firstChild);
    for (let i = 0; i < chunks.length; i++) {
      const chunk = chunks[i];
      const li = doc.createElement('li');
      const head = doc.createElement('div');
      head.className = 'rag-hit-head';
      const link = doc.createElement('a');
      link.href = chunk.url;
      const pageLabel = chunk.startPage === chunk.endPage
        ? `第 ${chunk.startPage} 页`
        : `第 ${chunk.startPage}–${chunk.endPage} 页`;
      link.textContent = `[${i + 1}] ${chunk.seriesTitle} · ${chunk.chapterTitle} · ${pageLabel}`;
      const badge = doc.createElement('small');
      badge.className = 'rag-hit-source';
      badge.textContent = chunk.source === 'hybrid' ? ' 混合命中' : chunk.source === 'vector' ? ' 语义命中' : ' 词法命中';
      head.append(link, badge);

      const snippet = doc.createElement('p');
      snippet.className = 'rag-hit-snippet';
      snippet.textContent = chunk.boxRefs?.map((b) => b.text).join(' / ')
        || chunk.annotationRefs?.map((a) => `[画面] ${a.text}`).join(' / ')
        || chunk.text;
      li.append(head, snippet);
      results.appendChild(li);
    }
  }

  function clearAnswer() {
    if (answerEl) {
      while (answerEl.firstChild) answerEl.removeChild(answerEl.firstChild);
      answerEl.hidden = true;
    }
    if (copyFallback) {
      copyFallback.value = '';
      copyFallback.hidden = true;
    }
  }

  async function retrieve(event) {
    event?.preventDefault?.();
    if (destroyed) return [];
    activeStream?.abort();
    activeStream = null;
    clearAnswer();

    const question = input.value.trim();
    const seq = ++querySeq;

    if (noText) {
      setStatus(emptyMessage);
      return [];
    }
    if (!question) {
      setStatus('请输入你想查找的剧情或问题，例如“灯塔和回港信号”。');
      return [];
    }

    lastQuestion = question;
    setStatus('正在加载检索数据并匹配剧情片段……');
    if (actions) actions.hidden = true;

    try {
      const [db, vecResult] = await Promise.all([
        getDb(),
        getVectorRuntime().catch((err) => ({ error: err })),
      ]);
      if (seq !== querySeq || destroyed) return [];

      let allowedChapters = null;
      let spoilerInfo = null;
      if (spoilerToggle?.checked) {
        const ordered = readOrderedChapterKeysBySeries(db);
        spoilerInfo = buildSpoilerAllowlist(localStorage, ordered);
        allowedChapters = spoilerInfo.allowlist;
      }

      const ragIndex = vecResult && !vecResult.error ? vecResult.ragIndex : null;
      const embedQuery = vecResult && !vecResult.error ? vecResult.embedQuery : null;

      const out = await queryRag({
        db,
        ragIndex,
        embedQuery,
        query: question,
        seriesId: series?.value ?? '',
        allowedChapters,
        limit: 6,
        windowRadius: Math.max(0, (config.rag?.window_pages ?? 2) - 1),
      });
      if (seq !== querySeq || destroyed) return [];

      if (vecResult?.error) setVectorStatus(`向量索引未启用（${vecResult.error.message}），已降级词法检索。`);
      else if (out.vectorNotice) setVectorStatus(`向量检索提示：${out.vectorNotice}`);

      lastChunks = out.chunks;
      lastPrompt = buildRagPrompt(question, out.chunks);
      renderChunks(out.chunks);
      if (actions) actions.hidden = out.chunks.length === 0;

      const spoilerSuffix = spoilerInfo
        ? `（防剧透已开启${out.filteredSpoilerCount ? `，已隐藏 ${out.filteredSpoilerCount} 话未读剧情` : ''}）`
        : '';
      if (out.chunks.length === 0) {
        setStatus(
          spoilerInfo && spoilerInfo.readSeriesCount === 0
            ? '防剧透已开启且当前没有本地阅读进度，因此未展示未读章节；关闭防剧透或先阅读对应章节后再试。'
            : `没有找到匹配的漫画剧情摘录${spoilerSuffix}。`,
        );
      } else {
        setStatus(`找到 ${out.chunks.length} 段相关剧情摘录${spoilerSuffix}。`);
      }
      return out.chunks;
    } catch (err) {
      if (seq !== querySeq || destroyed) return [];
      setStatus(`剧情检索暂不可用：${err?.message ?? err}`);
      return [];
    }
  }

  async function handleCopy() {
    if (!lastPrompt) lastPrompt = buildRagPrompt(lastQuestion || input.value, lastChunks);
    try {
      if (navigator?.clipboard?.writeText) {
        await navigator.clipboard.writeText(lastPrompt.copyText);
        setStatus('已复制带原漫出处的提问包，可粘贴到任意 AI 工具。');
        return;
      }
    } catch { /* 剪贴板权限受限时展示可复制文本框 */ }
    if (copyFallback) {
      copyFallback.value = lastPrompt.copyText;
      copyFallback.hidden = false;
      copyFallback.focus?.();
      copyFallback.select?.();
      setStatus('已展开提问包文本，请手动复制。');
    }
  }

  async function handleAsk() {
    if (!lastChunks.length) {
      const found = await retrieve();
      if (!found.length) return;
    }
    if (!lastPrompt) lastPrompt = buildRagPrompt(lastQuestion, lastChunks);
    activeStream?.abort();
    const runController = new AbortController();
    activeStream = runController;
    const signal = AbortSignal.any([controller.signal, runController.signal]);

    if (askBtn) askBtn.disabled = true;
    if (stopBtn) stopBtn.hidden = false;
    const useByok = Boolean(endpointInput?.value?.trim());
    const useEdge = !useByok && edgeFunctionEnabled;
    if (answerEl) {
      answerEl.hidden = false;
      answerEl.textContent = useEdge
        ? '正在请求边缘 AI 推理并生成回答……'
        : '正在请求你的模型接口并生成回答……';
    }

    try {
      const full = useEdge
        ? await streamEdgeAnswer({
            apiPath: config.rag.function_api_path,
            question: lastQuestion || input.value.trim(),
            chunks: lastChunks,
            fetchImpl,
            signal,
            onDelta(_delta, textSoFar) {
              if (!destroyed && answerEl) renderCitedAnswer(answerEl, textSoFar, lastPrompt.citations, doc);
            },
          })
        : await streamByokAnswer({
            endpoint: endpointInput?.value ?? '',
            apiKey: apiKeyInput?.value ?? '',
            model: modelInput?.value ?? '',
            messages: lastPrompt.messages,
            fetchImpl,
            signal,
            onDelta(_delta, textSoFar) {
              if (!destroyed && answerEl) renderCitedAnswer(answerEl, textSoFar, lastPrompt.citations, doc);
            },
          });
      if (!destroyed && answerEl) renderCitedAnswer(answerEl, full, lastPrompt.citations, doc);
      setStatus('AI 回答生成完成，点击 [编号] 可直达原漫页码。');
    } catch (err) {
      if (err?.name === 'AbortError') setStatus('已停止生成。');
      else if (useEdge) {
        if (answerEl) answerEl.hidden = true;
        setStatus(`边缘 AI 暂不可用（${err?.message ?? err}）；可直接点击「复制带出处提问包」或填写自带模型接口（BYOK）。`);
      } else setStatus(`生成失败：${err?.message ?? err}`);
    } finally {
      if (activeStream === runController) activeStream = null;
      if (askBtn) askBtn.disabled = false;
      if (stopBtn) stopBtn.hidden = true;
    }
  }

  function handleSaveByok() {
    try {
      saveByokSettings({
        endpoint: endpointInput?.value ?? '',
        apiKey: apiKeyInput?.value ?? '',
        model: modelInput?.value ?? '',
        remember: Boolean(rememberInput?.checked),
      }, { sessionStorage, localStorage });
      setByokStatus(rememberInput?.checked
        ? '已保存到本机 localStorage（不会进入书架备份）。'
        : '已保存到当前标签页会话（关闭标签页后自动清除）。');
    } catch (err) {
      setByokStatus(`保存失败：${err?.message ?? err}`);
    }
  }

  function handleClearByok() {
    clearByokSettings({ sessionStorage, localStorage });
    if (endpointInput) endpointInput.value = '';
    if (apiKeyInput) apiKeyInput.value = '';
    if (modelInput) modelInput.value = '';
    if (rememberInput) rememberInput.checked = false;
    setByokStatus('已清除保存的模型接口配置与密钥。');
  }

  function handleEnableVector() {
    vectorConfirmed = true;
    if (vectorEnableBtn) vectorEnableBtn.hidden = true;
    setVectorStatus('正在按需下载并校验自托管向量模型……');
    void getVectorRuntime().catch((err) => {
      vectorConfirmed = false;
      if (vectorEnableBtn) vectorEnableBtn.hidden = false;
      setVectorStatus(`模型加载失败：${err?.message ?? err}`);
    });
  }

  function handleStop() {
    activeStream?.abort();
  }

  function handleSpoilerChange() {
    if (input.value.trim()) void retrieve();
  }

  form.addEventListener('submit', retrieve);
  series?.addEventListener('change', retrieve);
  spoilerToggle?.addEventListener('change', handleSpoilerChange);
  copyBtn?.addEventListener('click', handleCopy);
  askBtn?.addEventListener('click', handleAsk);
  stopBtn?.addEventListener('click', handleStop);
  saveByokBtn?.addEventListener('click', handleSaveByok);
  clearByokBtn?.addEventListener('click', handleClearByok);
  vectorEnableBtn?.addEventListener('click', handleEnableVector);

  if (noText) setStatus(emptyMessage);
  else {
    const qParam = new URLSearchParams(location?.search ?? '').get('q');
    if (qParam && !input.value) input.value = qParam;
  }

  return {
    retrieve,
    destroy() {
      destroyed = true;
      querySeq += 1;
      activeStream?.abort();
      controller.abort();
      form.removeEventListener('submit', retrieve);
      series?.removeEventListener('change', retrieve);
      spoilerToggle?.removeEventListener('change', handleSpoilerChange);
      copyBtn?.removeEventListener('click', handleCopy);
      askBtn?.removeEventListener('click', handleAsk);
      stopBtn?.removeEventListener('click', handleStop);
      saveByokBtn?.removeEventListener('click', handleSaveByok);
      clearByokBtn?.removeEventListener('click', handleClearByok);
      vectorEnableBtn?.removeEventListener('click', handleEnableVector);
      loadedDb?.close();
      loadedDb = null;
      dbPromise = null;
      vectorPromise = null;
    },
  };
}
