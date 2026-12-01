/**
 * dsh-hita · 培养方案与学分进度（只读）
 *
 * 数据来源是教务学分查询的 `/cjgl/cjzhtjcx/cjcx/` 一组 JSON / 表单接口。
 * 这些接口是「新教务」的 POST + `sf_request_type=ajax` 形态；本插件复用
 * `lib/registrar.js` 已经登录好的本部会话与 `lib/http.js` 的 Cookie 罐，
 * 不另起登录、不保存账号密码。
 *
 * 设计原则：
 * 1. **解析与请求分开**：所有 parse* 都是纯函数，能用固定 JSON 离线自检；
 *    fetchCurriculum 只负责按顺序取数、分类失败、组装。
 * 2. **不把「没读到」说成「已修满」**：汇总读不到时 totals 是 null 而不是 0，
 *    页面显示「—」；课组要求未知时 passed 是 null，既不算通过也不算缺口。
 * 3. 失败分级与空闲教室一致：no-cookie / session-expired / gateway-login /
 *    network-error / parse-error，另加 unsupported-student-type。
 * 4. 只读：只发查询请求；唯一会落盘的是网关轮换后的会话 Cookie，
 *    由调用方写回 session.json，与导入链路一致。
 */

import { Jar, request } from './http.js';

/** 学分查询的 Referer；学籍身份是另一个入口。 */
const REFERER = '/cjgl/grcjcx/cjxqList';
const IDENTITY_REFERER = '/authentication/main';

/** 刷新时最多读取多少个课组的课程清单，避免几十个课组串行拖很久。 */
export const MAX_GROUPS_FOR_COURSES = 40;
/** 单课组课程清单最多翻几页。 */
export const MAX_GROUP_PAGES = 5;
/** 课组课程并发请求数。 */
export const GROUP_CONCURRENCY = 3;

/* ------------------------------------------------------------ 基础工具 */

function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function asRow(value) {
  return isObject(value) ? value : undefined;
}

function parseJson(body) {
  try {
    return JSON.parse(body);
  } catch {
    return undefined;
  }
}

function objectAt(value, keys) {
  if (value === undefined) return undefined;
  for (const key of keys) {
    const found = asRow(value[key]);
    if (found !== undefined) return found;
  }
  return undefined;
}

function arrayAt(value, keys) {
  if (value === undefined) return undefined;
  for (const key of keys) {
    const found = value[key];
    if (Array.isArray(found)) return found;
  }
  return undefined;
}

/** 依次尝试多个字段名，返回第一个非空标量（课件里的别名表照抄上游）。 */
function text(value, keys) {
  if (value === undefined) return '';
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

function booleanAt(value, keys) {
  const raw = text(value, keys).toLowerCase();
  if (['1', 'true', 'yes', '是', '通过', '已通过'].includes(raw)) return true;
  if (['0', 'false', 'no', '否', '未通过'].includes(raw)) return false;
  return undefined;
}

/** 深度遍历所有对象；教务响应有时多包一层 content / data。 */
function allObjects(value, depth = 0) {
  if (value === undefined || value === null || depth > 20) return [];
  if (Array.isArray(value)) return value.flatMap((child) => allObjects(child, depth + 1));
  const row = asRow(value);
  if (row === undefined) return [];
  return [row, ...Object.values(row).flatMap((child) => allObjects(child, depth + 1))];
}

/** 失败结果：reason 供页面 / 工具分流，message 给人看。 */
function failure(reason, message, extra = {}) {
  return { ok: false, reason, message, ...extra };
}

/** 本仓库的学期代码形如 2026-20271；教务返回 XN + XQ 直接拼起来。 */
function joinTerm(year, term) {
  const y = String(year ?? '').trim();
  const t = String(term ?? '').trim();
  return y !== '' && t !== '' ? `${y}${t}` : '';
}

/* -------------------------------------------------------------- 解析器 */

/**
 * 学籍身份：学号 / 学籍标识 / 培养类型 / 入学年级。
 * 兼容裸对象与 `content` 包装。
 * @param {string} body
 * @returns {{studentNumber: string, recordId: string, studentType: string, grade: string}|undefined}
 */
export function parseIdentity(body) {
  const parsed = parseJson(body);
  if (parsed === undefined) return undefined;
  const source = allObjects(parsed).find((row) => text(row, ['XH', 'xh', 'YHDM', 'yhdm']) !== '');
  if (source === undefined) return undefined;
  const rawType = text(source, ['pylx', 'PYLX']);
  const studentType = rawType.includes('本科') ? '1' : (rawType.includes('研究生') ? '2' : rawType);
  const grade = (/(?:19|20)\d{2}/.exec(text(source, ['NJ', 'nj', 'NJMC', 'njmc', 'NJDM', 'njdm'])) ?? [''])[0];
  return {
    studentNumber: text(source, ['XH', 'xh', 'YHDM', 'yhdm']),
    recordId: text(source, ['xjid', 'XJID', 'ID', 'id']),
    studentType,
    grade,
  };
}

/** `getXs` 的返回：`{"content":[{"xjid":"…"}]}`。 */
export function parseRecordId(body) {
  const parsed = parseJson(body);
  if (parsed === undefined) return '';
  const rows = arrayAt(asRow(parsed), ['content']);
  const first = rows?.[0];
  const row = asRow(first) ?? asRow(parsed);
  return text(row, ['xjid', 'XJID', 'id', 'ID']);
}

/** `queryqxnxq`：`{"XN":"2026-2027","XQ":"1"}` → `2026-20271`。 */
export function parseCurrentTerm(body) {
  const parsed = parseJson(body);
  if (parsed === undefined) return '';
  const rows = allObjects(parsed);
  for (const row of rows) {
    const code = joinTerm(text(row, ['XN', 'xn']), text(row, ['XQ', 'xq']));
    if (code !== '') return code;
  }
  return '';
}

/** `queryqxnxq` 还带 `R`，是成绩明细的总条数；当前实现不拉明细，只保留解析以备后用。 */
export function parseRecordTotal(body) {
  const parsed = parseJson(body);
  if (parsed === undefined) return 0;
  const row = asRow(parsed) ?? {};
  return Math.max(0, numberAt(row, ['R', 'r']) ?? 0);
}

/**
 * 培养方案 id：`queryfahHljdx` / `queryfah`。可能返回对象、裸字符串或带引号字符串。
 * @param {string} body
 * @returns {string}
 */
export function parsePlanId(body) {
  const parsed = parseJson(body);
  if (typeof parsed === 'string') {
    const value = parsed.trim();
    return /^[A-Za-z0-9_-]{8,}$/.test(value) ? value : '';
  }
  if (parsed !== undefined) {
    const source = allObjects(parsed).find((row) => text(row, ['FAH', 'fah', 'PYFADM', 'pyfadm']) !== '');
    if (source !== undefined) return text(source, ['FAH', 'fah', 'PYFADM', 'pyfadm']);
  }
  const raw = String(body ?? '').trim().replace(/^"|"$/g, '');
  return /^[A-Za-z0-9_-]{8,}$/.test(raw) ? raw : '';
}

/** 学分类别要求的行：兼容 `content.xflbyq` 的数组 / `list` / `rows` 三种形状。 */
function categoryRows(parsed) {
  if (parsed === undefined) return undefined;
  const root = asRow(parsed);
  if (root === undefined) return undefined;
  const content = objectAt(root, ['content']) ?? root;
  const container = objectAt(content, ['xflbyq', 'XFLBYQ']);
  return arrayAt(container, ['list', 'rows'])
    ?? arrayAt(content, ['xflbyq'])
    ?? arrayAt(content, ['list', 'rows'])
    ?? (Array.isArray(root.content) ? root.content : undefined);
}

/**
 * 学分类别要求。没有 `yqwcxf` 的行无法判断要求，直接丢掉（不补 0）。
 * @param {string} body
 * @returns {Array<object>|undefined}
 */
export function parseCategories(body) {
  const parsed = parseJson(body);
  const rows = categoryRows(parsed);
  if (rows === undefined) return undefined;
  const result = [];
  const seen = new Set();
  for (const item of rows) {
    const source = asRow(item);
    const required = numberAt(source, ['yqwcxf', 'YQWCXF']);
    if (source === undefined || required === undefined) continue;
    const name = text(source, ['kclbmc', 'KCLBMC']) || '未命名类别';
    const id = [
      text(source, ['kcxzdm', 'KCXZDM']),
      text(source, ['kclbdm', 'KCLBDM']),
      text(source, ['skyydm', 'SKYYDM']),
      name,
      text(source, ['zyfxmc', 'ZYFXMC']),
    ].filter((part) => part !== '').join('|');
    if (seen.has(id)) continue;
    seen.add(id);
    const completed = numberAt(source, ['ywcxf', 'YWCXF']) ?? 0;
    const remaining = numberAt(source, ['wwcxf', 'WWCXF']) ?? Math.max(0, required - completed);
    result.push({
      id,
      name,
      required,
      completed,
      remaining,
      passed: remaining <= 0.0001 || completed + 0.0001 >= required,
      nature: text(source, ['kcxzmc', 'KCXZMC']),
      language: text(source, ['skyymc', 'SKYYMC']),
      completedHours: numberAt(source, ['ywcxs', 'YWCXS']) ?? null,
      moocCredited: numberAt(source, ['moochdxf', 'MOOCHDXF']) ?? 0,
      moocEarned: numberAt(source, ['moocsjhdxf', 'MOOCSJHDXF']) ?? 0,
    });
  }
  return result;
}

/**
 * `queryBxkqk` 汇总。读不到返回 undefined；只要有一项读出来就返回对象，
 * 缺失项保持 null，调用方不会把它当成 0。
 * @param {string} body
 * @returns {object|undefined}
 */
export function parseSummary(body) {
  const parsed = parseJson(body);
  if (parsed === undefined) return undefined;
  const root = asRow(parsed);
  if (root === undefined) return undefined;
  const content = objectAt(root, ['content']) ?? root;
  const requirement = objectAt(content, ['yqmsxf', 'YQMSXF']) ?? content;
  const totalRequired = numberAt(requirement, ['YQXF', 'yqxf']);
  const totalCompleted = numberAt(content, ['ywcxf', 'YWCXF']);
  const totalRemaining = numberAt(content, ['wwcxf', 'WWCXF'])
    ?? (totalRequired !== undefined && totalCompleted !== undefined
      ? Math.max(0, totalRequired - totalCompleted)
      : undefined);
  const requiredCourses = numberAt(requirement, ['YQMS', 'yqms']);
  const completedCourses = numberAt(content, ['ywcms', 'YWCMS']);
  const remainingCourses = numberAt(content, ['wwcms', 'WWCMS']);
  const categories = parseCategories(body);
  if (totalRequired === undefined && totalCompleted === undefined && categories === undefined) return undefined;
  return {
    totalRequired: totalRequired ?? null,
    totalCompleted: totalCompleted ?? null,
    totalRemaining: totalRemaining ?? null,
    requiredCourses: requiredCourses ?? null,
    completedCourses: completedCourses ?? null,
    remainingCourses: remainingCourses ?? null,
    average: numberAt(requirement, ['XFJ', 'xfj']) ?? null,
    rank: numberAt(requirement, ['PM', 'pm']) ?? null,
    cohortSize: numberAt(requirement, ['ZYRS', 'zyrs']) ?? null,
    categories,
  };
}

/**
 * 培养课组。服务端是嵌套 `children`（每个节点也带 `fkzid`），这里摊平成
 * 带 `parentId` / `depth` 的列表；depth 用递归层级算，不依赖 `fkzid`。
 * @param {string} body
 * @returns {Array<object>|undefined}
 */
export function parseGroups(body) {
  const parsed = parseJson(body);
  const root = asRow(parsed);
  if (root === undefined) return undefined;
  const content = objectAt(root, ['content']) ?? root;
  const rows = arrayAt(root, ['content'])
    ?? arrayAt(content, ['mkyq', 'list', 'children'])
    ?? arrayAt(root, ['mkyq', 'list', 'children']);
  if (rows === undefined) return undefined;
  const result = [];
  const seen = new Set();
  const visit = (items, depth) => {
    if (depth > 20) return;
    for (const item of items) {
      const source = asRow(item);
      if (source === undefined) continue;
      const id = text(source, ['kzid', 'KZID']);
      const name = text(source, ['title', 'TITLE', 'kzmc', 'KZMC']);
      const children = arrayAt(source, ['children', 'CHILDREN']) ?? [];
      if (id !== '' && name !== '' && !seen.has(id)) {
        seen.add(id);
        const required = numberAt(source, ['yqxdxf', 'YQXDXF']);
        const completed = numberAt(source, ['wc_xf', 'WC_XF']) ?? 0;
        const requiredCourses = numberAt(source, ['yqxdms', 'YQXDMS']);
        const completedCourses = numberAt(source, ['wc_ms', 'WC_MS']) ?? 0;
        const explicit = booleanAt(source, ['sftg', 'SFTG']);
        const passed = explicit !== undefined
          ? explicit
          : (required === undefined && requiredCourses === undefined
            ? null
            : (required === undefined || completed + 0.0001 >= required)
              && (requiredCourses === undefined || completedCourses >= requiredCourses));
        result.push({
          id,
          parentId: text(source, ['fkzid', 'FKZID']),
          name,
          depth,
          required: required ?? null,
          completed,
          requiredCourses: requiredCourses ?? null,
          completedCourses,
          passed,
          hasChildren: children.length > 0,
          courses: [],
        });
      }
      visit(children, depth + 1);
    }
  };
  visit(rows, 0);
  const parentIds = new Set(result.map((group) => group.parentId).filter((id) => id !== ''));
  for (const group of result) group.hasChildren = group.hasChildren || parentIds.has(group.id);
  return result;
}

/** 课组内课程；`queryFaKzkc` 分页返回 `content.list`。 */
export function parseGroupCourses(body) {
  const parsed = parseJson(body);
  const root = asRow(parsed);
  if (root === undefined) return undefined;
  const content = objectAt(root, ['content']) ?? root;
  const rows = arrayAt(content, ['list'])
    ?? arrayAt(root, ['list']);
  if (rows === undefined) return undefined;
  const result = [];
  for (const item of rows) {
    const source = asRow(item);
    if (source === undefined) continue;
    const code = text(source, ['kcdm', 'KCDM']);
    const name = text(source, ['kcmc', 'KCMC']) || code;
    if (name === '') continue;
    result.push({
      code,
      name,
      credits: numberAt(source, ['xf', 'XF']) ?? 0,
      term: text(source, ['tjkkxnxq', 'TJKKXNXQ']),
      nature: text(source, ['kcxzmc', 'KCXZMC']),
      completed: text(source, ['sfyxkc', 'SFYXKC']) === '1'
        || text(source, ['zpcj', 'ZPCJ', 'xscj', 'XSCJ']) !== '',
    });
  }
  return result;
}

/** 分页页数；没有任何分页字段时按 1 页。 */
export function parsePageCount(body) {
  const parsed = parseJson(body);
  const root = asRow(parsed);
  if (root === undefined) return 1;
  const content = objectAt(root, ['content']) ?? root;
  return Math.max(1, Math.round(numberAt(content, ['pages', 'PAGES']) ?? numberAt(root, ['pages', 'PAGES']) ?? 1));
}

/* ---------------------------------------------------------- 组装 / 缺口 */

/**
 * 把分头读到的几段数据拼成 state.curriculum。纯函数，便于离线自检。
 * @param {object} input
 * @returns {object}
 */
export function assembleCurriculum(input = {}) {
  const identity = input.identity ?? {};
  const summary = input.summary ?? {};
  const explicitCategories = Array.isArray(input.categories) && input.categories.length > 0
    ? input.categories
    : (summary.categories ?? []);
  const groups = (Array.isArray(input.groups) ? input.groups : []).map((group) => ({
    ...group,
    courses: Array.isArray(input.groupCourses?.[group.id]) ? input.groupCourses[group.id] : [],
  }));
  return {
    planId: String(input.planId ?? ''),
    studentType: String(identity.studentType ?? input.studentType ?? ''),
    grade: String(identity.grade ?? ''),
    term: String(input.term ?? ''),
    fetchedAt: String(input.now ?? new Date().toISOString()),
    source: 'jwts',
    totalRequired: summary.totalRequired ?? null,
    totalCompleted: summary.totalCompleted ?? null,
    totalRemaining: summary.totalRemaining ?? null,
    requiredCourses: summary.requiredCourses ?? null,
    completedCourses: summary.completedCourses ?? null,
    categories: explicitCategories,
    groups,
    notices: Array.isArray(input.notices) ? input.notices : [],
  };
}

/**
 * 选课建议要吃的输入：只返回**还没修满**的类别与课组，按剩余学分降序。
 * `required` 未知的条目不进缺口列表 —— 不知道就不下结论。
 * @param {object|null} curriculum
 * @returns {{fetchedAt: string, totalRequired: number|null, totalCompleted: number|null, totalRemaining: number|null, categories: Array<object>, groups: Array<object>}}
 */
export function gapsFromCurriculum(curriculum) {
  const empty = {
    fetchedAt: '',
    totalRequired: null,
    totalCompleted: null,
    totalRemaining: null,
    categories: [],
    groups: [],
  };
  if (curriculum === null || typeof curriculum !== 'object') return empty;
  const unfinished = (item) => {
    if (item === null || typeof item !== 'object') return false;
    if (item.passed === true) return false;
    if (typeof item.remaining === 'number' && item.remaining > 0.0001) return true;
    return typeof item.required === 'number'
      && typeof item.completed === 'number'
      && item.completed + 0.0001 < item.required;
  };
  const byRemaining = (left, right) => {
    const a = typeof left.remaining === 'number' ? left.remaining : -1;
    const b = typeof right.remaining === 'number' ? right.remaining : -1;
    return b - a || String(left.name).localeCompare(String(right.name), 'zh-CN');
  };
  const categories = (curriculum.categories ?? []).filter(unfinished).map((item) => ({ ...item })).sort(byRemaining);
  const groups = (curriculum.groups ?? []).filter(unfinished).map((item) => ({
    ...item,
    remaining: typeof item.remaining === 'number'
      ? item.remaining
      : (typeof item.required === 'number' ? Math.max(0, item.required - (item.completed ?? 0)) : null),
  })).sort(byRemaining);
  const totalRequired = typeof curriculum.totalRequired === 'number' ? curriculum.totalRequired : null;
  const totalCompleted = typeof curriculum.totalCompleted === 'number' ? curriculum.totalCompleted : null;
  const totalRemaining = typeof curriculum.totalRemaining === 'number'
    ? curriculum.totalRemaining
    : (totalRequired !== null && totalCompleted !== null ? Math.max(0, totalRequired - totalCompleted) : null);
  return {
    fetchedAt: String(curriculum.fetchedAt ?? ''),
    totalRequired,
    totalCompleted,
    totalRemaining,
    categories,
    groups,
  };
}

/* ---------------------------------------------------------------- 请求 */

function headers(base, referer) {
  return {
    accept: '*/*',
    'accept-language': 'zh-CN,zh;q=0.9',
    'cache-control': 'no-cache',
    rolecode: '01',
    'x-requested-with': 'XMLHttpRequest',
    origin: base,
    referer: `${base}${referer}`,
  };
}

/** 会话级失败：网络 / 网关 / 会话过期。遇到这些继续请求没有意义。 */
function fatalGuard(result, what) {
  if (result.gateway === 'network-error') {
    return failure('network-error', `连不上教务（${what}）：${String(result.detail ?? '').trim() || '网络错误'}。`, { detail: result.detail });
  }
  if (result.gateway === 'need-login') {
    return failure('gateway-login', '网关判定未登录，请先在「导入」里重新登录教务。');
  }
  if (result.gateway === 'session-expired' || result.status === 401 || result.status === 403) {
    return failure('session-expired', '教务会话已失效，请重新登录后再读取学分进度。');
  }
  return null;
}

/** 简单并发限制；保持输入顺序。 */
async function mapLimit(items, limit, worker) {
  const results = new Array(items.length);
  let next = 0;
  const run = async () => {
    while (next < items.length) {
      const index = next;
      next += 1;
      results[index] = await worker(items[index], index);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, run));
  return results;
}

/**
 * 抓取培养方案与学分进度。
 *
 * @param {{cookies: Array<object>, base: string, now?: string}} options
 * @returns {Promise<object>} 成功 `{ok:true, curriculum, jar}`；失败带 reason / message
 */
export async function fetchCurriculum(options = {}) {
  const cookies = options.cookies;
  if (!Array.isArray(cookies) || cookies.length === 0) {
    return failure('no-cookie', '还没有教务会话。请先在「导入」里登录一次本部本科教务。');
  }
  const base = String(options.base ?? '').replace(/\/+$/, '');
  let hostname = '';
  try {
    hostname = new URL(base).hostname;
  } catch {
    return failure('network-error', `教务地址无效（${base}）。`);
  }
  const jar = new Jar(cookies, hostname);
  const send = (path, body, { json = false, referer = REFERER } = {}) => request(jar, base, path, {
    method: 'POST',
    ...(json ? { json: JSON.stringify(body ?? {}) } : { form: new URLSearchParams(body ?? {}).toString() }),
    headers: headers(base, referer),
  });

  const notices = [];

  /* 1. 学籍身份 */
  let response = await send('/UserManager/queryxsxx', {}, { referer: IDENTITY_REFERER });
  let fatal = fatalGuard(response, '学籍身份');
  if (fatal !== null) return fatal;
  if (response.gateway !== 'ok') return failure('network-error', `读取学籍身份失败：教务返回 HTTP ${response.status}。`);
  const identity = parseIdentity(response.body);
  if (identity === undefined || identity.studentNumber === '') {
    return failure('parse-error', '教务返回的学籍身份无法识别（没找到学号）。');
  }
  if (identity.studentType === '2') {
    return failure('unsupported-student-type', '本部研究生的培养方案暂不支持；本功能先只做本部本科。');
  }

  /* 2. 学籍标识 */
  response = await send('/cjgl/cjzhtjcx/cjcx/getXs', { xjidorxh: identity.studentNumber }, { json: true });
  fatal = fatalGuard(response, '学籍标识');
  if (fatal !== null) return fatal;
  if (response.gateway !== 'ok') return failure('network-error', `读取学籍标识失败：教务返回 HTTP ${response.status}。`);
  const recordId = parseRecordId(response.body) || identity.recordId;
  if (recordId === '') return failure('parse-error', '教务没有返回学籍标识（xjid）。');

  /* 3. 当前学期 */
  response = await send('/cjgl/cjzhtjcx/cjcx/queryqxnxq?sf_request_type=ajax', {});
  fatal = fatalGuard(response, '当前学期');
  if (fatal !== null) return fatal;
  if (response.gateway !== 'ok') return failure('network-error', `读取当前学期失败：教务返回 HTTP ${response.status}。`);
  const term = parseCurrentTerm(response.body);
  if (term === '') return failure('parse-error', '教务没有返回当前学期（XN / XQ）。');

  /* 4. 培养方案 id：先 Hljdx，拿不到再退回 queryfah */
  const planFields = {
    xh: identity.studentNumber,
    pylx: identity.studentType || '1',
    falxdm: '1',
  };
  let planId = '';
  for (const endpoint of ['queryfahHljdx', 'queryfah']) {
    response = await send(`/cjgl/cjzhtjcx/cjcx/${endpoint}?sf_request_type=ajax`, planFields);
    fatal = fatalGuard(response, '培养方案');
    if (fatal !== null) return fatal;
    if (response.gateway !== 'ok') continue;
    planId = parsePlanId(response.body);
    if (planId !== '') break;
  }
  if (planId === '') return failure('parse-error', '个人培养方案读取失败：教务没有返回方案 id。');

  const common = {
    xjid: recordId,
    zyfxdm: null,
    pylx: identity.studentType || '1',
    fah: planId,
  };

  /* 5. 已修学分汇总 */
  response = await send('/cjgl/cjzhtjcx/cjcx/queryBxkqk?sf_request_type=ajax', {
    ...common,
    xh: identity.studentNumber,
    nj: identity.grade,
    jzxnxq: term,
  }, { json: true });
  fatal = fatalGuard(response, '培养方案完成度');
  if (fatal !== null) return fatal;
  let summary;
  if (response.status === 404) {
    notices.push('教务暂未提供汇总学分；总学分要求与已修学分暂不可用。');
  } else if (response.gateway !== 'ok') {
    return failure('network-error', `读取培养方案完成度失败：教务返回 HTTP ${response.status}。`);
  } else {
    summary = parseSummary(response.body);
    if (summary === undefined) return failure('parse-error', '培养方案完成度返回的内容无法识别。');
  }

  /* 6. 学分类别要求（可选；失败记 notice，不让整次刷新失败） */
  let categories;
  response = await send('/cjgl/cjzhtjcx/cjcx/queryXflbyq1?sf_request_type=ajax', {
    ...common,
    current: 1,
    pageSize: 200,
  }, { json: true });
  fatal = fatalGuard(response, '学分类别要求');
  if (fatal !== null) return fatal;
  if (response.gateway !== 'ok') {
    notices.push('学分类别要求暂未获取，可刷新重试。');
  } else {
    categories = parseCategories(response.body);
    if (categories === undefined) notices.push('学分类别要求解析失败，可刷新重试。');
  }

  /* 7. 培养课组（可选） */
  let groups;
  response = await send('/cjgl/cjzhtjcx/cjcx/queryMkyq?sf_request_type=ajax', common, { json: true });
  fatal = fatalGuard(response, '培养课组');
  if (fatal !== null) return fatal;
  if (response.gateway !== 'ok') {
    notices.push('培养课组暂未获取，可刷新重试。');
  } else {
    groups = parseGroups(response.body);
    if (groups === undefined) notices.push('培养课组解析失败，可刷新重试。');
  }

  /* 8. 未通过课组的课程清单（只读；失败不拖垮整次刷新） */
  const groupCourses = {};
  const eligible = (groups ?? [])
    .filter((group) => group.id !== '' && group.hasChildren === false && group.passed !== true)
    .slice(0, MAX_GROUPS_FOR_COURSES);
  if ((groups ?? []).length > 0 && eligible.length === 0) {
    // 没有叶子课组（或全部已通过）时不用发请求。
  }
  if (eligible.length > 0) {
    const results = await mapLimit(eligible, GROUP_CONCURRENCY, async (group) => {
      const rows = [];
      let pages = 1;
      for (let page = 1; page <= Math.min(pages, MAX_GROUP_PAGES); page += 1) {
        const result = await send('/cjgl/cjzhtjcx/cjcx/queryFaKzkc?sf_request_type=ajax', {
          current: page,
          pageSize: 200,
          xn: null,
          xq: null,
          yxdm: null,
          kzid: group.id,
          kzlx: '0',
          kcxzdm: null,
          kclbdm: null,
          kzmc: group.name,
          kcmc: '',
          orderby: null,
          sxjx: null,
          ...common,
          nj: identity.grade,
        }, { json: true });
        const denied = fatalGuard(result, `课组「${group.name}」`);
        if (denied !== null) return { fatal: denied };
        if (result.gateway !== 'ok') return { failed: true };
        const items = parseGroupCourses(result.body);
        if (items === undefined) return { failed: true };
        rows.push(...items);
        if (page === 1) pages = Math.min(parsePageCount(result.body), MAX_GROUP_PAGES);
      }
      return { rows };
    });
    let failedGroups = 0;
    for (const result of results) {
      if (result.fatal !== undefined) return result.fatal;
      if (result.failed === true) { failedGroups += 1; continue; }
    }
    for (let index = 0; index < eligible.length; index += 1) {
      const rows = results[index].rows;
      if (Array.isArray(rows)) groupCourses[eligible[index].id] = rows;
    }
    if (failedGroups > 0) notices.push(`有 ${failedGroups} 个课组的课程清单未获取，已保留课组学分要求。`);
    const unfinishedLeaves = (groups ?? []).filter((group) => group.hasChildren === false && group.passed !== true).length;
    if (unfinishedLeaves > MAX_GROUPS_FOR_COURSES) {
      notices.push(`未修满课组较多，只读取了前 ${MAX_GROUPS_FOR_COURSES} 个课组的课程清单。`);
    }
  }

  const curriculum = assembleCurriculum({
    identity,
    term,
    planId,
    summary,
    categories,
    groups,
    groupCourses,
    notices,
    now: options.now,
  });
  return { ok: true, curriculum, jar: jar.export() };
}
