# 阅读器与书架模块

本模块基于 Astro 7.4.12 静态编译输出阅读站点（`@gallery/site`），覆盖外观令牌生成、无脚本渐进增强阅读器、按需目录分页、可选增强分页以及个人阅读数据备份迁移。

## 静态架构与外观系统

[Astro 配置](../../packages/site/astro.config.mjs) 锁定 `output: 'static'`、`trailingSlash: 'always'`、`inlineStylesheets: 'always'`，并启用官方 `astro/assets/services/noop` 图像服务以彻底去除 `sharp`/`libvips` 依赖。

- **语义配色与三态切换**：[外观变量生成器](../../packages/site/src/lib/site-appearance.js) 根据 `appearance.theme`（`paper`/`ocean`/`plum`，共享 Enterprise 品牌蓝 `#0c5cab`/`#0a4a8a`）与可选十六进制 `accent` 派生 `--bg-*`、`--surface`、`--accent-strong`（按 WCAG 相对亮度自动计算保证对比度 ≥ 4.5）、`--on-accent`、`--reader-bg: #09090b`、`--shadow: none` 与 `--font-heading`；[共享布局](../../packages/site/src/layouts/Base.astro) 内联注入 `<style id="site-color-palettes">`，并与 [配色状态](../../packages/site/src/lib/color-scheme.js) 及 [场景接线](../../packages/site/src/lib/day-night-control.js) 同步浅色/深色/跟随系统三态偏好。
- **随站打包字体与入场动效**：使用 `packages/site/public/fonts/` 中的本地 `IBM Plex Sans` WOFF2（零外部字体请求）；[动效模块](../../packages/site/src/lib/page-motion.js) 通过本地打包的 `animejs` 提供短入场，在 `prefers-reduced-motion` 下跳过。

## 每话单 HTML 阅读器与规模化优化

[章节阅读页](../../packages/site/src/pages/[series]/[issue]/[chapter]/index.astro) 严格遵守每话一个静态 HTML 的预算原则：
- **渐进增强与深链定位**：静态 DOM 完整包含全部页 `<img>` 与按 0–1 坐标叠加的 `.box` 台词框；无 JS 时纵向浏览与文本选中完全可用，页尾内联脚本同步接入阅读模式（单页 / 长条 / 双页、RTL/LTR、键盘翻页 `←`/`→`/空格、`f`/`t`/`Esc`），解析 `#p<n>` 与检索跳入的 `#p<n>b<i>` 高亮目标气泡框；
- **按需目录 100 话分页**：[章节目录模块](../../packages/site/src/lib/chapter-toc.js) 使页面静态 HTML 仅携带常量数量邻近章节，首次打开完整目录时才按需请求 `/index/<series>.json` 并以每组 **100 话** 渲染，支持按关键词过滤、组号直达跳转与跨标签页进度缓存；
- **单页与双页翻页（桌面沉浸视口、悬浮内容搜索与悬停选字复制）**。底栏按左中右三区组织：左侧提供单页／双页／长条切换与「适应屏幕／适应宽度」缩放，中间为始终常驻显示、按首末页边界自动切换禁用态的上一页／下一页步进按钮与页码输入，右侧收纳内容搜索悬浮窗开关（支持 `/` 快捷键，实时匹配本话内嵌台词并定位 `#p<n>b<i>` 气泡，同时提供一键跳转全作／全站 `/search/`）、书签弹出开关、台词文字层切换、目录抽屉、阅读设置与全屏；画布两侧（触屏窄屏置于画面下方）提供跟随 LTR／RTL 方向的左右翻页按钮。漫画图片禁用浏览器原生拖拽，识别区域默认完全透明不打扰画面，仅在鼠标悬停对应台词气泡时浮现选字框；直接拖选或点击气泡即可就近弹出可自由选词与一键复制的文字浮窗。在常规高度桌面指针视口（`@media (min-height: 500px) and (hover: hover) and (pointer: fine)`）下，单页与双页的「适应屏幕」默认进入全视口沉浸模式：漫画按 `100svh` 顶满浏览器视口高度并保持精确 `aspect-ratio`（确保台词文字层像素级对齐），单层顶栏与三段式底栏默认收起，鼠标移至上下边缘、点击画面中部或键盘焦点进入时平滑展开、移回画布后收起；搜索、书签、目录与设置面板均按需自右下角弹出且互斥，有相邻章节时顶部额外浮出紧凑的上下话胶囊；两侧翻页按钮半透明悬停于左右边缘。触屏设备、短屏横屏、长条模式或切换「适应宽度」时保持常规文档流。阅读器只对进入或离开当前视图的页更新 `current` 标记。单页翻到另一页涉及两页，双页翻到下一对涉及至多四页。重复定位同一跨页时无需更新标记。触屏读者可以单指向左或向右划动翻页。以纵向为主的拖动、双指缩放和放大后平移保留当前页与阅读进度。
  读到高图下半部再翻页时，标准阅读器会把新页的开头带回可见区域，页首状态与重试按钮位于吸顶导航下方。双页按上一组、下一组翻动。用台词链接、书签或页码定位到一组的第二页时，页码栏、书签和续读都会记住这一页。切换单页、双页或长条也会保留选中的页和气泡。
  从台词结果跳入或恢复阅读进度时，标准阅读器优先加载目标页。单页显示成功后才低优先级预读下一页，双页则等当前两张都成功后再预读下一对。长条模式沿用浏览器的原生懒加载。
- **话内台词查找**。长条阅读时，点右下角「跳页与书签」旁的「搜索」即可原地查找，键盘可按 `/`。输入至少两个有效字符，选中结果会跳到对应气泡，直接关闭则留在原来的画面。话内和全站使用相同的繁简、全半角、大小写与去标点规则，结果保留气泡原文。首次有效的本话查询才加载繁简词典，匹配只读取本章页面内的文字。超过 40 处时，结果分组显示。切换结果组保留漫画位置，逐处查看气泡时列表会跟到相应的一组。在窄屏或无悬停输入的设备上，选中台词后列表收为底部导航条。点「返回结果」，焦点会回到刚查看的台词。
- **长条模式的跳页与书签**。阅读途中展开右下角的「跳页与书签」，即可收藏眼前这一页或添加备注。收起面板继续滚动，再展开仍可把草稿保存到开始编辑的页。要跳页，输入页码后按回车或点「跳转」，阅读器会滚到目标页、更新 `#p<n>` 并保存续读进度。输入期间滚动会保留已填的目标页码，按 Esc 可取消跳页。
- 当前页按页顶位置二分查找。1,000 页的章节每帧最多读取 10 个页的位置。每次读取当下的布局，图片懒加载改变页高后仍能判页。
- 一张长图占好几屏时，在本机「继续阅读」能回到上次停留的画面。切到后台或离开章节时才记录图内位置，按图高比例换算到下次的显示宽度。首页、作品页、书架和章节目录共用这份进度。页码书签定位到页首，台词链接直接定位到气泡。跨设备导入 JSON 备份可恢复到页码。
- **多图源自动重试**：[图片加载模块](../../packages/site/src/lib/reader-images.js) 按 `images.hosts` 自动在失败时切换备用域名并支持单页手动重试，提示置于漫画框外不遮挡画面；
- **可选增强分页 (`@yui540/comimi`)**：[增强阅读器模块](../../packages/site/src/lib/enhanced-reader.js) 在 `features.comimi_reader: true` 时提供可选分页界面；当用户切换为长条阅读、勾选“显示文字”或访问 `#p<n>b<i>` 台词锚点时，自动暂停增强层并交还标准阅读器，书签状态继续共用 `gallery:favorites:<chapterKey>`。

## 书架、页码备注与 JSON 备份迁移

首页、作品页、书架和完整章节目录共用进度解析。只有记录 URL 与当前目录完全一致才可用于跳转。超出范围的正整数定位到末页；缺失或无效的页码在续读入口打开第一页，在完整目录中显示「暂无进度」。

首页精选作品的「开始阅读」直接打开第一话。读过这部作品后，首页主按钮和作品页都会显示最近读过的话名，点开即可续读。首页下方另列全站最近读过的三话，读了其他作品也能从主按钮找回精选作品的进度。其他标签翻页、页面重新可见或从后退缓存恢复时，入口会更新。清空这部作品的进度后，按钮恢复「开始阅读」。[继续阅读入口](../../packages/site/src/lib/continue-reading.js)

本期目录按本卷的章节链接匹配阅读记录。卷首按钮打开本期最近读过的一话，每个话名也能回到该话上次的页码或长图位置。读过的章节会显示「读至第 2 页」或「已到末页」。尚无进度、无法读取本机存储或关闭 JavaScript 时，读者仍可按目录顺序从第一话开读。

- **本地书架与阅读统计**：[书架页](../../packages/site/src/pages/library/index.astro) 与 [bookmarks.js](../../packages/site/src/lib/bookmarks.js) / [library.js](../../packages/site/src/lib/library.js) 管理想读/在读/已读状态、最近阅读（只展示当前目录仍存在的有效章节）、页码书签与单条最多 **200 字符** 的文字备注；页面固定输出 `noindex`。
- **备份导入导出契约**：[阅读备份模块](../../packages/site/src/lib/reading-backup.js) 导出并严格校验 `format: 'pagehaven-reading-backup'`（`version: 1`）JSON 文件，限制体积 ≤ **5 MiB**、总记录 ≤ **20,000** 条，逐一校验普通对象原型、精确字段列表、合法 ID 与分页/备注上限，绝不读写未登记键或可执行内容。

| 场景输入 | 阅读器 / 书架行为 |
| --- | --- |
| 禁用浏览器 JavaScript 打开任意章节 | 全部页图片与 `.box` 台词文本按纵向静态流完整可读 |
| 增强分页开启时点击检索结果 `/.../#p12b3` | `enhanced-reader.js` 主动退避提示并暂停，由标准阅读器精准滚动并高亮第 12 页第 3 框 |
| 导入 > 5 MiB、> 20,000 条或含多余字段的备份 JSON | `parseReadingBackup` 立即抛错拒绝，不污染浏览器 `localStorage` |

## 验证钩子

- 站点行为与交互回归：`packages/site/test/` 全套测试（[reader.test.js](../../packages/site/test/reader.test.js)、[chapter-toc.test.js](../../packages/site/test/chapter-toc.test.js)、[enhanced-reader.test.js](../../packages/site/test/enhanced-reader.test.js)、[reading-backup.test.js](../../packages/site/test/reading-backup.test.js)、[site-appearance.test.js](../../packages/site/test/site-appearance.test.js) 等）
- 构建产出整合测试：[site-build.test.mjs](../../scripts/test/site-build.test.mjs)

## 延伸阅读

- 搜索跳转来源与库绑定：[检索与分块模块](search-db-and-chunkfetch.md)
- 静态产出部署检查：[发布流水线与部署证明模块](release-pipeline-and-proofs.md)

证据状态：除特别标注外，本页基于当前源码已确认。
