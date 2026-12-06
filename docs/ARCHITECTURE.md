# ARCHITECTURE.md — 技术档案与决策

[返回「页间 · Pagehaven」项目说明](../README.md)

> 本文件记录**是什么、为什么**。规范（必须怎么做）在 `CLAUDE.md` / `AGENTS.md`，
> 改了这里的决策要同步改那边的规则，反之亦然。
> 每节末尾的「决策记录」按时间追加，不删旧条目。

## 0. 目标与约束

**页间 · Pagehaven** 是通用的公开静态漫画站点：作品 / 期 / 话 / 页浏览；期数等元数据检索；台词
（画面文字）**子串级**全文检索；自动 sitemap；台词以可选中的文字层叠在图片上，
同时对爬虫可见。

四条硬约束，优先级从高到低：

1. **多平台快速流转**：EdgeOne Makers、ESA Pages、GitHub Pages、Cloudflare Workers
   之间保持可迁移，旧 Cloudflare Pages 独立入口继续保留。切换耗时尚未实测。
   GitHub Pages 是最小公分母——没有自定义响应头、没有重定向、
   没有函数——站点在这种条件下必须完整可用。
2. **弃维护后仍能存活**：维护者可能长期不再操作。账号级依赖只允许域名、R2、
   至少一个 CDN 账号三处。
3. **全部免费层**：静态优先，函数只作可选加速。
4. **维护者没有电脑**：一切操作只在手机浏览器、GitHub App、Codespaces 里完成。

非目标：用户系统、评论、在线上传后台、服务端渲染。VPS 被明确排除——月付停了、
系统没人打补丁，它比任何免费边缘平台死得都快。

## 1. 架构

构建依赖由 `pnpm-workspace.yaml` 登记 `packages/*`，根脚本与包间引用通过 `workspace:*` 显式链接；`docs-site/` 保持独立工作区与锁文件。构建入口从站点包自身解析 Astro，不依赖根目录提升的间接依赖。阅读器同步脚本使用站点包显式声明的构建期 esbuild（复用既有锁定版本），由 Astro/Vite 虚拟模块打包本地 ESM 源码并内联单个 IIFE；浏览器无需额外下载核心模块。隔离构建同样复制构建辅助模块并链接声明的依赖与开发依赖。当前使用 Astro 7.4.12；依赖覆盖同样维护在工作区配置中，移除不用的 `astro>sharp` 可选依赖，并沿用既有兼容版本覆盖。干净环境须分别冻结安装业务与文档依赖后验证。

```
原始稿 (LabelPlus txt / 人工校对的 OCR JSON)
        │  ingest（LabelPlus 可在发布流水线里导入；OCR 草稿须校对并显式接受）
        ▼
data/meta/*.yaml + data/text/<series>/<issue>/<chapter>.json ← 仓库（公开）
        │  build（云端 CI 构建；Makers 构建机仅作纯静态构建备用）
        ▼
dist/            静态 HTML(每话一文件，内嵌文字层) + 元数据索引 JSON 分片 + sitemap.xml
gallery.sqlite   FTS5 trigram 台词库；manifest.json；dist 归档
        │
        ├─ dist ──────────→ Makers | ESA Pages | GitHub Pages | Workers（旧 Pages 入口保留）
        └─ 图片/DB/归档 ──→ Cloudflare R2（私有桶，唯一持久数据源）
                               └─ 图片域名 img.<domain>：EdgeOne + ESA，CNAME 接入，
                                  以 S3 私有回源（SigV4）读 R2；所有读取都经这里
浏览器端检索：sqlite-wasm 本地查询；默认限额整库下载，可选 Worker + Range VFS 按块读取
```

**R2 是唯一的真实数据源，且永远私有。** 读取一律经 CDN 域名——CDN 持有回源
凭据，站点、浏览器、GitHub Pages 都不需要知道 R2 的存在；写入只发生在 CI 里。
仓库里的 `data/` 是可再生的输入，`dist` 是可再生的产物，任何托管平台都只是缓存。
Makers Blob / KV、Cloudflare D1 一律不作为必需依赖。

## 2. 预算（`pnpm run check` 里那些数字的来历）

| 限制 | Cloudflare Pages | EdgeOne Makers（免费版） | GitHub Pages |
|---|---|---|---|
| 单站文件数 | 20 000 | 20 000 | — |
| 单文件 | 25 MiB | 25 MB | 100 MB（git） |
| 站点总量 | — | 5 GB（含历史部署） | 1 GB（软限） |
| 构建 | 500 次/月（不用它） | 500 次/月、20 分钟、4C6G | 10 次/小时 |
| 函数 | Workers 运行时 | Edge 5 MB 包、300 万 ms CPU/月；Cloud 128 MB 包、30–120 s | 无 |

结论：**每话一个 HTML**（阅读器内翻页，`#p12` 深链）而不是每页一个；元数据索引
按作品分片；图片和 DB 绝不进 dist；守卫线取 18 000 文件 / 20 MB 留余量。
Edge Functions 的 CPU 配额小到放不下任何检索逻辑，所以函数版检索只能在
Cloudflare Workers 或 Makers Cloud Functions，且永远可选。

## 3. 平台矩阵

存储签名请求、Makers 项目核对和 Makers/ESA 清缓存请求只发送到配置的 HTTPS 端点，本机模拟服务可使用 HTTP。遇到 HTTP 重定向时，本次操作报错，由维护者核对端点后重试。

R2 存储请求通过独立连接池使用 TLS 1.3 和 `X25519MLKEM768`，继续验证证书链与主机名；运行时或远程存储端点不支持时明确失败，不回退经典密钥交换。启用环境代理时，存储端与 HTTPS 代理的 TLS 连接都遵循这一要求。本机 HTTP 模拟端点直接连接，不经过环境代理。对象操作仍使用 SigV4，浏览器仍从 CDN 读取资源。

本地并行构建可为每个任务设置独占的 `BUILD_WORK_DIR`。平台配置生成到该任务目录，Workers 与 ESA 模板的 `assets.directory` 相对此次模板定位该任务的静态产物。Makers 与 GitHub Pages 继续读取同一次构建的公开目录。

### 四平台扩展矩阵（2026-11-02，工作区实现，尚未部署验收）

保留静态核心与根域名部署方式，新增 Workers Static Assets 和 ESA Pages。
现有 `cloudflare` 仍明确表示 Cloudflare Pages，新增 `workers` 不改变旧命令含义；
`all` 调整为 EdgeOne Makers、ESA Pages、GitHub Pages、Workers 四个目标。
GitHub 项目站的 `/仓库名/` 子路径仍不在本轮支持范围；使用自定义域名或用户站根目录。

| 边界 | EdgeOne Makers | ESA Pages | GitHub Pages | Cloudflare Workers |
| --- | --- | --- | --- | --- |
| 页面形态 | 静态目录 HTML | 静态目录 HTML | 静态目录 HTML | Static Assets，静态目录 HTML |
| 手机阅读界面 | 共用 `features.mobile_reader`，静态 HTML 加浏览器按需触控层 | 同左 | 同左，不依赖平台 API | 同左，不增加 Worker 逻辑 |
| 平台配置 | `edgeone.json` | `esa.jsonc`，`404Page` | `.nojekyll`、可选 `CNAME`、静态跳转兜底 | Wrangler assets 配置、`_headers`、`_redirects`、404 页面 |
| 文件预算 | 仍遵守仓库 18,000 文件 / 20 MiB | 总计 2,000 文件、1,024,000,000 字节，含下述验证文件预留；CLI 另验部署包 | 额外限制站点总大小 1,000,000,000 字节 | 总计 18,000 文件 / 20 MiB，含下述验证文件预留 |
| 检索与数据 | 浏览器执行（SQLite / PHRG v1 / Copy Prompt / BYOK），共用版本化 CDN 资源 | 同左 | 同左 | 检索与数据加载仍在浏览器；关闭 `features.rag_function`（默认）不设 Worker，开启后仅可选 Workers AI 推理壳（不可用时退回浏览器） |
| 预览 | 独立 preview | staging；CI 按控制台测试 IP 连接，保留正式域名的 Host 与 TLS 校验 | 未配置，继续拒绝 | 独立预览 Worker，禁止覆盖生产 |
| 发布入口 | GitHub Actions 手动工作流 | 同左 | 同左 | 同左 |

部署工具运行契约（2026-11-27）：Makers 从根工作区冻结安装的官方 SDK 读取静态目录，按项目 ID 提交，并等待对应环境的部署成功才记录回执。SDK 要求项目已有生产部署才能发预览。新项目的首次生产部署仍由维护者决定。
ESA、Workers 与旧 Pages 目标使用 `pnpm --package=<版本范围> dlx <可执行名>`，分别运行 `esa-cli@1.0.13` 和 `wrangler@4`。
GitHub Pages 继续直接校验并发布静态目录，不经包管理器下载部署 CLI。
启动器区分 pnpm 的 JavaScript 入口与原生可执行文件，不调用 shell；包管理器不可用时明确失败。
本地执行测试不代替真实平台预览验收。

内部审查后的修复契约：Workers 与 ESA 每次部署在隔离的上传副本中增加一个随机命名的
验证文件，绑定本次随机值、目标、版本、指纹与环境；共享 `dist` 和归档不包含该文件。
线上确认必须读取本次验证文件，不能用其他目标共用的 `release.json` 代替。两端预算均为
该文件预留一个名额和 4 KiB；因此 ESA 的业务静态产物最多 1,999 文件。
ESA 测试 IP 连接使用独立的 Undici 连接器及其协议兼容层，交给原生 `fetch`，保留 Host、SNI 和 TLS 校验。加载该模块不替换全局请求连接器，其他请求继续沿用已启用的环境代理。

平台标识与凭据只从 secrets 输入，配置文件从 `site.config.yaml` 派生。
ESA 预览使用 `ESA_PREVIEW_IP` 在单次验证请求内选择测试节点，不修改系统 hosts，
不要求维护者操作电脑，也不依赖需手工续期的临时访问令牌。
ESA 的套餐资格和费用须由维护者核对；适配器不自动开通付费服务。
超出 ESA 文件数限制不改为函数取数，也不静默拆分站点。
新增平台只有在目标入口返回本次随机验证文件、各字段均匹配后才记录成功；本地测试不表示线上验收。

官方依据：[ESA 限额](https://help.aliyun.com/zh/edge-security-acceleration/esa/user-guide/what-is-functions-and-pages/)、
[ESA 路由](https://help.aliyun.com/zh/edge-security-acceleration/esa/user-guide/build-pages)、
[Workers 静态站](https://developers.cloudflare.com/workers/static-assets/routing/static-site-generation/)。

发布环境约定：各目标的页面都绑定构建时的检索库版本，上传只产生不可变资源。
生产部署全部成功后才启用共享版本指针、写发布状态及通知搜索引擎；预览和仅上传不执行这些步骤。
GitHub Pages 当前没有独立预览目标，`preview` 配合 `github` 或 `all` 必须在上传前拒绝。
预览页面带 `noindex`，生产发布拒绝示例域名。平台适配变更仍须通过手动预览部署验收。
GitHub Pages 推送后需通过 Pages API 确认本次提交构建成功，再记录部署成功；发布凭据需要
Pages 读取权限，页面发布来源必须是 `gh-pages` 根目录。

以下保留旧目标的兼容行为，新增两端与 `all` 语义以上表为准：

| | Cloudflare Pages | EdgeOne Makers | GitHub Pages |
|---|---|---|---|
| 部署 | `wrangler pages deploy dist` | Makers SDK 按项目 ID 上传 dist | 流水线把 dist 推到 `gh-pages` 分支（`GITHUB_PAGES_REPO` / `GITHUB_PAGES_TOKEN`），Pages 发布源指到该分支 |
| 配置生成物 | `dist/_headers`、`dist/_redirects` | `edgeone.json`（headers ≤ 30，redirects/rewrites ≤ 100） | 无；`.nojekyll`、`CNAME`、`404.html`，重定向用 `<meta http-equiv="refresh">` |
| 函数入口 | `functions/`（Workers 运行时，`export default { fetch }`） | `edge-functions/`（isolate，`onRequest`）、`cloud-functions/`（真 Node） | 无 |
| 可选增强分页 | 同源浏览器模块，纯静态可用 | 同左 | 同左；不依赖自定义响应头或函数 |
| 站点自定义 | YAML 在构建期生成名称、Logo、主题和功能设置；同一份静态产物 | 同左；不增加响应头或重定向 | 同左；维护者编辑器不随站点部署 |
| 静态跳转兜底 | 构建前检查规范路径与 dist 边界，输出属性转义；正常路径保持静态 HTML | 同左；不改变平台响应规则 | 同左；纯静态跳转页同样受检查 |
| 检索库对象路径 | 配置与浏览器共用安全相对路径契约；前缀仅含 ASCII 字母、数字、下划线、连字符、点和目录分隔符，拒绝空段及点段 | 同左；不增加平台响应能力 | 同左；构建前拒绝不支持的前缀 |
| 切换动作 | 改站点域名 CNAME，TTL 300 | 同左 | 同左 |

`features.mobile_reader` 默认开启，在不超过 64rem 的触摸或无悬停设备上按需加载独立手机控制界面。
菜单与底部操作、选字模式、进度拖动和分页双击放大通过同一阅读核心协调，不另建进度或书签存储。
窄于 800px 时双页偏好暂呈现单页，恢复宽屏后还原；长条保留原生滚动与浏览器缩放。
手机界面异步接管或退出时先采样实际图内位置，同步变更布局并归位；尚未完整定位或窗口宽度已经变化的恢复事务保留原目标。在当前宽度已经完成定位后，以实际画面保存和交接，不必等待第二个稳定帧。
开关关闭、加载失败、桌面与无脚本使用标准界面。各部署目标使用同一静态产物，不增加响应头或函数。

`features.comimi_reader` 默认关闭；开启后只在阅读设置中提供“增强分页”选项，由用户手动启用。
增强分页使用 Comimi 浏览器模块，三平台运行同一份静态产物，不增加函数、响应头或重定向规则，
也不改变平台配置生成物。模块加载或初始化失败时回退现有阅读器，保留当前页。
Comimi 原生仅支持单页与双页；条漫、文字层和 bbox 高亮继续由现有阅读器承担。
页码桥接保留现有 `#p<n>` 链接、章节进度和首页继续阅读；`#p<n>b<i>` 台词深链仍交给现有阅读器。
模块随站点打包为同源按需加载的脚本，不依赖外部脚本 CDN；未缓存时离线无法首次加载，
此时沿用原阅读器。图片仍按既有方式加载，这项功能不提供整站离线阅读。

仓库默认提供空内容模板与示例域名；三平台均需自行配置目标，生产发布拒绝示例站点及图片域名。
发布按钮通过 GitHub Actions 原生 `environment: ${{ inputs.deploy_env }}`（`production` / `preview`）与按步骤最小授权注入的独立 Secrets（凭据类）及 Variables（非机密 ID/域名/地址，兼容 `vars.X || secrets.X`）传入环境参数，生产启用还需配置 `RELEASE_SIGNING_KEY`（GitHub 已登记的 SSH 签名身份；轮换使用双方支持的 `ssh-mldsa44-ed25519`）；构建前由 `release:check --require-secrets` 预检。检查与归档不再依赖外部邮件密钥。
密钥变量：`R2_ACCOUNT_ID` `R2_ACCESS_KEY_ID`
`R2_SECRET_ACCESS_KEY` `R2_BUCKET` `CLOUDFLARE_API_TOKEN` `CLOUDFLARE_ACCOUNT_ID` `EDGEONE_API_TOKEN`
`EDGEONE_PROJECT_ID`（上传目标）、`EDGEONE_PROJECT_NAME`（部署前核对名称）、`EDGEONE_API_REGION`（token 签发区域：`china` | `global`）。EdgeOne 允许多个同名项目，
所以 `deploy:edgeone` 先用 Pages API 按 ID 核对名字、按名字核对同名唯一性，不一致就拒绝部署；可选
`EDGEONE_SECRET_ID` `EDGEONE_SECRET_KEY` `EDGEONE_ZONE_ID`（云 API 密钥对 + 站点 ID，
只给 `purge` 用，与 Makers 的 token 不是一回事）、`ESA_ACCESS_KEY_ID` `ESA_ACCESS_KEY_SECRET` `ESA_SITE_ID`（阿里云 ESA `PurgeCaches` 清缓存，可选 `ESA_API_ENDPOINT`）。
SEO 只走 IndexNow：key 按协议公开在 `site.config.yaml` 的 `seo.indexnow_key`，不是凭据，
不需要密钥文件；百度链路已废弃。CDN 的回源凭据是一对**只读**的
R2 API token，与 CI 的写凭据分开签发，泄露时各自轮换。

代码分层：`packages/core`（schema、解析器、归一化、DB 构建）、`packages/site`
（Astro）、`packages/search`（浏览器端检索）、`packages/platform`（配置 schema 与配置生成器）。
涉及文件系统与部署命令的编排在 `scripts/`。业务代码不 import 平台 SDK；可选函数检索
与对应平台入口壳尚未实现，`features.search_function` 目前只是预留配置。

**决策记录（2026-10-26）：站点初始化。** `pnpm run init` 在 `scripts/` 层编辑已有
`site.config.yaml`，复用平台层的完整配置校验，保留注释与未选择的字段。交互默认中文，
可切换英文；参数模式默认预览，显式 `--write` 才保存。写入前备份原文件，通过同目录
临时文件原子替换，检测到并发修改则中止。初始化只更新 YAML，派生配置和站点产物仍由
后续完整构建生成。

三平台共用这套初始化语义，配置 schema、部署适配器和发布流程保持不变。`--target`
只选择配置提示，不保存默认发布目标；Cloudflare 项目名使用现有字段，其他平台标识与
凭据继续由 secrets 提供。初始化既不联网验证云资源，也不创建资源或部署。示例域名可
用于预览，生产发布继续执行已有域名校验。工具的 `--ui-lang` 与站点 HTML 的
`--site-lang` 分开，后者不提供界面翻译；预留的函数检索开关不作为初始化选项暴露。

**决策记录（2026-10-28）：站点自定义。** `pnpm run customize` 在 `scripts/` 层启动临时
维护者编辑器，默认绑定回环地址；显式 `--host 0.0.0.0` 可供 Codespaces 转发，端口须
保持私有。地址片段中的临时令牌用于
访问设置接口。正式静态站不包含该服务或配置写接口。编辑器只展示和修改允许的界面
字段，不暴露域名、资源配置或部署设置，不把浏览器偏好存储当成全站配置。

唯一配置源仍是 `site.config.yaml`：`site.logo` 默认 `/favicon.svg`，接受 HTTPS 图片地址
或站内 SVG 路径；`site.tagline` 默认沿用页脚文案，可空。`appearance` 提供纸白、海蓝、
暮紫主题、自定义十六进制主色、标题字体及搜索／书架导航入口，缺失字段保持原外观。
导航隐藏只改变入口显示，不移除页面与读者数据。文字层与增强分页继续使用已有 feature
flag，不开放尚未实现的函数检索选项。导航、favicon 与增强阅读器共用同一个 Logo，
第三方版权和完整许可继续分发。编辑器不上传文件，图片仍受 `dist` 预算约束。

保存复用配置校验、原文备份和同目录原子替换，保留注释与未选择字段；版本摘要防止
覆盖另一编辑器保存的配置。预览随表单编辑更新，保存只修改 YAML，完整构建、检查及
手动发布后才影响全部访客。三平台外观使用同一份 HTML/CSS，不增加函数、响应头或
重定向。本次验收覆盖完整静态构建、浏览器保存与重载、手机布局及并发修改保护，
未执行真实平台预览部署；自动化测试不代表已经完成云端发布。

**决策记录（2026-10-28）：个人书架。** `/library/` 是三平台共用的静态页面，导航与页脚
提供入口，作品页可加入、移出书架并手动选择想读 / 在读 / 已读，默认加入想读。翻页不
自动改变状态，移出书架保留阅读进度；尚无章节的作品可收藏，但不提供阅读链接。书架
支持状态与作品名筛选，继续阅读只采用当前目录中仍有效的章节、标题和页码范围。

每作品以 `gallery:library:<seriesId>` 保存 `{ version: 1, status, updatedAt }`，`status`
为 `want` / `reading` / `read`。已有 `gallery:progress:<chapter key>` 只读复用，不迁移；
坏记录与已移除作品只在展示时过滤，不自动清理。存储失败时使用当前页面内存并提示限制。
数据只属于当前站点的当前浏览器，无账号同步、导入或导出；清除站点数据或换域名不能自动
恢复。书架页带 `noindex`，不进入 sitemap，避免索引依赖个人浏览器数据的空页面；作品
保留字新增 `library`。实现不依赖服务端接口，不改变三平台适配器或发布流程。

**决策记录（2026-10-28）：统一页码书签。** 普通与增强阅读器共用原有
`gallery:favorites:<chapter key>` 字符串数组，成员仍为 `<chapter key>/p<n>`，旧收藏无需
迁移或访问时回写。备注另以 `gallery:bookmark-note:<chapter key>/p<n>` 保存
`{ version: 1, note, updatedAt }`，上限为 200 个 JavaScript 字符串长度单位，作为纯文本显示。
阅读器按当前页码收藏；双页使用页码框的当前页，编辑备注时固定并显示目标页，明确保存
或取消，翻页不自动保存。共享实例让普通和增强分页的收藏变更保持一致，恢复时抑制回写。

书架页增加独立的页码书签区，按作品筛选，提供 `#p<n>` 跳转、备注编辑和移除。页书签不
要求作品已在书架，移出作品书架不删除页书签。显示仅使用当前有效目录中的章节与页码，
旧目录、越界页和坏记录仅过滤，不因读取而清理；读取不改变阅读进度。存储失败保留本页
临时结果并提示限制。此功能延续浏览器本地数据边界，不提供账号同步、导入导出或备份，
仍使用现有 `noindex` 的书架页面，不新增路由、平台配置或服务端接口。

翻页与进度核心继续内联，书签存储与界面以同源浏览器模块复用，避免在每话 HTML 中重复
嵌入同一套收藏逻辑。构建回归检查阅读器脚本的实际依赖图，普通模式只加载所需模块，
不引入检索执行器、SQLite 或默认关闭的增强分页；每话一个 HTML 与无脚本阅读保持有效。

**决策记录（2026-10-28）：增强阅读器界面品牌。** 通过组件公开的 `mascot.default`
与 `translations` 配置，将启动、菜单、加载和错误状态的图标统一为站点 favicon，
将页收藏与说明入口改为「页码书签」「阅读器说明」。宿主适配说明页内容，名称取自
`site.title`，使用中性功能介绍，并提供 `licenses/comimi.txt` 中完整 MIT 许可的链接。
预期界面结构不可用时回退标准阅读器，避免组件更新后留下未适配的界面。

界面调整不修改依赖源码与许可证，不改变第三方作者归属；原版权与许可声明随静态产物
原样保留。依赖包名、内部选择器、技术字段及 `features.comimi_reader` 保持不变，
该开关仍默认关闭。此改动不涉及数据 schema、三平台配置或部署流程。

**决策记录（2026-10-28）：阅读数据备份与恢复。** 现有 `/library/` 增加导出、文件选择、
导入预览和明确确认，不增加账号、网络上传或服务端接口。此决策补充上面个人书架与页码
书签初版中“无导入导出”的边界；自动账号同步仍未提供。静态产物只携带功能模块，
个人备份由浏览器生成或读取，不进入构建产物、sitemap、台词库或站点配置。

备份标记 `pagehaven-reading-backup`。页码级备份沿用 v1，含图内进度时导出 v2，其 `progress[].longOffset` 按图高万分比保存（整数 1–9999，页首省略）。两种版本均可导入，含创建时间及书架、进度、每话收藏页、
独立备注四组记录。按既有存储键白名单读取已持久化数据，不读取其他站点存储或运行时
设置；合法但当前目录未匹配的记录也保留，避免迁移或内容暂时下线时丢失数据。孤立备注
不创建页收藏。导出报告跳过的损坏记录，读取失败不声称成功；本页未保存的临时修改及
尚在编辑的备注必须先处理，避免把未导出的编辑误认为已经备份。

导入限制为 5 MiB、20,000 条逻辑记录（收藏按页计数），严格验证格式、版本、未知字段、
重复标识、规范页码与备注上限。预览不写存储，默认页收藏取并集，其余已有有效记录保留；
只有显式选择使用备份才覆盖同项，绝不删除文件外数据。进度 URL 由章节标识重建，
标题等展示信息取当前目录，不采用外来链接。未匹配记录计数提示，仍由既有目录过滤展示。

预览保存目标原值，确认前及逐项写入时核对变化；旧预览不得覆盖别的窗口更新。
存储失败逆序尝试恢复本次写入，仅在当前值仍是本次写入值时恢复，避免回滚覆盖后来的
修改。浏览器存储没有多键事务，回滚不完整必须如实提示并重新核对，不宣称整体成功。
当前页导入后刷新书架与书签，其他标签页仍依靠原生 `storage` 事件，不更改三平台适配。

**决策记录（2026-10-28）：深浅配色。** 导航提供浅色、深色、跟随系统三种模式，
默认跟随系统；纸色、海蓝、暮紫主题各有深色变量。读者选择保存为当前站点浏览器存储的
`pagehaven:color-scheme`，存储受限时在当前页保留并提示，其他标签页及页面恢复时同步；
系统外观变化只影响跟随系统模式。这项偏好不属于四类阅读记录，不进入阅读数据备份，
也不写入唯一站点配置，不改变平台 schema、部署适配器或发布流程。

正文前的小型内联脚本先恢复已保存的选择，再由 CSS 选择对应语义色，减少打开时的闪白；
无 JavaScript 时使用 `prefers-color-scheme` 跟随系统并隐藏手动控件。正文、表面、链接、
焦点、选区与阅读标注均使用同一套深浅变量，自定义主色为按钮文字和链接分别计算可读色。
书架、检索、备注及阅读控制同步配色，增强分页通过公开接口同步而不重建实例，漫画图像
保持原色。三平台使用相同静态产物，不依赖函数、自定义响应头或新增外部资源。

维护者的自定义工具复用同一套深浅变量，提供只影响当前预览的配色选择；此选择不参与
配置保存或变更检测。站点的默认行为继续跟随读者系统，不新增全站配色模式字段。

**决策记录（2026-10-28）：目录进度导航。** 阅读器按需目录只读已有
`gallery:progress:<chapter key>`，结合索引中已提供的页数显示“暂无进度”“读至第 N / M 页”
或“已到末页”，并把有进度的章节链接指向 `#p<n>`。路由始终从已验证的当前索引构造，
不采用保存记录中的任意链接或标题；越界旧页码限制到当前章页数，坏记录只在展示时忽略。
浏览位置不等同于阅读完成，不自动改变书架的人工阅读状态。

文字筛选与进度筛选可以组合，“定位当前章”重置两类条件。当前章采用阅读器实时页码，
打开目录、页面恢复、窗口聚焦或相关存储变化时刷新个人进度，已加载的索引在本页复用；
筛选输入复用内存结果，目录未打开时不扫描进度。存储读取受限时单独提示，静态章节链接
保持可用，不把失败读取误称为暂无进度。此功能不写入或删除阅读记录，不改变备份格式、
索引结构、每话一个 HTML 的预算、配置 schema 或三平台适配器，也不引入服务端接口。

## 4. 数据模型

- **图片 key**：`img/<series>/<issue>/<chapter>/<n>-<sha256 前 12 位>.webp`（只用 webp：
  avif 编码慢、体积并不更小）。作品封面是 `img/<series>/cover-<hash>.webp`，与页图一起进
  manifest 的 `imageKeys`。内容哈希 = 不可变；R2 对象元数据 `Cache-Control: public,
  max-age=31536000, immutable`。修图 = 新 key + 重建引用页，不依赖清缓存。
- **`data/meta/<series>.yaml`**：作品（`title`、`sort`，可选 `description`、`authors`、
  `artists`、`status`、`year`、`tags`、`altTitles`、`cover`）、期（`number`、`title`、
  `published`）、话（`number`、`title`）、页（`n`、`img`、`w`、`h`），人工维护。
- **`data/text/<series>/<issue>/<chapter>.json`**（每话一文件，控制文件数）：

  ```json
  { "chapter": "sample/vol03/c012",
    "pages": [{ "n": 1, "boxes": [
      { "i": 0, "x": 0.12, "y": 0.08, "w": 0.20, "h": 0.15, "t": "原台词", "tn": "归一化文本" } ] }] }
  ```

  `i` 是页内永久气泡编号，旧稿没有 `nextBoxId` 时仍按 `i` 排序。LabelPlus 重导入时保留文本和几何完全一致且唯一匹配的编号，新增、改动或歧义框使用单调递增的新编号。变更页保存 `nextBoxId`（严格大于所有现存编号）与原稿数组阅读顺序；撤稿时保留空页及游标，永不自动复用退役编号。旧链接不改格式，退役气泡只定位页码。人工编辑须保留既有编号及游标，不得重置或复用；重排或替换漫画页本身、删除整个正式稿不在此自动保护范围内。

  坐标归一化到 0–1，与分辨率无关。`tn` = NFKC → 去空白、标点、符号、控制 / 格式 /
  私用 / 代理字符与变体选择符 → 再 NFKC → OpenCC 繁→简 → 小写；`t` 只用于展示。
  去符号放在 OpenCC 之前，是让两遍归一化看到相同的相邻关系（幂等，索引与查询才对得上）；
  **不去未分配码位**——各引擎 Unicode 版本不同，构建端与浏览器端要算出同一个 `tn`。
  已知限制：CJK 部首补充区（U+2E80–2EF3）会整字被去掉。查询串走同一个函数。
  `w`/`h` 允许为 0：LabelPlus 的标签是一个点，不是框，阅读器对 0 尺寸的框画点标记。
- **LabelPlus 解析**：`>>>>>>>>[文件名]<<<<<<<<` 分块，
  `----------------[n]----------------[x,y,类型]` 为标签，随后到下一分隔符为文本；
  坐标已是 0–1 比例。页码：文件名第一段数字 = meta 的 `n`；任一文件名无数字则整份稿
  按文件出现顺序 1..N（逐文件混用会让 `cover.jpg` 与 `001.jpg` 静默并到同一页）。
  像分隔符但不完全匹配的行不改变解析结果，但作为提示报出来——真实导出若有固定偏差，
  只改解析器顶部的两条正则。这是首选文本来源；无稿时可用 Tesseract 生成 OCR 草稿，
  人工校对后再导入同一 schema，不能直接把机器识别结果当成正式台词。
- **`gallery.sqlite`**：

  ```sql
  CREATE TABLE series  (id TEXT PRIMARY KEY, title TEXT, sort INTEGER);
  CREATE TABLE issues  (id TEXT PRIMARY KEY, series_id TEXT, number REAL, title TEXT, published TEXT);
  CREATE TABLE chapters(id TEXT PRIMARY KEY, issue_id TEXT, number REAL, title TEXT, url TEXT);
  CREATE TABLE pages   (id INTEGER PRIMARY KEY, chapter_id TEXT, n INTEGER, img TEXT, w INTEGER, h INTEGER);
  CREATE TABLE lines   (id INTEGER PRIMARY KEY, page_id INTEGER, ord INTEGER,
                        x REAL, y REAL, w REAL, h REAL, text TEXT, text_norm TEXT);
  CREATE VIRTUAL TABLE lines_fts USING fts5(text_norm, content='lines', content_rowid='id', tokenize='trigram');
  -- 首条语句 PRAGMA page_size=4096（建表之后再设不生效）；末尾 journal_mode=DELETE; VACUUM;
  ```

  `page_size` 必须等于检索端 `requestChunkSize`。查询 ≥ 3 字走 `MATCH`；恰好
  2 字走 `LIKE`（全表扫描，可按作品过滤）；1 字拒绝。结果带 bbox，阅读器据此
  高亮气泡。对象存储上用带版本的 key `db/gallery-<version>.sqlite`（`version` 缺省是
  `<UTC 日期>.<运行序号>`，同一版本号只允许相同内容重试），`db/manifest.json` 指向已启用版本
  （`db: { version, key, size, sha256, pageSize, chunkSize, chunks, chunksSha256 }`，形状见
  `scripts/lib/manifest.mjs` 的 typedef），切换零缓存问题；DB 不进 dist、不进 Blob，
  所以没有 25 MB 托管上限。构建期对导出字节跑一次 `PRAGMA quick_check`，浏览器整库路径在下载前和流读取中执行大小上限并校验整库摘要。分块路径先按页面固定的 `chunksSha256` 校验清单原始字节，再逐块校验。每个站点在构建时绑定自己的 `db`，不随共享指针变化。
  manifest 的 `sourceSha256` 覆盖元数据和完整台词内容；单独重建页面遇到陈旧库时要求重新完整构建。

## 5. 构建与发布

**决策记录（2026-10-26）：导入预览与文件冲突。** LabelPlus 导入的 `--dry-run` 与正式
导入共用解析、章节筛选、页码策略和逐章校验，返回新增 / 更新计划及未变章节，不执行目录
创建或写入；存在错误时仍汇总有效计划，并以非零退出。正式导入继续逐章写入有效结果，
不承诺整批事务。同章多个 `.txt` 大小写变体全部列为冲突，不再静默覆盖选稿，指定冲突章
也不误报缺稿。`data/meta` 与 `data/text` 的扩展名强制小写，避免内容在不同文件系统上
被静默忽略；这些检查由共享数据入口执行，适用于导入与构建。

**决策记录（2026-10-28）：独立内容检查。** `check:data` 复用 `loadGallery` 的 schema
与跨文件关系校验，先确认 `DATA_DIR` 是现有目录；存在但没有内容的目录仍是有效空库。
检查只读，不要求站点配置、构建产物、网络或凭据，不负责核对远端图片。报告区分 `hasText`
表示的已有稿章节和 `tn` 去除首尾空白后非空的可检索框，并汇总其章节、页数；无稿和空稿
仅提示。`--json` 输出结构化报告，失败时统计为 `null`，保留 `issues`，退出码为 1。
机器读取通过 npm 时需加 `--silent`，避免命令标题污染 JSON。此入口方便编辑内容时快速
反馈，完整构建和发布守卫继续由原有 `build`、`check` 执行。

所有流程 = `package.json` scripts，CI 文件只是壳，任何 CI 都能跑：

```
ingest:labelplus   data/raw/labelplus/<series>/<issue>/<chapter>.txt → data/text（CHAPTERS 限定；
                   CHAPTERS 里没稿但 meta 有的话只提示不报错，给 ocr 留路；LABELPLUS_PAGES 选页码策略）
ingest:ocr         显式 CHAPTERS → 缺稿话 OCR → out/ocr-review（JSON、页图与校对 HTML）
                   人工校对后放入 data/raw/ocr，再用 --accept-reviewed 校验导入 data/text
build:manifest     data/meta → out/manifest.json；有存储凭据时核对图片清单（缺 key 全列在
                   out/missing-images.txt）。发布流水线里凭据只给 verify:manifest 那一步
build:db           → gallery.sqlite
build:site         astro build（每话一 HTML，文字层内嵌）
build:index        元数据索引 JSON，按作品分片
build:sitemap      data/meta → dist/sitemap.xml（> 45 000 条时拆成 sitemap index + sitemap-<n>.xml）、
                   robots.txt；seo.indexnow_key 非空时另写 dist/<key>.txt（IndexNow 协议要求）
build:config       site.config.yaml → _headers / _redirects / edgeone.json
check              文件数、单文件、dist 无图片/DB、page_size、配置生成物同步、core 无 node: 导入、
                   sitemap 覆盖每一话（分片 ≤ 50 000 条）、IndexNow key 文件与配置一致
check:data         只读校验现有数据目录与 meta / text 关系，汇总台词覆盖；--json 输出报告
release:check      检查目标、环境与正式域名，拒绝 GitHub Pages 的 preview
release:prepare    生产部署前保存当前指针原文、ETag 与发布身份；清理旧部署记录
publish:r2         上传 gallery-<v>.sqlite(+chunks.json) / archive/site-<v>.tar.zst / 新图片
                   → 逐 key 核对 → db/manifest-<v>.json；不可变 key 不得覆盖不同内容
deploy:cloudflare  deploy:edgeone  deploy:github  deploy:workers  deploy:esa（DEPLOY_ENV=production|preview）
                   核对本地 dist/release.json；Workers/ESA 另上传并读取本次随机验证文件
                   确认目标、随机值、版本、指纹与环境后保存本目标的部署记录
release:activate   所选生产目标全部成功，且版本化清单一致后，用条件写入启用 db/manifest.json
purge              可选救火：EdgeOne CreatePurgeTask（任一目标被拒即失败）与阿里云 ESA PurgeCaches（缺凭据跳过，双端独立执行）
push:search        部署之后（发布流水线写 STATUS 的那一步之后）主动把本次新增的页面推给搜索引擎：
                   IndexNow（seo.indexnow_key，Bing / Yandex / Naver / Seznam 共用）；不走百度。
                   Google 没有普通页面的推送接口，靠 robots.txt 的 Sitemap 声明。
                   新页面 = 新 manifest 与 out/manifest-previous.json 的 URL 差集；--all 推全部
status             写 STATUS.md（只由发布流水线调用）
```

搜索引擎推送的约定：只推差集不全推（引擎按频率与配额判滥发，上万话的站每次全推很快被拒）；
推之前先 GET 线上的 `/<key>.txt` 核对（隔 20 秒最多试 6 次，给 CDN 铺开留时间），不对就一条
都不推——它兼作「站点已上线」的探针；推送失败在流水线里 `continue-on-error: true`，单独标红、
不判已完成的部署失败；页面集合与 sitemap 出自同一份 `scripts/lib/sitemap.mjs`。

版本号、上传顺序、缓存头的约定：带版本号的 key（库、分块摘要、归档、版本清单）一年 immutable，
`db/manifest.json` 只缓存 5 分钟；`chunks.json` 也按 `application/octet-stream` 上传，
免得 CDN 智能压缩把 Range 语义搞坏（§7）；归档格式固定 tar.zst，工具缺失就失败不换 gzip。
归档固定排序、时间、所有者和权限，重复构建同一内容能复用。创建不可变对象使用条件写入；
冲突后核对已存在内容，版本清单只忽略生成时间。启用生产指针时匹配准备阶段的 ETag，
并发更新会被拒绝；同次启用响应丢失可安全重试。部署步骤核对的是清单身份，正常流水线须
连续使用同一份 dist；它不是对目录任意后续修改的逐文件签名。

工作流配置：以 `.github/workflows/` 作为唯一执行入口，`main` 的 `push` 触发检查（`checks.yml`），手动 `workflow_dispatch` 触发发布（`release.yml`）、分支归档（`archive.yml`）与文档站部署（`docs-pages.yml`）。检查步骤：提交信息（本次推送区间）→ check → test → build →
再 check → 用测试样本全量空跑 → 分层提示 → 移动 `last-green`。发布先核对 `main == last-green == GITHUB_SHA`，输入 `chapters`、`target`
（none | cloudflare | edgeone | github | workers | esa | all）、`ocr`、`deploy_env`（production | preview）、
`version`（留空 = 日期.构建号）、`push_all`；步骤：参数与 Secrets 预检 → ingest → build → check → verify:manifest →
release:prepare → publish:r2 → deploy → release:activate → 写 `STATUS.md` → push:search →
上传写回工件后以 `RELEASE_SIGNING_KEY` 签名写回 `STATUS.md` 与 `data/text`（若中途失败则仅保全 `data/text`）。预览与 `target=none` 在上传或部署后结束，不启用生产指针、
不改生产状态、不推送搜索引擎。预览 HTML 带 `noindex`；GitHub Pages 没有独立预览环境，
`preview + github/all` 在上传前拒绝。多平台部署失败时已完成的目标可能已更新，但各自页面
绑定自己的检索库，生产指针保持原值；启用之后的状态记录失败不会撤回已上线页面。
OCR 草稿通过工作流工件保留，可在浏览器下载校对；发布不会自动导入草稿。默认模板不附带作品
与台词稿，OCR 功能本身不代表已完成内容识别或校对。
凭据经 Actions secrets 注入，只有需要的步骤才拿得到；发布与归档只能手动触发。

为什么构建在独立 CI 而不是平台构建机：构建机与应用托管解耦，产物能同时发往多个目标并归档到 R2；
平台构建机只会把 dist 留在那一家。Makers 构建机（500 次/月、20 分钟、无 Python）留作纯静态构建的
备用，OCR 不放那里。`scripts/` 仍是流水线的全部内容，工作流配置只是壳——任何 CI 都能跑同一条流水线。

## 6. 检索

- **已实现代码路径**：浏览器端 sqlite-wasm 经 CDN 整库下载，校验长度、上限和 sha256 后查询。
  页面绑定构建版本；查询归一化后不足两字、或本版台词覆盖率为零时，不发起数据库下载。
  空目录和已有作品但无台词稿分别显示提示。
  三字及以上走 trigram，两字走 LIKE，按作品过滤；每批 50 条，可继续加载。
  没有构建绑定的独立调用方仍可读取 manifest，逐源验证清单并在坏源时切换。
- 默认整库路径在首次有效查询时并行准备查询词典、受控数据库下载和 SQLite 运行时；只有长度、预算与摘要全部通过后才打开数据库。开库运行时独立于建库模型，避免默认搜索包带入模型校验依赖。每次并行尝试有独立取消范围，失败或销毁会关闭未交接及晚到的数据库；共享 SQLite 初始化与旧导出保持一致。
- 在 `site.config.yaml` 中开启 `features.range_search` 并完整重建后，搜索页会在专用 Worker 中按 HTTP Range 读取并校验所需分块。默认关闭，整库下载上限为 30 MiB。 旧发布缺少 `chunksSha256` 时沿用整库校验。Worker 无法启动或所有源忽略 Range 时，预算内可回退整库并完成同一查询。
- **取块层与只读 SQLite VFS。** 取块层照搬翻译组多源分块下载框架
  （anabranch）的模型，因为它在 CDN 上踩过的坑就是我们要踩的：
  - 探测：Worker 使用 HEAD 和实际的单字节 GET 确认支持 Range。独立异步取块器先 HEAD，`Accept-Ranges: bytes` + `Content-Length` 才算；否则
    `GET Range: bytes=0-0`，**只有 206 + `Content-Range` 才算真支持**，200 就是
    服务端无视了 Range。总长从 `Content-Range` 的 `/total` 取。
  - 取块：请求 `bytes=a-b` 却收到 200 且 a>0 → 拒绝（照收就是把文件开头塞进
    中间，静默损坏）；实收字节数 ≠ 请求长度 → 该块失败，不许标成完成。
  - 校验：`build:db` 顺手产出 `gallery-<date>.sqlite.chunks.json`——按 64 KB
    （page_size 的 16 倍）逐块 sha256 + 整份 sha256，与 DB 同版本、同域名。取块层
    只按 64 KB 对齐取，块校验通过才进页缓存交给 sqlite。CDN 回错字节、缓存串台、
    截断，全在这一层被抓住而不是变成 `database disk image is malformed`。
  - 多源：图片域名可以有两个（EdgeOne / ESA 各一），取块层按实测吞吐 EMA ÷ (1 +
    在途数) 选源，块失败先原地退避重试、连错三次换源；一条 CDN 挂了不影响检索。
    **跨源不比 ETag**——同一份字节在两家 CDN 上 ETag 几乎必然不同，只比长度，
    正确性由逐块摘要兜底。
  - 卡住的源用时间预算而不是次数兜：接了连接不回数据的那种，次数上限只会把
    读超时乘上去。探测本身也带固定时限，超时的源在探测阶段就禁用。
  - 几条实现上的细则：HEAD 回 `Content-Length: 0` 不算数（一些代理的已知毛病），落到
    GET 探测；无视 Range、`Content-Range` 不符、摘要不符这三类「源在撒谎」立刻换源，
    其余（超时、网络、4xx/5xx、短读）原地退避、连错三次才换，且换源也看该源的全局连败数；
    取块时才暴露「所有源都无视 Range」同样报 `needs-whole` 退化到整份下载；每块的重试
    次数上限按源数推导（≥ 源数 × 3），保证第三条源轮得到。
  - 所有源忽略 Range 时，仅在整库预算内显式下载并核对整份 SHA-256。Worker 的同步 XHR 在完成后才能检查响应头。若 CDN 在成功探测后改回 200，浏览器可能已接收这一次响应，应用会拒绝把它作为分块使用。整库下载失败时提示
    “检索暂不可用”，页面照常。
- 取块层与 sqlite 无关，是 `packages/core` 里的纯 Web 标准模块（fetch + Web
  Crypto）。阅读器图片由内联错误处理切换备用域名，不使用取块层或 HEAD 探测。
- **可选加速（规划）**：配置保留 `features.search_function` 与 `/api/search`，但函数入口
  与前端探测尚未接通；当前检索始终在浏览器中执行。
- **元数据检索**（期数、标题、话数）：纯前端过滤索引 JSON：`/index/series.json`
  （作品总表：id、title、url、期数、话数）与 `/index/<series>.json`（该作品的期与话：
  number、title、published、url、key、页数、hasText），按作品分片。
- 不用 Pagefind：按词索引，跨词边界子串搜不到，台词场景会漏。
- 不用 Makers Blob 放 DB：只有 Node SDK、每次读都要过函数、免费 1 GB，
  且文档明确不建议当公网读取入口；DB 经 CDN 读 R2 在三平台上行为一致。

## 7. CDN 与缓存

- **R2 私有读**，CDN 以 S3 私有回源（SigV4）取源；EdgeOne 的对象存储源站支持此
  模式，ESA 侧的私有回源鉴权在接入时验证并记到决策记录。浏览器、站点、任何
  平台都不持有 R2 凭据。
- **CORS 与 Range 在 CDN 规则层解决**，不依赖 R2 桶的 CORS 配置（私有回源时
  Origin 头不一定透传）：`Access-Control-Allow-Origin` = 站点域名 + 三平台的
  预览域名（`*.pages.dev`、`*.edgeone.site`、`*.github.io`）；允许 GET/HEAD/OPTIONS，
  `Allow-Headers` 含 `Range`（单区间 Range 是 CORS 安全头、不触发预检，仍放行
  OPTIONS 以防某家 CDN 的实现不认）；暴露 `Content-Range` `Content-Length` `ETag`
  `Accept-Ranges` `Content-Encoding`（最后一个纯为诊断：取块层发现长度不符时能在报错里
  指出是压缩造成的）；开启 Range 回源与分片缓存。
- **`db/*` 路径关闭 CDN 智能压缩**，`Content-Type: application/octet-stream`。带
  `Content-Encoding` 的响应 `Content-Length` 是压缩后长度，Range 语义整个变味；
  浏览器又改不了 `Accept-Encoding`，只能从 CDN 侧掐掉。
- 图片域名：节点缓存 30 天 + 离线缓存（源站故障时继续服务已缓存对象）；浏览器侧
  靠 immutable 哈希 key 缓存一年；关闭查询串透传；图片只有 webp 一种格式（`<img>`，
  **不用 `Vary: Accept`**）。
- 防盗链放 CDN 层（Referer / 速率限制），不在 R2 层做。
- HTML / 索引 JSON / sitemap 走托管平台默认策略（无哈希文件不缓存或短缓存，
  新部署自动失效），不要套图片域名的 30 天规则。
- 清 CDN 缓存清不掉用户浏览器缓存，所以修图只走「新 key + 重建」；`purge` 只用于
  救火。

## 8. 生存性

账号级依赖与各自的失效模式：

| 依赖 | 死法 | 对策 |
|---|---|---|
| 域名 | 到期 | 一次续到注册商上限，不依赖自动续费的卡 |
| R2 | 卡失效欠费 → 整个账号被停 | 用量压在免费额度内（10 GB、每月 1000 万次 Class B）；归档包在别处也有 |
| CDN 账号（EdgeOne / ESA） | 免费套餐停用或改规则 | 双 CDN 互为备份；README 里写明「把 img 域名切到任何支持 S3 私有回源的 CDN」的步骤 |
| 托管平台 | 配额调整、产品下线 | 三平台可移植，dist 归档在 R2 |
| 函数运行时 | Node 版本下线 | 检索默认浏览器端，函数永远可选 |

- 仓库公开，`README.md` 的「怎么跑」给出构建与发布入口：fork → 填密钥仓库 → 点「发布」→
  改 CNAME。任何人不联系原维护者也能复活站点。
- 每次发布的 `site-<date>.tar.zst` 与 `gallery-<date>.sqlite` 留在 R2；每卷图片
  另打归档包并公开链接，便于社群做镜像 / 做种 / 推 Internet Archive。
  **站点可以死，数据不能只存在一个账号里。**
- 免费层配额会变（Makers 文档明确说商业化后调整），不为任何平台做深度优化。

## 9. 已知坑

- Makers Blob：单对象 25 MB、免费 1 GB、只有 Node SDK、不建议当公网读取入口。
- Makers Edge Functions 5 MB 包 + 300 万 ms CPU/月：塞不下也跑不起检索。
- Makers KV 需要审批，单值 1 MB——不用。
- Makers 与 Cloudflare Pages 同为 20 000 文件上限：每页一 HTML 会很快撞线。
- GitHub Pages 无响应头：CORS / 缓存 / 安全头全部只能在 CDN 侧解决。
- trigram `MATCH` 少于 3 字无结果；繁简混输靠 `text_norm` 归一。
- 平台的定时任务在仓库长期无活动后会停用，所以定时触发被铁律禁止。
- Pagefind 1.5 虽已自动分词 CJK，但仍是按词匹配，台词检索不够用。

## 10. 落地顺序

每步以 `pnpm run check` 通过为完成：

1. 仓库骨架与空跑：`packages/{core,site,search,platform}`、`data/{meta,text}`、
   `scripts/`、`site.config.yaml`、全部 scripts 占位、工作流配置、`README.md`、`STATUS.md`。
2. `core`：schema（zod）、LabelPlus 解析器 + 测试样本、`tn` 归一化、分块摘要清单；
   发布 manifest 的编排在 `scripts/lib/manifest.mjs`。
3. `site`：Astro，作品 / 期 / 话页面 + 阅读器（绝对定位透明 span 文字层，
   `#p12` 深链），sitemap，索引分片。
4. `build:db` + 浏览器端检索页：整份下载 + sha256 校验 + sqlite-wasm（FTS5 trigram）查询
   已落地，按块 VFS 可由 `features.range_search` 启用。函数版加速仍待做，在 CDN 私有回源 + CORS 下
   验证可用后把结果记入决策记录。
5. `platform`：`build:config` 生成器、三套 deploy 脚本、Hono 函数壳（可选）。
6. `publish:r2`、`check`、`STATUS.md` 自动更新；跑通 `target=all` 一次。
7. 端到端验证：三平台各部署一次，切 CNAME 各验一次；记录耗时到 STATUS.md。

## 决策记录

- 2026-09-03 初版。R2 保持私有读，读取一律经 CDN（回源鉴权在 CDN 侧），
  CORS/Range 在 CDN 规则层配置。Blob/KV/D1 不作为必需依赖。构建放 GitHub
  Actions（公开仓库），平台构建机仅备用。检索默认浏览器端 httpvfs。
- 2026-09-03 检索取块层采用 anabranch 的探测 / 取块 / 校验 / 多源模型（§6）。
  由此"双 CDN 的 Range 行为"不再是待验证项而是被设计兜住的项：任何一家 CDN 无视
  Range、回错字节或截断，都会被探测与逐块校验抓住并切源或退化，不会静默损坏。
- 待验证：ESA 对 S3 私有回源的 SigV4 支持；两家 CDN 对 `db/*` 的分片缓存是否
  真按 Range 回源（不是每次拉整份）——这只影响回源次数，不影响正确性。
- 2026-09-03 骨架落地（§10 第 1 步）。约定几处文档没写死的形状：URL 结构为
  `/<series>/`、`/<series>/<issue>/`、`/<series>/<issue>/<chapter>/`（每话一目录一 `index.html`，
  阅读器内翻页）；§4 图片 key 里的 `<chapter>` 指「期/话」两段，即
  `img/<series>/<issue>/<chapter>/<n>-<hash12>.webp`，与 `data/text` 的 `chapter` 字段同形。
  平台配置生成物入库在 `packages/platform/generated/`，`check` 逐字节比对；站点读的
  `site-config.json` 不入库，构建时重生成。产物目录：`dist/` 只放静态站，`out/` 放
  manifest、DB 与归档。`edgeone.json` 按 EdgeOne Pages 文档的 `headers[{source,headers[{key,value}]}]`
  / `redirects[{source,destination,statusCode}]` 形状生成——**首次真实部署时验证**，不对再改生成器。
- 2026-09-03 sqlite 的 wasm 实现定为官方 `@sqlite.org/sqlite-wasm`：实测 sql.js 1.14 的
  官方发行版**没有编入 FTS5**（`no such module: fts5`），trigram 台词库建不出来；
  官方 wasm 3.53 在 Node 与浏览器里都能跑，FTS5 trigram、`PRAGMA page_size` 与
  `sqlite3_js_db_export` 均已验证。铁律 1 的措辞随之从「一律 sql.js」改为「一律 wasm 版」，
  约束的实质（不引原生绑定）不变。浏览器端 VFS 的选择（官方 wasm 自定义 VFS，或
  sql.js-httpvfs 自带的含 FTS5 构建）留给检索落地时按可行性定。
- 2026-09-03 §10 第 2–5 步一次落地（core 解析与归一化、检索库构建、取块层、站点、发布脚本），
  每块各经一轮对抗式审查与修复。几处文档没写死、由实现定下的形状：
  - 站点数据通道：`build:site` 先把模型写成 `packages/site/src/generated/gallery.json`（结构，不含
    台词）与 `text/<series>/<issue>/<chapter>.json`（每话台词），页面只 import JSON / `import.meta.glob`。
    `gallery.json` 标 `hasText` 的话在 `text/` 下缺分片 = 构建错误（阅读器页抛错，不静默退化）。
  - 阅读器 hash：`#p<n>` 定位到第 n 页；`#p<n>b<i>` 再高亮第 i 个框（检索结果按此链过来）；
    无 JS 时全部页纵向可见、靠 `:target` 高亮。阅读器翻页与进度核心内联（每份 HTML 多 ~4 KB）换取不闪；
    样式用全局样式加 `.reader` 前缀，避免作用域样式给每个台词框加属性。
  - 作品 id 保留字：`search` `api` `index` `series` `404` `cname`（撞上站点固定路由或基线文件，
    Astro 只会静默让静态路由赢），`build:site` / `build:index` 直接报错。
  - sitemap 的 `<lastmod>` 取期的 `published`；`robots.txt` 由构建生成（含域名）。
  - 版本号：缺省 `<UTC 日期>.<运行序号>`，同一版本号只发布一次（版本化 key 一年 immutable）。
  - EdgeOne CLI：`edgeone makers deploy <dist> -n <项目名> -e <env>`，token 走 `EDGEONE_PAGES_API_TOKEN`
    环境变量而非 argv（进程参数对同机进程可见）；`-a` 取值待首次部署验证。Cloudflare：
    `wrangler pages deploy --branch main`，Pages 项目的 production branch 必须是 main，否则静默落到
    preview（CLI 照样退 0，只能从 URL 看出来）。
  - OpenCC 用 `from: 't'`（OpenCC 标准繁体）。`tw`/`hk` 同样在 t2cn 子路径里、不增体积，但会把
    单独的「么」折成「幺」；「著/着」「裡/裏」的取舍等看过真实稿再定（改 normalize.js 一行）。
  - sha256 只有一份实现（`db/chunks.js`），取块层转发它：构建端算、浏览器端验，算法必须逐字节一致。
- 首次真实部署时必须由人验证（CI 替代不了，CONTRIBUTING §二.3 第三级）：
  1. EdgeOne：`EDGEONE_PROJECT_ID` 填项目 ID（makers-…）、`EDGEONE_PROJECT_NAME` 填项目名、
     `EDGEONE_API_REGION` 与 token 签发区域一致；在已有生产部署的直传项目上，先用 preview 核对控制台中的项目、环境、静态页面和 `edgeone.json` 规则。
  2. Cloudflare：Pages 项目已建（direct upload）、production branch 为 main、token 有 Pages 编辑权限。
  3. 对象存储：PUT 的 `Content-Type` / `Cache-Control` 落成对象元数据且经 CDN 读到（尤其
     `chunks.json` 为 octet-stream、`db/*` 不被智能压缩）；S3 客户端的 `forcePathStyle` 与
     `WHEN_REQUIRED` 校验和设置对真实存储有效。
  4. purge：`CreatePurgeTask` 对默认目标（`db/manifest.json` 的 CDN 地址）是否接受 `purge_url`；
     不接受则用 `--prefix`。
  5. 取块层默认 `timeoutMs=15000` / `budgetMs=60000` 在真实 CDN 上是否合适；两家 CDN 对 HEAD 的
     实际行为（是否放行、是否带 `Accept-Ranges`、`Content-Length` 是否为 0）。
  6. 用翻译组一份真实的 LabelPlus 导出跑一次 `ingest:labelplus`，核对分隔符形状与坐标小数位。
  7. 首次 `push:search`：IndexNow 回 403 说明引擎取不到 `/<key>.txt`（托管平台对 .txt 的
     Content-Type 或缓存）、422 说明 urlList 的 host 与 `host` 不一致（www 与裸域名）；
     首次全站推送可能超当日配额、超出部分下次再推。
- 2026-09-03 sitemap 与搜索引擎推送。拆分线 45 000（协议 50 000）留余量，index 的 `<lastmod>` 是生成日；
  `sitemap.xml` 永远是入口（单文件或 index），分片 `sitemap-<n>.xml`，robots 与外部登记只指入口。
  IndexNow 的 key 进 `site.config.yaml` 而不是 secrets：协议要求它公开放在站点根，不是凭据。
  推送脚本不做已下线页面的通知（IndexNow 支持推已删除 URL 让引擎重抓，将来需要再加）。
- 2026-10-20 流水线持续演进。工作流承载三条流水线：main 的 `push` 跑检查并
  移动 `last-green`、手动发布、手动归档。
  `pnpm run check` 守「只有 main 的 push 跑检查、发布只手动、无 `crontab:`」。
  GitHub Pages 目标改由流水线把 dist 推到 `gh-pages` 分支。
  红灯以构建状态为准。首次真实发布时要验证凭据权限与签名规则。
- 2026-10-20 EdgeOne 项目定位改为「ID 权威 + 名字部署 + 部署前校验」。CLI 的 `makers deploy -n`
  只按名字解析（源码里按 Name 过滤取第一个；EdgeOne 允许多个同名项目），没有按 ID 部署的参数。
  因此 `EDGEONE_PROJECT_ID` 填项目 ID，新增 `EDGEONE_PROJECT_NAME`（仅作 `-n`）与 `EDGEONE_API_REGION`
  （token 签发区域，决定 Pages API 端点）；`deploy:edgeone` 先用 DescribePagesProjects 按 ID 核对
  名字、按名字核对同名唯一性，不一致就拒绝部署（一个字节都不传）。项目与区域由维护者配置。
- 2026-10-20 SEO 只走 IndexNow，移除百度链接提交。百度要站点级 token、长期不推会被降权，
  且与 IndexNow 的公开 key 验证是两套模型。`push:search` 去掉百度分支与 `BAIDU_PUSH_TOKEN`，
  密钥仓库不再需要 `seo.yml`（IndexNow key 按协议公开在 `site.config.yaml`，不是凭据）。
- 2026-10-20 浏览器端检索执行器落地（整份下载路径）。`packages/search` 实现 `queryLines` /
  `loadGalleryDb` / `mountSearch`：搜索页懒加载 `db/manifest.json` → 整份下载检索库 → 按 manifest
  的 size / sha256 校验 → `openGalleryDb`（sqlite-wasm，FTS5 trigram）→ ≥ 3 字 MATCH、恰好 2 字
  LIKE、1 字拒绝，结果链到 `#p<n>b<i>`。这是 §6 的退化路径；按 Range 分块（自定义同步 VFS）
  与函数版加速尚未实现，接口不变。搜索页提示、README 与 §10 落地顺序同步更新。
- 2026-10-21 发布改为不可变上传、部署确认、条件启用三阶段，预览和仅上传不改生产指针。
  搜索页绑定构建库版本，先校验查询与台词覆盖率，再进行有上限的下载；增加作品过滤和分页。
  阅读器修复 RTL 翻页、双页布局和长条进度恢复，并补充行为测试。
  OCR 从占位入口改为可选草稿生成与显式校对导入，现有台词覆盖仍需人工补齐。
- 2026-10-24 增加默认关闭的 `features.comimi_reader`，允许用户选择浏览器端增强分页。
  保留原阅读器作为条漫、文字层、台词深链与加载失败的回退路径；旧页码和进度格式不迁移。
  增强模块随静态产物同源加载，三平台适配逻辑与配置生成物不变。
- 2026-10-24 站点改为通用模板：移除预置实际作品，配置使用示例域名，发布密钥来源显式输入。
  空站提供明确提示，继续阅读仅显示当前目录仍存在的章节；发布状态在首次真实发布前保持未发布。
- 2026-10-25 阅读可靠性与目录规模化：阅读页仅保留常量数量的静态目录入口，完整章节列表在首次
  打开侧栏时读取已有作品索引，支持筛选、当前章定位、失败重试与本页成功缓存；不增加平台配置。
  图片状态提示放在框外，自动切换配置来源并支持逐页重试，保留台词层、懒加载和阅读进度。
  首页与作品页继续阅读精确匹配现有章节并约束旧页码；“最近更新”改称“各作品最新一话”，
  在没有章节发布时间字段时不暗示时间排序。对应行为与构建产物纳入测试。
- 2026-10-25 构建环境明确要求 Node >=22.19.0、npm >=9.6.5，并更新锁定的构建工具依赖。
  运行时依赖约束和纯静态部署形态不变。
- 2026-10-25 长条阅读按页顶的纵向顺序二分定位当前页，将每个滚动帧的布局读取从线性扫描降为
  对数次数；每次使用实时位置，不缓存可能随图片加载或视口变化失效的坐标。保留气泡可见时的
  命中页、恢复阶段保护、文末归最后一页和仅跨页保存进度的规则。1000 页 DOM 夹具中，第 900 页
  及同页继续滚动的页位置读取由各 900 次降至最多 10 次；这衡量算法读取成本，不代表实体设备帧率。

**界面修订（2026-10-29，工作区实现）：** 默认外观统一为 Enterprise 品牌蓝、中性深浅表面与 4/8px 圆角。
既有主题 ID、主色自定义、标题字体和读者深浅偏好契约保留；三个内置预设改为同一品牌色的表面变体。
目录页使用本地打包的 Anime.js 短入场，减少动效时跳过，漫画坐标、文字层、分页及无脚本阅读不受影响。
字体与 MIT/OFL 许可随静态产物提供，不增加外部字体请求或三平台服务依赖。本段不表示已发布。

- 2026-11-20 收敛至 GitHub Actions 单一工作流与签名发布链。移除独立构建平台流水线配置及旧版 YAML 密钥包，
  `release.yml` 作业绑定原生 `environment: ${{ inputs.deploy_env }}` 并通过步骤级 `env:` 最小授权注入独立 Secrets 与 Variables；
  `pipeline-policy.mjs` 直接审计 `.github/workflows/*.yml`（含 Action SHA 固定、最小权限与环境变量隔离），`readme-links.mjs` 按 GitHub 规则校验标题锚点；
  `release:check --require-secrets` 在构建前按目标核对直接环境变量与生产签名私钥 `RELEASE_SIGNING_KEY`。`gh-pages` 推送（`github-pages-publish.mjs`）
  与发布写回（`release-writeback.mjs`）均使用提供的专用 SSH 签名密钥。轮换须先确认 GitHub 和 Runner 支持并登记新公钥，既有 Ed25519 身份可继续签名。两条路径均从临时文件读取密钥且不强推、不使用 `[skip-hooks]`，写回前先保存工作流工件。
  本地 `tools/agent-guard.py` 改为只读核对 `core.hooksPath`，`tools/install_hooks.py` 拒绝覆盖既有钩子，
  `tools/githooks/pre_push.py` 改用 GitHub Actions `checks.yml` 状态判定红灯并通过 `_generated.py` 核验签名写回提交。
- 2026-11-21 浏览器按块检索（`features.range_search`，默认关闭）、搜索页按需加载、并行构建隔离与本地样本站落地。
  - **VFS 选型**：改用官方 `@sqlite.org/sqlite-wasm` 自定义只读 VFS（`pagehaven-range`，`packages/core/src/db/vfs.js`）
    搭配专用 Web Worker（`packages/search/src/worker.js`）内的同步 `XMLHttpRequest` 与纯 JS 同步 `sha256HexSync`
    按需拉取并校验 64 KiB 分块，避免引入 `SharedArrayBuffer` / `COOP` / `COEP` 响应头前提，守住 GitHub Pages 纯静态基线，
    并同步移除未使用的 `sql.js-httpvfs` 依赖。分块清单原始字节由构建期写入页面配置的 `chunksSha256` 固定校验；
    旧发布缺少 `chunksSha256`、Worker 无法启动或所有 CDN 源均忽略 Range 时，在 `whole_download_max_bytes` 预算内透明回退整库查询。
  - **首屏与构建体验**：抽取共享 `@gallery/core/fold-text` 使搜索页首屏仅保留轻量页面脚本，首次有效台词查询再加载 SQLite Wasm 与 OpenCC，
    首次打开「找作品」再按需拉取 `/index/series.json`；新增 `BUILD_WORK_DIR`（`scripts/lib/astro-build.mjs`）隔离站点生成目录、
    Astro 缓存与平台模板以支持无污染并行构建；提供零 CDN 依赖的同源本地样本站 `pnpm run demo`（`scripts/demo.mjs`）。
  - **运维工具补全**：`scripts/purge.mjs` 补齐阿里云 ESA `PurgeCaches`（`2024-09-10`，`scripts/lib/acs3-sign.mjs` 纯 `node:crypto` 实现 `ACS3-HMAC-SHA256` 签名，零外部 SDK，统一 30 s 超时与凭据脱敏，与 EdgeOne 相互独立执行以免单边故障阻断备份 CDN 刷新）；`scripts/demo.mjs` 支持 RFC 9110 单段 HTTP `Range` / `206` 与 `--range` 启动参数，本地零 CDN 即可端到端验证按块检索；`scripts/init-site.mjs` 与 `scripts/customize.mjs` 同步暴露 `features.range_search` 开关。
  - 真实 CDN（EdgeOne / ESA）私有回源 + CORS/206 Range 预览验收仍待具备云端凭据后执行并续记于此。
- 2026-12-06 纯静态剧情 RAG（P0）与混合语义向量检索（P1，`features.rag` / `features.semantic_search`，均默认关闭）：
  - **零破坏默认基线**：`site.config.yaml` 默认关闭 `features.rag` 与 `features.semantic_search`；关闭时 `packages/site/src/pages/search/index.astro` 不输出 `#rag` 标签与 `<RagWorkbench />` DOM，Vite 别名 `pagehaven:rag-workbench` 与 `pagehaven:rag-page` 分别映射到空壳组件 [RagWorkbenchNoop.astro](../packages/site/src/components/RagWorkbenchNoop.astro) 与 `@gallery/search/rag-noop`，`dist/` 文件数、路由、脚本、CSS 与三平台配置生成物零增量。开启后仍复用单个 `/search/index.html` 路由（不新增 HTML，守住 ESA 1,999 应用文件上限），并在切换到 `#rag` 时才动态 `import('pagehaven:rag-page')`，保证首屏零 SQLite / OpenCC / RAG 脚本加载。
  - **P0 词法剧情窗、防剧透与安全问答**：`@gallery/core/rag`（`buildStoryChunks`、`extractQueryTerms`）与 `@gallery/search/rag`（`retrieveStoryWindows`、`hydrateWindowFromDb`）复用既有 `gallery.sqlite` 执行多词滑窗剧情聚合与原句回填。`buildSpoilerAllowlist` 只读既有 `gallery:progress:<series>/<issue>/<chapter>` 放行已读话。检索结果支持零成本“复制带出处提问包”（`buildRagPrompt`）与浏览器直连 BYOK 流式问答（`streamByokAnswer` + `renderCitedAnswer` 纯文本节点与站内正则校验锚点，不使用 `innerHTML`）。BYOK 配置与 API Key 独立保存在 `pagehaven:rag-byok`（默认 `sessionStorage`，勾选记住才入 `localStorage`），不写入 `/library/` 的 `pagehaven-reading-backup` 导出包。
  - **P1 二进制向量索引（PHRG v1）与多源分块拉取**：不引入 `sharp`、`onnxruntime-node` 或超限 wasm 依赖；构建期 [build-rag.mjs](../scripts/build-rag.mjs) 与 [rag-embed.mjs](../scripts/lib/rag-embed.mjs) 支持 `local-hash`（零下载字符 n-gram）、自建 `openai-compatible` 端点与自托管目录 `onnx-cdn`（`WordPieceTokenizer` + ONNX Runtime），经内容摘要增量缓存（`rag-cache.json`）生成 80 字节小端头部的 `rag-<version>.bin`（按 `ivf_threshold` 在 `Flat-SQ8` 与 `IVF-SQ8` 间切换）及 64 KiB `.chunks.json` 写回 `manifest.rag`。浏览器端 `loadRagIndex` 在 IVF 模式下优先经 `@gallery/core/chunkfetch` 按需请求头、质心/簇目录与命中簇 Range 并逐块校验 SHA-256（不可 Range 时预算内回退整份下载 + SHA-256），`createQueryEmbedder` 对自托管资产校验 SHA-256 并缓存至 `pagehaven-rag-models-v1`，最后以 `fuseRrf` 执行 RRF 混合重排；向量链路异常时自动透明降级为 P0 词法检索。
  - **护栏与运维入口**：[check.mjs](../scripts/check.mjs) 拦截 `.bin` / `.onnx` / `.vec` / `.rag` 进入 `dist/`，并核对 `out/rag/` 头部魔数与分块清单；[publish-r2.mjs](../scripts/publish-r2.mjs) 在 `manifest.rag` 存在时按 `application/octet-stream` 与不可变缓存上传向量索引与分块清单；[init-site.mjs](../scripts/init-site.mjs) 暴露 `--rag` 与 `--semantic-search` 开关，[demo.mjs](../scripts/demo.mjs) 通过 `--rag` 提供同源端到端验收。
- 2026-12-06 Phase 2 可选画面理解标注管线、无台词分镜 `#p<n>` 直达与可视化配置开关：
  - **人工校对门禁**：在 [schema.js](../packages/core/src/schema.js) 新增 `PageAnnotationSchema`、`ChapterAnnotationSchema`、`parseChapterAnnotation` 与 `formatPageAnnotation`；正式数据仅存放在 `data/annotations/<series>/<issue>/<chapter>.json`，[data.mjs](../scripts/lib/data.mjs) 与 [model.js](../packages/core/src/model.js) 强制要求 `reviewed: true` 且页码不越界。新增 [ingest-annotations.mjs](../scripts/ingest-annotations.mjs)（封装于 [annotations.mjs](../scripts/lib/annotations.mjs)）：默认与 `--with-images` / `--vlm`（调用 OpenAI-Compatible Vision 接口并校验 WebP 摘要）只写 `OUT_DIR/annotations-review/` 下的待校对 JSON（`reviewed: false`）与离线 HTML；仅在人工确认并传入 `--accept-reviewed` 后才从 `data/raw/annotations/` 写入 `data/annotations/`。
  - **零台词页检索与页级锚点**：仅当正式数据中至少存在一条有效画面标注时，[buildGalleryDb](../packages/core/src/db/build.js) 才会创建并构建 `annotations` 与 `annotations_fts`（`trigram`）表，无标注书库表结构与字节完全不变；[buildStoryChunks](../packages/core/src/rag/chunker.js)、[retrieveStoryWindows / hydrateWindowFromDb](../packages/search/src/rag/retrieve-lexical.js) 与 [renderCitedAnswer](../packages/search/src/rag/byok.js) 协同处理无气泡分镜的 `#p<n>` 页级直达锚点，[site-generated.mjs](../scripts/lib/site-generated.mjs) 与 [mount-rag.js](../packages/search/src/rag/mount-rag.js) 通过 `annotatedPages` 使全书仅含画面标注的书库也能启用 `#rag`。
  - **可视化开关**：[customize.mjs](../scripts/lib/customize.mjs)、[index.html](../scripts/customize/index.html) 与 [customize.js](../scripts/customize/customize.js) 同步暴露 `features.rag` 与 `features.semantic_search` 开关。
- 2026-12-06 Phase 3 可选边缘 Workers AI 推理加速壳（`features.rag_function`，默认关闭）：
  - **检索与数据不进 Worker（AGENTS 铁律 #2）**：`gallery.sqlite`、`rag-*.bin` 检索与读取始终在浏览器端执行；仅 Cloudflare Workers（[deploy.js](../packages/platform/src/generators/deploy.js) 与 [deploy.mjs](../scripts/deploy.mjs)）在开启 `features.rag_function` 时于 `wrangler.jsonc` 注入 `main`、`ai: { binding: "AI" }` 与 `assets.run_worker_first: ["<function_api_path>/*"]`，静态页面继续由 Workers Static Assets 直接服务。Makers、ESA、GitHub Pages 与旧 `cloudflare` 保持相同的纯静态产物与默认配置模板。
  - **无状态推理壳与透明降级**：[rag-worker.js](../packages/platform/src/workers/rag-worker.js)（`createRagWorkerHandler`）只暴露 `POST <apiPath>/embed` 与 `POST <apiPath>/answer`：强制校验同源 `Origin`、单 IP 滑动窗口限流（429）、16 KiB JSON 上限、服务端固定系统提示词及向量维度，并透传静态资源。浏览器端 [edge.js](../packages/search/src/rag/edge.js)、[onnx-embedder.js](../packages/search/src/rag/onnx-embedder.js) 与 [mount-rag.js](../packages/search/src/rag/mount-rag.js) 在边缘接口返回 404/405/429/5xx 或断网时本会话自动退回本地检索、Copy Prompt 或 BYOK；真实 Cloudflare Workers AI 部署仍待具备对应账户/凭据的预览环境验收。
