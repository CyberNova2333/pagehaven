# Pagehaven 本地代码审查记录

2026-11-26，以本地 `main` 的 `d27986e` 和当前工作树为基线。仓库内优先级最高的两处修复位于带凭据的维护请求和独立护栏安装器。11 月 27 日已从项目的 Makers 发布路径移除原先命中四条公告的 CLI。

## D2 复查 · ESLint 的 cross-spawn 安全更新

2026-12-01，依赖审计报告 [GHSA-ghv9-86vm-4v8m](https://github.com/advisories/GHSA-ghv9-86vm-4v8m)（CVE-2026-137199，Windows 批处理命令注入）。现有 ESLint 依赖树的 `cross-spawn@7.0.6` 通过最小范围的 `eslint>cross-spawn: 7.1.0` override 更新；其他依赖不变。使用 npm 官方 registry 冻结安装，并执行根工作区及独立文档站的 `pnpm audit --audit-level=moderate`，均无已知漏洞。未降低审计阈值或忽略公告；本地验证环境为 Linux，未在 Windows 上执行漏洞场景。

## D1 复查 · 已从本项目发布依赖中移除

11 月 26 日单独审计发布工具时，`edgeone@1.7.7` 命中两条高危和两条中危公告。高危来自 `extract-zip@2.0.1`，中危来自 `esbuild@0.19.12` 和 `minimatch@9.0.9`。[解压公告一](https://github.com/advisories/GHSA-jmr9-qjv8-65gv) · [解压公告二](https://github.com/advisories/GHSA-7pqw-9j4j-h8q3) · [esbuild 公告](https://github.com/advisories/GHSA-67mh-4wv8-2f99) · [minimatch 公告](https://github.com/advisories/GHSA-g3hv-75wg-m249)

11 月 27 日，发布脚本改用锁定的官方 `@edgeone/makers-sdk@0.3.0`。其打包模块使用的 `minimatch` 单独锁定为已修补的 `11.0.1`。根工作区冻结依赖包含完整的 SDK 依赖树，检查流水线在 moderate 及以上公告出现时报告失败。[Makers SDK 部署契约](https://pages.edgeone.ai/document/deployment) · [工作区依赖覆盖](pnpm-workspace.yaml) · [上传与回执核对](scripts/lib/edgeone.mjs)

本地回归使用真实 SDK 打包并读取 ZIP 内的首页、章节和平台配置。网络传输由回环服务模拟，覆盖生产与预览、失败终态、返回的部署身份不符，以及首次预览缺少生产部署。真实账号权限、目标页面和线上规则仍待平台预览验收。[本地回归](scripts/test/deploy-plan.test.mjs)

从冻结锁文件追踪 SDK 的 86 个包版本，上述公告对应的包只出现已修补的 `minimatch@11.0.1`。根工作区和文档站分别审计，均为零条已知公告。空书库与漫画样本站实际构建出 47 和 51 个文件。SDK 按目录规则忽略 GitHub Pages 专用的 `.nojekyll`，两个上传包中的其余 46 和 50 个文件与各自构建产物逐字节相同。

## 已修复的安全与完整性问题

| 编号与优先级 | 影响条件 | 修复与证据 |
| --- | --- | --- |
| S1 高 · 远程安装包 | 安装器会解包并启用下载的钩子。服务器交付了不同于维护者预期的包时，旧安装器仍会运行其中的代码。 | HTTPS 下载须与维护者独立提供的 SHA-256 一致。解包仅接收普通文件和目录，复制和路径调整在临时目录中完成。回归覆盖 ZIP、TGZ、错误摘要和已有缓存。[安装器](guardrails/policy/bootstrap.sh#L30) |
| S2 高 · 带凭据的请求 | Python 名单查询的默认重定向处理会复制认证头。发布端若重定向写请求，也可能把对象正文送到另一个地址。源码能确认这些路径，未观察到凭据泄露。 | 名单 API、签名存储、项目核对、清缓存及配置编辑器拒绝跟随重定向。远程发布接口要求 HTTPS，保留 HTTP 回环测试。[名单请求](guardrails/hooks/api_transport.py#L13) · [发布端点](scripts/lib/api-endpoint.mjs) · [存储请求](scripts/lib/r2.mjs) |
| S3 中 · 搜索结果导航 | 作品总表和 SQLite 结果曾直接提供跳转地址。损坏的作者字段还会使同批作品无法显示。 | 浏览器核对作品 ID 和站内路径。台词链接由核对过的章节身份、页码和框号生成。有效作品可继续浏览，全坏目录支持重试。[作品过滤](packages/site/src/lib/title-search.js#L7) · [台词结果](packages/search/src/query.js#L58) |
| S4 中 · 清单完整性 | 对象存储分页缺少游标会提前结束，重复游标可造成循环。维护工具也会把超过十页或中途失败的名单当作完整结果。 | 存储端使用严格 XML 解析，核对返回条数和续页标记。名单端读到最后一页才发布结果，重复页或中途出错时丢弃部分名单。[存储清单](scripts/lib/r2.mjs#L232) · [名单分页](guardrails/hooks/list_cache.py) |
| S5 中 · 审计误报成功 | Git 读取失败、非 ASCII 路径被转义、名单解析未完成，均可能产生“无命中”。原先的自身仓名豁免还会误过滤路径中恰好含仓名的其他命中。 | 按 Git 对象 ID 读取内容，用 NUL 分隔文件名。豁免只作用于名单中的自身仓名，读取或解析未完成以状态码 2 退出。凭据命中只显示脱敏标记。[存量审计](guardrails/hooks/scan-repo.py#L27) · [隔离回归](tools/test/test_guardrail_package.py) |
| S6 中 · 本地配置与凭据材料 | 配置文件损坏时，安装脚本可能按空配置覆盖原文。兼容助手生成的源码包含可恢复的凭据材料，旧文件权限依赖调用方的 umask。 | 只在文件缺失时创建空配置。设置、名单缓存和生成源码经独占临时文件写入后替换目标，POSIX 上新建文件权限为 0600。[设置合并](guardrails/policy/install-settings.py#L43) · [助手生成器](guardrails/policy/build-secure-token.py#L88) |
| S7 中 · 旧版检索清单 | 未固定发布版本的页面曾直接解析整个 CDN 清单响应，浏览器内存消耗随响应正文增长。 | 兼容路径使用有界流读取，单个旧清单上限为 64 MiB，超限取消并尝试备用图源。现代页面直接读取构建时固定的版本信息。[检索加载器](packages/search/src/whole.js#L154) |

## 其他功能修复

- 安装说明和根工作区的 Node 声明已与锁定依赖对齐。Node 22 的最低版本为 22.23.4，本次在该版本实际构建。[环境要求](package.json#L6)
- 文档网址末尾含不完整的百分号编码时，VitePress 原本会在挂载前抛错。现在保留路径和查询参数，舍弃损坏的片段，后续有效深链继续定位。文档站也已声明随构建提供的标签页图标。[路由初始化](docs-site/.vitepress/theme/index.ts#L13) · [真实浏览器回归](scripts/test/docs-site.test.mjs)
- Makers 区域名只接受明确登记的值，输入与 JavaScript 对象继承属性同名时会在构造请求前返回配置错误。[区域选择](scripts/lib/edgeone.mjs)
- 浏览器保留预连接时，本地样本站现在也能正常退出并清理临时目录。浏览器回归可重复等待同一次关闭操作。[预览服务](scripts/demo.mjs)
- 浏览器禁用存储时，文档站首屏仍可按系统配色显示，读者可在当前页面切换阅读外观。文档导航使用锁定版 VitePress 实际调用的路由钩子清理旧页面动效。[阅读外观](docs-site/.vitepress/theme/Layout.vue) · [导航回调](docs-site/.vitepress/theme/motion.ts)

## 审查范围与验收边界

第一轮按 Git 文件清单盘点四个业务包、脚本、工作流、文档站及维护工具，追踪索引、URL、数据库、配置、网络请求和子进程的数据来源。第二轮沿同类入口检查分页、重定向、文件写入与错误传播。第三轮从正常用户入口复查，使用空库、漫画样本、合成存储响应、独立 Git 仓库和真实 Chromium。浏览器回归发现文档问题发生在框架挂载前，修复因此放在路由初始化处。

第三方包以锁文件及公告审计覆盖。仓库内已有的第三方分发文件未作逐行源码审计。生产 CDN、真实账号权限、缓存传播和运行中的旧护栏不在本地结论内。已生成的兼容助手及其源码仍须按凭据保管，托管环境可直接注入运行时秘密。验收命令及结果同步记入[指南变更记录](repo-docs/change-log.md)。

## 11 月 26 日本地验证

| 验证项 | 实际结果 |
| --- | --- |
| 业务测试 `pnpm test` | Node 22.23.4 上 858 项通过，0 失败、0 跳过。Python 维护工具测试另行复跑，31 项通过。 |
| 完整静态构建 `pnpm run build` | 空书库产出 47 个文件，一部作品、一期、一话的样本站产出 51 个文件。 |
| 项目守卫 `DEPLOY_TARGET=all pnpm run check` | 分别检查上述两份产物，全部通过。 |
| 文档站 | VitePress 生产构建通过。Chromium 验证了损坏片段后的正常导航和禁用存储时的阅读外观。 |
| 依赖公告 | 主工作区与文档站锁定依赖分别为 0 条。当时临时解析的三个发布 CLI 中，仅 Makers 命中公告。次日修复见 D1。 |
