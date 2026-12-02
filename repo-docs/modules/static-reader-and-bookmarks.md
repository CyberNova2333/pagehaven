# 阅读器与书架模块

本模块基于 Astro 7.4.12 静态编译输出阅读站点（`@gallery/site`），覆盖外观令牌生成、无脚本渐进增强阅读器、按需目录分页、可选增强分页以及个人阅读数据备份迁移。

## 静态架构与外观系统

[Astro 配置](../../packages/site/astro.config.mjs) 锁定 `output: 'static'`、`trailingSlash: 'always'`、`inlineStylesheets: 'always'`，并启用官方 `astro/assets/services/noop` 图像服务以彻底去除 `sharp`/`libvips` 依赖。

- **语义配色与三态切换**：[外观变量生成器](../../packages/site/src/lib/site-appearance.js) 根据 `appearance.theme`（`paper`/`ocean`/`plum`，共享 Enterprise 品牌蓝 `#0c5cab`/`#0a4a8a`）与可选十六进制 `accent` 派生 `--bg-*`、`--surface`、`--accent-strong`（按 WCAG 相对亮度自动计算保证对比度 ≥ 4.5）、`--on-accent`、`--reader-bg: #09090b`、`--shadow: none` 与 `--font-heading`；[共享布局](../../packages/site/src/layouts/Base.astro) 内联注入 `<style id="site-color-palettes">`，并与 [配色状态](../../packages/site/src/lib/color-scheme.js) 及 [场景接线](../../packages/site/src/lib/day-night-control.js) 同步浅色/深色/跟随系统三态偏好。
- **随站打包字体与入场动效**：使用 `packages/site/public/fonts/` 中的本地 `IBM Plex Sans` WOFF2（零外部字体请求）；[动效模块](../../packages/site/src/lib/page-motion.js) 通过本地打包的 `animejs` 提供短入场，在 `prefers-reduced-motion` 下跳过。

## 每话单 HTML 阅读器与规模化优化

[章节阅读页](../../packages/site/src/pages/[series]/[issue]/[chapter]/index.astro) 严格遵守每话一个静态 HTML 的预算原则：
- **渐进增强与深链定位**：静态 DOM 完整包含全部页 `<img>` 与按 0–1 坐标叠加的 `.box` 台词框；无 JS 时纵向浏览与文本选中完全可用，页尾由 [构建期打包器](../../packages/site/build/reader-runtime.mjs) 将 [入口](../../packages/site/src/lib/reader/bootstrap.js) 的本地 ESM 依赖打包为单个经典内联脚本 `#reader-bootstrap`，在其他延迟脚本执行前同步接入阅读模式（单页 / 长条 / 双页、RTL/LTR、键盘翻页 `←`/`→`/空格、`f`/`t`/`Esc`），解析 `#p<n>` 与检索跳入的 `#p<n>b<i>` 高亮目标气泡框；
- **章节模板与样式边界**：[章节标题](../../packages/site/src/components/reader/ChapterHeader.astro)、[页尾导航](../../packages/site/src/components/reader/ChapterFooter.astro)、[工具栏](../../packages/site/src/components/reader/ReaderToolbar.astro)、[漫画页与文字层](../../packages/site/src/components/reader/ReaderPages.astro)、[设置](../../packages/site/src/components/reader/ReaderSettings.astro)、[搜索浮窗](../../packages/site/src/components/reader/ReaderFindPopover.astro)、[复制浮窗](../../packages/site/src/components/reader/ReaderCopyPopover.astro)、[长条工具](../../packages/site/src/components/reader/ReaderLongTools.astro) 仅在构建期渲染，不改变 DOM 层级、ID 或气泡永久编号；目录与书签沿用已有组件。[全局样式入口](../../packages/site/src/styles/reader/index.css) 按原级联顺序引入章节、工具栏、搜索、复制、控件、面板、漫画页、阅读模式、响应式、增强分页、沉浸规则，统一内联至章节 HTML，不新增 CSS 请求及逐节点作用域属性。真实样本构建验证开关组合与内联输出，Chromium 回归检查手机、平板、桌面布局及无脚本原生锚点。
- **核心运行时模块边界**：[运行时组合根](../../packages/site/src/lib/reader/runtime.js) 仅组装模块、同步挂载 `reader.galleryReader` 接口并接线事件；[统一控制器](../../packages/site/src/lib/reader/controller.js) 独占当前页和设置等阅读状态，协调导航、恢复、提交及生命周期。普通导航更新完成后才发布状态；订阅者同步导航会终止旧通知批次，不允许后续订阅者收到过期快照。长图恢复仍保留首帧可取消边界。[导航计算](../../packages/site/src/lib/reader/navigation.js) 区分精确页码与跨页起点、解析永久气泡深链并映射翻页方向；[长图几何](../../packages/site/src/lib/reader/long-layout.js) 接收当前布局输入，负责二分判页、偏移量和视口比例，不写入存储或更改历史。单测执行同一打包器输出，真实静态构建断言内联内容一致及体积预算（原始 56 KiB、gzip 14 KiB）；浏览器延迟模块请求验证同步桥接。
- **呈现与图片优先级**：[页面呈现](../../packages/site/src/lib/reader/presentation.js) 管理跨页 DOM 标记、页码和按钮、气泡高亮与几何读取；[图片优先级](../../packages/site/src/lib/reader/image-priority.js) 根据控制器给出的跨页范围调整当前及下一组图片的加载优先级，只有当前图成功才预读下一组，旧加载事件不影响新目标。两者不自行导航或写入阅读进度，图片错误切源仍由 `reader-images.js` 负责。增强分页缓存离开时若释放接管，返回后立即重建标准跨页，不等待增强组件重新加载；保留精确目标页和 URL。
- **输入及界面模块边界**：[阅读设置](../../packages/site/src/lib/reader/settings.js) 返回初始偏好、保存偏好并呈现控件，不保留第二份阅读状态；[输入事件](../../packages/site/src/lib/reader/input.js) 通过回调提交逻辑/物理翻页、跳页及界面命令，不直接写入阅读进度和 URL。[台词复制](../../packages/site/src/lib/reader/text-copy.js) 独占选区、气泡、复制版本号和反馈，拒绝过期异步结果或计时器覆盖新浮窗。[面板与 HUD](../../packages/site/src/lib/reader/overlays.js) 处理面板互斥、焦点、沉浸模式及其计时器，通过只读模式/缩放信息和增强状态更新界面。普通与增强分页的共享面板均由此模块处理 Escape，统一更新显隐、`aria-expanded` 和返回焦点；已处理的按键不再传给增强组件的窗口快捷键。复制与查找浮窗内的触摸不发出底层翻页命令，手势期间打开浮层也会取消这次翻页。阻挡画布手势的浮层状态与用于保持 HUD 的备注草稿状态分开：关闭书签浮窗后或手机行内编辑时，草稿及其目标页保留，仍可在画布上点击或横划阅读；编辑器内部的触摸继续由编辑器处理。恢复事务与进度提交时序由统一控制器统筹，调度和存储实现独立。
- **恢复事务与进度仓库**：[恢复事务](../../packages/site/src/lib/reader/restoration.js) 等待文档解析与动画帧，核对每次事务身份（包括订阅者同步发起新导航的边界）；首帧定位后交由统一控制器按实际几何提交，第二帧仅稳定或重新定位。新导航取消旧事务。[进度仓库](../../packages/site/src/lib/reader/progress.js) 是阅读器唯一进度写入入口：`commit()` 写入原有 `localStorage` 格式，按需更新 `sessionStorage` 与 `history.state` 中匹配访问身份的快照，成功后才去重，存储失败不阻断阅读。缓存离开时取消待执行任务、保留尚未定位的目标；真实 BFCache 返回时复用当前实例与本标签画面，必要时重新提交共享进度。HUD、复制反馈计时器和未完成手势也在离开时清理。
- **按需目录 100 话分页**：[章节目录模块](../../packages/site/src/lib/chapter-toc.js) 使页面静态 HTML 仅携带常量数量邻近章节，首次打开完整目录时才按需请求 `/index/<series>.json` 并以每组 **100 话** 渲染，支持按关键词过滤、组号直达跳转与跨标签页进度缓存；
- **单页与双页翻页（桌面和标准回退界面）**。底栏按左中右三区组织：左侧提供单页／双页／长条切换与「适应屏幕／适应宽度」缩放，中间为始终常驻显示、按首末页边界自动切换禁用态的上一页／下一页步进按钮与页码输入，右侧收纳内容搜索悬浮窗开关（支持 `/` 快捷键，实时匹配本话内嵌台词并定位 `#p<n>b<i>` 气泡，同时提供一键跳转全作／全站 `/search/`）、书签弹出开关、台词文字层切换、目录抽屉、阅读设置与全屏；画布两侧（触屏窄屏置于画面下方）提供跟随 LTR／RTL 方向的左右翻页按钮。漫画图片禁用浏览器原生拖拽，识别区域默认完全透明不打扰画面，仅在鼠标悬停对应台词气泡时浮现选字框；直接拖选或点击气泡即可就近弹出可自由选词与一键复制的文字浮窗。在常规高度桌面指针视口（`@media (min-height: 500px) and (hover: hover) and (pointer: fine)`）下，单页与双页的「适应屏幕」默认进入全视口沉浸模式：漫画按 `100svh` 顶满浏览器视口高度并保持精确 `aspect-ratio`（确保台词文字层像素级对齐），单层顶栏与三段式底栏默认收起，鼠标移至上下边缘、点击画面中部或键盘焦点进入时平滑展开、移回画布后收起；搜索、书签、目录与设置面板均按需自右下角弹出且互斥，有相邻章节时顶部额外浮出紧凑的上下话胶囊；两侧翻页按钮半透明悬停于左右边缘。触屏设备、短屏横屏、长条模式或切换「适应宽度」时保持常规文档流。阅读器只对进入或离开当前视图的页更新 `current` 标记。单页翻到另一页涉及两页，双页翻到下一对涉及至多四页。重复定位同一跨页时无需更新标记。触屏读者可以单指向左或向右划动翻页。以纵向为主的拖动、双指缩放和放大后平移保留当前页与阅读进度。
  读到高图下半部再翻页时，标准阅读器会把新页的开头带回可见区域，页首状态与重试按钮位于吸顶导航下方。双页按上一组、下一组翻动。用台词链接、书签或页码定位到一组的第二页时，页码栏、书签和续读都会记住这一页。切换单页、双页或长条也会保留选中的页和气泡。
  单页读到末页、双页读到最后一组时，可以在页码旁点「下一话」。页首和页尾的同名链接也会打开下一话第一页，包括跨期阅读。想回到之前看到的位置，可以从本期目录点话名续读。
  从台词结果跳入或恢复阅读进度时，标准阅读器优先加载目标页。单页显示成功后才低优先级预读下一页，双页则等当前两张都成功后再预读下一对。长条模式沿用浏览器的原生懒加载。
- **从画面分享台词**。手机先开启「选字」；点气泡后，「复制文字」可以复制整句或选中的几个字，「复制台词链接」会指向整句所在的气泡。链接由当前站点、章节路径和永久气泡编号组成。LabelPlus 重导入保留可确认的原气泡编号；已退役编号只定位对应漫画页，不会误高亮新台词。浏览器限制自动复制时，浮窗会选中内容供手动复制。
- **话内台词查找**。手机操作层使用底部「搜索」；标准回退界面的长条阅读点右下角「跳页与书签」旁的「搜索」即可原地查找，键盘可按 `/`。输入至少两个有效字符，选中结果会跳到对应气泡，直接关闭则留在原来的画面。话内和全站使用相同的繁简、全半角、大小写与去标点规则，结果保留气泡原文。首次有效的本话查询才加载繁简词典，匹配只读取本章页面内的文字。超过 40 处时，结果分组显示。切换结果组保留漫画位置，逐处查看气泡时列表会跟到相应的一组。在窄屏或无悬停输入的设备上，选中台词后列表收为底部导航条。点「返回结果」，焦点会回到刚查看的台词。
- **标准回退界面长条模式的跳页与书签**。阅读途中展开右下角的「跳页与书签」，即可收藏眼前这一页或添加备注。收起面板继续滚动，再展开仍可把草稿保存到开始编辑的页。要跳页，输入页码后按回车或点「跳转」，阅读器会滚到目标页、更新 `#p<n>` 并保存续读进度。输入期间滚动会保留已填的目标页码，按 Esc 可取消跳页。
- 当前页按页顶位置二分查找。1,000 页的章节每帧最多读取 10 个页的位置。每次读取当下的布局，图片懒加载改变页高后仍能判页。
- 一张长图占好几屏时，在本机「继续阅读」能回到上次停留的画面。切到后台或离开章节时，图内位置会写入本机续读记录，下次按图高比例换算到当前的显示宽度。首页、作品页、书架和章节目录共用这份进度。页码书签定位到页首，台词链接直接定位到气泡。换设备导入 JSON 备份后，点「继续阅读」仍可回到图内同一位置。若设备已有单页或双页偏好，续读按该偏好打开相应页。
  从台词链接打开长图，读到气泡已离开视口时，刷新会回到刚才的画面。多次打开同一句台词后，浏览器前进和后退各自恢复那次的停留处。分享同一个链接，收件人打开看到的是原气泡。
  后退到长图或首次定位长图气泡时，阅读器在目标画面出现的当帧按实际布局保存页码和图内位置，并同步标签页恢复记录。即使立刻回首页，「继续阅读」也能接上刚才那一格。
  连续阅读时旋转手机，导航栏下方仍是刚才那一格。若正在查看搜索命中的气泡，旋转后仍可看到它。阅读器在内存中记录当前图的位置，换宽后先对齐画面再判断页码。
- **多图源自动重试**：[图片加载模块](../../packages/site/src/lib/reader-images.js) 按 `images.hosts` 自动在失败时切换备用域名并支持单页手动重试，提示置于漫画框外不遮挡画面；
- **可选增强分页 (`@yui540/comimi`)**：[增强阅读器模块](../../packages/site/src/lib/enhanced-reader.js) 在 `features.comimi_reader: true` 时提供可选分页界面；当用户切换为长条阅读、勾选“显示文字”或访问 `#p<n>b<i>` 台词锚点时，自动暂停增强层并交还标准阅读器，书签状态继续共用 `gallery:favorites:<chapterKey>`。

## 手机操作层

`features.mobile_reader` 默认开启。宽度不超过 64rem 且主输入粗略或不能悬停时，[按需入口](../../packages/site/src/lib/reader/mobile-loader.js) 加载[手机控制层](../../packages/site/src/lib/reader/mobile-controls.js)与[触摸输入](../../packages/site/src/lib/reader/mobile-input.js)。[手机控件](../../packages/site/src/components/reader/ReaderMobileControls.astro) 和[样式](../../packages/site/src/styles/reader/mobile.css) 提供独立顶栏、底栏和共享面板，不复制阅读业务状态。桌面与禁用开关的设备使用标准界面，无脚本仍是完整静态章节。

手机和桌面共用按钮的底色、边框、圆角和明暗配色。手机顶栏分两行显示作品与期名、当前话名。浏览器默认字号为 16px 时，话名和面板标题约 18–20px，目录章名、设置选项、台词和书签备注为 16px，按钮和辅助信息为 13–14px。设置选中项与当前章节用半粗体标记，页码保留等宽数字。调大浏览器默认字号时，这些文字随之放大。搜索出现多处命中、面板一行放不下时，页码计数和切换按钮移到输入框下方。图标按钮至少 44px 高，底栏动作至少 52px 高。

轻点中央唤出菜单；分页侧边轻点、横划按方向翻页，双击只切换图内 2 倍缩放。放大后拖动图片，双指与原生浏览器缩放不产生翻页；长条保留原生滚动与浏览器缩放。手动惯性与程序轻点滚动分别处理。单次触摸、兼容 click、取消、多指、后台切换和浮层状态变化共享失效规则，防止一次输入落入两条路径。只有明确开启「选字」后文字层才接收触摸选择和复制。

页码拖动仅预览，松手后提交统一导航；取消或回到当前页保持精确气泡和图内位置。`preferredMode` 保留用户双页意图，`mode` 在小于 800px 的手机视口临时为单页。`setCompactLayout` 不写长期偏好、URL 或阅读进度；`updateLayout` 在延迟界面接管或退出时先采样实际长图几何，再同步变更布局并归位；尚未完成的恢复按原目标重排。长条处于浏览器原生放大时，界面交接延后至恢复原比例，缩放和平移继续由浏览器处理。切换前仍在视野里的高亮气泡会重新居中。若停在长图页首，切换后页框上沿仍对齐可见阅读区顶部，即使图片上方的失败提示变了高度也一样。若已读到图中途，则按图高恢复刚才那一格。已完成恢复后的布局交接在通知界面前同步保存新实际偏移与标签快照；相同页码和偏移由进度仓库去重，仍不增加重复阅读记录。

目录、搜索、书签与设置复用原组件。浮层拦截导航，关闭书签后草稿不再被当成遮罩；备注编辑器和输入法先处理自身按键，面板关闭后焦点回手机入口。离开页面关闭临时面板、取消未完成输入，缓存返回不留下隐藏的阻挡状态；草稿及其目标仍在原编辑器。增强分页接管后手机控制层退让，不改变 `setEnhancement` 的无递归通知契约。

持久回归由 [触摸单测](../../packages/site/test/reader-mobile-input.test.js)、[手机控件单测](../../packages/site/test/reader-mobile-controls.test.js)、[临时布局单测](../../packages/site/test/reader-mobile-layout.test.js)、[布局交接单测](../../packages/site/test/reader-mobile-reflow.test.js) 与 [真实触摸验收](../../scripts/test/mobile-reader.test.mjs) 覆盖；后者使用浏览器触摸输入和 CDP 多指序列，结合原 demo 的长图、无脚本及 BFCache 回归。

## 书架、页码备注与 JSON 备份迁移

在手机上浏览首页、作品详情、全站搜索和书架时，浏览器的默认字号决定了作品简介、台词、书签备注与输入框的大小。默认字号为 16px 时，这些文字也是 16px。作品名和可续读的话名用半粗体，台词原文用常规字重，出处、日期和条目数量用 13–14px。调大字号后，作品卡片、搜索条件和结果行会随可用宽度换行。特别长的书名在吸顶导航里缩略，在详情页标题中完整显示。[书库页面排版](../../packages/site/src/styles/browse-mobile.css)

在阅读器或书架编辑备注时，用 Esc 取消输入法候选词会保留草稿和焦点。结束选词后再按 Esc 才会退出编辑。话内查找也保留已输入的关键词，用回车确认候选词后仍可继续输入，下一次普通回车才执行查找跳转。

首页、作品页、书架和完整章节目录共用进度解析。只有记录 URL 与当前目录完全一致才可用于跳转。超出范围的正整数定位到末页；缺失或无效的页码在续读入口打开第一页，在完整目录中显示「暂无进度」。

首页精选作品的「开始阅读」直接打开第一话。读过这部作品后，首页主按钮和作品页都会显示最近读过的话名，点开即可续读。首页下方另列全站最近读过的三话，读了其他作品也能从主按钮找回精选作品的进度。其他标签翻页、页面重新可见或从后退缓存恢复时，入口会更新。清空这部作品的进度后，按钮恢复「开始阅读」。[继续阅读入口](../../packages/site/src/lib/continue-reading.js)

本期目录按本卷的章节链接匹配阅读记录。卷首按钮打开本期最近读过的一话，每个话名也能回到该话上次的页码或长图位置。读过的章节会显示「读至第 2 页」或「已到末页」。尚无进度、无法读取本机存储或关闭 JavaScript 时，读者仍可按目录顺序从第一话开读。

在书架按作品和备注查找页码书签。超过 50 条时，点「显示更多书签」会定位到新一批的第一条，可直接打开或按 Tab 编辑备注。点进漫画再后退，刚才打开的书签会回到眼前，之前展开的结果也会恢复。如果书签已移除或备注已不匹配，可以从原筛选条件继续查找。在新标签页直接打开书架仍显示全部作品。[书签列表](../../packages/site/src/lib/library-bookmarks.js)

- **本地书架与阅读统计**：[书架页](../../packages/site/src/pages/library/index.astro) 与 [bookmarks.js](../../packages/site/src/lib/bookmarks.js) / [library.js](../../packages/site/src/lib/library.js) 管理想读/在读/已读状态、最近阅读（只展示当前目录仍存在的有效章节）、页码书签与单条最多 **200 字符** 的文字备注；页面固定输出 `noindex`。
- **备份导入导出契约**：[阅读备份模块](../../packages/site/src/lib/reading-backup.js) 导出并严格校验 `format: 'pagehaven-reading-backup'`（普通进度用 v1，有图内位置用 v2）JSON 文件，限制体积 ≤ **5 MiB**、总记录 ≤ **20,000** 条，逐一校验普通对象原型、精确字段列表、合法 ID 与分页/备注上限，绝不读写未登记键或可执行内容。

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
