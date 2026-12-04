# CONTRIBUTING.md — 协作方案（主干开发定制版）

[返回「页间 · Pagehaven」项目说明](README.md)

> 本文件是「怎么一起干活」的约定；技术档案与决策看
> [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)，Agent 硬约束看
> [AGENTS.md](AGENTS.md) / [CLAUDE.md](CLAUDE.md)。
> 三者有冲突时：CLAUDE.md > AGENTS.md > 本文件。

## 一、分支结构：一根主线 + 两类例外

```
main（唯一长期分支，已保护：禁 force push / 禁删除）
├── 日常开发：所有人直接提交
├── 例外1：hotfix/*  —— 修主线红灯，寿命以小时计
└── 例外2：surgery/* —— core 数据模型 / 构建流水线 / 三平台适配层大改，≤ 3 天
```

- 禁止第三种分支存在，feature 分支全部用 feature flag 替代（§三）；
- `surgery/*` 开工前在 [ACTIVE.md](ACTIVE.md) 登记，完工立即合入删除；
- 超期（hotfix 24 小时、surgery 3 天）会被 `tools/check-branch-hygiene.py` 点名；
- **分支退役不许直接删**：先打 `archive/<原分支名>` tag 存档再删，可在 GitHub Actions 运行「归档分支」工作流。

## 二、提交规则

1. **一个逻辑改动一个 commit**，禁止攒批量提交；
2. 提交前必过 `pnpm run check && pnpm test`；首次运行先安装业务和独立文档依赖：`pnpm install --frozen-lockfile`、`pnpm --dir docs-site install --frozen-lockfile`（命令见 AGENTS.md）；
3. **分层验证**——按改动路径决定进入 main 的要求：

   | 改动路径 | 进入 main 的要求 |
   |---|---|
   | 文档、`data/`、`site.config.yaml` | `pnpm run check` |
   | `packages/core` `packages/site` `packages/search` | + `pnpm test` + `pnpm run build` 全量 |
   | `packages/platform/`、`scripts/deploy.mjs` `scripts/publish-r2.mjs` `scripts/seo-push.mjs` `scripts/lib/deploy-plan.mjs`、流水线（工作流） | + 以 `target=<平台>`、`deploy_env=preview` 真实部署一次 |
   | 数据 schema、DB 结构 | + 重建 DB 并在检索页上用真实数据查一次 |

   检查流水线会按 diff 路径在日志里标出级别。最后两级 CI 替代不了，
   必须有人真跑过才算完。
4. `git config pull.rebase true` + `rebase.autoStash true` + `rerere.enabled true`，
   开工第一件事是 rebase 到最新 main；
5. Commit message 用 **Conventional Commits 前缀 + 中文描述**（AGENTS.md §1）；
6. **署名**：作者按实际执笔的人记，没有默认值；Agent 只做 `Co-authored-by`。

## 二之二、对外表述：只说角色，不写出处

注释、文档、提交信息里提到本仓库之外的东西时，只说它在功能上是什么：

| 写这个 | 不写这个 |
|---|---|
| 图片源站 / 检索库所在的对象存储 | 账号 ID、桶名 |
| CDN 侧 / 当前部署目标 | 具体账号、API token |
| 翻译产物的来源目录 | 翻译组内部的路径与人名 |

地址与凭据一律由 secrets 给，源码与历史里都不出现。**守卫不能去钉那个名字**
（断言「注释里必须提到 R2」的守卫，自己就成了写回来的那一处）；**提交信息同样
算对外表述**，写的时候就按这条来。

## 二之三、依赖许可证：整棵树的底线

本项目自己是 AGPL-3.0-only，所以同样必须严格守住第三方许可边界：
**别让不宽松的许可证进入分发物**。规则只有一条：

> `dependencies` 只收宽松许可证（MIT / Apache-2.0 / ISC / BSD / CC0 / 公共领域）。
> MPL-2.0、LGPL-3.0、GPL-3.0 这类，**只允许出现在构建期工具链里**，且不得被
> `packages/` 引用进产物。

树里现存的非宽松许可证只有一类，且不进分发物：

| 依赖 | 许可证 | 谁拖进来的 | 判定 |
|---|---|---|---|
| `lightningcss`（含各平台二进制） | MPL-2.0 | `astro` → `vite` 的**硬依赖** | 文件级 copyleft；只当工具跑，不分发不修改，无义务。**不 fork 它的源码连着发布** |
| `mdn-data` | CC0-1.0 | `astro` → `svgo` / `unifont` → `css-tree` | 最宽松的一档（公共领域捐献），**无需处理** |

`astro` 的可选依赖 `sharp`（连带一批 LGPL-3.0 的 `@img/sharp-libvips-*`）**已经摘掉**，
因为它根本不是必需的：站点图片全走 CDN，没有一处 `<Image>` / `<Picture>`。做法是
`packages/site/astro.config.mjs` 把 `image.service` 指向 Astro 自带的
`astro/assets/services/noop`（transform 原样返回），再从 `pnpm-lock.yaml` 里删掉
那 27 个条目。`pnpm run check` 会盯着这两件事——改回默认服务、或者 lock 里又出现
LGPL 的 `sharp` 条目，都会被拦下。

> 别用 `pnpm install --frozen-lockfile --omit=optional` 代替这一步：`rolldown` 的原生 binding 也是可选依赖，
> 一起砍掉之后构建直接挂在 `Cannot find native binding`（wasm 兜底包默认没装）。

完整测试用 Playwright 启动 Chromium，验证本地样本站中的台词定位与续读。安装依赖后首次运行 `pnpm exec playwright install --with-deps chromium`。Playwright 只在测试进程运行。常规回归使用 Headless Shell，真实 BFCache 回归使用完整 Chromium（不能用重载代替缓存命中）。本地诊断可显式指定 `PAGEHAVEN_TEST_BFCACHE_CHROMIUM` 为另一个完整 Chromium 可执行文件，测试会记录实际版本；CI 默认使用 Playwright 锁定版本，不设置此覆盖。

新增依赖时按这条自查：

- 进 `dependencies` 的，只收宽松许可证；非宽松一律不进；
- 进 `devDependencies` 的，写清它在构建期做什么、会不会被 `packages/` 引进产物；
- 自己实现比引依赖便宜时，就自己实现——对象存储的 SigV4 签名（`scripts/lib/r2.mjs`）
  与 CDN 的 TC3 签名（`scripts/lib/tc3-sign.mjs`）都是这么来的：四个操作 + 一个 HMAC
  算法，不值得换一整套 SDK。

## 三、Feature Flag 规范

所有「牵一发动全身」的新功能，**代码进 main、功能默认关**。

本仓库的 flag 就是 `site.config.yaml` 的 `features:` 段（构建期读入，
静态产物里不存在关着的功能）：

- flag 打开 = 功能完成的定义，打开动作本身是一个独立 commit；
- 稳定运行一个发布周期以上才允许删除旧代码路径和 flag；
- flag 只能让站点退回更保守的形态（例如关掉函数加速、关掉某平台适配），
  **不能关掉 `pnpm run check` 里的任何一条守卫**。
  例：`text_layer` 关掉后阅读器不输出文字层、期页不标「有台词」，索引分片里的 `hasText`
  仍是原始数据。

## 四、CI 流水线

```
push 到 main
  └── .github/workflows/checks.yml
       ├── 独立安装文档依赖并审计（含开发依赖，moderate 及以上阻止继续）
       ├── pnpm run check（预算守卫、配置同步、lint、文档检查流程完整性）
       ├── pnpm test + pnpm run build（dry-run，不发布）
       ├── 分层提示：按 diff 路径给出验证级别
       ├── 通过 → 自动移动 tag `last-green` 到本次提交
       └── 失败 → 🔴 红灯流程（§五）

人类在 GitHub 手动运行工作流（.github/workflows/）：
 ├── 发布（release.yml）
 │    输入 chapters / target / deploy_env / ocr / version / push_all
 │    参数检查 → ingest → build → check → verify:manifest → release:prepare
 │    → publish:r2 → deploy:<target> → release:activate → STATUS.md → push:search
 ├── 手动检查（checks.yml）：不移动 last-green
 └── 归档分支（archive.yml）：archive/<分支> tag → 核对 → 删分支
```

GitHub 发布在 `.github/workflows/release.yml` 绑定原生 `environment: ${{ inputs.deploy_env }}`（`production` / `preview`），按步骤最小授权注入独立 GitHub Actions Secrets（`R2_ACCESS_KEY_ID`、`R2_SECRET_ACCESS_KEY`、`CLOUDFLARE_API_TOKEN`、`EDGEONE_API_TOKEN`、`ESA_ACCESS_KEY_ID`、`ESA_ACCESS_KEY_SECRET`、`RELEASE_SIGNING_KEY` 等，跨仓库推送 Pages 时再配 `GITHUB_PAGES_TOKEN`，同仓库自动回退 `github.token`）与非机密 Variables（`R2_ACCOUNT_ID`、`R2_BUCKET`、`CLOUDFLARE_ACCOUNT_ID`、`CLOUDFLARE_WORKER_NAME`、`WORKERS_DEPLOY_URL`、`CLOUDFLARE_PREVIEW_WORKER_NAME`、`WORKERS_PREVIEW_DEPLOY_URL`、`EDGEONE_PROJECT_ID`、`EDGEONE_PROJECT_NAME`、`ESA_PROJECT_NAME`、`ESA_DEPLOY_URL`、`ESA_PREVIEW_IP`、`GITHUB_PAGES_REPO` 等，均兼容从 Secrets 回退读取），`RELEASE_SIGNING_KEY`（已登记的 GitHub 专用 SSH 签名私钥）仅在 `deploy:github` 与签名写回步骤提供、不打印或持久落盘，普通构建与检查步骤完全隔离。OCR 草稿与写回内容在 GitHub 保存为工作流工件，成功及失败写回仍只允许 `data/text` 与 `STATUS.md`（先上传工件再以 `Generated-by: Pagehaven release` 签名写回，不借助 `[skip-hooks]`）。

发布凭据必须按步骤最小授权：不得在工作流或任务级 `env` 中引用 `secrets`，也不得在签名工具准备、依赖安装、构建与检查步骤中注入。流水线守卫检查实际表达式，包括点号、下标和整个秘密上下文的引用；普通文本和非秘密变量仍可使用。

轮换发布身份时，先将新公钥作为 **Signing key** 登记到发布账户，并核对登记指纹。发布工具接受 `ssh-mldsa44-ed25519` 和现用的 `ssh-ed25519`。若托管平台拒绝新类型，继续使用已登记的凭据。登记成功后再更新 `RELEASE_SIGNING_KEY`；发布工具需要能够非交互签名的专用私钥。主分支检查与手动发布会校验 OpenSSH 10.6p2 源包的 SHA-256，并用临时混合密钥实际签署和验证一个本地 Git 提交。

- `last-green` 是稳定锚点：`git checkout last-green` 立刻回到最近一次全绿；
- 构建 / 发布 / 部署**只手动**；`crontab:` 一律禁止（CLAUDE.md 铁律 6）；
- 产物只进 R2 与构建工作区，不进仓库（`STATUS.md` 例外，它就是给人看的）。
- `preview` 与 `target=none` 不启用生产版本、不写 `STATUS.md`、不通知搜索引擎；
  GitHub Pages 暂无独立预览目标，不能选择 `preview + github/all`。
- OCR 必须填写明确的 `chapters`；待校对草稿保存在提交附件，按 `data/raw/README.md`
  校对与导入后才进入台词库。未校对草稿不会随发布进入正文或搜索结果。

## 五、红灯协议（main 挂了的处理 SOP）

1. 检查流水线失败 → 构建页标红；
2. 红灯期间只允许修复主线的提交推 main（pre-push 红灯闸门执行：新增提交不全是
   `fix(` / `fix:` / `revert` 开头就拦；查不到状态时放行并提示；
   逃生口 `SKIP_REDLIGHT_HOOK=1`）；
   `checks.yml` 的 `main push` 检查中，运行中（`in_progress` / `queued`）与非成败结论（`cancelled` / `skipped` / `neutral`）不覆盖既有结果也不制造假红灯；以最近一次有明确成功或失败结论（`failure` / `timed_out` / `action_required` / `startup_failure` / `stale`）的记录为准。
3. 引入者负责修，修不了就 `git revert` 先恢复绿灯；
4. 找不到引入者 → `git bisect` 从 `last-green` 二分定位。

检查流水线失败本身不会部署，也不会改变线上站点。手动发布不是跨平台原子事务：
若部署或上线核对中途失败，前面成功的目标可能已经更新，不能把发布红灯解释为全部回滚。
应逐目标核对实际版本；共享生产指针只有在所有选定目标的成功回执通过后才启用，
若失败发生在启用之后，也需核对生产指针与发布状态。

## 六、最低限度沟通机制

- [ACTIVE.md](ACTIVE.md)：每人/每个 Agent 开工时加一行
  `日期 | 谁 | 在搞什么 | 预计动哪片`，完工删行；
- 必须发群的只有三件事：**红灯、surgery 分支开工、flag 打开**，其余免沟通。

## 七、与既有规则的关系

- 分支白名单只有 `main` / `hotfix/*` / `surgery/*`，判定在
  `tools/check-branch-hygiene.py` 与 `tools/githooks/pre_push.py` 各有一份
  `ALLOW` 表，**加例外时两处一起改并写明到期日**；
- 本仓库业务 CI 触发规则保持严格：**没有任何自动业务发布**，连 tag 也不触发业务部署。经维护者确认的唯一文档例外为 main 上公开文档变更触发中央文档快照 CI；该流程不构建或部署业务站点，不改动数据，不触发正式发布与归档。

## 贡献许可与附加条款约定 / Contribution Licensing & Additional Terms

依据 `LICENSE-ADDITIONAL_TERMS-zh-CN.md`（v1.6.7-r4）第 1.7—1.9 款，向本项目提交拉取请求（PR）、补丁或其他贡献时，你须确认对所提交内容享有合法授权权利并同意按对应基础许可证（第一方原创代码为 [GNU AGPLv3](LICENSE)）提供。如你希望将个人享有版权的贡献纳入 [`LICENSE-ADDITIONAL_TERMS-zh-CN.md`](LICENSE-ADDITIONAL_TERMS-zh-CN.md)（英文参考：[`LICENSE-ADDITIONAL_TERMS-en.md`](LICENSE-ADDITIONAL_TERMS-en.md)，实施指南：[`IMPLEMENTATION-GUIDE.zh-en.md`](IMPLEMENTATION-GUIDE.zh-en.md)）适用范围，请在 PR 说明或可核实记录中**分别明确声明**对附加要求以及对第 9.5–9.6 款有条件附加许可的授权范围；未作明确声明的贡献将如实记为 `[附加条款：未发表意见]` 并按原适用基础许可证处理。引入第三方组件或附带独立图标、美术、字体资产的，须按 [`ASSETS_LICENSES.md`](ASSETS_LICENSES.md) 如实登记来源、原始作者与有效许可原文。既有上游或第三方多许可组件（如内核 GPLv2、上游 MIT / Apache-2.0 / GPL-2.0-or-later 代码）保留其各自原有许可。

Pursuant to Sections 1.7–1.9 of [`LICENSE-ADDITIONAL_TERMS-zh-CN.md`](LICENSE-ADDITIONAL_TERMS-zh-CN.md) (v1.6.7-r4; English reference: [`LICENSE-ADDITIONAL_TERMS-en.md`](LICENSE-ADDITIONAL_TERMS-en.md); implementation guide: [`IMPLEMENTATION-GUIDE.zh-en.md`](IMPLEMENTATION-GUIDE.zh-en.md)), submitting a pull request, patch, or other contribution confirms that you hold the requisite rights to license your submission under the applicable base license ([GNU AGPLv3](LICENSE) for first-party code). Express authorization for the Additional Requirements and for the conditional additional permission in Sections 9.5–9.6 is verified separately: please state your covered materials and consent scope explicitly in the PR or a verifiable record; submissions without an express verifiable statement are recorded as `[Additional terms: No recorded position]` and remain governed by their base license. Any third-party components or standalone artwork, fonts, or icons must be truthfully documented in [`ASSETS_LICENSES.md`](ASSETS_LICENSES.md). Pre-existing upstream or third-party components retain their respective original licenses.

## 文档独立授权 / Separate documentation license

对于拟纳入官方文档站的原创文档贡献，贡献者应确认拥有相应许可权限，并在保留原有许可的同时，明确另行授予 [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/) 许可。请在 PR 的文档授权项或其他可核实记录中列明授权材料及范围；未取得明确授权的贡献不得被标为已授权或纳入该 CC BY-SA 文档发布范围。对第三方材料，应说明来源、原始许可及可公开发布的依据。该确认不构成版权转让，不自动覆盖程序代码、代码示例、第三方材料或独立资产，也不等同于对 AGPL 附加要求或附加许可的同意。

For original documentation contributions intended for the official documentation site, contributors must hold the requisite rights and expressly grant a separate [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/) license while retaining existing grants. Identify the materials and scope in the PR documentation-license confirmation or another verifiable record. Materials without such authorization must not be marked as authorized or included in the CC BY-SA publication scope. Identify third-party sources, licenses and publication rights. This is not a copyright assignment, does not extend to software code, code examples, third-party materials or standalone assets, and is not consent to the AGPL additional requirements or additional permission.

文档源码仅在本项目维护；统一文档仓库仅接收经核验的构建产物。发现文档问题，请向本项目提交修复，不直接修改中央站点生成文件。

Maintain documentation at its source in this project; the central documentation repository receives verified build artifacts only. Submit corrections here, not as edits to generated central pages.

<!-- repo-maintenance:begin -->
## 提交与核验 / Commits and verification

先阅读 [Agent 操作约束](AGENTS.md)、[项目指南](repo-docs/README.md) 和 [安全说明](SECURITY.md)。项目自己的兼容性、测试、署名与签名要求继续适用。

Use the project instructions, living guide and security policy before changing code. Existing compatibility, testing, attribution and signing requirements remain authoritative.

提交标题采用 `type(scope): 描述`，`scope` 可省略；允许 `feat`、`fix`、`docs`、`style`、`refactor`、`perf`、`test`、`build`、`ci`、`chore`、`revert`、`data`。标题不超过 100 个字符；仓库规定中文或更严格的类型集合时，遵守该仓库要求。正文解释原因、影响、实际验证结果和文档影响。一条提交对应一个可审阅的主题，签名和参与者尾注按真实身份填写。

Use Conventional Commits, with an optional scope and a subject of at most 100 characters. Follow stricter repository rules, including Chinese subjects where required. Explain the reason, effect, actual verification and documentation impact in the body. Attribute the real participants and retain the configured signing identity.

```sh
python tools/repo_maintenance_guard.py install
python tools/repo_maintenance_guard.py status
python tools/repo_maintenance_guard.py pre-commit
```

安装只修改当前克隆的 Git 配置。已有钩子会继续执行；新克隆需要重新安装。提交模板位于 `.gitmessage.txt`，已有自定义模板不会被覆盖。Git 钩子需要 Python 3.10+，不可完成检查时阻止本次操作并说明原因。项目自身的构建与测试命令见 README 和指南，安全扫描通过不代表业务测试通过。

Installation changes only this clone's Git configuration. Existing hooks continue to run. Install again in each fresh clone; an existing commit template is retained. Python 3.10+ is required. A failed security check stops the operation. Run the build and tests documented by this repository; passing the security scan does not establish application correctness.

历史信息整理仅用于维护者明确授权的场景。改写会改变提交编号；保持作者、提交者、日期、文件树与父图关系，保留原始引用和映射，并重新验证签名。发布改写后的历史需要独立核对远端引用与协作者状态。

Rewriting history requires an explicit maintenance request. Preserve identities, dates, trees, graph relationships and recovery references, then verify new signatures. Review remote state and collaborator impact separately before publishing rewritten history.
<!-- repo-maintenance:end -->
