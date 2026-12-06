# 检索与分块模块

本模块涵盖 `@gallery/core/db` 的 SQLite Wasm 建库与分块摘要、`@gallery/search` 的浏览器端按需加载与查询调度，以及 `@gallery/core/chunkfetch` 的独立多源 Range 校验基建。

## SQLite Wasm 建库与分块摘要 (`@gallery/core/db`)

[建库模块](../../packages/core/src/db/build.js) 通过 `@sqlite.org/sqlite-wasm` 在内存构造检索数据库并导出字节数组：
- **页对齐与单文件约束**：首条语句强制执行 `PRAGMA page_size=<db.page_size>`（512–65536 之间 2 的幂，当前配置 4096），导出前设置 `PRAGMA journal_mode=DELETE` 并执行 `VACUUM`，保证文件非 WAL（文件头第 18/19 字节为 1）且无空闲页；
- **表与外部内容索引**：建有 `series`、`issues`、`chapters`、`pages`、`lines` 五张实体表、4 条外键查询索引以及外部内容虚表 `lines_fts USING fts5(text_norm, content='lines', content_rowid='id', tokenize='trigram')`，在全事务插完数据后显式执行 `INSERT INTO lines_fts(lines_fts) VALUES('rebuild')`；空内容库也产出合法 0 行表结构。若正式数据含已校对的 `data/annotations/`（至少一条有效画面描述），额外创建 `annotations` 与 `annotations_fts` 表及 `annotations_page_id` 索引，无标注书库表结构与字节保持不变；
- **分块摘要清单**：[分块计算模块](../../packages/core/src/db/chunks.js) 使用 Web 标准 `crypto.subtle.digest('SHA-256', ...)` 计算与 `db.chunk_size`（默认 65,536 字节）对齐的 `{ version: 1, totalBytes, chunkSize, sha256, chunks[] }`，保存为 `gallery-<version>.sqlite.chunks.json`。

## 浏览器端加载与混合查询 (`@gallery/search`)

[检索加载器](../../packages/search/src/load.js)、[查询调度](../../packages/search/src/query.js) 与 [页面挂载](../../packages/search/src/mount.js) 在 `/search/` 页协同执行：

1. **判断是否需要台词检索**。搜索页默认显示台词输入框。首次进入「找作品」（`/search/#titles`）才读取作品目录，按正题、别名、作者等过滤全部作品。结果每次追加 50 部。切回台词后仍可返回先前的作品筛选结果。台词表单先检查 `coverage`，再用 `foldText` 折叠输入、转小写并按 Unicode 码位计数。无台词或不足两字时就地提示。首次有效查询才加载 SQLite 运行时和 OpenCC 词典，带 `?q=` 的直达链接也走同一路径。提交不同关键词或切换作品范围后，`q` 和 `series` 记入当前标签页的浏览历史。后退或前进会从 URL 恢复表单并重新检索，重复提交相同条件仍可重试。
   - 在「找作品」点开详情后，当前历史条目记住筛选词、已展开数量和作品地址。后退重建页面时，按最新目录找到这部作品并恢复焦点。新标签打开相同地址时从首批浏览。[作品筛选实现](../../packages/site/src/lib/title-search.js)
   - 作品地址须对应站内单段作品 ID。目录中仍有有效作品时可继续筛选，全部条目损坏时可重新加载。
   - 成功的作品目录在本次挂载期间保持不变；首次非空筛选才缓存正题、简介、别名、作者、画师和标签拼成的小写文本，之后复用。空查询直接展示目录，不提前分配文本索引。这里保留作品筛选的原有小写比较，不套用台词的繁简或全半角规则。
2. **读取固定发布版本**。搜索页绑定 `config.db.release`。默认整库路径先并行加载查询模块和数据库加载器；加载器就绪并确认版本与预算后，立即并行下载数据库、初始化 SQLite，无需等繁简词典。读取响应流时执行 `db.whole_download_max_bytes` 上限，默认 30 MiB，整库 SHA-256 匹配后再打开。开启 `features.range_search` 后，首次有效查询创建 Worker。Worker 先验证页面固定的 `chunksSha256`，再用清单中的摘要逐块校验。旧数据库指针缺少清单摘要时沿用整库路径。
   - 静态托管有时会用 gzip 传输完整的 SQLite 文件。浏览器能读到有效的 `Content-Length` 时，先用它检查传输是否超过下载预算。启用 gzip 时，该头记录压缩后的字节数。随后，加载器对浏览器解压后的正文逐段执行同一预算，并按发布清单核对完整文件的长度和 SHA-256。[整库读取实现](../../packages/search/src/whole.js)
   - 旧页面缺少固定版本时仍可读发布清单。清单正文上限为 64 MiB，超限会取消读取并尝试下一个图源。
   - [并行资源加载器](../../packages/search/src/resources.js) 为每次尝试单独管理取消与数据库所有权。查询模块加载失败或页面销毁时，正在下载的库被取消；已经打开或随后才返回的库也会关闭。下一次重试不受旧任务收尾影响。SQLite 初始化仍由[开库运行时入口](../../packages/core/src/db/open.js)共享，未改变建库、旧导出或 Worker 的初始化实例。
   - 开库运行时入口不依赖建库模型，默认整库浏览器包不再夹带 Zod 模型校验代码。真正的首次查询仍需下载 SQLite Wasm 和词典，资源传输速度会影响等待时间；并行加载不承诺固定首查时长。
3. **混合查询调度 (`queryLines`)**：
   - 页面挂载层同时只执行一个查询，并保留一个最新待执行请求。连续改词、清空或输入过短词会淘汰尚未执行的旧请求；主线程资源就绪后及 Worker 启动失败回退时还会检查请求身份。已进入 SQLite 的同步查询不强行中断，其旧结果不覆盖新条件。分页与历史恢复沿用同一请求身份。[调度回归](../../packages/search/test/search-scheduling.test.js)
   - 归一化长度 **`>= 3`**：对引号转义为 FTS5 短语 `ftsPhrase(normalized)`，查询 `lines_fts MATCH ?`；
   - 归一化长度 **`=== 2`**：因 trigram 索引最小为 3 字符，转用 `likePattern(normalized)` 执行 `l.text_norm LIKE ? ESCAPE '\'` 扫表（可选拼入 `s.id = ?` 过滤）；
   - 按 `s.sort, s.id, i.number, i.id, c.number, c.id, p.n, l.id` 排序（`l.id` 按模型阅读顺序写入，`l.ord` 仍是气泡永久编号），每次取 `limit + 1` 行计算 `hasMore`（默认每批最多 50 条），并生成带气泡锚点的直达链接 `/<series>/<issue>/<chapter>/#p<n>b<i>`。
   - 打开台词后按后退，即使浏览器重建搜索页，也能回到已展开的结果和刚选中的链接。恢复时核对查询参数、检索库摘要和气泡地址。新标签页打开同一搜索地址时从首批开始。

| 查询或加载输入 | 预期行为与结果 |
| --- | --- |
| 查询 `"的"` 或纯标点 `"……！？"` | 页面显示最少字数提示，无需加载台词检索代码或数据库 |
| 查询 `"希望"`（归一化 2 字） | `mode: 'like'`，绕开 FTS5 trigram 执行带转义的 `LIKE` 查询 |
| 整库下载时 `.sqlite` 响应流比 manifest 声明多出 1 字节或超出 30 MiB 上限 | `readBoundedResponse` 中 `reader` 立即 `controller.abort()` 并抛错，拒绝交给 Wasm |

## 按需读取与多源切换 (`@gallery/core/chunkfetch`)

[分块文件组装](../../packages/core/src/chunkfetch/chunked-file.js) 已实现并单测多源探测（`probe`）、并发去重（`SharedJob`）、LRU 块缓存、EMA 源选择（`SourceSet`）、逐块 `crypto.subtle` SHA-256 校验，以及所有源无视 HTTP Range 时向上抛出 `needs-whole`（避免被判为网络耗尽而无法触发整库降级）。

Worker 把 SQLite 的同步读请求交给分块读取器。相同块可从缓存复用，坏块会尝试备用 CDN。所有源忽略 Range 时，预算内改用整库重试同一查询，超限则向读者显示错误。Worker 无法启动时，页面也可以走整库路径。两字 `LIKE` 可能扫过许多数据页，实际流量取决于查询。 [只读 VFS](../../packages/core/src/db/vfs.js) · [Worker 会话](../../packages/search/src/worker.js) · [回归测试](../../packages/search/test/range-vfs.test.js)

## 纯静态剧情 RAG（`@gallery/core/rag` 与 `@gallery/search/rag`，`features.rag`）

`features.rag` 默认关闭；关闭时 `/search/` 页面与前端构建产物完全不含工作台 DOM 与脚本（`pagehaven:rag-page` 别名指向 [空实现](../../packages/search/src/rag/noop.js)）。启用后复用 `/search/#rag` 单路由标签页，并在切换到 `#rag` 时才动态 `import('pagehaven:rag-page')` 挂载 [RAG 工作台组件](../../packages/site/src/components/RagWorkbench.astro) 与 [工作台控制器](../../packages/search/src/rag/mount-rag.js)：

- **P0 词法滑窗剧情检索**：[词法剧情检索](../../packages/search/src/rag/retrieve-lexical.js) 基于 [查询词拆分](../../packages/core/src/rag/chunker.js)（`extractQueryTerms`）从既有 `gallery.sqlite` 命中台词及可选 `annotations` 画面标注，按同话页窗聚合高分片段并用 `hydrateWindowFromDb` 回填有序上下文；含对话气泡的窗口指向 `/<series>/<issue>/<chapter>/#p<n>b<i>`，仅含画面标注的无台词分镜指向 `/<series>/<issue>/<chapter>/#p<n>`，且通过 `annotatedPages` 支持纯无声漫画启用 `#rag`。
- **本地防剧透白名单**：[防剧透模块](../../packages/search/src/rag/spoiler.js)（`buildSpoilerAllowlist`）读取浏览器既有的 `gallery:progress:<chapterKey>` 键并核对 URL 后，按作品章节顺序放行已读话，不修改或迁移既有存储结构。
- **零成本复制 Prompt 与安全 BYOK 问答**：[提示词构造器](../../packages/search/src/rag/prompt.js)（`buildRagPrompt`）生成带 `[1]` 编号与出处的提问包，供零成本复制到外部 AI 工具（剪贴板受限时展开只读文本框）。[BYOK 客户端](../../packages/search/src/rag/byok.js) 支持浏览器直连 OpenAI-Compatible 流式 SSE（仅限 HTTPS 与本机环回地址），默认保存在 `sessionStorage`、显式勾选才存入 `localStorage`（`pagehaven:rag-byok`，绝不进入书架 `pagehaven-reading-backup`）；`renderCitedAnswer` 全程使用文本节点与站内气泡路径正则创建引用链接，禁止 `innerHTML`。

## 混合语义向量索引（PHRG v1，`features.semantic_search`）

启用 `features.semantic_search` 后，构建链会在建库后运行 [build-rag.mjs](../../scripts/build-rag.mjs) 与 [rag-embed.mjs](../../scripts/lib/rag-embed.mjs)：

- **零原生 ML 依赖与多提供方**：构建与浏览器共用的 `@gallery/core/rag` 只用 Web 标准 API。支持 `local-hash`（零下载字符 n-gram）、自建 `openai-compatible` 端点与自托管 `onnx-cdn`（`WordPieceTokenizer` + ONNX Runtime），并通过内容指纹缓存（`rag-cache.json`）复用未改动片段的向量。
- **PHRG v1 二进制与 HTTP Range 读取**：[格式编解码](../../packages/core/src/rag/format.js) 写出 80 字节小端头部的 `out/rag/rag-<version>.bin`（低于 `ivf_threshold` 用 Flat-SQ8，达到阈值用球面 k-means `IVF-SQ8`）与 64 KiB 分块清单，写回 `manifest.rag` 并由 [publish-r2.mjs](../../scripts/publish-r2.mjs) 随发布上传、由 [check.mjs](../../scripts/check.mjs) 拦截其进入 `dist/`。浏览器端 [向量加载器](../../packages/search/src/rag/vector-load.js) 在 IVF 模式下优先经 `@gallery/core/chunkfetch` 按需请求头与命中簇分块（失败或不可 Range 时在预算内退回整份 SHA-256 校验），由 [查询向量器](../../packages/search/src/rag/onnx-embedder.js) 核对自托管资产 SHA-256 后存入 Cache Storage（`pagehaven-rag-models-v1`），最后经 [引擎调度](../../packages/search/src/rag/engine.js) 与 `fuseRrf` 完成 RRF 混合重排；向量链路异常时自动透明降级为 P0 词法检索。
- **Phase 3 可选 Workers AI 加速壳（`features.rag_function`）**：仅当部署目标为 Cloudflare Workers 且开启 `features.rag_function` 时，通过 [rag-worker.js](../../packages/platform/src/workers/rag-worker.js) 暴露无状态 `POST <function_api_path>/{embed,answer}`；[边缘推理客户端](../../packages/search/src/rag/edge.js) 与 [工作台控制器](../../packages/search/src/rag/mount-rag.js) 在未填写 BYOK 时优先走边缘向量与 SSE 回答，404/405/429/5xx 或断网时本会话自动锁定退回浏览器本地向量/词法检索、Copy Prompt 或 BYOK。

## 验证钩子

- SQLite 建库与对象路径测试：[db.test.js](../../packages/core/test/db.test.js)、[build-db.test.mjs](../../scripts/test/build-db.test.mjs)、[object-prefix.test.mjs](../../scripts/test/object-prefix.test.mjs)
- 检索查询与空态回归：[search.test.js](../../packages/search/test/search.test.js)、[empty-state.test.js](../../packages/search/test/empty-state.test.js)、[search-page.test.js](../../packages/site/test/search-page.test.js)
- 并行加载与资源回收：[search-resources.test.js](../../packages/search/test/search-resources.test.js)、[浏览器请求门闩回归](../../scripts/test/search-loading.test.mjs)
- 分块 Range 与校验单测：[chunkfetch.test.js](../../packages/core/test/chunkfetch.test.js)
- RAG 索引、安全渲染与浏览器验收：[core/rag.test.js](../../packages/core/test/rag.test.js)、[core/annotations.test.js](../../packages/core/test/annotations.test.js)、[rag-worker.test.js](../../packages/platform/test/rag-worker.test.js)、[search/rag.test.js](../../packages/search/test/rag.test.js)、[build-rag.test.mjs](../../scripts/test/build-rag.test.mjs)、[rag-browser.test.mjs](../../scripts/test/rag-browser.test.mjs)

## 延伸阅读

- 归一化与模型来源：[数据模型与归一化模块](data-model-and-normalization.md)
- 前端搜索挂接与深链高亮跳转目标：[阅读器与书架模块](static-reader-and-bookmarks.md)

证据状态：除特别标注外，本页基于当前源码已确认。
