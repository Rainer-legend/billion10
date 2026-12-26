# 基金评论档案

一个完全在本地运行的公开基金评论研究工具：从天天基金 / 东方财富基金吧的公开页面读取基金规模、主题、正文与回复，保存到 SQLite，并提供中文浏览、搜索和手动增量更新界面。

## 运行

要求 Node.js 22.13 或更高版本（使用内置 `node:sqlite`；当前开发验证环境为 Node.js 24）。

```bash
npm install
npm run dev -- --host 127.0.0.1 --port 7100
```

打开 `http://localhost:7100/`。开发命令同时启动 Vite 和本地 API，不需要另外启动后端。

生产模式：

```bash
npm run build
npm run preview -- --host 127.0.0.1 --port 7100
```

## 数据库

默认位置：`data/fund-comments.sqlite`。

- `funds`：最新规模严格大于 10 亿元的单一份额基金。
- `posts`：去重后的主题与正文。
- `fund_posts`：基金与主题的关联；跨基金发布的主题只保存一份正文。
- `replies`：已抓取的公开回复。
- `crawl_checkpoints`：每只基金的历史分页断点。
- `sync_runs` / `fetch_errors`：任务进度、增量与错误。

可通过环境变量 `FUND_DB_PATH` 指定另一个数据库文件。SQLite 使用 WAL 模式，并使用 trigram FTS5 全文索引；短关键词自动退回模糊匹配。

每次采集任务结束（含手动停止、暂停、失败时已写入的数据）或单条评论详情刷新后，会自动通过 `VACUUM INTO` 导出一致性快照，只提交 `data/fund-comments.sqlite`（`-wal` / `-shm` 临时文件已忽略）并推送到 `origin` 当前分支；`-wal` 中的未落盘数据已包含在快照内。设置 `FUND_DB_GIT_SYNC=0` 可关闭该行为。注意 SQLite 二进制每次提交都会让 Git 历史增长约一个库文件大小。

## 手动更新

界面右上角“手动更新”支持：

1. **追加最新**：从第一页开始，遇到已保存的基金—主题关联后停止。
2. **续传历史**：从 `crawl_checkpoints.next_page` 继续，按批运行，随时可停止。
3. **更新基金名单**：按规模正序、倒序分别读取并合并，规避单路排序的分页窗口上限。

默认同时抓取正文与回复。只采集标题和列表元数据时可关闭“同时抓取正文与回复”，之后可在单条详情中按需读取。

## 命令行采集

```bash
# 更新基金名单，不补基金档案详情
npm run crawl -- --mode funds --profiles 0

# 给指定基金追加一页最新主题、正文与回复
npm run crawl -- --mode latest --fund 110022 --pages 1

# 从断点继续回填五页历史
npm run crawl -- --mode backfill --fund 110022 --pages 5

# 只保存最新列表元数据
npm run crawl -- --mode latest --fund 110022 --pages 1 --no-details
```

命令行任务运行时，按 `Ctrl+C` 会等待当前请求结束并保存断点，不会立即破坏数据库。

## 口径与限制

- 规模采用天天基金返回的 `ENDNAV` 原值，单位为元；严格筛选 `> 1,000,000,000`。
- 规模报告期来自基金档案的 `FEGMRQ`，不使用净值日期冒充规模报告期。
- A/C 等份额代码分别归档，不合并。
- “源站列表总数”与“本地已采数量”分开显示。列表总数不等于已经全部入库。
- 源站不可见、删除、验证码、登录限制或接口未开放的历史内容不在覆盖承诺内。
- 默认请求间隔约 350 毫秒；遇到 401/403/429 会停止或暂停，不绕过访问控制。
- 公开接口可能调整或失效。本项目面向个人本地研究，使用者需自行遵守源站条款、 robots 规则和适用法律。
- 社区内容仅代表作者观点，不构成投资建议。

## 验证

```bash
npm run lint
npm run build
node --check server/index.mjs
node --check server/sync.mjs
```

主要代码：`server/`（API、SQLite、采集器）、`src/App.tsx`（页面状态与布局）、`src/components/`（基金表格、右侧评论面板、评论正文、同步弹窗等）、`src/App.css`（报表风格样式）。
