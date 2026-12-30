# 发布流水线与部署证明模块

本模块协调私有 R2 上传、多平台容量预算守卫、临时部署证明检验、原子指针启用以及 IndexNow 增量页面推送。

主分支检查和手动发布共用[签名工具安装脚本](../../scripts/ci/setup-signing-openssh.sh)。脚本在 runner 临时目录下载并校验固定的 OpenSSH 10.6p2 源包，构建 `ssh` 和 `ssh-keygen`，用一次性混合密钥签署并验证 Git 提交，成功后才让后续步骤使用该工具链。正式写回与 Pages 提交仍需托管方已登记的公钥和匹配的 `RELEASE_SIGNING_KEY`。

## 不可变上传与发布状态核对

R2 客户端对远程存储端点使用 TLS 1.3 和 `X25519MLKEM768`，同时校验证书链和主机名。自建 S3 兼容端点和已启用的 HTTPS 代理也需要支持该组；不支持时请求失败，不回退经典密钥交换。本机 HTTP 模拟端点直接连接，不经过环境代理。对象请求继续使用 SigV4。客户端只加载锁定 Undici 的连接器与协议兼容层，不替换全局请求连接器；其他模块的代理行为保持原样。

1. **R2 发布 (`publish:r2`)**：[R2 发布入口](../../scripts/publish-r2.mjs) 与 [发布计划](../../scripts/lib/publish-plan.mjs) 读取 `OUT_DIR` 中的 `manifest.json`，仅上传新增 WebP 图片与带版本号的 SQLite 及分块摘要，随后写出不可变 `manifest-<version>.json` 并把线上当前指针另存为 `OUT_DIR` 下的 `manifest-previous.json` 供后续 SEO 差分。
   - 核对对象时必须读完全部分页。清单 XML 损坏、条数不符或翻页标记重复会终止本次核对。签名存储请求始终使用配置的端点。
2. **三阶段指针控制 (`release.mjs`)**：[发布守卫](../../scripts/lib/release.mjs) 中的 `releasePlan` 校验目标有效性，并在 `environment === 'production'` 且存在真实部署目标时拒绝 `example.org`、`localhost` 等占位域名；若 `environment === 'preview'` 且选了 `github` 或 `all`，立即在上传前拒绝。`prepareRelease` 记录线上清单的 `ETag` 与内容指纹到 `release-state.json`；`activateRelease` 在全部选定目标回执均一致匹配 `(version, fingerprint)` 后，才用 `If-Match`（首次用 `If-None-Match: *`）原子切换生产 `manifest.json`。

Makers 使用根工作区锁定的官方 SDK，随根依赖一起审计。Cloudflare 与 ESA 的 CLI 仍由 `pnpm dlx` 在发布时单独解析。

Makers SDK、ESLint 及其配置数组使用的 `minimatch` 由[工作区约束](../../pnpm-workspace.yaml)定向固定为 `11.0.28`，`eslint>cross-spawn` 定向固定为 `7.1.2`，`svgo>css-select` 与 `css-select>domutils` 定向固定为 `7.0.0` / `4.1.2`，与根锁文件同步，覆盖[长通配模式编译复杂度](https://github.com/advisories/GHSA-cf2h-pxjq-68xw)、[字面输入转义](https://github.com/advisories/GHSA-c859-jr93-m5j4)、[缓存键权重绕过](https://github.com/advisories/GHSA-3924-r96c-gp9w)、[合并行重复计算](https://github.com/advisories/GHSA-p9q2-3w37-w9wr)、[cross-spawn 命令注入](https://github.com/advisories/GHSA-w3gc-668g-rf8f)及 `domutils <= 4.0.2` 系列公告。当前模式来自仓库 ESLint 配置及 SDK 的固定排除规则，目录中的文件名作为待匹配路径；站点浏览器代码不引用这些工具依赖。更新后以实际 SDK 打包核对保留与排除集合，不能把依赖审计通过当作云端部署验收。

## 静态输出、预算检查与随机证明检验

- **静态输出边界**：[静态输出检验](../../scripts/lib/static-output.mjs)（`redirectOutputPaths` 与 `metaRefresh`）保证重定向源为有效站内路径且输出文件严禁逃逸 `DIST_DIR`，同时对生成跳转页的 `lang` 与 `url` 做 HTML 属性转义。
- **预算计算与预留**：[预算检查器](../../scripts/lib/deploy-budget.mjs) 遍历普通文件、拒绝符号链接与保留内部路径；对 `workers`（18,000）与 `esa`（2,000 文件 / `1,024,000,000` 字节）自动预留 1 个文件和 4,096 字节给本次部署证明，因此业务静态产物硬上限分别为 **17,999** 与 **1,999** 文件（`all` 需同时满足四端最严上限）。
- **部署工具**。Makers 先核对项目 ID、项目名和直传类型，再按该 ID 上传静态目录。预览需要已有生产部署。脚本核对 SDK 返回的部署 ID、项目 ID、环境和成功状态后才记录回执。[Makers 部署](../../scripts/lib/edgeone.mjs)
- **CLI 参数**。Cloudflare 和 ESA 由部署计划生成命令数组，运行器分别处理 JavaScript 入口与原生 pnpm。[部署计划](../../scripts/lib/deploy-plan.mjs) · [pnpm 运行器](../../scripts/lib/pnpm-runner.mjs)
- **随机证明闭环**：[部署入口](../../scripts/deploy.mjs) 联合 [随机证明](../../scripts/lib/deploy-proof.mjs) 与 [上线核对](../../scripts/lib/deploy-ready.mjs) 为 Workers / ESA 建立临时上传副本并写入绑定 `(target, version, fingerprint, environment)` 的唯一随机文件；CLI 退出 0 后从目标 HTTPS 根地址（拒绝重定向；ESA staging 通过独立 Undici 连接器与协议兼容层指定测试 IP，保留 Host、SNI 与 TLS 证书校验及其他请求的全局代理）请求并比对一致才记录回执。

## 增量搜索推送与 CI/钩子策略守卫

- **双 CDN 应急清缓存 (`purge`)**：[清缓存脚本](../../scripts/purge.mjs) 通过零 SDK 纯 `node:crypto` 签名同时支持腾讯云 EdgeOne `CreatePurgeTask`（[TC3 签名](../../scripts/lib/tc3-sign.mjs)）与阿里云 ESA `PurgeCaches`（[ACS3 签名](../../scripts/lib/acs3-sign.mjs)），支持精确 URL 与 `--prefix` 前缀/目录刷新及 `PURGE_DRY_RUN=1`；缺凭据跳过、双端独立执行（单边失败不阻断另一家刷新）且统一施加 30 s 超时与响应摘录脱敏。
- **IndexNow 增量推送 (`push:search`)**：[SEO 推送](../../scripts/lib/seo-push.mjs) 对比当前清单与 `OUT_DIR` 中保存的旧清单的 `sitemap.mjs` 同源 URL 差集，仅把新增页面按每批 ≤ 10,000 条提交 IndexNow；不接入需站点 token 的百度链路。
- **原生环境隔离、签名写回与静态流水线审计**：`release.yml` 作业绑定原生 `environment: ${{ inputs.deploy_env }}`（`production` / `preview`），通过步骤级 `env:` 按最小授权注入独立 GitHub Actions Secrets 与 `vars.* || secrets.*` 变量（不经构建步骤透传，由 `release:check --require-secrets` 预检）；[请求中止信号](../../scripts/lib/fetch-signal.mjs) 与 [日志脱敏](../../scripts/lib/redact.mjs) 为 [R2 客户端](../../scripts/lib/r2.mjs)、[R2 发布](../../scripts/publish-r2.mjs) 与 [EdgeOne 助手](../../scripts/lib/edgeone.mjs) 提供统一超时控制及报错凭据/桶名/项目标识抹除；[流水线守卫](../../scripts/lib/pipeline-policy.mjs) 直接审计 `.github/workflows/*.yml`（固定 40 位 Action commit SHA、`docs-pages.yml` 按作业拆分最小 `permissions` 与只读 `persist-credentials: false`、禁止普通构建注入发布密钥或残留旧包装器）；`checks.yml` 通过 `.github/scripts/sync_assets_licenses.py github --check` 校验[四分区资产清单](../../ASSETS_LICENSES.md)同步；`release.yml` 开头强制核对 `last-green == GITHUB_SHA`；[临时 Git 签名](../../scripts/ci/git-signing.mjs) 为 [GitHub Pages 发布](../../scripts/lib/github-pages-publish.mjs) 与 [发布写回](../../scripts/ci/release-writeback.mjs) 用本次提供的已登记密钥签署 Git 提交；轮换可选 `ssh-mldsa44-ed25519`，需 Runner 和 GitHub 均支持。已有 Ed25519 身份仍可用。流程先上传 `release-writeback` 工件再受限提交 `STATUS.md` / `data/text`；[生成提交校验](../../tools/githooks/_generated.py)、[提交规则](../../tools/githooks/_msgrules.py)、[推送检查](../../tools/githooks/pre_push.py)（改用 GitHub Actions `checks.yml` 判定红灯）、[只读命令护栏](../../tools/agent-guard.py)、[安全钩子安装](../../tools/install_hooks.py) 与 [仓库守卫](../../tools/repo_maintenance_guard.py) 强制提交信息格式、签名边界并拦截明文凭据。

工作流、任务以及签名准备／依赖安装／构建／检查步骤的环境变量都必须守住凭据隔离。守卫检查实际 Actions 表达式，识别秘密上下文的属性、下标和整体引用，同时跳过普通文本及表达式内的字符串字面量，避免误拒合法变量。自动检查与归档工作流同样不得读取秘密；这项静态检查不追踪任意步骤输出或 `GITHUB_ENV` 的数据流。

| 异常输入或状态 | 门禁拦截结果 |
| --- | --- |
| `DEPLOY_ENV=preview` 搭配 `github` 或 `all` | `releasePlan` 上传前报错退出（GitHub 暂无独立预览环境） |
| 静态输出恰有 2,000 文件且包含 `esa` 目标 | 加上 1 证明文件超限（2,001 > 2,000），`validateDeploymentBudget` 拒绝部署 |
| 目标 CLI 成功但 HTTPS 验证返回旧证明或 301 重定向 | `waitForDeployment` 超时报错，不记录回执，`activateRelease` 拒绝更新生产指针 |

## 验证钩子

- 发布、预算与传输回归：[r2.test.mjs](../../scripts/test/r2.test.mjs)、[r2-transport.test.mjs](../../scripts/test/r2-transport.test.mjs)、[release.test.mjs](../../scripts/test/release.test.mjs)、[release-consumers.test.mjs](../../scripts/test/release-consumers.test.mjs)、[deploy-plan.test.mjs](../../scripts/test/deploy-plan.test.mjs)、[deploy-static.test.mjs](../../scripts/test/deploy-static.test.mjs)、[deploy-transport.test.mjs](../../scripts/test/deploy-transport.test.mjs)、[github-pages-publish.test.mjs](../../scripts/test/github-pages-publish.test.mjs)、[release-writeback.test.mjs](../../scripts/test/release-writeback.test.mjs)、[pnpm-runner.test.mjs](../../scripts/test/pnpm-runner.test.mjs)、[edgeone.test.mjs](../../scripts/test/edgeone.test.mjs)、[static-output.test.mjs](../../scripts/test/static-output.test.mjs)
- 流水线、密钥、清缓存、钩子与 SEO 回归：[pipeline-policy.test.mjs](../../scripts/test/pipeline-policy.test.mjs)、[tc3-sign.test.mjs](../../scripts/test/tc3-sign.test.mjs)、[acs3-sign.test.mjs](../../scripts/test/acs3-sign.test.mjs)、[docs-workflow.test.mjs](../../scripts/test/docs-workflow.test.mjs)、[pre-push.test.mjs](../../scripts/test/pre-push.test.mjs)、[seo-push.test.mjs](../../scripts/test/seo-push.test.mjs)，以及 Python 单元测试 `tools/test/test_*.py`

## 延伸阅读

- 端到端构建与交接顺序：[一次真实主流程](../walkthroughs/one-real-run.md)
- 目标容量注册源码位置：[配置与目标模块](site-config-and-targets.md) · [术语表](../glossary.md)

证据状态：除特别标注外，本页基于当前源码已确认。
