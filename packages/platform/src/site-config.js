// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Pagehaven · 页间 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
// site.config.yaml 的 schema 与解析。
//
// 这是「单一配置源」（CLAUDE.md 铁律 5）的可执行定义：所有读配置的地方——生成器、
// 构建脚本、站点、检索——都经过这里，字段名与取值约束只在此处出现一次。
// 只用 Web 标准 API：js-yaml 与 zod 都是纯 JS，浏览器里也能跑。
import yaml from 'js-yaml';
import { z } from 'zod';
import { isSafeObjectKey, isSafeObjectPrefix } from '@gallery/core/object-path';

// 主机名：不带协议、不带路径。域名是「切换托管平台只改 CNAME」的锚点，写错了
// 站点上所有绝对链接都跟着错，所以在 schema 里就拦。
const HOST = /^(?=.{1,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/i;
const hostname = z.string().regex(HOST, '必须是不带协议与路径的主机名，例如 gallery.example.org');
const absPath = z.string().regex(/^\/[^\s]*$/, '必须以 / 开头的路径');
const functionApiPath = absPath.refine((p) => p !== '/' && !p.endsWith('/'), 'rag.function_api_path 须为 /api/rag 形式的绝对路径且不能以 / 结尾');
const POWER_OF_TWO_PAGE = new Set([512, 1024, 2048, 4096, 8192, 16384, 32768, 65536]);
const noControls = (value) => [...value].every((char) => char.codePointAt(0) >= 32 && char.codePointAt(0) !== 127);
const compatibilityDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine((value) => {
  const time = Date.parse(`${value}T00:00:00Z`);
  return Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === value;
}, '兼容日期必须是真实的 YYYY-MM-DD 日期');

const SHA256_HEX = /^[0-9a-f]{64}$/;
const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]', '::1']);

function safeEndpoint(value) {
  if (value === '') return true;
  if (value !== value.trim() || /[\s\\]/.test(value) || !noControls(value)) return false;
  try {
    const url = new URL(value);
    if (!url.hostname || url.username || url.password) return false;
    if (url.protocol === 'https:') return true;
    return url.protocol === 'http:' && LOOPBACK_HOSTS.has(url.hostname.toLowerCase());
  } catch { return false; }
}

const RagCdnAssetsSchema = z.strictObject({
  runtimeJs: z.string().refine(isSafeObjectKey, 'cdn_assets.runtimeJs 必须是安全对象路径'),
  runtimeJsSha256: z.string().regex(SHA256_HEX, 'cdn_assets.runtimeJsSha256 必须是 64 位小写 SHA-256'),
  runtimeWasm: z.string().refine(isSafeObjectKey, 'cdn_assets.runtimeWasm 必须是安全对象路径'),
  runtimeWasmSha256: z.string().regex(SHA256_HEX, 'cdn_assets.runtimeWasmSha256 必须是 64 位小写 SHA-256'),
  modelOnnx: z.string().refine(isSafeObjectKey, 'cdn_assets.modelOnnx 必须是安全对象路径'),
  modelOnnxSha256: z.string().regex(SHA256_HEX, 'cdn_assets.modelOnnxSha256 必须是 64 位小写 SHA-256'),
  vocabTxt: z.string().refine(isSafeObjectKey, 'cdn_assets.vocabTxt 必须是安全对象路径'),
  vocabTxtSha256: z.string().regex(SHA256_HEX, 'cdn_assets.vocabTxtSha256 必须是 64 位小写 SHA-256'),
  pooling: z.enum(['cls', 'mean']).default('mean'),
  maxTokens: z.number().int().min(32).max(1024).default(256),
});

const DEFAULT_RAG_EMBEDDING = {
  provider: 'local-hash',
  model_id: 'pagehaven-char-ngram-v1',
  dim: 256,
  ivf_threshold: 2048,
  ivf_clusters: 64,
  ivf_nprobe: 8,
  endpoint: '',
  cdn_assets: null,
};

const DEFAULT_RAG = {
  prefix: 'rag/',
  window_pages: 2,
  window_stride: 1,
  max_chunk_chars: 1200,
  whole_download_max_bytes: 20 * 1024 * 1024,
  function_api_path: '/api/rag',
  function_embed_model: '@cf/baai/bge-m3',
  function_chat_model: '@cf/meta/llama-3.1-8b-instruct-fast',
  embedding: DEFAULT_RAG_EMBEDDING,
};

const RagSchema = z
  .strictObject({
    prefix: z.string().refine(isSafeObjectPrefix, 'rag.prefix 须以 / 结尾，仅含 ASCII 字母、数字、下划线、连字符、点和目录分隔符，不能有空段或 .、.. 段').default('rag/'),
    window_pages: z.number().int().min(1).max(5).default(2),
    window_stride: z.number().int().min(1).max(5).default(1),
    max_chunk_chars: z.number().int().min(200).max(4000).default(1200),
    whole_download_max_bytes: z.number().int().nonnegative().default(20 * 1024 * 1024),
    function_api_path: functionApiPath.default('/api/rag'),
    function_embed_model: z.string().trim().min(1).max(128).refine(noControls, '模型 ID 不能包含控制字符').default('@cf/baai/bge-m3'),
    function_chat_model: z.string().trim().min(1).max(128).refine(noControls, '模型 ID 不能包含控制字符').default('@cf/meta/llama-3.1-8b-instruct-fast'),
    embedding: z
      .strictObject({
        provider: z.enum(['local-hash', 'openai-compatible', 'onnx-cdn']).default('local-hash'),
        model_id: z.string().trim().min(1).max(128).refine(noControls, '模型 ID 不能包含控制字符').default('pagehaven-char-ngram-v1'),
        dim: z.number().int().min(32).max(2048).default(256),
        ivf_threshold: z.number().int().min(0).max(1000000).default(2048),
        ivf_clusters: z.number().int().min(2).max(4096).default(64),
        ivf_nprobe: z.number().int().min(1).max(256).default(8),
        endpoint: z.string().max(2048).refine(safeEndpoint, 'rag.embedding.endpoint 必须是无凭据的 HTTPS 地址或本机环回 HTTP 地址').default(''),
        cdn_assets: RagCdnAssetsSchema.nullable().default(null),
      })
      .default(DEFAULT_RAG_EMBEDDING),
  })
  .default(DEFAULT_RAG)
  .refine((r) => r.window_stride <= r.window_pages, {
    message: 'rag.window_stride 不能大于 rag.window_pages',
    path: ['window_stride'],
  })
  .refine(
    (r) => !r.embedding.cdn_assets || [
      r.embedding.cdn_assets.runtimeJs,
      r.embedding.cdn_assets.runtimeWasm,
      r.embedding.cdn_assets.modelOnnx,
      r.embedding.cdn_assets.vocabTxt,
    ].every((key) => key.startsWith(r.prefix)),
    {
      message: 'rag.embedding.cdn_assets 中的对象 key 必须位于 rag.prefix 下',
      path: ['embedding', 'cdn_assets'],
    },
  );

// 不接受脚本、内联数据、带凭据的地址与路径归一化绕过。站内资源只指向 SVG 文件；
// 图片实际是否可达由站点预览确认，解析配置时不发起网络请求。
function safeLogo(value) {
  if (value !== value.trim() || /[\s\\]/.test(value) || !noControls(value)) return false;
  if (value.startsWith('/')) {
    return !value.includes('..') && /^\/(?:[A-Za-z0-9_-]+\/)*[A-Za-z0-9_.-]+\.svg$/i.test(value);
  }
  if (!/^https:\/\//i.test(value)) return false;
  try {
    const decoded = decodeURIComponent(value);
    if (!noControls(decoded) || /[\s\\]/.test(decoded) || /(?:^|\/)\.\.(?:\/|$)/.test(decoded.split(/[?#]/)[0])) return false;
    const url = new URL(value);
    return url.protocol === 'https:' && Boolean(url.hostname) && !url.username && !url.password;
  } catch { return false; }
}

export const SiteConfigSchema = z
  .strictObject({
    site: z.strictObject({
      title: z.string().trim().min(1).max(100).refine(noControls, '名称不能包含控制字符'),
      domain: hostname,
      lang: z.string().min(2).default('zh-CN'),
      logo: z.string().max(2048).refine(safeLogo, 'Logo 必须是站内 SVG 路径或无凭据的 HTTPS 图片地址').default('/favicon.svg'),
      tagline: z.string().max(160).refine(noControls, '页脚文案不能包含控制字符').default('在页间，遇见好故事'),
    }),
    appearance: z.strictObject({
      theme: z.enum(['paper', 'ocean', 'plum']).default('paper'),
      accent: z.union([z.literal(''), z.string().regex(/^#[0-9a-f]{6}$/i, '主色必须是 #RRGGBB')]).default(''),
      font: z.enum(['serif', 'sans']).default('serif'),
      show_search: z.boolean().default(true),
      show_library: z.boolean().default(true),
    }).default({ theme: 'paper', accent: '', font: 'serif', show_search: true, show_library: true }),
    images: z.strictObject({
      hosts: z.array(hostname).min(1, '至少一个图片域名').max(2, '取块层按两条源设计，多于两条请先改 ARCHITECTURE §6'),
      prefix: z.string().regex(/^[^/].*\/$/, '前缀不以 / 开头、以 / 结尾').default('img/'),
    }),
    db: z.strictObject({
      page_size: z.number().int().refine((n) => POWER_OF_TWO_PAGE.has(n), 'sqlite page_size 必须是 512–65536 之间的 2 的幂'),
      chunk_size: z.number().int().positive(),
      prefix: z.string().refine(isSafeObjectPrefix, '前缀须以 / 结尾，仅含 ASCII 字母、数字、下划线、连字符、点和目录分隔符，不能有空段或 .、.. 段').default('db/'),
      whole_download_max_bytes: z.number().int().nonnegative(),
    }),
    search: z.strictObject({
      request_chunk_size: z.number().int().positive(),
      min_match_length: z.literal(3).default(3),
      api_path: absPath.default('/api/search'),
    }),
    features: z.strictObject({
      range_search: z.boolean().default(false),
      search_function: z.boolean().default(false),
      platform_config: z.boolean().default(true),
      text_layer: z.boolean().default(true),
      comimi_reader: z.boolean().default(false),
      mobile_reader: z.boolean().default(true),
      rag: z.boolean().default(false),
      semantic_search: z.boolean().default(false),
      rag_function: z.boolean().default(false),
    }),
    rag: RagSchema,
    budgets: z.strictObject({
      // 仓库通用预算只许收紧；ESA 等目标的额外限制由平台注册表在部署前检查。
      max_files: z.number().int().positive().max(18000, '守卫线 18 000 是平台 20 000 上限留余量后的值，不能往上放'),
      max_file_bytes: z.number().int().positive().max(20971520, '守卫线 20 MB 是平台 25 MB 上限留余量后的值，不能往上放'),
    }),
    headers: z
      .array(
        z.strictObject({
          path: absPath,
          headers: z.record(z.string().regex(/^[A-Za-z0-9-]+$/, '响应头名只能是字母数字与连字符'), z.string().min(1)),
        }),
      )
      .default([]),
    redirects: z
      .array(
        z.strictObject({
          from: absPath,
          to: z.string().min(1),
          status: z.union([z.literal(301), z.literal(302), z.literal(307), z.literal(308)]).default(301),
        }),
      )
      .default([]),
    seo: z
      .strictObject({
        // IndexNow（Bing / Yandex / Naver / Seznam 等共用）的 key。协议要求它公开放在站点根
        // （https://<domain>/<key>.txt）供搜索引擎核对，所以它不是凭据、可以进配置（铁律 7 管的是
        // 账号与 token）。留空 = 不推 IndexNow。格式按协议：8–128 位字母数字与连字符。
        indexnow_key: z.union([z.literal(''), z.string().regex(/^[A-Za-z0-9-]{8,128}$/, 'IndexNow key 是 8–128 位字母、数字与连字符')]).default(''),
      })
      .default({ indexnow_key: '' }),
    deploy: z.strictObject({
      cloudflare: z.strictObject({ project: z.string().min(1) }),
      edgeone: z.strictObject({ functions_dir: z.string().min(1).default('edge-functions') }),
      github: z.strictObject({ cname: z.boolean().default(true) }),
      workers: z.strictObject({ compatibility_date: compatibilityDate.default('2026-11-02') }).default({ compatibility_date: '2026-11-02' }),
      // 实际项目名与凭据从 secrets 提供，禁止写进站点配置及生成模板。
      esa: z.strictObject({}).default({}),
    }),
  })
  .refine((c) => c.search.request_chunk_size === c.db.page_size, {
    message: 'search.request_chunk_size 必须等于 db.page_size（铁律 4：DB 的 page_size 与检索端 requestChunkSize 一致）',
    path: ['search', 'request_chunk_size'],
  })
  .refine((c) => c.db.chunk_size % c.db.page_size === 0 && c.db.chunk_size >= c.db.page_size, {
    message: 'db.chunk_size 必须是 db.page_size 的整数倍（取块层按块对齐，块内才能整页交给 sqlite）',
    path: ['db', 'chunk_size'],
  })
  .refine((c) => c.redirects.every((r) => r.from !== r.to), {
    message: '重定向的 from 与 to 相同',
    path: ['redirects'],
  })
  .refine((c) => !(c.features.semantic_search && c.rag.embedding.provider === 'onnx-cdn' && !c.rag.embedding.cdn_assets), {
    message: '开启 semantic_search 且 provider 为 onnx-cdn 时必须提供 rag.embedding.cdn_assets',
    path: ['rag', 'embedding', 'cdn_assets'],
  })
  .refine((c) => !(c.features.semantic_search && c.rag.embedding.provider === 'openai-compatible' && !c.rag.embedding.endpoint), {
    message: '开启 semantic_search 且 provider 为 openai-compatible 时必须提供 rag.embedding.endpoint',
    path: ['rag', 'embedding', 'endpoint'],
  });

/** @typedef {z.infer<typeof SiteConfigSchema>} SiteConfig */

/**
 * 解析并校验 site.config.yaml 的文本。校验失败抛 Error，信息里逐条列出字段路径。
 * @param {string} text
 * @returns {SiteConfig}
 */
export function parseSiteConfig(text) {
  const raw = yaml.load(text);
  const result = SiteConfigSchema.safeParse(raw);
  if (!result.success) {
    const lines = result.error.issues.map((i) => `  · ${i.path.join('.') || '(根)'}: ${i.message}`);
    throw new Error(`site.config.yaml 不合法：\n${lines.join('\n')}`);
  }
  return result.data;
}
