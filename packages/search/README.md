# @gallery/search

[返回「页间 · Pagehaven」项目说明](../../README.md)

页间 · Pagehaven 的浏览器端台词检索：sqlite-wasm 读取版本化检索库，零服务端。

- `loadGalleryDb`：优先使用 `config.db.release` 指定的构建版本，经 CDN 整份下载，按
  size / sha256 校验后在内存打开。`release: null` 表示此站点版本尚未构建检索库，
  不会改读生产 manifest；只有旧调用方完全没有 `release` 属性时，才读取当前 manifest。
  每个源的 manifest 都须通过 key / size / sha256 校验；不合法或下载失败时尝试备用源。
- 配置、发布计划与浏览器共用 core 的安全对象路径校验。`db.prefix` 须为以 `/` 结尾的
  ASCII 相对前缀，段内仅有字母、数字、下划线、连字符和点，无空段或独立点段；无效前缀
  在任何网络请求前拒绝。符合约束的非默认前缀同时支持固定版本和旧 manifest 加载方式。
- 整份下载受 `db.whole_download_max_bytes` 限制（缺省 30 MB）：先检查 manifest 尺寸，
  再检查响应头与实际流读取字节数。源多发字节时立即取消，不缓存完整的超额响应。
- `prepareQuery` / `queryLines`：查询与索引共用 `normalizeText`；归一化后至少 3 字走
  FTS5 trigram MATCH，恰好 2 字走 LIKE，不足 2 字拒绝。trigram 边界固定为 3，
  不受旧调用方传入的阈值影响。支持 `seriesId` 作品过滤、`offset` 分页、每批最多 50 条，
  返回 `hasMore`，结果链到 `/<series>/<issue>/<chapter>/#p<n>b<i>`。
- `mountSearch`：首次有效查询才加载 SQLite 运行时、OpenCC 繁简词典和库数据。作品筛选独立读取目录。`coverage` 提供总话数、已有台词稿话数和文本框数；
  没有作品时提示目录为空，有作品但无台词时提示尚未收录，两种情况都不下载数据库。
  默认整库路径会并行准备查询词典、数据库和 SQLite 运行时；数据库打开仍须先通过尺寸与摘要校验。
  开库运行时独立于建库模块，搜索产物无需带入模型校验代码。并行加载中的任一分支失败时，
  取消本次下载并关闭已打开或晚到的数据库，后续重试与其他使用者共享的 Wasm 初始化互不干扰。
  同时只执行一个查询，并保留一个最新待执行请求；连续改词会淘汰尚未执行的旧请求。
  首次资源就绪后也会再次核对请求身份，避免补跑加载期间已过期的 SQL。已经开始执行的查询不会被强行中断。
  结果提供作品筛选和「加载更多」，
  只在没有后续结果时显示确切数量。加载失败允许再次尝试；销毁时取消请求并释放数据库。
  在当前标签页打开气泡时，搜索页把已显示的条数和所选结果的位置记入当前浏览历史项。后退时若页面需要重建，会按原查询和库版本恢复列表，并将键盘焦点放回原链接。新打开的搜索链接从首批结果开始。

页面仍保留 `#search-form`、`#search-input`、`#search-status`、`#search-results`、
`#search-config` 这组必需 id，增加可选的 `#search-series`、`#search-more`、
`#search-coverage`。`config.coverage` 的形状为
`{ chapters: 总话数, withText: 有台词稿的话数, boxes: 文本框数 }`。

默认搜索在主线程按预算下载整库。启用 `features.range_search` 时，首次有效查询才启动 Worker，
由只读 SQLite VFS 按需读取并校验数据块。详见[检索与分块模块](../../repo-docs/modules/search-db-and-chunkfetch.md)。
