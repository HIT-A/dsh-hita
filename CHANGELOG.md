# Changelog

本项目的版本号遵循 [SemVer](https://semver.org/lang/zh-CN/)。
`major` 改数据结构或工具签名，`minor` 加功能，`patch` 修 bug。

## 1.10.3 — 2026-12-19

适配 DSH `0.3.0-rc.4`。

- `engines.dsh` 维持 `>=0.2.1-rc.1 <0.4.0-0`（已覆盖 `0.3.0-rc.4`），不需要再改范围。
- 在 DSH Desktop（内置 `@deepseek-ai/dsh` `0.3.0-rc.4`）上实测：插件已加载，`hita_update_check` 与
  `hita_overview` 工具正常返回数据；`plugin_manager` 中 `dsh-hita` bundle 为 `enabled: true`。
- 对照安装目录的升级指南：`0.3.0-rc.1` → `0.3.0-rc.4` 之间只有 Computer Use（内置化、开关默认、
  `computer-use` skill）与 Chat 预设工具范围的变更，没有涉及本插件用到的 Cordis 服务、工具定义、
  Web 路由或客户端槽位。`0.3.0-rc.3` 目录没有新增 guide 条目。
- `scripts/check-update.mjs` 增加 `0.3.0-rc.4` 落在现用范围的断言。
- 说明：此前在 WSL 独立 prefix 逐层验证的是 `0.3.0-rc.1`；`0.3.0-rc.4` 只做了 Desktop 实机加载
  与工具调用，未在 WSL 隔离环境重跑完整四层验证，也未在真实浏览器里做 UI 交互验收。

## 1.10.2 — 2026-12-14

放宽 DSH 适配范围到 `0.3.0-rc.1`。

- `engines.dsh` 由 `^0.2.1-rc.1` 改为 `>=0.2.1-rc.1 <0.4.0-0`。原来是 caret 区间，
  上界是 `<0.3.0`，把 `0.3.0-rc.1` 挡在门外：安装层报
  「Plugin dsh-hita@1.10.1 is incompatible with dsh 0.3.0-rc.1」，
  启动层跳过 profile bundle。
- 上界写 `<0.4.0-0` 而不是 `<0.4.0`：`includePrerelease: true` 时 `0.4.0-rc.1 < 0.4.0`，
  写 `<0.4.0` 会误放行 0.4 的预发布。`scripts/check-update.mjs` 把这条反例也固化成用例。
- 在 WSL（`dsh-superagent`，Node 22.20.0）用独立 prefix 装 `@deepseek-ai/dsh@0.3.0-rc.1`、
  临时 `DSH_HOME` 与 `link:` 插件复测：宿主半包加载、15 个工具注册、`/api/hita/*` 路由、
  `client.js` 构建与首页注入均通过；`npm run check` 全绿。
- **未验证**：0.3.0-rc.1 下真实浏览器 UI 交互、接真实模型的工具调用链、
  `--public-url` 子路径反代场景（`client.js` 里 `const API = '/api/hita'` 是绝对路径）。
- 说明：`@deepseek-ai/dsh@0.3.0-rc.1` 自身声明 `engines.node = "^24.22.3 || >=26.13.1"`，
  宿主侧升级时 Node 需一并升到 24+；插件自身仍是 `node >= 20`。

## 1.10.1 — 2026-12-09

修复空教室 / 教室使用状况只读了第一页教室表、把大教学楼整片漏掉的问题，并把两个查询合并成统一入口。

- **fix**：`fetchBuildingRooms` 现在读 `pageCount` 并把整栋楼的教室表翻完，按教室名去重合并
  （原来只取第一页，默认 20 行/页；正心楼 158 间会漏掉后面 7 页，`hita_room_usage` 还会把
  第 2 页的教室错报成「教务表里没有这间教室」）。请求带 `pageNo` / `pageSize` / `pageCount`
  —— 缺 `pageCount` 时服务端会回 0 行空表；首页用 `ROOM_PAGE_SIZE = 200`。
- 任何一页失败、某页返回 0 行、或与响应里 `pageCddm` 下拉的教室名清单对不上，整栋楼判
  `incomplete` 并放弃本次查询：结果带 `failedBuildings`（含 `page`）与 `warnings` 点名页码，
  **不写缓存**，不会把「只读到第一页」当成完整答案。每页最多重试 `ROOM_PAGE_ATTEMPTS = 2` 次，
  页数上限 `MAX_ROOM_PAGES = 60`。
- `CACHE_FILE_VERSION` 1 → 2：旧缓存里的条目可能是被截断的「假完整」结果，版本对不上整份作废。
- `hita_room_usage` 的 `unknown-room` 文案改为区分「这栋楼的 N 页教室表已全部读完，确实没有这间」
  与「分页没取到」（后者是 `incomplete` / `http-error` 并带 `page`）。
- `hita_room_usage` 与 `GET /api/hita/room-usage` 成为**统一入口**：带 `rooms` 走 `mode:"room-usage"`，
  不带 `rooms` 走 `mode:"free-rooms"`（同 `hita_empty_rooms` 的参数与返回）；`hita_empty_rooms` 与
  `GET /api/hita/empty-rooms` 保留为兼容别名，委托同一份实现。路由新增 `building` 透传。
- 自检：`check-empty-rooms`（31 项）与 `check-room-usage`（16 项）的假教务按 `pageNo` / `pageSize`
  真的分页，新增「>20 间翻满 2 页 / 第 2 页 500 不静默截断 / 旧缓存版本作废 / 第 2 页教室查得到」
  等用例；`check-host`（145 项）同步更新必填参数与缓存版本。

**已知限制**：分页行为本身用一次新鲜会话在真实教务上单独核对过（`pageCount` 必填、`pageSize`
被服务端照办、8 栋楼的 `pageCddm` 下拉与网格行名集合完全一致），但修好之后的整条链路
（工具 / HTTP / 页面）没有在有效会话下端到端跑过。

## 1.10.0 — 2026-12-04

本部三个只读接口（学习进度 / 毕业学分要求 / 学生选课）与按校区隔离的课程进度、选课建议。

- `lib/html-table.js`：旧版教务 HTML 表格 / 表单解析。按表头文字认列、展开 rowspan、
  按页面自己的 `<form action/method>` 提交；不做固定列下标假设。
- `lib/benbu-eas.js`：本部教务只读客户端。
  - 学习进度 `GET /jdcx/queryXsjdcx`：必修汇总、学分类别要求、模块完成情况，带 `fetchedAt`。
  - 毕业学分要求 `POST /pyfa/queryPyfx`：专业方向、模块要求（代码 / 名称 / 要求门数 /
    要求学分 / 是否必修 / 课程类别）、课程类别学分；参数 `bbh` / `yxdm` / `zydm` 缺失时
    返回 `need-parameters` + 页面可选值，不猜院系专业。
  - 学生选课：`/kbcx/queryXsxkXq` 取整学期已选，`/xsxk/queryYxkc` 补上课时间，
    `/xsxk/queryXsxk` 页面表单 → `/xsxk/queryXsxkList` 取一个类别的备选课程；时间解析支持
    「[1-17周]星期二第5,6节◇致知21」这类格式，0 学分课程与多教学班保留。
- 新只读接口（不写 `state.json` 业务字段、不写快照、不触发导入、不提交选课）：
  `GET /api/hita/progress`、`GET /api/hita/credit-requirements`、`GET /api/hita/selection`。
- 新工具：`hita_progress`、`hita_credit_requirements`、`hita_selection`；
  `hita_curriculum` / `hita_advising` 按 `campuses.js` 的能力开关分派：本部走新 HTML 链路，
  深圳保留原有 `curriculum.js` / `selection.js` JSON 链路，研究生 / 威海明确
  `unsupported-campus`。
- 「学分进度」卡片：本部刷新改为学习进度 + 毕业学分要求组装；模块完成情况未知时
  保留 `null`（页面显示「—」），底部标出数据来源与抓取时间。
- 新增 `HITA_BENBU_BASE` 覆盖点（离线自检 / 自建反代），与深圳、威海的覆盖约定一致。
- 自检 `scripts/check-benbu.mjs`（109 项）：表格 / 表单解析、时间与余量、三接口假教务端到端、
  `need-parameters`、失败分级、actions 层三个接口不写 state、培养方案组装、选课建议、只读边界。

**已知限制**：本环境没有可用本部教务会话，未在真实教务上跑通；fixture 是按 issue #28
记录的 2026-12-02 表头与样例行构造的，不是原始抓包。`/pyfa/queryPyfx` 的参数联动与
`/xsxk/queryXsxkList` 的完整表单参数仍待维护者用真实会话回填。

## 1.9.0 — 2026-12-03

新增只读的「教室使用状况」查询：按教室反查某一天的占用（issue #29）。

- 新工具 `hita_room_usage` 与 `GET /api/hita/room-usage`：`date` + `rooms`（一个或多个，
  逗号分隔，接受 `正心603` / `正心楼-正心603` / `正心 603` 三种写法），可选
  `beginSection` / `endSection`（默认 1-12）与 `force`。它不替代 `hita_empty_rooms`，
  两者共用解析与缓存，但参数、接口、页面各自独立。
- 直接复用 `/kjscx/queryKjs` 的整周占用网格：先按教室名定位教学楼，再切出目标教室那一行；
  **同楼多间教室只发一次请求**。状态只有 `occupied` / `free` / `unknown`，认不出的格子
  与拿不到网格的格子都标 `unknown`，绝不当成空闲；无会话且无缓存时如实返回
  `no-cookie` / `session-expired`，同时给出逐块 `unknown`，不用空数组冒充全天空闲。
- 占用格从本地课表补 `course` / `teacher` / `weeks`，补不到标 `source:"grid-only"`；
  占用本身以教务网格为准，本地课表不参与判定。多份课表里的同一条课按内容去重。
- 教室名容错与非标准教室：`游泳馆二楼泳道` 这类没有房间号的写法返回 `unknown-room`；
  `L712` 找不到对应教学楼时返回 `unknown-building` 并带回可选楼名，不抛异常。
- 缓存与空教室共用 `empty-rooms-cache.json` 与同一套 `source` / `stale` /
  `sessionExpired` / `dataFrom` / `notice` 语义（键带 `room-usage` 前缀，TTL 60 秒；
  部分教学楼失败不缓存）；缓存条目新增 `slots` 的深拷贝，调用方改结果不会污染缓存。
- 「更多功能」新增「教室使用状况」卡片与页面：日期 / 节次 / 校区 / 教室表单，
  逐块三态、课程 / 教师 / 周次、`grid-only` 与 `unknown` 说明、来源与过期缓存横幅、
  登录与重试入口；窄屏表单纵向排列。
- `scripts/check-room-usage.mjs`（13 项）：教室名三种写法、非标准教室、同楼合并请求、
  跨楼分组、课表叠加、begin/end 裁剪、共用缓存（TTL / 清内存后落盘命中 / force /
  无会话回落 / 会话过期回落）、无缓存失败、与空教室的交叉验证、部分失败与失败分级。
  宿主自检补 `hita_room_usage` 工具 / 路由 / 只读断言；client 自检补卡片、表单默认值、
  三态结果、缓存横幅与窄屏断言。`npm run check` 全绿。
- 说明：当前环境保存的本部会话已过期，**未用有效会话做真实教务成功路径比对**；
  请求参数与 42 格网格结构沿用空教室已核对的实现（上游 `BenbuClassroomParser`），
  `场地` 下拉是否能选单间未实测（本实现不依赖）。占用粒度是教务的两节连排块。

## 1.8.0 — 2026-12-01

新增只读的选课建议（issue #22 第三块）。

- `lib/selection.js`：选课模块查询客户端与解析器（当前选课学期、已选课程、运行时选课池、
  候选课程分页）。时间从 `pkjgmx` / `sksjList` 解析成「星期 + 节次 + 周次」，支持单双周与位图。
- `lib/advising.js`：纯函数的冲突检测与建议排序。冲突 = 同一天、节次相交、周次相交；
  已选课程与考试也计入占用时段。建议按「补缺口 → 不冲突 → 地点可衔接 → 学分效率 → 余量」排序，
  冲突候选硬过滤并点名撞了哪门；余量过低标「可能选不上」。
- `lib/campus-map.js`：本部主要教学楼映射。**坐标留空**：同楼判定「衔接无压力」，
  不同楼 / 未知楼栋一律 `unknown`，跨校区明确标出；不用 0 或猜距离。
- 新工具 `hita_advising`：`candidates` / `suggest` / `conflicts`；带 `semester` 与
  `filters`（学院 / 性质 / 关键字 / 学分 / 校区）。**不提交选课**，没有任何写接口。
- 失败分级：`no-cookie` / `session-expired` / `gateway-login` / `network-error` /
  `parse-error` / `bad-request`；拿不到候选不会用空列表冒充「没有冲突」。
- `scripts/check-advising.mjs`（93 项）：时间解析、楼栋 unknown、冲突（含周次不相交与考试）、
  排序与硬过滤、假教务端到端、Cookie 回存、全程无 `addGouwuche`。
- 说明：选课接口同样**未在真实教务实测**；上游参考实现把它标为深圳 Web 教务，
  本部校区归属需维护者确认。`/zxjh/queryZxkc` 是旧版 HTML 执行计划，未混入本实现。

## 1.7.0 — 2026-12-01

新增培养方案与学分进度（只读，issue #22 第一部分）。

- `lib/curriculum.js`：学分查询的一组接口客户端与纯解析器（学籍、学籍标识、当前学期、
  培养方案 id、汇总、学分类别、嵌套课组、课组课程）。解析字段兼容大小写与 `content`
  包装；不认识的响应返回 `parse-error`，不返回空对象。
- `state.json` 新增 `curriculum`（`SCHEMA_VERSION` 3 → 4）：只存上一次成功读取；
  失败保留旧结果。汇总缺失时总学分为 `null`（页面「—」），不冒充 0。
- `GET /api/hita/curriculum`、`POST /api/hita/curriculum/refresh`；
  刷新只读，不写快照，只有网关轮换的 Cookie 回存 `session.json`。
- 新工具 `hita_curriculum`：`get` / `refresh` / `gaps`；`gaps` 按剩余学分降序返回
  未修满的类别与课组，供选课建议使用。
- 「考试」页签下方新增「学分进度」：总学分、类别进度条、课组树（未修满高亮）、
  数据时间与刷新失败原因。
- 失败分级：`no-cookie` / `session-expired` / `gateway-login` / `network-error` /
  `parse-error`，研究生明确 `unsupported-student-type`。
- `scripts/check-curriculum.mjs` 覆盖纯解析、缺口排序、状态规范化，以及本地假教务上的
  请求顺序 / 请求体 / 失败分级 / Cookie 回存。
- 说明：**没有真实教务会话可用，本功能尚未在线上实测**；上游参考实现把这组接口标注为
  深圳 Web 教务，校区归属（本部 / 深圳）需维护者确认后再验收。

## 1.6.0 — 2026-12-01

新增 .ics 导出：把当前课表导出给 Google Calendar / Outlook / 手机日历（issue #22 第一部分）。

- `lib/ics.js` 新增零依赖的 `buildIcs(state, options)` 与 `icsFilename(state, options)`。
  课程按 `DTSTART` + `RRULE:FREQ=WEEKLY;COUNT=n` 输出；单双周用 `INTERVAL=2`；
  周次不连续拆成多个 VEVENT。考试输出单次 VEVENT，`LOCATION` 用考场，
  `DESCRIPTION` 放考试类型与座位号。`UID` 用 `course.id` / `exam.id`（多段时带段号），
  重复导出与重复导入都稳定。
- RFC 5545 文本处理：转义 `,` `;` `\` 与换行，按 UTF-8 75 字节折行，CRLF 换行，
  文件名为 ASCII 安全的 `hita-<学期>.ics`。
- 导入侧支持 `RRULE:FREQ=WEEKLY` 的 `COUNT` / `UNTIL` / `INTERVAL` / `EXDATE` 展开，
  「导出 → 再导入」的课程数、星期、节次、周次不变；考试类型与座位号也能往返。
- 新增只读接口 `GET /api/hita/export.ics?timetable=<id>&include=course,exam`，
  `content-type: text/calendar; charset=utf-8`，不写状态、不触发导入。
- 课表页工具栏与今日页「导入状态」旁新增「导出 .ics」。
- 自检 `scripts/check-ics-export.mjs`：RRULE / 单双周 / 不连续拆分 / 特殊字符转义 /
  折行 / CRLF / UID 稳定性 / include 与 timetable 筛选 / 导出再导入往返。
- 说明：真实日历客户端（Google Calendar / Outlook / 手机自带日历）的导入仍待人工验收；
  自检只覆盖生成的文本与本仓库解析器。

## 1.5.0 — 2026-12-01

新增「更多功能」页签，并把空教室查询做成页面功能（issue #20）。

- 顶栏在「今日哈工大」与「智能体」之间新增「更多功能」页签，中英文案齐全；
  原有六个页签的内容与顺序不动。
- 页面采用卡片式入口：标题 + 一句话说明 + 进入。第一张卡是「空教室查询」；
  功能由 `MORE_FEATURES` 注册表驱动，以后加功能只加一项（标题 / 说明 / 组件），
  页面壳不写死任何具体功能。
- 空教室查询页：日期（默认今天）、起始节 / 结束节、校区（默认当前学期校区，
  非本部本科时明确提示不支持并禁用查询）、教学楼（下拉选项来自教务教学楼列表，
  拉不到时允许手填，留空查全部）。
- 结果按教学楼分组，显示 `timeRange`、条数与来源；容量为 `null` 时显示「—」，不编造。
  `source:"cache"` 显示「缓存 · 抓取自 YYYY-MM-DD HH:mm」，`source:"live"` 显示
  「实时查询 · 抓取于 …」；`stale` / `sessionExpired` 时页面顶部出现
  「教务会话已过期 · 数据来自 YYYY-MM-DD」横幅与「重新登录」入口（复用现有导入登录流程）。
- 未登录 / 会话过期且无缓存、网络失败、参数非法、查询成功但没有空教室四种状态分开，
  各有可读文案，都不显示误导性的空列表；加载中按钮禁用并显示「查询中…」，
  全部教学楼查询另有「可能要 10 秒」提示。
- 响应式：≤420px 时表单纵向排列、结果单列、顶栏页签换行，页面不横向溢出。
- 今日页只保留「查空教室 →」轻量入口，跳到更多功能；完整查询逻辑只有一份，
  今日页不再渲染第二个查询表单。
- 只读边界：页面只调用既有的 `GET /api/hita/empty-rooms`，不写 `state.json`、不写快照、
  不改课表/考试/成绩、不触发导入；缓存仍由宿主维护，页面不直接读写缓存文件。
- `scripts/check-client.mjs` 新增页面渲染用例：页签顺序、卡片注册、表单默认值
  （今天 / 5-6 节 / 当前学期校区）、四种状态文案、`cache` / `live` 来源标注、
  过期缓存横幅与「重新登录」、教学楼选项与手填回退、窄屏 CSS；README 与
  `docs/DETAIL.md` 补更多功能页的定位、参数、状态与只读边界。
- 版本 1.5.0。

## 1.4.0 — 2026-12-01

空闲教室补齐落盘缓存、会话过期可用与数据来源日期标注（issue #18），
并包含上一轮并发查楼 / `cached` / `force` 语义（issue #15）。

**性能：空闲教室并发查楼，并补 `cached` / `force` 语义（issue #15）**

- 8 栋教学楼按 `BUILDING_CONCURRENCY`（4）并发查询，不再逐栋串行；单栋仍约 4.4 s，
  全部教学楼从实测 36.9 s 降到约 9 s。结果先按教学楼顺序收集、最后统一排序，
  同一查询连续跑 `rooms` 顺序稳定。
- 单栋失败不再拖垮整次查询：成功的楼照常返回，失败楼进 `warnings` 与
  `failedBuildings`；只有全部教学楼失败才 `ok:false`。部分失败结果不缓存，
  下一次查询会重试失败的楼。
- 成功响应新增 `cached` / `checkedAt`；`fetchedAt` 保留兼容。全部教学楼缓存 10 分钟，
  单栋 / 指定教学楼 60 秒。
- `fetchEmptyRooms({ force: true })` 跳过缓存；HTTP 对应
  `GET /api/hita/empty-rooms?...&force=1`；工具 `hita_empty_rooms` 新增可选 `force`
  参数（默认 false）。仍是只读查询，不写状态。

**新增：空闲教室落盘缓存与会话过期可用（issue #18）**

- 成功结果写 `empty-rooms-cache.json`（与 `state.json` 同一数据目录，独立文件、原子写、
  不并进 `state.json`）；按 `fetchedAt` 保留最近 200 条，换学期清理旧学期条目。
- 缓存文件损坏（截断 / 非法 JSON / 单条结构不合法）按无缓存处理，不抛异常；
  下一次成功查询自愈覆盖。
- 成功响应新增 `source`（只会是 `live` / `cache`，缺省视为 bug）、`stale`、
  `sessionExpired`、`dataFrom: { fetchedAt, queryDate, campus, sessionSavedAt }`、
  `ageSeconds` 与可直接展示的 `notice`（日期精确到分钟）。只要来自缓存就必须标日期。
- 会话过期 / 网关登录失效 / 网络不可用 / 没有会话时，先回落该参数的缓存并在 `notice`
  说明原因；没有缓存仍返回 `ok:false` + `reason`，不拿空列表冒充「没有空教室」。
- `force:true` 成功时刷新缓存并标 `source:"live"`；回源失败回落缓存时改回
  `source:"cache"`、`stale:true`，并写明「force 回源失败」。
- 今日页新增只读「空教室」卡片：过期缓存命中时顶部显示
  「教务会话已过期 · 数据来自 YYYY-MM-DD」与「重新登录」入口；展示缓存结果时带抓取日期。
- 工具描述、README 与 `docs/DETAIL.md` 写明缓存位置、TTL、`source` / `stale` /
  `dataFrom` 语义与「`source` 缺省视为 bug」。
- 自检：`scripts/check-empty-rooms.mjs` 覆盖落盘命中（清空内存后仍命中）、会话过期 /
  断网回落、无缓存失败、force 刷新与回落、损坏自愈、200 条上限、按学期清理；
  `scripts/check-host.mjs` 覆盖无会话但有缓存、工具文案与描述；`scripts/check-client.mjs`
  覆盖过期横幅、日期标签与「重新登录」入口。

## 1.3.0 — 2026-12-01

新增版本更新检测（issue #13）。

**新增：只读的版本更新检测**

- 对比本包 `version` 与 npm registry 的 `dist-tags.latest`，给出 `hasUpdate` 与
  `major` / `minor` / `patch` / `none` 更新幅度。
- 新版本的 `engines.dsh` 用与 `dsh-app-boot` 一致的 semver 语义（`includePrerelease: true`）
  判断兼容性；当前 DSH 版本从运行时 `@deepseek-ai/dsh-app-boot` 的 package.json 读取。
- HITA 面板顶栏下加一条细横幅：有更新时显示「有新版本 x（当前 y）· 查看」，点开可看
  版本号、发布时间、Release 链接、兼容性与 `plugin_manager install_bundle dsh-hita`。
  可以关闭，同一版本不再提示；不弹窗、不抢焦点。新版本不兼容时写明「需要 DSH x.y」，
  不显示安装命令，也不提供安装按钮。
- 新增只读接口 `GET /api/hita/update-check`，`?force=1` 跳过缓存；只有 GET，
  没有任何「执行更新」的写接口。
- 今日页「导入状态」下面新增「版本」栏：显示当前安装版本，并提供「检查更新」按钮
  （`force=1` 主动检查）；有更新时可直接打开详情。`/snapshot` 带 `version` 字段，
  首屏不用等更新检查。
- 新增 agent 工具 `hita_update_check`（无参数），返回同一份结果；描述里写明只读、
  不会触发安装，失败返回 `ok:false` 与可读原因。
- 缓存：成功 6 小时、失败 10 分钟（进程内，页面与工具共用同一份）；请求超时 5 秒。
  断网 / 5xx 只影响横幅文案，不影响今日页、侧栏与工具。
- 新增零依赖的 `lib/version.js`：semver 解析、优先级、`^` / `~` / `x` / 连字符 / `||`
  范围与预发布匹配。
- `scripts/check-update.mjs` 覆盖版本比较、假 registry、兼容性、缓存 / force、超时与失败文案。
- README 与 `docs/DETAIL.md` 补数据来源、缓存策略、只读边界与失败表现。

## 1.2.0 — 2026-11-30

新增：从教务读取空闲教室，并提供只读的会话接口（issue #11）。

- 新工具 `hita_empty_rooms`：`date` + `beginSection`（可选 `endSection` / `campus` / `building`），
  返回该时段没有课安排的教室（名称 / 教学楼 / 教室 / 容量），以及 `timeRange`、`count`、
  `source`、`fetchedAt`。
- 新只读 HTTP 接口 `GET /api/hita/empty-rooms?date=&begin=&end=&campus=&building=`；
  只注册 GET，参数非法回 400，结构与会话工具一致。
- 数据来源是本部旧版教务的 `/kjscx/queryJxlListBySjid`（教学楼）与 `/kjscx/queryKjs`
  （某学期某周空教室表），复用 `lib/http.js` 与已保存的教务会话；日期先换算成教学周与
  星期，节次到时刻只用 `SECTION_TIMES`。
- 解析 `table.dataTable` 的 42 个时段格（7 天 × 6 个两节块）：`kjs_icon01` 占用、
  `kjs_icon02` / 空白空闲；认不出的状态算未知并排除，不把可能占用的教室说成空闲。
  容量读不到就是 `null`；「暂无数据」是空数组，页面认不出是 `parse-error`。
- 只读边界：不写 `state.json`、不写快照、不改课表/考试/成绩、不触发导入；结果只放
  60 秒进程内缓存，不落盘。只有网关轮换后的会话 Cookie 会回存 `session.json`。
- 没有会话报 `no-cookie`，会话失效报 `session-expired` / `gateway-login`，连不上报
  `network-error`，页面认不出报 `parse-error`，不会静默返回空列表。非本部本科明确
  `unsupported-campus`。
- 自检：`scripts/check-offline.mjs` 增加空教室 HTML / 参数用例；
  `scripts/check-empty-rooms.mjs` 用本地假教务跑请求参数、星期/节次筛选、缓存与失败原因；
  `scripts/check-host.mjs` 增加工具/路由回归与 `state.json` 不被改写的断言。
- 说明：当前环境里的本部会话已过期，真实教务只验证了「会话失效 → session-expired」；
  有效会话下的线上比对（3 个时段 × 2 个教学楼）仍需补做。

## 1.1.0 — 2026-11-29

新增本地课表文件导入，并修掉网格单元格三行写法产生的假课。

**新增：从课表文件导入（`.xls` / `.xlsx` / `.csv` / `.txt`）**

- 导入对话框新增页签：浏览器选文件、点扫描到的路径，或直接填绝对路径。
- 支持两种布局：课表网格（星期一…星期日 × 第1,2节）与课程清单（课程名称 / 星期 / 节次 / 周次 / 教师 / 教室）。
- 页签内可下载四种格式的模板；xls/xlsx 是网格模板，csv/txt 是清单模板。
- 自己解 OLE2 + BIFF8（含 SST 续段）与 ZIP + XML，保持零第三方依赖；兼容 HTML 伪装的 `.xls`、rowspan/colspan、全角逗号周次。
- 导入走既有 `mergeImport`：按「课名 + 星期 + 起始节」合并，课程标记 `source=local`，不覆盖手工课，不碰考试与成绩。

**修复：三行单元格产生假课（#10）**

- 单元格写成「课程名 / 教师[周次]周 / 教室」时，旧规则会把教室行切成独立块，多出一门叫 `D404` 的同天同节假课。
- 现在末块只有一行、且上一块以周次结尾时并回上一块作为教室；真正的「一格两门课」仍拆两门。
- 新增回归用例：三行单元格只出 1 门且教室正确；四行两门课仍解析为 2 门。

## 1.0.2 — 2026-11-29

修复：考试类型以查询的考试时间段为准（issue #5）。

- `parseExams(html, requestedType)` 新增可选查询类型：拿到本次 `kssjd` 的类型时以它为准，
  不再被行内「考试时间段」覆盖。教务这一列不可靠 —— 期中场次也可能写成「期末」，
  行内优先会把期中统一标成期末。不传查询类型时仍保留行内类型，便于直接解析页面。
- `fetchBenbu` 按 `label` 调用 `parseExams`，与组织内 HITA_NEXT 的 `LegacyWebExams` 一致。
- 本机真导入核对：15 门课 / 7 场考试，期中 2（10-31 热统、11-07 量子力学）、期末 5；
  面板考试页、`/api/hita/exams`、`/api/hita/snapshot` 三处一致。
- `docs/DETAIL.md` 补充说明考试类型来源；`scripts/check-host.mjs` 增加回归用例
  （期中页行内写「期末」时查询类型胜出；日期与时刻不受影响；不传查询类型保留行内类型）。

## 1.0.1 — 2026-11-29

兼容范围扩展，不改页面、数据结构与工具签名。

适配 DSH `0.2.1-rc.1` – `0.2.2-rc.5`（`engines.dsh = "^0.2.1-rc.1"`）。原来的
`^0.2.2-rc.5` 会把 `0.2.1-*` 与 `0.2.2-rc.1` – `rc.4` 上的安装和激活直接拦下。

- 逐版本实测 `0.2.1-rc.1` – `0.2.1-rc.5`、`0.2.2-rc.1` – `0.2.2-rc.5`：宿主加载、
  7 个工具注册、HTTP 接口与侧栏页面均正常

## 1.0.0 — 2026-11-29

首个发行版。适配 DSH `0.2.2-rc.5`（`engines.dsh = "^0.2.2-rc.5"`）。

**页面**

- 五个页签：今日 / 课表 / 考试 / 计划 / 今日哈工大，外加智能体二级页
- 今日：时钟、第几周、今天的课与考试、今日计划打勾、本周七天、目标进度、两周内考试倒计时、导入状态栏
- 课表：12 节 × 周一至周日，按周翻页，考试以斜纹画进同一张网格，点格子即可改
- 考试：待考 / 已考 / 日期未识别三段 + 倒计时；成绩区给加权学分绩、学分分布与分学期成绩表
- 计划：计划（按天或按周几、可带时间与优先级）与目标（周期、截止、关键结果自动折算进度）
- 今日哈工大：公告公示、新闻快讯、学校要闻、综合新闻、媒体看工大、热点专题

**智能体**

- 七个工具：`hita_overview` / `hita_schedule` / `hita_exams` / `hita_plans` / `hita_goals` / `hita_courses` / `hita_news`
- 与页面共用同一份 `state.json` 与同一套周次、节次算法

**导入**

- 联网导入：插件自起 Edge/Chrome（独立临时 profile），用户手动登录，插件通过 CDP 取回 Cookie 后直接请求教务
- 从 `.ics` 导入；每次导入前自动存快照，保留最近 8 份
- 四个校区入口（本部本科 / 本部研究生 / 深圳 / 威海），各自的登录入口、会话判据、数据接口、作息独立建模
- **只有本部（本科）经过真实教务实测**；本部研究生、深圳、威海只在本地假教务与解析样例上验证过

**已知限制**

- 成绩按教务原值显示，等级制成绩折算成百分制属于估算，界面标 `(估)`
- 校外访问需要过 iVPN / aTrust / WebVPN 网关，网关登出会明确提示原因
