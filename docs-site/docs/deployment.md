# 多模式运行与多平台部署

Pagehaven 把“业务站点静态输出”与“大体积媒体/检索库”彻底拆开：**同一份 `dist/` 可部署到多个免费边缘托管平台，而 WebP 图片与 SQLite 检索库统一上传至私有 Cloudflare R2 并经 CDN 域名分发。**

## 本地运行模式对比

| 模式 | 命令 | 适用阶段 | 默认输出/端口 |
| --- | --- | --- | --- |
| 本地样本站 | `pnpm run demo`（可加 `-- --range`、`-- --rag`、`-- --rag --rag-function`） | 零 CDN 同源体验《潮汐手记》阅读、HTTP 206 按块检索、剧情 RAG 与模拟边缘加速降级 | `http://localhost:4321` |
| 全量构建 | `pnpm run build` | 依次执行 `build:config` → `build:manifest` → `build:db` → `build:rag` → `build:site` → `build:index` → `build:sitemap` | `dist/` 与 `out/` |
| 夹具冒烟构建 | `DATA_DIR=packages/core/test/fixtures/data BUILD_WORK_DIR=/tmp/ph-smoke pnpm run build` | 在隔离工作目录中验证构建链路，不污染仓库共享生成物 | `$BUILD_WORK_DIR/{dist,out}` |
| 静态构建预览 | `pnpm --filter @gallery/site run preview` | 验收最终静态 HTML、文字层、`404.html` 与检索页面 | `http://localhost:4321` |
| 可视化配置工具 | `pnpm run customize` | 安全调整 `site.config.yaml` 中的外观、Logo 与功能开关（含 `range_search`、`rag`、`semantic_search`） | `http://127.0.0.1:4318/#token=...` |
| 应急清缓存 | `pnpm run purge -- [--prefix] [<url> …]` | 零 SDK 同时支持 EdgeOne `CreatePurgeTask` 与阿里云 ESA `PurgeCaches`（支持 `PURGE_DRY_RUN=1`） | 标准输出任务 ID |
| 独立文档站开发 | `pnpm --dir docs-site install --frozen-lockfile && pnpm --dir docs-site run docs:dev` | 编辑文档站与观察双语搜索刷新 | `scripts/docs-dev.mjs` 固定开发端口（默认 `4173` 等以启动日志为准） |

## 多平台静态托管矩阵

`@gallery/platform`（`packages/platform/src/targets.js`）声明了 5 个支持目标，其中 `DEFAULT_RELEASE_TARGETS`（即 `--target all` 展开集合）包含 `edgeone`、`esa`、`github`、`workers`，传统 Cloudflare Pages 保留为独立的 `cloudflare` 目标：

| 目标 ID | 文件数上限 / 业务守卫 | 总大小上限 / 单文件上限 | 预览支持 | 公开响应配置与控制模板 |
| --- | --- | --- | --- | --- |
| `edgeone` | 不设总文件预算守卫 | 单文件随全站 20 MiB 守卫 | 支持（`-e preview`） | 公共 `edgeone.json`、`_headers`、`404.html` |
| `esa` | 硬上限 `2,000`（预留 `1` 证明文件 → 业务 ≤ `1,999`） | 总大小 `1,024,000,000 B`（预留 `4,096 B` 证明） | 支持（staging DNS + TLS 校验） | `esa.jsonc` 控制模板不进 `dist/`，临时副本注入项目名后部署 |
| `github` | 无额外文件数上限（全站 `18,000` 守卫） | 总大小 `1,000,000,000 B` | **不支持**（`preview` + `github`/`all` 拒绝） | 必含 `.nojekyll`、`404.html`、`index.html`；推向 `gh-pages` 分支 |
| `workers` | `18,000`（预留 `1` 证明文件 → 业务 ≤ `17,999`） | 单文件随全站 20 MiB 守卫 | 支持（独立 `CLOUDFLARE_PREVIEW_WORKER_NAME`） | `wrangler.jsonc` 不进 `dist/`；默认 Static Assets + `404-page` 零函数入口；仅当开启 `features.rag_function: true` 时注入 `main`、`ai: { binding: 'AI' }`、`vars` 与 `run_worker_first` 并在临时部署副本附带 `rag-worker.js`（其余目标零差异） |
| `cloudflare` | `18,000` | 单文件 `20 MiB`（平台 25 MiB 下留余量） | 支持（`--branch preview`） | 传统 Pages 入口，不进入默认 `all` |

> 关闭 `features.platform_config: false` 时，构建不再生成 `_headers`、`_redirects` 与 `edgeone.json`；站点依赖相对 URL 与标准 HTTP 语义保持纯静态可用。

## 不可变 R2 存储与三阶段发布

`.github/workflows/release.yml` 编排整套发布剧本，确保**站点 HTML 绑定构建时固定的 `gallery.searchDb` 版本**，绝不让旧页面查到新版本结构，也不在部分平台失败时移动线上共享指针：

1. **`pnpm run publish:r2`**：校验安全对象路径后，把版本化检索库（`db/gallery-<version>.sqlite` + `.chunks.json`）、可选 RAG 向量索引（`rag/rag-<version>.bin` + `.chunks.json`，当 `manifest.rag` 非空时）、覆盖图与缺失图片上传到 R2 私有桶，并写出不可变版本清单 `manifest-<version>.json`；旧线上指针暂存为 `out/manifest-previous.json`。
2. **`pnpm run release:prepare`**：记录当前线上 `manifest.json` 的 ETag 与构建指纹到 `out/release-state.json`（预览与仅上传模式不启用生产指针）。
3. **`pnpm run deploy:<target>`**：Makers 使用冻结安装的官方 SDK 上传静态目录，并等待目标部署成功。Makers 预览需要项目已有生产部署。Cloudflare 和 ESA 使用 `wrangler@4` 和 `esa-cli@1.0.13`。其中 `workers` 与 `esa` 会复制临时上传副本并写入**随机部署证明文件**，随后从目标 HTTPS 根地址（ESA staging 使用指定控制台 IP 但保留 Host、SNI 与 TLS 证书校验）请求该随机文件，核对无误才写入成功回执。
4. **`pnpm run release:activate`**：核对本次选定所有目标均已产出一模一样的版本与内容指纹回执后，使用 `If-Match: <etag>`（首次发布用 `If-None-Match: *`）原子切换 `manifest.json`。
5. **`pnpm run push:search` 与 `pnpm run status`**：比对 `manifest.json` 与 `manifest-previous.json` 的新增页面 URL，分批（≤ 10,000/批）推送至 IndexNow（若已配置 `seo.indexnow_key`），并回写 `STATUS.md`。

## 环境变量与密钥矩阵

### 构建与路径覆盖变量（非敏感）

| 变量名 | 默认值 / 可选值 | 用途 |
| --- | --- | --- |
| `BUILD_WORK_DIR` | 无（不设则使用仓库根） | 隔离单次构建的生成目录、Astro 缓存、平台模板与默认 `dist/` / `out/` |
| `CONFIG_FILE` | 仓库根 `site.config.yaml` | 覆盖配置文件路径 |
| `DATA_DIR` | 仓库根 `data` | 覆盖漫画元数据与台词目录 |
| `DIST_DIR` | 仓库根 `dist` | 覆盖静态站点输出目录 |
| `OUT_DIR` | 仓库根 `out` | 覆盖清单、SQLite 与临时回执输出目录 |
| `DEPLOY_TARGET` | 无（单个目标或 `all`） | 让 `pnpm run check` 额外校验对应目标的文件/字节预算 |
| `DEPLOY_ENV` | `production` \| `preview` | 区分生产与预览部署计划 |
| `RELEASE_VERSION` | 默认 UTC 日期 `YYYY-MM-DD` | 固定本次发布版本号（仅允许字母数字与 `._-`） |
| `CHAPTERS` / `LABELPLUS_PAGES` | 逗号分隔章节 key；`auto` \| `number` \| `sequence` | 控制 `ingest:labelplus` 与 `ingest:ocr` 范围与页码映射 |
| `INDEXNOW_ENDPOINT` | `https://api.indexnow.org/indexnow` | 覆盖 IndexNow 推送端点（测试或代理使用） |

### CI 机密凭据与环境配置（严禁写入仓库或前端代码）

| 用途范围 | GitHub Actions Secrets（机密） | GitHub Actions Variables（非机密，亦兼容 Secrets 回退） | 说明与最小注入范围 |
| --- | --- | --- | --- |
| 对象存储发布（R2） | `R2_ACCESS_KEY_ID`、`R2_SECRET_ACCESS_KEY` | `R2_ACCOUNT_ID`、`R2_BUCKET`、`R2_ENDPOINT`（可选） | 仅注入 `release:check`、`verify:manifest`、`release:prepare`、`publish:r2`、`release:activate` 与 `status` 步骤 |
| Cloudflare Workers / Pages | `CLOUDFLARE_API_TOKEN` | `CLOUDFLARE_ACCOUNT_ID`、`CLOUDFLARE_WORKER_NAME`、`WORKERS_DEPLOY_URL`（`workers` 预览另需 `CLOUDFLARE_PREVIEW_WORKER_NAME`、`WORKERS_PREVIEW_DEPLOY_URL`） | 仅注入 `deploy:workers` / `deploy:cloudflare` 及 preflight 步骤 |
| EdgeOne Pages | `EDGEONE_API_TOKEN` | `EDGEONE_PROJECT_ID`、`EDGEONE_PROJECT_NAME`、`EDGEONE_API_REGION`（可选，默认 `china`） | 核对项目名称和直传类型后，由 SDK 使用该令牌按 ID 上传 |
| 阿里云 ESA Pages | `ESA_ACCESS_KEY_ID`、`ESA_ACCESS_KEY_SECRET` | `ESA_PROJECT_NAME`、`ESA_DEPLOY_URL`（预览另需 `ESA_PREVIEW_IP`） | `esa-cli@1.0.13` 搭配 `--no-preview`，预览通过 `deploy-ready` 指定测试 IP 连接校验 |
| 应急 CDN 清缓存（`purge`） | `EDGEONE_SECRET_ID`、`EDGEONE_SECRET_KEY`、`ESA_ACCESS_KEY_ID`、`ESA_ACCESS_KEY_SECRET` | `EDGEONE_ZONE_ID`、`ESA_SITE_ID`（可选 `EDGEONE_API_ENDPOINT`、`ESA_API_ENDPOINT`、`PURGE_DRY_RUN=1`） | 仅手动运行 `pnpm run purge` 时按需提供，缺凭据自动跳过，双端互不阻断 |
| GitHub Pages 与写回签名 | `RELEASE_SIGNING_KEY`、`GITHUB_PAGES_TOKEN`（同仓库可省略，自动回退 `github.token`） | `GITHUB_PAGES_REPO`（可选，默认 `github.repository`） | 校验 `.nojekyll`、`404.html`、`index.html` 后以 SSH 签名提交推至 `gh-pages`，并在发布末签名写回 `STATUS.md` / `data/text` |

> GitHub Actions 发布入口配置在 `.github/workflows/release.yml`，作业原生绑定 `environment`（与 `inputs.deploy_env` 联动：`production` / `preview`），按步骤粒度最小授权注入上述独立 Secrets 与 Variables，构建与检查步骤均不接触发布凭据。**绝不可在任何配置文件、日志或文档中打印或保存真实凭据。**

## 生产上线前核对清单

1. `site.config.yaml` 中 `site.domain` 与 `images.hosts` 已替换为真实域名，不再保留 `example.org`、`localhost` 或占位主机（`releasePlan` 会在生产发布时直接拒绝示例域名）。
2. 目标 CDN 域名已正确配置 S3v4 私有回源到 Cloudflare R2，且静态读响应头包含浏览器访问 SQLite 与字体/页面所需的 `Access-Control-Allow-Origin`、`ETag` 与合理 `Cache-Control`。
3. 如启用 `seo.indexnow_key`（8–128 位 `[A-Za-z0-9-]`），确认 `dist/<key>.txt` 已一并生成。
4. 本地已跑通 `pnpm run build` 与 `DEPLOY_TARGET=all pnpm run check`（或具体目标）且退出码为 `0`。
5. 首次接入新平台先执行一次 `DEPLOY_ENV=preview` 真实部署并抽检阅读、`/search/` 台词跳转与 `/library/` 本地读写。
