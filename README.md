# 基金评论档案

基金评论档案可在本机或单台云服务器运行。基金规模和授权来源中的基金吧原帖保存到 SQLite，支持浏览、搜索、手动更新和分时采集。

## 云端部署

在已安装项目依赖、Docker 和 Buildx 的打包机上运行 `npm run package:cloud`。生成的 `releases/billion10-cloud-linux-*.tar.gz` 自带 Linux amd64、arm64 应用与网关镜像。新服务器解压后在 `billion10-cloud` 目录运行 `bash deploy.sh`，按提示选择域名并设置密码。详见[部署与备份说明](deploy/cloud/README.md)。

云端版使用独立数据卷，首次启动为空库，关闭数据库 Git 同步。下面的本地命令和默认数据库路径仅用于本地运行。

## 运行

要求 Node.js 22.13 或更高版本（使用内置 `node:sqlite`；当前开发验证环境为 Node.js 24）。

```bash
npm install
npm run dev -- --host 127.0.0.1 --port 7100
```

打开 `http://localhost:7100/`，使用 `admin` 和预设密码登录。开发命令同时启动 Vite 和本地 API，不需要另外启动后端。

本机账号使用 `server/initial-users` 的 bcrypt 哈希，可用 `FUND_USERS_FILE` 指向自有账号文件（每行一个用户名和 bcrypt 哈希，用空格分隔，必须包含 `admin`）。账号文件应放在静态目录外。只有管理员能发起和停止采集。默认登录有效期为 12 小时，服务重启后需重新登录。个人设备可勾选「记住密码」，同一浏览器最多 30 天内免登录，服务重启后仍然有效。应用只保存登录凭证的摘要，退出登录、重置密码或移除账号后凭证失效。登录页和仅返回就绪状态的健康检查无需登录。

生产模式：

```bash
npm run build
npm run preview -- --host 127.0.0.1 --port 7100
```

## 数据库

默认位置：`data/fund-comments.sqlite`。

- `funds` 保存核验过的份额档案，`eligible=1` 表示符合规模条件。跌出门槛后保留历史资料。
- `posts`：去重后的主题与正文。
- `fund_posts`：基金与主题的关联；跨基金发布的主题只保存一份正文。
- `replies` 保留历史回复，采集不再向该表写入。
- `crawl_checkpoints`：每只基金的历史分页断点。
- `sync_runs` / `fetch_errors`：任务进度、增量与错误。

可通过环境变量 `FUND_DB_PATH` 指定另一个数据库文件。SQLite 使用 WAL 模式，并使用 trigram FTS5 全文索引；短关键词自动退回模糊匹配。

原有在线采集任务结束（含手动停止、暂停、失败时已写入的数据）或单条评论详情刷新后，会自动通过 `VACUUM INTO` 导出一致性快照，只提交 `data/fund-comments.sqlite`（`-wal` / `-shm` 临时文件已忽略）并推送到 `origin` 当前分支；`-wal` 中的未落盘数据已包含在快照内。设置 `FUND_DB_GIT_SYNC=0` 可关闭该行为。离线导入和异常补采默认不推送，只有显式设置 `FUND_DB_GIT_SYNC=1` 才会启用。使用本地副本时请设为 `0`。

## 手动更新

界面右上角“手动更新”支持：

1. **追加最新**：从第一页开始，遇到已保存的基金—主题关联后停止。
2. **续传历史**：从 `crawl_checkpoints.next_page` 继续，按批运行，随时可停止。
3. **更新基金名单** 合并规模排行、[全市场代码表](https://fund.eastmoney.com/js/fundcode_search.js)和存量代码，再按档案中的原始规模与报告期核验。近 7 天已核验的在线档案会跳过。仅更新排行的模式无法覆盖全部品类。
4. **补采原帖** 通过主题编号去重，支持当前基金和全库，每批 1 到 500 条，默认 50 条。跳过已齐记录，不移动列表断点。

手动、命令行和定时任务均只采集原帖。列表中的回复数是原帖的统计字段。不会提取回复内容、访问回复分页或写入回复表。关闭“同时采集原帖正文”后，只保存标题和列表信息。

## 每天分时采集原帖

默认关闭。以下示例使用已有入选基金名单的**数据库副本**和本地授权导出目录。启用前请确认目标库与写入范围。服务运行期间按北京时间执行，关机或休眠错过的时段不补跑。

```bash
FUND_SOURCE_DIR=/path/to/authorized-export \
FUND_DB_PATH=/path/to/archive-copy.sqlite FUND_DB_GIT_SYNC=0 \
FUND_SCHEDULE='08:30=latest,12:30=repair,18:30=backfill,21:30=repair' \
FUND_SCHEDULE_FROM=2026-12-01 FUND_SCHEDULE_BATCH=10 \
npm run dev -- --host 127.0.0.1 --port 7100
```

- 每天可设 1 至 6 个时刻，至少包含一次 `repair`。只补已有列表可设 `FUND_SCHEDULE='09:00=repair,20:00=repair'`。可选 `FUND_SCHEDULE_FUND=110022` 限定一只入选基金。
- `latest` 按基金代码轮转，每只读取最新列表第 1 页。`backfill` 独立轮转，每只从断点读取 1 页，跳过已到末页的基金。两者仅更新列表信息、关联和断点。轮转一批无法保证全市场当日覆盖。
- `repair` 按主题编号去重，每条只取一次原帖详情。可选 `FUND_SCHEDULE_FROM` 只限制补正文时的原帖发布日期（含起始日），列表仍按源站分页归档。缺文件的记录排到未尝试项之后。
- 每批上限默认为 10 项，可设 1 至 30。每项是一个列表页或一篇原帖。定时在线请求串行执行，间隔默认 5 秒，`FUND_SCHEDULE_INTERVAL_MS` 可设 5000 至 60000 毫秒，需符合实际授权额度。每个时段最多 15 分钟内发起请求，不跟随重定向，不自动重试。同一数据库同时只运行一个任务，同一时段只领取一次。定时任务不触发 Git 推送。
- 管理员在“采集记录”查看时间、范围和任务结果。出现验证、401、403、429 会暂停后续时段。停止定时任务、异常中断或失败也会保持暂停。核实来源与权限并解决问题后，用 `FUND_SCHEDULE_RESUME_RUN` 指定提示的任务编号重启，等待下一个时段。该编号不能恢复后续新异常。移除 `FUND_SCHEDULE` 并重启可关闭计划。

## 数据质量与授权数据

运行 `npm run audit:archive` 可只读检查 `FUND_DB_PATH` 指定的数据库，支持附加 `-- --json`。未设路径时读取默认库。核验样本与限制见[十只基金核验记录](qa/stage1/核验结果.md)。

“正文非空”需要详情时间和非空正文，并排除验证页。待补采只统计验证页、仅列表和空正文。历史回复数与源站标记的差异只在审计中保留，不触发补采。异常列表、限流和身份验证会阻止错误推进。普通详情缺失可在补采任务中重试，任务状态为“部分完成”。

默认可查询存量、更新基金档案。评论列表接口的 [robots.txt](https://gbapi.eastmoney.com/robots.txt) 禁止自动抓取。仅在确有平台授权覆盖该接口及帖子内容、并符合授权范围时，才可由服务端配置 `FUND_GUBA_AUTHORIZED=1` 使用原在线通道。授权导出目录优先，无需联网。

设置服务端变量 `FUND_SOURCE_DIR` 指向授权导出目录。文件为 UTF-8 JSON，按任务读取，缺文件不会改用网络。目录应位于网站静态资源以外。

- `funds.json` 使用[档案样例](qa/stage1/funds.json)的字段，金额以元计，日期使用 YYYY-MM-DD。只核验文件内代码。
- `lists/110022-1.json` 的结构为 `{"total":1,"items":[{"post_id":123,"post_title":"示例","post_publish_time":"2025-01-01 12:00:00","post_comment_count":1,"stockbar_code":"of110022"}]}`。页码从 1 开始，每页最多 30 个常规主题。最后提供同一总数、空 items 的终止页。
- `details/123.json` 的结构为 `{"postId":123,"title":"示例","content":"正文"}`。补采现有主题只需提供详情文件。

## 命令行采集

补采直接复用已归档的原帖链接，按原帖编号去重，跳过正文已有的记录。起始日按原帖发布时间筛选，包含当天。`--preview` 只读列出缺口总数和本批编号，不请求源站或写入数据库。实际运行需配置授权数据源。

```bash
# 查看自 12 月 1 日起缺正文的原帖，本批最多 10 篇
npm run crawl -- --mode repair --from 2026-12-01 --max-posts 10 --preview

# 使用已配置的授权数据，补采当前基金至多 50 个异常主题
npm run crawl -- --mode repair --fund 110022 --max-posts 50

# 核验完整档案。在线首次可能需要数小时
npm run crawl -- --mode funds

# 仅更新规模排行，不补基金档案详情
npm run crawl -- --mode funds --profiles 0

# 给指定基金追加一页最新主题和原帖正文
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
- 手动任务默认请求间隔约 350 毫秒，定时任务默认间隔 5 秒。遇到 401/403/429 会停止或暂停，不绕过访问控制。
- 公开接口可能调整或失效。本项目面向个人本地研究，使用者需自行遵守源站条款、 robots 规则和适用法律。
- 社区内容仅代表作者观点，不构成投资建议。

## 验证

```bash
npm test
npm run lint
npm run build
node --check server/index.mjs
node --check server/sync.mjs
```

主要代码：`server/`（API、SQLite、采集器）、`src/App.tsx`（页面状态与布局）、`src/components/`（基金表格、右侧评论面板、评论正文、同步弹窗等）、`src/App.css`（报表风格样式）。
