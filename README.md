<h1 align="center">Billion10 · 基金评论档案</h1>

<p align="center">
  按基金回看讨论，跨基金检索原帖，核对每条记录的来源与归档状态。
</p>

<p align="center">
  <img alt="Node.js 24" src="https://img.shields.io/badge/Node.js-24-35774C?style=flat-square&amp;logo=nodedotjs&amp;logoColor=white">
  <img alt="React 19" src="https://img.shields.io/badge/React-19-25678D?style=flat-square&amp;logo=react&amp;logoColor=white">
  <img alt="SQLite FTS5" src="https://img.shields.io/badge/SQLite-FTS5-24567A?style=flat-square&amp;logo=sqlite&amp;logoColor=white">
  <img alt="Docker amd64 和 arm64" src="https://img.shields.io/badge/Docker-amd64%20%7C%20arm64-226DB3?style=flat-square&amp;logo=docker&amp;logoColor=white">
</p>

<p align="center">
  <a href="#快速开始">快速开始</a> ·
  <a href="#云端部署">云端部署</a> ·
  <a href="#数据口径">数据口径</a> ·
  <a href="#采集与补全">采集与补全</a> ·
  <a href="#开发与验证">开发与验证</a>
</p>

![基金列表按已采评论数排序，展示规模、近一年收益率、月均发帖和最近评论日期](docs/screenshots/funds.png)

Billion10 收录单一份额净资产**严格大于 10 亿元**的公募基金。基金档案与基金吧原帖保存在 SQLite 中，已有记录可离线检索。你可以直接打开一只基金，也可以从一个关键词查起。

<table>
  <tr>
    <th width="50%">跨基金检索</th>
    <th width="50%">单只基金详情</th>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <a href="docs/screenshots/search.png"><img src="docs/screenshots/search.png" alt="在全库评论中搜索定投"></a>
      <p>在「全库评论」输入<strong>定投</strong>，按时间或正文状态筛选，再查看帖子关联的基金。</p>
    </td>
    <td width="50%" valign="top">
      <a href="docs/screenshots/detail.png"><img src="docs/screenshots/detail.png" alt="展开单只基金的原帖和历史回复"></a>
      <p>搜索 <strong>110022</strong>，点击「已采评论」，展开标题即可阅读正文、查看历史回复并回到原帖。</p>
    </td>
  </tr>
</table>

<sub>点击截图可查看大图。截图来自本地运行实例，作者、标题和正文使用示例文本。统计值来自截图时的档案快照，实际覆盖范围以本机数据为准。</sub>

## 快速开始

本地开发建议使用 **Node.js 24** 和 npm，后端使用 Node.js 内置的 `node:sqlite`。以下命令适用于 macOS 和 Linux，从新克隆的仓库创建独立的试用副本，不推送数据库变更。

```bash
git clone --depth 1 https://github.com/Rainer-legend/billion10.git
cd billion10
npm ci
```

首次运行时，在仓库内生成仅供本机使用的 `admin` 随机密码。请保存终端显示的密码，账号文件只写入 bcrypt 哈希。

```bash
mkdir -p data/demo.local
node -e '
  const fs = require("node:fs")
  const password = require("node:crypto").randomBytes(18).toString("base64url")
  const hash = require("bcryptjs").hashSync(password, 12)
  fs.writeFileSync("data/demo.local/users", "admin " + hash + "\n", { flag: "wx", mode: 0o600 })
  fs.copyFileSync("data/fund-comments.sqlite", "data/demo.local/archive.sqlite", fs.constants.COPYFILE_EXCL)
  console.log("admin", password)
'
```

后续启动只需在项目根目录执行下方命令，然后打开 [本地登录页](http://127.0.0.1:7100/login)。Vite 页面和 API 共用一个端口。

```bash
export FUND_DB_PATH="$PWD/data/demo.local/archive.sqlite"
export FUND_USERS_FILE="$PWD/data/demo.local/users"
export FUND_DB_GIT_SYNC=0
npm run dev -- --host 127.0.0.1 --port 7100
```

<details>
<summary><strong>登录界面、账号权限与会话</strong></summary>

![空白登录表单与记住密码选项](docs/screenshots/login.png)

| 账号 | 可用操作 |
| --- | --- |
| `admin` | 浏览、检索、发起和停止采集任务 |
| 其他账号 | 只读访问同一份基金档案 |

未指定 `FUND_USERS_FILE` 时，本地服务读取 `server/initial-users`。自定义账号文件每行写一个用户名和 bcrypt 哈希，以空格分隔，必须包含 `admin`。账号文件应放在静态资源目录之外。

普通会话最长 12 小时，服务重启后需重新登录。个人设备可勾选「记住密码」，同一浏览器最多 30 天内免登录。持久登录凭证的摘要与业务库分开保存，退出、重设密码或移除账号后旧凭证失效。

</details>

## 云端部署

单台 Linux 服务器可用 Docker Compose 运行应用和 Caddy 网关。离线包包含 **amd64** 和 **arm64** 镜像，服务器无需另装 Node.js。

| 步骤 | 操作 |
| --- | --- |
| 1 · 打包 | 在已安装项目依赖、Docker 和 Buildx 的机器上运行 `npm run package:cloud` |
| 2 · 传输 | 将 `releases/billion10-cloud-linux-*.tar.gz` 和对应的 `.sha256` 文件上传到服务器，校验并解压 |
| 3 · 启动 | 进入 `billion10-cloud` 目录，运行 `bash deploy.sh`，按提示配置域名和管理员密码 |
| 4 · 验收 | 运行 `bash deploy.sh status`，再从外部浏览器打开 HTTPS 地址并登录 |

> [!IMPORTANT]
> 云端首次启动使用独立空数据卷，默认关闭数据库 Git 同步。部署包不含本地档案。标准域名部署需要可用的 80 和 443 端口。已有网关或需要迁移数据时，请先阅读[部署、账号与备份指南](deploy/cloud/README.md)。

<details>
<summary><strong>服务管理与备份命令</strong></summary>

在原解压目录运行，保留隐藏目录 `.billion10/` 和 Docker 数据卷。

```bash
bash deploy.sh status
bash deploy.sh logs
bash deploy.sh backup
bash deploy.sh user reader
```

备份命令会校验 SQLite 快照并保存到 `backups/`。账号和部署配置需另行保管。新增或重设只读账号时，脚本会交互式询问密码。

</details>

## 数据口径

| 指标 | 如何解读 |
| --- | --- |
| 基金规模 | 取天天基金 `ENDNAV` 原值，单位为元。按份额代码独立筛选，A、C 类分开统计。规模报告期取 `FEGMRQ`。 |
| 近一年收益率 | 取该份额截至净值日的近一年涨跌幅，随基金名单更新。缺失值显示为「—」。 |
| 已采评论 | 当前份额关联的主题帖数。同一主题若关联多只基金，在全库只存一份，各基金的计数不能直接相加。 |
| 月均发帖 | 已采主题数除以有发帖的月份数。排除社区规则帖、无日期记录和回复，不把空月计入分母。 |
| 正文与回复 | 正文需有详情采集时间、内容非空且通过验证页识别。回复仅保留历史存量，列表标注的回复数可能与已归档数量不同。 |

**核对覆盖情况**时，先看基金档案中的已采区间和列表断点，再查看「待补采」中的验证页、空正文与仅列表记录。源站删除、访问受限或尚未抓取的内容都可能造成缺口。

```bash
npm run audit:archive
npm run audit:archive -- --json
```

审计只读取 `FUND_DB_PATH` 指定的档案。可参阅[十只基金的核验记录](qa/stage1/核验结果.md)了解样本、证据和限制。

## 采集与补全

日常查阅已有档案无需配置评论数据源。管理员可通过「手动更新」选择任务，并在「采集记录」查看进度、增量和中断原因。

| 任务 | 行为 |
| --- | --- |
| 更新基金名单 · `funds` | 合并规模排行、[全市场代码表](https://fund.eastmoney.com/js/fundcode_search.js)和存量代码，按档案核验规模及报告期。近 7 天已核验的在线档案会跳过。 |
| 追加最新 · `latest` | 从第一页读取，遇到本地已有的基金与主题关联后停止。 |
| 续传历史 · `backfill` | 从 `crawl_checkpoints.next_page` 继续，按批保存进度。 |
| 补采原帖 · `repair` | 按主题编号去重，跳过已齐记录，保留列表断点。可选单只基金或全库，每批 1 至 500 条，默认 50 条。 |

评论任务只采集原帖。关闭「同时采集原帖正文」后只保存列表信息。社区内容仅代表作者观点，不构成投资建议。

> [!NOTE]
> 评论列表接口的 [robots.txt](https://gbapi.eastmoney.com/robots.txt) 禁止自动抓取。请优先使用已获授权的离线导出。只有平台授权明确覆盖相关接口与帖子内容时，才可在服务端设置 `FUND_GUBA_AUTHORIZED=1` 启用在线通道。请遵守数据源条款和适用法律。

<details>
<summary><strong>离线导出目录与 JSON 示例</strong></summary>

设置服务端变量 `FUND_SOURCE_DIR` 指向授权导出目录。文件为 UTF-8 JSON，按任务读取，缺文件不会改用网络。目录应位于网站静态资源以外。

- `funds.json` 使用[档案样例](qa/stage1/funds.json)的字段，金额以元计，日期使用 YYYY-MM-DD。只核验文件内代码。
- `lists/110022-1.json` 的结构为 `{"total":1,"items":[{"post_id":123,"post_title":"示例","post_publish_time":"2025-01-01 12:00:00","post_comment_count":1,"stockbar_code":"of110022"}]}`。页码从 1 开始，每页最多 30 个常规主题。最后提供同一总数、空 items 的终止页。
- `details/123.json` 的结构为 `{"postId":123,"title":"示例","content":"正文"}`。补采现有主题只需提供详情文件。

</details>

<details>
<summary><strong>命令行任务与只读预览</strong></summary>

补采直接复用已归档的原帖链接，按原帖编号去重，跳过正文已有的记录。起始日按原帖发布时间筛选，包含当天。`--preview` 只读列出缺口总数和本批编号，不请求源站或写入数据库。实际运行需配置授权数据源。只更新排行无法覆盖全部品类。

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

</details>

<details>
<summary><strong>分时采集、限流与恢复</strong></summary>

分时采集默认关闭。以下示例使用已有入选基金名单的**数据库副本**和本地授权导出目录。启用前请确认目标库与写入范围。服务运行期间按北京时间执行，关机或休眠错过的时段不补跑。

```bash
FUND_SOURCE_DIR=/path/to/authorized-export \
FUND_DB_PATH=/path/to/archive-copy.sqlite FUND_DB_GIT_SYNC=0 \
FUND_SCHEDULE='08:30=latest,12:30=repair,18:30=backfill,21:30=repair' \
FUND_SCHEDULE_FROM=2026-12-01 FUND_SCHEDULE_BATCH=10 \
npm run dev -- --host 127.0.0.1 --port 7100
```

- 手动任务默认请求间隔约 350 毫秒。分时任务每天可设 1 至 6 个时刻，至少包含一次 `repair`。只补已有列表可设 `FUND_SCHEDULE='09:00=repair,20:00=repair'`。可选 `FUND_SCHEDULE_FUND=110022` 限定一只入选基金。
- `latest` 按基金代码轮转，每只读取最新列表第 1 页。`backfill` 独立轮转，每只从断点读取 1 页，跳过已到末页的基金。两者仅更新列表信息、关联和断点。轮转一批无法保证全市场当日覆盖。
- `repair` 按主题编号去重，每条只取一次原帖详情。可选 `FUND_SCHEDULE_FROM` 只限制补正文时的原帖发布日期（含起始日），列表仍按源站分页归档。缺文件的记录排到未尝试项之后。
- 每批上限默认为 10 项，可设 1 至 30。每项是一个列表页或一篇原帖。定时在线请求串行执行，间隔默认 5 秒，`FUND_SCHEDULE_INTERVAL_MS` 可设 5000 至 60000 毫秒，需符合实际授权额度。每个时段最多 15 分钟内发起请求，不跟随重定向，不自动重试。同一数据库同时只运行一个任务，同一时段只领取一次。定时任务不触发 Git 推送。
- 管理员在“采集记录”查看时间、范围和任务结果。出现验证、401、403、429 会暂停后续时段。停止定时任务、异常中断或失败也会保持暂停。核实来源与权限并解决问题后，用 `FUND_SCHEDULE_RESUME_RUN` 指定提示的任务编号重启，等待下一个时段。该编号不能恢复后续新异常。移除 `FUND_SCHEDULE` 并重启可关闭计划。

</details>

## 开发与验证

| 路径 | 职责 |
| --- | --- |
| [src/App.tsx](src/App.tsx) · [src/components/](src/components/) | 基金列表、评论检索、详情抽屉和任务控制 |
| [server/index.mjs](server/index.mjs) · [server/auth.mjs](server/auth.mjs) | HTTP API、登录会话与权限校验 |
| [server/db.mjs](server/db.mjs) | SQLite 存储、FTS5 检索与数据质量统计 |
| [server/sync.mjs](server/sync.mjs) · [server/scheduler.mjs](server/scheduler.mjs) | 采集流程、断点和分时任务 |
| [deploy/cloud/](deploy/cloud/) | 容器、HTTPS 网关和备份脚本 |

```bash
npm test
npm run lint
npm run build
node --check server/index.mjs
node --check server/sync.mjs
```

构建后，使用 `npm run preview -- --host 127.0.0.1 --port 7100` 在本地预览生产版本。请先停止占用同一端口的开发服务，并沿用快速开始中的环境变量。

<details>
<summary><strong>数据库结构与 Git 同步</strong></summary>

默认数据库为 `data/fund-comments.sqlite`。SQLite 使用 WAL 模式和 FTS5 trigram 全文索引，短关键词回退到模糊匹配。近一年收益率缓存在独立的 `.returns.local` 文件中，新环境尚未更新行情时可能显示「—」。

| 数据表 | 内容 |
| --- | --- |
| `funds` | 基金档案，`eligible=1` 表示当前入选。跌出门槛后保留历史资料。 |
| `posts` · `fund_posts` | 去重后的主题与正文，以及基金和主题的多对多关联 |
| `replies` | 已有历史回复 |
| `crawl_checkpoints` | 各基金的分页断点 |
| `sync_runs` · `fetch_errors` | 任务状态、增量与异常 |

本地在线采集结束或刷新单条详情后，默认会通过 `VACUUM INTO` 导出一致性快照，并尝试将仓库内的数据库提交、推送到 `origin` 当前分支。快照包含已提交的 WAL 数据。二进制快照会增加 Git 历史体积。

**仅本机使用时请设置 `FUND_DB_GIT_SYNC=0`**。离线授权导入默认关闭推送，只有显式设置 `FUND_DB_GIT_SYNC=1` 才会启用。分时任务不触发 Git 推送。

</details>
