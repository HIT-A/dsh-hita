/**
 * dsh-hita · 选课候选查询（只读）
 *
 * 读的是选课模块 `/Xsxk/` 的查询接口：当前选课学期、已选课程、可选任务
 * （候选课程）。**不提交选课**：本文件里没有任何 `/Xsxk/addGouwuche` 调用，
 * 也没有「购物车 / 提交」的方法。
 *
 * 接口形态来自公开的 HITA 参考实现：POST + 表单，响应是 JSON
 * （`kxrwList` / `yxkcList` / `xkgzszList`），不是 HTML 表格。
 * 每个候选课程的时间在 `pkjgmx`（HTML 片段）或结构化的 `sksjList` 里，
 * 解析成统一的 slots 后交给 `lib/advising.js` 做冲突判断。
 *
 * 失败分级与培养方案一致：no-cookie / session-expired / gateway-login /
 * network-error / parse-error；参数错误是 bad-request。
 */

import { Jar, request } from './http.js';
import { parseWeeksText } from './schedule.js';
import { normalizeCampusKey } from './campus-map.js';

const REFERER = '/Xsxk/query/1';
/** 一次最多查几个选课池 / 每个池翻几页，防止 agent 调用拖太久。 */
export const DEFAULT_MAX_POOLS = 12;
export const DEFAULT_MAX_PAGES = 5;

/**
 * 运行环境没有运行时池列表时的兜底池。来自公开参考实现的静态清单。
 * 少了某些池只会漏掉候选，不会编造课程。
 */
export const DEFAULT_POOLS = [
  { code: 'bx-b-b', name: '必修' },
  { code: 'xx-b-b', name: '限选' },
  { code: 'cxcytx-b-b', name: '创新创业通选课' },
  { code: 'shsj-b-b', name: '社会实践课' },
  { code: 'jsrw-b-b', name: '竞赛指导类课程' },
  { code: 'cxyx-b-b', name: '创新研修' },
  { code: 'cxsy-b-b', name: '创新实验' },
  { code: 'cx-b-b', name: '重修' },
  { code: 'buxiu-bcyxfj-b-b', name: '补修' },
  { code: 'sx-b-b', name: '跨专业课程体系' },
  { code: 'tsk-b-b', name: '文理通识' },
  { code: 'mooc-b-b', name: 'MOOC' },
];

/* ------------------------------------------------------------ 基础工具 */

function asRow(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value : undefined;
}

function parseJson(body) {
  try {
    return JSON.parse(body);
  } catch {
    return undefined;
  }
}

function arrayAt(value, keys) {
  if (value === undefined || value === null) return undefined;
  for (const key of keys) {
    if (Array.isArray(value[key])) return value[key];
  }
  return undefined;
}

function objectAt(value, keys) {
  if (value === undefined || value === null) return undefined;
  for (const key of keys) {
    const found = asRow(value[key]);
    if (found !== undefined) return found;
  }
  return undefined;
}

function text(value, keys) {
  if (value === undefined || value === null) return '';
  for (const key of keys) {
    const found = value[key];
    if (typeof found !== 'string' && typeof found !== 'number' && typeof found !== 'boolean') continue;
    const result = String(found).trim();
    if (result !== '' && result.toLowerCase() !== 'null') return result;
  }
  return '';
}

function numberAt(value, keys) {
  const raw = text(value, keys);
  if (raw === '') return undefined;
  const parsed = Number(raw);
  return Number.isFinite(parsed) ? parsed : undefined;
}

function failure(reason, message, extra = {}) {
  return { ok: false, reason, message, ...extra };
}

/* -------------------------------------------------------------- 解析器 */

/**
 * 选课学期：`{"p_xn":"2026-2027","p_xq":"1","p_dqxn":"2025-2026","p_dqxq":"3"}`。
 * 优先 p_xn/p_xq（选课学期），其次 p_dq*（校历当前学期）。
 * @param {string} body
 * @returns {{yearCode: string, termCode: string, code: string}|null}
 */
export function parseSelectionTerm(body) {
  const parsed = parseJson(body);
  if (parsed === undefined) return null;
  const root = asRow(parsed) ?? {};
  const payload = objectAt(root, ['content', 'data']) ?? root;
  const year = text(payload, ['p_xn', 'xn', 'XN', 'p_dqxn', 'dqxn']) || text(root, ['p_xn', 'xn', 'XN', 'p_dqxn', 'dqxn']);
  const term = text(payload, ['p_xq', 'xq', 'XQ', 'p_dqxq', 'dqxq']) || text(root, ['p_xq', 'xq', 'XQ', 'p_dqxq', 'dqxq']);
  if (year === '' || term === '') return null;
  return { yearCode: year, termCode: term, code: `${year}${term}` };
}

/**
 * 把 `2027-1` / `2026-20271` / `2026-2027-1` 归一成选课学期。
 * `2027-1` 按「2027-2028 学年第 1 学期」理解。
 * @param {string} value
 * @returns {{yearCode: string, termCode: string, code: string}|null}
 */
export function parseSemester(value) {
  const raw = String(value ?? '').trim();
  if (raw === '') return null;
  let match = raw.match(/^(\d{4})-(\d{4})-(\d)$/);
  if (match !== null) return { yearCode: `${match[1]}-${match[2]}`, termCode: match[3], code: `${match[1]}-${match[2]}${match[3]}` };
  match = raw.match(/^(\d{4})-(\d{4})(\d)$/);
  if (match !== null) return { yearCode: `${match[1]}-${match[2]}`, termCode: match[3], code: `${match[1]}-${match[2]}${match[3]}` };
  match = raw.match(/^(\d{4})-(\d)$/);
  if (match !== null) {
    const year = Number(match[1]);
    return { yearCode: `${year}-${year + 1}`, termCode: match[2], code: `${year}-${year + 1}${match[2]}` };
  }
  return null;
}

/** 选课池：`xkgzszList[].xkfsdm / xkfsmc`。 */
export function parseSelectionPools(body) {
  const parsed = parseJson(body);
  if (parsed === undefined) return [];
  const root = asRow(parsed) ?? {};
  const rows = arrayAt(root, ['xkgzszList', 'XKGZSLIST'])
    ?? arrayAt(objectAt(root, ['content', 'data']), ['xkgzszList', 'XKGZSLIST'])
    ?? [];
  const result = [];
  const seen = new Set();
  for (const item of rows) {
    const code = text(asRow(item), ['xkfsdm', 'XKFSDM']);
    if (code === '' || seen.has(code)) continue;
    seen.add(code);
    result.push({ code, name: text(asRow(item), ['xkfsmc', 'XKFSMC']) || code });
  }
  return result;
}

/**
 * 解析时间表达式里的周次。支持 `1-16`、`1-9,11-16`、`1-16单`、`1-16双`、
 * 以及 33/34 位 0/1 位图（教务把整学期周次压成一个字符串）。
 * @param {string} raw
 * @returns {number[]}
 */
export function parseWeeks(raw) {
  const normalized = String(raw ?? '').trim()
    .replace(/[－—~～]/g, '-')
    .replace(/至/g, '-');
  if (/^[01]{33,34}$/.test(normalized)) {
    return normalized.slice(-33).split('').map((value, index) => (value === '1' ? index + 1 : 0)).filter((week) => week > 0);
  }
  const match = /(?:第)?([0-9、,，\-~至单双]+)周/.exec(normalized);
  const expression = match === null ? normalized : match[1];
  if (!/\d/.test(expression)) return [];
  return parseWeeksText(expression, 33);
}

/**
 * 解析一个 HTML 片段里的时间行，例如
 * `<p>1-16周,星期一第1-2节 T3401</p>`。
 * @param {string} fragment
 * @returns {{weeks: number[], weekday: number, beginPeriod: number, endPeriod: number, location: string}|null}
 */
export function parseScheduleFragment(fragment) {
  const row = String(fragment ?? '');
  const weekday = parseWeekday(row);
  if (weekday === null) return null;
  const period = /(?:第)?(\d{1,2})(?:\s*[-~至]\s*(\d{1,2}))?\s*节/.exec(row);
  if (period === null) return null;
  const beginPeriod = Number(period[1]);
  const endPeriod = Number(period[2] ?? period[1]);
  if (!Number.isInteger(beginPeriod) || beginPeriod < 1 || beginPeriod > 14) return null;
  if (!Number.isInteger(endPeriod) || endPeriod < beginPeriod) return null;
  const weeks = parseWeeks(row);
  if (weeks.length === 0) return null;
  const location = row.slice(period.index + period[0].length)
    .replace(/^[\s,，;；:：、\-]+/, '')
    .replace(/[\s,，;；:：、\-]+$/, '')
    .trim();
  return { weeks, weekday, beginPeriod, endPeriod: Math.min(14, endPeriod), location };
}

/** 中文 / 数字星期 → 1..7。 */
export function parseWeekday(raw) {
  const textValue = String(raw ?? '').trim();
  const numeric = Number(textValue);
  if (Number.isInteger(numeric) && numeric >= 1 && numeric <= 7) return numeric;
  const match = textValue.match(/(?:星期|周)([一二三四五六日天])/);
  if (match === null) return null;
  return { 一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6, 日: 7, 天: 7 }[match[1]] ?? null;
}

function htmlFragments(raw) {
  const value = String(raw ?? '');
  if (value.trim() === '') return [];
  const flattened = value
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(?:p|li|div|tr)\s*>/gi, '\n')
    .replace(/<[^>]*>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/g, "'");
  const lines = flattened.split('\n').map((line) => line.replace(/\s+/g, ' ').trim()).filter((line) => line !== '');
  return lines.length > 0 ? lines : [flattened.replace(/\s+/g, ' ').trim()];
}

/**
 * 从一行课程里取上课时间。优先结构化 `sksjList`，否则解析 `pkjgmx` 文本。
 * @param {object} row
 * @param {string} rawSchedule
 * @returns {Array<{weeks: number[], weekday: number, beginPeriod: number, endPeriod: number, teacher: string, location: string}>}
 */
export function parseMeetings(row, rawSchedule = '') {
  const source = asRow(row) ?? {};
  const structured = arrayAt(source, ['sksjList', 'SKSJLIST', 'timeList']);
  if (structured !== undefined && structured.length > 0) {
    const meetings = [];
    for (const item of structured) {
      const meeting = asRow(item);
      if (meeting === undefined) continue;
      if (text(meeting, ['key', 'KEY']).toLowerCase() === 'bz') continue;
      const weekday = parseWeekday(text(meeting, ['xqj', 'XQJ', 'xq', 'XQ', 'weekday']));
      const beginPeriod = numberAt(meeting, ['ksjc', 'KSJC', 'qsjc', 'QSJC', 'beginPeriod']);
      const endPeriod = numberAt(meeting, ['jsjc', 'JSJC', 'zzjc', 'ZZJC', 'endPeriod']) ?? beginPeriod;
      const weeks = parseWeeks(text(meeting, ['zc', 'ZC', 'skzc', 'SKZC', 'weeks']));
      if (weekday === null || beginPeriod === undefined || endPeriod === undefined || weeks.length === 0) continue;
      meetings.push({
        weeks,
        weekday,
        beginPeriod,
        endPeriod: Math.max(beginPeriod, endPeriod),
        teacher: text(meeting, ['skjs', 'SKJS', 'jsxm', 'JSXM', 'teacher']),
        location: text(meeting, ['jasmc', 'JASMC', 'cdmc', 'CDMC', 'skdd', 'SKDD', 'location']),
      });
    }
    if (meetings.length > 0) return dedupeMeetings(meetings);
  }

  const single = parseSingleStructured(source);
  if (single !== null) return [single];

  const fallback = String(rawSchedule ?? '').trim();
  if (fallback === '') return [];
  const meetings = [];
  let last = null;
  for (const fragment of htmlFragments(fallback)) {
    const parsed = parseScheduleFragment(fragment);
    if (parsed !== null) {
      const meeting = { ...parsed, teacher: '' };
      meetings.push(meeting);
      last = meeting;
      continue;
    }
    /**
     * 教务经常把教室单独放一行：
     *   <p>1-16周,星期一第1-2节</p><p>教学楼I 101</p>
     * 这一行没有星期 / 节次，但它就是上一段时间的教室。只有上一段还没地点时才认，
     * 避免把无关备注拼进去。
     */
    if (last !== null && last.location === '' && !/(?:星期|周)[一二三四五六日天]/.test(fragment)) {
      last.location = fragment.trim();
    }
  }
  return dedupeMeetings(meetings);
}

function parseSingleStructured(source) {
  const weekday = parseWeekday(text(source, ['xqj', 'XQJ', 'xq', 'XQ', 'weekday']));
  const beginPeriod = numberAt(source, ['ksjc', 'KSJC', 'qsjc', 'QSJC']);
  if (weekday === null || beginPeriod === undefined) return null;
  const endPeriod = numberAt(source, ['jsjc', 'JSJC', 'zzjc', 'ZZJC']) ?? beginPeriod;
  const weeks = parseWeeks(text(source, ['zc', 'ZC', 'skzc', 'SKZC', 'weeks']));
  if (weeks.length === 0) return null;
  return {
    weeks,
    weekday,
    beginPeriod,
    endPeriod: Math.max(beginPeriod, endPeriod),
    teacher: text(source, ['skjs', 'SKJS', 'jsxm', 'JSXM']),
    location: text(source, ['jasmc', 'JASMC', 'cdmc', 'CDMC', 'skdd', 'SKDD']),
  };
}

function dedupeMeetings(meetings) {
  const seen = new Set();
  const result = [];
  for (const meeting of meetings) {
    const key = `${meeting.weeks.join(',')}|${meeting.weekday}|${meeting.beginPeriod}|${meeting.endPeriod}|${meeting.location}`;
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(meeting);
  }
  return result;
}

/**
 * 解析一页课程列表。
 * @param {string} body
 * @param {{source?: 'available'|'selected', studentType?: string, selectionPoolName?: string}} [options]
 * @returns {{items: Array<object>, total: number, page: number, pageSize: number, hasNextPage: boolean}|undefined}
 */
export function parseCatalogPage(body, options = {}) {
  const source = options.source === 'selected' ? 'selected' : 'available';
  const studentType = String(options.studentType ?? '1');
  const parsed = parseJson(body);
  if (parsed === undefined) return undefined;
  const root = asRow(parsed);
  if (root === undefined) return undefined;
  const pageKey = source === 'selected' ? ['yxkcList', 'YXKCLIST'] : ['kxrwList', 'KXRWLIST', 'rwList', 'RWLIST', 'yxkcList'];
  let pageElement;
  for (const key of pageKey) {
    if (root[key] !== undefined) { pageElement = root[key]; break; }
  }
  if (pageElement === undefined) pageElement = root;
  const pageObject = asRow(pageElement) ?? root;
  const rows = arrayAt(pageObject, ['list', 'LIST']) ?? (Array.isArray(pageElement) ? pageElement : undefined);
  if (rows === undefined) return undefined;
  const page = numberAt(pageObject, ['pageNum', 'PAGENUM']) ?? numberAt(root, ['pageNum']) ?? 1;
  const pageSize = numberAt(pageObject, ['pageSize', 'PAGESIZE']) ?? numberAt(root, ['pageSize']) ?? Math.max(20, rows.length);
  const total = numberAt(pageObject, ['total', 'TOTAL']) ?? numberAt(root, ['total']) ?? rows.length;
  const items = [];
  rows.forEach((element, index) => {
    const row = asRow(element);
    if (row === undefined) return;
    const code = text(row, ['kcdm', 'KCDM']);
    const name = text(row, ['kcmc', 'KCMC', 'rwmc', 'RWMC']);
    if (code === '' && name === '') return;
    const capacityKeys = studentType === '2'
      ? ['yjsrl', 'YJSRL', 'zrl', 'ZRL']
      : ['bksrl', 'BKSRL', 'zrl', 'ZRL'];
    const selectedKeys = studentType === '2'
      ? ['yjsyxrs', 'YJSYXRS', 'yxzrs', 'YXZRS']
      : ['bksyxrs', 'BKSYXRS', 'yxzrs', 'YXZRS'];
    const capacity = numberAt(row, capacityKeys);
    const selected = numberAt(row, selectedKeys);
    const rawSchedule = text(row, ['pkjgmx', 'PKJGMX', 'sksj', 'SKSJ']);
    const meetings = parseMeetings(row, rawSchedule);
    const teacher = text(row, ['dgjsmc', 'DGJSMC', 'jsmc', 'JSMC', 'skjs', 'SKJS'])
      || meetings.find((meeting) => meeting.teacher !== '')?.teacher
      || '';
    items.push({
      id: text(row, ['rwh', 'RWH', 'rwid', 'RWID', 'id', 'ID']) || `${code}-${index}`,
      taskNumber: text(row, ['rwh', 'RWH']),
      requestId: text(row, ['id', 'ID', 'rwid', 'RWID']),
      code,
      name,
      credits: numberAt(row, ['xf', 'XF']) ?? 0,
      hours: numberAt(row, ['zxs', 'ZXS', 'xszxs', 'XSZXS']) ?? null,
      teacher,
      department: text(row, ['kkyxmc', 'KKYXMC', 'kkyx', 'KKYX']),
      nature: text(row, ['kcxzmc', 'KCXZMC', 'kcxz', 'KCXZ']),
      category: text(row, ['kclbmc', 'KCLBMC', 'kclb', 'KCLB']),
      campus: text(row, ['xiaoqumc', 'XIAOQUMC', 'xiaoqu', 'XIAOQU', 'xqmc', 'XQMC']),
      classroom: meetings.find((meeting) => meeting.location !== '')?.location ?? '',
      classNumber: text(row, ['bjh', 'BJH', 'rwbh', 'RWBH', 'jxbh', 'JXBH', 'dgbjmc', 'DGBJMC']),
      capacity: capacity ?? null,
      selectedCount: selected ?? null,
      remaining: capacity !== undefined && selected !== undefined ? capacity - selected : null,
      hasServerConflict: text(row, ['sfkct', 'SFKCT']) === '1' || text(row, ['ctkcxx', 'CTKCXX']) !== '',
      serverConflict: text(row, ['ctkcxx', 'CTKCXX']),
      pool: String(options.selectionPoolName ?? '') || text(row, ['xkfsmc', 'XKFSMC']),
      slots: meetings.map((meeting) => ({
        dayOfWeek: meeting.weekday,
        beginSection: meeting.beginPeriod,
        endSection: meeting.endPeriod,
        sectionCount: Math.max(1, meeting.endPeriod - meeting.beginPeriod + 1),
        weeks: meeting.weeks,
        classroom: meeting.location,
      })),
      rawSchedule,
      source,
    });
  });
  return {
    items,
    total,
    page,
    pageSize,
    hasNextPage: items.length > 0 && page * pageSize < total,
  };
}

/* ---------------------------------------------------------------- 请求 */

function headers(base) {
  return {
    accept: '*/*',
    'accept-language': 'zh-CN,zh;q=0.9',
    'cache-control': 'no-cache',
    rolecode: '01',
    'x-requested-with': 'XMLHttpRequest',
    origin: base,
    referer: `${base}${REFERER}`,
  };
}

/** 会话级失败：网络 / 网关 / 会话过期；遇到这些继续请求没有意义。 */
function sessionFailure(result, what) {
  if (result.gateway === 'network-error') {
    return failure('network-error', `连不上教务（${what}）：${String(result.detail ?? '').trim() || '网络错误'}。`);
  }
  if (result.gateway === 'need-login') {
    return failure('gateway-login', '网关判定未登录，请先在「导入」里重新登录教务。');
  }
  if (result.gateway === 'session-expired' || result.status === 401 || result.status === 403) {
    return failure('session-expired', '教务会话已失效，请重新登录后再查选课。');
  }
  return null;
}

/** 候选课程的查询表单。字段照公开实现；只读查询，不包含提交动作。 */
function queryForm(term, studentType, poolCode, keyword, page, pageSize) {
  return {
    cxsfmt: '0',
    p_pylx: studentType,
    mxpylx: studentType,
    p_sfgldjr: '0',
    p_sfredis: '0',
    p_sfsyxkgwc: '0',
    p_xktjz: '',
    p_chaxunxh: '',
    p_gjz: keyword,
    p_skjs: '',
    p_xn: term.yearCode,
    p_xq: term.termCode,
    p_xnxq: term.code,
    p_xkfsdm: poolCode,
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
    p_kc_gjz: keyword,
    p_xzcxtjz_nj: '',
    p_xzcxtjz_yx: '',
    p_xzcxtjz_zy: '',
    p_xzcxtjz_zyfx: '',
    p_xzcxtjz_bj: '',
    p_sfxsgwckb: '1',
    p_skyy: '',
    p_sfmxzj: '0',
    p_chaxunxkfsdm: '',
    pageNum: String(page),
    pageSize: String(pageSize),
  };
}

/**
 * 抓取当前选课学期的候选课程与已选课程（只读）。
 *
 * @param {{cookies: Array<object>, base: string, semester?: string, studentType?: string,
 *   keyword?: string, maxPools?: number, maxPages?: number, includeCandidates?: boolean,
 *   now?: string}} options
 * @returns {Promise<object>}
 */
export async function fetchSelection(options = {}) {
  const cookies = options.cookies;
  if (!Array.isArray(cookies) || cookies.length === 0) {
    return failure('no-cookie', '还没有教务会话。请先在「导入」里登录一次教务。');
  }
  const base = String(options.base ?? '').replace(/\/+$/, '');
  let hostname = '';
  try {
    hostname = new URL(base).hostname;
  } catch {
    return failure('network-error', `教务地址无效（${base}）。`);
  }
  const studentType = String(options.studentType ?? '1');
  const keyword = String(options.keyword ?? '').trim();
  const maxPools = Math.max(1, Math.min(DEFAULT_MAX_POOLS, Number(options.maxPools) || DEFAULT_MAX_POOLS));
  const maxPages = Math.max(1, Math.min(DEFAULT_MAX_PAGES, Number(options.maxPages) || DEFAULT_MAX_PAGES));
  const jar = new Jar(cookies, hostname);
  const send = (path, form) => request(jar, base, path, {
    method: 'POST',
    form: new URLSearchParams(form).toString(),
    headers: headers(base),
  });

  /* 1. 选课学期 */
  let term;
  const requested = parseSemester(options.semester);
  if (String(options.semester ?? '').trim() !== '' && requested === null) {
    return failure('bad-request', `semester 格式无法识别：${String(options.semester)}。用 2027-1 或 2026-20271。`);
  }
  if (requested !== null) {
    term = requested;
  } else {
    const response = await send('/Xsxk/queryXkdqXnxq', { p_pylx: studentType });
    const fatal = sessionFailure(response, '选课学期');
    if (fatal !== null) return fatal;
    if (response.gateway !== 'ok') return failure('network-error', `读取选课学期失败：教务返回 HTTP ${response.status}。`);
    term = parseSelectionTerm(response.body);
    if (term === null) return failure('parse-error', '教务没有返回当前选课学期（p_xn / p_xq）。');
  }

  /* 2. 已选课程 + 运行时选课池 */
  const warnings = [];
  const selectedResponse = await send('/Xsxk/queryYxkc?sf_request_type=ajax', queryForm(term, studentType, 'yixuan', '', 1, 200));
  const fatalSelected = sessionFailure(selectedResponse, '已选课程');
  if (fatalSelected !== null) return fatalSelected;
  let selectedPage;
  if (selectedResponse.gateway !== 'ok') {
    warnings.push(`已选课程读取失败（HTTP ${selectedResponse.status}），冲突判断可能不完整。`);
  } else {
    selectedPage = parseCatalogPage(selectedResponse.body, { source: 'selected', studentType });
    if (selectedPage === undefined) warnings.push('已选课程返回的内容无法识别，冲突判断可能不完整。');
  }
  const pools = (selectedPage === undefined ? [] : parseSelectionPools(selectedResponse.body));
  const effectivePools = (pools.length > 0 ? pools : DEFAULT_POOLS).slice(0, maxPools);

  /* 3. 候选课程：逐池初始化 + 翻页（queryKxrw 依赖 queryYxkc 的会话态） */
  const candidates = [];
  let candidateError = null;
  const seen = new Set();
  if (options.includeCandidates !== false) {
    for (const pool of effectivePools) {
      const init = await send('/Xsxk/queryYxkc?sf_request_type=ajax', queryForm(term, studentType, pool.code, keyword, 1, 200));
      const fatalInit = sessionFailure(init, `选课池「${pool.name}」初始化`);
      if (fatalInit !== null) return fatalInit;
      if (init.gateway !== 'ok') {
        warnings.push(`选课池「${pool.name}」初始化失败（HTTP ${init.status}）。`);
        continue;
      }
      for (let page = 1; page <= maxPages; page += 1) {
        const response = await send('/Xsxk/queryKxrw?sf_request_type=ajax', queryForm(term, studentType, pool.code, keyword, page, 200));
        const fatal = sessionFailure(response, `选课池「${pool.name}」`);
        if (fatal !== null) return fatal;
        if (response.gateway !== 'ok') {
          warnings.push(`选课池「${pool.name}」第 ${page} 页读取失败（HTTP ${response.status}）。`);
          break;
        }
        const pageData = parseCatalogPage(response.body, {
          source: 'available',
          studentType,
          selectionPoolName: pool.name,
        });
        if (pageData === undefined) {
          candidateError = '候选课程返回的内容无法识别（不是预期的 JSON 列表）。';
          break;
        }
        for (const item of pageData.items) {
          const key = `${item.taskNumber || item.id}|${item.code}|${item.name}`;
          if (seen.has(key)) continue;
          seen.add(key);
          candidates.push(item);
        }
        if (pageData.hasNextPage !== true) break;
      }
      if (candidateError !== null) break;
    }
  }
  if (candidateError !== null && candidates.length === 0) {
    return failure('parse-error', candidateError, { term, warnings });
  }

  return {
    ok: true,
    term,
    pools: effectivePools,
    selected: selectedPage?.items ?? [],
    candidates,
    warnings,
    fetchedAt: String(options.now ?? new Date().toISOString()),
    jar: jar.export(),
  };
}

/** 只读边界：这里永远没有提交选课的方法。 */
export const READ_ONLY = true;

/** 校区归一（供 action 判断本部）。 */
export function selectionCampus(value) {
  return normalizeCampusKey(value);
}
