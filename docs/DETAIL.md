# HITA · 哈工大校园工作台

把原来的 HITA 桌面应用（Flutter / HarmonyOS / WinForms 三份实现）合并成一个 DSH 插件：
课表、考试、成绩、计划、目标、资讯在同一个页面里，并且**同一个智能体可以读写这些数据**。

第五版起插件与 HITA 桌面版**彻底独立**：不读它的任何文件、不要求它装着、不依赖 DPAPI。
教务数据由插件自己拉起浏览器、由用户手动登录、再由插件取回会话联网获取。

## 页面结构

侧栏显示为 **HITA**。顶栏七个页签，全部在同一个 `main` 面板里：

| 页签 | 内容 |
|---|---|
| **今日** | 实时时钟、今天是第几周、今天的课（含当天的考试，用 🎯 高亮）、还剩下什么课、今日计划的完成度与打勾、本周七天的课与考试、目标进度、两周内的考试倒计时、**导入状态栏**（教务登录状态 + 导入 + 回退）、**版本栏**（当前版本 + 主动检查更新） |
| **课表** | 12 节 × 周一至周日网格，按周翻页，列头带日期，今天那一列高亮。**考试按日期画进同一张网格**（斜纹 + 强调色，与课程区分），点任意课程或考试直接改；跨节项目占满对应行，撞课时角标提示 |
| **考试** | 所有考试分「待考 / 已考 / 日期未识别」三段，带倒计时（今天 / 明天 / N 天后）；右侧成绩区：加权学分绩、参与学分、已出分数、优秀/良好/中等/及格/不及格分布，按学期分组的成绩表，等级制成绩标 `(估)`；下方「学分进度」：总学分、学分类别进度条、培养课组树与数据时间 |
| **计划** | 计划的增删改查（按天或按周几重复、可带起止时间、类型、优先级）＋ 目标的增删改查（周期、截止日、关键结果清单，进度由关键结果自动折算） |
| **今日哈工大** | 六个栏目的资讯：今日哈工大的**公告公示**与**新闻快讯**，新闻网的**学校要闻 / 综合新闻 / 媒体看工大 / 热点专题**。可按栏目筛选、按关键字过滤，条目直接跳原文 |
| **更多功能** | 卡片式入口，收低频工具；第一张卡是**空教室查询**。加功能只需往 `MORE_FEATURES` 注册表加一项（标题 / 说明 / 组件），页面壳不写死具体功能 |
| **智能体** | 工作区与会话的二级页：列出每个工作区下的会话，点一条进入对话；「新建会话」直接开一个空白会话。原来的侧边栏工作区浏览区不受影响 |

「更多功能」的定位是**低频工具的收纳页**：核心六页保持清爽，空教室这类偶尔用一次的功能
收进卡片列表。卡片列表由 `client.js` 的 `MORE_FEATURES` 数组驱动，每一项只声明
`id` / `titleKey` / `descKey` / `component`；进入某个功能后由同一页面壳渲染该组件，
所以加功能不需要改壳，也不会把某个功能的表单写死在壳里。

## 给智能体的能力

十五个工具，与页面用同一份数据、同一套周次与节次算法：

- `hita_overview` — 今天/本周的课、今日计划完成度、目标进度、两周内的考试、成绩概况
- `hita_schedule` — 某一天或某一周的课表（含当天考试）
- `hita_empty_rooms` — 某天某几节的空闲教室（**只读**，需要教务会话，目前只支持本部本科；是 `hita_room_usage` 的兼容别名）
- `hita_room_usage` — 教室使用情况统一入口（**只读**）：带 `rooms` 时按教室反查某天各节占用（占用 / 空闲 / 未知三态，能补课程 / 教师 / 周次），不带 `rooms` 时按 `beginSection` / `endSection` 查空闲教室
- `hita_exams` — 考试与成绩的读写（新增考试会自动算它占第几节）
- `hita_plans` — 计划读写（list / add / update / toggle / delete）
- `hita_goals` — 目标读写，支持关键结果
- `hita_courses` — 课程读写，以及联网从教务导入（用已保存的会话）
- `hita_news` — 今日哈工大六栏目，可刷新、可过滤
- `hita_curriculum` — 培养方案与学分进度（只读，`get` / `refresh` / `gaps`）
- `hita_progress` — 本部学习进度（只读，实时：必修汇总 / 学分类别 / 模块完成情况）
- `hita_credit_requirements` — 本部毕业学分要求（只读，实时；缺参数时返回可选项）
- `hita_selection` — 本部学生选课（只读，实时：已选 + 一个类别的备选，含时间 / 学分 / 余量）
- `hita_advising` — 选课候选 / 建议 / 冲突（**只读，不提交选课**）
- `hita_update_check` — 只读查询插件是否有新版本（含兼容性、Release 链接与安装提示），不会安装

装好后对智能体说「今天考试几点」「我这学期考得怎么样」「今天下午 5-6 节哪间教室空着」
「帮我把明天下午排两小时复习」「这周学校有什么通知」「我还差多少学分」，它会先取真实数据再回答，
而不是反问你课表是什么。

## 版本更新检测（只读）

插件启动后不自动打扰用户，页面打开时向宿主问一次「有没有新版本」；有更新才在 HITA
面板顶栏下面加一条细横幅，同时给会话一个只读工具。

### 数据来源

- **当前版本**：本包 `package.json` 的 `version`，安装后就是实际运行的版本。
- **最新版本**：npm registry 公开元数据 `https://registry.npmjs.org/dsh-hita` 的
  `dist-tags.latest`；发布时间取 `time[latest]`；新版本要求的 DSH 取
  `versions[latest].engines.dsh`。只读公开数据，不发送任何本机信息。
- **Release 链接**：由 `package.json` 的 `repository` 推出 GitHub 仓库，按
  `releases/tag/v<版本>` 生成；仓库信息缺失时退到 npm 包页。拿不到 Release 不算检查失败。
- **当前 DSH 版本**：读运行时 `@deepseek-ai/dsh-app-boot` 的 package.json（与
  `unmetRequirements` 同源）；探测顺序是 `HITA_DSH_VERSION` 环境变量、Node 解析、
  从插件目录 / `process.argv[1]` / cwd 逐级向上找 `node_modules`。找不到时
  `dshCompatible:null`，界面写「无法确认当前 DSH 版本」，不假装兼容。

### 只读边界

- 不写 `state.json` 的课表/考试/成绩/计划/目标，不写快照，不下载 tarball；
- 不调用 `plugin_manager`、不重启宿主；
- 不注册任何「执行更新」的写接口，只有 `GET /api/hita/update-check`；
- 安装命令只作为可复制的文字提示，安装动作始终由用户执行；
- 新版本 `engines.dsh` 不满足当前 DSH 时，详情不显示安装命令，只提示先升级 DSH。

### 缓存与失败

- 进程内缓存：成功结果 6 小时，失败结果 10 分钟；页面与工具共用同一个 checker，
  `force=1`（页面上的「重试」与今日页版本栏的「检查更新」）绕过缓存。
- 今日页「导入状态」下面的版本栏首屏就显示当前版本（来自 `/snapshot` 的 `version`），
  不需要等更新检查返回；点「检查更新」走 `force=1`，横幅与版本栏使用同一份结果。
- 请求超时 5 秒。断网、registry 5xx、返回不是 JSON 都归一成
  `{ ok:false, reason, message }`：`reason` 为 `network-error` / `http-error` /
  `bad-response`，`message` 给人看。
- 页面把失败显示成一条「更新检查失败，稍后重试」的细横幅；今日页、侧栏与工具都不报错，
  工具也不会抛异常。
- 缓存命中时不发请求；用假 registry 的请求计数可以断言（见 `scripts/check-update.mjs`）。

### 接口

页面：`GET /api/hita/update-check`、`GET /api/hita/update-check?force=1`。
工具：`hita_update_check`（无参数），返回同一份结构：

```jsonc
{
  "ok": true,
  "current": "1.1.0",
  "latest": "1.2.0",
  "hasUpdate": true,
  "severity": "minor",              // major | minor | patch | none
  "dshCompatible": true,
  "requiredDsh": "^0.2.1-rc.1",
  "publishedAt": "2026-12-01T02:00:00.000Z",
  "releaseUrl": "https://github.com/HIT-A/dsh-hita/releases/tag/v1.2.0",
  "installHint": "plugin_manager install_bundle dsh-hita",
  "checkedAt": "2026-12-01T02:10:00.000Z",
  "cached": true
}
```

`dshCompatible` 在无法确认当前 DSH 版本时为 `null`；失败结果没有 `latest` 等字段，
但一定有 `ok:false`、`reason`、`message`、`current`、`checkedAt`。

验收时可以让 registry 指向本地假服务：启动宿主前设置
`HITA_UPDATE_REGISTRY=http://127.0.0.1:PORT`（registry 根地址，不要带包名）。

## 导入与回退

「今日」页右下角是**导入状态**栏（原来的「数据位置」卡片换成了它）：

- **教务登录状态**：绿点=有会话、黄点=可能过期、灰点=还没有会话。
  点「详情」看判定依据（会话 Cookie 条数、保存时间、检测时刻）与落盘路径。
- **导入**：一个对话框里四个页签 —— 登录并导入、从课表文件导入、从日历文件导入、回退。
- **回退**：导入状态栏右上角直接进入。

### 登录链路（第五版重写）

哈工大本部的登录是**两段式**，这一点决定了整个实现：

```
① 统一身份认证 ids.hit.edu.cn        → 拿到 CASTGC（CAS 中心票据）
② iVPN 网关 ivpn.hit.edu.cn          → 用票据换网关会话（happyVoyage / sid）
③ 教务 /loginCAS                     → 网关放行，教务下发自己的 JSESSIONID
④ /kbcx/queryGrkb                    → 这时才认，能读到课表
```

第 ①② 步是「第一次登录」，第 ③ 步就是用户说的「第二次登录」——进入教务平台后
还要再点一次。浏览器已经持有网关会话，所以第 ③ 步**不需要用户再输任何东西**，
插件替他走完。

流程：

1. 点「登录并导入」→ 宿主用 `spawn` 拉起本机 Edge（找不到就用 Chrome），
   带一个**独立的临时 profile**（`%TEMP%\hita-login-*`），打开对应校区的官方登录页；
2. 用户在浏览器里手动登录统一身份认证（账号密码只经过学校自己的页面，插件全程碰不到）；
3. 宿主通过 CDP 轮询页面停在哪，判断走到第几段；
4. 一旦离开 CAS、进入网关域，就自动导航到教务 `/loginCAS` 补完第二段；
5. 把 Cookie 写进插件自己的 `session.json`，再用它请求教务抓课表 / 考试 / 成绩；
6. 无论成败都关掉浏览器并删掉临时 profile —— 桌面上不留登录窗口。

判定「登录完成」用的是**页面停在教务业务页**，不是 Cookie。教务首页对未登录用户
也会下发 `JSESSIONID` 与 `HIT`（还有一条 `name=value` 占位），靠 Cookie 判断会
立刻误判成功，然后在抓数据那一步报「页面过期」—— 用户看到的就是「登录失败」。

| 校区 | 必需 Cookie | 说明 |
|---|---|---|
| benbu | `JSESSIONID` + `HIT` | 还需网关的 `happyVoyage` |
| benbu-grad | `sdp_user_token` + `JSESSIONID` | |
| weihai | `JSESSIONID`；走 WebVPN 时还要 `wengine_vpn_ticket*` | 直连与反代要求**不同**，一律要求票据会把校园网用户挡在门外 |
| shenzhen | `SESSION`，或 `JSESSIONID` + `route` | 与上游 `EASToken.hasShenzhenWebSessionCookies` 逐条一致 |

超时默认 5 分钟（可配 30 秒–15 分钟）。超时/取消都会关掉浏览器，返回可读原因。

### 三个校区（第六版）

第五版的导入只覆盖本部，链路上到处是「本部形状」的假设。第六版把这些假设收进一张
注册表，并给深圳、威海各写一条抓取链路 —— 但**三个校区共用同一份返回契约**，
所以上层的「要不要拉浏览器」「怎么合并」「怎么预览」一行都不用改。

| 校区 | 登录链路 | 数据接口 | 判活 |
|---|---|---|---|
| 本部本科 | iVPN 门户 → CAS → 教务 `/loginCAS` | `/kbcx/queryGrkb` 等 HTML | `JSESSIONID` + `HIT`；正文「页面过期」 |
| 本部研究生 | 同上，教务换 `yjsgl` | 同上 | `sdp_user_token` + `JSESSIONID` |
| 深圳 | aTrust 信任门户 → CAS → `jw(-hitsz-edu-cn).hitsz.edu.cn` | JSON 接口 | 302 到 `/authentication/require`、`/session/invalid`、`ids.hitsz`；或 JSON `code` 401/403/2005 |
| 威海 | WebVPN（校外）/ 直连（校园网）→ `/loginCAS` | 旧版 HTML | 反代票据 + `JSESSIONID`；正文出现密码框或认证文案 |

**三处必须照抄、抄错就白读的细节：**

1. **深圳新教务按请求头分流**：`RoleCode: 01` + `X-Requested-With: XMLHttpRequest`
   + `Origin`/`Referer`。缺了不是 403，而是**回一个登录页 200** —— 下游解析成
   「0 条」，看起来像「这学期没课」。
2. **深圳/威海的会话失效不是「页面过期」**，而是 302 到认证页。跟着跳只会拿到
   登录页 HTML，再被判成「结构认不出」。所以这两条链路用 `follow: false` 自己看
   `Location`。
3. **三校区作息各不相同**（本部 08:00 / 深圳 08:30 / 威海第 3 节 10:05）。
   解析器里算出的节次时间必须按校区重算一遍（`campuses.retime`），
   否则同一门课在深圳会显示成本部的时间。

**威海的入口要按网络环境选**：`jwts.hitwh.edu.cn` 公网解析到内网私有地址
`172.26.64.16`，校外永远直连不上，必须经 `webvpn.hitwh.edu.cn` 反代；
而反代要求 WebVPN 自己先过一次 CAS。校园网内多走这一层是纯损失，所以
**直连优先、探测不通才回落反代**（判据是会话 Cookie 的域，不做网络探测 ——
探测失败会把校园网用户挡在门外）。

**实验课只有本部有**：深圳与威海没有 sjjx / eelab 两套系统，
`campusFeatures().experiments === false` 时直接跳过，不去请求必然 404 的地址 ——
那会在预览里挂一条无用警告，让用户以为导入有问题。

**威海的成绩汇总留空**：它没有 `/xfj/queryListXfj` 这个页面，所以
`scoreSummary` 不给值，页面显示「教务未提供」，而不是拿本地加权平均冒充官方值。
### 参考的同类实现

同类项目的做法印证了上面的流程，也暴露了几个坑：

- [hlgt520/hitwh-qiangke](https://github.com/hlgt520/hitwh-qiangke)（Go）：CAS 登录时
  `execution` 必须在提交前**立即**重新获取，提前拿的会过期，CAS 会把它判定为可疑
  并跳二次验证（`reAuthCheck` / `isMultifactor`），导致教务会话建立失败。
  它还处理了 MFA：`reAuthCheck/changeReAuthType.do` → `getDynamicCodeByReauth.do`
  → `reAuthSubmit.do`，并要求在首次提交时带 `skipTmpReAuth`（验证码一次性，
  事后补提交 trust 无效）。
- [Hxy061018/hit-grade-monitor](https://github.com/Hxy061018/hit-grade-monitor)（Playwright）：
  登录成功判据是页面出现「本科教学管理与服务平台 / 成绩管理 / 个人中心 / 学生事务」，
  而不是 URL 或 Cookie —— 与本插件的判据一致。
- [rewired-gh/hitsz_course_schedule_ics_converter](https://github.com/rewired-gh/hitsz_course_schedule_ics_converter)（Python）：
  标准链路是 `GET 教务首页 → GET /cas → 解析 lt/execution → POST CAS → 跟重定向回教务`，
  深圳校区用 `jw.hitsz.edu.cn/cas`。

本插件走的是**浏览器半自动**路线：把 CAS 那段交给用户和真实浏览器（验证码、MFA、
设备指纹都由官方页面处理），插件只负责判定进度、补第二段、取会话、抓数据。

### 登录状态怎么判断

分两档，页面上会标明当前结论来自哪一档：

- **本地判断**（开页面时算）：看插件自己的 `session.json` 在不在、存了多久。
  零成本，但只能说明「会话文件还在」。
- **联网确认**（点「联网确认」按钮）：真发一次课表请求，能看见网关与教务的真实答复。

两者不一致时以联网为准。结论四种：`logged-in` / `expired` / `stale` / `unknown`。
**`unknown` 不等于「未登录」** —— 还没走过登录流程的人就是这个状态，页面会明说
「还没有登录会话」，不会谎称用户没登录。

超过 24 小时没更新的会话判为 `stale`，提示重新登录。

### 导入：先试会话，失败才登录

用户点「导入」时的心智模型是「导入」，不是「登录」。既然上次的会话还在
有效期内，就不该让他再登一次 —— 那一步对用户是纯负担。

所以「导入」的实际顺序是：

```
1. POST /import/session  → 用存着的会话直接读
2. 读到了               → 进 pending，弹确认窗
3. 读不到（会话类原因）  → 才打开浏览器登录
```

**哪些原因该去拉浏览器**，这个区分很重要：

| 类别 | reason | 处理 |
|---|---|---|
| 会话没了 | `no-session` `no-cookie` `gateway-login` `session-expired` | 打开浏览器登录 |
| 网络/网关故障 | `http-error` | **不拉浏览器**，如实报错 |

`http-error` 不拉浏览器的理由：会话可能还是好的，只是 aTrust 或网络此刻不通。
这时开浏览器也登不进去，只会白开一个窗口让用户手动关。

### 导入来源

| 方式 | 读什么 | 前提 |
|---|---|---|
| **联网导入** | 教务 `/kbcx/queryGrkb`、`/kscx/queryKcForXs1`、`/cjcx/queryQmcj`，外加两套实验系统 | 有有效会话；没有才需登录 |
| **从课表文件导入** | `.xls` / `.xlsx` / `.csv` / `.txt`（课表网格或课程清单） | 无 |
| **从日历文件导入** | 任意 `.ics`（学校校历、手机日历导出） | 无 |

联网导入不复用任何缓存快照 —— 每次都是真发请求，拿的是此刻的课表、考试与成绩。

### 读取 → 确认 → 写入

读取和写入是分开的两步：

- `POST /import/session`（默认 `preview: true`）只读，结果放进 `pending`，
  不写库；页面据此弹出确认窗，列出理论课 / 实验课 / 考试 / 成绩四段清单。
- `POST /import/confirm` 才真正 `backupBefore` + `mergeImport` 写库。
- `POST /import/discard` 丢掉这次读取结果，什么都不写。

**agent 工具**走同一个函数但传 `preview: false` —— 工具没有弹窗，没法让用户
确认，所以直接写库。两条路共用一套合并规则，只是「写完要不要等确认」不同。

浏览器登录成功时也走这条：抓到数据 → **立刻关浏览器** → 进 pending → 等确认。
无论成功、超时、出错还是取消，`finally` 都会关掉浏览器，桌面上不留窗口。


| 方式 | 读什么 | 前提 |
|---|---|---|
| **登录并导入（联网）** | 拉起浏览器 → 用户登录 → 直接请求教务 `/kbcx/queryGrkb`、`/kscx/queryKcForXs1`、`/cjcx/queryQmcj`，外加两套实验系统 | 本机有 Edge 或 Chrome |
| **从课表文件导入** | `.xls` / `.xlsx` / `.csv` / `.txt`（课表网格或课程清单） | 无 |
| **从日历文件导入** | 任意 `.ics`（学校校历、手机日历导出） | 无 |

**联网导入**不复用任何缓存快照 —— 每次都是真发请求，拿的是此刻的课表、考试与成绩。

### 实验课程（sjjx 与 eelab）

教务的 `/kbcx/queryGrkb` **只给理论课**，实验课在另外两套系统里，需要单独读：

| 系统 | 基址 | 怎么进 | 数据接口 |
|---|---|---|---|
| 实验教学管理（sjjx） | `sjjx-hit-edu-cn.vpn.hit.edu.cn:1080` | 必须从教务桥接：`/loginsysj/loginSygl`（教务给它签票） | `/xskb/queryXszkb` |
| 电子实验（eelab） | `eelabinfo-hit-edu-cn.vpn.hit.edu.cn:1080` | `/api/cas/loginSuccess` 建会话 → `/api/cas/login?sf_request_type=ajax` 换 token | `/api/stu/viewCKKB?sf_request_type=ajax`（带 `VcTchToken` 头） |

**两套系统各有自己的 JSESSIONID，绝不能和教务的混用。** 同名 Cookie 混在一起会让
教务认不出会话（这正是「页面过期」的成因之一）。所以每个系统单独持有一份 cookie jar，
在 `lib/experiments.js` 里各管各的。

eelab 的 token 要够长（实测 ≥50 字符）才有效；换不到就说明 CAS 身份没传过去。

### sjjx 的单元格格式（踩过的坑）

实验教学系统的课表**一个单元格里可能塞了多门课**，用 `[N周第M节]` 分隔：

```
大学物理实验 张三 [3周第1，2节] 上课形式[理论] 正心603
电路实验     李四 [5周第1，2节] 上课形式[实验] 实验楼201
```

早期版本假设「一行一个课程名」，把整格当成一门课 —— 结果 18 门只解析出 3 门。
现在的做法照 HIT-A/HITA_NEXT 的 `BenbuExperimentParser.parseCell`：按
`[N周第M节]` 逐个切段，每段往前取「课程名 教师」、往后取「上课形式 + 教室」。

去重键里**必须带周次**：同一门实验课常在不同周、同一时段各上一次，
只按「名称+星期+节次」去重会把它们合成一条，门数又少了。

单元格里没有 `[N周第M节]` 标记时，退回「一行一课程」的老解析，不让这些课丢掉。

### 成绩读取（参数必须齐）

`/cjcx/queryQmcj` 必须 **POST** 且带齐四个参数，缺一个都回空表：

| 参数 | 值 |
|---|---|
| `pageXnxq` | 学期代码，如 `2026-20271`；**留空 = 全部学期** |
| `pageBkcxbj` | 课程类别：本科 `0` / 重修 `2` |
| `pageSfjg` | 是否合格筛选，空 = 全部 |
| `pageKcmc` | 课程名筛选，空 = 全部 |

之前只发 `GET ?pageXnxq=...`，教务返回空表 —— 所以「成绩读不到」不是没权限，
是参数不全。

**结果分页**：默认 `pageSize=20`。不翻页只会拿到最近 20 门，而「总学分绩」
必须基于全部课程，所以要先读分页表单里的 `pageCount` 把剩下的页翻完
（实测 54 门 / 3 页）。翻页时把 `pageNo` / `pageSize` / `pageCount`
一并带上，并保持 `pageXnxq` 为空，否则会退化成单学期。

### 三个「读到了但全错」的坑

这三条都是实测踩出来的，任何一条写错，界面上都会显示「有成绩但每个值都不对」：

1. **HTML 注释里的 `<td>` 不能算单元格。**
   教务把不要的列注释掉而不是删掉：

   ```html
   <!-- <th>总成绩</th> -->
   <!-- <td>74.5</td> -->
   ```

   注释里的 `<td>` 一旦被正则匹配，整行列序就错位一格 ——
   成绩读成备注、学分读成成绩。解析前必须 `replace(/<!--[\s\S]*?-->/g, '')`。

2. **`平均学分绩为：` 中间有一个「为」字。**
   页面写的是「您的平均学分绩**为**： 71.738」「专业排名**为**： 4/5」，
   只匹配「标签：」会全部落空，表现为「教务没算」—— 其实是正则没匹配上。

3. **两个下拉框会把学期列两遍。**
   学分绩页有「起」「止」两个 `<select>`，每个 option 出现两次。
   不去重的话「6 个学期」会被算成 12 个。

### 期中 / 期末分项

列表页只有总评，分项在**明细弹窗** `/cjcx/queryCjxxView?id=&rwh=&jhh=`。
这三个参数只能从列表行的 `onclick` 里拿：

```html
onclick="javascript:queryCjView('10611296','2026-2027-1-22PH32027-001','1000396636');"
```

所以先解析列表拿参数，再并发（8 路）逐门抓明细，实测 54 门 150ms。
明细页给的是「项目 → 权重 → 本项得分」的成对表格，按
「表头 → 值」成对读，遇到「本项得分」就归给上一个项目名。

只有 34/54 门有分项（考查课、实践课直接给总评）。没有就是没有 ——
显示「—」，不补 0，也不拿总评顶替。

### 学分绩与排名

`/xfj/queryListXfj` 是**唯一**给「平均学分绩 + 专业排名」的地方，要查两次：

- 区间留空（`pageXnxqks=&pageXnxqjs=`）→ 全部学期的总学分绩、总排名；
- 按学期代码各查一次 → 每个学期自己的学分绩与排名。

学期代码取自学分绩页自己的下拉框（`2026-20271` 这种），不是课表页的 `xnxq` ——
格式一样，但下拉框里才有寒假/暑假这种课表页没有的学期。**只查真的有成绩的
学期**：下拉框里有 81 个（最远到 2001 年），全查是 81 次请求。

汇总值是教务原值，**不做本地重算**。教务在某些情况下（课程太少、成绩未齐）
会留空，那就保持空，界面显示「教务未提供」，而不是填 0 或拿本地加权平均
冒充官方值 —— 两个数不一样，混着显示会让用户以为学校算错了。

### 成绩页

- 表格有独立的「期中」「期末」两列；
- 顶部显示总学分绩、专业排名、GPA(全部)、GPA(考试课)，全部是教务原值；
- 学期切换条（全部学期 + 每个学期），切到某学期时顶部换成该学期的学分绩与排名；
- 有分项的课可以展开看完整权重构成；
- 本地加权平均单独标注「参考」，不与官方值混排。

实验课读取失败**不影响导入成功** —— 理论课才是主体。失败原因收在 `warnings` 里，
导入完成的提示会带上，让用户知道少了什么。

考试与成绩的读取不受影响：`/kscx/queryKcForXs1`（三种考试类型）与
`/cjcx/queryQmcj` 都是教务自己的接口。

### 登录卡住时的手动推进

登录面板上的按钮会随阶段变文案：

| 阶段 | 按钮 | 实际动作 |
|---|---|---|
| ① 统一身份认证 | （无推进按钮） | 只能在浏览器里输密码 |
| ② 网关已放行 | 推一把 | 替你打开教务 `/loginCAS` |
| ③ 教务登录中 | **读取课表信息** | 直接请求课表；读得到就说明登录成功 |

第 ③ 档之所以是「读取课表信息」而不是「重试等待」：页面停在
`loginCAS?ticket=ST-...` 时，CAS 其实已经放行了，只是页面还停在回调地址上。
这时该做的不是继续等，而是拿会话去读数据 —— 读得到就是成功。

校外访问要过 iVPN/aTrust 网关。会话有效时网关放行；失效时网关会 302 到
`/controller/v1/public/verify`，再跳 `/portal/shortcut.html?dest=...login` ——
看到 `dest` 里带 login 就是**网关层面已登出**，此时重试无用，必须重新走一次登录。

失败不抛异常，而是回 `{ ok: false, reason, message }`，页面把原话显示出来：

| reason | 含义 | 该怎么办 |
|---|---|---|
| `browser-unavailable` | 没找到 Edge/Chrome | 装一个，或改用日历文件导入 |
| `timeout` | 5 分钟内没检测到登录完成 | 再试一次，注意别中途关掉浏览器 |
| `browser-closed` | 浏览器被提前关了 | 再试一次 |
| `no-session` | 还没有保存的会话 | 点「登录并导入」走一次 |
| `no-cookie` | 会话里缺该校区必需的 Cookie | 重新登录 |
| `gateway-login` | 网关判定未登录 | 重新登录 |
| `session-expired` | 教务返回「页面过期」 | 重新登录 |
| `http-error` | 网关/网络异常 | 稍后重试 |

ICS 导入的关键转换：ICS 里是**一次一条的具体日期事件**，而课程模型是**每周重复**。
导入按「课名 + 地点 + 星期 + 起始节」把同一门课的多次出现合并回一条课程，周次取并集。
同一门课在周一第 1 节和周三第 3 节是两条不同课程，不会被错误合并。

自动扫描的位置：插件数据目录、下载、桌面、文档；也可以直接填绝对路径。

### ICS 导出

课表页工具栏与今日页「导入状态」卡片旁边都有「导出 .ics」。导出只读当前课表
（课程 + 考试），不写 `state.json`、不触发导入；`GET /api/hita/export.ics` 支持两个参数：

| 参数 | 说明 |
|---|---|
| `timetable` | 课表 id；省略时用当前课表 |
| `include` | `course,exam`（缺省两样都要）；只传 `course` 或 `exam` 就只导出那一类 |

生成走 `lib/ics.js` 的 `buildIcs(state, options)`，零依赖：

- 课程按 `DTSTART` + `RRULE:FREQ=WEEKLY;COUNT=n` 输出；单双周用 `INTERVAL=2`；
  周次不连续（如 `1-9,11-16`）拆成多个 VEVENT，不硬凑一条规则。
- 考试输出单次 VEVENT，`LOCATION` 用考场，`DESCRIPTION` 放类型与座位号。
- `UID` 用 `course.id` / `exam.id`（一段课程多段周次时带段号），重复导出、重复导入都稳定。
- 文本按 RFC 5545 转义 `,` `;` `\` 与换行，并按 UTF-8 75 字节折行；换行一律 CRLF。
- 文件名是 `hita-<学期>.ics`，只保留 ASCII 安全字符。

导入侧也认这种 `FREQ=WEEKLY`（`COUNT` / `UNTIL` / `INTERVAL` / `EXDATE`），
所以「导出 → 再导入」的课程数、星期、节次、周次保持一致；其他重复规则不展开、不猜。

### 本地课表文件（xls / xlsx / csv / txt）

学校经常直接发一张课表表格。导入对话框的「从课表文件导入」页签支持两种布局：

- **课表网格**（xls / xlsx 模板）：第一行标题，第二行「星期一…星期日」，之后每行
  「时段 / 第1,2节」，格内两行 —— 课程名，以及「教师[周次]周教室」。
- **课程清单**（csv / txt 模板）：表头 `课程名称 / 星期 / 节次 / 周次 / 教师 / 教室`，
  一行一门课。

页签里可以直接下载四种格式的模板。解析器对两种布局都宽容：网格存成 CSV、清单存成
xlsx 都能读；认不出结构时明确提示下载模板，不返回空课表。

读取全部在宿主本地完成，仍然零第三方依赖：

| 格式 | 实现 | 说明 |
|---|---|---|
| `.xls` | `lib/xls.js` | 自己解 OLE2 复合文档与 BIFF8 记录（SST 含 CONTINUE 续段）；教务把 HTML 表格存成 `.xls` 时走 HTML 分支 |
| `.xlsx` | `lib/xlsx.js` | 自己解 ZIP 中央目录 + `sharedStrings.xml` / `sheetN.xml` |
| `.csv` `.txt` | `lib/local-import.js` | RFC 4180 引号与字段内换行；自动识别逗号 / 制表符 / 分号 / 竖线；UTF-8（含 BOM）、UTF-16、GBK 中文都能读 |

导入走和教务 / ICS 相同的 `mergeImport`：按「课名 + 星期 + 起始节」合并，课程标记为
`source=local`，手工课保留；课表文件里没有考试与成绩，因此不碰这两块。每次导入前照常存快照。

页面入口：`GET /imports/local`（候选列表）、`POST /import/file`（路径或 base64 上传）、
`GET /import/template?format=xls|xlsx|csv|txt`（模板下载）。上传走 base64，请求体上限
12 MB；本地路径入口与 ICS 一样只读用户指定的文件。

### 培养方案、学习进度与选课（只读，按校区）

这一块有两条链路，由 `lib/campuses.js` 的 `features.curriculum` / `features.advising`
开关分派：

| 校区 | 链路 | 实现 |
|---|---|---|
| 本部本科 | 旧版 EAS HTML：`/jdcx`、`/pyfa`、`/kbcx`、`/xsxk` | `lib/benbu-eas.js` + `lib/html-table.js` |
| 深圳 | 原有 JSON：`/cjgl`、`/Xsxk` | `lib/curriculum.js` / `lib/selection.js`（本次未改） |
| 本部研究生 / 威海 | 未适配 | 返回 `unsupported-campus` |

#### 本部三个只读接口

三个接口都是**实时查询**，不写 `state.json` 业务字段、不写快照、不触发导入、不提交选课；
只有网关轮换后的 Cookie 回存 `session.json`。返回体都带 `fetchedAt`。

| 接口 | 工具 | 数据源 | 主要字段 |
|---|---|---|---|
| `GET /api/hita/progress` | `hita_progress` | `GET /jdcx/queryXsjdcx` | 必修汇总（门数 / 学分 / 未完成）、学分类别、模块完成情况、`termLabel` |
| `GET /api/hita/credit-requirements` | `hita_credit_requirements` | `POST /pyfa/queryPyfx` | 专业方向、模块代码 / 名称 / 要求门数 / 要求学分 / 是否必修 / 课程类别、课程类别学分 |
| `GET /api/hita/selection` | `hita_selection` | `/kbcx/queryXsxkXq` → `/xsxk/queryYxkc` → `/xsxk/queryXsxk` → `queryXsxkList` | 已选课程（含时间 / 教师 / 地点 / 学分 / 性质）、一个类别的备选课程 |

**学习进度页面**分三块，各自独立解析：必修汇总（横表或「标签行 + 数值行」都认）、
学分类别要求、模块要求。模块表可能把「已完成 / 要求」放在同一个单元格（用 `|` 或换行），
解析器按表头里出现的顺序取两值；读不到就留 `null`，不用 0 冒充已修满。

**毕业学分要求**必须先选 `pageBbh` / `pageYxdm` / `pageZydm`。参数来源顺序：

1. 调用方显式传入 `bbh` / `yxdm` / `zydm`；
2. 页面表单里已经选中的值；
3. 都没有 → `need-parameters`，并把页面下拉框的可选项放进 `options` 返回。

解析器按表头文字认「专业方向 / 模块要求 / 课程类别学分」三块表；有合并表头时按字段
分别取列。返回的 `modules[]` 字段：`code` / `name` / `requiredCourses` / `requiredCredits` /
`requiredNature`（`true` 必修 / `false` 选修 / `null` 未知）/ `category`。

**学生选课**：

1. `GET /kbcx/queryXsxkXq?xnxq=<学期>` 取整学期已选课程（字段最全）；
2. `GET /xsxk/queryYxkc?pageXnxq=<学期>` 补「上课信息」里的时间 / 教师 / 地点；
   失败只降级为「时间未知」，不拖垮整次查询；
3. `GET /xsxk/queryXsxk?pageXklb=<类别>` 取查询页，按页面自己的 `<form action/method>`
   和字段提交到 `queryXsxkList`，拿到一个类别的备选课程。默认类别 `bx`（必修），
   可用 `category` 换；不在选课时间范围内时照样查询，但返回
   `inSelectionWindow:false` 与页面提示。

时间解析支持 `[1-17周]星期二第5,6节◇致知21`、`[1,3-9周]`、`周四9,10,11,12节`、
`{2-16周}`（实验课，无星期节次 → 时间未知）。不连续节次拆成多个 slot；
0 学分课程保留，不拿来做学分效率排序；同一课程代码的多个教学班按行保留。

失败分级：`no-cookie` / `session-expired` / `gateway-login` / `network-error` /
`parse-error`；`semester` 写错是 `bad-request`；缺培养方案参数是 `need-parameters`。
登录页 / 页面过期 / 401/403 都归到会话类失败，不用空数组冒充。

#### 页面与 `state.curriculum`

页面「考试」页签下方的「学分进度」仍走：

- `GET /api/hita/curriculum` 读上一次成功结果；
- `POST /api/hita/curriculum/refresh` 联网刷新一次，成功后写 `state.curriculum`。

本部刷新时：`fetchProgress` + `fetchCreditRequirements`（参数缺失只记 notice）→
`curriculumFromBenbu` 组装。模块要求以 `/pyfa` 的清单为准，用学习进度里的同名模块
补 `completed` / `passed`；没有完成情况的模块保留 `null`，页面显示「—」。
`state.curriculum` 新增 `sourceLabel` / `remainingCourses`，`normalizeCurriculum` 允许
`completed` / `completedCourses` 为 `null`（之前会被强行改成 0）。

深圳刷新仍走 `lib/curriculum.js` 的 `/cjgl` JSON 接口，路径与解析器未改。

工具 `hita_curriculum` 的 `action` 取 `get` / `refresh` / `gaps`；`gaps` 的输出是
选课建议的输入。拿不到时带 `reason` 与最近一次成功结果，不编一个「已修满」。

#### 选课建议（只读）

`hita_advising`：`candidates` 列候选，`suggest` 排序，`conflicts` 只列冲突。
**不提交选课**：`lib/benbu-eas.js` / `lib/selection.js` 都没有提交 / 购物车写路径。

- 本部候选来自 `hita_selection` 的备选课程；已选课程同时计入占用时段；
- 缺口优先读 `state.curriculum`；还没刷新过时实时读一次学习进度（`/jdcx`），
  让缺口排序仍可用，并说明模块要求可能缺失；
- 深圳继续用原有 `/Xsxk/` JSON 链路与 `state.curriculum`。

冲突检测（`lib/advising.js`）：同一天 ∧ 节次区间相交 ∧ 周次相交；现有课程、已选课程、
考试都算占用；服务端冲突标记优先；硬过滤的候选进 `excluded`，理由点名撞了哪门。

排序：命中未修满课组 / 类别 → 不冲突（硬条件）→ 地点可衔接（`lib/campus-map.js`）→
学分效率 → 余量（过低标「可能选不上」）。楼栋坐标留空：同楼能判定，不同楼 / 未知楼
标 `unknown`，跨校区提示预留往返时间；不猜距离。

#### 实测边界

- 本部这组页面**没有可用教务会话，未在真实教务上跑通**。自检里的 HTML 是按 issue #28
  记录的 2026-12-02 表头与样例行构造的 fixture，不是原始抓包。
- `/pyfa/queryPyfx` 的参数联动、`/xsxk/queryXsxkList` 的完整表单参数名尚未抓到一手值；
  前者用 `need-parameters` 暴露选项，后者按页面表单提交；页面若用 JS 而非表单查询，
  会返回可读 warning，不伪造空列表。
- 「必修汇总」被当作总学分要求展示；如果教务页面另有总学分口径，以页面为准。
- 深圳 `/cjgl` 与 `/Xsxk` 链路保留但本次没有真实账号重测。

### 空闲教室（只读）

给定日期 + 节次区间（可选教学楼），从本部旧版教务读回该时段没有课安排的教室；
只读开放给 agent 工具、HTTP 与「更多功能 → 空教室查询」页。今日页只保留一个
「查空教室 →」入口，不再渲染第二套查询表单。

**并发查楼与性能**

- 先取教学楼列表，再按 `BUILDING_CONCURRENCY`（4）并发请求 `queryKjs`。单栋实测约 4.4 s，
  8 栋分两波约 9 s（原来逐栋串行是 36.9 s）；只看一栋时耗时不变。
- 并发结果按**教学楼顺序**收集（不是完成先后），最后统一按「楼名 + 教室」排序，
  同一查询连续跑 `rooms` 顺序一致。
- 单栋失败不整体失败：成功楼照常返回，失败楼进 `warnings` 与 `failedBuildings`
  （`building` / `reason` / `message`），`ok` 仍为 `true`；只有**全部**教学楼失败才整体
  `ok:false`（`reason` 取第一条失败原因，并带回全部 `failedBuildings`）。
- 并发度是常量，调大前先在真实教务上确认网关不会限流。

**数据来源（真实页面路径）**

本部旧版教务的教室查询在 `/kjscx/` 下，不是课表的 `/kbcx/`：

| 请求 | 用途 | 参数 |
|---|---|---|
| `POST /kjscx/queryJxlListBySjid?sf_request_type=ajax` | 教学楼列表 | `id=1` / `id=2`（两个校区片区）；JSON 数组，`DM` 代码 / `MC` 名称 |
| `POST /kjscx/queryKjs` | 某学期某周的空教室表 | `pageXnxq` 学期、`pageZc1` / `pageZc2` 起止周、`pageXiaoqu` 留空、`pageLhdm` 教学楼代码、`pageCddm` 留空、`pageNo` 第几页、`pageSize` 每页行数、`pageCount` 总页数 |

路径与参数照 HIT-A/HITA_Android 的 `BenbuEASWebSource` / `BenbuClassroomParser`
和 HIT-A/HITA_NEXT 的 `EmptyClassroomService`，不是文档里的猜测。请求复用
`lib/http.js` 的 Jar + request 与 `session.json` 里的会话，不另起登录。

**教室表是分页的，必须翻完**

`queryKjs` 默认 **20 行/页**，一栋楼远不止 20 间教室（实测正心楼 158 间 = 8 页）。
只取第一页会把后面几页的教室整片漏掉，「按教室反查」还会把这间教室错报成
「教务表里没有这间教室」。因此：

- 每次请求都带 `pageNo` / `pageSize` / `pageCount` 三个隐藏域。**`pageCount` 必填**：
  缺它或传 `0`，服务端会回一张 0 行的空表；`pageSize` 服务端会照办（200 / 500 / 1000
  实测都能一次拿完一栋楼），插件默认先请求 `ROOM_PAGE_SIZE = 200`。
- 第一页响应里若 `pageCount > 1`，就按服务端返回的 `pageSize` 把第 2…`pageCount` 页
  逐页翻完，按教室名去重合并；页数超过 `MAX_ROOM_PAGES`（60）直接判不完整，防止死循环。
- 每页最多重试 `ROOM_PAGE_ATTEMPTS`（2）次。**任何一页失败、或某页返回 0 行、或
  与响应里 `pageCddm` 下拉的教室名清单对不上，整栋楼判 `incomplete` 并放弃本次查询**：
  结果里带 `failedBuildings`（含 `page`）与 `warnings` 点名是哪一页，**不写缓存**。
  绝不允许把「只读到第一页」静默当成完整答案。
- 缓存文件版本 `CACHE_FILE_VERSION` 因此从 1 提到 2：旧文件里的条目可能是被截断的
  「假完整」结果，版本对不上就整份作废。

**日期与节次怎么换算**

- `validateEmptyRoomQuery` 把 `date` 与 `state.term` 对齐：学期起始周 + 总周数 → 第几周，
  日期本身 → 星期几；不在当前学期就报 `outside-term`，不拿别的周的数据凑。
- 节次到时刻只用 `SECTION_TIMES`，例如 5-6 节 → 13:45-15:30，不在各校区各写一份。
- 教务按「周 + 教学楼」返回整周的空教室表，插件再用星期 + 节次从 42 格里筛。

**空教室表怎么读**

`table.dataTable`，第一列教室名，其后可能有若干元信息列（人数），固定 42 个时段格
= 7 天 × 6 个两节块：

- `kjs_icon01` → 占用；
- `kjs_icon02` / 空白 / 「空闲」→ 空闲；
- 认不出的图标或文字 → **未知**，这间教室不会出现在结果里（并在 `warnings` 里计数），
  不能把可能占用的教室说成空着；
- 容量只认独立的数字 / 「N 人」格，读不到就是 `null`，不猜；
- 页面没有 `dataTable`、行结构错位、`暂无数据` 分别处理：「暂无数据」是真空数组，
  其余是 `parse-error`，不会静默变成「没有空教室」。

**接口与返回**

```
GET /api/hita/empty-rooms?date=2026-12-01&begin=5&end=6&campus=benbu&building=正心楼
GET /api/hita/empty-rooms?date=2026-12-01&begin=5&end=6&campus=benbu&force=1
```

只注册 GET，不注册 POST/PUT/DELETE。`force=1` 只绕过本地缓存、真实向教务请求一次，
仍是只读查询。工具 `hita_empty_rooms` 用同一套参数（`beginSection` / `endSection`，
可选 `force`，默认 false）与同一份 `actions.emptyRooms`，返回结构一致：

```jsonc
{
  "ok": true, "mode": "free-rooms", "date": "2026-12-01", "beginSection": 5, "endSection": 6,
  "timeRange": "13:45-15:30",
  "rooms": [{ "name": "正心楼-正心11", "building": "正心楼", "room": "正心11", "capacity": null }],
  "count": 1, "dataSource": "jwts",
  "source": "live", "cached": false, "stale": false, "sessionExpired": false,
  "fetchedAt": "2026-12-01T05:30:00.000Z", "checkedAt": "2026-12-01T05:30:00.000Z",
  "dataFrom": {
    "fetchedAt": "2026-12-01T05:30:00.000Z", "queryDate": "2026-12-01",
    "campus": "benbu", "sessionSavedAt": "2026-12-01T04:50:00.000Z"
  },
  "ageSeconds": 0
}
```

`source` 必有且只有两种值：`live` = 本次真的请求了教务，`cache` = 来自内存或落盘缓存；
**`source` 缺省视为 bug**。`fetchedAt` / `checkedAt` 是数据抓取时间（缓存命中时不变），
`dataFrom` 固定给出 `fetchedAt` / `queryDate` / `campus` / `sessionSavedAt`。
只要 `source:cache`，就一定带 `dataFrom.fetchedAt` 与可直接展示的 `notice`（日期精确到
分钟）：会话有效 + TTL 内命中时 `stale:false`；会话过期 / 网关失效 / 断网 / 没有会话
回落时 `stale:true`，会话过期回落再置 `sessionExpired:true`。`cached` 保留给旧调用方，
判断来源请优先看 `source`。部分失败时还会带
`failedBuildings: [{ building, reason, message }]` 与对应的 `warnings` 文本。

**页面（更多功能 → 空教室查询）**

- **表单**：日期（默认 `today.now`）、起始节 / 结束节（1-12）、校区（默认
  `state.term.campus`）、教学楼（留空查全部）。校区不是 `benbu` 时页面明确提示
  「只支持本部本科」并禁用查询按钮，不把不支持当成「没有空教室」。
- **教学楼选项**：宿主没有单独的教学楼列表接口，页面复用
  `GET /empty-rooms` 在 `unknown-building` 时返回的 `buildings`（用一个不可能命中的
  楼名探一次，只读、不查教室）；拿不到列表时退回文本框，允许手填楼名。选项与请求参数
  仍由既有接口校验，页面不维护第二份楼名表。
- **结果**：按教学楼分组显示「教室 / 容量」，顶部显示 `timeRange`、条数与来源；
  `capacity:null` 显示「—」，不猜测。`source:"cache"` 标「缓存 · 抓取自
  YYYY-MM-DD HH:mm」，`source:"live"` 标「实时查询 · 抓取于 …」；
  `stale` / `sessionExpired` 时顶部横幅「教务会话已过期 · 数据来自 YYYY-MM-DD」
  并给「重新登录」，复用现有的导入登录对话框。
- **状态**：未登录 / 会话过期且无缓存 → 引导登录；网络失败 → 「连不上教务，请检查网络
  或 VPN」+ 重试；参数非法 → 表单就地提示（结束节不能小于起始节、日期必须是真实日期等）；
  成功但 `count = 0` → 「这个时段没有空闲教室」，与失败文案区分。加载中查询按钮禁用并
  显示「查询中…」，全部教学楼查询另有约 10 秒的等待提示。
- **响应式**：≤420px 时表单纵向排列、结果单列；≤720px 顶栏页签换行显示，
  不把页面撑出横向滚动条。
- **只读边界**：页面只调 `GET /api/hita/empty-rooms`，不写 `state.json`、不写快照、
  不改课表/考试/成绩、不触发导入；缓存仍由宿主维护
  （`empty-rooms-cache.json`），页面不直接读写该文件，也没有新增写接口。

**落盘缓存**

- 成功结果写入 `empty-rooms-cache.json`（与 `state.json` 同一数据目录，独立文件，
  **不并进 `state.json`**；临时文件 + rename 原子写）。数据目录按
  `DSH_PROFILE_DIR` → `~/.dsh/profiles/<DSH_PROFILE>/hita` → `~/.dsh/hita` 解析。
- 单栋 / 指定教学楼 TTL 60 秒，全部教学楼 10 分钟。TTL 内命中直接应答、不再请求教务；
  页面进程重启后依然从文件命中（自检里用「清空进程内缓存后仍命中」验证）。
- 只缓存**全部教学楼都成功**的完整结果；部分失败不缓存，下一次查询会重试失败的楼。
- 按 `fetchedAt` 保留最近 `CACHE_MAX_ENTRIES`（200）条；查询当前学期时顺手清掉其它学期
  的条目，避免换学期后留下永远用不到的数据。
- 缓存文件被截断 / 非法 JSON / 单条结构不合法时当无缓存（或忽略该条）处理，不抛异常；
  下一次成功查询用新文件覆盖自愈。
- 会话过期 / 网关登录失效 / 网络不可用 / 没有会话时，若该参数有缓存则先应答缓存，
  `source:"cache"`、`stale:true`，`notice` 说明回落原因；没有缓存仍返回原来的
  `ok:false` + `reason`（`session-expired` / `no-cookie` 等），**不拿空列表冒充
  「没有空教室」**。
- `force:true` 强制回源：成功时 `source:"live"` 并刷新缓存时间；回源失败且属于上述可回落
  原因时改回 `source:"cache"`、`stale:true`，`notice` 写明「force 回源失败」。
- 页面：「更多功能 → 空教室查询」在会话过期命中缓存时，顶部显示
  「教务会话已过期 · 数据来自 YYYY-MM-DD」与「重新登录」入口；展示缓存结果时带抓取日期
  （精确到分钟）与来源说明，与工具 / HTTP 口径一致。今日页只留「查空教室 →」入口。

HTTP 参数非法回 400 + `bad-request`；会话/上游问题回 200 + `ok:false` + `reason`。

**只读边界**

- 不写 `state.json`、不写快照、不改课表/考试/成绩、不触发导入、不触发登录；
- 空教室结果只写宿主维护的独立缓存文件（原子写、条数上限、按学期清理、损坏自愈），
  这是实现细节，不属于会话的写权限；缓存永远不并进 `state.json`；
- `force:true` / `force=1` 跳过缓存读并真实请求一次，不改变只读语义；
- 唯一会写文件的还有网关轮换后的会话 Cookie（`session.json`），与现有导入一致；
- 没有注册任何「空教室课表」或写接口；HTTP 只有 GET。

**失败原因**

| reason | 含义 |
|---|---|
| `bad-request` | 日期/节次/校区参数非法（HTTP 400） |
| `no-cookie` | 没有教务会话 |
| `session-expired` / `gateway-login` | 教务会话失效 / 网关未登录 |
| `network-error` / `http-error` | 连不上 / 教务返回非 200 |
| `parse-error` | 页面结构认不出（不是没有空教室） |
| `term-unknown` | 还没有学期代码 / 开学日期 / 总周数 |
| `outside-term` | 日期不在当前学期 |
| `unknown-building` | 教学楼名对不上（会带可选楼名） |
| `unsupported-campus` | 非本部本科 |
| `campus-mismatch` | 保存的会话属于别的校区 |

**实测范围**

只在本部本科的链路上实现，其它校区明确返回 `unsupported-campus`。当前环境里能拿到的
本部会话已过期（真实教务返回 401 / `页面过期`），因此**还没有用有效会话做过线上比对**；
已用构造的教务 HTML 与本地假教务覆盖解析、参数、筛选、并发上限与结果顺序、部分失败、
落盘缓存 / 会话过期回落 / 损坏自愈 / 条数上限 / 按学期清理与失败原因，仍需要一次有效
会话按「3 个时段 × 2 个教学楼」核对。真实会话失效时返回 `session-expired`、不会退化成
空数组，这一点已用真实端点验证。

### 教室使用情况（只读，统一入口）

`hita_room_usage` 与 `GET /api/hita/room-usage` 是**统一入口**，两种模式共用同一份
分页抓取与同一套缓存：

- 带 `rooms` → `mode:"room-usage"`：按教室反查某天逐块的占用、课程与教师；
- 不带 `rooms` → `mode:"free-rooms"`：按 `beginSection` / `endSection` 查该时段空闲教室，
  返回结构与 `hita_empty_rooms` 完全一致。

`hita_empty_rooms` 与 `GET /api/hita/empty-rooms` 保留为**兼容别名**，委托给同一份实现
（`actions.roomUsage` / `actions.freeRooms`），返回里多一个 `mode` 字段，行为不变。
页面入口仍在「更多功能 → 空教室查询 / 教室使用状况」，两张卡并列但互不影响。

**为什么能复用网格**

教务的 `POST /kjscx/queryKjs` 本来就返回「某教学楼 × 某周 × 42 格」的完整占用网格
（7 天 × 6 个两节块，`kjs_icon01` = 占用）。空教室查询是「按星期 + 节次从网格里筛空格」，
教室使用状况是「按教室名定位教学楼，取整周网格后切出目标教室那一行」。因此：

- 同楼多间教室**只发一次** `queryKjs`；跨楼按楼各一次；
- 不需要 `场地` 下拉（`pageCddm` 留空，与上游 `BenbuEASWebSource` 一致）；
- 解析、42 格结构、图标判据与空教室共用同一份 `parseEmptyClassroomHtml`。

**代码分层**

- `lib/room-usage.js`：参数校验（`validateRoomUsageQuery`）、教室名解析
  （`parseRoomInput` / `parseRoomList`）、教学楼匹配（`matchBuildings`）、网格切行
  （`findGridRoom` / `canonicalRoomToken`）、本地课表叠加（`courseForSlot`）、
  抓取与缓存（`fetchRoomUsage`）。
- `lib/empty-rooms.js` 导出可共用的最小接口：`validateClassroomBase`（日期 / 校区 /
  学期 / 教学周）、`fetchBuildings`、`fetchBuildingRooms`、缓存读写
  （`readCacheEntry` / `writeCacheEntry` / `removeCacheEntry` / `makeCacheEntry` /
  `cacheResponse` / `notice` 文案）。缓存上限、按学期清理、损坏自愈仍然只有一份实现。
- `lib/routes.js`：`actions.roomUsage` 与 `GET /api/hita/room-usage`；
- `lib/tools.js`：`hita_room_usage`；
- `client.js`：更多功能卡片 + 页面 + 三态结果区。

**参数与教室名**

- `date` 必填；`beginSection` / `endSection` 默认 1 / 12，取 1-12 且 end ≥ begin；
- `campus` 默认当前学期校区，只支持 `benbu`；
- `rooms` 可选（统一入口）：字符串（逗号 / 顿号 / 分号分隔）或数组，一次最多 8 间；
  不传或传空串就走空闲教室模式，此时 `beginSection` / `endSection` 必填、可选 `building`；
- 教室名先去掉空格与各种横线，再拆「楼名提示 + 房间号」：
  `正心603` → `正心` + `正心603`；`正心楼-正心603` → `正心楼` + `正心603`；
  `二区主楼101` → `二区主楼` + `二区主楼101`。
- 楼名先精确匹配楼名/代码，再按「去掉楼 / 教学楼后缀」做前缀匹配（`正心` → `正心楼`）；
  多个候选返回 `ambiguous-building`，没有候选返回 `unknown-building` 并带回真实楼名列表。
- 没有房间号（`游泳馆二楼泳道`）在参数校验阶段就返回 `unknown-room`，不会先打教务。
- 网格里找不到这间教室时才报 `unknown-room`，并且文案会写明**这栋楼的 N 页教室表已经
  全部读完，不是分页没取到**；分页没取到走的是 `incomplete` / `http-error` 并带 `page`，
  两者不会混为一谈。
- 教室行匹配会把网格行名、课程教室名都归一成「只留房间号」再比较：
  `正心603` / `正心楼-正心603` / `一校区-正心楼-正心603` 都落到 `603`。

**三态与课表叠加**

- 每个两节块用 `availabilityOf` 判定：有占用 → `occupied`，有未知 → `unknown`，
  都没有 → `free`。网格粒度就是两节块，`begin/end` 只筛「相交的块」，不能拆开判断；
  `timeRange` 是该块真实起止时刻。
- `occupied` 时从 `state.courses` 找「同教室 + 同星期 + 周次命中 + 节次相交」的课，
  补 `course` / `teacher` / `weeks`，标 `source:"timetable"`；多份课表里的同一条课按
  内容去重。匹配不到就不编，标 `source:"grid-only"`。
- 占用以教务网格为准，本地课表不参与判定；它只回答「被什么课占」。
- 拿不到网格（无会话 / 会话过期 / 网络）时：有同参数缓存先回落缓存；没有缓存则
  `ok:false` + `reason`，同时把每块标 `unknown`，**不返回空数组冒充全天空闲**。

**接口与工具**

```
GET /api/hita/room-usage?date=2026-10-12&rooms=正心603,致知21&campus=benbu
GET /api/hita/room-usage?date=2026-10-12&rooms=正心603&begin=1&end=12&force=1
GET /api/hita/room-usage?date=2026-12-09&begin=1&end=2&building=正心楼&force=1
```

工具 `hita_room_usage` 参数：`date` 必填；`rooms` / `beginSection` / `endSection` /
`building` / `campus` / `force` 可选。返回按教室分组：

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
  "dataFrom": { "fetchedAt": "2026-10-12T05:12:00.000Z", "queryDate": "2026-10-12",
    "campus": "benbu", "sessionSavedAt": "2026-10-12T04:50:00.000Z" }
}
```

`status` 只有 `occupied` / `free` / `unknown`；`source`（顶层）仍只会是 `live` / `cache`，
缓存命中时的 `stale` / `sessionExpired` / `dataFrom` / `notice` 与空教室完全同义。
`mode` 标明走的是哪种模式（`room-usage` / `free-rooms`）；`free-rooms` 的返回结构与
`hita_empty_rooms` 完全一致，只是多了 `mode`。
部分教学楼失败时：成功的楼照常返回，失败楼的教室逐块 `unknown` 并带 `reason` /
`message`，整体 `ok:true` + `partial:true` + `warnings`，结果**不写缓存**；全部楼失败才
整体 `ok:false`。

**共用缓存**

- 与空教室写同一个 `empty-rooms-cache.json`（独立文件、原子写、最近 200 条、按学期清理、
  损坏自愈），键为 `room-usage\0学期\0日期\0起节\0止节\0校区\0教室列表`，
  与空教室的查询键不会互相覆盖；`clearEmptyRoomsCache()` 同时清两者的进程内缓存。
- 教室使用状况 TTL 60 秒；成功才写缓存，部分失败会删掉该键的旧缓存，下一次重试。
- 缓存条目结构仍是 `{ ok:true, rooms:[...] }`，所以两种查询共用同一份 `normalizeCacheEntry`
  与 `cloneResult`；`cloneResult` 会深拷贝 `slots` 与 `weeks`，调用方修改结果不会污染缓存。
- 没有会话 / 会话过期 / 网关失效 / 断网时，有缓存先回落并带 `notice`；没有缓存如实失败。

**页面（更多功能 → 教室使用状况）**

- 表单：日期、起始节 / 结束节（默认 1 / 12）、校区、教室文本框（逗号分隔，接受三种写法）。
  非 `benbu` 时明确提示并禁用查询；空教室列表、超过 8 间、日期非法、结束节小于起始节
  都在前端就地提示。
- 结果：每间教室一张卡，逐块显示「第几节 + 时刻 + 状态」；占用格带课程 / 教师 / 周次，
  `grid-only` 与 `unknown` 各自有可读说明。顶部显示日期 / 第几周、教室数、来源与抓取时间；
  缓存 / 过期横幅、重新登录、网络失败重试与空教室页一致。
- 只读：页面只调 `GET /api/hita/room-usage`，不写 `state.json`、不写快照、不触发导入。

**未实测**

- 当前环境的本部会话已过期（真实教务返回 401 / `页面过期`），**没有用有效会话做线上成功比对**；
  成功路径用本地假教务覆盖，真实端点只验证了「会话失效不退化」。
- 分页本身用**一次新鲜会话**在真实教务上单独核对过（`pageNo` / `pageSize` / `pageCount`
  组合能取到第 2 页、缺 `pageCount` 回 0 行、`pageSize` 被服务端照办），8 栋楼的
  `pageCddm` 下拉教室名清单与网格行名集合完全一致（missing = extra = 0），因此用它做
  完整性交叉校验不会误报；但**修好之后的整条链路**（工具 / HTTP / 页面）没有在有效会话下
  端到端跑过。
- 沿用空教室已核对的请求参数与上游 `BenbuClassroomParser` 的 42 格结构；`场地` 下拉是否
  真能选单间**未实测**，本实现不依赖它。
- 网格按两节块给状态，无法回答「同一块里第 1 节有课、第 2 节没课」这种更细的差异。

### 回退

每次导入**前**自动存一份快照（`~/.dsh/<profile>/hita/snapshots/`，保留最近 8 份）。

- 快照只含 **课程 / 考试 / 成绩 / 学期** —— 回退不会把导入之后新写的计划与目标一起抹掉；
- 回退**本身也存一份**「回退前」快照，回退错了还能再退回来；
- 列表里能看到每份快照的时间、来源与条目数，可以回退到任意一份，不只是最近一份。

## 数据放在哪

`~/.dsh/<profile>/hita/state.json`（命中 `DSH_PROFILE_DIR` 时直接用该目录）。
页面导入状态栏的「详情」里常显完整路径与命中的规则。写入是原子替换 + 串行队列：
页面自动保存和智能体写入同时发生也不会留下半个 JSON。

同一目录下的 `empty-rooms-cache.json` 是空闲教室与教室使用状况共用的独立缓存（原子写、最近 200 条、
按学期清理、损坏自愈），不属于 `state.json` 的业务数据；删掉它只会让下一次查询回源。

## 导入既有数据

「今日 → 导入状态 → 导入」与课表页的「导入」是同一个对话框。

- **登录并导入（联网）**：拉起浏览器让你手动登录一次，插件取回会话后直接请求教务，
  拿此刻的课程、考试与成绩。重复导入按「课名 + 星期 + 起始节」去重，
  手工加的课与手工补录的成绩不会被覆盖。
- **从课表文件导入**：`.xls` / `.xlsx` / `.csv` / `.txt`，不依赖浏览器也不联网。
  课表网格（星期一…星期日 × 第1,2节）和「课程名称 / 星期 / 节次 / 周次」清单都认，
  导入页里可以下载四种格式的模板。
- **从日历文件导入**：不依赖任何浏览器，也不联网。

考试导入时会从「2026年11月27日(第13周 星期五)10:00-11:30」这类中文时间里拆出
日期、起止时刻与节次跨度；拆不出来就留空，那场考试仍然进「考试」页（归到「日期未识别」），
不会因为格式变了就消失。

考试的**类型**（期末 / 期中 / 补考）以本次查询的「考试时间段」为准，不信页面里那一列 ——
教务偶尔会把期中场次也写成「期末」，按页面文字优先会让期中考全部显示成期末。

## 成绩怎么算

- **教务原值只读**：`score` 保留原文（92 / 优秀 / A），不覆写。
- **加权学分绩**只统计勾了「参与学分绩」的课程：`Σ(分数 × 学分) / Σ学分`。
- **等级制成绩**（优秀、良好、A、通过…）折算成区间中点参与计算，并在表格里标 `(估)`，
  页面会写明「含 N 门等级制折算（估算）」，不会让人误以为全是教务原值。
- 一门参与课程都没有时显示 `—` 与「算不了」，而不是假装 0。

## 已知边界

- 课表时间轴**按校区各自**的节次表（本部 08:00 / 深圳 08:30 / 威海第 3 节 10:05），
  导入时统一用 `campuses.retime` 重算；教务自带起止时间时以它为准。
- 深圳走的是 Web 教务（Cookie 会话），**不走** `mjw.hitsz.edu.cn` 那套要账号密码换
  bearer token 的 App API —— 后者要插件自己提交密码，是另一种信任模型。
- 威海的直连分支在公网无法验证（`jwts.hitwh.edu.cn` 解析到内网地址），
  只能靠校园网实测；反代分支与上游同构。
- 资讯抓取依赖 `today.hit.edu.cn` 与 `news.hit.edu.cn` 的页面结构。上游改版时页面会显示
  「没抓到条目」而不是静默空白；解析规则在 `lib/news.js` 一处。
- 「今日」页的计划是**当天**（按日期）与**每周几**（按重复）两类计划的并集。
- 联网导入要一个能跑起来的 Edge 或 Chrome；只用独立临时 profile，不碰你日常浏览器的会话。
- 教务里还没出分的课程不会进成绩表，不会去猜一个绩点。
- **空闲教室与教室使用状况只支持本部本科**，且日期必须落在 `state.term` 的开学日与总周数之内；学期信息
  不准时先改学期设置或重新导入。不传 `building` 时会并发查询全部教学楼（8 栋分两波），
  单栋失败不算整体失败；成功结果同时进内存与 `empty-rooms-cache.json`（单栋 / 指定教学楼
  60 秒、全部教学楼 10 分钟，最近 200 条，按学期清理），`force` 可绕过缓存真实请求一次。
  缓存命中时响应一定带 `source` / `dataFrom` / `notice`；会话过期时回落到缓存并显式标注，
  没有缓存则如实失败。容量读不到就是 `null`，页面里认不出的时段状态会被排除。
