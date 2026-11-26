# 指南变更记录

| Timestamp | Request | Actions | Verification | Result |
| --- | --- | --- | --- | --- |
| 2026-10-29 19:08 Asia/Shanghai | widened docs sync：补齐中英文入口、中文源码指南和 Agent 路由 | 以一条主流程建立 Lite + 代码地图，保留既有丰富说明；文档站接入，根规则归一 | 两遍源码调查完成；文档校验及站点构建结果见下文 | Synced through 727cb72578cd6152f67dcb33be578e2a2fe80e56；此锚点只标识当前 Git HEAD，工作树未提交行为不声明已发布 |

## 验证范围

文档结构校验通过（退出 0）；独立站点构建通过（退出 0），输出在仓库外，未替换业务预览产物。

以上业务检查未执行；pnpm run build 和站点集成测试都可能写入共享生成目录，本轮只运行独立文档站构建。正式验收仍需 pnpm run check、pnpm test、pnpm run build，涉及平台适配时按根规则另做预览部署。

## 统一维护复核（2026-10-29）

补齐中英 README 入口、贡献与安全说明；AGENTS 为规范正文，CLAUDE 为引用入口。补充钩子检查暂存内容、提交标题及推送新增历史，保留项目原有检查；安装步骤与边界见根 SECURITY 和 CONTRIBUTING。独立站点采用 VitePress 默认主题，源码链接在网页中保留为精确路径。

本地分支规范化了 1 条提交信息；重建对象均已验证 SSH 签名，文件树、署名、日期和父图保持对应。原引用有本机备份，远端与标签未改。

文档结构校验和站点构建均退出 0；共用护栏的 9 项隔离测试通过。业务测试、生产部署和远端发布未因此视为通过。大文件扫描边界见 SECURITY。

Synced through 727cb72578cd6152f67dcb33be578e2a2fe80e56；源码树与原锚点对应，未提交实现仍按工作树单列。

## 文档站恢复默认主题（2026-10-29）

按用户要求统一使用 VitePress 默认主题，移除额外配色、字体、圆角和入场动效。指南正文、源码定位及导航保留；文档依赖与业务依赖分开。新建站点从 MkDocs 迁移为 VitePress，既有两个 VitePress 站点使用原生主题入口。

## 界面与配套实现整理（2026-10-29）

统一阅读站、书库、章节导航和外观配置器的排版与色彩，接入 Anime.js 并保留设置投影的兼容默认值。

验证：Astro 检查通过；提供项目需要的 POSIX 工具路径后，完整回归 529 项中 527 项通过、2 项跳过。

Synced through 00e6185b3b0d6a9e9e248a37673871f72d251dcc；本节对应随后提交的工作树。

## README 章节导航复核（2026-10-30 22:35 Asia/Shanghai）

按页面实际生成的章节链接修正英文导航：`Getting started` 对应 `#getting-started`，原文大小写和空格不能直接作为链接参数。中文导航保留现有有效锚点。中英 README 补充维护说明，章节链接校验接入 `pnpm run check`，代码地图及主流程同步检查入口。

验证：中文五项点击正常；英文原参数可复现不滚动，替换为实际锚点后五项均滚动到目标标题。7 项链接回归通过；`pnpm run check`、`pnpm test`（534 通过、2 项 Windows 跳过）、`pnpm run build` 均退出 0；指南以 Lite 模式校验通过。未部署。

Synced through 261da604291ceb0fc233f7a9090be89c46dcfed0；本节对应随后提交的修复。

## 长目录分组（2026-10-30 22:51 Asia/Shanghai）

完整目录每组最多渲染 100 话，新增前后分组与组数提示；首次打开、筛选和当前章定位选择对应组。外部进度变化保留组序或跟随仍匹配的焦点章节，矮屏定位只滚动目录内部；翻组复用已有索引和进度缓存，当前页码变化继续只更新当前行。

双语 README 同步使用入口，阅读行为细节归于[站点包说明](../packages/site/README.md)。本指南的构建输入、输出和模块职责不变，阅读偏好及交互仍不扩大为主流程调查范围；未改平台配置、数据格式和发布流程。

验证：目录专项 24/24；完整 `pnpm test` 为 543 通过、2 项 Windows 跳过，`pnpm run build` 和构建后 `pnpm run check` 均退出 0。浏览器以两万话索引验证 100 行上限、一次索引请求、筛选与跨组定位、当前行更新；201 话验证首尾按钮和跨组焦点可见。390×844、375×667 无横向溢出且定位可见；无 JavaScript 时三页图片标记与静态目录保持可见。未验证外部图片资源，未部署。

Synced through f4206e9a4d7ba50995d394a77ac2011956d2443f；本节对应随后提交的分页功能。

## 目录按组跳转（2026-10-30 23:05 Asia/Shanghai）

目录增加组号输入与“跳转”，支持按钮和 Enter，合法范围来自当前筛选结果。成功后聚焦该组第一话；无效输入保留原列表并显示关联提示。外部进度刷新保留编辑中的组号并更新合法上限，显式翻组、筛选和定位同步输入；销毁时禁用表单控件。可见区域不足一行时，只在目录内部调整滚动以显示目标。

双语 README 和[站点包说明](../packages/site/README.md)同步使用方法与边界。构建主流程、数据格式、平台配置及发布步骤保持不变；本指南不扩大浏览器交互的调查范围。

验证：目录专项 32/32；完整 `pnpm test` 为 551 通过、2 项 Windows 跳过；`pnpm run build`、构建后的 `pnpm run check` 均退出 0。浏览器用两万话验证首尾组、Enter、按钮、越界及科学计数法拒绝，完整操作只请求一次目录；外部结果收缩保留草稿并按新范围校验。390×844、375×667、667×375 无横向溢出，错误后成功跳转的焦点均完整可见；无 JavaScript 时三页图片标记和静态目录可见，表单保持禁用。未验证外部图片资源，未部署。

Synced through f7d04469112c8bc24604b42d7e6e7405deab2729；本节对应随后提交的按组跳转功能。

## 目录正序与倒序（2026-10-30 23:23 Asia/Shanghai）

目录增加“章节顺序”，默认正序。倒序跨期反转整个筛选结果后再分组，沿用索引先后，不推断发布时间。切换回首组并保留筛选，清除旧跳组输入和错误；当前章定位、组号跳转及外部刷新沿用当前排序。选项只在当前页面保留，不新增请求或存储偏好。

双语 README 和[站点包说明](../packages/site/README.md)同步默认值、关闭重开及新页面行为。构建输入输出、数据格式、平台配置、发布步骤和本指南的调查范围均保持不变。

验证：目录专项 37/37；完整 `pnpm test` 为 556 通过、2 项 Windows 跳过；`pnpm run build` 和构建后的 `pnpm run check` 均退出 0。浏览器用跨两期的两万话索引验证倒序、正序恢复、筛选、组号跳转、当前章定位及局部进度更新，过程只请求一次索引；外部进度变化后保留排序和跨组焦点。390×844、375×667、667×375 无横向溢出且定位目标完整可见。新阅读页恢复正序；无 JavaScript 时三页图片标记与静态目录可见，顺序控件隐藏并保持禁用。未验证外部图片资源，未部署。

Synced through 2e2c00aaf0a42ebebae32eac276ed85d3e649731；本节对应随后提交的目录顺序功能。

## 最近阅读与书架排序（2026-10-30 23:47 Asia/Shanghai）

书架页增加独立的“最近阅读”，展示每章最后保存的位置，未收藏作品也能继续；支持元数据搜索、每次展开 20 条及手动刷新。书架新增最近阅读排序，默认仍按书架更新时间排列。历史和作品恢复共用当前目录的一次进度快照，保留原页码、时间和同时间后章优先规则；读取不写入或清理记录，不新增备份格式。

读取受限单独提示结果可能不完整；异常日期显示“时间未记录”。刷新前捕获可见焦点，书架增高或新增进度导致章节后移时保留焦点并保持可见；离屏焦点不抢滚动。备份导入沿用现有销毁重挂流程，未保存书架修改与书签编辑保护保持有效。批量跨标签存储事件仍逐次刷新，未声称大批量并发性能已验证。

双语 README 和[站点包说明](../packages/site/README.md)同步入口、数据边界和操作方式；本指南的构建主流程、平台约束与调查范围保持不变。

验证：模型及交互专项 31/31；完整 `pnpm test` 为 567 通过、2 项 Windows 跳过；`pnpm run build` 和构建后 `pnpm run check` 均退出 0。浏览器验证未收藏历史、安全目录链接、共享快照每章只读一次、搜索／排序／展开不重读及不落盘、外部更新后的可见焦点、存储拒绝与恢复、真实备份文件导入后重挂并恢复页码。390×844、375×667、667×375 无横向溢出，新展开条目焦点可见；无 JavaScript 时保留说明与浏览入口，页面仍为 noindex。未验证外部图片资源，未部署。

Synced through 8873d8a98f6747de5f03f6dadae5caaeb21ff868；本节对应随后提交的最近阅读功能。

## 跨标签批量刷新合并（2026-10-31 00:14 Asia/Shanghai）

共享 `storage-refresh.js` 以首个事件启动默认 50ms 合并窗口，连续事件不延后截止点；旧回调由代次隔离。书架、最近阅读、作品收藏区、页码书签和完整目录接入该调度器。显式刷新取消排队任务并同步读取，窗口恢复和页面恢复立即更新；销毁重挂和关闭目录时取消旧任务。书架及完整目录按当前目录键集合过滤事件，避免逐事件线性找章节。

双语 README 和[站点包说明](../packages/site/README.md)同步合并窗口、后台节流及编辑保护边界。仅浏览器状态刷新职责变化，不改变数据格式、构建输入输出、平台配置或发布步骤，本指南的构建主流程范围保持不变。

验证：合并器及控制器专项 72/72；完整 `pnpm test` 为 581 通过、2 项 Windows 跳过；`pnpm run build` 和构建后 `pnpm run check` 均退出 0。真实双标签测试中，500 条进度更新合并为一次 505 章快照，500 条无关章节更新未排队或读取；500 次书签备注更新只刷新一次，保留编辑草稿、焦点和备份保护。500 条目录更新只扫描一次，显示仍为 100 行且当前页和手机焦点保持；关闭待刷新目录后零读取，重开获取最终页码且未重新请求索引。以上次数来自固定测试夹具，不代表所有写入时长或后台调度条件；未部署。

Synced through 7b34a49abbfb3c3fddd942fd1d8043257bbc786b；本节对应随后提交的批量刷新优化。

## 阅读数据概览（2026-10-31 00:58 Asia/Shanghai）

书架页增加收藏作品、有进度作品与章节、页码书签和带文字备注书签五项总数，复用两个视图现有缓存，不新增存储读取。统计不随筛选、搜索或展开数量变化；两类摘要就绪后才显示，不将未读取值标为零。

统计沿用当前目录的页面恢复规则，不含独立备注及编辑草稿；备份有独立校验并保留合法旧记录，条数可能不同。存储受限与本页未保存修改分别提示，原有备份保护继续有效；导入后重置摘要并随视图重挂更新。摘要回调异常不阻断书架或书签操作。

双语 README 和[站点包说明](../packages/site/README.md)同步入口与统计边界。浏览器展示职责新增 `lib/reading-overview.js`，构建输入输出、数据格式、平台配置和发布步骤不变，本指南的构建主流程范围保持不变。

验证：概览和两个控制器专项 40/40；完整 `pnpm test` 为 595 通过、2 项 Windows 跳过；`pnpm run build` 和构建后 `pnpm run check` 均退出 0，指南 Lite 校验通过。浏览器验证筛选不增加存储读写、备注草稿不计数、保存及移除更新总数、真实跨标签进度更新、备份导入后重挂、读取拒绝与恢复、写入失败时的临时计数和备份阻止、重试保存后清除未保存提示。390×844、375×667、667×375、320×667 无横向溢出；375 宽度的完整受限与未保存提示不改变概览卡片高度；无 JavaScript 时概览隐藏并保留说明与浏览入口，页面仍为 noindex。未验证外部图片资源，未部署。

Synced through d6e456c89cddd80975b0fcf9c61789270f51de5e；本节对应随后提交的概览功能。

## 书签备注与元数据搜索（2026-10-31 01:16 Asia/Shanghai）

书架页增加“查找书签”，按备注、作品名、作者、期名及章节名做连续子串匹配，可与作品筛选组合。刷新时缓存规范化后的搜索文本，输入只筛选已有结果，不增加存储读写或请求，不保存查询偏好。更换关键词或作品回到首批 50 条，展开继续增加 50 条；阅读概览保留筛选前总量。

编辑草稿不进入搜索缓存，明确保存后重新匹配；受限写入的临时备注沿用原有未保存提示与备份保护。外部刷新保留查询和草稿，导入备份后重挂沿用当前查询。保存或取消后目标消失时，将焦点移到搜索框并居中显示；外部更新只恢复焦点，不主动滚动。

双语 README 和[站点包说明](../packages/site/README.md)同步使用方式及统计、存储边界。变更限浏览器内的书签查找与现有静态页面，构建输入输出、数据格式、平台配置和发布流程不变，本指南的构建主流程范围保持不变。

验证：书签控制器 19/19；完整 `pnpm test` 为 603 通过、2 项 Windows 跳过；`pnpm run build` 和构建后 `pnpm run check` 均退出 0。浏览器用 122 个书签验证备注与元数据查询、全角和大小写、字面特殊字符、作品组合、50 条展开及查询重置，搜索操作无新增存储读写且概览不变；验证草稿保护、真实跨标签更新、备份导入后保留查询、写入失败及重试、保存和取消后的焦点可见。390×844、375×667、667×375、320×667 无横向溢出，无 JavaScript 时搜索工具栏隐藏并保留说明及 noindex。未验证外部图片资源，未部署。

Synced through 3e407779f59c0c17373f1285e28c855bfad62b7f；本节对应随后提交的书签搜索功能。

## 阅读进度恢复边界修复（2026-10-31 02:08 Asia/Shanghai）

阅读器在恢复、核心翻页和长条定位前统一检查安全整数，非法值回第一页，正常整数继续裁剪到当前页数。明确指向其他章节的记录不恢复，没有地址字段的旧整数记录保持兼容，避免新检查破坏旧数据。站点包说明同步这一边界；本指南的构建主流程与模块职责不变。

验证：阅读器专项 28/28；本轮联合工作树完整 pnpm test 为 641 通过、2 项 Windows 跳过，pnpm run build 与构建后 pnpm run check 均退出 0。浏览器单页和长条从 2.5 恢复至第一页，无页面异常；未验证外部图片资源，未部署。

Synced through 536ec89c5472b49381ea3c85334beeebc98d8ccf；本节对应随后提交的进度恢复修复。

## 书签持久集合与失败恢复（2026-10-31 02:10 Asia/Shanghai）

完整持久收藏与当前可见集合分离，备注编辑、移除及可见集合替换保留其他合法旧页。书架及书签提供全局重试与放弃入口，失败删除隐藏后仍可处理；重试只操作剩余项、保留更新时间，放弃不回写，保护正在编辑的草稿。处理后刷新统计与备份保护，销毁时移除新增监听。双语 README 与站点包说明同步操作入口，构建主流程和数据格式不变。

验证：阅读状态与阅读器联合专项157/157；本轮联合工作树完整测试641通过、2项Windows跳过，完整build及check通过。浏览器验证[2,99]旧页保留、失败删除重试合并外部新增、实际导出备份、放弃不回写与草稿保护；恢复面板在390、375、320宽度无横向溢出。未部署。

Synced through 52ec52a2bbf0aeeab27bdec1127952835d16e1a9；本节对应随后提交的状态恢复修复。

## 增强书签差量与阅读器刷新（2026-10-31 02:11 Asia/Shanghai）

增强阅读器以最后同步给viewer的集合作为比较基线，只提交本次明确的增删，与最新持久成员合并，保留外部新增及删除和未触及的备注。标准阅读器仅读当前页备注，增强组件仅取收藏ID，两端接入50ms存储事件合并；显式操作及恢复同步更新，销毁取消旧任务。站点包说明同步边界；不把localStorage宣称为跨窗口事务，构建主流程与平台绑定不变。

验证：书签模型、标准及增强适配专项67/67；500条当前页备注事件合并为一次刷新、2次读取，增强端500条收藏事件仅1次成员读取；用户操作、草稿与销毁恢复回归通过。本轮联合完整测试641通过、2项Windows跳过，build与check通过。未部署。

Synced through 0dbb61c7b1b08430686250c547abcb26e65bef57；本节对应随后提交的阅读器书签修复。

## 静态跳转输出边界（2026-10-31 02:12 Asia/Shanghai）

构建在修改生成文件和清理dist前预检静态重定向来源，拒绝点段、反斜杠及解码歧义，并独立验证解析后的输出仍在根目录内。跳转页对语言属性和目标统一转义。三平台矩阵、主流程的输入拒绝边界和代码地图同步新的static-output职责，不增加平台绑定或改变正常响应规则。

验证：输出专项4/4，包括真实build:site在错误配置下保留生成文件与既有dist；联合工作树完整测试641通过、2项Windows跳过，完整build与构建后check通过。此次只修改共同静态输出，没有修改平台schema、配置或部署脚本；未部署。

Synced through 7ead8a2d603d7adcdf50434376da61c641c47c42；本节对应随后提交的静态输出修复。

## 图片来源大小写兼容（2026-10-31 11:30 Asia/Shanghai）

阅读器按浏览器主机名规则匹配并去重配置来源，保留当前来源优先、备用顺序及完整图片路径，避免合法大写域名使备用源失效。站点包说明同步切源边界；构建主流程、平台配置与本指南范围不变。

验证：图片与共用函数专项14/14；联合工作树完整测试661通过、2项Windows跳过，完整build及构建后check通过。真实构建页面保留大写首源配置，浏览器中止首源后从第二来源显示图片，无脚本异常；外部网络由夹具替代，未部署。

Synced through b63b6c637605b5f3dc975701bd02e592eb247501；本节对应随后提交的图片来源修复。

## 书签重试的同页冲突保护（2026-10-31 11:31 Asia/Shanghai）

失败操作按页保留成员、备注及原持久上下文。重试发现其他窗口已修改同页时，保留待处理状态且不写该页，提示可放弃后核对最新记录；其他无冲突页可继续保存。成员未保存前不提前修改备注，增强阅读器仅添加成员也不会丢弃待保存备注或原时间。双语README和站点包说明同步恢复方式；不改变备份格式、构建主流程或平台绑定，不承诺跨窗口事务。

验证：阅读模型、控制器、备份与两种阅读器专项178/178，额外五个复合场景通过；联合完整测试661通过、2项Windows跳过，完整build及check通过。实际构建页面的真实双标签修改中，冲突重试与放弃均零写入，外部新备注保留，待处理期间阻止备份；390、320及横屏断点无横向溢出、无脚本异常。未部署。

Synced through 46ce0efe8178d47d6624fd17a01d9dbb35c068d8；本节对应随后提交的书签冲突修复。

## 检查工具依赖定向修复（2026-10-31 11:32 Asia/Shanghai）

ESLint及其配置数组的minimatch定向固定为已修补版本11.0.1，保留现有ESLint和其他既有依赖版本。新增依赖仅供构建检查使用，许可证为BlueOak-1.0.0，不引入站点运行时依赖；本指南的业务主流程及平台边界不变。

验证：完整lint通过，升级前后CLI扫描的114份文件一致，CJS/ESM、glob与忽略规则smoke通过，pnpm install --frozen-lockfile dry-run通过，锁文件仍无sharp/libvips。npm audit及排除dev的扫描均为零公告；联合完整测试661通过、2项Windows跳过，完整build及check通过。首轮全量因本机默认shell/tar选择失败，切换既有Git/GNU工具后重新完整通过，未以失败日志作为验收。未部署。

Synced through 35981bb39e44cc9980a9c25e6845d69f671084a5；本节对应随后提交的检查依赖修复。

## 发布字节完整性（2026-10-31 11:32 Asia/Shanghai）

发布与dry-run在访问存储及创建归档前，核对数据库实际长度、整份与分块摘要、版本和配置。上传沿用校验过的数据库、分块描述和清单字节快照，避免同尺寸损坏或校验后换文件；双语README同步这一边界。构建主流程与数据格式不变。

验证：联合完整测试661通过、2项Windows跳过，完整build及check通过。假存储回归覆盖八类错配在发布和dry-run时零存储请求、零归档，以及校验后修改本地文件仍上传原快照。维护者明确允许本次以已完成本地验收替代真实preview；未实际部署。

Synced through 235e5c9b390910388c326ddf171d24bc0ee6a655；本节对应随后提交的发布完整性修复。

## 归档获取与条件删除（2026-10-31 11:34 Asia/Shanghai）

归档先校验精确引用并获取目标分支，确认获取顶点仍等于观测SHA后创建不可变标签；标签核对后仅按同一SHA条件删除分支。main浅克隆不再依赖预先存在目标对象，获取前后或删除前出现竞争更新均安全拒绝。流水线注释及真实阶段回归同步，不改变站点构建、数据或平台托管能力。

验证：独立writer和main-only浅克隆执行实际阶段，归档5/5及流水线YAML、语义、Schema校验通过；联合完整测试661通过、2项Windows跳过，完整build及check通过。维护者明确允许本次以本地验收替代真实preview；未操作真实远端分支或部署。

Synced through f09003bd4a23ac4df1b5d7d4bd03fd33bdd0c4ae；本节对应随后提交的归档安全修复。

## 检索对象前缀的统一契约（2026-10-31 11:35 Asia/Shanghai）

core提供小型安全对象路径校验器，配置、发布计划和浏览器共用规则：前缀须为以斜杠结尾的ASCII相对路径，拒绝空段、点段、中文、空白及URL转义。此前会发布后失效的配置现在在构建前报错；合法非默认前缀兼容固定版本和旧manifest路径。三平台矩阵、双语README、包说明、主流程输入边界及代码地图同步职责。

验证：跨层回归使用真实SQLite，安全前缀完成发布计划、摘要与查询，不支持的前缀在各入口拒绝且浏览器零网络请求；相关专项27/27。实际构建页面从search-v2前缀完成检索并切换备用源，无脚本异常。联合完整测试661通过、2项Windows跳过，完整build及check通过，指南Lite校验通过。维护者明确允许本次以本地验收替代真实preview；未实际部署。

Synced through c360c86e2014e873766435a070ead35254060f10；本节对应随后提交的对象前缀修复。

## 四平台静态部署与版本确认（2026-11-02 19:23 Asia/Shanghai）

新增 Workers Static Assets 与 ESA Pages 部署目标，保留原 Cloudflare Pages 入口；`all` 明确选择
Makers、ESA、GitHub Pages、Workers 四端。目标注册表统一初始化、发布计划和预算边界，
ESA 超过 2,000 文件即在上传前拒绝；总大小按官方文档的十进制单位保守预检。
部署控制模板不含项目身份，不进入公开 `dist`；执行时在临时目录注入 secrets 中的标识。

新目标在 CLI 成功后核对目标 `release.json` 的版本、指纹与环境，匹配后才记录成功回执。
Workers 预览使用独立名称和地址；ESA staging 在 CI 验证连接中指定测试 IP，保留正式域名的
Host、SNI 和 TLS 证书校验，不修改系统 hosts，也不依赖需要人工续期的预览令牌。
发布仍仅由工作流手动触发；预览和仅上传不启用生产指针，多平台失败不承诺跨平台回滚。

双语 README 同步命令、secrets、容量、预览和根路径边界；平台包说明区分公开响应配置与
部署控制模板。本指南采用 foreground patch，主流程增加部署交接，代码地图、证据和复核页
同步对应职责。GitHub 项目站子路径未扩展，个人阅读数据与现有用户界面改动保持原样。

拆分前联合工作树的最终验证：完整 `pnpm test` 退出 0，678 项中 676 通过、0 失败、2 跳过；跳过项分别为当前
文件系统不支持大小写区分文件名，以及 Windows 文件符号链接权限不足。首轮环境失败不计为
验收通过；最终测试进程使用 PATH 中已有的 GNU tar、sh 与 zstd，未改全局环境。
完整 `pnpm run build` 退出 0；构建后的 `DEPLOY_TARGET=all pnpm run check` 退出 0，包含四端预算、
配置同步及 lint。空内容模板产物为 35 个文件，最大单文件 864,752 字节，仍为 0 话。
流水线配置和发布工作流的校验、分支卫生检查及 `git diff --check` 均退出 0；
README 章节链接 7 项回归通过；指南 Lite 校验退出 0，0 错误、0 警告。

以上只证明本地实现与测试结果。未执行真实云端预览、生产部署、提交或推送；ESA 套餐资格、
测试 IP 和外部 CDN 仍需在授权后的部署验收中核对。

Synced through 0c9d890ca006f87a8ff5a6c0c92a982646488326；本节描述该提交之后的未提交工作树。

## 四平台改造的内部审查（2026-11-02）

在真实预览前审查新旧流程交互，发现 ESA 预览连接器与 Node 内置 fetch 不兼容，以及共用发布标记不能证明响应来自指定平台。主流程和文档复核页补充这两处尚未修复的限制，避免把上一轮本地测试通过解释为四端已经可验收。业务源码和已有界面改动未修改。

验证：Node 22.19.0 与 24.22.1 的本地 HTTP 请求均复现 `UND_ERR_INVALID_ARG` / `invalid onRequestStart method`；在 Node 24 改用同一 Undici 包的 fetch 作对照后请求成功。实际部署计划和核对函数在内存响应夹具中接受了错误平台的同版本标记。发布与流水线专项 20 项、新部署与配置专项 12 项仍通过，证明现有模拟覆盖未捕获上述问题。`DEPLOY_TARGET=all pnpm run check` 退出 0；指南 Lite 校验为 0 错误、0 警告，`git diff --check` 退出 0。`pnpm audit --json` 退出 0，报告 0 项已知依赖漏洞；这不代表应用安全审查无缺陷。本轮未重新运行完整 test/build，也未进行云端预览、部署、提交或推送。

Synced through 0c9d890ca006f87a8ff5a6c0c92a982646488326；本节记录该提交之后未提交工作树的审查发现，不表示已修复。

## 内部审查问题修复（2026-11-02）

Workers 与 ESA 改为每次部署生成独立随机证明，只放入临时上传副本；读回内容须同时匹配随机值、目标、版本、指纹与环境。共享域名指向其他平台、旧部署证明或 CLI 退出 0 但未上线均不能产生成功回执。预算在上传前预留一个文件和 4 KiB，ESA 业务产物上限相应为 1,999 文件；共享 dist 与发布归档不增加证明。ESA 测试连接改用同一 Undici 包的请求与连接器。Workers 名称由计划和生成器共用校验，拒绝首尾连字符。

昼夜场景控件保留三态选择入口，复用既有偏好状态并同步系统和跨标签变化；不再延迟写入覆盖后来的选择。纸页和按钮使用语义配色变量，保留原有装饰；补齐键盘、无障碍状态及减弱动效处理。文档站入口只启用 VitePress 默认主题，原自定义源码保留但不加载。贡献指南明确发布失败可能部分更新；双语 README、平台说明、主流程、代码地图与证据同步这些边界。

拆分前联合工作树验证：完整 `pnpm test` 退出 0，689 项中 687 通过、0 失败、2 跳过；跳过项分别为 Windows 文件名大小写能力与文件符号链接权限限制。最终测试使用现有 GNU tar/sh/zstd 的进程 PATH，未修改全局环境。完整 `pnpm run build` 退出 0，随后 `DEPLOY_TARGET=all pnpm run check` 退出 0。默认空模板仍为 35 个业务文件，最大单文件 864,752 字节。真实本地 HTTP 运输回归在 Node 22.19 与 Node 24 通过；包含模拟 CLI 的部署专项覆盖临时副本、错平台拒绝与失败清理。独立复核未发现新的阻断；其单独运行的环境缺少 sh，最终完整测试已覆盖该路径。分支卫生检查通过。

浏览器复验直接提供最终 dist 的首页、脚本与样式：三态入口、键盘、系统及跨标签同步、减弱动效和白主色按钮对比色均通过，页面异常与控制台错误均为空。README 章节链接 7 项通过；指南 Lite 校验为 0 错误、0 警告，`git diff --check` 通过；同步后的文档站 `pnpm run docs:build` 退出 0。

本轮未执行云端预览、生产部署、提交或推送；平台账户、测试 IP、证书和外部 CDN 的真实验收仍未完成。

Synced through 0c9d890ca006f87a8ff5a6c0c92a982646488326；本节描述该提交之后的未提交修复，不表示已发布。

## 补齐 Linux 文件系统验证（2026-11-02）

将当前业务源码复制到仓库外的隔离 Linux 目录，排除 Git 元数据、依赖、构建产物、凭据及个人配置后重新安装依赖。Ubuntu 24.04、原生 Linux Node 24.22.1 下 `pnpm install --frozen-lockfile` 退出 0；此前 Windows 跳过的“同章多份大小写扩展名稿冲突”与“初始化不得覆盖符号链接及其目标”均实际通过：2 通过、0 失败、0 跳过，测试进程退出 0。

本次只补测上述两个文件系统场景，未重复 Linux 全套 check/test/build。共享业务源码、产物和 Git 配置未改动；该结果不代替真实预览部署。平台目标与密钥文件地址仍需提供，尚未执行提交、推送或部署。

Synced through 0c9d890ca006f87a8ff5a6c0c92a982646488326；验证覆盖该提交之后的当前业务工作树。

## 文档开发依赖安全修复（2026-11-02）

文档站的独立依赖审计发现 3 项既有告警（2 moderate、1 high），根目录审计不覆盖这套依赖。升级并精确锁定官方 VitePress 2.0.0-alpha.21，锁文件解析到其原生依赖 Vite 8.3.5，移除原 Vite 5 / esbuild 链。没有跨主要版本的传递依赖覆盖，也没有修改业务依赖或默认主题。指南阅读入口明确预发布状态、独立审计命令和升级验证边界。

新版 include 的相对链接重定位默认值与既有 guideLinks 职责重叠，配置显式关闭新默认行为，继续按正文来源转换。试验过的 Vite 6 覆盖方案未采用；最终验证限于官方依赖组合及本项目现有能力。开发搜索索引仍不是实时刷新：编辑页面后旧版与新版的已打开搜索框均未即时更新，新版刷新页面后可读到更新索引；指南说明刷新或重启开发服务的边界。未启用的本地自定义主题文件保持原样。

Windows 验证：最终官方预发布组合的隔离干净安装、审计与文档构建均退出 0，审计为 0 项已知告警；根目录审计同样为 0。业务完整 `pnpm test` 退出 0，689 项中 687 通过、0 失败、2 项因 Windows 文件系统能力跳过；随后 `pnpm run build` 和 `DEPLOY_TARGET=all pnpm run check` 均退出 0。业务回归期间文档依赖仍是试验覆盖方案，最终文档组合另行验证；业务源码与根锁文件均未变更。依赖审计清零不代表不存在未知漏洞，也不代替云端部署验收。

最终工作区安装、文档审计、文档构建及四端 check 再次退出 0；实际 VitePress 2.0.0-alpha.21 / Vite 8.3.5 / plugin-vue 6.0.10，无 override，文档依赖树不再含 esbuild。Ubuntu 24.04 的独立快照在原生 Node 24.22.1 下重新执行 ci、audit、build 和依赖树检查，均退出 0，审计为 0；该结果没有沿用试验组合。最终静态产物的六个页面直接访问均为 200，浏览器导航、本地搜索与仓库文件路径显示通过，无页面脚本异常。指南 Lite 与 diff 检查通过。

Synced through 14c4fc120a358b3b2f390f2a80102932d68ab3d7；本节记录该提交之后的本地依赖修复，未提交、推送或部署。

## 文档验证接入常规检查（2026-11-02）

依赖修复已由前一提交保留；本轮在 main push 和手动检查中加入独立文档安装与含开发依赖的审计，moderate 及以上告警或审计不可用会使检查失败。发布流程不变。离线 check 核对流水线的步骤顺序，拒绝缺失、吞掉失败以及各类条件跳过；实际审计仍在流水线独立执行。

新增文档集成测试由 pnpm test 自动发现，也提供 test:docs 单独入口。测试真实构建到系统临时目录，验证六个页面、内部链接和锚点、源码路径显示，并加载同次生成的 MiniSearch 索引实际查询部署流程。缺少文档依赖会直接提示安装命令；不覆盖默认文档输出，不替代浏览器交互或开发搜索热更新测试。根规范、双语 README、贡献指南、主流程验证命令、代码地图和证据页同步。

验证：完整 pnpm test 退出 0，720 项中 718 通过、0 失败、2 项 Windows 文件系统场景跳过；随后完整 build 和四端 check 均退出 0。追加条件字段守卫后，最终文档、流水线及 README 专项 70 项全部通过，四端 check 再次退出 0。流水线 YAML、语义及 Schema 校验通过，仅保留原配置的建议警告。隔离副本故障注入确认：正常构建通过；缺依赖、关闭搜索和破坏链接转换均按预期失败。文档独立审计退出 0、报告 0 项已知告警。

Linux 独立快照的 pnpm install --frozen-lockfile、含开发依赖的审计和依赖树检查均退出 0，审计为 0；新文档回归在原生 Node 22.23.4 和 24.22.1 下分别为 1 通过、0 失败、0 跳过，进程均退出 0。没有复制本地未启用的主题源码参与验证。

本轮新增检查尚未提交或推送，未触发真实检查或部署；本地结果不替代流水线与平台的真实验收。

Synced through 7c87ff4745b82496c6c05a5ac7a246a19cc77410；本节记录该提交之后的检查改进。

## GitHub Actions 构建与发布入口（2026-11-07）

新增检查、手动发布及分支归档工作流。检查只在 main 推送成功后移动 last-green；发布保留导入、OCR 附件、构建预算、分目标部署、生产启用、STATUS 与搜索推送顺序，归档先核对不可变标签再以精确 SHA 删除分支。GitHub 使用仓库 Actions secrets 中的 YAML/JSON 对象，辅助脚本只在对应子进程注入标量字段，忽略密钥文件控制字段，不打印或落盘秘密。同步双语入口、贡献指南、归档规则、主流程和代码地图。

验证：全部工作流 actionlint 通过；密钥助手 4/4 及密钥、流水线联合专项 66/66 通过；完整静态构建与独立文档构建成功，文档依赖审计为 0 项已知告警。当前联合工作树的 check 仅剩既有未提交搜索脚本的 9 个 lint 错误；此前联合全量测试为 733 通过、16 失败、2 跳过，失败涉及该既有 lint、文档运行器及部署测试环境，不记为全绿。指南校验保留既存 glossary.md 与 modules/ 缺项。未执行真实发布、部署、归档或云端 CI。

Synced through 7c87ff4745b82496c6c05a5ac7a246a19cc77410；本节记录该提交之后的构建改动。

## 双语文档开发搜索刷新（2026-11-10）

以当前 GitHub main 为基线重新核对，保留 pnpm、双语官网、语言选择与既有主题实现。站点重构时未接入已有刷新插件，开发回归又自行写入插件配置，导致真实站点漏接线也能通过。现将插件接回真实配置，回归直接复制该配置启动服务。

开发服务每次重建都会给语言索引分配独立缓存版本，避免上游版本号从 1 开始后重复命中浏览器长期缓存。保存 Markdown 会串行重启服务并自动刷新页面，重新打开搜索框后更新结果；不保留弹窗状态。覆盖外部引用、直接页面、双语隔离、连续保存、标题改名和删除、页面增删、端口释放；静态回归同时核对两种语言各自的五页索引。test:docs 纳入两个测试，依赖解析兼容 pnpm 的隔离布局，启动参数兼容多余的分隔符。

双语 README、阅读入口、主流程、代码地图和证据页同步到当前官网与源码指南分开维护的结构，移除仍描述旧六页 include 站点的说明。历史验证段落保留为当时记录，不代表当前分支或当前包管理器已复验通过。

Windows 验证：文档专项 2/2 通过；真实浏览器中英文页面保存后自动刷新，新标题命中、旧标题消失，英文选择保留。完整 pnpm test 为 751 项，741 通过、8 失败、2 项文件系统能力跳过，退出 1。补充当前进程的 POSIX 工具路径后，发布上传及流水线条件专项 29/29 通过，解决其中 5 项环境失败；另 3 项部署命令断言仍待处理，不能记为全量通过。隔离探针另确认已有执行器将 pnpm 原生可执行文件交给 Node，且沿用不兼容的临时 CLI 参数，后续需同时修复启动与参数契约，不能只修改断言文字。完整 pnpm run build 与四端 pnpm run check 分别退出 0。

Linux 隔离环境的冻结安装退出 0；Node 22.23.4 与 24.22.1 的双语静态回归分别 1/1 通过。开发回归在首次 HTTP 连接时超时，同环境最小 Python HTTP 服务的回环 TCP 连接也超时，因此 Linux 开发服务仍未验收；未修改主机网络或放宽测试条件。指南 Lite 校验与 diff 检查通过。

Synced through 26e33bc2e381cc12812336ce08969acbdc8b10e0；本节记录该提交之后的搜索修复，未执行真实平台部署。

## pnpm 部署执行器修复（2026-11-10）

修复包管理器迁移后的实际启动缺陷：原生 pnpm 程序不再作为 JavaScript 交给 Node；部署计划统一使用显式包与可执行名的 dlx 参数，覆盖 Makers、ESA、Workers 和旧 Pages 入口，GitHub Pages 保持原有 Git 发布路径。新增运行器校验显式入口，支持 PATH 中的 JavaScript、原生及已知安装布局，拒绝错误包管理器与不可直接执行的 Windows shell shim。参数保持数组，不拼接 shell 命令；凭据隔离、临时上传副本、失败回执清理和线上证明核对继续沿用原有逻辑。

新增回归真实启动 JavaScript 与原生程序、处理路径空格和 shell 字符、验证入口拒绝及符号链接，并调用已安装的 pnpm 打包、运行本地无依赖 tarball 的显式 bin，核对参数及非零退出码。部署专项 26 项中 25 通过、1 项 POSIX 场景在 Windows 跳过；Ubuntu 24.04 的 Node 22.23.4 和 24.22.1 下，运行器专项均为 6/6 通过、0 跳过。完整 pnpm test 在当前进程补齐 POSIX 工具路径后退出 0：761 项中 758 通过、0 失败、3 项平台能力场景跳过；包含上一轮搜索修复。

隔离、无平台凭据的真实 CLI 版本检查均退出 0：Wrangler 4.158.0、EdgeOne 1.6.48、ESA CLI 1.0.13。Wrangler Static Assets 本地打包空跑退出 0，未上传或部署；未额外放开依赖构建脚本。版本检查及本地打包不证明真实云端预览、其他构建模式或正式发布可用。随后完整 pnpm run build 与四端 pnpm run check 分别退出 0，指南 Lite 校验与 diff 检查通过。平台矩阵、双语入口、主流程、代码地图和证据页同步；没有修改锁文件或发布状态。

Synced through 26e33bc2e381cc12812336ce08969acbdc8b10e0；本节记录该提交之后的运行器修复，真实平台验收仍待配置与授权。

## 文档工作流发布与审计边界（2026-11-10）

移除文档 Pages 的 push 自动发布入口，保留 GitHub Actions 手动按钮，并修正部署环境 URL 的输出表达式。检查工作流的文档依赖审计不再吞掉失败；真实 YAML 回归覆盖 main push 与手动检查入口、安装与审计先于统一测试、禁止条件跳过和继续失败，以及文档构建产物与部署的依赖关系。回归由 pnpm test 自动发现，双语 README 与指南同步手动发布入口和实际守卫归属。

本次工作流专项 5/5 通过，当前文档依赖 moderate 审计退出 0、无已知漏洞，四端 pnpm run check（含 lint）通过。指南 Lite 校验与 diff 检查通过；未找到可用 actionlint，未执行该检查。完整业务测试和构建沿用上一节已通过的同一业务代码结果，本次未重跑完整套件，也未触发远端检查或发布。该记录不代表真实云端预览已验收。

Synced through 0965101071c998fc8bbf08042a44c8e50160f4db；本节记录该提交之后的工作流修复。

## 干净安装的工作区依赖修复（2026-11-10）

推送后的 GitHub 干净检查在导入 `@gallery/platform` 时失败；原本机安装留下的根目录链接掩盖了 pnpm 工作区未登记、根脚本未声明依赖的问题。工作区现登记四个业务包，根脚本与包间引用统一声明 `workspace:*`，补齐站点到搜索包的引用，并生成包含五个业务 importer 的完整锁文件。文档项目继续独立冻结安装。

Astro 从站点包自身解析，精确保留已验证的 7.3.3；既有 npm 格式的依赖覆盖迁到 pnpm 工作区配置，移除未使用的 sharp 可选依赖，不扩大构建脚本许可。原生依赖守卫和许可证回归同样改为读取所属包的依赖目录。新增工作区回归核对实际登记、本地链接与独立文档锁，防止只凭旧 node_modules 得到假绿。

Windows 全新快照先冻结安装业务与文档依赖。首次完整测试为 763 通过、2 失败、3 跳过，失败来自许可证路径子测及其父测，保留为中间记录。修复后完整测试退出 0：768 项中 765 通过、0 失败、3 项平台能力场景跳过；随后完整构建与四端 check 分别退出 0。根依赖及独立文档依赖审计均未发现已知漏洞。

Linux Node 22.23.4 / pnpm 12.6.0 的新快照初始无 node_modules，业务和文档冻结安装、工作区专项 2/2、完整构建、四端 check 均退出 0，链接只指向该副本。另在隔离副本的搜索包依赖目录注入原生构建标记：检查明确拒绝并退出 1；恢复原始 manifest 和移除夹具后恢复退出 0。本轮未在该 Linux 环境重跑完整开发服务测试，云端结果须另记。

Synced through bd859083ee37b293e7c56d735095e9fa1f7b0c85；本节记录该提交之后的工作区安装修复，未执行真实平台部署。

## Tier A 文档体系重置与 Standard 源码指南升级（2026-11-15 20:55 CST）

在隔离工作树 `docs/reset-wave1` 上完成全套文档重置与源码校准：

- **双语入口 (`README.md` / `README.en.md`)**：精简为严格的 6 段式导览门户（各 82 行），补充真实架构数据流图、`pnpm --filter @gallery/site run preview`（4321 端口）可运行快速开始、多场景导航表与选型边界 FAQ，保持中英文 `#fragment` 锚点通过 `checkReadmeLinks`。
- **双语官网文档站 (`docs-site/`)**：彻底清除偏离仓库实现的旧占位文案，按 Tier A 四阶段渐进式架构（1. 起步与部署 / 2. 契约与扩展 / 3. 架构与内核原理 / 4. 版本变更与迁移）重构中英文 1:1 映射共 22 个页面，增加首页“按身份/目标快速入口”表、真实拓扑图以及保留已有 `pagehaven-pipeline.html` 交互管线视图（同时诚实标明既有 `pagehaven-architecture.html` 为历史草图保留资产）；同步更新 `scripts/test/docs-site.test.mjs` 路由断言并保持双语 MiniSearch 索引严格隔离及 `guideSearchRefresh` 热重载兼容。
- **Standard 级源码指南 (`repo-docs/`)**：从 `Lite + 代码地图` 升级为完整 **Standard 模式**，补齐 [术语表](glossary.md) 与 5 篇领域专题模块（`modules/site-config-and-targets.md`、`modules/data-model-and-normalization.md`、`modules/search-db-and-chunkfetch.md`、`modules/static-reader-and-bookmarks.md`、`modules/release-pipeline-and-proofs.md`），扩展 [代码地图](code-map.md)、[源码证据](references/source-evidence.md) 与 [质量复核](references/quality-review.md)。
- **权威专题校准**：保留仓库硬引用的 `docs/ARCHITECTURE.md`（校准正文 Astro 版本至 `7.4.12`），并按 `Base.astro` 与 `site-appearance.js` 真实实现重写 `DESIGN.md`（Enterprise 品牌蓝 `paper/ocean/plum` 与本地 `IBM Plex Sans` 零阴影规范）。

验证（于隔离工作树 `/home/cybernova/Projects/CyberNova2333/temp/wt-pagehaven-docs` 执行）：
- `pnpm install --frozen-lockfile` 与 `pnpm --dir docs-site install --frozen-lockfile` 均退出 0；
- `pnpm --dir docs-site audit --audit-level=moderate` 退出 0（No known vulnerabilities found）；
- `pnpm run build`、`DEPLOY_TARGET=all pnpm run check`、`pnpm --dir docs-site run docs:build` 均退出 0；
- `pnpm test` 退出 0：768 项中 768 通过、0 失败、0 跳过（含 `docs-site.test.mjs` 22 路静态与 MiniSearch 隔离校验、`docs-dev.test.mjs`、`docs-workflow.test.mjs` 与 `readme-links.test.mjs`）。
- 未执行真实 Cloudflare R2 / EdgeOne / ESA / Workers / GitHub Pages 云端发布或部署。

Synced through 07bbc3e8dfc8da4d5c316e66ac242d737633d812；此锚点标识基础主干 HEAD，后续工作树提交仅覆盖上述文档与文档测试文件。

## GitHub Actions 单一工作流、签名发布与文档同步（2026-11-20 21:33 CST）

补全当前工作树未提交的去 CNB 化、签名发布、超时脱敏及文档同步改动：

- **构建与发布脚本补全**：清理 `scripts/deploy.mjs` 未使用导入；将 `scripts/lib/github-pages-publish.mjs` 的临时目录边界清理抽离出 `finally` 块以修复 `no-unsafe-finally`；为 `scripts/ci/git-signing.mjs`、`scripts/ci/release-writeback.mjs`、`scripts/lib/github-pages-publish.mjs` 补齐 SPDX 许可头；统一 `scripts/publish-r2.mjs` 为 LF 行尾，并同步 `scripts/test/edgeone.test.mjs` 断言与新增脱敏回归以匹配 `scripts/lib/edgeone.mjs` 的脱敏错误信息（配合 `scripts/lib/fetch-signal.mjs` 与 `scripts/lib/redact.mjs`）。
- **Git 钩子与护栏测试补全**：重写 `tools/test/test_pre_push.py` 适配 `tools/githooks/pre_push.py` 的 GitHub Actions `checks.yml` JSON 红灯判定；新增离线单元测试 `tools/test/test_github_repo.py`、`tools/test/test_generated_commit.py`、`tools/test/test_install_hooks.py`、`tools/test/test_agent_guard.py`（共 25 项 Python 测试，均通过 `scripts/test/pre-push.test.mjs` 纳入 `pnpm test`）。
- **文档与指南同步**：更新 `AGENTS.md`、`CONTRIBUTING.md`、`docs/ARCHITECTURE.md`（含 2026-11-20 决策记录）、`docs-site/` 中英文 `deployment.md` / `code-map.md` 与 `repo-docs/`（`README.md`、`code-map.md`、`modules/release-pipeline-and-proofs.md`、`references/source-evidence.md` 的 Pass 6 证据），移除残留的 `.cnb.yml`、`web_trigger`、`publish_secrets_url` / `deploy_secrets_url` 与旧红灯描述，补充 `PUBLISH_SECRETS_YML` / `DEPLOY_SECRETS_YML` / `RELEASE_SIGNING_KEY`、签名写回、超时脱敏与 `sync_assets_licenses.py` 门禁说明；保持 `AUTHORS` 删除状态。

验证（于本地工作树执行）：
- `python3 /home/cybernova/.gemini/skills/repo-docs/scripts/validate_repo_docs.py repo-docs --repo-root .`：退出 0（0 错误，2 条与本任务无关文件缺少同步规则的告警）；
- `python3 .github/scripts/sync_assets_licenses.py github --check`：退出 0；
- `python3 -m unittest discover -s tools/test -v`：退出 0（25 通过、0 失败）；
- `pnpm test`：退出 0（777 通过、0 失败、0 跳过）；
- `pnpm run build`、`DEPLOY_TARGET=all pnpm run check`、`pnpm --dir docs-site run docs:build` 与 `pnpm run test:docs`（2/2）均退出 0；
- 未执行真实 Cloudflare R2 / EdgeOne / ESA / Workers / GitHub Pages 云端发布或部署。

Synced through 77ccab688f5348d8c04db6317c9490520bc824f6；此锚点对应基线提交，上述改动与验证记录待分批提交的工作树状态。

## 原生 GitHub Actions Secrets / Variables / Environments 与工作流安全加固（2026-11-20 22:24 CST）

移除原 CNB 密钥仓库遗留的 `PUBLISH_SECRETS_YML` / `DEPLOY_SECRETS_YML` 整包 Secret 与 `scripts/ci/run-with-secrets.mjs`（含对应测试与孤立的 `tools/notify-mail.sh`），改为纯原生 GitHub Actions 配置：

- **原生环境与最小授权注入**：`.github/workflows/release.yml` 作业绑定 `environment: ${{ inputs.deploy_env }}`（`production` / `preview`），通过步骤级 `env:` 按阶段注入独立 Secrets（凭据）与 `vars.* || secrets.*` Variables（ID/域名/项目名），`GITHUB_PAGES_REPO` 默认回退 `github.repository`（同仓库时 `GITHUB_PAGES_TOKEN` 回退 `github.token`），并在构建、检查步骤完全隔离发布凭据。
- **预检与策略守卫同步**：`scripts/lib/release.mjs`（`validateReleaseSecrets`）、`scripts/release.mjs` 与 `scripts/ci/git-signing.mjs` 改为直接校验/清理原生环境变量；`scripts/lib/pipeline-policy.mjs` 强制检查 `release.yml` 环境绑定、按步骤执行 `pnpm run deploy:<target>` / `verify:manifest` / `release:prepare` / `publish:r2` / `release:activate` / `status`，拒绝构建步骤注入 Secrets 或残留旧包装器，并将所有手动流 Action 固定到 40 位 commit SHA。
- **权限拆分与只读加固**：`.github/workflows/docs-pages.yml` 收紧顶层为 `contents: read`，按作业拆分 `build`（`contents: read` + `pages: read`、`persist-credentials: false`）与 `deploy`（`pages: write` + `id-token: write`）；同步更新 `CONTRIBUTING.md`、`docs/ARCHITECTURE.md`、`docs-site/`（并避免 Vue 模板误解析双花括号）、`repo-docs/` 及对应测试。

验证（于本地工作树执行）：
- `pnpm run build`、`DEPLOY_TARGET=all pnpm run check`、`pnpm --dir docs-site run docs:build` 均退出 0；
- `pnpm test`：退出 0（776 通过、0 失败、0 跳过）；
- `pnpm run test:docs`：退出 0（2 通过、0 失败）；
- `python3 .github/scripts/sync_assets_licenses.py github --check`：退出 0（0 待新增）；
- `python3 -m unittest discover -s tools/test -v`：退出 0（25 通过、0 失败）；
- 未执行真实 Cloudflare R2 / EdgeOne / ESA / Workers / GitHub Pages 云端发布或部署。

Synced through d1f7061e40129283f3f00e4a08e32c8ff7ece94b；工作树包含未提交的工作流与文档同步改动（按当前人类指令暂不提交/推送）。

## 2026-11-21 · 浏览器按块检索

新增默认关闭的 `features.range_search`。启用后，搜索页先校验构建时固定的分块清单，再由 Worker 为只读 SQLite VFS 读取并校验所需数据块。整库路径继续兼容旧发布。实现边界见[检索与分块](modules/search-db-and-chunkfetch.md)。

在隔离副本中，`pnpm run build`、`pnpm run check` 和 `pnpm test` 均通过。Chromium 访问本机双端口静态站与 CDN 样本，在默认 30 MiB 整库上限下查询了 52.76 MiB 的合成数据库。一条四字查询读取 23 个 64 KiB 数据块及 1 个探测字节，命中对应话的 `#p1b1`。小样本另验了无 Range 时的预算内回退和超限提示。真实 CDN 与平台预览待验收。

Synced through 5782cf777b99796f1a0e28d48a81af927553f81a。该提交是本次工作树修改的基线。

## 2026-11-21 · 搜索页按需加载台词检索代码

作品目录筛选、短查询和空库提示仅用页面脚本。首次有效台词查询才加载 SQLite 和 OpenCC。页面与索引共用 Unicode 折叠规则，回归测试核对所用繁简词典的码位长度，并检查默认构建和分块构建的首屏脚本。见[检索与分块模块](modules/search-db-and-chunkfetch.md)。

本地 Chromium 打开同一份样本站，默认搜索页首次请求的外部 JavaScript 解码后由 470,589 字节降至 59,458 字节。已核对作品筛选、短查询、空库、默认整库查询和分块模式的作品限定直达链接。`pnpm run build` 通过，四目标 `pnpm run check` 通过，`pnpm test` 全部 790 项通过。真实 CDN 验收待有部署条件后进行。

Synced through 5782cf777b99796f1a0e28d48a81af927553f81a。本节对应此提交之上的工作树。

## 2026-11-21 · 长章节翻页只更新进出视图的页

单页和双页共用的翻页逻辑记录上次标记的页。跳页、切换模式或重复定位时，只更新本次有变化的页。新增的千页回归在旧实现中复现了整章扫描。见[阅读器模块](modules/static-reader-and-bookmarks.md)。

本地 Chromium 在同一份 1,000 页静态章节上计数。单页翻页的 `current` 类操作从 1,000 次降到 2 次，双页翻到下一组从 1,001 次降到 4 次，重复定位同组从 1,001 次降到 0 次。窄屏长条滚到第 987 页再切回单页，画面、页码和 `#p987` 一致。`pnpm run build` 与四目标 `pnpm run check` 通过，`pnpm test` 全部 791 项通过。

Synced through 5782cf777b99796f1a0e28d48a81af927553f81a。本节对应此提交之上的工作树。

## 2026-11-21 · 手机纵向滚动时保留当前漫画页

单页和双页阅读时，单指横划至少 50 个 CSS 像素且横向位移大于纵向位移才翻页。双指缩放、放大后的平移和系统取消的手势均保留当前页。见[阅读器模块](modules/static-reader-and-bookmarks.md)。

本地 Chromium 触屏模拟中，从第 1 页向上划 215 像素并向左偏 85 像素，旧版翻到第 2 页并改写阅读进度，修复后画面正常滚动，链接和已保存页码均停在第 1 页。另验了双指放大约 2.27 倍后平移、取消手势，以及单页和双页在两种阅读方向下的正常横划。完整静态构建与四目标本地检查通过，业务测试 793 项全部通过。

Synced through 5782cf777b99796f1a0e28d48a81af927553f81a。本节对应此提交之上的工作树。

## 2026-11-21 · 继续阅读跟随最新进度

首页与作品页现在共用进度读取逻辑。其他标签页写入或移除记录、页面重新可见、浏览器从后退缓存恢复，以及读者点击入口时，链接都会重新核对页码。首页最近三话重新排序时保留仍在列表中的链接焦点。[继续阅读实现](../packages/site/src/lib/continue-reading.js)

本地 Chromium 同开首页、作品页和阅读器。读者从第 1 页翻到第 3 页后，旧版两处链接仍指向第 1 页，实际点击也回到了第 1 页。修复后两个入口都指向第 3 页，点击后在第 3 页继续阅读。回到第 2 页再后退，浏览器确实命中页面缓存，恢复的作品页入口也指向第 2 页。另验了进度清空、列表重排后的键盘焦点以及点击与记录更新同时发生的情形。完整静态构建与四目标本地检查通过，`pnpm test` 全部 795 项通过。

Synced through 5782cf777b99796f1a0e28d48a81af927553f81a。本节对应此提交之上的工作树。

## 无 CDN 样本站、并行构建、别名与阅读进度（2026-11-21）

`pnpm run demo` 从同一端口提供《潮汐手记》的两页样张、静态阅读站与本次生成的 SQLite。Chromium 在 390 × 844 视口中以「归航灯」找到作品，以「灯塔」定位到第一页气泡，翻到第二页后从首页继续阅读。测试核对了下载文件的 SQLite 文件头、图片解码和实际恢复页码，整个过程仅请求本地端口。

`BUILD_WORK_DIR` 为一次构建隔离站点输入、Astro 缓存和平台模板。空站与有内容的站点并行构建回归核对了台词分片、数据库指针、配置和发布指纹。首页、作品、书架和章节目录共用进度解析，测试覆盖旧键、无效页码和越界页码。

验证使用相同源码的独立工作目录。`pnpm test` 801 项通过、0 跳过；`pnpm run build`、`pnpm run check` 和 `DEPLOY_TARGET=all pnpm run check` 均通过。空站 42 个文件，含样张元数据的站点 46 个文件，两套静态目录均通过图片和数据库排除检查。文档站构建与开发依赖审计通过。真实 CDN 的部署与 Range 验收仍待后续进行。

Synced through 5782cf777b99796f1a0e28d48a81af927553f81a；以上结果对应本次未提交的工作树。

## 手机搜索页首屏与作品目录按需加载（2026-11-21）

在 390 × 844 的 Chromium 视口中，以 200 条作品目录记录从首页打开「搜索台词」，原先输入框位于距视口顶部 13,766 CSS 像素处。调整后为 281 像素，首屏没有作品目录请求。另用 200 部作品实际生成静态站点复测，输入框同样位于 281 像素处，首次打开「找作品」时收到一次目录请求。

作品结果每批显示 50 部，筛选可命中未展开的作品。浏览器回归覆盖键盘操作、切换后保留筛选、前进后退恢复相应台词查询和按搜索结果定位漫画气泡。禁用脚本时也实测了从搜索页经静态作品目录打开漫画的路径。

`pnpm test` 803 项通过、0 跳过。`pnpm run build` 完成，设置 `DEPLOY_TARGET=all` 的 `pnpm run check` 在空站与 200 部作品的产物上均通过。独立文档站构建通过。本次为本地验收。

Synced through 5782cf777b99796f1a0e28d48a81af927553f81a；结果对应本次未提交的工作树。

## 高图翻页时显示新页开头（2026-11-21）

在 844 × 390 的 Chromium 触屏视口中，读到第一页下半部后点击翻页，原先第二页图片的顶部位于视口上方 500 CSS 像素。现在翻到第二页后，图片从距视口顶部 122 像素处开始，上方可见吸顶导航和该页的状态。新画面开头原本就在屏内时，翻页保留滚动位置。

在隔离目录里复用两张本地样图构建四页章节，实测 1024 × 420 的右向左双页用方向键进入第三、四页，以及 390 × 640 的上下排列双页用触屏横划进入第三、四页。两种情况下都能直接看到第三页的开头。页码、URL 和本地进度也有回归断言。

`pnpm test` 805 项通过、0 跳过。`pnpm run build` 完成。样本站的静态产物共 46 个文件，`DEPLOY_TARGET=all pnpm run check` 通过。真实 CDN 验收仍待后续进行。

Synced through 5782cf777b99796f1a0e28d48a81af927553f81a；结果对应本次未提交的工作树。

## 2026-11-21 · 收尾清理、架构决策记录与分批提交验收

移除 `@gallery/search` 中未再使用的 `sql.js-httpvfs` 依赖并同步更新 `pnpm-lock.yaml` 与 `ASSETS_LICENSES.md`；在 `docs/ARCHITECTURE.md` 末尾追加 2026-11-21 决策记录（自定义只读 Range VFS 无 COOP/COEP 选型、搜索页按需加载、`BUILD_WORK_DIR` 隔离构建与本地样本站）；在 `repo-docs/glossary.md` 补齐 `BUILD_WORK_DIR`、`DIST_DIR` 及 `gallery.searchDb.chunksSha256` 词条；统一改动文件为 LF 行尾。

验证：
- `pnpm install --frozen-lockfile`：通过（339 entries）；
- `pnpm run build` 与 `DEPLOY_TARGET=all pnpm run check`：均通过（空模板 `dist` 42 / 18,000 文件，最大单文件 864,752 / 20,971,520 字节）；
- `pnpm test`：806 通过、0 失败、0 跳过；
- `pnpm --dir docs-site run docs:build` 与 `pnpm run test:docs`（2/2）：均通过；
- `python3 .github/scripts/sync_assets_licenses.py github --check`：通过（待新增 0）；
- `validate_repo_docs.py`：0 errors、2 warnings（`BUILD_WORK_DIR`/`DIST_DIR` 告警已消除）。真实 CDN 私有回源与 Range 预览部署待后续按云端凭据执行。

Synced through 5782cf777b99796f1a0e28d48a81af927553f81a；本节连同以上 2026-11-21 各批改动按主题分批提交。

## 2026-11-21 · 运维工具补全（ESA 清缓存、样本站 Range 模式与配置开关）

- **阿里云 ESA 零 SDK 清缓存**：新增 [acs3-sign.mjs](../scripts/lib/acs3-sign.mjs) 实现 OpenAPI V3 `ACS3-HMAC-SHA256` 签名；[purge.mjs](../scripts/purge.mjs) 接入 ESA `PurgeCaches`（`2024-09-10`，支持默认精确 URL `Type=file` 与 `--prefix` 目录 `Type=directory`、`PURGE_DRY_RUN=1`、30 s 超时与响应摘录脱敏），与 EdgeOne 相互独立执行以免单边故障阻断备份 CDN 刷新。
- **本地样本站 HTTP 206 与 `--range`**：[demo.mjs](../scripts/demo.mjs) 新增 `parseByteRange` 与 RFC 9110 单段 Range 响应（`Accept-Ranges: bytes` / `206` / `416`）及 `--range` 启动参数，可在本地零 CDN 端到端体验并回归 Worker 按块检索。
- **配置工具暴露 `features.range_search`**：[init-site.mjs](../scripts/init-site.mjs)（`--range-search` 参数与交互提示）与 [customize.mjs](../scripts/customize.mjs)（网页开关与预览标签）支持安全切换按块检索；同时修复 `demo`、`init`、`customize`、`purge` 对 `pnpm run <script> -- ...` 透传前导 `--` 报错的问题。
- **修复入场浮现动画结束后元素消失**：[page-motion.js](../packages/site/src/lib/page-motion.js) 移除在 `animate()` 前预写 `opacity: 0` / `transform: translateY(12px)` 内联样式的做法（避免 Anime.js v4 `utils.cleanInlineStyles` 与 `scope.revert()` 把元素还原成透明），并借助 [Base.astro](../packages/site/src/layouts/Base.astro) 的 `[data-page-motion-animating]` 在动画期间临时屏蔽卡片 hover 的 CSS `transform` 过渡拉扯，补齐 Chromium 回归断言。
- **桌面全视口沉浸阅读器、悬浮内容搜索与悬停选字复制**：[章节阅读页](../packages/site/src/pages/[series]/[issue]/[chapter]/index.astro) 与 [Base.astro](../packages/site/src/layouts/Base.astro) 在常规高度桌面指针视口下，单页与双页「适应屏幕」默认进入 `100svh` 顶满窗口沉浸模式（保持精确 `aspect-ratio` 以对齐文字层）；顶栏收束为单层导航（仅在存在上下话时浮出紧凑胶囊，并修正面包屑末尾多余分隔符）；底栏重构为左（模式/缩放）、中（始终显示、按首末页边界禁用态切换的左右步进与页码输入）、右（悬浮内容搜索、书签、台词层、目录、设置、全屏）三段式布局，搜索/书签/目录/设置面板统一自右下角就近弹出且互斥；搜索悬浮窗支持 `/` 快捷键、本话台词即时匹配高亮 `#p<n>b<i>`（修复浅色高亮半透明显示）与一键转全作/全站检索；新增漫画识别文本悬停选字与一键复制浮窗（图片禁用原生拖拽，平时不常驻选字框，仅在鼠标悬停对应气泡时显示选字框，拖选或点击即可就近复制）。
- 同步更新 `README.md`、`README.en.md`、`packages/site/README.md`、`docs/ARCHITECTURE.md`、`docs-site/` 中英文文档与 `repo-docs/`。

验证：
- 定向与新增回归（`acs3-sign`、`tc3-sign`、`init-site`、`customize`、`packages/site/test/reader.test.js` 34/34、`scripts/test/demo.test.mjs` 9/9，含 `pnpm --` 兼容、入场动画与桌面沉浸阅读器 Chromium 回归）：全部通过，`pnpm run lint` 通过；稍后提交前将复跑完整 `pnpm run build`、`DEPLOY_TARGET=all pnpm run check` 与 `pnpm test`。真实阿里云 ESA / EdgeOne 云端接口与 CDN 预览待具备凭据后验收。

Synced through c7a2b87f692bb24e459077ca3cbfa76707faee2e；本节对应当前未提交的工作树改动。

## 长条阅读途中查看页码和跳页（2026-11-21）

手机读到第 2 页时，原工具栏已滚出视口，页码只剩「第 / 2 页」。现在右下角显示当前页和总页数。读者可输入目标页码并确认，跳转后地址和续读进度一同指向目标页。浏览器回归覆盖从台词气泡跳页、越界输入、滚动时保留草稿、Esc 取消和重新打开章节续读。

本地另建 120 页章节，在手机竖屏、手机横屏和桌面 Chromium 视口中依次跳至第 87、120、3 页。各次目标页首与吸顶导航下沿相差不足 1 个 CSS 像素。禁用脚本后 120 页均可纵向浏览，页码锚点可用。

`pnpm test` 共 806 项通过，0 跳过。`pnpm run build` 完成，样本站生成 46 个静态文件，`DEPLOY_TARGET=all pnpm run check` 通过。本次验收使用本地资源。

Synced through 5782cf777b99796f1a0e28d48a81af927553f81a（本次未提交的工作树）。

## 2026-11-26 · 阅读器和运维工具全量复验

上次的长条跳页已进入 GitHub `main`，提交 `c7a2b87` 的推送检查通过。[查看 GitHub Actions 记录](https://github.com/CyberNova2333/pagehaven/actions/runs/44918961527)

本次在包含未提交改动及新增签名模块的隔离副本中运行 `pnpm test`，824 项通过，0 失败，0 跳过。覆盖桌面沉浸阅读、话内台词定位与复制、本地样本站 HTTP 206 按块检索，以及使用测试服务的缓存刷新流程。用样本数据运行 `pnpm run build`，生成 46 个静态文件。对同一产物运行 `DEPLOY_TARGET=all pnpm run check` 通过。真实 CDN 预览和云端缓存刷新仍待验收。

Synced through c7a2b87f692bb24e459077ca3cbfa76707faee2e（本地复验含该提交之后的工作树改动）。

## 2026-11-26 · 话内查找与全站台词检索统一匹配规则

在样本站搜索「今晚燈塔」，两个入口均显示「今晚，灯塔会亮吗？」并定位到《晚潮》的 `#p1b0`。话内查找由 `mountChapterFind` 管理，查询复用全站的归一化函数及有效字数门槛，结果用建库时的索引文本做子串匹配。短词和纯标点不加载繁简词典。

新增 Chromium 回归覆盖跨入口定位和词典延迟加载期间连续输入、回车的行为。另用本地 44 处命中的长条章节核对了键盘导航，列表显示前 40 处，Shift+Enter 可到第 44 处，Enter 可回到第 1 处。

`pnpm test` 共 825 项通过，0 失败，0 跳过。样本数据的 `pnpm run build` 完成，产物共 49 个静态文件，同一产物的 `DEPLOY_TARGET=all pnpm run check` 通过。

Synced through 6ec99f44792877bfffb5f02b02377611f8ca63db（验收包含当前未提交改动）。

## 2026-11-26 · 后退到上一次台词搜索

从首页先搜「灯塔」、再搜「回港」，此前按浏览器后退会直接回首页。现在后退可再次看到「今晚，灯塔会亮吗？」，前进可回到「看，回港的信号！」。切换作品范围也可逐步回退，重复提交相同条件只占一项浏览历史。

手机 Chromium 回归覆盖关键词、作品范围、空表单，以及打开气泡后返回搜索页。同一搜索页面往返期间只下载一次整库。另在本地样本站延迟 Worker 的 HTTP 206 数据响应，实测请求未完成时后退、随后前进，输入框与最终结果仍一致。

`pnpm test` 共 826 项通过，0 失败，0 跳过。样本数据的 `pnpm run build` 完成，生成 49 个静态文件，`DEPLOY_TARGET=all pnpm run check` 对同一产物通过。

Synced through 50761dbdb974a6a7fa3e22969372b1c83c1a8bcc（验收包含本次未提交的搜索历史改动）。

## 2026-11-26 · 手机话内查找选中后显示气泡

在本地构建的 44 处命中样章中，390 × 844 的手机视口原先会把第一页的目标气泡盖在结果列表下面。现在选中后，面板从 448 像素高收为 50 像素，目标气泡中心可以直接点到。导航条保留命中序号、上一处、下一处和「返回结果」。返回列表时保留关键词和当前命中。

浏览器回归覆盖单一命中、多处匹配、列表以外的第 44 处、关闭面板后保持阅读位置。另在手机横屏长条、窄屏双页和由窄变宽的桌面窗口验证了定位或列表恢复。

`pnpm test` 共 827 项通过，0 失败，0 跳过。样本数据的 `pnpm run build` 完成，生成 49 个静态文件。对同一产物运行 `DEPLOY_TARGET=all pnpm run check` 通过。

Synced through 50761dbdb974a6a7fa3e22969372b1c83c1a8bcc（本地验收包含工作树内的搜索历史和话内查找面板改动）。

## 2026-11-26 · 先加载读者正在看的漫画页

在十页本地样章用手机 Chromium 冷缓存打开 `#p5`，原先单页模式先请求第 6、7 页，最后才请求第 5 页。调整后，第 5 页首先以高优先级请求，加载成功后才以低优先级预读第 6 页。

双页模式下，暂缓第 6 页的响应，即使第 5 页已加载，浏览器也只请求这两张。放行第 6 页后才请求第 7、8 页。单页的慢响应路径已加入浏览器回归，双页失败后重试、快速跳页以及返回已加载页由阅读器测试覆盖。

`pnpm test` 共 830 项通过，0 失败，0 跳过。样本数据的 `pnpm run build` 生成 49 个静态文件，针对这套产物的 `DEPLOY_TARGET=all pnpm run check` 通过。另在禁用 JavaScript 的 Chromium 中打开同一十页样章，第 5 页图片可正常浏览。

Synced through 7d5625d916647e1db71146a5df1ac60a1acf6f68（本地验收包含本次图片加载顺序改动）。

## 2026-11-26 · 长条阅读时原地收藏当前页

在十页本地样章打开第 5 页，之前需要滑到章末才能点「收藏当前页」，实际存下的是第 10 页。现在展开右下角的「跳页与书签」即可收藏。用手机 Chromium 纵向和横向视口验证，收藏第 5 页时画面滚动位移均为 0。开始编辑备注后收起面板、切换阅读模式，再展开，草稿仍属于第 5 页。从书架点这条备注可回到 `#p5`。

「查看全部书签」的浏览器回归同时覆盖了本地样站生成的同源封面路径。此前书架会因这个路径拒绝整份目录，已保存的书签无法查看。

`pnpm test` 共 831 项通过，0 失败，0 跳过。样本数据的 `pnpm run build` 生成 49 个静态文件，对同一产物运行 `DEPLOY_TARGET=all pnpm run check` 通过。

Synced through 5b79a80b8a15d011a0061f665419a4bf665c2738（本地验收包含本次未提交的长条书签改动）。

## 2026-11-26 · 从漫画返回刚才打开的台词结果

手机 Chromium 在 73 条命中的样章里打开第 55 条后，原先重建搜索页只显示前 50 条。现在返回可再次看到第 55 条。在 123 条命中的浏览器回归中，先展开 100 条再进入漫画，后退恢复这 100 条，焦点回到第 55 条，按 Tab 可继续查看第 56 条。再次加载更多后，123 条气泡链接各出现一次。

同一地址在新标签页从首批开始。延迟整库响应后改搜「今晚」，只显示新查询的结果。本地按块检索也验证了返回定位和库版本失配时从首批开始，读取 SQLite 数据的 GET 请求均为 HTTP 206。延迟第二批期间手动滚动，结果补齐后仍保留读者的滚动位置。

`pnpm test` 共 832 项通过，0 失败，0 跳过。样本数据的 `pnpm run build` 生成 49 个静态文件，对同一产物运行 `DEPLOY_TARGET=all pnpm run check` 通过。

Synced through 3e68bcaccf4bd429cce611c77660998185cea83d（本地验收包含本次未提交的搜索结果恢复改动）。

## 2026-11-26 · 双页阅读保留选中页和台词

在本地样站搜「回港」并打开第二页的气泡，原先从双页切到单页会跳到第一页。现在手机 Chromium 在单页、双页和长条之间切换都能看到同一个 `#p2b0`。在双页收藏后，书架与首页续读均指向 `#p2`。

另用五页样章验证了手机从左往右和桌面从右往左阅读。指定第 4 页后，重新打开无页码的章节地址仍能看到第 4 页。翻到下一组是第 5 页，返回上一组则显示第 3、4 页。

`pnpm test` 共 836 项通过，0 失败，0 跳过。样本站的 `pnpm run build` 生成 49 个静态文件，对同一产物运行 `DEPLOY_TARGET=all pnpm run check` 通过。

Synced through 6cb49501913add4a5c43993453e337708bca385f（本地验收包含本次未提交的双页定位改动）。

## 2026-11-26 · 从长条漫画的图内位置续读

在手机 Chromium 里读到第 2 页距图顶 3100 像素处，原先点首页「继续阅读」会回到图顶。现在相同宽度下回到 3100 像素处，将视口从 390 改为 430 像素后回到距图顶 3465 像素处，两者都是图高的约 57%。直接打开 `#p2` 仍从页首开始。

浏览器回归覆盖了刷新、关闭后退缓存后返回原章节、另一标签阅读同章，以及首页、作品页和书架的续读入口。禁用 JavaScript 后，续读链接可通过原生锚点定位到第 2 页。

`pnpm test` 共 840 项通过，0 失败，0 跳过。样本站的 `pnpm run build` 生成 49 个静态文件，对同一产物运行 `DEPLOY_TARGET=all pnpm run check` 通过。

Synced through 9b7e688b133963a4c325bd848e0f4c804903ffa5（本地验收包含本次未提交的长条续读改动）。

## 2026-11-26 · 长条阅读途中原地查台词

在手机视口的长图样章读到第 2 页「回港」气泡时，原搜索按钮在视口上方约 6160 像素，回到按钮处打开搜索会把进度改为第 1 页。现在按钮随「跳页与书签」停在画面右下角，同样操作前后的滚动位置都是 6383 像素，气泡仍为 `#p2b0`。选择「今晚燈塔」的匹配结果后才到第 1 页。

窄屏、手机横屏和桌面 Chromium 均验证了关闭搜索后继续看原画面。回归测试还覆盖未保存的书签备注、关闭后的键盘焦点，以及切换单页后搜索按钮回到工具栏。尚未收录本话台词时，可以从同一按钮搜索全作。关闭全站搜索和文字层时，仍可原地收藏第 2 页。

`pnpm test` 共 841 项通过，0 失败，0 跳过。样本站的 `pnpm run build` 生成 49 个静态文件，对同一产物运行 `DEPLOY_TARGET=all pnpm run check` 通过。

Synced through eaa579f5517b7046f8e7f0aa6343faa7c65dece8（本地验收包含本次未提交的长条搜索改动）。

## 2026-11-26 · 浏览一话内的全部匹配台词

在本地样章里查「燈塔來信」共有 85 处匹配。原先列表最多显示前 40 处，从第 85 处气泡返回列表时，焦点会落在输入框。现在可以分三组查看第 1–40、41–80、81–85 条，翻组保留漫画位置，点「返回结果」会聚焦刚看过的台词。

手机竖屏、横屏和桌面 Chromium 都能直接选中末组台词。另核对了 40、41、80、81 处匹配的分组边界。键盘翻组后可以从该组首条按 Tab 继续浏览，从第 80 处逐处查看也能进入下一组。将窄窗口加宽，重新展开的列表会显示当前台词。

`pnpm test` 共 842 项通过，0 失败，0 跳过。样本站的 `pnpm run build` 生成 49 个静态文件，对同一产物运行 `DEPLOY_TARGET=all pnpm run check` 通过。

Synced through 42f4780d2ca9788e9c97c7bc275f3fca0f3fe240（本地验收包含本次未提交的话内搜索分组改动）。

## 2026-11-26 · 从首页直接开读或续读精选作品

此前在首页点《潮汐手记》的「开始阅读」会进入作品目录。现在第一次点就能看到《晚潮》的第一页，关闭 JavaScript 后也能直接开读。在另一标签翻到第二页，首页主按钮会变成「继续阅读：晚潮」，点开后回到第二页。长条高图的样章也验证了换宽度后回到图中停留处。

首页主按钮只跟随精选作品。即使全站最近三话都是其他作品，精选作品仍可从上次的位置接着读。

复测中还发现，刷新长图时，浏览器有时会在阅读器已经定位后滚回旧的像素坐标。长条模式现在由阅读器按图内位置恢复。回归场景让第二页首次加载失败，再刷新成功，验证重试提示消失后仍能回到图高约 57% 的位置。

本地 Chromium 另测了禁用存储、精选作品暂无章节和 320 像素宽屏幕上的长英文话名。改变刷新前的页面布局和资源加载顺序后，18 次复测均回到原来的图内位置。`pnpm test` 共 844 项通过，0 失败，0 跳过。样本站的 `pnpm run build` 生成 49 个静态文件，对同一产物运行 `DEPLOY_TARGET=all pnpm run check` 通过。

Synced through 85de9182d70185d061080f1a45ed1877d933fa71（本地验收包含本次未提交的首页阅读入口改动）。

## 2026-11-26 · 从本期目录找回阅读位置

在两话的本地样本卷中，读到《归航》第 2 页后，原本的目录仍只显示这话共 3 页。现在话名旁还会显示「读至第 2 页」，点话名或卷首的「继续阅读：归航」都能接着读。另一期有更新的阅读记录时，这里的续读入口仍指向本期。

本地 Chromium 验证了跨标签翻页与清空进度、旧键按当前目录匹配、长图回到图高约 57% 的位置，以及关闭 JavaScript 后按话名开读。在 320 像素宽的手机视口和禁用本地存储的桌面视口，打开期目录时均未请求作品索引、台词库或漫画图片。

`pnpm test` 共 845 项通过，0 失败，0 跳过。样本站的 `pnpm run build` 生成 50 个静态文件，对同一产物运行 `DEPLOY_TARGET=all pnpm run check` 通过。

Synced through c0c68dbaaf16416fe43024321433ad85c659d71a（本地验收包含本次未提交的本期目录改动）。

## 2026-11-26 · 从台词接着读长图后恢复原位

从「回港」点进第二页的气泡，再读到图高 65% 处。原先在手机视口刷新或后退，画面会跳回约 14% 处的台词。现在刷新能接着读，同一标签先后两次打开这句台词，浏览器后退、前进也能分别回到那两次停留的 65% 和 42% 处。重新打开原地址或在话内查找再次选中台词，仍会居中显示气泡。

在 320 和 1280 像素宽的 Chromium 视口验证了新标签打开原句、向上读回页首后刷新。重新选中同一句就刷新，以及新访问尚未显示气泡时立即刷新，也已纳入浏览器回归，连续三轮通过。

`pnpm test` 共 846 项通过，0 失败，0 跳过。样本站的 `pnpm run build` 生成 50 个静态文件，对同一产物运行 `DEPLOY_TARGET=all pnpm run check` 通过。

Synced through d342fe7ec5a947a6aaff1529a1bdd29f98d79406（本地验收包含本次未提交的长图台词续读改动）。
