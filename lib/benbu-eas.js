/**
 * dsh-hita · 本部教务（旧版 EAS HTML 页面）只读接口
 *
 * 本部不是深圳那套 JSON 接口，而是 `/loginCAS` 之后的服务端渲染页面：
 *
 *   学习进度      GET  /jdcx/queryXsjdcx
 *   学生选课      GET  /kbcx/queryXsxkXq（`xnxq` 可选，默认当前学期）
 *   已选课程明细  GET  /xsxk/queryYxkc（带上课时间，冲突检测用）
 *   备选课程      GET  /xsxk/queryXsxk?pageXklb=<类别> → 提交表单到 queryXsxkList
 *   毕业学分要求  POST /pyfa/queryPyfx（页面Bbh / 页面Yxdm / 页面Zydm 三个参数）
 *
 * 设计原则：
 * 1. **只读**：这里只有查询请求。没有提交选课、没有购物车、没有写 state.json
 *    业务字段、没有快照。唯一可能落盘的是网关轮换后的会话 Cookie，由调用方
 *    按既有约定写回 session.json。
 * 2. **按表头认列**：页面 class / 列顺序都不可靠，解析器按表头文字找列；认不出
 *    表头就报 parse-error，不按固定下标硬读出一份错数据。
 * 3. **参数不许猜**：`/pyfa/queryPyfx` 的三个参数从页面表单默认值 / 显式入参
 *    取。两者都没有时返回 `need-parameters` 和页面上的可选项，让调用方选一次，
 *    而不是拿一个猜的院系专业去查出一份别人的培养方案。
 * 4. **一次失败就停**：网关对连续探测很敏感，失败直接返回原因，不重试、
 *    不并发轰炸。
 *
 * 真实会话未实测（见 issue #28 的说明）；解析器以 issue 里记录的 2026-12-02
 * 表头与样例行为准，用离线 fixture 自检。页面真实 HTML 未拿到，fixture 是按
 * 表头/字段构造的，不是原始抓包 —— PR 描述里会如实标注。
 */

import { Jar, request } from './http.js';
import {
  text, compact, tables, findTable, columnsOf, findForm, selectOptions, formFields, fieldMap,
} from './html-table.js';
import { parseSemester, parseWeeks } from './selection.js';

/* ------------------------------------------------------------------ 路径 */

export const BENBU_PROGRESS_PATH = '/jdcx/queryXsjdcx';
export const BENBU_CREDIT_PATH = '/pyfa/queryPyfx';
export const BENBU_SELECTED_PATH = '/kbcx/queryXsxkXq';
export const BENBU_YXKC_PATH = '/xsxk/queryYxkc';
export const BENBU_CATALOG_PATH = '/xsxk/queryXsxk';
export const BENBU_CATALOG_LIST_PATH = '/xsxk/queryXsxkList';

/**
 * 选课页面的类别代码（issue #28 从菜单解析的 18 项里能查询的 14 项）。
 * 只作为调用方提示；不硬编码进查询流程，页面返回什么就认什么。
 */
export const BENBU_SELECTION_CATEGORIES = [
  { code: 'bx', name: '必修' },
  { code: 'xx', name: '专业限选及专业选修' },
  { code: 'yy', name: '英语' },
  { code: 'ty', name: '体育' },
  { code: 'qxrx', name: '全校任选' },
  { code: 'szxx', name: '文化素质选修' },
  { code: 'cxyx', name: '创新研修' },
  { code: 'cxsy', name: '创新实验' },
  { code: 'cxcy', name: '创新创业' },
  { code: 'xsyt', name: '新生研讨' },
  { code: 'mooc', name: 'MOOC' },
  { code: 'szjz', name: '素质讲座' },
  { code: 'kzy', name: '辅修课程' },
  { code: 'wzy', name: '微专业选课' },
  { code: 'kzyfzxk_xj', name: '跨专业发展-校级体系' },
  { code: 'kzyfzxk_fx', name: '跨专业发展-辅修/院级' },
];

/** 默认备选课程类别：必修。缺口最大、也最常用；调用方可以显式换。 */
export const DEFAULT_CATEGORY = 'bx';

const READ_ONLY = true;
export { READ_ONLY };

/* ------------------------------------------------------------ 基础工具 */

function failure(reason, message, extra = {}) {
  return { ok: false, reason, message, ...extra };
}

function numberFromCell(cell) {
  const raw = String(cell ?? '').trim();
  if (raw === '') return undefined;
  const match = /-?\d+(?:\.\d+)?/.exec(raw.replace(/,/g, ''));
  if (match === null) return undefined;
  const value = Number(match[0]);
  return Number.isFinite(value) ? value : undefined;
}

function numbersInCell(cell) {
  const result = [];
  for (const match of String(cell ?? '').replace(/,/g, '').matchAll(/-?\d+(?:\.\d+)?/g)) {
    const value = Number(match[0]);
    if (Number.isFinite(value)) result.push(value);
  }
  return result;
}

function cellAt(row, index) {
  if (!row || index === undefined || index < 0) return '';
  return String(row.cells?.[index] ?? '').trim();
}

/** 表头行里挑出最多命中的一行。 */
function headerInfo(table, spec) {
  let best = null;
  const rows = table?.rows ?? [];
  for (let index = 0; index < Math.min(4, rows.length); index += 1) {
    const columns = columnsOf(rows[index].cells, spec);
    const count = Object.keys(columns).length;
    if (count === 0) continue;
    if (best === null || count > best.count) best = { index, columns, count };
  }
  return best;
}

/** 某张表的表头文字（用于先分类再解析）。 */
function headerLabels(table) {
  const rows = table?.rows ?? [];
  for (let index = 0; index < Math.min(3, rows.length); index += 1) {
    const cells = rows[index].cells.filter((cell) => cell !== '');
    if (cells.length >= 2) return cells.map((cell) => compact(cell));
  }
  return [];
}

function looksLikeLoginPage(html) {
  const source = String(html ?? '');
  return /authserver\/login|统一身份认证|请输入用户名|name=["']username["']|id=["']fm1["']/i.test(source);
}

function absoluteAction(action, fallbackPath) {
  const raw = String(action ?? '').trim();
  if (raw === '' || raw === '#' || raw.toLowerCase().startsWith('javascript:')) return fallbackPath;
  if (/^https?:\/\//i.test(raw)) return raw;
  const withoutBase = raw.replace(/^\.?\//, '');
  return `/${withoutBase}`;
}

function requestHeaders(base, path) {
  return {
    accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
    'accept-language': 'zh-CN,zh;q=0.9',
    'cache-control': 'no-cache',
    referer: `${base}${path}`,
  };
}

/** 会话级失败：网络 / 网关 / 页面过期。遇到这些继续请求没有意义。 */
function fatalGuard(result, what) {
  if (result?.gateway === 'network-error') {
    return failure('network-error', `连不上教务（${what}）：${String(result.detail ?? '').trim() || '网络错误'}。`, { detail: result.detail });
  }
  if (result?.gateway === 'need-login') {
    return failure('gateway-login', `网关判定未登录（${what}），请先在「导入」里重新登录本部本科教务。`);
  }
  if (result?.gateway === 'session-expired' || result?.status === 401 || result?.status === 403) {
    return failure('session-expired', `教务会话已失效（${what}），请重新登录后再读取。`);
  }
  return null;
}

function responseFailure(result, what) {
  const fatal = fatalGuard(result, what);
  if (fatal !== null) return fatal;
  if (result?.gateway !== 'ok') {
    return failure('network-error', `读取${what}失败：教务返回 HTTP ${result?.status ?? 0}。`);
  }
  if (looksLikeLoginPage(result.body)) {
    return failure('session-expired', `读取${what}时教务返回了登录页，请重新登录。`);
  }
  return null;
}

function parseJsonLikeFailure(body) {
  // 旧版页面正常是 HTML；如果服务端因为会话问题返回 JSON 错误，给一个可读原因。
  const raw = String(body ?? '').trim();
  if (raw.startsWith('{') && raw.endsWith('}')) {
    try {
      const parsed = JSON.parse(raw);
      const message = String(parsed?.message ?? parsed?.msg ?? parsed?.error ?? '').trim();
      if (message !== '') return message;
    } catch { /* 当 HTML 继续 */ }
  }
  return '';
}

/* -------------------------------------------------------------- 时间解析 */

const WEEKDAY = { 一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6, 日: 7, 天: 7 };

function periodRuns(raw) {
  const numbers = [];
  for (const part of String(raw ?? '').replace(/[，、]/g, ',').split(',')) {
    const piece = part.trim();
    if (piece === '') continue;
    const range = piece.match(/^(\d+)\s*[-~－—至]\s*(\d+)$/);
    if (range !== null) {
      const from = Math.min(Number(range[1]), Number(range[2]));
      const to = Math.max(Number(range[1]), Number(range[2]));
      for (let value = from; value <= to; value += 1) numbers.push(value);
      continue;
    }
    if (/^\d+$/.test(piece)) numbers.push(Number(piece));
  }
  const sorted = [...new Set(numbers)].filter((value) => value >= 1 && value <= 14).sort((a, b) => a - b);
  const runs = [];
  for (const value of sorted) {
    const last = runs[runs.length - 1];
    if (last !== undefined && value === last.end + 1) last.end = value;
    else runs.push({ begin: value, end: value });
  }
  return runs;
}

function cleanLocation(raw) {
  return String(raw ?? '')
    .replace(/[◇◆]/g, ' ')
    .replace(/^[\s,，;；:：、\-→]+/, '')
    .replace(/[\s,，;；:：、\-]+$/, '')
    .trim();
}

/**
 * 解析教务「上课信息」里的时间。
 *
 * 样例（issue #28 抓到的真实文本）：
 *   `霍雷 · [1-17周]星期二第5,6节◇致知21，[1-17周]星期四第3,4节◇致知12`
 *   `王健 · {2-16周}`（实验课，没有星期节次 → 时间未知）
 *   `崔洪国 · [1-4周]周四9,10,11,12节◇B12,[1-4周]周二9,10,11,12节◇B12`
 *
 * @param {string} raw
 * @returns {Array<{dayOfWeek: number, beginSection: number, endSection: number, sectionCount: number, weeks: number[], classroom: string, teacher: string}>}
 */
export function parseMeetingText(raw) {
  const source = text(raw);
  if (source === '') return [];
  const teacher = (() => {
    const before = source.split(/[·|]/)[0].trim();
    return before !== source.trim() && !/(?:星期|周)[一二三四五六日天]/.test(before) ? before : '';
  })();
  const meetings = [];
  const pattern = /(?:\[([^\]]*)\]|\{([^}]*)\})?\s*(?:星期|周)([一二三四五六日天])\s*第?\s*([0-9,，、\-~－—至]+)\s*节(?:\s*[◇◆]?\s*([^，,;；\n]*))?/g;
  for (const match of source.matchAll(pattern)) {
    const weekText = match[1] ?? match[2] ?? '';
    const weeks = weekText === '' ? [] : parseWeeks(`${weekText}周`);
    const dayOfWeek = WEEKDAY[match[3]];
    if (!Number.isInteger(dayOfWeek)) continue;
    const runs = periodRuns(match[4]);
    if (runs.length === 0) continue;
    const classroom = cleanLocation(match[5]);
    for (const run of runs) {
      meetings.push({
        dayOfWeek,
        beginSection: run.begin,
        endSection: run.end,
        sectionCount: run.end - run.begin + 1,
        weeks,
        classroom,
        teacher,
      });
    }
  }
  const seen = new Set();
  return meetings.filter((meeting) => {
    const key = `${meeting.dayOfWeek}|${meeting.beginSection}|${meeting.endSection}|${meeting.weeks.join(',')}|${meeting.classroom}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/* ---------------------------------------------------------- 学习进度页面 */

const SUMMARY_SPEC = {
  requiredCourses: ['要求门数'],
  completedCourses: ['已完成门数'],
  remainingCourses: ['未完成门数'],
  requiredCredits: ['要求学分'],
  completedCredits: ['已完成学分'],
  remainingCredits: ['未完成学分'],
};

const CATEGORY_SPEC = {
  name: ['指标名称'],
  detail: ['学分类别'],
  required: ['要求学分'],
  completed: ['已完成'],
  remaining: ['未完成'],
};

const MODULE_SPEC = {
  name: ['模块名称'],
  requiredNature: ['是否必修'],
  completedCourses: ['已完成门数'],
  requiredCourses: ['要求门数'],
  completedCredits: ['已完成学分'],
  requiredCredits: ['要求学分'],
  completedModules: ['已完成模块数'],
  requiredModules: ['要求模块数'],
  passed: ['模块是否通过'],
};

function compactLabel(cell) {
  return compact(cell);
}

/**
 * 从「标签行 + 数值行」或「标签/数值同格」的布局里取数。
 * 学习进度的必修汇总在有的页面是横表，有的是两行，这里都兼容。
 */
function labelValueMap(rows, spec) {
  const result = {};
  const phrases = Object.entries(spec).flatMap(([field, aliases]) => aliases.map((alias) => ({ field, label: compactLabel(alias) })));
  for (let rowIndex = 0; rowIndex < (rows ?? []).length; rowIndex += 1) {
    const cells = rows[rowIndex]?.cells ?? [];
    for (let index = 0; index < cells.length; index += 1) {
      const label = compactLabel(cells[index]);
      if (label === '') continue;
      const hit = phrases.find((phrase) => phrase.label === label || label.includes(phrase.label));
      if (hit === undefined || result[hit.field] !== undefined) continue;
      const sameRow = numberFromCell(cells[index + 1]);
      if (sameRow !== undefined && !phrases.some((phrase) => phrase.label === compactLabel(cells[index + 1]))) {
        result[hit.field] = sameRow;
        continue;
      }
      const below = numberFromCell(rows[rowIndex + 1]?.cells?.[index]);
      if (below !== undefined) result[hit.field] = below;
    }
  }
  return result;
}

function parseProgressSummary(tablesList) {
  const table = findTable(tablesList, SUMMARY_SPEC, { minColumns: 4 });
  const summary = {};
  if (table !== null) {
    const row = table.table.rows[table.headerIndex + 1];
    for (const field of Object.keys(SUMMARY_SPEC)) {
      const value = numberFromCell(cellAt(row, table.columns[field]));
      if (value !== undefined) summary[field] = value;
    }
  }
  if (Object.keys(summary).length < 4) {
    for (const item of tablesList) {
      // 只拿「确实像必修汇总」的表兜底，避免从学分类别表里把某个 6 学分当成总要求。
      // 汇总可能是横表（标签在第一行）、竖表（标签分散在多行）或单行「标签 + 值」，
      // 所以看整张表的标签数，而不是只看第一行。
      const labelCount = (item.rows ?? []).reduce((count, row) => count + (row.cells ?? []).filter((cell) => Object.values(SUMMARY_SPEC)
        .some((aliases) => aliases.some((alias) => compact(cell).includes(compact(alias))))).length, 0);
      if (labelCount < 3) continue;
      const fallback = labelValueMap(item.rows, SUMMARY_SPEC);
      for (const [field, value] of Object.entries(fallback)) {
        if (summary[field] === undefined) summary[field] = value;
      }
    }
  }
  if (summary.requiredCredits !== undefined && summary.completedCredits !== undefined && summary.remainingCredits === undefined) {
    summary.remainingCredits = Math.max(0, summary.requiredCredits - summary.completedCredits);
  }
  return Object.keys(summary).length === 0 ? null : summary;
}

function parseProgressCategories(tablesList) {
  const table = findTable(tablesList, CATEGORY_SPEC, { minColumns: 3 });
  if (table === null) return [];
  const result = [];
  const seen = new Set();
  for (const row of table.table.rows.slice(table.headerIndex + 1)) {
    const name = cellAt(row, table.columns.name) || cellAt(row, table.columns.detail);
    if (name === '') continue;
    const detail = cellAt(row, table.columns.detail);
    const required = numberFromCell(cellAt(row, table.columns.required));
    const completedRaw = numberFromCell(cellAt(row, table.columns.completed));
    const remainingRaw = numberFromCell(cellAt(row, table.columns.remaining));
    const completed = completedRaw ?? (required !== undefined && remainingRaw !== undefined ? Math.max(0, required - remainingRaw) : undefined);
    const remaining = remainingRaw ?? (required !== undefined && completed !== undefined ? Math.max(0, required - completed) : undefined);
    const id = `${detail}|${name}`;
    if (seen.has(id)) continue;
    seen.add(id);
    result.push({
      id,
      name,
      detail,
      required: required ?? null,
      completed: completed ?? null,
      remaining: remaining ?? null,
      passed: remaining !== undefined
        ? remaining <= 0.0001
        : (required !== undefined && completed !== undefined ? completed + 0.0001 >= required : null),
      nature: detail,
    });
  }
  return result;
}

/** 模块表的行可能是「已完成|要求」两值一格，按表头里出现顺序取。 */
function modulePairColumns(headerCells) {
  const pairs = {};
  headerCells.forEach((cell, index) => {
    const label = compact(cell);
    if (label.includes('已完成门数') && label.includes('要求门数')) pairs.courses = index;
    if (label.includes('已完成学分') && label.includes('要求学分')) pairs.credits = index;
    if (label.includes('已完成模块数') && label.includes('要求模块数')) pairs.modules = index;
  });
  return pairs;
}

function parseProgressModules(tablesList) {
  let table = findTable(tablesList, MODULE_SPEC, { minColumns: 3 });
  if (table === null) {
    // 有些页面只给「模块名称 + 要求学分 + 是否通过」，没有门数。
    table = findTable(tablesList, { name: ['模块名称'], requiredCredits: ['要求学分'], passed: ['模块是否通过'] }, { minColumns: 2 });
  }
  if (table === null) return [];
  const headerRow = table.table.rows[table.headerIndex];
  const pairs = modulePairColumns(headerRow?.cells ?? []);
  const columns = table.columns;
  const result = [];
  for (const row of table.table.rows.slice(table.headerIndex + 1)) {
    const name = cellAt(row, columns.name);
    if (name === '') continue;
    const pairCourses = pairs.courses === undefined ? [] : numbersInCell(cellAt(row, pairs.courses));
    const pairCredits = pairs.credits === undefined ? [] : numbersInCell(cellAt(row, pairs.credits));
    const pairModules = pairs.modules === undefined ? [] : numbersInCell(cellAt(row, pairs.modules));
    const completedCourses = pairCourses.length > 0
      ? pairCourses[0]
      : numberFromCell(cellAt(row, columns.completedCourses));
    const requiredCourses = pairCourses.length > 1
      ? pairCourses[1]
      : numberFromCell(cellAt(row, columns.requiredCourses));
    const completedCredits = pairCredits.length > 0
      ? pairCredits[0]
      : numberFromCell(cellAt(row, columns.completedCredits));
    const requiredCredits = pairCredits.length > 1
      ? pairCredits[1]
      : numberFromCell(cellAt(row, columns.requiredCredits));
    const completedModules = pairModules.length > 0
      ? pairModules[0]
      : numberFromCell(cellAt(row, columns.completedModules));
    const requiredModules = pairModules.length > 1
      ? pairModules[1]
      : numberFromCell(cellAt(row, columns.requiredModules));
    const passedText = compact(cellAt(row, columns.passed));
    let passed = null;
    if (passedText !== '') {
      if (/未通过|不通过|未修满|否/.test(passedText)) passed = false;
      else if (/已通过|通过|已完成|是/.test(passedText)) passed = true;
    }
    const natureText = compact(cellAt(row, columns.requiredNature));
    const requiredNature = natureText === '' ? null : (/必修|是/.test(natureText) && !/选修|否/.test(natureText));
    result.push({
      id: `benbu-module:${name}`,
      name,
      requiredCourses: requiredCourses ?? null,
      requiredCredits: requiredCredits ?? null,
      completedCourses: completedCourses ?? null,
      completedCredits: completedCredits ?? null,
      completedModules: completedModules ?? null,
      requiredModules: requiredModules ?? null,
      passed,
      requiredNature,
    });
  }
  return result;
}

/** 从纯文本里认「截至学年学期到：2026秋季」。 */
function parseTermLabel(html) {
  const plain = text(html);
  const explicit = /截至[^：:\n]{0,20}[：:]\s*([^\s<，。;；、]+)/.exec(plain);
  if (explicit !== null) return explicit[1].trim();
  const season = /(20\d{2})\s*(春|秋|夏季|冬季)/.exec(plain);
  return season === null ? '' : `${season[1]}${season[2]}`;
}

/**
 * 解析学习进度页（`GET /jdcx/queryXsjdcx`）。
 *
 * 三块：必修汇总 / 学分类别要求 / 模块要求。三块都可能缺失（页面改版、空数据），
 * 缺失的块给空数组 / null，不用 0 学分冒充「已修满」。
 *
 * @param {string} html
 * @returns {{termLabel: string, summary: object, categories: Array<object>, modules: Array<object>}|undefined}
 */
export function parseProgressPage(html) {
  const tablesList = tables(html);
  if (tablesList.length === 0) return undefined;
  const termLabel = parseTermLabel(html);
  const summary = parseProgressSummary(tablesList);
  const categories = parseProgressCategories(tablesList);
  const modules = parseProgressModules(tablesList);
  if (summary === null && categories.length === 0 && modules.length === 0 && termLabel === '') return undefined;
  return { termLabel, summary: summary ?? {}, categories, modules };
}

/* ---------------------------------------------------------- 毕业学分要求 */

const DIRECTION_SPEC = {
  name: ['专业方向名称'],
  requiredModules: ['要求模块数'],
  credits: ['学分'],
};

const REQUIREMENT_MODULE_SPEC = {
  code: ['模块代码'],
  name: ['模块名称'],
  requiredCourses: ['要求门数'],
  requiredCredits: ['要求学分'],
  requiredNature: ['是否必修'],
  category: ['课程类别'],
};

function parseCreditModules(tablesList) {
  const table = findTable(tablesList, REQUIREMENT_MODULE_SPEC, { minColumns: 3 });
  if (table === null) return [];
  const result = [];
  const seen = new Set();
  for (const row of table.table.rows.slice(table.headerIndex + 1)) {
    const name = cellAt(row, table.columns.name);
    const code = cellAt(row, table.columns.code);
    if (name === '' && code === '') continue;
    const id = `${code}|${name}`;
    if (seen.has(id)) continue;
    seen.add(id);
    const natureText = compact(cellAt(row, table.columns.requiredNature));
    let requiredNature = null;
    if (natureText !== '') {
      if (/必修|是/.test(natureText) && !/选修|否/.test(natureText)) requiredNature = true;
      else if (/选修|否|任选/.test(natureText)) requiredNature = false;
    }
    result.push({
      id: id === '|' ? `benbu-req:${name}` : id,
      code: code || '',
      name: name || code,
      requiredCourses: numberFromCell(cellAt(row, table.columns.requiredCourses)) ?? null,
      requiredCredits: numberFromCell(cellAt(row, table.columns.requiredCredits)) ?? null,
      requiredNature,
      category: cellAt(row, table.columns.category),
    });
  }
  return result;
}

function parseDirections(tablesList) {
  const table = findTable(tablesList, DIRECTION_SPEC, { minColumns: 2 });
  if (table === null) return [];
  const result = [];
  for (const row of table.table.rows.slice(table.headerIndex + 1)) {
    const name = cellAt(row, table.columns.name);
    if (name === '') continue;
    result.push({
      name,
      requiredModules: numberFromCell(cellAt(row, table.columns.requiredModules)) ?? null,
      credits: numberFromCell(cellAt(row, table.columns.credits)) ?? null,
    });
  }
  return result;
}

function parseCreditCategories(tablesList) {
  for (const table of tablesList) {
    const labels = headerLabels(table);
    if (!labels.includes('课程类别') || !labels.includes('学分')) continue;
    if (labels.includes('模块代码') || labels.includes('要求学分')) continue;
    const info = headerInfo(table, { name: ['课程类别'], credits: ['学分'] });
    if (info === null) continue;
    const result = [];
    for (const row of table.rows.slice(info.index + 1)) {
      const name = cellAt(row, info.columns.name);
      if (name === '') continue;
      result.push({ name, credits: numberFromCell(cellAt(row, info.columns.credits)) ?? null });
    }
    return result;
  }
  return [];
}

/** 培养方案参数：页面表单里的 name 可能是 pageBbh / bbh 等写法。 */
function parameterFields(form) {
  const fields = fieldMap(form?.fields ?? []);
  const pick = (...names) => {
    for (const name of names) {
      if (fields[name] !== undefined) return { name, value: fields[name] };
    }
    return null;
  };
  return {
    bbh: pick('pageBbh', 'bbh'),
    yxdm: pick('pageYxdm', 'yxdm'),
    zydm: pick('pageZydm', 'zydm'),
  };
}

/**
 * 解析毕业学分要求页（`GET/POST /pyfa/queryPyfx`）。
 *
 * @param {string} html
 * @returns {{directions: Array<object>, modules: Array<object>, creditCategories: Array<object>, form: object|null, params: object, options: object}|undefined}
 */
export function parseCreditRequirementsPage(html) {
  const tablesList = tables(html);
  if (tablesList.length === 0 && !/<form\b/i.test(String(html ?? ''))) return undefined;
  const form = findForm(html, (candidate) => {
    const names = (candidate.fields ?? []).map((field) => field.name);
    return names.some((name) => /^(page)?(Bbh|Yxdm|Zydm)$/i.test(name))
      || /queryPyfx/i.test(candidate.action)
      || /queryPyfx/i.test(candidate.html ?? '');
  }) ?? findForm(html, (candidate) => (candidate.fields ?? []).some((field) => ['pageBbh', 'pageYxdm', 'pageZydm'].includes(field.name)));
  const picked = parameterFields(form ?? { fields: formFields(html) });
  const params = {
    bbh: String(picked.bbh?.value ?? ''),
    yxdm: String(picked.yxdm?.value ?? ''),
    zydm: String(picked.zydm?.value ?? ''),
  };
  const optionsFor = (name, alias) => {
    const rows = selectOptions(html, name);
    return rows.length > 0 ? rows : selectOptions(html, alias);
  };
  const options = {
    bbh: optionsFor('pageBbh', 'bbh'),
    yxdm: optionsFor('pageYxdm', 'yxdm'),
    zydm: optionsFor('pageZydm', 'zydm'),
  };
  return {
    directions: parseDirections(tablesList),
    modules: parseCreditModules(tablesList),
    creditCategories: parseCreditCategories(tablesList),
    form,
    fields: picked,
    params,
    options,
  };
}

/* -------------------------------------------------------------- 选课页面 */

const SELECTED_SPEC = {
  term: ['学年学期'],
  code: ['课程代码'],
  name: ['课程名称'],
  classNumber: ['课序号'],
  category: ['课程类别'],
  nature: ['课程性质'],
  department: ['开课院系'],
  teacher: ['上课老师'],
  classroom: ['上课地点'],
  credits: ['学分'],
  hours: ['总学时', '学时'],
};

const YXKC_SPEC = {
  code: ['课程代码'],
  name: ['课程名称'],
  campus: ['校区', '开课校区'],
  meeting: ['上课信息'],
  category: ['课程类别'],
  nature: ['课程性质'],
  department: ['开课院系'],
  credits: ['学分'],
  capacity: ['已选/容量', '已选／容量'],
  selectTime: ['选课时间'],
  result: ['选课结果'],
};

const CATALOG_SPEC = {
  code: ['课程代码'],
  name: ['课程名称'],
  campus: ['校区', '开课校区'],
  meeting: ['上课信息'],
  category: ['课程类别'],
  module: ['课程模块'],
  nature: ['课程性质'],
  department: ['开课院系'],
  credits: ['学分'],
  hours: ['学时', '总学时'],
  capacity: ['已选/容量', '已选／容量'],
};

function parseCapacity(raw) {
  const numbers = numbersInCell(raw);
  if (numbers.length >= 2) return { selectedCount: numbers[0], capacity: numbers[1], remaining: numbers[1] - numbers[0] };
  if (numbers.length === 1) return { selectedCount: null, capacity: numbers[0], remaining: null };
  return { selectedCount: null, capacity: null, remaining: null };
}

function parseSelectedRows(table, columns, source, headerIndex) {
  const result = [];
  for (const row of table.rows.slice(headerIndex + 1)) {
    const code = cellAt(row, columns.code);
    const name = cellAt(row, columns.name);
    if (code === '' && name === '') continue;
    result.push({
      id: `${code}-${cellAt(row, columns.classNumber) || result.length}`,
      code,
      name,
      classNumber: cellAt(row, columns.classNumber),
      termLabel: cellAt(row, columns.term),
      category: cellAt(row, columns.category),
      nature: cellAt(row, columns.nature),
      department: cellAt(row, columns.department),
      teacher: cellAt(row, columns.teacher),
      classroom: cellAt(row, columns.classroom),
      credits: numberFromCell(cellAt(row, columns.credits)) ?? 0,
      hours: numberFromCell(cellAt(row, columns.hours)) ?? null,
      campus: '',
      slots: [],
      source,
    });
  }
  return result;
}

function parseMeetingRows(table, columns, source, headerIndex) {
  const result = [];
  for (const row of table.rows.slice(headerIndex + 1)) {
    const code = cellAt(row, columns.code);
    const name = cellAt(row, columns.name);
    if (code === '' && name === '') continue;
    const meetingText = cellAt(row, columns.meeting);
    const slots = parseMeetingText(meetingText);
    const teacherInMeeting = slots.find((slot) => slot.teacher !== '')?.teacher ?? '';
    const teacher = teacherInMeeting || splitTeacher(meetingText);
    const capacity = parseCapacity(cellAt(row, columns.capacity));
    const classroom = slots.find((slot) => slot.classroom !== '')?.classroom ?? '';
    result.push({
      id: `${code}-${result.length}`,
      code,
      name,
      campus: cellAt(row, columns.campus),
      teacher,
      classroom,
      category: cellAt(row, columns.category),
      module: cellAt(row, columns.module),
      nature: cellAt(row, columns.nature),
      department: cellAt(row, columns.department),
      credits: numberFromCell(cellAt(row, columns.credits)) ?? 0,
      hours: numberFromCell(cellAt(row, columns.hours)) ?? null,
      capacity: capacity.capacity,
      selectedCount: capacity.selectedCount,
      remaining: capacity.remaining,
      selectTime: cellAt(row, columns.selectTime),
      result: cellAt(row, columns.result),
      meetingText,
      slots: slots.map((slot) => ({
        dayOfWeek: slot.dayOfWeek,
        beginSection: slot.beginSection,
        endSection: slot.endSection,
        sectionCount: slot.sectionCount,
        weeks: slot.weeks,
        classroom: slot.classroom,
      })),
      source,
    });
  }
  return result;
}

function splitTeacher(meetingText) {
  const source = text(meetingText);
  const before = source.split(/[·|]/)[0].trim();
  return before !== source.trim() && !/(?:星期|周)[一二三四五六日天]/.test(before) ? before : '';
}

/** 解析 `/kbcx/queryXsxkXq` 的学生选课表。 */
export function parseSelectedCoursesPage(html) {
  const found = findTable(tables(html), SELECTED_SPEC, { minColumns: 4 });
  const terms = selectOptions(html, 'xnxq').length > 0 ? selectOptions(html, 'xnxq') : selectOptions(html, 'pageXnxq');
  const current = terms.find((option) => option.selected)?.value ?? terms.find((option) => option.value !== '')?.value ?? '';
  if (found === null) return terms.length > 0 ? { courses: [], terms, term: current } : undefined;
  return {
    courses: parseSelectedRows(found.table, found.columns, 'selected', found.headerIndex),
    terms,
    term: current,
  };
}

/** 解析 `/xsxk/queryYxkc` 的已选课程明细（带上课时间）。 */
export function parseYxkcPage(html) {
  const candidates = tables(html).filter((table) => {
    const labels = headerLabels(table);
    // 同一页面如果还渲染了「备选课程」表，别把备选当成已选。
    return labels.includes('选课结果') || labels.includes('选课时间');
  });
  const found = findTable(candidates, YXKC_SPEC, { minColumns: 3 });
  if (found === null) return undefined;
  return { courses: parseMeetingRows(found.table, found.columns, 'selected', found.headerIndex) };
}

/** 解析 `/xsxk/queryXsxkList` 的备选课程表。 */
export function parseCatalogListPage(html) {
  const candidates = tables(html).filter((table) => {
    const labels = headerLabels(table);
    // 「已选课程」表也有课程代码 / 上课信息 / 已选容量；用选课时间 / 选课结果把它排除。
    if (labels.includes('选课结果') || labels.includes('选课时间')) return false;
    return labels.includes('已选容量') || labels.includes('学时') || labels.includes('课程模块');
  });
  const found = findTable(candidates, CATALOG_SPEC, { minColumns: 3 });
  if (found === null) return undefined;
  return { courses: parseMeetingRows(found.table, found.columns, 'available', found.headerIndex) };
}

/**
 * 解析选课查询页（`GET /xsxk/queryXsxk?pageXklb=…`）。
 *
 * 页面初载可能是空表，需要把页面自己的表单按它自己的 action / method 提交一次。
 * 这里只负责认表单与提示文案，提交在 `fetchSelectionBenbu` 里做一次。
 */
export function parseSelectionPage(html) {
  const form = findForm(html, (candidate) => {
    const names = (candidate.fields ?? []).map((field) => field.name);
    return names.some((name) => /pageXklb|pageXnxq|pageKcmc|pageKkyx/i.test(name))
      || /queryXsxkList/i.test(candidate.action);
  });
  const plain = text(html);
  const notice = /不在学生选课时间范围内[！!]?/.exec(plain)?.[0]
    ?? /[^\n]*选课时间[^\n]*/.exec(plain)?.[0]
    ?? '';
  const categories = selectOptions(html, 'pageXklb');
  const existing = parseCatalogListPage(html);
  return {
    form,
    notice,
    inSelectionWindow: !/不在学生选课时间范围内/.test(plain),
    categories,
    courses: existing?.courses ?? [],
  };
}

/* ------------------------------------------------------------ 组装培养方案 */

function sameModule(left, right) {
  const leftName = compact(left?.name ?? '');
  const rightName = compact(right?.name ?? '');
  if (leftName !== '' && leftName === rightName) return true;
  const leftCode = compact(left?.code ?? '');
  const rightCode = compact(right?.code ?? '');
  return leftCode !== '' && leftCode === rightCode;
}

/**
 * 把学习进度 + 毕业学分要求拼成 `state.curriculum` 的形状。
 *
 * 总计取「必修汇总」；学分类别取「学分类别要求」；模块要求用 `/pyfa` 的模块清单，
 * 再用学习进度里的模块完成情况补 `completed / passed`。某一项读不到就保持 null，
 * **不用 0 冒充**。只做数据整形，不发请求、不写文件。
 *
 * @param {{progress: object, requirements?: object|null, now?: string}} input
 * @returns {object}
 */
export function curriculumFromBenbu(input = {}) {
  const progress = input.progress ?? {};
  const requirements = input.requirements ?? null;
  const summary = progress.summary ?? {};
  const requirementsAt = String(requirements?.fetchedAt ?? '');
  const now = String(input.now ?? progress.fetchedAt ?? new Date().toISOString());
  const categories = (progress.categories ?? []).map((category) => ({
    id: category.id,
    name: category.name,
    required: category.required ?? null,
    completed: category.completed ?? null,
    remaining: category.remaining ?? null,
    passed: category.passed === true ? true : (category.passed === false ? false : null),
    nature: category.nature ?? category.detail ?? '',
    detail: category.detail ?? '',
  }));
  const progressModules = progress.modules ?? [];
  const groups = [];
  const usedProgress = new Set();
  for (const module of requirements?.modules ?? []) {
    const match = progressModules.find((candidate) => sameModule(candidate, module));
    if (match !== undefined) usedProgress.add(match.id);
    groups.push({
      id: `benbu:${module.code || module.name}`,
      parentId: '',
      name: module.name || module.code,
      depth: 0,
      required: module.requiredCredits ?? match?.requiredCredits ?? null,
      completed: match?.completedCredits ?? null,
      requiredCourses: module.requiredCourses ?? match?.requiredCourses ?? null,
      completedCourses: match?.completedCourses ?? null,
      passed: match?.passed ?? null,
      hasChildren: false,
      courses: [],
      code: module.code ?? '',
      requiredNature: module.requiredNature ?? null,
      category: module.category ?? '',
    });
  }
  for (const module of progressModules) {
    if (usedProgress.has(module.id)) continue;
    groups.push({
      id: module.id,
      parentId: '',
      name: module.name,
      depth: 0,
      required: module.requiredCredits ?? null,
      completed: module.completedCredits ?? null,
      requiredCourses: module.requiredCourses ?? null,
      completedCourses: module.completedCourses ?? null,
      passed: module.passed ?? null,
      hasChildren: false,
      courses: [],
    });
  }
  const notices = [];
  if (requirementsAt === '') {
    notices.push('毕业学分要求（模块级）还没有读取：需要先在学分要求接口里选定版本号 / 院系 / 专业。');
  } else if (requirements !== null && Array.isArray(requirements.notices)) {
    notices.push(...requirements.notices);
  }
  return {
    planId: '',
    studentType: '1',
    grade: '',
    term: progress.termLabel ?? '',
    fetchedAt: now,
    source: 'benbu-eas',
    sourceLabel: '本部教务 · 学习进度/毕业学分要求',
    totalRequired: summary.requiredCredits ?? null,
    totalCompleted: summary.completedCredits ?? null,
    totalRemaining: summary.remainingCredits ?? (summary.requiredCredits !== undefined && summary.completedCredits !== undefined
      ? Math.max(0, summary.requiredCredits - summary.completedCredits)
      : null),
    requiredCourses: summary.requiredCourses ?? null,
    completedCourses: summary.completedCourses ?? null,
    remainingCourses: summary.remainingCourses ?? null,
    categories,
    groups,
    notices,
  };
}

/* ---------------------------------------------------------------- 请求 */

function makeJar(cookies, base) {
  try {
    return new Jar(cookies, new URL(base).hostname);
  } catch {
    return null;
  }
}

function send(jar, base, pathWithQuery, options = {}) {
  const method = String(options.method ?? 'GET').toUpperCase();
  const query = String(options.query ?? '');
  const requestPath = query === '' ? pathWithQuery : `${pathWithQuery}${pathWithQuery.includes('?') ? '&' : '?'}${query}`;
  return request(jar, base, requestPath, {
    method,
    ...(method === 'POST' && options.form !== undefined ? { form: String(options.form) } : {}),
    headers: requestHeaders(base, pathWithQuery),
  });
}

function submitPath(base, action, fallback) {
  const path = absoluteAction(action, fallback);
  if (/^https?:\/\//i.test(path)) {
    try {
      const url = new URL(path);
      return { path: url.pathname, query: url.search.replace(/^\?/, '') };
    } catch {
      return { path: fallback, query: '' };
    }
  }
  const [pathname, search = ''] = path.split('?');
  return { path: pathname, query: search };
}

function normalizeParams(value) {
  return String(value ?? '').trim();
}

function paramsFromArguments(args) {
  return {
    bbh: normalizeParams(args?.bbh ?? args?.pageBbh),
    yxdm: normalizeParams(args?.yxdm ?? args?.pageYxdm),
    zydm: normalizeParams(args?.zydm ?? args?.pageZydm),
  };
}

/* -------------------------------------------------------------- 学习进度 */

/**
 * 读取学习进度（只读）。
 * @param {{cookies: Array<object>, base: string, now?: string}} options
 * @returns {Promise<object>}
 */
export async function fetchProgress(options = {}) {
  const cookies = options.cookies;
  if (!Array.isArray(cookies) || cookies.length === 0) {
    return failure('no-cookie', '还没有教务会话。请先在「导入」里登录一次本部本科教务。');
  }
  const base = String(options.base ?? '').replace(/\/+$/, '');
  const jar = makeJar(cookies, base);
  if (jar === null) return failure('network-error', `教务地址无效（${base}）。`);
  const response = await send(jar, base, BENBU_PROGRESS_PATH);
  const denied = responseFailure(response, '学习进度');
  if (denied !== null) return denied;
  const parsed = parseProgressPage(response.body);
  if (parsed === undefined) {
    const hint = parseJsonLikeFailure(response.body);
    return failure('parse-error', `学习进度页面的表格无法识别${hint === '' ? '' : `：${hint}`}。`);
  }
  const fetchedAt = String(options.now ?? new Date().toISOString());
  const progress = {
    fetchedAt,
    termLabel: parsed.termLabel,
    summary: parsed.summary,
    categories: parsed.categories,
    modules: parsed.modules,
  };
  if (Object.keys(parsed.summary).length === 0 && parsed.categories.length === 0 && parsed.modules.length === 0) {
    return failure('parse-error', '学习进度页面能打开，但三块数据都没有读到（必修汇总 / 学分类别 / 模块要求）。');
  }
  return { ok: true, progress, jar: jar.export() };
}

/* ---------------------------------------------------------- 毕业学分要求 */

/**
 * 读取毕业学分要求（只读）。
 *
 * `/pyfa/queryPyfx` 必须先选版本号 / 院系 / 专业。显式入参优先；否则用页面表单
 * 默认值；都没有时返回 `need-parameters` + 页面上的可选项，不猜。
 *
 * @param {{cookies: Array<object>, base: string, bbh?: string, yxdm?: string,
 *   zydm?: string, pageBbh?: string, pageYxdm?: string, pageZydm?: string, now?: string}} options
 * @returns {Promise<object>}
 */
export async function fetchCreditRequirements(options = {}) {
  const cookies = options.cookies;
  if (!Array.isArray(cookies) || cookies.length === 0) {
    return failure('no-cookie', '还没有教务会话。请先在「导入」里登录一次本部本科教务。');
  }
  const base = String(options.base ?? '').replace(/\/+$/, '');
  const jar = makeJar(cookies, base);
  if (jar === null) return failure('network-error', `教务地址无效（${base}）。`);
  const fetchedAt = String(options.now ?? new Date().toISOString());

  const pageResponse = await send(jar, base, BENBU_CREDIT_PATH);
  const denied = responseFailure(pageResponse, '毕业学分要求页面');
  if (denied !== null) return denied;
  const page = parseCreditRequirementsPage(pageResponse.body);
  if (page === undefined) {
    return failure('parse-error', '毕业学分要求页面的表单/表格无法识别。');
  }

  const explicit = paramsFromArguments(options);
  const params = {
    bbh: explicit.bbh || page.params.bbh,
    yxdm: explicit.yxdm || page.params.yxdm,
    zydm: explicit.zydm || page.params.zydm,
  };

  const explicitProvided = explicit.bbh !== '' || explicit.yxdm !== '' || explicit.zydm !== '';
  // 页面本身已经带出模块行（服务端按学籍默认查过）且没有指定参数时，不再多打一次请求。
  if (page.modules.length > 0 && !explicitProvided) {
    return {
      ok: true,
      requirements: {
        fetchedAt,
        params,
        directions: page.directions,
        modules: page.modules,
        creditCategories: page.creditCategories,
        notices: [],
      },
      jar: jar.export(),
    };
  }

  if (page.form === null) {
    return failure('need-parameters', '毕业学分要求需要先选版本号 / 院系 / 专业，但页面没有可提交的查询表单。', {
      params,
      options: page.options,
    });
  }
  if (params.bbh === '' || params.yxdm === '' || params.zydm === '') {
    return failure(
      'need-parameters',
      '毕业学分要求需要先选版本号（bbh）/ 院系（yxdm）/ 专业（zydm）。请从 options 里选一次再查。',
      { params, options: page.options, formFields: page.fields },
    );
  }

  const fieldValues = fieldMap(page.form.fields);
  const apply = (field, value) => {
    if (field === null) return;
    fieldValues[field.name] = value;
  };
  apply(page.fields.bbh, params.bbh);
  apply(page.fields.yxdm, params.yxdm);
  apply(page.fields.zydm, params.zydm);
  // 表单里没有这一项时，按教务惯例补上 page 前缀的字段。
  if (page.fields.bbh === null) fieldValues.pageBbh = params.bbh;
  if (page.fields.yxdm === null) fieldValues.pageYxdm = params.yxdm;
  if (page.fields.zydm === null) fieldValues.pageZydm = params.zydm;

  const action = submitPath(base, page.form.action, BENBU_CREDIT_PATH);
  const query = new URLSearchParams(fieldValues).toString();
  const result = page.form.method === 'post'
    ? await send(jar, base, action.path, { method: 'POST', form: query, query: action.query })
    : await send(jar, base, action.path, { method: 'GET', query: [action.query, query].filter(Boolean).join('&') });
  const submitDenied = responseFailure(result, '毕业学分要求');
  if (submitDenied !== null) return submitDenied;

  const parsed = parseCreditRequirementsPage(result.body);
  if (parsed === undefined) {
    return failure('parse-error', '毕业学分要求查询后返回的页面无法识别。');
  }
  const finalParams = {
    bbh: params.bbh || parsed.params.bbh,
    yxdm: params.yxdm || parsed.params.yxdm,
    zydm: params.zydm || parsed.params.zydm,
  };
  const notices = [];
  if (parsed.modules.length === 0 && parsed.directions.length === 0 && parsed.creditCategories.length === 0) {
    notices.push('该版本号 / 院系 / 专业没有返回模块要求，可能参数组合不对或培养方案尚未录入。');
  }
  return {
    ok: true,
    requirements: {
      fetchedAt,
      params: finalParams,
      directions: parsed.directions,
      modules: parsed.modules,
      creditCategories: parsed.creditCategories,
      notices,
    },
    jar: jar.export(),
  };
}

/* -------------------------------------------------------------- 选课查询 */

function mergeSelected(primary, detailed) {
  const usedDetailed = new Set();
  const merged = [];
  for (const course of primary) {
    let match = detailed.find((candidate, index) => !usedDetailed.has(index)
      && candidate.code === course.code
      && (course.classNumber === '' || candidate.classNumber === '' || candidate.classNumber === course.classNumber));
    if (match === undefined) {
      match = detailed.find((candidate, index) => !usedDetailed.has(index) && candidate.name === course.name);
    }
    if (match !== undefined) {
      const index = detailed.indexOf(match);
      usedDetailed.add(index);
    }
    merged.push({
      ...course,
      teacher: match?.teacher || course.teacher,
      classroom: match?.classroom || course.classroom,
      campus: match?.campus || course.campus || '',
      capacity: match?.capacity ?? null,
      selectedCount: match?.selectedCount ?? null,
      remaining: match?.remaining ?? null,
      selectTime: match?.selectTime || '',
      result: match?.result || '',
      meetingText: match?.meetingText || '',
      slots: match?.slots ?? [],
      classNumber: match?.classNumber || course.classNumber,
      credits: match !== undefined ? match.credits : course.credits,
      category: match?.category || course.category,
      nature: match?.nature || course.nature,
      department: match?.department || course.department,
    });
  }
  for (let index = 0; index < detailed.length; index += 1) {
    if (usedDetailed.has(index)) continue;
    merged.push(detailed[index]);
  }
  return merged;
}

/**
 * 读取学生选课与备选课程（只读）。
 *
 * 已选课程先走 `/kbcx/queryXsxkXq`（整学期、字段全），再用 `/xsxk/queryYxkc`
 * 补上课时间；备选课程走页面表单 → `queryXsxkList`。一次请求失败就停；
 * 备选课程查询失败不会伪造空列表，会在 warnings 里说明。
 *
 * @param {{cookies: Array<object>, base: string, semester?: string, category?: string,
 *   keyword?: string, includeAvailable?: boolean, now?: string}} options
 * @returns {Promise<object>}
 */
export async function fetchSelectionBenbu(options = {}) {
  const cookies = options.cookies;
  if (!Array.isArray(cookies) || cookies.length === 0) {
    return failure('no-cookie', '还没有教务会话。请先在「导入」里登录一次本部本科教务。');
  }
  const base = String(options.base ?? '').replace(/\/+$/, '');
  const jar = makeJar(cookies, base);
  if (jar === null) return failure('network-error', `教务地址无效（${base}）。`);
  const semesterRaw = String(options.semester ?? '').trim();
  const semester = semesterRaw === '' ? null : parseSemester(semesterRaw);
  if (semesterRaw !== '' && semester === null) {
    return failure('bad-request', `学期写法无法识别：${semesterRaw}（例：2026-20271 / 2026-2027-1 / 2027-1）。`);
  }
  const warnings = [];
  const fetchedAt = String(options.now ?? new Date().toISOString());
  const termQuery = semester === null ? '' : `xnxq=${encodeURIComponent(semester.code)}`;

  /* 1. 学生选课信息查询（选课汇总，字段全）。 */
  const selectedResponse = await send(jar, base, BENBU_SELECTED_PATH, { query: termQuery });
  const selectedDenied = responseFailure(selectedResponse, '学生选课信息');
  if (selectedDenied !== null) return selectedDenied;
  const selectedPage = parseSelectedCoursesPage(selectedResponse.body);
  if (selectedPage === undefined) {
    return failure('parse-error', '学生选课信息页面的表格无法识别。');
  }

  /* 2. 已选课程明细（带上课时间）。失败只降级为「时间未知」，不拖垮整次查询。 */
  let detailed = [];
  const detailQuery = semester === null ? '' : `pageXnxq=${encodeURIComponent(semester.code)}`;
  const detailResponse = await send(jar, base, BENBU_YXKC_PATH, { query: detailQuery });
  const detailDenied = fatalGuard(detailResponse, '已选课程明细');
  if (detailDenied !== null) return detailDenied;
  if (detailResponse.gateway === 'ok') {
    const parsed = parseYxkcPage(detailResponse.body);
    if (parsed !== undefined) detailed = parsed.courses;
    else warnings.push('已选课程明细页没有读到上课时间，冲突检测只能按课表里的课程判断。');
  } else {
    warnings.push(`已选课程明细读取失败（HTTP ${detailResponse.status}），上课时间可能缺失。`);
  }
  const selected = mergeSelected(selectedPage.courses, detailed);

  /* 3. 备选课程：页面表单 → queryXsxkList。 */
  let available = [];
  let inSelectionWindow = true;
  let notice = '';
  const category = String(options.category ?? options.pageXklb ?? DEFAULT_CATEGORY).trim() || DEFAULT_CATEGORY;
  if (options.includeAvailable !== false) {
    const pageResponse = await send(jar, base, BENBU_CATALOG_PATH, {
      query: `pageXklb=${encodeURIComponent(category)}`,
    });
    const pageDenied = responseFailure(pageResponse, '备选课程页面');
    if (pageDenied !== null) return pageDenied;
    const page = parseSelectionPage(pageResponse.body);
    inSelectionWindow = page.inSelectionWindow;
    notice = page.notice;
    if (page.courses.length > 0) {
      available = page.courses;
    } else if (page.form !== null) {
      const values = fieldMap(page.form.fields);
      values.pageXklb = category;
      const keyword = String(options.keyword ?? '').trim();
      if (keyword !== '') {
        const keywordField = Object.keys(values).find((name) => /pageKcmc|kcmc|kcmc/i.test(name));
        if (keywordField !== undefined) values[keywordField] = keyword;
        else warnings.push('备选课程页面没有课程名筛选字段，已忽略 keyword。');
      }
      const action = submitPath(base, page.form.action, BENBU_CATALOG_LIST_PATH);
      const query = new URLSearchParams(values).toString();
      const listResponse = page.form.method === 'post'
        ? await send(jar, base, action.path, { method: 'POST', form: query, query: action.query })
        : await send(jar, base, action.path, { method: 'GET', query: [action.query, query].filter(Boolean).join('&') });
      const listDenied = responseFailure(listResponse, '备选课程查询');
      if (listDenied !== null) return listDenied;
      const parsed = parseCatalogListPage(listResponse.body);
      if (parsed === undefined) {
        warnings.push('备选课程查询后没有返回可识别的课程表。');
      } else {
        available = parsed.courses;
      }
    } else {
      warnings.push('备选课程页面没有查询表单，无法触发 queryXsxkList 查询。');
    }
  }

  const term = semester
    ? { code: semester.code, label: selectedPage.terms.find((row) => row.value === semester.code)?.label ?? '' }
    : { code: selectedPage.term || '', label: selectedPage.terms.find((row) => row.value === selectedPage.term)?.label ?? '' };
  return {
    ok: true,
    term,
    selected,
    available,
    category,
    inSelectionWindow,
    notice,
    warnings,
    fetchedAt,
    jar: jar.export(),
  };
}

/* -------------------------------------------------------------- 培养方案 */

/**
 * 一次读取学习进度 + 毕业学分要求，拼成页面/工具共用的培养方案形状。
 * 毕业学分要求读不到（常见原因：没有选版本号 / 院系 / 专业）只记 notice，
 * 学习进度本身仍然可用。
 *
 * @param {{cookies: Array<object>, base: string, now?: string, bbh?: string,
 *   yxdm?: string, zydm?: string}} options
 * @returns {Promise<object>}
 */
export async function fetchBenbuCurriculum(options = {}) {
  const progressResult = await fetchProgress(options);
  if (progressResult.ok !== true) return progressResult;
  let requirements = null;
  const requirementsResult = await fetchCreditRequirements(options);
  if (requirementsResult.ok === true) {
    requirements = requirementsResult.requirements;
  } else if (requirementsResult.reason !== 'need-parameters') {
    // 会话 / 网络错误已经由进度那一步确认过，这里多为页面改版或参数问题；
    // 不让模块要求拖垮整份进度，但要把原因留在 notices 里。
    if (requirementsResult.reason === 'session-expired' || requirementsResult.reason === 'gateway-login') {
      return requirementsResult;
    }
  }
  const curriculum = curriculumFromBenbu({
    progress: progressResult.progress,
    requirements,
    now: String(options.now ?? progressResult.progress.fetchedAt),
  });
  if (requirements === null && !curriculum.notices.some((notice) => notice.includes('毕业学分要求'))) {
    curriculum.notices.push(
      requirementsResult.reason === 'need-parameters'
        ? '毕业学分要求需要先选版本号 / 院系 / 专业；当前只显示学习进度里的模块完成情况。'
        : `毕业学分要求暂未读取（${requirementsResult.reason ?? 'unknown'}）：${requirementsResult.message ?? ''}`,
    );
  }
  return {
    ok: true,
    curriculum,
    jar: requirementsResult.ok === true ? requirementsResult.jar : progressResult.jar,
  };
}
