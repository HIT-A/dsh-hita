/**
 * dsh-hita · 深圳校区教务（第六版）
 *
 * 深圳与本部**不是同一套系统**。本部是 iVPN 网关后面的旧版 HTML 教务
 * （`/kbcx/queryGrkb` 返回表格）；深圳是独立部署的新教务，同一套地址下同时提供
 * 两个面：
 *
 * | 面 | 地址 | 认证 | 本次用不用 |
 * |---|---|---|---|
 * | App API | `mjw.hitsz.edu.cn/incoSpringBoot` | `Basic` → `bearer <access_token>` | **不用**（要账号密码换 token） |
 * | Web 教务 | `jw.hitsz.edu.cn`（校外经 aTrust 反代到 `jw-hitsz-edu-cn.hitsz.edu.cn`） | Cookie 会话 | 用 |
 *
 * 选 Web 面的理由与本插件整体一致：密码只经过学校自己的页面，插件只拿到
 * 浏览器里那份 Cookie。App API 需要插件自己提交密码，那是另一种信任模型，
 * 不在这个插件的范围内。
 *
 * 接口与字段全部对齐 `HIT-A/HITA_Android`：
 * - 学期 `/component/queryXnxq`、`/component/queryxnxqdata`（`ShenzhenAcademicWebSource`）
 * - 课表 `/xszykb/queryxszykbzong`（`ShenzhenTimetableWebSource.requestWebTimetable`）
 * - 已选课程 `/Xsxk/queryYxkc?sf_request_type=ajax`（`shenzhenSelectedSubjectsForm`）
 * - 考试 `/kscxtj/queryXsksByxh`（`EASWebSource.getExamItems`）
 * - 成绩 `/cjgl/grcjcx/grcjcx`、`/cjgl/grcjcx/qzcjcx`、`/cjgl/grcjcx/getgpa`
 *
 * 三处必须照抄、抄错就白读的细节：
 *
 * 1. **`RoleCode: 01` + `X-Requested-With: XMLHttpRequest` + `Origin/Referer`**。
 *    新教务按这几个头分流，缺了不是 403，而是**回一个登录页 200** ——
 *    下游解析成「0 条」，看起来像「这学期没课」。
 * 2. **会话失效不返回「页面过期」**，而是 302 到
 *    `/authentication/require`、`/session/invalid` 或 `ids.hitsz.edu.cn`。
 *    所以要 `follow: false` 自己看 Location，跟着跳只会拿到登录页 HTML。
 * 3. **学期代码是「学年 + 学期位」拼起来的**（`2025-2026` + `2` → `2025-20262`），
 *    与本部 `2026-20271` 同形但**不保证**同一学期编号；比对学期必须用完整代码。
 */

import { newId, PALETTE } from './store.js';
import { Jar, request } from './http.js';
import {
  normalizeCampus, resolveShenzhenBase, SHENZHEN_DIRECT_BASE, SHENZHEN_PROXY_BASE,
  sectionTimes, sectionIndexAt, sectionSpanAt, minutesOf,
} from './campuses.js';

/** 登录/认证类落点：命中即会话失效（对齐 `ShenzhenWebAuthenticationClassifier`）。 */
const LOGIN_MARKERS = [
  '/authserver/login',
  '/authentication/require',
  '/session/invalid',
  '/controller/v1/public/verify',
  'ids.hitsz.edu.cn',
  'ids.hit.edu.cn',
  'trust.hitsz.edu.cn',
];

/** 会话失效的 JSON 业务码（对齐 `ShenzhenWebAuthenticationClassifier.isExpired`）。 */
const EXPIRED_CODES = new Set([401, 403, 2005]);

/** 会话失效的正文标记。 */
const EXPIRED_TEXT = [
  '未登录', '重新登录', '页面过期', '会话已失效', '登录页', '身份认证',
  'not logged', 'login required', 'unauthorized', 'token expired', 'invalid token',
];

/* ------------------------------------------------------------------ 基础 */

/**
 * 请求头。`RoleCode: 01` 是学生身份；`06` 是 App API 用的，两个面不能混。
 * @param {string} base
 */
function headers(base) {
  return {
    accept: '*/*',
    'accept-language': 'zh-CN,zh;q=0.9',
    RoleCode: '01',
    'X-Requested-With': 'XMLHttpRequest',
    Origin: base,
    Referer: `${base}/authentication/main`,
  };
}

/**
 * 发一次请求并判活。
 *
 * 返回 `{ ok, body, reason }`：`ok:false` 时 `reason` 只可能是会话类
 * （`gateway-login` / `session-expired`）或网络类（`network-error` / `http-error`），
 * 与本部那边同一套词表 —— 上层的「要不要拉浏览器」逻辑不用改。
 */
async function call(jar, base, path, options = {}) {
  let url = base + path;
  let method = options.method ?? 'GET';
  let body = options.json !== undefined ? options.json : options.form;

  /** 应用内跳转最多跟 3 跳：`/cas` → 教务首页最多两跳，再多就是环。 */
  for (let hop = 0; hop < 3; hop++) {
    const target = new URL(url);
    const response = await request(jar, target.origin, `${target.pathname}${target.search}`, {
      method,
      ...(body === undefined ? {} : (options.json !== undefined ? { json: body } : { form: body })),
      headers: { ...headers(target.origin), ...(options.headers ?? {}) },
      follow: false,
      // 深圳走 aTrust，不走 iVPN 那套 `verify` 跳转脚本。
      gatewayCheck: false,
      timeoutMs: options.timeoutMs,
    });

    if (response.gateway === 'network-error') {
      return { ok: false, reason: 'network-error', detail: response.detail };
    }
    if (response.gateway === 'redirect') {
      const location = String(response.location ?? '');
      if (isLoginLocation(location)) return { ok: false, reason: 'session-expired', message: location };
      if (location === '') return { ok: false, reason: 'http-error', message: '空跳转' };
      // 应用内跳转：GET 跟过去，请求体不再转发（与浏览器 302 语义一致）。
      url = new URL(location, url).toString();
      method = 'GET';
      body = undefined;
      continue;
    }
    if (response.status < 200 || response.status >= 300) {
      if (isExpiredBody(response.body)) {
        return { ok: false, reason: 'session-expired', message: `HTTP ${response.status}` };
      }
      return {
        ok: false,
        reason: 'http-error',
        message: `HTTP ${response.status}`,
        detail: String(response.body ?? '').slice(0, 200),
      };
    }
    if (isExpiredBody(response.body)) {
      return { ok: false, reason: 'session-expired', message: '深圳教务要求重新认证' };
    }
    return { ok: true, body: response.body };
  }
  return { ok: false, reason: 'http-error', message: '深圳教务跳转过多（3 跳），可能是会话在环里打转。' };
}

/** 落点是不是登录/认证页。 */
export function isLoginLocation(location) {
  const lower = String(location ?? '').toLowerCase();
  if (lower === '') return false;
  return LOGIN_MARKERS.some((marker) => lower.includes(marker));
}

/**
 * 正文是否在说「会话没了」。
 *
 * 分两种：JSON 里带 `code: 401/403/2005`，或 HTML 里出现登录页文案。
 * 只认结构化信号，不做「页面大小」这类猜测 —— 猜错会把「这学期没课」
 * 报成「重新登录」，用户会一直重登。
 */
export function isExpiredBody(body) {
  const raw = String(body ?? '');
  if (raw.trim() === '') return false;
  const json = tryJson(raw);
  if (json !== null) {
    const code = Number(json.code ?? json.status ?? NaN);
    if (Number.isFinite(code) && EXPIRED_CODES.has(code)) return true;
    const message = [json.msg, json.message, json.content, json.error_description]
      .map((v) => (typeof v === 'string' ? v : ''))
      .join(' ');
    return EXPIRED_TEXT.some((marker) => message.toLowerCase().includes(marker.toLowerCase()));
  }
  const lower = raw.toLowerCase();
  // 只有很短的一页才按「登录页」判，避免把正常页面里的「登录」字样误伤。
  if (raw.length > 20000) return false;
  return EXPIRED_TEXT.some((marker) => lower.includes(marker.toLowerCase()));
}

function tryJson(raw) {
  try {
    const value = JSON.parse(raw);
    return value !== null && typeof value === 'object' ? value : null;
  } catch {
    return null;
  }
}

/* ------------------------------------------------------------------ 解析 */

/** 从任意形状里抠出记录数组（对齐 `ShenzhenWebAcademicParser.rowsElement`）。 */
function rowsOf(node) {
  if (node === null || node === undefined || typeof node !== 'object') return [];
  if (Array.isArray(node)) return node.filter((row) => row !== null && typeof row === 'object' && !Array.isArray(row));
  if (Array.isArray(node.list)) return rowsOf(node.list);
  if (Array.isArray(node.content)) return rowsOf(node.content);
  if (node.content !== null && typeof node.content === 'object' && Array.isArray(node.content.list)) {
    return rowsOf(node.content.list);
  }
  for (const key of ['data', 'rows', 'result', 'resultData', 'kbjclist', 'pageInfo']) {
    const nested = node[key];
    if (Array.isArray(nested)) {
      const rows = rowsOf(nested);
      if (rows.length > 0) return rows;
    } else if (nested !== null && typeof nested === 'object') {
      const rows = rowsOf(nested);
      if (rows.length > 0) return rows;
    }
  }
  return [];
}

/** 取第一个非空字符串字段（字段名大小写两种都认）。 */
function pick(row, ...keys) {
  for (const key of keys) {
    const value = row?.[key];
    if (value === null || value === undefined) continue;
    if (typeof value === 'object') continue;
    const text = String(value).trim();
    if (text !== '' && text.toLowerCase() !== 'null') return text;
  }
  return '';
}

/** 数字字段。 */
function num(row, ...keys) {
  const text = pick(row, ...keys);
  if (text === '') return null;
  const value = Number(text);
  return Number.isFinite(value) ? value : null;
}

/**
 * 周次。
 *
 * 深圳给的是**位串**（`011111111111000…`，第 1 位是占位）；也有给
 * 「1-16周」「1,3,5」的。两种都要认 —— 只认一种会让另一学期的课全周次为空，
 * 界面按「全学期」画，看起来像周次没读到。
 */
export function parseWeeks(raw) {
  const text = String(raw ?? '').replace(/\s+/g, '');
  if (text === '') return [];
  if (text.length >= 3 && /^[01]+$/.test(text)) {
    const weeks = [];
    for (let i = 1; i < text.length && i <= 33; i++) {
      if (text[i] === '1') weeks.push(i);
    }
    return weeks;
  }
  const set = new Set();
  for (const m of text.matchAll(/(\d+)(?:\s*[-－–—~～至到]\s*(\d+))?/g)) {
    const start = Number(m[1]);
    const end = m[2] === undefined ? start : Number(m[2]);
    if (!Number.isInteger(start) || start < 1 || start > 33) continue;
    if (!Number.isInteger(end) || end < start) {
      set.add(start);
      continue;
    }
    for (let w = start; w <= Math.min(end, 33); w++) set.add(w);
  }
  return [...set].sort((a, b) => a - b);
}

/**
 * 星期。优先 `XQJ`，退回到 `KEY`（`xq1_jc3_…`）里的数字。
 * 两个都拿不到就跳过这一行 —— 不给它随便安一天，那会画出错误的课表。
 */
function weekdayOf(row) {
  const direct = num(row, 'XQJ', 'xqj');
  if (direct !== null && direct >= 1 && direct <= 7) return direct;
  const key = pick(row, 'KEY', 'key');
  const m = /^xq(\d+)_jc/i.exec(key);
  if (m !== null) {
    const value = Number(m[1]);
    if (value >= 1 && value <= 7) return value;
  }
  return null;
}

/** 把 `KSJC/JSJC` 或 `DJ` 三段换算成起止节。 */
function sectionsOf(row) {
  const begin = num(row, 'KSJC', 'ksjc');
  const end = num(row, 'JSJC', 'jsjc');
  if (begin !== null && end !== null && begin >= 1 && end >= begin) {
    return { beginSection: begin, sectionCount: end - begin + 1 };
  }
  const dj = num(row, 'DJ', 'dj');
  if (dj !== null && dj >= 1) {
    // DJ 是「第几大节」，深圳一大节两小节。
    return { beginSection: (dj - 1) * 2 + 1, sectionCount: 2 };
  }
  return null;
}

/** HTML 片段 → 纯文本行（`SKSJ` 里带 `<br>`）。 */
function linesOf(raw) {
  return String(raw ?? '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .split('\n')
    .map((line) => line.replace(/&nbsp;?/gi, ' ').trim())
    .filter((line) => line !== '');
}

/** 方括号里的内容。 */
function bracketsOf(lines) {
  const out = [];
  for (const line of lines) {
    for (const m of line.matchAll(/[[【]([^\]】]+)[\]】]/g)) out.push(m[1].trim());
  }
  return out;
}

const looksLikeWeeks = (v) => /周|week/i.test(v);
const looksLikePeriods = (v) => /节/.test(v) || /^\d+\s*[-—]\s*\d+$/.test(v);
const looksLikeRoom = (v) => /^[A-Za-z]{1,4}\d{2,4}$/.test(v) || /教学楼|大学城|体育馆|主楼|实训楼|经管楼|^[A-Za-z]\s*\d+/.test(v);

/**
 * 学期列表。
 *
 * 两个接口都给：`/component/queryXnxq` 是选课模块的完整下拉（含刚开放的下学期），
 * `/component/queryxnxqdata` 是旧入口。前者认不出时退后者 —— 上游注释说这是
 * 「部署在滚动升级期间」的兼容分支，照抄。
 */
export function parseTerms(body) {
  const json = tryJson(body);
  if (json === null) return [];
  const rows = collectTermRows(json);
  const terms = [];
  const seen = new Set();
  for (const row of rows) {
    const year = pick(row, 'XN', 'xn');
    const term = pick(row, 'XQ', 'xq');
    if (year === '' || term === '') continue;
    const code = `${year}${term}`;
    if (seen.has(code)) continue;
    seen.add(code);
    const yearName = pick(row, 'XNMC', 'xnmc') || year;
    const termName = pick(row, 'XQMC', 'xqmc', 'XNXQMC', 'xnxqmc');
    terms.push({
      code,
      label: [yearName, termName].filter((p) => p !== '').join(' ') || code,
      current: pick(row, 'SFDQXQ', 'sfdqxq') === '1',
      year,
      term,
    });
  }
  return terms;
}

/** 递归找「有学年+学期」的行（学期接口外层形状不统一）。 */
function collectTermRows(node, out = [], depth = 0) {
  if (depth > 6 || node === null || typeof node !== 'object') return out;
  if (Array.isArray(node)) {
    for (const item of node) collectTermRows(item, out, depth + 1);
    return out;
  }
  const year = pick(node, 'XN', 'xn');
  const term = pick(node, 'XQ', 'xq');
  if (year !== '' && term !== '') {
    out.push(node);
    return out;
  }
  for (const value of Object.values(node)) {
    if (value !== null && typeof value === 'object') collectTermRows(value, out, depth + 1);
  }
  return out;
}

/**
 * 已选课程（拿教师、学分、课程性质）。
 *
 * 课表接口只给任务号 `RWH` 与一段 `SKSJ` 文本，课程名/教师/学分都在这里。
 * 拿不到也能导入（退回从 `SKSJ` 里读课程名），只是少了元数据。
 */
export function parseSubjects(body) {
  const json = tryJson(body);
  if (json === null) return [];
  const rows = rowsOf(json.yxkcList ?? json);
  const subjects = [];
  for (const row of rows) {
    const code = pick(row, 'kcdm', 'KCDM');
    const name = pick(row, 'kcmc', 'KCMC');
    if (code === '' && name === '') continue;
    subjects.push({
      key: pick(row, 'rwh', 'RWH'),
      code,
      name,
      teacher: pick(row, 'dgjsmc', 'DGJSMC', 'jsmc', 'JSMC'),
      credit: pick(row, 'xf', 'XF'),
      nature: pick(row, 'kcxzmc', 'KCXZMC', 'kcxz'),
      category: pick(row, 'kclbmc', 'KCLBMC'),
      school: pick(row, 'kkyxmc', 'KKYXMC'),
    });
  }
  return subjects;
}

/**
 * 课表。
 *
 * 一行一个「时间块」，可能带 `SKSJ` 里的多行文本：
 *
 *   第一行：课程名（或 `【实验】…`）
 *   方括号：周次 / 节次 / 教室
 *
 * 与上游 `parseTimetable` 同一条思路：**先按 `RWH` 找已选课程的元数据**，
 * 找不到才从文本里读名字。这样课程名不会变成「A309」这种教室串。
 */
export function parseTimetable(body, subjects, campus = 'shenzhen') {
  const json = tryJson(body);
  if (json === null) return [];
  const rows = rowsOf(json);
  const meta = new Map();
  for (const subject of subjects) {
    if (subject.key !== '') meta.set(subject.key, subject);
    if (subject.code !== '') meta.set(subject.code, subject);
  }
  const times = sectionTimes(campus);

  const courses = [];
  const seen = new Set();
  for (const row of rows) {
    const sections = sectionsOf(row);
    const weekday = weekdayOf(row);
    if (sections === null || weekday === null) continue;
    const weeks = parseWeeks(pick(row, 'ZC', 'zc'));
    if (weeks.length === 0) continue;

    const task = pick(row, 'RWH', 'rwh');
    const lines = linesOf(pick(row, 'SKSJ', 'sksj'));
    const known = meta.get(task) ?? null;
    const rawName = (known?.name ?? '') !== '' ? known.name : (lines[0] ?? '');
    if (rawName === '' || rawName === '备注' || rawName === '说明') continue;

    const brackets = bracketsOf(lines);
    const teacherFromLine = rawName.startsWith('【实验】')
      ? ''
      : (brackets.find((v) => !looksLikeWeeks(v) && !looksLikePeriods(v) && !looksLikeRoom(v)) ?? '');
    const roomFromLine = [...brackets].reverse().find((v) => !looksLikeWeeks(v) && !looksLikePeriods(v) && v !== teacherFromLine) ?? '';

    const key = `${rawName}|${weekday}|${sections.beginSection}`;
    if (seen.has(key)) continue;
    seen.add(key);

    const lastIndex = Math.min(11, sections.beginSection + sections.sectionCount - 2);
    courses.push({
      id: newId('c'),
      name: rawName,
      teacher: known?.teacher || teacherFromLine,
      classroom: roomFromLine,
      dayOfWeek: weekday,
      beginSection: sections.beginSection,
      sectionCount: sections.sectionCount,
      startTime: times[sections.beginSection - 1]?.[0] ?? '',
      endTime: times[lastIndex]?.[1] ?? '',
      weeks,
      color: PALETTE[courses.length % PALETTE.length],
      note: pick(row, 'KCWZSM', 'kcwzsm'),
      source: 'jwts',
      /** 深圳新教务的默认作息与本部和威海都不同，网格按这个画。 */
      campus,
    });
  }
  return courses;
}

/**
 * 考试。
 *
 * 字段：`KCMC` 课程名 / `KSRQ` 日期（可能是 `2026-03-09T00:00:00+08:00`）/
 * `KSJTSJ` 时段 / `KSSJDMC` 类型 / `JXLMC`+`JXCDMC` 考场 / `ZWH` 座位。
 *
 * 一条都读不出时返回 `null`（= 页面认不出），而不是空数组 ——
 * 「你没考试」和「解析坏了」必须分开，否则用户以为教务没排考。
 */
export function parseExams(body, term = '', campus = 'shenzhen') {
  const json = tryJson(body);
  if (json === null) return null;
  const rows = rowsOf(json);
  if (rows.length === 0) return [];
  const times = sectionTimes(campus);
  const exams = [];
  for (const row of rows) {
    const name = pick(row, 'KCMC', 'kcmc');
    if (name === '') continue;
    const date = normalizeDate(pick(row, 'KSRQ', 'ksrq'));
    const span = parseSpan(pick(row, 'KSJTSJ', 'ksjtsj'));
    const room = [pick(row, 'JXLMC', 'jxlmc'), pick(row, 'JXCDMC', 'jxcdmc', 'CDMC', 'cdmc')]
      .filter((part) => part !== '')
      .join(' ');
    const seat = pick(row, 'ZWH', 'zwh');
    exams.push({
      id: newId('e'),
      name,
      type: pick(row, 'KSSJDMC', 'kssjdmc') || '考试',
      time: [pick(row, 'KSRQ', 'ksrq'), pick(row, 'KSJTSJ', 'ksjtsj')].filter((p) => p !== '').join(' '),
      date,
      start: span.start,
      end: span.end,
      /** 节次按校区作息算；算不出就留 0（界面按全天画）。 */
      beginSection: span.start === '' ? 0 : sectionOf(times, span.start),
      sectionCount: span.start === '' ? 0 : spanCount(times, span),
      room,
      seat,
      term,
    });
  }
  return exams;
}

/**
 * 节次换算直接复用校区注册表那一份。
 *
 * 早先这里自己写了一遍 `sectionOf` / `spanCount`，与 `campuses.js` 的
 * `sectionIndexAt` / `sectionSpanAt` 是同一套算法的两份拷贝 —— 两份迟早会分叉，
 * 而分叉的表现是「考试画在错误的节次上」，极难发现。现在只有一份。
 */
const sectionOf = (times, clock) => sectionIndexAt(times, clock);
const spanCount = (times, span) => sectionSpanAt(times, span.start, span.end);
/** `2026-03-09T00:00:00+08:00` / `2026-03-09` / `2026年3月9日` → `2026-03-09`。 */
export function normalizeDate(raw) {
  const text = String(raw ?? '').trim();
  if (text === '') return '';
  const iso = /^(\d{4})-(\d{2})-(\d{2})/.exec(text);
  if (iso !== null) return `${iso[1]}-${iso[2]}-${iso[3]}`;
  const cn = /(\d{4})\s*年\s*(\d{1,2})\s*月\s*(\d{1,2})/.exec(text);
  if (cn !== null) {
    return `${cn[1]}-${String(cn[2]).padStart(2, '0')}-${String(cn[3]).padStart(2, '0')}`;
  }
  const slash = /^(\d{4})[/.](\d{1,2})[/.](\d{1,2})/.exec(text);
  if (slash !== null) {
    return `${slash[1]}-${String(slash[2]).padStart(2, '0')}-${String(slash[3]).padStart(2, '0')}`;
  }
  return '';
}

/** `14:00-16:00` / `14:00—16:00` → 起止。 */
export function parseSpan(raw) {
  const text = String(raw ?? '').replace(/：/g, ':');
  const m = /(\d{1,2}):(\d{2})\s*[-－—–~～至到]\s*(\d{1,2}):(\d{2})/.exec(text);
  if (m === null) {
    const single = /(\d{1,2}):(\d{2})/.exec(text);
    return single === null
      ? { start: '', end: '' }
      : { start: `${String(single[1]).padStart(2, '0')}:${single[2]}`, end: '' };
  }
  const from = `${String(m[1]).padStart(2, '0')}:${m[2]}`;
  const to = `${String(m[3]).padStart(2, '0')}:${m[4]}`;
  const a = minutesOf(from);
  const b = minutesOf(to);
  if (a === null || b === null || b <= a) return { start: from, end: '' };
  return { start: from, end: to };
}

/**
 * 成绩。
 *
 * 期末用 `/cjgl/grcjcx/grcjcx`（含 `xscj` 总评），期中用 `/cjgl/grcjcx/qzcjcx`。
 * 返回 `content.list` 里的行；`xf` 是学分，`kcxz` 是课程性质。
 */
export function parseScores(body, termLabel = '') {
  const json = tryJson(body);
  if (json === null) return [];
  const rows = rowsOf(json);
  const scores = [];
  const seen = new Set();
  for (const row of rows) {
    const name = pick(row, 'kcmc', 'KCMC');
    const score = pick(row, 'xscj', 'zzcj', 'zpcj', 'XSCJ');
    if (name === '' || score === '' || score === '未录入') continue;
    const key = `${name}|${termLabel}|${score}`;
    if (seen.has(key)) continue;
    seen.add(key);
    scores.push({
      id: newId('s'),
      name,
      score,
      credit: pick(row, 'xf', 'XF'),
      term: pick(row, 'xnxqmc', 'XNXQMC') || termLabel,
      termLabel: pick(row, 'xnxqmc', 'XNXQMC') || termLabel,
      nature: pick(row, 'kcxz', 'KCXZ', 'kcxzmc'),
      category: pick(row, 'kclb', 'KCLB', 'kclbmc'),
      inGpa: true,
      retake: '',
      note: '',
      midterm: '',
      final: '',
      components: [],
      source: 'jwts',
    });
  }
  return scores;
}

/**
 * 官方 GPA / 平均学分绩。
 *
 * `/cjgl/grcjcx/getgpa` 的字段（`ScoreSummaryParser.shenzhenKeys`）：
 * `PJXFJ` 平均学分绩、`GPA`、`PJXFJ_PM`/`PM` 排名、`ZRS` 总人数、
 * `HDXF` 获得学分、`TGKC` 通过课程。
 *
 * 与 `state.scoreSummary` 的形状对齐（本部那边是 `parseScoreSummary`）：
 * 顶部字段 + `terms[]`（逐学期）。深圳这边按学期各查一次。
 */
export function parseGpa(body) {
  const json = tryJson(body);
  if (json === null) return null;
  // 字段可能在根上，也可能在 content/data 里。
  const candidates = [json, json.content, json.data, json.result].filter(
    (node) => node !== null && typeof node === 'object' && !Array.isArray(node),
  );
  const read = (key) => {
    for (const node of candidates) {
      const value = node?.[key];
      if (value === null || value === undefined) continue;
      const text = String(value).trim();
      if (text !== '' && text.toLowerCase() !== 'null') return text;
    }
    return '';
  };
  const weightedAverage = read('PJXFJ');
  const gpa = read('GPA');
  const rank = read('PJXFJ_PM') || read('PM');
  const total = read('ZRS');
  const earned = read('HDXF');
  if (weightedAverage === '' && gpa === '' && rank === '' && earned === '') return null;
  return {
    weightedAverage,
    gpa,
    rank,
    rankPosition: rank,
    rankTotal: total,
    earnedCredit: earned,
    passedCourses: read('TGKC'),
    allCourseWeightedAverage: read('QBKCPJXFJ'),
    allPassedGpa: read('GPA_QBJQKC'),
    source: 'gpa',
    updatedAt: new Date().toISOString(),
    message: '',
    terms: [],
  };
}

/* ------------------------------------------------------------------ 抓取 */

/**
 * 抓一次深圳教务。
 *
 * @param {{cookies: Array<object>, campus?: string, term?: string, want?: object}} options
 * @returns {Promise<object>} 与本部 `fetchRegistrar` 同形状
 */
export async function fetchShenzhen(options) {
  const campus = normalizeCampus(options.campus ?? 'shenzhen');
  const want = { timetable: true, exams: true, scores: true, ...(options.want ?? {}) };
  const cookies = Array.isArray(options.cookies) ? options.cookies : [];
  if (cookies.length === 0) {
    return { ok: false, reason: 'no-cookie', message: '没有会话 Cookie，请先登录。' };
  }

  /** 根地址：调用方给了 `base` 就用它（离线自检 / 校内镜像），否则按 Cookie 域推断。 */
  const base = String(options.base ?? '').trim().replace(/\/$/, '') || resolveShenzhenBase(cookies);
  const jar = new Jar(cookies, new URL(base).hostname);

  /** 各步的真实落点，出错时给用户看，不然「导入失败」没法排查。 */
  const trace = [];

  // 1) 学期：先 `queryXnxq`（选课模块的完整下拉），不行退 `queryxnxqdata`。
  let termsResult = await call(jar, base, '/component/queryXnxq', { method: 'POST', form: '' });
  trace.push(`queryXnxq:${termsResult.ok ? 'ok' : termsResult.reason}`);
  let terms = termsResult.ok ? parseTerms(termsResult.body) : [];
  if (terms.length === 0) {
    termsResult = await call(jar, base, '/component/queryxnxqdata', { method: 'POST', form: '' });
    trace.push(`queryxnxqdata:${termsResult.ok ? 'ok' : termsResult.reason}`);
    terms = termsResult.ok ? parseTerms(termsResult.body) : [];
  }
  if (!termsResult.ok) {
    return failure(termsResult, campus, jar, trace);
  }
  if (terms.length === 0) {
    return {
      ok: false,
      reason: 'session-expired',
      message: '学期列表读不到 —— 深圳教务可能要求重新认证（页面被换成登录页）。',
      campus,
      base,
      trace,
      cookies: jar.size,
    };
  }

  const term = options.term && terms.some((row) => row.code === options.term)
    ? options.term
    : (terms.find((row) => row.current)?.code ?? terms[0].code);
  const termRow = terms.find((row) => row.code === term) ?? terms[0];

  const result = {
    ok: true,
    reason: 'ok',
    message: '联网导入成功',
    campus,
    base,
    term,
    terms,
    courses: [],
    exams: [],
    scores: [],
    cookies: jar.size,
    jar: jar.export(),
    trace,
  };

  // 2) 课表 + 已选课程。
  if (want.timetable) {
    const tableResponse = await call(jar, base, '/xszykb/queryxszykbzong', {
      method: 'POST',
      form: new URLSearchParams({ xn: termRow.year, xq: termRow.term }).toString(),
    });
    trace.push(`queryxszykbzong:${tableResponse.ok ? 'ok' : tableResponse.reason}`);
    if (!tableResponse.ok) return failure(tableResponse, campus, jar, trace);

    const subjectResponse = await call(
      jar, base, '/Xsxk/queryYxkc?sf_request_type=ajax',
      { method: 'POST', form: selectedSubjectsForm(termRow) },
    ).catch(() => ({ ok: false, reason: 'fetch-failed' }));
    trace.push(`queryYxkc:${subjectResponse.ok ? 'ok' : subjectResponse.reason}`);
    const subjects = subjectResponse.ok ? parseSubjects(subjectResponse.body) : [];

    result.courses = parseTimetable(tableResponse.body, subjects, campus);
    if (result.courses.length === 0) {
      /**
       * 一节课都没读到：可能是「这学期还没排课」，也可能是会话只到「能看到页面」
       * 这一步。后者不能算成功 —— 导入完是空的，用户会更困惑。
       * 与本部 `verify` 的判据保持一致。
       */
      result.warnings = [...(result.warnings ?? []),
        `学期 ${term} 的课表为空（深圳教务返回 0 节）。若确认这学期有课，请重新登录后再试。`];
    }
  }

  // 3) 考试。一次给全，没有类型参数。
  if (want.exams) {
    const examResponse = await call(jar, base, '/kscxtj/queryXsksByxh', {
      method: 'POST',
      form: new URLSearchParams({
        pxn: termRow.year, pxq: termRow.term, pageNum: '1', pageSize: '500',
      }).toString(),
    });
    trace.push(`queryXsksByxh:${examResponse.ok ? 'ok' : examResponse.reason}`);
    if (!examResponse.ok) return failure(examResponse, campus, jar, trace);
    const exams = parseExams(examResponse.body, term);
    if (exams === null) {
      result.warnings = [...(result.warnings ?? []),
        '深圳考试接口返回的结构认不出，这次没有导入考试（不代表你没有考试）。'];
    } else {
      result.exams = exams.map((exam) => ({ ...exam, term }));
    }
  }

  // 4) 成绩 + 官方 GPA。
  if (want.scores) {
    const body = JSON.stringify({
      xn: termRow.year,
      xq: termRow.term,
      kcmc: null,
      cxbj: '-1',
      pylx: '1',
      current: 1,
      pageSize: 1000,
      xscjlb: null,
      sffx: null,
    });
    const scoreResponse = await call(jar, base, '/cjgl/grcjcx/grcjcx', { method: 'POST', json: body });
    trace.push(`grcjcx:${scoreResponse.ok ? 'ok' : scoreResponse.reason}`);
    if (!scoreResponse.ok) return failure(scoreResponse, campus, jar, trace);
    result.scores = parseScores(scoreResponse.body, termRow.label);

    // 期中成绩是另一个接口；读不到只记 warning（很多课没有期中）。
    const midResponse = await call(jar, base, '/cjgl/grcjcx/qzcjcx', {
      method: 'POST',
      json: JSON.stringify({
        xn: termRow.year, xq: termRow.term, kcmc: '', pylx: '1', current: 1, pageSize: 1000,
      }),
    }).catch(() => ({ ok: false, reason: 'fetch-failed' }));
    if (midResponse.ok) {
      const midterm = parseScores(midResponse.body, termRow.label);
      if (midterm.length > 0) {
        const byName = new Map(midterm.map((row) => [row.name, row.score]));
        result.scores = result.scores.map((row) => (
          byName.has(row.name) ? { ...row, midterm: byName.get(row.name) } : row
        ));
      }
    }

    // 官方 GPA / 排名：按学期各查一次，全部学期留空区间再查一次。
    const summary = await fetchGpaSummary(jar, base, terms, termRow).catch(() => null);
    if (summary !== null) result.scoreSummary = summary;
  }

  /** 抓取过程中深圳会轮换 JSESSIONID，回存最新的那一份。 */
  result.jar = jar.export();
  return result;
}

/**
 * 把失败翻译成统一词表。
 * 深圳不区分「网关」与「教务会话」：两者都要用户重新走一次登录。
 */
function failure(response, campus, jar, trace) {
  const reason = response.reason ?? 'http-error';
  const map = {
    'network-error': '连不上深圳教务。请检查网络（校外需要 aTrust/VPN 在线）。',
    'session-expired': '深圳教务会话已失效，请重新登录。',
    'http-error': `深圳教务返回 ${response.message ?? 'HTTP 错误'}。`,
    'gateway-login': '网关判定未登录，请重新登录。',
  };
  return {
    ok: false,
    reason,
    message: map[reason] ?? (response.message ?? '深圳教务读取失败'),
    detail: response.detail ?? '',
    campus,
    trace,
    cookies: jar.size,
    jar: jar.export(),
  };
}

/**
 * 已选课程的表单。
 *
 * 字段照抄上游 `shenzhenSelectedSubjectsForm`：`p_xkfsdm=yixuan` 才是「已选」，
 * 少了 `p_xn`/`p_xq` 会回空，少了 `p_pylx` 会按别的培养类型查。
 */
function selectedSubjectsForm(termRow) {
  return new URLSearchParams({
    cxsfmt: '0',
    p_pylx: '1',
    mxpylx: '1',
    p_sfgldjr: '0',
    p_sfredis: '0',
    p_sfsyxkgwc: '0',
    p_xktjz: '',
    p_chaxunxh: '',
    p_gjz: '',
    p_skjs: '',
    p_xn: termRow.year,
    p_xq: termRow.term,
    p_xnxq: termRow.code,
    p_xkfsdm: 'yixuan',
    p_xiaoqu: '',
    p_kkyx: '',
    p_kclb: '',
    p_xkxs: '',
    p_dyc: '',
    p_kkxnxq: '',
    p_id: '',
    p_sfhlctkc: '0',
    p_sfhllrlkc: '0',
    p_kxsj_xqj: '',
    p_kxsj_ksjc: '',
    p_kxsj_jsjc: '',
    p_kcdm_js: '',
    p_kcdm_cxrw: '',
    p_kcdm_cxrw_zckc: '',
    p_kc_gjz: '',
    p_xzcxtjz_nj: '',
    p_xzcxtjz_yx: '',
    p_xzcxtjz_zy: '',
    p_xzcxtjz_zyfx: '',
    p_xzcxtjz_bj: '',
    p_sfxsgwckb: '1',
    p_skyy: '',
    p_sfmxzj: '',
    p_chaxunxkfsdm: '',
    pageNum: '1',
    pageSize: '200',
  }).toString();
}

/**
 * 官方 GPA 汇总。
 *
 * 两次口径：
 * - **全部学期**：`getgpa` 不带 xn/xq（或 `-1-1`），给累计；
 * - **逐学期**：带 xn/xq，给该学期。
 *
 * 与本部 `summary.terms[]` 同形（`{code, label, weightedAverage, rank, ...}`），
 * 页面的学期切换条不用为深圳单独写一套。
 */
async function fetchGpaSummary(jar, base, terms, currentTerm) {
  const post = (body) => call(jar, base, '/cjgl/grcjcx/getgpa', {
    method: 'POST',
    json: JSON.stringify(body),
  }).catch(() => ({ ok: false }));

  const overall = parseGpaFrom(await post({ xn: '-1-1', xq: '-1-1', pylx: '1' }));
  const perTerm = [];
  for (const row of terms.slice(0, 12)) {
    const one = parseGpaFrom(await post({ xn: row.year, xq: row.term, pylx: '1' }));
    if (one === null) continue;
    perTerm.push({ ...one, code: row.code, label: row.label });
  }

  const base0 = overall ?? perTerm.find((row) => row.code === currentTerm.code) ?? perTerm[0] ?? null;
  if (base0 === null) return null;
  return {
    weightedAverage: base0.weightedAverage ?? '',
    gpa: base0.gpa ?? '',
    rank: base0.rank ?? '',
    rankPosition: base0.rankPosition ?? '',
    rankTotal: base0.rankTotal ?? '',
    earnedCredit: base0.earnedCredit ?? '',
    source: 'gpa',
    updatedAt: new Date().toISOString(),
    message: '',
    terms: perTerm.sort((a, b) => b.code.localeCompare(a.code)),
  };
}

function parseGpaFrom(response) {
  if (response === null || response === undefined || response.ok !== true) return null;
  return parseGpa(response.body);
}

export { SHENZHEN_DIRECT_BASE, SHENZHEN_PROXY_BASE };
