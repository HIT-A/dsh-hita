# 上游参考（HIT-A 组织）

这个目录**不是插件运行时依赖**，只是把这次多校区改造所依据的上游实现留在手边，
方便以后核对字段名与判据。删掉不影响任何功能。

## 来源

全部来自 `https://github.com/HIT-A/HITA_Android`（`main` 分支），
2026-11 拉取。文件名里的 `__` 是原路径的 `/`。

| 文件 | 用来核对什么 |
|---|---|
| `...CAMPUS_ARCHITECTURE.md` | 三校区数据源的组织方式（策略模式 + 统一接口） |
| `...CampusDefaultSchedule.kt` | **三校区本科生作息**（本部 08:00 / 深圳 08:30 / 威海 10:05） |
| `...ShenzhenTimetableWebSource.kt` | 深圳课表与已选课程的接口、表单字段 |
| `...ShenzhenAcademicWebSource.kt` | 深圳学期 / 成绩 / GPA 的接口与参数 |
| `...ShenzhenCourseCatalogParser.kt` | 深圳学期下拉框的解析规则 |
| `...ShenzhenWebAcademicParser.kt` | 深圳课表 / 考试 / 空教室的 JSON 字段 |
| `...ShenzhenWebScoreParser.kt` | 深圳成绩的字段名（`xscj` / `xf` / `kcxz`） |
| `...ShenzhenWebAuthenticationClassifier.kt` | **深圳会话失效的判据**（302 落点 + `code` 401/403/2005） |
| `...ScoreSummaryParser.kt` | 深圳 GPA 的字段名（`PJXFJ` / `GPA` / `PJXFJ_PM` / `ZRS`） |
| `...WeihaiEASWebSource.kt` | 威海课表 / 考试（`/kscx/queryKcForXs`）/ 成绩的接口 |
| `...WeihaiUndergraduateLogin.kt` | 威海本科的会话验证（**能解析出学期下拉框**才算登录） |
| `...WeihaiEasEntryPolicy.kt` | **威海入口选择**（直连优先、回落 WebVPN） |
| `...WeihaiTermPolicy.kt` | 威海学期代码的解析（`2025-20262` / 空 value 退回文案） |
| `...WeihaiGraduateEASWebSource.kt` / `...WeihaiGraduateSessionPolicy.kt` | 威海研究生入口（本次未接入，留作参考） |
| `...EASWebSource.kt` | 深圳 App API（`mjw.hitsz.edu.cn/incoSpringBoot`，本次**未使用**） |
| `...EASWebSource.kt` / `...AbstractEASWebSource.kt` | 旧版 HTML 教务的公共实现（本部/威海同源） |
| `...WebLoginSuccessPolicy.kt` | 登录成功判定与 aTrust 门户的识别规则 |
| `...EasWebCredentialPolicy.kt` | 各校区登录表单所在的域（用于判断「是否还在认证页」） |
| `...EASToken.kt` / `...TermItem.kt` | 会话模型与学期模型（代码格式的定义处） |
| `docs__weihai-eas-network-entry.md` | 威海入口的实测记录（DNS、WebVPN 机制、四个入口的性质） |
| `docs__login-session-persistence.md` | 会话持久化的注意事项 |

## 与插件实现的对应关系

| 插件文件 | 对应上游 |
|---|---|
| `lib/campuses.js` | `CampusDefaultSchedule` + `EASToken.hasShenzhenWebSessionCookies` + `WeihaiEasEntryPolicy` |
| `lib/http.js` | 各 `*WebSource` 里的请求层（Cookie 罐、网关判定、超时） |
| `lib/registrar.js` | `BenbuEASWebSource` / `AbstractEASWebSource` |
| `lib/registrar-shenzhen.js` | `ShenzhenTimetableWebSource` + `ShenzhenAcademicWebSource` + `ShenzhenWebAcademicParser` |
| `lib/registrar-weihai.js` | `WeihaiEASWebSource` + `WeihaiUndergraduateLogin` + `WeihaiTermPolicy` |
| `lib/browser-login.js` | `WebLoginSuccessPolicy` + `WebViewLoginActivity` 的阶段判定 |

## 刻意没照抄的地方

- **深圳的 App API 不用**：它要插件自己提交账号密码换 `bearer` token，
  与「密码只经过学校页面」的前提冲突。插件走 Web 教务（Cookie 会话）。
- **威海研究生入口没接**：`yjsgl.hitwh.edu.cn` 公网 NXDOMAIN，无法验证；
  接了也只能靠猜。需要真机再补。
- **深圳的选课 / 培养方案 / 空教室**没接：不属于「导入课表/考试/成绩」的范围。
