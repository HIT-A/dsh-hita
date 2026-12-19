# dsh-hita

哈工大校园工作台，作为 [DeepSeek Harness](https://github.com/deepseek-ai) 的插件运行。
课表、考试、成绩、计划、目标、校园资讯在一个页面里，**同时开放给智能体读写**——
同一个 `state.json`，页面写、工具写、工具读，三方看到的是同一份数据。

- **今日**：时钟、第几周、今天的课与考试、今日计划（可直接打勾）、本周七天（课 + 考试）、目标进度、两周内考试倒计时、**空教室入口**（「查空教室 →」跳到更多功能）、**导入状态栏**（教务登录检测 + 导入 + 回退）
- **课表**：12 节 × 周一至周日，按周翻页，课程与考试同图（考试斜纹标注），点任意格子即改
- **考试**：待考 / 已考 / 日期未识别三段 + 倒计时；右侧成绩区给加权学分绩、学分分布与按学期的成绩表；下方新增「学分进度」：培养方案要求、学分类别与课组树
- **计划**：计划（按天或按周几、可带时间与优先级）与目标（周期、截止、关键结果自动折算进度）
- **今日哈工大**：今日哈工大公告公示 + 新闻快讯，新闻网学校要闻 / 综合新闻 / 媒体看工大 / 热点专题
- **更多功能**：卡片式入口，收低频工具；目前有**空教室查询**（日期 / 节次 / 校区 / 教学楼，结果显示来源与抓取时间、过期缓存横幅与重新登录；只读）与**教室使用状况**（按教室反查某天各节占用，补课程 / 教师 / 周次，按两节块给状态；只读）
- **智能体**：工作区与会话的二级页，点一条进对话，可新建会话

## 版本与兼容

| 项 | 值 |
|---|---|
| 插件版本 | **1.10.3** — 适配 DSH `0.3.0-rc.4`（2026-12-19） |
| 适配 DSH | **`0.2.1-rc.1` – `0.3.0-rc.4`**（`0.2.1-rc.1` – `0.2.2-rc.5` 的 10 个 rc 逐版本实测；`0.3.0-rc.1` 在 WSL 独立 profile 实测加载、工具、路由与客户端注入；`0.3.0-rc.4` 在 DSH Desktop 实测加载与工具调用） |
| 版本约束 | `package.json` → `engines.dsh = ">=0.2.1-rc.1 <0.4.0-0"`；客户端版本不满足时 `plugin_manager` 会直接拦下安装与激活 |
| 实测环境 | DSH Desktop（内置 `@deepseek-ai/dsh` `0.3.0-rc.4`）+ Windows 11；此前 `0.2.1-rc.1` – `0.2.2-rc.5` 在 Desktop `2.0.24-next`，`0.3.0-rc.1` 在 WSL（`dsh-superagent`）独立 prefix 与临时 `DSH_HOME` 下验证 |
| Node | ≥ 20（桌面端自带 24.x；`@deepseek-ai/dsh@0.3.0-rc.4` 自身声明 `^24.22.3 \|\| >=26.13.1`） |

`>=0.2.1-rc.1 <0.4.0-0` 覆盖 `0.2.1-rc.1` 起、到 `0.4.0` 之前的所有版本（含 `0.3.0-rc.4`），
但排除 `0.4.0-rc.1` 及以后的预发布 —— 上界写 `<0.4.0` 在 `includePrerelease` 下会误放行 `0.4.0-rc.1`，所以用 `<0.4.0-0`。
`0.2.1-rc.1` 之前的 alpha 不在支持范围。

插件版本走 semver：`major` 动数据结构或工具签名，`minor` 加功能，`patch` 修 bug。
每个版本的变更见 [CHANGELOG.md](CHANGELOG.md)。

## 版本更新检测（只读）

插件会拿本包 `package.json` 的 `version` 和 npm registry 上的 `dist-tags.latest` 比一下；
有更新时只在 HITA 面板里给一条不打断的细横幅，同时开一个只读的查询接口。

- **界面**：顶栏下出现「有新版本 1.2.0（当前 1.1.0）· 查看」，点开可看版本号、发布时间、
  Release 链接、兼容性与安装命令。可以关掉；同一版本不再提示，出现更新的版本才重新提示。
  不弹窗、不抢焦点、不打断输入。今日页「导入状态」下面另有一栏「版本」，显示当前安装版本，
  并提供「检查更新」按钮（跳过缓存主动检查）；有更新时可直接「查看」详情。
- **兼容性**：新版本的 `engines.dsh` 不满足当前 DSH 时，横幅与详情写明「需要 DSH x.y」，
  详情也不再给安装命令，不会把更新做成可点击的安装按钮。
- **只读边界**：不写 `state.json` 的业务数据、不写快照、不下载 tarball、不调用
  `plugin_manager`、不重启。安装始终由用户执行
  `plugin_manager install_bundle dsh-hita`，插件最多给这条命令提示。
- **会话接口**：`hita_update_check`（无参数）返回同一份结果；查询失败返回 `ok:false`
  与可读原因，不抛异常。工具描述里写明只读、不会触发安装。
- **页面接口**：`GET /api/hita/update-check`，`?force=1` 跳过缓存；只注册 GET，
  没有任何「执行更新」的写接口。
- **数据来源**：npm registry 公开元数据（`dist-tags.latest`、`time[latest]`、
  `versions[latest].engines.dsh`），只读公开数据，不上报本机信息；Release 链接按仓库标签
  生成，没有仓库信息时退到 npm 包页。
- **缓存与失败**：进程内缓存，成功结果 6 小时、失败结果 10 分钟，`force=1` 绕过；
  请求超时 5 秒；断网 / 5xx 时页面只显示「更新检查失败，稍后重试」，不影响今日页与侧栏，
  工具返回 `ok:false`。

验收想用假 registry 时，在启动宿主前设置 `HITA_UPDATE_REGISTRY=http://127.0.0.1:PORT`
（registry 根地址）即可；不设置就访问官方 registry。

## ⚠️ 实测范围：只有本部导入实测过

> **联网导入只在「本部（本科）」的真实教务上跑通过。**
>
> 本部研究生、深圳、威海三条链路是按同一套机制实现并写进代码的（各自的登录入口、
> 会话判据、数据接口、作息表都独立建模），但**没有在真实教务上实测**，只在本地假教务
> 与解析样例上验证过流程与解析。用这三条链路导入时，请把结果当作待验证：
> 可能出现拿不到数据、字段错位或课表对不上的情况。
>
> **空闲教室与教室使用状况也只实测本部本科**；本部研究生、深圳、威海会明确返回 `unsupported-campus`，
> 不会用空列表假装查到了。
>
> 本地直接手改课表、手动录考试与成绩、计划、目标、资讯这几块不受影响，四个校区都能用。

## 安装

作为 DSH 插件（bundle）安装：

```
plugin_manager  install_bundle  dsh-hita
```

本地开发用目录安装：

```
plugin_manager  install_bundle  /绝对路径/dsh-hita
```

从源码装：

```bash
git clone https://github.com/HIT-A/dsh-hita.git
cd dsh-hita
npm run check        # 自检，不需要联网
```

装完启用即可：插件的 Host 半边负责数据、HTTP 接口与 agent 工具，Client 半边是侧栏里的
`HITA` 面板。**改了 Host 半边（`index.js`、`lib/*.js`）必须重启宿主进程**；Client 半边
会跟着页面热替换。

## 导入

四种来源，都在「今日 → 导入状态」里：

| 方式 | 读什么 |
|---|---|
| 登录并导入（联网） | 拉起浏览器 → 你手动登录一次 → 插件取回会话，直接请求教务拿此刻的课程 / 考试 / 成绩 |
| 从日历文件导入 | 任意 `.ics`，按周次还原成课表 |
| 从课表文件导入 | `.xls` / `.xlsx` / `.csv` / `.txt`：课表网格，或「课程名称 / 星期 / 节次 / 周次」清单 |
| 回退 | 每次导入前自动存的快照，保留最近 8 份 |

**联网导入**不依赖任何外部程序：插件用独立临时 profile 拉起本机 Edge（或 Chrome），
你在官方登录页手动登录，插件通过 CDP 读回 Cookie 存进自己的 `session.json` 后立刻请求教务。
账号密码只经过学校自己的页面，插件全程碰不到、也不保存。校外要过 iVPN/aTrust/WebVPN 网关；
网关登出时会明确告诉你原因，而不是笼统的「导入失败」。

**本地课表文件**不需要登录，也不联网。导入对话框的「从课表文件导入」页签可以直接选文件，
也可以从下载 / 桌面 / 文档里点；页签里带四种格式的模板下载，照着填即可。xls 走内置 BIFF8
解析、xlsx 走内置 ZIP+XML 解析，插件仍然保持零依赖。

## 导出 .ics

课表页工具栏与今日页「导入状态」旁都有「导出 .ics」，把当前课表（课程 + 考试）导成
Google Calendar / Outlook / 手机日历都能读的日历文件。连续周次用
`RRULE:FREQ=WEEKLY;COUNT=n`，单双周用 `INTERVAL=2`，周次不连续时拆成多个事件；
考试带考场、类型与座位号。导出完全本地、不联网、不写状态；再导入回来，星期、节次与周次不变。

接口：`GET /api/hita/export.ics?timetable=<id>&include=course,exam`，
`timetable` 省略时用当前课表。页面按钮与接口导出的是同一份数据。

### 四个校区

导入对话框里**四个条目都列出来**（本部本科 / 本部研究生 / 深圳 / 威海），
每个校区有自己的登录入口与会话判据，点哪一行就走哪一条链路：

| 校区 | 入口 | 数据接口 | 会话判据 | 作息 | 实测 |
|---|---|---|---|---|---|
| 本部（本科） | iVPN 门户 → 统一身份认证 → 教务 `/loginCAS` | `/kbcx/queryGrkb` 等 HTML 表格 | `JSESSIONID` + `HIT` | 08:00 起，12 节 | ✅ 已实测 |
| 本部（研究生） | 同上，教务换成 `yjsgl` | 同上 | `sdp_user_token` + `JSESSIONID` | 同上 | ⚠️ 未实测 |
| 深圳 | aTrust 门户 → 统一身份认证 → `jw(-hitsz-edu-cn).hitsz.edu.cn` | JSON：`/component/queryXnxq`、`/xszykb/queryxszykbzong`、`/kscxtj/queryXsksByxh`、`/cjgl/grcjcx/*` | `SESSION`，或 `JSESSIONID` + `route` | 08:30 起，第 5 节 14:00 | ⚠️ 未实测 |
| 威海 | WebVPN（校外）/ 直连（校园网）→ `/loginCAS` | `/kbcx/queryGrkb`、`/kscx/queryKcForXs`、`/cjcx/queryQmcj` | 反代要 `wengine_vpn_ticket*` + `JSESSIONID`；直连只要 `JSESSIONID` | 08:00 起，第 3 节 10:05 | ⚠️ 未实测 |

校区差异集中在 `lib/campuses.js`（入口、域名、作息、能力开关），
请求底座在 `lib/http.js`，各校区的抓取在 `lib/registrar.js`（本部）、
`lib/registrar-shenzhen.js`、`lib/registrar-weihai.js`。补齐实测只需要按
`lib/campuses.js` 里的判据跑一遍，再把结论写回这张表。

**教务登录状态**有两档：开页面时给**本地判断**（看 `session.json` 在不在、存了多久），
点「联网确认」才真发一次请求问教务。页面会标出当前结论来自哪一档。

## 更多功能（低频工具入口）

顶栏的「更多功能」是一个卡片式入口页，用来收低频工具，避免往核心页签里塞东西。
目前有**空教室查询**与**教室使用状况**两张卡；卡片由 `client.js` 的 `MORE_FEATURES` 注册表驱动，
以后加功能只需要加一项（`id` / 标题 / 一句话说明 / 组件），页面壳不用改。

**空教室查询页**

- **参数**：日期（默认今天）、起始节 / 结束节（1-12）、校区（默认当前学期校区）、
  教学楼（下拉选项来自教务返回的教学楼列表；拉不到时允许手填，留空查全部）。
  查询只调用既有的 `GET /api/hita/empty-rooms?date=&begin=&end=&campus=&building=`，
  没有新增任何写接口。
- **结果**：按教学楼分组列出「教室 / 容量」；顶部显示 `timeRange`、条数与来源。
  `source:"cache"` 显示「缓存 · 抓取自 YYYY-MM-DD HH:mm」，`source:"live"` 显示
  「实时查询 · 抓取于 …」；容量 `null` 显示「—」，不猜。
- **状态**：未登录 / 会话过期且无缓存 → 引导登录（不显示空列表）；网络失败 →
  「连不上教务，请检查网络或 VPN」+ 重试；参数非法（如结束节小于起始节）→ 就地提示；
  查询成功但没有空教室 → 「这个时段没有空闲教室」，与失败区分。加载中按钮禁用并显示
  「查询中…」，全部教学楼可能要等约 10 秒。
- **过期缓存横幅**：`stale` / `sessionExpired` 时顶部显示
  「教务会话已过期 · 数据来自 YYYY-MM-DD」并给「重新登录」入口，复用现有导入登录流程。
- **只读边界**：页面只负责查询与展示，不写 `state.json`、不写快照、不改课表/考试/成绩、
  不触发导入；缓存仍由宿主维护（`empty-rooms-cache.json`），页面不直接读写该文件。
- **今日页**：只保留「查空教室 →」轻量入口，点击跳到本页；不再在今日页放第二套查询 UI。

## 培养方案、学习进度与选课（只读）

**教室使用状况页**

- **参数**：日期（默认今天）、起始节 / 结束节（默认 1-12，整天）、校区（默认当前学期校区）、
  教室（一个或多个，逗号分隔；`正心603` / `正心楼-正心603` / `正心 603` 三种写法都认）。
  只调用 `GET /api/hita/room-usage?date=&rooms=&begin=&end=&campus=`，没有写接口。
- **结果**：按教室分组逐块列出「第几节 / 时刻 / 状态」；占用格能补出
  `course` / `teacher` / `weeks`（来自本地课表），补不到就标「教务占用；本地课表里没有
  对应课程」（`source:"grid-only"`）；`unknown` 会说明「教务网格认不出，未当成空闲」。
  顶部显示日期 / 周次、教室数、来源与抓取时间；缓存命中与过期横幅与空教室一致。
- **状态**：未登录 / 会话过期且无缓存 → 引导登录；网络失败 → 重试；参数或教室名有误
  （如「游泳馆二楼泳道」没有房间号）→ 就地 / 服务端给出可读原因；非本部本科明确
  「只支持本部本科」并禁用查询。
- **只读边界**：只读查询，不写 `state.json`、不写快照、不改课表/考试/成绩、不触发导入；
  缓存仍由宿主维护（与空教室共用的 `empty-rooms-cache.json`）。

## 教室使用情况（只读，统一入口）

`hita_room_usage` 与 `GET /api/hita/room-usage` 是**统一入口**，两种模式：

- 带 `rooms` → `mode:"room-usage"`：空教室查询的反向，给定教室与日期，回答「这间教室这一天
  什么时候被占、被什么课占」；
- 不带 `rooms` → `mode:"free-rooms"`：按 `beginSection` / `endSection`（可选 `building`）查该时段
  的空闲教室，参数与返回和 `hita_empty_rooms` 完全一致。

`hita_empty_rooms` 与 `GET /api/hita/empty-rooms` 保留为**兼容别名**，委托同一份实现，返回里
多一个 `mode` 字段。数据源两者完全相同（`/kjscx/queryKjs` 的整周占用网格）：空闲教室是
「按星期 + 节次从网格里筛空格」，按教室反查是「按教室名定位教学楼，拿该楼整周网格后切出目标
教室那一行」。**同楼多间教室只发一次请求**；教室表默认 20 行/页，插件会按 `pageCount` 翻完
所有页并按教室名去重合并（见下文「空闲教室」）。

**HTTP**（只注册 GET）：

```
GET /api/hita/room-usage?date=2026-10-12&rooms=正心603,致知21&campus=benbu
GET /api/hita/room-usage?date=2026-10-12&rooms=正心603&begin=1&end=12&force=1
GET /api/hita/room-usage?date=2026-12-09&begin=1&end=2&building=正心楼&force=1
```

**agent 工具** `hita_room_usage`：`date`（必填，yyyy-mm-dd）、`rooms`（可选，一个或多个教室，
逗号分隔；不传就走空闲教室模式）、`beginSection` / `endSection`（可选，默认 1 / 12）、
`building`（可选，空闲教室模式用）、`campus`（可选，默认当前学期校区）、`force`（可选，默认
false）。工具描述写明只读、三态语义与缓存来源。

**返回**（工具与 HTTP 同一结构，节选）：

```jsonc
{
  "ok": true, "mode": "room-usage",
  "date": "2026-10-12", "weekday": 1, "week": 7, "campus": "benbu",
  "beginSection": 1, "endSection": 12, "timeRange": "08:00-22:15",
  "rooms": [{
    "name": "正心楼-正心603", "room": "正心603", "building": "正心楼",
    "slots": [
      { "section": 1, "timeRange": "08:00-09:45", "status": "occupied",
        "course": "等离子体物理", "teacher": "王莹", "weeks": [1, 2, 3, 4, 5, 6, 7, 8, 9],
        "source": "timetable" },
      { "section": 3, "timeRange": "10:00-11:45", "status": "free" },
      { "section": 5, "timeRange": "13:45-15:30", "status": "occupied", "source": "grid-only" },
      { "section": 7, "timeRange": "15:45-17:30", "status": "unknown" }
    ]
  }],
  "count": 1, "dataSource": "jwts",
  "source": "live", "cached": false, "stale": false, "sessionExpired": false,
  "fetchedAt": "2026-10-12T05:12:00.000Z", "checkedAt": "2026-10-12T05:12:00.000Z",
  "dataFrom": {
    "fetchedAt": "2026-10-12T05:12:00.000Z", "queryDate": "2026-10-12",
    "campus": "benbu", "sessionSavedAt": "2026-10-12T04:50:00.000Z"
  }
}
```

- `status` 只有 `occupied` / `free` / `unknown`。`unknown` 表示教务网格认不出或本次拿不到，
  **绝不当成空闲**；拿不到网格时返回 `ok:false` + `reason`（`no-cookie` /
  `session-expired` 等），同时把逐块状态标成 `unknown`，不返回空数组冒充全天空闲。
- 网格的粒度是教务的**两节连排块**（1-2 / 3-4 / … / 11-12）。`begin` / `end` 筛出与请求
  区间相交的块，但一个块内的两节不能拆开判断；`timeRange` 是这个块的真实起止时刻。
- 占用以教务网格为准；本地课表只负责补 `course` / `teacher` / `weeks`，补不到标
  `source:"grid-only"`，不编课程名。
- 教室名容错：`正心603` / `正心楼-正心603` / `正心 603` 解析到同一间；`游泳馆二楼泳道`
  这类不在空教室体系内的写法返回 `unknown-room`（HTTP 200 + 可读 `message`），`L712`
  找不到对应教学楼时返回 `unknown-building` 并带回可选楼名。
- `unknown-room` 的文案会写明**这栋楼的 N 页教室表已经全部读完**，不是分页没取到；
  分页没取到走的是 `incomplete` / `http-error` 并带 `page`，两者不会混为一谈。
- 缓存与空教室**共用同一份** `empty-rooms-cache.json` 与同一套 `source` / `stale` /
  `sessionExpired` / `dataFrom` / `notice` 语义；教室使用状况的缓存键带 `room-usage` 前缀，
  两者互不覆盖。TTL 60 秒；部分教学楼失败的结果不缓存，下一次重试。
- 只支持本部本科（`benbu`）；其它校区 `unsupported-campus`。

**未实测的部分**：当前环境保存的本部会话已过期（真实教务返回 `401` / `页面过期`），
没有用有效会话做线上成功比对。实现沿用空教室已核对的请求参数与
`BenbuClassroomParser` 的 42 格结构（7 天 × 6 个两节块）；`场地` 下拉是否能选单间
**未实测** —— 本实现不依赖它，始终取整楼网格后切行。上述成功路径用本地假教务覆盖，
真实会话失效时返回 `session-expired`、不会退化成空数组，这一点已用真实端点验证。
分页行为本身用一次新鲜会话在真实教务上单独核对过（`pageCount` 必填、`pageSize` 被服务端
照办、8 栋楼的 `pageCddm` 下拉与网格行名集合完全一致），但修好之后的整条链路没有在有效
会话下端到端跑过。

## 学分进度与培养方案（只读）

这一块按**校区**分两条链路，由 `lib/campuses.js` 的能力开关调度：

- **本部（本科）**：旧版 EAS HTML 页面，实现集中在 `lib/benbu-eas.js`
  （通用表格解析在 `lib/html-table.js`）。
- **深圳**：保留原有的 `lib/curriculum.js` / `lib/selection.js` JSON 链路，本次没有改动；
  没有真实账号重测，页面会按返回结果如实报错。
- 研究生 / 威海：明确 `unsupported-campus`，不会误用本部接口。

### 本部三个只读接口

| 接口 | 工具 | 教务数据源 | 说明 |
|---|---|---|---|
| `GET /api/hita/progress` | `hita_progress` | `GET /jdcx/queryXsjdcx` | 必修汇总、学分类别、模块完成情况 |
| `GET /api/hita/credit-requirements` | `hita_credit_requirements` | `POST /pyfa/queryPyfx` | 模块代码 / 名称 / 要求门数 / 要求学分 / 是否必修 / 课程类别 |
| `GET /api/hita/selection` | `hita_selection` | `/kbcx/queryXsxkXq` → `/xsxk/queryYxkc` → `/xsxk/queryXsxk` + `queryXsxkList` | 已选课程 + 一个类别的备选课程（学分 / 性质 / 教师 / 地点 / 时间） |

三个接口都：

- **只读**：只有查询请求；不写 `state.json` 业务字段、不写快照、不触发导入、
  不提交选课。只有网关轮换后的 Cookie 会回存 `session.json`。
- **返回 `fetchedAt`**：页面与工具都能标出数据时间。
- **失败分级**：`no-cookie` / `session-expired` / `gateway-login` / `network-error` /
  `parse-error`；会话失效返回 `session-expired`，不用空数组或 0 学分冒充。
- **一次失败就停**：网关对连续探测敏感，不重试、不并发轰炸。

毕业学分要求的三个参数（`bbh` / `yxdm` / `zydm`，即页面上的版本号 / 院系 / 专业）
必须确定。实现优先用调用方传入的值，其次用页面表单默认值；两者都没有时返回
`need-parameters` 和页面可选值（`options`），不会拿猜的院系专业去查一份别人的培养方案。

选课接口一次只查**一个类别**的备选课程（默认必修 `bx`），避免把 18 个选课页面
一次全打一遍；类别可用 `category` 换。已选课程优先走 `/kbcx/queryXsxkXq`（整学期汇总），
再用 `/xsxk/queryYxkc` 补上课时间。当前不在选课时间范围内时仍可查询，但会明确标出。

### 页面与旧接口

「考试」页签下方的「学分进度」卡片继续复用：

- `GET /api/hita/curriculum`（读上一次成功结果）
- `POST /api/hita/curriculum/refresh`（联网刷新一次，写入 `state.curriculum`）

本部刷新时读学习进度（`/jdcx`）并尽量补上毕业学分要求（`/pyfa`）；模块要求按名称
与学习进度里的完成情况合并，读不到的完成情况保持 `null`（页面显示「—」），不用 0 冒充。
卡片底部标出数据来源与抓取时间。

工具：`hita_curriculum`（`get` / `refresh` / `gaps`）、`hita_progress`、
`hita_credit_requirements`、`hita_selection`。`gaps` 只返回未修满的类别与模块，
按剩余学分降序，是选课建议的输入。

### 选课建议（只读）

`hita_advising` 结合已选课程、备选课程与培养方案缺口，按「补缺口 → 不冲突 →
地点可衔接 → 学分效率 → 余量」排序；与已有课程、已选课程或考试时间重叠的候选
**硬过滤**，理由里点名撞了哪门。`candidates` 只列候选，`conflicts` 只列冲突。
**不提交选课**：实现里没有任何提交 / 购物车写路径。

本部缺省读 `state.curriculum`；还没刷新过时实时读一次学习进度，让缺口排序仍可用。
深圳继续使用原有 `/Xsxk/` JSON 链路。

楼栋识别在 `lib/campus-map.js`：只录了楼名、没有坐标。同楼能判定「衔接无压力」，
不同楼与未知楼栋统一 `unknown`，不猜距离；跨校区明确提示预留往返时间。

### 实测边界（重要）

- 本部这组页面**没有可用教务会话，未在真实教务上跑通**。解析器按 issue #28 记录的
  2026-12-02 表头与样例行实现；自检里的 HTML 是**按这些表头构造的 fixture**，
  不是原始抓包。真实页面若有额外包装、改版或登录跳转，可能返回 `parse-error`。
- `/pyfa/queryPyfx` 的参数联动（版本号 / 院系 / 专业）与 `/xsxk/queryXsxkList`
  的完整请求参数名尚未抓到一手值：前者支持 `need-parameters` 让调用方选，
  后者按页面自己的 `<form action/method>` 提交；如果页面用 JS 而不是表单发查询，
  会返回可读的 warning，不会伪造空列表。
- 学习进度页的「必修汇总」被当作总学分要求展示；如果维护者确认教务另有「总学分」
  口径，应以教务页面为准调整。
## 空闲教室（只读）

教务的「空闲教室查询」也接进来了，只读：给定日期 + 节次区间（可选教学楼），
从本部旧版教务读回该时段没有课安排的教室。页面入口在「更多功能 → 空教室查询」，
今日页只保留一个「查空教室 →」轻量入口；两者与工具 / HTTP 共用同一份缓存和同一套来源语义。

**并发查楼**：一栋楼一次请求，教务单栋实测约 4.4 s。插件按 `BUILDING_CONCURRENCY`
（4）并发请求，8 栋楼分两波、约 9 s（原来逐栋串行是 36.9 s）；只看一栋时耗时不变。
结果先按教学楼顺序收集、最后统一排序，同一查询连续跑，`rooms` 顺序稳定。

**数据来源**：本部旧版教务 `/kjscx/queryJxlListBySjid`（教学楼列表）与
`/kjscx/queryKjs`（某学期某周的空教室表）。复用浏览器登录得到的 Cookie 与
`lib/http.js`，不另起登录；教务那张表是 7 天 × 6 个两节块，插件按日期换算出星期，
再用 `SECTION_TIMES` 把节次换成时刻。路径是 `/kjscx/`（教室查询），不是课表的 `/kbcx/`。

**教室表是分页的，必须翻完**：`queryKjs` 默认 **20 行/页**，一栋楼远不止 20 间（实测正心楼
158 间 = 8 页）。插件每次请求都带 `pageNo` / `pageSize` / `pageCount`（**`pageCount` 必填**，
缺它或传 `0` 服务端会回 0 行空表），首页用 `pageSize = 200`，响应里 `pageCount > 1` 就把
剩下的页翻完并按教室名去重合并。任何一页失败、某页返回 0 行、或与响应里 `pageCddm` 下拉的
教室名清单对不上，整栋楼判 `incomplete` 并放弃本次查询：`failedBuildings`（带 `page`）与
`warnings` 点名页码，**不写缓存**，绝不把「只读到第一页」当成完整答案。

**HTTP**（只注册 GET，没有 POST/PUT/DELETE 变体）：

```
GET /api/hita/empty-rooms?date=2026-12-01&begin=5&end=6&campus=benbu&building=正心楼
GET /api/hita/empty-rooms?date=2026-12-01&begin=5&end=6&campus=benbu&force=1
```

`force=1` 只绕过本地缓存、真实向教务请求一次，仍是只读查询。

**agent 工具** `hita_empty_rooms`：`date`（必填，yyyy-mm-dd）、`beginSection`（必填，1-12）、
`endSection`（可选，默认等于 beginSection）、`campus`（可选，默认当前学期校区）、
`building`（可选，教务里的教学楼全名；不传查全部教学楼）、`force`（可选，默认 false；
true 跳过本地缓存真实请求一次）。工具描述里写明只读、会话与缓存来源语义。

返回（工具与 HTTP 同一结构）：

```jsonc
{
  "ok": true,
  "date": "2026-12-01",
  "beginSection": 5,
  "endSection": 6,
  "timeRange": "13:45-15:30",
  "rooms": [{ "name": "正心楼-正心11", "building": "正心楼", "room": "正心11", "capacity": null }],
  "count": 1,
  "dataSource": "jwts",
  "source": "live",
  "cached": false,
  "stale": false,
  "sessionExpired": false,
  "fetchedAt": "2026-12-01T05:30:00.000Z",
  "checkedAt": "2026-12-01T05:30:00.000Z",
  "dataFrom": {
    "fetchedAt": "2026-12-01T05:30:00.000Z",
    "queryDate": "2026-12-01",
    "campus": "benbu",
    "sessionSavedAt": "2026-12-01T04:50:00.000Z"
  },
  "ageSeconds": 0
}
```

- `source` 必有，且只会是 `live`（本次真请求了教务）或 `cache`（来自内存或落盘缓存）；
  **`source` 缺省视为 bug**。
- `fetchedAt` / `checkedAt` 是数据抓取时间，缓存命中时不变；`dataFrom` 回答
  「这份数据是什么时候、基于哪一天的查询、哪个校区、哪份会话抓的」。
- 只要 `source:cache`，就带 `dataFrom.fetchedAt` 与可直接展示的 `notice`（日期精确到分钟）；
  `stale:true` 表示数据可能已过期，`sessionExpired:true` 表示本次是因为会话过期才回落。
  会话有效 + TTL 内命中缓存 → `source:"cache"`、`stale:false`。
- `cached` 与 `source` 同义（缓存命中为 true）；保留给旧调用方，判断来源请优先看 `source`。

**缓存**：

- 成功查询写入 `~/.dsh/<profile>/hita/empty-rooms-cache.json`（数据目录按
  `DSH_PROFILE_DIR` / `DSH_PROFILE` / `~/.dsh` 逐级解析，与 `state.json` 同一目录）。
  独立文件、临时文件 + rename 原子写，**不并进 `state.json`**。
- 单栋 / 指定教学楼 TTL 60 秒，全部教学楼 10 分钟；TTL 内命中直接应答，不再请求教务。
  重启进程后同样从落盘缓存命中（`scripts/check-empty-rooms.mjs` 有「清空内存后仍命中」断言）。
- 会话过期（`session-expired`）、网关登录失效（`gateway-login`）、网络不可用
  （`network-error`）、没有会话（`no-cookie`）时，**若有该参数的缓存就先用缓存应答**，
  `source:"cache"`、`stale:true`，并在 `notice` 说明回落原因；没有缓存仍返回原来的
  `ok:false` + `reason`，**绝不拿空列表冒充「没有空教室」**。
- `force:true` 强制回源：成功时 `source:"live"` 并刷新缓存时间；回源失败且是上述
  可回落原因时，`source` 改回 `"cache"`、`stale:true`，`notice` 写明「force 回源失败」。
- 只缓存全部教学楼都成功的完整结果；部分失败不缓存，下一次查询会重试失败的楼。
- 按 `fetchedAt` 保留最近 `CACHE_MAX_ENTRIES`（200）条；换学期查询时清掉旧学期条目。
- 缓存文件被截断 / 非法 JSON 时当无缓存处理，不抛异常；下一次成功查询会自愈覆盖。

**页面**：「更多功能 → 空教室查询」页在会话过期命中缓存时，顶部显示
「教务会话已过期 · 数据来自 YYYY-MM-DD」，并给「重新登录」入口；展示缓存结果时同样带
`dataFrom` 抓取日期（精确到分钟）与来源说明，与工具 / HTTP 口径一致。今日页只保留
「查空教室 →」入口，不再渲染第二套查询表单。

**单栋失败不整体失败**：并发查楼时，某一栋失败（HTTP 错误 / 页面认不出 / 会话失效）不会丢掉
其它楼的结果：成功的楼照常返回，`ok` 仍为 `true`，失败的楼写进 `failedBuildings`
（`building` / `reason` / `message`）与 `warnings`；只有**全部**教学楼都失败才整体 `ok:false`。

容量读不到就是 `null`，不猜；页面里认不出的时段状态会排除该教室并放进 `warnings`，
不会把可能占用的教室说成空闲。

**只读边界**：不写 `state.json`、不写快照、不改课表/考试/成绩、不触发导入、不触发登录；
空教室结果只写宿主维护的独立缓存文件（原子写、条数上限、损坏自愈），
这是实现细节，不属于会话的写权限。只有网关轮换后的会话 Cookie 会回存到 `session.json`，
与现有导入一致。

**错误要能分清**：参数非法（日期/节次/不认识的校区）返回 HTTP 400 与 `bad-request`；
没有会话是 `no-cookie`，会话失效是 `session-expired` / `gateway-login`，连不上是
`network-error`，页面认不出是 `parse-error`，学期信息缺失是 `term-unknown`，
不在当前学期是 `outside-term`，
教学楼找不到是 `unknown-building`。这些都不会返回空列表。其它校区明确
`unsupported-campus`。

## 工具

`hita_overview` · `hita_schedule` · `hita_empty_rooms` · `hita_exams` · `hita_plans` · `hita_goals` · `hita_courses` · `hita_news` · `hita_update_check` · `hita_curriculum` · `hita_progress` · `hita_credit_requirements` · `hita_selection` · `hita_advising`

均已注册在 agent 工具目录里，与页面共用同一份 `state.json` 与同一套周次/节次算法。
其中 `hita_empty_rooms`、`hita_room_usage`、`hita_progress`、`hita_credit_requirements`、
`hita_selection` 与 `hita_advising` 是只读联网查询。
`hita_courses` 的 `import` 动作就是上面那条联网导入链路，`campus` 参数取
`benbu`（本部本科）/ `benbu-grad`（本部研究生）/ `shenzhen` / `weihai`。

## 开发

```bash
# 改了 lib/css.js 之后重新注入样式（浏览器插件是单文件，不能 require 本地模块）
node scripts/build-client.mjs

# 自检
node scripts/check-client.mjs    # 槽位形状、词条对齐、纯函数、各页面能画出内容
node scripts/check-host.mjs      # 存储、周次、考试落节、成绩折算、工具文本、HTML 解析、xls/xlsx/csv/txt 导入、导入去重
node scripts/check-offline.mjs   # 只跑解析纯函数（无网络）
node scripts/check-empty-rooms.mjs  # 空闲教室：假教务端到端、并发与顺序、落盘缓存 / 会话过期回落 / 损坏自愈 / 条数上限
node scripts/check-room-usage.mjs   # 教室使用状况：教室名容错、同楼合并请求、课表叠加、共用缓存、三态与部分失败
node scripts/check-campuses.mjs  # 四个校区：注册表、解析器、以及本地假教务上的端到端导入
node scripts/check-update.mjs    # semver 比较与更新检查（假 registry，不联网）
node scripts/check-ics-export.mjs  # .ics 导出：RRULE / 单双周 / 拆分 / 转义 / 折行 / 导出再导入
node scripts/check-curriculum.mjs  # 培养方案：纯解析、假教务端到端、失败分级与缺口排序
node scripts/check-advising.mjs   # 选课建议：解析、冲突、楼栋 unknown、排序、假教务、只读边界
node scripts/check-benbu.mjs      # 本部三个只读接口：HTML 解析、假教务端到端、need-parameters、只读边界
```

`npm run check` 会把这些自检串起来跑。改了 Host 半边要重启宿主进程才生效，
实测有效的办法：`plugin_manager` 的 `set_bundle` 先 `enabled: false` 再 `enabled: true`，
会重新加载宿主模块。

## 数据

`~/.dsh/<profile>/hita/state.json`。原子替换 + 串行队列，页面与工具同时写不会写坏。

同目录下 `session.json` 存教务会话（Cookie），`snapshots/` 存导入快照。
插件不读、也不依赖 HITA 桌面版的任何文件，不保存任何账号密码。

设计细节（各校区链路、成绩折算、周次算法、地雷清单）见 [docs/DETAIL.md](docs/DETAIL.md)。

## 许可

MIT，见 [LICENSE](LICENSE)。

组织：[HIT-A](https://github.com/HIT-A) · 仓库：[HIT-A/dsh-hita](https://github.com/HIT-A/dsh-hita) · npm：[dsh-hita](https://www.npmjs.com/package/dsh-hita)
