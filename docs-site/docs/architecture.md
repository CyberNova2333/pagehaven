# 核心子系统与架构全景

Pagehaven 的架构围绕一个目标设计：**用最低长期维护成本和零服务端依赖，把漫画归档、多模式阅读和全文台词检索稳定运行在免费静态边缘网络上。**

## 整体架构拓扑

```mermaid
flowchart TB
  subgraph Input["1. 输入与本地稿源"]
    Meta["data/meta/*.yaml<br/>作品 / 期 / 话元数据"]
    Text["data/text/*.json<br/>坐标化台词层"]
    Raw["data/raw/labelplus|ocr<br/>翻译原稿与校对稿"]
    Cfg["site.config.yaml<br/>唯一配置源 (SSOT)"]
  end

  subgraph Build["2. 构建流水线 (Node.js + scripts/)"]
    Plat["@gallery/platform<br/>配置校验与平台模板"]
    Core["@gallery/core<br/>模型校验 + normalizeText + sqlite-wasm"]
    Site["@gallery/site (Astro 7.4)<br/>每话单 HTML + 内联样式 + 分片索引"]
  end

  subgraph Delivery["3. 分离式托管与分发"]
    R2["Cloudflare R2 私有桶<br/>WebP 图片 / gallery-*.sqlite / manifest-*.json"]
    CDN["外部 CDN 域名 (images.hosts)<br/>S3v4 私有回源 + CORS/ETag"]
    Hosts["四端静态托管<br/>EdgeOne / ESA / GitHub Pages / Workers"]
  end

  subgraph Browser["4. 浏览器运行端"]
    Reader["渐进增强阅读器<br/>单页 / 长条(二分定位) / 双页 / Comimi"]
    Search["@gallery/search<br/>按块或整库校验 + FTS5/LIKE -> #p<n>b<i>"]
    Vault["localStorage + JSON 备份<br/>书架 / 进度 / 书签 / 200字备注"]
  end

  Raw -->|ingest| Text
  Cfg --> Plat --> Site
  Meta & Text --> Core --> Site
  Core -->|publish:r2| R2 --> CDN
  Site -->|deploy + 随机证明| Hosts
  Hosts & CDN --> Reader & Search
  Reader --> Vault
```

## 交互式管线全景图

下方图表展示 **标注输入（LabelPlus 或已确认的 OCR）→ 章节 JSON 与元数据 → 静态 HTML 与 SQLite → 浏览器 DOM/CSS 阅读器** 的四段流转，支持拖拽平移与缩放。OCR 草稿需要显式确认后才能进入正式章节数据；导入不会自动提交 Git。

<DiagramFrame
  src="/diagrams/pagehaven-pipeline.html"
  title="Pagehaven 漫画管线交互全景图"
  aspect="720 / 652"
  new-tab-label="在新窗口全屏打开 ↗"
/>

> [浏览器运行架构图](/diagrams/pagehaven-architecture.html) 对应当前 **Astro 静态页面、原生 JavaScript 阅读器、SQLite Wasm 检索与 localStorage 阅读记录**。检索默认整库下载，启用 `features.range_search` 后使用 Worker 与 HTTP Range 按块读取；图片及未缓存资源仍依赖网络，图示不承诺整站离线。

## 四个核心工作区包

| 工作区包 | 运行边界 | 职责与核心实现 |
| --- | --- | --- |
| `@gallery/core` | 纯 Web 标准（无 `node:*`） | 数据模型（含 `ChapterAnnotationSchema`）与 Zod schema、safe object-path、LabelPlus 解析、5 步幂等 `normalizeText`、SQLite Wasm `buildGalleryDb` / `computeChunkManifest`、独立多源 Range 取块层 `chunkfetch`、以及 `@gallery/core/rag`（滑窗切块、`PHRG v1` 编解码、SQ8/IVF、`embedLocalHash`、WordPiece、RRF 融合） |
| `@gallery/platform` | 构建期 Node 工具（及可选纯 Web Worker 壳） | `site.config.yaml` Zod 校验、`DEPLOY_TARGETS` / `TARGET_CAPABILITIES` 注册、`GENERATED_FILES` 与 `DEPLOY_CONFIG_FILES`（`wrangler.jsonc`/`esa.jsonc`）生成器，以及可选无状态纯 Web 标准 `rag-worker.js`（Workers AI `/api/rag/{embed,answer}` 加速壳） |
| `@gallery/search` | 纯 Web 标准（浏览器 + 单测） | `loadGalleryDb`（固定构建版本 + 流式长度上限 + SHA-256）、`prepareQuery` / `queryLines`（`MATCH` / `LIKE` / `#p<n>b<i>` 跳转结果）、`mountSearch`、以及 `@gallery/search/rag`（剧情滑窗检索、本机进度防剧透、Copy Prompt/BYOK、`PHRG` Range 向量加载与 `edge.js` 会话降级） |
| `@gallery/site` | Astro 7.4 静态生成 + 原生 JS | 首页、作品、刊期、每话阅读器、`/search/`（按 `features.rag` 经 Vite 别名 `pagehaven:rag-workbench` / `pagehaven:rag-page` 零增量切换）、`/library/`、`404.html`、三态明暗系统、100 条目分片目录、二分法条漫定位、可选 Comimi 分页与 5 MiB 阅读备份迁移 |

## 检索内核：五步幂等归一化与混合查询

为保证繁体/简体、全角/半角、标点夹杂和部首替换字都能在构建期索引与浏览器查询间精确命中，`packages/core/src/normalize.js` 严格锁定以下顺序：

1. **首轮 NFKC**：先把全角字母、半角片假名、兼容汉字和康熙部首（例如 `⾞ U+2F9E → 車`）折回标准码位，否则后续 OpenCC 词典不识别部首码位；
2. **清除标点、空白、符号、控制字符与变体选择符**：刻意排除 `\p{C}` 中的 `Cn`（未分配码位），以免 Node 构建端与旧手机浏览器 Unicode 表版本差异导致一端删除、一端保留；
3. **次轮 NFKC**：相邻残余组合符号重新合并（如分离重音符号与基字）；
4. **OpenCC `t → cn`**：使用仅约 110 KB 的纯 JS `opencc-js/t2cn` 单向繁转简词典（避免 1.2 MB 双向词典，不发网络请求）；
5. **转小写**：统一折叠拉丁字母大小写。

查询调度策略（`packages/search/src/query.js`）：
- **归一化后 `< 2` 字**：直接拒绝并跳过数据库下载，避免全表扫描与数千条噪音结果；
- **归一化后 `=== 2` 字**：跳过 FTS5 trigram（trigram 最小单位为 3 字符），自动使用带 `ESCAPE '\'` 转义的 `l.text_norm LIKE ?` 扫描，并优先利用 `series_id` 过滤；
- **归一化后 `>= 3` 字**：自动对输入双引号转义并拼为短语查询 `lines_fts MATCH ?`，按书架顺序（作品 → 期 → 话 → 页 → 框）每批返回最多 50 条及 `hasMore` 游标。

## 阅读器内核：大规模目录与高性能交互

- **无脚本与渐进增强**：章节 HTML 默认以标准文档流输出所有页图片与文字层 DOM；页尾内联脚本同步将视图切换为阅读器模式，消除首屏闪烁。
- **按需目录分页（`/index/<series>.json`）**：每话静态 HTML 侧栏仅内联常量规模邻近目录；首次打开完整目录时按需请求作品索引 JSON 并按每组 **100 话** 分片渲染，支持筛选、组号跳转与跨标签页进度缓存。
- **对数级条漫页码追踪**：长条模式按页顶纵向位置执行**二分查找**实时定位当前阅读页，把 1,000 页章节的单帧位置读取从 900 次降至最多 10 次，同时规避图片懒加载高度变化导致的缓存失真。
- 在 `site.config.yaml` 中开启 `features.range_search` 并完整重建后，搜索页会在专用 Worker 中按 HTTP Range 读取并校验所需分块。默认关闭，整库下载上限为 30 MiB。

## 可选剧情 RAG 与混合语义检索（P0–P3）

全套 RAG 能力通过三枚默认关闭的特征开关（`features.rag`、`features.semantic_search`、`features.rag_function`）渐进启用，未开启时对默认 49 个静态文件零增量：

- **P0 纯静态词法剧情工作台（`features.rag`）**：构建期通过 Vite 别名 `pagehaven:rag-workbench` / `pagehaven:rag-page` 接入 `/search/#rag`，仅在切到 RAG 标签时按需加载工作台脚本；浏览器复用水合 `gallery.sqlite` 的 BM25/LIKE 剧情滑窗，只读本机 `gallery:progress:*` 做防剧透白名单，支持零成本复制带出处提问包（Copy Prompt）或 BYOK 直连大模型 SSE 问答（引文高亮使用纯 DOM 文本节点与正则路径校验跳转到 `#p<n>b<i>`）。
- **P1 二进制向量索引与分块融合（`features.semantic_search`）**：`build:rag` 将滑窗向量编码为带 80 字节文件头的 `rag-<version>.bin`（`Flat-SQ8` / `IVF-SQ8`）与 `.chunks.json` 上传至私有 R2；浏览器经 `@gallery/core/chunkfetch` 按 HTTP Range 按簇取回向量并做 RRF 混合重排，Range 不可用或向量不可达时透明退回词法检索。
- **Phase 2 画面理解标注（`data/annotations/`）**：`ingest:annotations` 产出离线人工核对草稿并凭 `--accept-reviewed` 入库；存在至少一条有效画面标注时，`build:db` 才按需创建 `annotations` / `annotations_fts`（`trigram`）表，为无台词分镜生成页级 `#p<n>` 引文跳转。
- **Phase 3 可选 Workers AI 边缘加速壳（`features.rag_function`）**：仅当 `workers` 开启时在 `wrangler.jsonc` 注入无状态 `POST /api/rag/{embed,answer}`（绑定 `env.AI`），检索与向量读取仍在浏览器端完成；边缘返回 404/405/429/5xx 或断网时本会话自动锁定退回浏览器本地检索与 Copy Prompt / BYOK。
