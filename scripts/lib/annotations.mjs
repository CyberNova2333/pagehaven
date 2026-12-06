// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Pagehaven · 页间 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
// 可选画面理解标注草稿与人工校对导入门禁：草稿只写 OUT_DIR，只有 --accept-reviewed 才写 data/annotations。
import { createHash } from 'node:crypto';
import { access, mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { CHAPTER_KEY_RE, PageAnnotationSchema, parseChapterAnnotation } from '@gallery/core';
import { loadGallery } from './data.mjs';
import { downloadOcrImage } from './ocr.mjs';
import { DATA_DIR, OUT_DIR } from './paths.mjs';

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]', '::1']);
const VLM_TIMEOUT_MS = 60_000;
const json = (value) => JSON.stringify(value, null, 2) + '\n';
const exists = async (file) => {
  try { await access(file); return true; }
  catch (error) { if (error.code === 'ENOENT') return false; throw error; }
};
const htmlEscape = (value) => String(value).replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch]);

/** 参数解析（剥离 pnpm 透传前导 `--`）。 */
export function parseAnnotationArgs(argv = process.argv.slice(2)) {
  const args = argv[0] === '--' ? argv.slice(1) : argv;
  const { values } = parseArgs({
    args,
    options: {
      'accept-reviewed': { type: 'boolean', default: false },
      'with-images': { type: 'boolean', default: false },
      vlm: { type: 'boolean', default: false },
      help: { type: 'boolean', default: false },
    },
    allowPositionals: false,
    strict: true,
  });
  if (values['accept-reviewed'] && (values.vlm || values['with-images'])) {
    throw new Error('--accept-reviewed 只能单独使用，不能同时传 --vlm 或 --with-images');
  }
  return {
    acceptReviewed: values['accept-reviewed'],
    withImages: values['with-images'],
    useVlm: values.vlm,
    help: values.help,
  };
}

/** 强制显式指定 CHAPTERS，拒绝空入参、越界或路径穿越并去重。 */
export function requireAnnotationChapters(value) {
  const chapters = Array.isArray(value)
    ? value
    : String(value ?? '').split(',').map((key) => key.trim()).filter(Boolean);
  if (!chapters.length) {
    throw new Error('画面标注必须显式设置 CHAPTERS，格式为 <series>/<issue>/<chapter>，多话用逗号分隔');
  }
  for (const key of chapters) {
    if (!CHAPTER_KEY_RE.test(key)) throw new Error(`无效 CHAPTERS：${key}`);
  }
  return [...new Set(chapters)];
}

export function validateVlmEndpoint(rawUrl) {
  const text = String(rawUrl ?? '').trim();
  if (!text) throw new Error('启用 --vlm 需要配置 VLM_ENDPOINT（HTTPS 或本机环回 HTTP 地址）');
  let url;
  try {
    url = new URL(text);
  } catch (err) {
    throw new Error('VLM_ENDPOINT 不是合法的 URL', { cause: err });
  }
  if (url.username || url.password) throw new Error('VLM_ENDPOINT 不能包含用户名或密码');
  const isHttps = url.protocol === 'https:';
  const isLoopback = url.protocol === 'http:' && LOOPBACK_HOSTS.has(url.hostname.toLowerCase());
  if (!isHttps && !isLoopback) throw new Error('远程 VLM_ENDPOINT 必须使用 HTTPS（本机测试可用 127.0.0.1/localhost）');
  const cleanPath = url.pathname.replace(/\/+$/, '');
  if (!cleanPath) url.pathname = '/v1/chat/completions';
  else if (cleanPath === '/v1') url.pathname = '/v1/chat/completions';
  return url.toString();
}

async function loadLocalPageWebp({ imagesDir, key, expectedHash }) {
  const file = join(resolve(imagesDir), key);
  const bytes = await readFile(file);
  if (bytes.length < 12 || bytes.toString('ascii', 0, 4) !== 'RIFF' || bytes.toString('ascii', 8, 12) !== 'WEBP') {
    throw new Error(`${key} 不是有效的 WebP 图片`);
  }
  if (expectedHash && createHash('sha256').update(bytes).digest('hex').slice(0, 12) !== expectedHash) {
    throw new Error(`${key} 摘要与元数据 ${expectedHash} 不一致`);
  }
  return bytes;
}

function stripJsonFence(text) {
  const trimmed = String(text ?? '').trim();
  const fenced = /^```(?:json)?\s*([\s\S]*?)\s*```$/i.exec(trimmed);
  return fenced ? fenced[1].trim() : trimmed;
}

/**
 * 调用 OpenAI-Compatible Vision 接口为单页生成待人工校对的画面标注草稿。
 */
export async function draftPageWithVlm({
  imageBytes,
  page,
  chapter,
  endpoint,
  model,
  apiKey = '',
  fetchImpl = fetch,
}) {
  const targetUrl = validateVlmEndpoint(endpoint);
  const modelName = String(model ?? '').trim();
  if (!modelName) throw new Error('启用 --vlm 需要配置 VLM_MODEL');
  const isLoopback = LOOPBACK_HOSTS.has(new URL(targetUrl).hostname.toLowerCase());
  const trimmedKey = String(apiKey ?? '').trim();
  if (!trimmedKey && !isLoopback) throw new Error('远程 VLM 接口必须设置 VLM_API_KEY');

  const linesText = page.boxes?.length
    ? page.boxes.map((b) => `- ${b.t}`).join('\n')
    : '（本页无台词气泡）';
  const prompt = [
    `作品/章节：${chapter.title}（${chapter.key}） 第 ${page.n} 页`,
    `既有台词：\n${linesText}`,
    '请仅返回严格 JSON 对象，字段如下：',
    '{"summary":"一两句客观描述画面动作、构图与发生事件","characters":["角色名"],"setting":"时间与地点","mood":"画面情绪","tags":["主题标签"],"notes":"无台词细节或关键伏笔（可空）"}',
  ].join('\n\n');

  const headers = { 'Content-Type': 'application/json' };
  if (trimmedKey) headers.Authorization = `Bearer ${trimmedKey}`;
  const b64 = Buffer.from(imageBytes).toString('base64');

  const res = await fetchImpl(targetUrl, {
    method: 'POST',
    headers,
    signal: AbortSignal.timeout(VLM_TIMEOUT_MS),
    body: JSON.stringify({
      model: modelName,
      temperature: 0.1,
      messages: [
        { role: 'system', content: '你是谨慎的漫画画面校对助手。只描述图中明确可见的内容，输出合法 JSON。' },
        {
          role: 'user',
          content: [
            { type: 'text', text: prompt },
            { type: 'image_url', image_url: { url: `data:image/webp;base64,${b64}` } },
          ],
        },
      ],
    }),
  });
  if (!res.ok) throw new Error(`VLM 接口返回 HTTP ${res.status}`);
  const payload = await res.json();
  const content = payload?.choices?.[0]?.message?.content;
  if (typeof content !== 'string' || !content.trim()) throw new Error('VLM 响应缺少有效文本');
  let parsed;
  try {
    parsed = JSON.parse(stripJsonFence(content));
  } catch (err) {
    throw new Error('VLM 返回内容不是合法 JSON', { cause: err });
  }
  return PageAnnotationSchema.parse({ ...parsed, n: page.n });
}

/**
 * 生成离线静态人工校对 HTML（零外部脚本，保留原有对照台词）。
 */
export function renderAnnotationReview(annotation, chapter, { hasImages = false } = {}) {
  const name = chapter.key.split('/').at(-1);
  const byN = new Map((annotation.pages ?? []).map((p) => [p.n, p]));
  const pagesHtml = chapter.pages.map((meta) => {
    const ann = byN.get(meta.n) ?? { n: meta.n, summary: '', characters: [], setting: '', mood: '', tags: [], notes: '' };
    const boxesHtml = meta.boxes?.length
      ? `<ul>${meta.boxes.map((b) => `<li><b>#${b.i}</b> ${htmlEscape(b.t)}</li>`).join('')}</ul>`
      : '<p class="muted">（无台词气泡——特别适合补全画面动作/场景说明）</p>';
    const imgHtml = hasImages
      ? `<div class="frame"><img src="${htmlEscape(name)}.images/${meta.n}.webp" width="${meta.w}" height="${meta.h}" alt="第 ${meta.n} 页" loading="lazy"></div>`
      : '';
    const chars = ann.characters?.length ? ann.characters.map(htmlEscape).join('、') : '—';
    const tags = ann.tags?.length ? ann.tags.map(htmlEscape).join('、') : '—';
    return `<section><h2>第 ${meta.n} 页</h2>${imgHtml}<div class="cols"><div><h3>既有台词</h3>${boxesHtml}</div><div><h3>画面标注草稿</h3><dl><dt>summary</dt><dd>${htmlEscape(ann.summary || '（待补充）')}</dd><dt>characters</dt><dd>${chars}</dd><dt>setting</dt><dd>${htmlEscape(ann.setting || '—')}</dd><dt>mood</dt><dd>${htmlEscape(ann.mood || '—')}</dd><dt>tags</dt><dd>${tags}</dd><dt>notes</dt><dd>${htmlEscape(ann.notes || '—')}</dd></dl></div></div></section>`;
  }).join('\n');

  return `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="referrer" content="no-referrer"><title>${htmlEscape(chapter.title)} · 画面标注待校对</title><style>body{max-width:68rem;margin:auto;padding:1rem;font:15px/1.6 system-ui}section{border-top:1px solid #ddd;padding:1.2rem 0}.cols{display:grid;grid-template-columns:repeat(auto-fit,minmax(16rem,1fr));gap:1rem}.frame img{max-width:100%;height:auto;border:1px solid #ddd}dt{font-weight:600;margin-top:.5rem}dd{margin:.1rem 0 0 .8rem;white-space:pre-wrap}.muted{color:#666}</style><h1>${htmlEscape(chapter.title)}：画面标注待校对（未入库）</h1><p>本草稿尚未纳入检索。请核对或编辑同名 JSON 文件的每页字段，确认无幻觉后把顶层 <code>reviewed</code> 改为 <code>true</code>，放入 <code>data/raw/annotations/${htmlEscape(chapter.key)}.json</code>，再运行 <code>pnpm run ingest:annotations -- --accept-reviewed</code>。</p>${pagesHtml}</html>\n`;
}

/** 验收并规范化人工已校对的标注文件（强制 reviewed=true 且页码完整覆盖章节）。 */
export function validateReviewedAnnotation(raw, chapter) {
  const ann = parseChapterAnnotation(raw, { source: chapter.key });
  if (ann.chapter !== chapter.key) throw new Error('校对稿 chapter 与所选章节不一致');
  if (!ann.reviewed) throw new Error('校对稿 reviewed 必须为 true 才能正式导入');
  const actualPages = new Set(ann.pages.map((p) => p.n));
  if (actualPages.size !== chapter.pages.length || chapter.pages.some((p) => !actualPages.has(p.n))) {
    throw new Error('校对稿页码必须与元数据完全一致；空白无需补充的页可保留空 summary');
  }
  ann.pages = [...ann.pages].sort((a, b) => a.n - b.n).map((p) => ({
    n: p.n,
    summary: p.summary.trim(),
    characters: p.characters,
    setting: p.setting.trim(),
    mood: p.mood.trim(),
    tags: p.tags,
    notes: p.notes.trim(),
  }));
  return ann;
}

async function writeReviewReport(reviewDir, result) {
  await mkdir(reviewDir, { recursive: true });
  await writeFile(join(reviewDir, 'report.json'), json(result));
  const lines = [
    '画面理解标注待校对产物（未纳入检索或站点）',
    `新草稿 ${result.drafts.length} 话；已有正式标注跳过 ${result.skipped.length} 话；错误 ${result.errors.length} 条。`,
    '校对后请将顶层 reviewed 改为 true，复制到 data/raw/annotations/<series>/<issue>/<chapter>.json 后运行 --accept-reviewed。',
    ...result.warnings.map((m) => `提示：${m}`),
    ...result.errors.map((m) => `错误：${m}`),
  ];
  await writeFile(join(reviewDir, 'README.txt'), lines.join('\n') + '\n');
}

/**
 * 执行画面标注草稿生成或已校对稿正式导入。
 */
export async function ingestAnnotations({
  dataDir = DATA_DIR,
  outDir = OUT_DIR,
  chapters,
  config,
  acceptReviewed = false,
  withImages = false,
  useVlm = false,
  imagesDir = null,
  vlm = null,
  fetchImpl = fetch,
} = {}) {
  const selected = requireAnnotationChapters(chapters);
  const gallery = await loadGallery({ dataDir, imagePrefix: config?.images?.prefix || 'img/' });
  const byKey = new Map(gallery.chapters.map((ch) => [ch.key, ch]));
  for (const key of selected) {
    if (!byKey.has(key)) throw new Error(`元数据中没有章节：${key}`);
  }

  const result = { drafts: [], accepted: [], skipped: [], warnings: [], errors: [] };
  const todo = [];
  for (const key of selected) {
    const target = join(dataDir, 'annotations', ...key.split('/')) + '.json';
    if (await exists(target)) {
      result.skipped.push(key);
    } else {
      todo.push(byKey.get(key));
    }
  }

  const reviewDir = join(outDir, 'annotations-review');
  if (!todo.length) {
    if (!acceptReviewed) await writeReviewReport(reviewDir, result);
    return result;
  }

  if (!acceptReviewed && useVlm) {
    validateVlmEndpoint(vlm?.endpoint);
    if (!String(vlm?.model ?? '').trim()) throw new Error('启用 --vlm 需要配置 VLM_MODEL');
    const isLoop = LOOPBACK_HOSTS.has(new URL(validateVlmEndpoint(vlm.endpoint)).hostname.toLowerCase());
    if (!String(vlm?.apiKey ?? '').trim() && !isLoop) throw new Error('远程 VLM 接口必须设置 VLM_API_KEY');
  }

  for (const chapter of todo) {
    const parts = chapter.key.split('/');
    try {
      if (acceptReviewed) {
        const rawFile = join(dataDir, 'raw', 'annotations', ...parts) + '.json';
        const ann = validateReviewedAnnotation(JSON.parse(await readFile(rawFile, 'utf8')), chapter);
        const target = join(dataDir, 'annotations', ...parts) + '.json';
        await mkdir(dirname(target), { recursive: true });
        await writeFile(target, json(ann), { flag: 'wx' });
        result.accepted.push(chapter.key);
        continue;
      }

      const draftPath = join(reviewDir, ...parts) + '.json';
      if (await exists(draftPath)) {
        result.warnings.push(`${chapter.key}：已有待校对草稿，保留原文件；需重做请先删除`);
        continue;
      }

      const fetchImages = Boolean(withImages || useVlm);
      const imageDir = join(reviewDir, ...parts) + '.images';
      if (fetchImages) await mkdir(imageDir, { recursive: true });
      else await mkdir(dirname(draftPath), { recursive: true });

      const pages = [];
      for (const page of chapter.pages) {
        if (!fetchImages) {
          pages.push({ n: page.n, summary: '', characters: [], setting: '', mood: '', tags: [], notes: '' });
          continue;
        }
        const imageBytes = imagesDir
          ? await loadLocalPageWebp({ imagesDir, key: page.keys.webp, expectedHash: page.img })
          : await downloadOcrImage({ hosts: config?.images?.hosts, key: page.keys.webp, expectedHash: page.img, fetchImpl });
        await writeFile(join(imageDir, `${page.n}.webp`), imageBytes);
        if (useVlm) {
          pages.push(await draftPageWithVlm({
            imageBytes,
            page,
            chapter,
            endpoint: vlm.endpoint,
            model: vlm.model,
            apiKey: vlm.apiKey ?? '',
            fetchImpl,
          }));
        } else {
          pages.push({ n: page.n, summary: '', characters: [], setting: '', mood: '', tags: [], notes: '' });
        }
      }

      const draft = parseChapterAnnotation({
        chapter: chapter.key,
        reviewed: false,
        ...(useVlm ? { source: 'vlm-draft' } : {}),
        pages,
      });
      await writeFile(draftPath.replace(/\.json$/, '.html'), renderAnnotationReview(draft, chapter, { hasImages: fetchImages }));
      await writeFile(draftPath, json(draft), { flag: 'wx' });
      result.drafts.push(chapter.key);
    } catch (error) {
      result.errors.push(`${chapter.key}：${error.message}`);
    }
  }

  if (!acceptReviewed) await writeReviewReport(reviewDir, result);
  return result;
}
