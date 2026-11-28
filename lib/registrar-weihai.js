/**
 * dsh-hita · 威海校区教务（第六版）
 *
 * 威海与本部共用**同一套旧版教务前端**（HTML 表格 + `/kbcx/queryGrkb`），
 * 但入口、作息与考试接口都不一样。三处最容易做错的地方：
 *
 * 1. **入口有两条**：校园网内直连 `http://jwts.hitwh.edu.cn`；校外必须经
 *    `webvpn.hitwh.edu.cn/http/7772…` 反代（那是 Sangfor 把目标内网地址
 *    加密进路径的结果，`wrdvpnisthebest!` 前缀固定）。
 *    `jwts.hitwh.edu.cn` 公网解析到 `172.26.64.16`（内网私有地址），
 *    所以**校外永远直连不上**，探测不通就回落反代。
 * 2. **反代要求 WebVPN 自己先有一次 CAS 认证**。用户在校内网时多走这一层
 *    是纯损失（多一次认证、多一处失败面），所以直连优先。
 * 3. **考试接口是 `/kscx/queryKcForXs`（不是本部的 `queryKcForXs1`）**，
 *    而且必须是 POST + `xnxq`/`kssjd`；页面表格是 `table.bot_line`，
 *    第一列序号、第 2 列课程名、第 4 列地点、第 6 列时间。
 *
 * 事实来源（2026-11 核对）：
 * - `HIT-A/HITA_Android` 的 `WeihaiEASWebSource`、`WeihaiUndergraduateLogin`、
 *   `WeihaiEasEntryPolicy`、`WeihaiTermPolicy`、`CampusDefaultSchedule`；
 * - 仓库内 `docs/upstream/docs__weihai-eas-network-entry.md`（入口实测记录）。
 */

import { newId } from './store.js';
import { Jar, request } from './http.js';
import {
  normalizeCampus, resolveWeihaiBase, WEIHAI_DIRECT_BASE, WEIHAI_VPN_EAS_PREFIX, WEIHAI_VPN_LOGIN,
  sectionTimes, sectionIndexAt, sectionSpanAt,
} from './campuses.js';

/**
 * 会话失效的正文标记。
 *
 * 用「只有在登录/认证页才会出现的句子」而不是 `login` 这种单词 ——
 * 正常教务页面的脚本里到处是 `login`，按单词判会把「学期下拉框暂时空着」
 * 报成「会话失效」，用户被迫反复重登。
 */
const EXPIRED_TEXT = [
  '统一身份认证', '请登录', '用户登录', '登录已失效', '会话已失效',
];

/* ------------------------------------------------------------------ 请求 */

/**
 * `request()` 的兜底包装。
 *
 * `request` 在「重定向超过 8 跳」时会抛 —— 而威海被弹回登录页时恰好就是
 * 一条长跳转链（WebVPN `/login` → CAS → 回到 `/login?cas_login=true` → …）。
 * 抛出去会让整次导入变成「程序错误」，用户看不到「重新登录」这句该看的话。
 *
 * 所以这里把它降级成一条普通的失败结果：会话失效。
 *
 * @returns {Promise<{status: number, body: string, gateway: string, location?: string, detail?: string}>}
 */
async function safeRequest(jar, base, path, options = {}) {
  try {
    return await request(jar, base, path, options);
  } catch (error) {
    return {
      status: 0,
      body: '',
      gateway: 'redirect',
      detail: String(error?.message ?? error),
    };
  }
}
/* ------------------------------------------------------------------ 解析 */

/** 去掉标签、还原实体、压空白。 */
function plain(html) {
  return String(html ?? '')
    .replace(/<\/?br\s*\/?>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;?/gi, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/[ \t]+/g, ' ')
    .trim();
}

/** 一页 HTML 里的所有表格行，每行是「单元格纯文本数组」。 */
function tableRows(html) {
  const clean = String(html ?? '').replace(/<!--[\s\S]*?-->/g, '');
  const rows = [];
  for (const m of clean.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)) {
    const cells = [...m[1].matchAll(/<t[dh]\b[^>]*>([\s\S]*?)<\/t[dh]>/gi)].map((c) => plain(c[1]));
    if (cells.length > 0) rows.push(cells);
  }
  return rows;
}

/**
 * 学期下拉框。
 *
 * 威海的 option 文案与 value 都不规整：
 *   `<option value="2025-20262">2025-2026学年第二学期</option>`
 *   `<option value="">春季学期</option>`（历史页面会留空 value）
 *
 * 照 `WeihaiTermPolicy.parseTermValue`：value 能解析就用 value，
 * 解析不出退回文案里的学年 + 「第一/第二/第三」。**不能**因为一条解析失败就
 * 把整个下拉框判成没登录 —— 那会让用户被要求反复重登。
 *
 * @param {string} html
 * @returns {Array<{code: string, label: string, current: boolean, year: string, term: string}>}
 */
export function parseTerms(html) {
  const source = String(html ?? '');
  const select = /<select[^>]*name=["']?xnxq["']?[^>]*>([\s\S]*?)<\/select>/i.exec(source);
  if (select === null) return [];
  const terms = [];
  const seen = new Set();
  for (const m of select[1].matchAll(/<option\b([^>]*)>([\s\S]*?)<\/option>/gi)) {
    const attrs = m[1];
    const rawValue = (/value=["']([^"']*)["']/i.exec(attrs) ?? [])[1] ?? '';
    const label = plain(m[2]);
    const parsed = parseTermValue(rawValue, label);
    if (parsed === null) continue;
    if (seen.has(parsed.code)) continue;
    seen.add(parsed.code);
    terms.push({
      code: parsed.code,
      label: label || parsed.label,
      current: /selected/i.test(attrs),
      year: parsed.year,
      term: parsed.term,
    });
  }
  return terms;
}

/**
 * 一个 option → 学期代码。
 *
 * 三种 value 形状都要认：
 *   `2025-20262`（学年-学年 + 学期位）、`202520262`（去横线）、`2025-2026-2`。
 * 拿不到学期位时按文案推（第一/第二/第三、秋季/春季/夏季）。
 *
 * @returns {{code: string, year: string, term: string, label: string}|null}
 */
export function parseTermValue(value, label) {
  const raw = String(value ?? '').trim();
  let year = '';
  let term = '';

  const padded = /^(\d{4}-\d{4})[-_]?(\d+)$/.exec(raw);
  const compact = /^(\d{4})(\d{4})(\d+)$/.exec(raw);
  if (padded !== null) {
    year = padded[1];
    term = padded[2];
  } else if (compact !== null) {
    year = `${compact[1]}-${compact[2]}`;
    term = compact[3];
  } else {
    year = (/(\d{4}-\d{4})/.exec(raw) ?? [])[1] ?? '';
    if (year === '') {
      const one = /(\d{4})/.exec(raw);
      if (one !== null) year = `${one[1]}-${Number(one[1]) + 1}`;
    }
    if (year !== '') {
      const rest = raw.replace(year, '').replace(/^[-_\s/]+/, '');
      term = (/\d+/.exec(rest) ?? [])[0] ?? '';
    }
  }

  if (year === '' || term === '') {
    // 退回文案。`2025-2026学年第二学期` / `春季学期` / `第一学期` 都要能认。
    const text = String(label ?? '').replace(/\s+/g, '');
    if (year === '') {
      const range = /(\d{4}-\d{4})/.exec(text);
      if (range !== null) year = range[1];
      else {
        const single = /(\d{4})学年/.exec(text) ?? /(\d{4})/.exec(text);
        if (single !== null) year = `${single[1]}-${Number(single[1]) + 1}`;
      }
    }
    if (term === '') term = termCodeFromLabel(text);
  }

  if (year === '' || term === '') return null;
  const code = `${year}${term}`;
  return { code, year, term, label: `${year} ${termLabelOf(term)}` };
}

function termCodeFromLabel(text) {
  if (/第三|夏季|夏/.test(text)) return '3';
  if (/第二|春季|春/.test(text)) return '2';
  if (/第一|秋季|秋/.test(text)) return '1';
  return '';
}

function termLabelOf(term) {
  const head = String(term ?? '').slice(0, 1);
  if (head === '1') return '秋季学期';
  if (head === '2') return '春季学期';
  if (head === '3') return '夏季学期';
  if (head === '4') return '冬季学期';
  return term;
}

/**
 * 课表。
 *
 * 威海与本部同一张表：`table.addlist_01`，第 0 列时段名、第 1 列节次、
 * 第 2..8 列周一..周日。所以**复用本部那份解析器**，只在调用处换成威海的
 * 作息表 —— 两边强转同一份实现，改一处不会只改对一半。
 *
 * 这个文件不重复实现它，见 `registrar.js` 的 `parseTimetable`。
 */

/**
 * 考试时间：`2026年05月14日(第10周 星期四)14:00-16:00`。
 *
 * 这里比本部那份更窄，理由很具体：威海的括号里带「第10周」，
 * 用宽松的「第一个 `H:MM`」去抓时间，会先抓到周次附近的数字。
 * 所以**先切出括号外的部分**再抓时刻。
 *
 * @returns {{date: string, start: string, end: string}}
 */
export function parseExamWhen(raw) {
  const text = String(raw ?? '').replace(/：/g, ':').replace(/\u00a0/g, ' ');
  const pad = (n) => String(n).padStart(2, '0');

  let date = '';
  const d = /(\d{4})\s*年\s*(\d{1,2})\s*月\s*(\d{1,2})\s*日/.exec(text)
    ?? /(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})/.exec(text);
  if (d !== null) {
    const year = Number(d[1]);
    const month = Number(d[2]);
    const day = Number(d[3]);
    const probe = new Date(year, month - 1, day);
    if (probe.getFullYear() === year && probe.getMonth() === month - 1 && probe.getDate() === day) {
      date = `${year}-${pad(month)}-${pad(day)}`;
    }
  }

  /** 去掉括号里的周次/星期说明，剩下的才是时刻所在的位置。 */
  const outside = text.replace(/[(（][^)）]*[)）]/g, ' ');

  const clock = /(\d{1,2}):(\d{2})\s*[-－—–~～至到]\s*(\d{1,2}):(\d{2})/.exec(outside);
  if (clock !== null) {
    const h1 = Number(clock[1]);
    const m1 = Number(clock[2]);
    const h2 = Number(clock[3]);
    const m2 = Number(clock[4]);
    if (h1 <= 23 && h2 <= 23 && m1 <= 59 && m2 <= 59 && (h2 * 60 + m2) > (h1 * 60 + m1)) {
      return { date, start: `${pad(h1)}:${pad(m1)}`, end: `${pad(h2)}:${pad(m2)}` };
    }
  }
  const single = /(\d{1,2}):(\d{2})/.exec(outside);
  return {
    date,
    start: single === null ? '' : `${pad(single[1])}:${single[2]}`,
    end: '',
  };
}

/**
 * 课表。
 *
 * 威海与本部同一张表：`table.addlist_01`，第 0 列时段名、第 1 列节次、
 * 第 2..8 列周一..周日。所以**复用本部那份解析器**，只在调用处换成威海的
 * 作息表 —— 两边强转同一份实现，改一处不会只改对一半。
 *
 * 这个文件不重复实现它，见 `registrar.js` 的 `parseTimetable`。
 */

/**
 * 考试。
 *
 * 页面是 `table.bot_line`，每行 6 列：
 *   序号 | 课程名 | 课程号 | 地点 | 座位号 | 时间
 * 时间形如「2026年05月14日(第10周 星期四)14:00-16:00」。
 *
 * 与本部不同：**只有一张表**，没有「期末/期中/补考」三类分页 ——
 * 类型来自请求参数 `kssjd`（01 期末 / 02 期中 / 03 补考）。
 *
 * @param {string} html
 * @param {string} type 请求时给的类型标签
 * @param {string} term
 * @param {string} campus
 * @returns {Array<object>|null} 认不出结构时返回 null
 */
export function parseExams(html, type = '考试', term = '', campus = 'weihai') {
  const source = String(html ?? '');
  const times = sectionTimes(campus);
  const rows = tableRows(source);
  if (rows.length === 0) {
    // 整页没有表格：只有明确写了「暂无」才算权威空结果。
    const text = plain(source);
    if (/暂无|没有查询到|未查询到|无数据/.test(text)) return [];
    return null;
  }

  const exams = [];
  let sawDataRow = false;
  for (const cells of rows) {
    if (cells.length < 6) continue;
    // 第一列是序号；不是纯数字就是表头或说明行。
    if (!/^\d+$/.test(String(cells[0]).trim())) continue;
    sawDataRow = true;

    const name = String(cells[1] ?? '').trim();
    if (name === '') continue;
    const room = String(cells[3] ?? '').trim();
    const seat = String(cells[4] ?? '').trim();
    const when = parseExamWhen(String(cells[5] ?? '').trim());

    exams.push({
      id: newId('e'),
      name,
      type,
      time: String(cells[5] ?? '').trim(),
      date: when.date,
      start: when.start,
      end: when.end,
      beginSection: when.start === '' ? 0 : sectionIndexAt(times, when.start),
      sectionCount: when.start === '' ? 0 : sectionSpanAt(times, when.start, when.end),
      room,
      seat,
      term,
    });
  }

  if (!sawDataRow) {
    const text = plain(source);
    if (/暂无|没有查询到|未查询到|无数据/.test(text)) return [];
    // 一张能认的表都没有：交给上层报「结构认不出」，而不是「你没考试」。
    return null;
  }
  return exams;
}

/* ------------------------------------------------------------------ 抓取 */

/**
 * 抓一次威海教务。
 *
 * 与本部同一套骨架（先探活、再读考试、再读成绩），差别只在：
 * - 根地址按 Cookie 域在「直连 / WebVPN」之间选（`resolveWeihaiBase`）；
 * - 探活页仍是 `/kbcx/queryGrkb`，但**必须能解析出学期**才算通
 *   （上游 `WeihaiUndergraduateLogin.isVerifiedTimetable` 的判据）；
 * - 考试走 `/kscx/queryKcForXs` + `table.bot_line`；
 * - 没有 `/xfj` 学分绩页，所以 `scoreSummary` 只能给 null（页面显示「教务未提供」）。
 *
 * @param {{cookies: Array<object>, campus?: string, term?: string, want?: object}} options
 * @param {(html: string) => Array<object>} parseTimetableHtml 本部那份课表解析器
 * @returns {Promise<object>}
 */
export async function fetchWeihai(options, parseTimetableHtml) {
  const campus = normalizeCampus(options.campus ?? 'weihai');
  const want = { timetable: true, exams: true, scores: true, ...(options.want ?? {}) };
  const cookies = Array.isArray(options.cookies) ? options.cookies : [];
  if (cookies.length === 0) {
    return { ok: false, reason: 'no-cookie', message: '没有会话 Cookie，请先登录。' };
  }

  /**
   * 根地址：直连优先，其余回落 WebVPN。
   *
   * `HITA_WEIHAI_BASE` 由调用方注入时（离线自检 / 校内镜像）直接用它 ——
   * 那比任何 Cookie 推断都更权威。
   */
  const base = String(options.base ?? '').trim().replace(/\/$/, '') || resolveWeihaiBase(cookies);
  const jar = new Jar(cookies, new URL(base).hostname);
  const trace = [`base:${base === WEIHAI_DIRECT_BASE ? 'direct' : 'vpn'}`];

  /**
   * 探活：一次 `/kbcx/queryGrkb`。
   *
   * 判据是**能解析出学期下拉框**，不是状态码。威海的未登录页也回 200，
   * 只是内容是一张没有 `select[name=xnxq]` 的空壳 —— 只看状态码会把
   * 「被弹回登录页」当成「这学期没课」。
   */
  const probe = await safeRequest(jar, base, '/kbcx/queryGrkb', {
    method: 'POST',
    form: 'fhlj=bkcx/queryGrkb',
    gatewayCheck: false,
  });
  trace.push(`queryGrkb:${probe.gateway}${probe.status ? `/${probe.status}` : ''}`);

  if (probe.gateway === 'network-error') {
    return {
      ok: false,
      reason: 'network-error',
      message: `连不上威海教务（${probe.detail ?? '网络不可达'}）。校内请直连；校外需要 WebVPN 在线。`,
      campus,
      base,
      trace,
      cookies: jar.size,
    };
  }
  if (probe.gateway === 'redirect' || looksLikeLoginPage(probe.body)) {
    return expired(campus, base, jar, trace);
  }
  if (probe.status !== 200) {
    return {
      ok: false,
      reason: 'http-error',
      message: `威海教务返回 HTTP ${probe.status}。可能是 WebVPN 或网络问题。`,
      campus,
      base,
      trace,
      cookies: jar.size,
    };
  }

  const terms = parseTerms(probe.body);
  if (terms.length === 0) {
    /**
     * 拿到了 200，但没有学期下拉框 —— 威海的「被弹回登录页」就是这张脸。
     * 报会话失效而不是「没课」，否则用户会以为教务没排课。
     */
    return expired(campus, base, jar, trace);
  }

  const term = options.term && terms.some((row) => row.code === options.term)
    ? options.term
    : (terms.find((row) => row.current)?.code ?? terms[0].code);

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

  if (want.timetable) {
    const tableResponse = await safeRequest(jar, base, '/kbcx/queryGrkb', {
      method: 'POST',
      form: `fhlj=bkcx/queryGrkb&xnxq=${encodeURIComponent(term)}`,
      gatewayCheck: false,
    });
    if (tableResponse.gateway === 'network-error') {
      return networkError(tableResponse, campus, base, jar, trace);
    }
    result.courses = parseTimetableHtml(tableResponse.body ?? '');
    if (result.courses.length === 0) {
      result.warnings = [...(result.warnings ?? []),
        `学期 ${term} 的课表为空（威海教务返回 0 节）。若确认有课，请重新登录后再试。`];
    }
  }

  if (want.exams) {
    const failed = [];
    const seen = new Set();
    for (const [code, label] of [['01', '期末'], ['02', '期中'], ['03', '补考']]) {
      const response = await safeRequest(jar, base, '/kscx/queryKcForXs', {
        method: 'POST',
        form: `xnxq=${encodeURIComponent(term)}&kssjd=${code}`,
        gatewayCheck: false,
      }).catch((error) => ({ gateway: 'network-error', detail: String(error?.message ?? error) }));
      if (response.gateway === 'network-error') {
        return networkError(response, campus, base, jar, trace);
      }
      if (response.status !== 200) {
        failed.push(label);
        continue;
      }
      const rows = parseExams(response.body ?? '', label, term, campus);
      if (rows === null) {
        failed.push(label);
        continue;
      }
      for (const row of rows) {
        const key = `${row.name}|${row.date}|${row.start}|${row.room}|${row.type}`;
        if (seen.has(key)) continue;
        seen.add(key);
        result.exams.push(row);
      }
    }
    trace.push(`queryKcForXs:${failed.length === 0 ? 'ok' : `failed:${failed.join('、')}`}`);
    if (failed.length === 3) {
      result.warnings = [...(result.warnings ?? []),
        '考试三类查询都失败，这次没有导入考试（不代表你没有考试）。'];
    } else if (failed.length > 0) {
      result.warnings = [...(result.warnings ?? []),
        `考试查询部分失败：${failed.join('、')}。列出的考试可能不完整。`];
    }
    result.exams.sort((a, b) => {
      if (a.date === '' && b.date !== '') return 1;
      if (b.date === '' && a.date !== '') return -1;
      return `${a.date}${a.start}`.localeCompare(`${b.date}${b.start}`);
    });
  }

  if (want.scores) {
    /**
     * 威海与本部同一个成绩接口，但**参数必须齐**（`pageXnxq` 留空 = 全部学期）。
     * 少一个参数就回空表 —— 本部那边注释里记过同样的坑。
     */
    const all = [];
    const seen = new Set();
    const collect = (html) => {
      for (const row of parseScoresHtml(html)) {
        const key = `${row.name}|${row.term ?? ''}|${row.score ?? ''}`;
        if (seen.has(key)) continue;
        seen.add(key);
        all.push(row);
      }
    };
    const first = await safeRequest(jar, base, '/cjcx/queryQmcj', {
      method: 'POST',
      form: 'pageXnxq=&pageBkcxbj=0&pageSfjg=&pageKcmc=&pageNo=1&pageSize=200&pageCount=1',
      gatewayCheck: false,
    });
    if (first.gateway === 'network-error') {
      return networkError(first, campus, base, jar, trace);
    }
    if (first.status === 200) {
      collect(first.body);
      const pageCount = Number((/name=["']pageCount["'][^>]*value=["'](\d+)["']/i.exec(first.body) ?? [])[1] ?? 0);
      for (let page = 2; page <= Math.min(pageCount || 1, 30); page++) {
        const next = await safeRequest(jar, base, '/cjcx/queryQmcj', {
          method: 'POST',
          form: `pageXnxq=&pageBkcxbj=0&pageSfjg=&pageKcmc=&pageNo=${page}&pageSize=200&pageCount=1`,
          gatewayCheck: false,
        });
        if (next.status !== 200) break;
        collect(next.body);
      }
      result.scores = all;
    } else {
      result.warnings = [...(result.warnings ?? []),
        `成绩查询失败（HTTP ${first.status}）。这不代表你没有成绩。`];
    }
  }

  result.jar = jar.export();
  return result;
}

/** 现状：会话没了。 */
function expired(campus, base, jar, trace) {
  return {
    ok: false,
    reason: 'session-expired',
    message: '威海教务会话已失效（被弹回认证页），请重新登录。',
    campus,
    base,
    trace,
    cookies: jar.size,
    jar: jar.export(),
  };
}

/** 网络层失败。 */
function networkError(response, campus, base, jar, trace) {
  return {
    ok: false,
    reason: 'network-error',
    message: `连不上威海教务（${response.detail ?? '网络不可达'}）。校内请直连；校外需要 WebVPN 在线。`,
    campus,
    base,
    trace,
    cookies: jar.size,
    jar: jar.export(),
  };
}

/**
 * 这一页像不像登录/认证页。
 *
 * **只看正文证据，不看 URL 片段**：`/cas`、`/login` 这类串在正常页面的脚本里
 * 到处都是，拿它判会把「学期下拉框正好没渲染」误判成「会话失效」，
 * 于是用户一直被要求重登。真正的判据见 `EXPIRED_TEXT` 与密码框。
 *
 * @param {string} html
 */
export function looksLikeLoginPage(html) {
  const raw = String(html ?? '');
  if (raw.trim() === '') return false;
  if (/<input[^>]+type=["']?password/i.test(raw)) return true;
  return EXPIRED_TEXT.some((marker) => raw.includes(marker));
}

/**
 * 成绩解析的注入点。
 *
 * 威海与本部用**同一个** `/cjcx/queryQmcj` 页面结构，所以这里不重复写解析，
 * 由 `registrar.js` 把它的 `parseScores` 传进来。这样两校区的成绩解析
 * 永远一致 —— 一处修好，两边都对。
 */
let parseScoresImpl = () => [];
export function setScoreParser(fn) {
  parseScoresImpl = typeof fn === 'function' ? fn : () => [];
}
function parseScoresHtml(html) {
  return parseScoresImpl(html);
}

export { WEIHAI_DIRECT_BASE, WEIHAI_VPN_EAS_PREFIX, WEIHAI_VPN_LOGIN };
