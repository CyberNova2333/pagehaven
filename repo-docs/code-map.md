# 页间 · Pagehaven 代码地图

先读[一次真实主流程](walkthroughs/one-real-run.md)建立端到端模型，再按职责定位模块入口、符号与验证脚本。

| 路径 | 职责 | 关键代码 | 与主流程的关系 |
| --- | --- | --- | --- |
| `packages/core/src/` | 数据 schema、文本归一化、LabelPlus 解析、SQLite Wasm 建库与 Range 取块 | `packages/core/src/schema.js`、`packages/core/src/normalize.js`、`packages/core/src/db/build.js`、`packages/core/src/chunkfetch/chunked-file.js` | 执行格式校验、归一化并构造检索库 |
| `packages/platform/src/` | 配置源 Zod 校验、五目标注册与公共/部署模板生成 | `packages/platform/src/site-config.js`、`packages/platform/src/targets.js`、`packages/platform/src/index.js` | 生成平台规则、部署控制模板并检查同步 |
| `packages/search/src/` | 浏览器端检索库懒加载、流式 SHA-256 校验、MATCH/LIKE 查询与页面挂载 | `packages/search/src/load.js`、`packages/search/src/query.js`、`packages/search/src/mount.js` | 读取固定构建库并在浏览器执行查询 |
| `packages/site/src/` | Astro 7.4 静态编译、外观变量、阅读器、目录分页与书架备份 | `packages/site/src/layouts/Base.astro`、`packages/site/src/lib/site-appearance.js`、`packages/site/src/lib/reading-backup.js` | 编译每话静态阅读页、搜索页、书架页与索引入口 |
| `scripts/` | 初始化、台词导入、构建串联、静态检查、R2 上传与多端部署（含 `scripts/lib/`、`scripts/ci/`、`tools/`） | `scripts/build-site.mjs`、`scripts/check.mjs`、`scripts/deploy.mjs`、`scripts/lib/manifest.mjs`、`scripts/ci/release-writeback.mjs` | 根命令构建编排、预算证明检查与发布入口 |
| `docs-site/` | 独立锁定 VitePress 双语文档站与本地搜索刷新插件 | `docs-site/.vitepress/config.mts`、`docs-site/.vitepress/guide-search-refresh.mjs` | 面向读者与维护者的双语使用文档与交互管线图 |

## `packages/core/src/`

作品、期、话共用单段 ID 规则。元数据校验、浏览器目录和台词结果都从这里校验路由标识。 [路由标识](../packages/core/src/route-id.js)

源码禁止导入 `node:*` 模块，确保构建期与浏览器端运行同一套校验、归一化与检索库逻辑；机制详见[数据模型与归一化模块](modules/data-model-and-normalization.md)与[检索与分块模块](modules/search-db-and-chunkfetch.md)。

| 重要代码 | 功能 | 关键符号 | 调用方 / 使用方 |
| --- | --- | --- | --- |
| [数据结构与模型](../packages/core/src/schema.js) | 校验 Series / Issue / Chapter / Page / ChapterText（0–1 坐标框）与可选画面标注 | `SeriesSchema / ChapterTextSchema / ChapterAnnotationSchema / formatPageAnnotation` | 数据检查、台词与画面标注导入、清单构建 |
| [台词归一化](../packages/core/src/normalize.js) | 五步幂等归一化，剔除空白标点并透传 `Cn` | `normalizeText`、[共享折叠函数 `foldText`](../packages/core/src/fold-text.js) | 检索建库与 `@gallery/search` |
| [永久台词编号](../packages/core/src/text-anchors.js) | 重导入保留可确认编号，记录游标，分离阅读顺序与锚点 | `reconcileTextAnchors / boxesInReadingOrder` | LabelPlus 导入、站点与检索模型 |
| [LabelPlus 解析](../packages/core/src/labelplus.js) | 精确分隔符解析与 1 起行号可疑行告警 | `parseLabelPlus / labelPlusToChapterText` | LabelPlus 导入入口 |
| [路径校验](../packages/core/src/object-path.js) | 约束纯 ASCII 相对前缀与对象 key | `isSafeObjectPrefix / isSafeObjectKey` | 平台配置、发布计划、浏览器加载器 |
| [检索库构建](../packages/core/src/db/build.js) | 建表、事务插入、`lines_fts rebuild`、`journal_mode=DELETE` 与 `VACUUM` | `buildGalleryDb / SCHEMA_SQL` | 检索建库与搜索单测 |
| [开库运行时](../packages/core/src/db/open.js) | 共享 SQLite 初始化与内存开库，不引入建库模型；旧导出保持兼容 | `initSqlite / openGalleryDb` | 整库加载、Range VFS 与建库 |
| [分块摘要](../packages/core/src/db/chunks.js) | 调用 `crypto.subtle` 计算整库与 64 KiB 分块 SHA-256 | `computeChunkManifest / sha256Hex` | 检索建库与取块校验 |
| [Range 分块](../packages/core/src/chunkfetch/chunked-file.js) | Range 探测、并发去重、EMA 选源、块校验与 `needs-whole` 信号 | `ChunkedFile / DEFAULT_RETRY` | 与同步读取器、向量分块加载器共用 |
| [剧情分块与向量核](../packages/core/src/rag/index.js) | 滑窗切块、字符哈希向量、WordPiece、SQ8 / IVF-SQ8（PHRG v1）与 RRF 融合 | `buildStoryChunks / embedLocalHash / encodeRagIndex / parseRagHeader / fuseRrf` | `@gallery/search/rag` 与 `build:rag` |

验证入口：`packages/core/test/`（`schema`、`model`、`normalize`、`labelplus`、`db`、`chunkfetch`、`rag`、`annotations`）与 `scripts/test/object-prefix.test.mjs`。

## `packages/platform/src/`

负责解析 `site.config.yaml`、声明五目标能力以及区分公开产物与部署控制模板；详见[配置与目标模块](modules/site-config-and-targets.md)。

| 重要代码 | 功能 | 关键符号 | 调用方 / 使用方 |
| --- | --- | --- | --- |
| [配置校验](../packages/platform/src/site-config.js) | 校验站点、外观、图源、DB、搜索、功能开关与部署配置 | `parseSiteConfig` | 配置生成、初始化与静态检查 |
| [目标能力注册](../packages/platform/src/targets.js) | 区分四端默认集合与 `cloudflare`，声明文件/字节上限 | `DEPLOY_TARGETS / DEFAULT_RELEASE_TARGETS / TARGET_CAPABILITIES` | 发布计划、预算检查、初始化 |
| [部署名校验](../packages/platform/src/deploy-name.js) | 约束 Workers 与 ESA 项目名称格式 | `isDeploymentName` | 部署计划与配置生成器 |
| [生成物入口与模板](../packages/platform/src/index.js) | 区分进 `dist` 的 `GENERATED_FILES` 与不进 `dist` 的 `DEPLOY_CONFIG_FILES` | `GENERATED_FILES / DEPLOY_CONFIG_FILES / generateAll / createRagWorkerHandler` | 配置生成、站点构建与静态检查 |
| [边缘 AI 推理壳](../packages/platform/src/workers/rag-worker.js) | 可选 Workers AI 无状态 `/api/rag/{embed,answer}` 处理器，非 API 路径透传 `ASSETS` | `createRagWorkerHandler` | 开启 `features.rag_function` 的 Cloudflare Workers 部署与 `demo.mjs` |

验证入口：`packages/platform/test/site-config.test.js`、`packages/platform/test/deployment-config.test.js`、`packages/platform/test/deploy-name.test.js`、`packages/platform/test/rag-worker.test.js`。

## `packages/search/src/`

负责在浏览器端懒加载固定构建版本的检索数据库、校验流长度与摘要并执行混合查询；详见[检索与分块模块](modules/search-db-and-chunkfetch.md)。

| 重要代码 | 功能 | 关键符号 | 调用方 / 使用方 |
| --- | --- | --- | --- |
| [按块读取](../packages/core/src/db/vfs.js) | 将 SQLite 页读取映射到已验证的分块 | `openChunkedGalleryDb / SyncChunkedFile` | [查询 Worker](../packages/search/src/worker.js) |
| [检索库加载](../packages/search/src/load.js) | 使用固定的分块清单或预算内整库下载 | `loadGalleryDb / FETCH_TIMEOUT_MS / DEFAULT_WHOLE_DOWNLOAD_MAX_BYTES` | 搜索挂载入口 |
| [查询调度](../packages/search/src/query.js) | `<2` 拒绝、`===2` LIKE 降级、`>=3` FTS5 短语 `MATCH` 与 `#p<n>b<i>` 结果拼装 | `prepareQuery / queryLines / RESULT_LIMIT` | 搜索挂载入口 |
| [并行资源准备](../packages/search/src/resources.js) | 独立加载查询模块与数据库，取消失败尝试并关闭未交接的库 | `loadSearchResources` | 默认整库路径与 Worker 启动失败后的回退 |
| [页面挂载](../packages/search/src/mount.js) | 检查台词覆盖率与查询长度，首次有效查询加载检索代码；合并尚未执行的旧查询 | `mountSearch / drainQueries` | 站点搜索页脚本 |
| [RAG 剧情问答与向量检索](../packages/search/src/rag/index.js) | 防剧透白名单、滑窗回填、复制 Prompt、BYOK SSE + 无 XSS 引用、PHRG 加载、RRF 融合与可选边缘推理客户端（[edge.js](../packages/search/src/rag/edge.js)） | `mountRag / queryRag / retrieveStoryWindows / buildSpoilerAllowlist / streamByokAnswer / loadRagIndex / embedViaEdge / streamEdgeAnswer` | 启用 `features.rag` 时经 `pagehaven:rag-page` 按需加载（关闭时走 `noop`） |

验证入口：`packages/search/test/search.test.js`、`packages/search/test/empty-state.test.js`、`packages/search/test/rag.test.js`、`packages/site/test/search-page.test.js`。

## `packages/site/src/`

使用 Astro 7.4.12 输出纯静态页面、内联外观与渐进交互；详见[阅读器与书架模块](modules/static-reader-and-bookmarks.md)。

| 重要代码 | 功能 | 关键符号 | 调用方 / 使用方 |
| --- | --- | --- | --- |
| [Astro 构建配置](../packages/site/astro.config.mjs) | 静态输出、内联样式、`pagehaven:search-page` / `pagehaven:rag-page` / `pagehaven:rag-workbench` 别名与 noop 图像服务（剔除 `sharp`） | `defineConfig` | 站点构建脚本 |
| [检索与 RAG 问答页](../packages/site/src/pages/search/index.astro) | 单路由复用搜台词、找作品与可选 [RAG 工作台组件](../packages/site/src/components/RagWorkbench.astro) | `searchConfig / selectMode` | `/search/` 静态页与懒加载入口 |
| [共享外壳布局](../packages/site/src/layouts/Base.astro) | 内联首屏配色、本地 `IBM Plex Sans` 字体、`noindex` 与动效接入 | `paletteCSS / colorSchemeScript` | 站内各页面 |
| [书库页面布局](../packages/site/src/layouts/Browse.astro) | 引入窄屏触控设备的[字号和字重](../packages/site/src/styles/browse-mobile.css)，为动态列表和表单提供统一字号 | `browse-page` | 首页、作品详情、全站搜索、书架 |
| [外观与三态配色](../packages/site/src/lib/site-appearance.js) | 计算 `paper/ocean/plum` 变量与对比度；[color-scheme.js](../packages/site/src/lib/color-scheme.js) 同步三态切换 | `appearanceVariables / initializeColorScheme` | 共享布局与昼夜场景接线 |
| [每话单 HTML 阅读器](../packages/site/src/pages/[series]/[issue]/[chapter]/index.astro) | 无 JS 静态流 + 内联核心切换阅读模式与 `#p<n>b<i>` 高亮；配合 [chapter-toc.js](../packages/site/src/lib/chapter-toc.js) 与 [enhanced-reader.js](../packages/site/src/lib/enhanced-reader.js) | `getStaticPaths / mountChapterToc / mountEnhancedReader` | 站点构建与检索直达跳转 |
| [章节模板组件](../packages/site/src/components/reader/ReaderPages.astro) | 构建期输出静态漫画页及文字层，同行目录的标题、工具栏、搜索、复制、设置、长条工具和页尾导航保持 DOM 契约 | `Astro.props`、`boxStyle`、`imageUrl` | [章节路由](../packages/site/src/pages/[series]/[issue]/[chapter]/index.astro) 组装所有组件 |
| [台词分片映射](../packages/site/src/lib/chapter-text.js) | 构建模块顶层复用懒加载映射，每话只按需读取自己的正文 | `chapterTextModules` | 章节路由的构建期 frontmatter，不进入浏览器 |
| [阅读器样式入口](../packages/site/src/styles/reader/index.css) | 11 个全局样式分片按原顺序合并，不新增请求或气泡作用域属性 | `@import`、`is:global` | Astro 构建期内联至每话 HTML |
| [阅读器运行时](../packages/site/src/lib/reader/runtime.js) | 同步组装、桥接和事件接线 | `mountReader` | [构建期打包器](../packages/site/build/reader-runtime.mjs) 从 bootstrap 生成内联 IIFE，单测和 Astro 共用 |
| [手机操作层](../packages/site/src/lib/reader/mobile-controls.js) | 按需手机界面、共享面板与输入所有权，临时单页不改偏好 | [加载入口](../packages/site/src/lib/reader/mobile-loader.js)、[触摸仲裁](../packages/site/src/lib/reader/mobile-input.js)、`mountMobileControls` | 经 `galleryReader` 提交导航和布局；独立控件与样式复用标准业务状态 |
| [统一控制器](../packages/site/src/lib/reader/controller.js) | 唯一阅读状态、导航与恢复、提交、订阅及生命周期 | `createReaderController`、[导航计算](../packages/site/src/lib/reader/navigation.js)、[长图几何](../packages/site/src/lib/reader/long-layout.js) | 运行时组装，各消费者沿用 `galleryReader` 桥接 |
| [页面呈现](../packages/site/src/lib/reader/presentation.js) / [图片优先级](../packages/site/src/lib/reader/image-priority.js) | DOM 标记、几何读取、按钮和气泡；当前及下一跨页请求优先级 | `createReaderPresentation`、`createImagePriority` | 根据控制器命令更新，不写阅读进度；错误切源继续独立 |
| [恢复事务](../packages/site/src/lib/reader/restoration.js) / [进度仓库](../packages/site/src/lib/reader/progress.js) | 独立事务身份、取消、首帧提交与可采样状态；本机进度、标签及历史快照 | `createLongRestoration`、`createReaderProgress` | 控制器协调布局与页面状态，仓库不改公开存储格式 |
| [阅读设置](../packages/site/src/lib/reader/settings.js) / [输入事件](../packages/site/src/lib/reader/input.js) | 偏好读写、控件呈现及键鼠触摸命令；共享面板 Escape 先于增强快捷键处理，画布输入区分打开浮层与保留草稿 | `loadReaderSettings`、`createSettingsControls`、`bindReaderInput` | 运行时接线，持久化格式及导航语义不变 |
| [桌面滚轮输入](../packages/site/src/lib/reader/wheel-input.js) | 累积明确位移、整次手势消费、输入所有权和生命周期隔离；图内原生滚动后不接管尾流 | `bindWheelNavigation` | 运行时接线，经呈现层读取当前跨页边界，只向统一控制器提交逻辑翻页 |
| [台词复制](../packages/site/src/lib/reader/text-copy.js) / [面板与 HUD](../packages/site/src/lib/reader/overlays.js) | 局部浮窗状态、复制版本、面板互斥、同步关闭通知、缓存恢复、焦点及计时器 | `createTextCopy`、`createReaderOverlays` | 只读阅读模式及增强状态，通过命令协调界面 |
| [话内台词查找](../packages/site/src/lib/chapter-find.js) | 在本话文字层中匹配台词；异步提交绑定查询及面板周期，成功后才定位或扩搜 | `mountChapterFind` | 阅读工具栏与 `/` 快捷键 |
| [继续阅读入口](../packages/site/src/lib/continue-reading.js) | 从当前目录恢复最近阅读，并在跨标签更新和后退后同步链接 | `mountHomeReading / mountSeriesReading / mountIssueReading` | 首页、作品页与本期目录 |
| [作品搜索](../packages/site/src/lib/title-search.js) | 首次打开时取目录，非空筛选按需缓存文本，匹配全量作品并分批展示 | `mountTitleSearch` | 搜索页「找作品」 |
| [完整章节目录](../packages/site/src/lib/chapter-toc.js) | 按需加载、缓存规范化筛选文本、独立刷新进度，再按顺序分组展示 | `mountChapterToc / parseChapterIndex` | 阅读器目录侧栏 |
| [本地阅读进度](../packages/site/src/lib/reading-progress.js) | 解析旧记录并按当前目录匹配 URL、限制页码 | `parseProgressRecord / progressForChapter` | 首页、作品、书架、章节目录 |
| [书架列表](../packages/site/src/lib/library-controls.js) | 全量筛选缓存、每批 50 部增量展示及原生导航返回位置 | `mountLibrary / mountSeriesLibrary` | 书架页、作品页 |
| [作品书架存储](../packages/site/src/lib/library.js) | 阅读状态与失败意图；重试核对原值，保留外部冲突及备份保护 | `createLibraryStore / retryPending / discardPending` | 作品收藏与书架列表 |
| [页码书签存储](../packages/site/src/lib/bookmarks.js) | 共享收藏与备注、失败操作及冲突恢复；只缓存最近章节相同原文的收藏解析 | `createBookmarkStore` | 普通及增强阅读器、书架书签 |
| [书架与备份迁移](../packages/site/src/lib/reading-backup.js) | `pagehaven-reading-backup` v1 页码备份、v2 长图位置备份与 5 MiB / 20k 条上限校验 | `parseReadingBackup / MAX_BACKUP_BYTES / MAX_BACKUP_RECORDS` | 书架页与阅读状态迁移 |

验证入口：`packages/site/test/` 与 `scripts/test/site-build.test.mjs`。

## `scripts/`

串联维护者命令行入口、构建步骤、台词导入、静态检查与发布编排（含 `scripts/lib/`、`scripts/ci/` 与 `tools/` 维护脚本）。

| 重要代码 | 功能 | 关键符号 | 调用方 / 使用方 |
| --- | --- | --- | --- |
| [初始化与可视化改色](../scripts/init-site.mjs) | 命令行双语改配置（含 `--range-search`、`--rag`、`--semantic-search`、`--rag-function`）；[customize.mjs](../scripts/customize.mjs) 启动令牌保护配置器（含 `rag`/`semanticSearch` 开关） | `main / parseInitArgs / createCustomizer` | 维护者本地初始化与调色 |
| [台词与画面导入入口](../scripts/ingest-labelplus.mjs) | 导入 LabelPlus 原稿；[ingest-ocr.mjs](../scripts/ingest-ocr.mjs) 与 [ingest-annotations.mjs](../scripts/ingest-annotations.mjs) 分别生成 OCR / `--vlm` 待校对草稿并凭 `--accept-reviewed` 导入 | `ingestLabelPlus / ingestOcr / ingestAnnotations` | 内容编辑与发布流水线 |
| [清单、建库与站点构建](../scripts/build-manifest.mjs) | 清单（[build-manifest.mjs](../scripts/build-manifest.mjs)）→ 建库（[build-db.mjs](../scripts/build-db.mjs)）→ 可选向量索引（[build-rag.mjs](../scripts/build-rag.mjs)）→ 站点（[build-site.mjs](../scripts/build-site.mjs)）→ 索引与 sitemap | `buildManifest / resolveVersion / galleryFingerprint` | `pnpm run build` 主流程 |
| [向量编码与缓存](../scripts/lib/rag-embed.mjs) | 构建期支持 `local-hash`、`openai-compatible` 与自托管 `onnx-cdn`，按内容摘要缓存增量向量 | `createBuildEmbedder / embedChunksWithCache` | `build-rag.mjs` |
| [本地样本站](../scripts/demo.mjs) | 同源提供原创样张、实际检索库与阅读站，支持 HTTP 206、`--range`、`--rag` 与 `--rag-function` 模式 | `startDemo / parseByteRange` | `pnpm run demo` 与浏览器回归 |
| [独立 Astro 构建](../scripts/lib/astro-build.mjs) | 在独立工作目录编译源码、读取本次生成数据并清理临时根目录 | `buildAstro / BUILD_WORK_DIR` | 站点构建与集成测试 |
| [静态检查入口](../scripts/check.mjs) | 核对配置同步、Web 标准边界、无 `sharp`、README 锚点、CI 策略与四端预算 | `checkDocumentationPipelines / checkReadmeLinks` | 维护验证与 CI 检查 |
| [部署、发布与证明](../scripts/deploy.mjs) | [Makers 按 ID 上传并等待部署结果](../scripts/lib/edgeone.mjs)、隔离证明副本部署与签名 `gh-pages` 推送（[github-pages-publish.mjs](../scripts/lib/github-pages-publish.mjs)）；联合 [publish-r2.mjs](../scripts/publish-r2.mjs)、[release.mjs](../scripts/lib/release.mjs)、[deploy-budget.mjs](../scripts/lib/deploy-budget.mjs) 与 [deploy-ready.mjs](../scripts/lib/deploy-ready.mjs) 执行条件启用 | `recordDeployment / prepareRelease / activateRelease / pushGithubPages` | 手动发布流水线 |
| [对象存储传输与签名](../scripts/lib/r2.mjs) | 对存储请求执行 SigV4 签名；远程连接限定 TLS 1.3 与混合密钥交换，本机 HTTP 直连，统一处理超时、脱敏、分页和条件上传 | `createStorage / storageFetch / listAllObjects / putImmutableObject` | 构建清单核对、上传与生产指针启用 |
| [签名写回与 Git 钩子](../scripts/ci/git-signing.mjs) | 配合 [release-writeback.mjs](../scripts/ci/release-writeback.mjs) 用已登记的专用 SSH 密钥签名写回，由 [CI 签名工具链](../scripts/ci/setup-signing-openssh.sh) 提供验过的 OpenSSH，配合 [commit_msg.py](../tools/githooks/commit_msg.py)、[pre_push.py](../tools/githooks/pre_push.py)、[_generated.py](../tools/githooks/_generated.py) 与 [repo_maintenance_guard.py](../tools/repo_maintenance_guard.py) 守卫提交及推送 | `withGithubSigning / writeReleaseChanges / validate_commit_message / check_staged_changes` | 发布作业与 Git 本地钩子 |

- `scripts/lib/` 另包含 [deploy-plan.mjs](../scripts/lib/deploy-plan.mjs)、[pnpm-runner.mjs](../scripts/lib/pnpm-runner.mjs)、[deploy-proof.mjs](../scripts/lib/deploy-proof.mjs)、[fetch-signal.mjs](../scripts/lib/fetch-signal.mjs)、[redact.mjs](../scripts/lib/redact.mjs)、[tc3-sign.mjs](../scripts/lib/tc3-sign.mjs)、[acs3-sign.mjs](../scripts/lib/acs3-sign.mjs)、[static-output.mjs](../scripts/lib/static-output.mjs)、[readme-links.mjs](../scripts/lib/readme-links.mjs)、[seo-push.mjs](../scripts/lib/seo-push.mjs) 与 [pipeline-policy.mjs](../scripts/lib/pipeline-policy.mjs)（配套应急清缓存入口 [purge.mjs](../scripts/purge.mjs)），覆盖清单见[发布流水线与部署证明模块](modules/release-pipeline-and-proofs.md)。
- `.github/scripts/sync_assets_licenses.py` 由 `checks.yml` 执行只读门禁，核对 `ASSETS_LICENSES.md` 人类与 AI 工具清单同步。
- `tools/` 另包含 [_msgrules.py](../tools/githooks/_msgrules.py)、[_generated.py](../tools/githooks/_generated.py)、[github_repo.py](../tools/github_repo.py)、[install_hooks.py](../tools/install_hooks.py)、[agent-guard.py](../tools/agent-guard.py) 与 [verification-tier.py](../tools/verification-tier.py)，测试入口为 `tools/test/test_*.py`（含 `test_pre_push.py`、`test_github_repo.py`、`test_generated_commit.py`、`test_install_hooks.py`、`test_agent_guard.py`）。

验证入口：`scripts/test/`（含 `build-rag.test.mjs`、`ingest-annotations.test.mjs`、`rag-browser.test.mjs`、`docs-site.test.mjs`、`docs-workflow.test.mjs`、`docs-dev.test.mjs`、`github-pages-publish.test.mjs`、`release-writeback.test.mjs`、`pre-push.test.mjs`、`seo-push.test.mjs`、`pipeline-policy.test.mjs` 等）。

## `docs-site/`

独立锁定 VitePress `2.0.0-alpha.21` 与 Vite 8 的双语官方文档站，隔离文档依赖以免影响业务依赖审计。

| 重要代码 | 功能 | 关键符号 | 调用方 / 使用方 |
| --- | --- | --- | --- |
| [双语文档配置](../docs-site/.vitepress/config.mts) | 定义 Tier A 四阶段中文与同步英文导航、本地搜索隔离及刷新插件接线 | `defineConfig / guideSearchRefresh` | 文档站静态构建与开发服务 |
| [开发搜索刷新插件](../docs-site/.vitepress/guide-search-refresh.mjs) | 协同 [开发启动器](../scripts/docs-dev.mjs) 在 Markdown 保存后重启服务并轮换索引缓存版本 | `guideSearchRefresh / startDocsDev` | 文档开发模式与热更新测试 |

验证入口：`scripts/test/docs-site.test.mjs`、`scripts/test/docs-dev.test.mjs`、`scripts/test/docs-workflow.test.mjs`。

## 覆盖范围

本代码地图与 Standard 级模块指南已覆盖仓库第一方业务包、构建发布脚本、独立文档站与 Git 维护工具：`packages/core/src/`、`packages/platform/src/`、`packages/search/src/`、`packages/site/src/`、`scripts/`（含 `scripts/lib/`、`scripts/ci/`）、`docs-site/`、`docs/ARCHITECTURE.md`、`DESIGN.md` 与 `tools/`。

下列目录属于生成产物、运行缓存、外部依赖、占位示例或本地护栏配置，明确排除在逐模块拆解之外：`node_modules/`、`dist/`、`out/`、`packages/site/src/generated/`、`data/` 占位说明与测试夹具二进制资产、`.claude/`、`.codex/` 与 `guardrails/`。工作区安装链接与 `astro>sharp: '-'` 覆盖另由 [pnpm 工作区配置](../pnpm-workspace.yaml) 与 [workspace.test.mjs](../scripts/test/workspace.test.mjs) 守护。

证据状态：除特别标注外，本页基于当前源码已确认。
