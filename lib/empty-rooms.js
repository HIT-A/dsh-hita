/**
 * dsh-hita · 空闲教室（只读）
 *
 * 数据来自本部旧版教务的「空闲教室查询」：
 *   POST /kjscx/queryJxlListBySjid?sf_request_type=ajax  教学楼列表（JSON）
 *   POST /kjscx/queryKjs                                 某学期某周的空教室表（HTML）
 *
 * 注意路径是 `/kjscx/`（教室查询），不是课表的 `/kbcx/`。这里照真实页面与
 * HIT-A/HITA_Android、HIT-A/HITA_NEXT 的 Legacy 实现走，不猜参数：
 *
 *   pageXnxq   学期代码（如 2026-20271）
 *   pageZc1    起始周
 *   pageZc2    结束周
 *   pageXiaoqu 校区（留空）
 *   pageLhdm   教学楼代码（DM）
 *   pageCddm   场地代码（留空）
 *
 * 返回的 HTML 是一张 `table.dataTable`：第一列教室名，可选的元信息列（人数），
 * 其后固定 42 格 = 7 天 × 6 个两节连排块。`kjs_icon01` 表示占用，
 * `kjs_icon02` / 空白表示空闲。认不出的图标或文字算「未知」，**不当成空闲** ——
 * 宁可少报一间，也不能把有课的教室推荐给用户。
 *
 * 只读边界：
 * - 不写 state.json、不写快照、不改课表/考试/成绩、不触发导入；
 * - 查询结果放独立文件 `empty-rooms-cache.json`（宿主数据目录，原子写），
 *   不并进 state.json；这份缓存由宿主维护，属于实现细节；
 * - 只有网关轮换后的会话 Cookie 会被调用方回存到 session.json（与现有导入一致），
 *   这不是空教室数据，也不写任何教务业务数据。
 *
 * 缓存语义（issue #18）：
 * - 成功结果同时进内存与落盘缓存（单栋 60 秒 / 全部教学楼 10 分钟）；
 * - 任何成功响应都必须有 `source`：`live` = 本次真请求了教务，`cache` = 来自内
 *   存或落盘缓存；
 * - 只要 `source:cache`，就带 `dataFrom.fetchedAt` / `stale` / `sessionExpired`
 *   与可直接展示的 `notice`，调用方不能把缓存当实时；
 * - 会话过期 / 网关登录失效 / 网络不可用时，先回落到缓存并在 `notice` 说明原因；
 *   没有缓存则该失败就失败，绝不用空列表冒充「没有空教室」；
 * - 缓存文件损坏（截断 / 非法 JSON）按无缓存处理，下一次成功查询会自愈覆盖。
 *
 * 并发查楼：单栋实测约 4–5 s，8 栋串行要 36 s；按 `BUILDING_CONCURRENCY` 并发后
 * 分两波约 9 s。结果仍按教学楼顺序收集、最后统一排序，输出不会随响应先后抖动。
 * 单栋失败不拖垮整次查询：成功的楼照常返回，失败的楼进 `warnings` 与
 * `failedBuildings`；只有**全部**教学楼都失败才整体 `ok:false`。
 */

import { readFile, writeFile, rename, mkdir } from 'node:fs/promises';
import { dirname, join } from 'node:path';

import { SECTION_TIMES, mondayOf, resolveDataDir } from './store.js';
import { weekOf } from './schedule.js';
import { CAMPUS_PROFILES, normalizeCampus, resolveBase } from './campuses.js';
import { Jar, request } from './http.js';

/** 教务一张空教室表固定 42 个时段格：7 天 × 6 个两节块。 */
const SCHEDULE_CELL_COUNT = 42;

/** 一天 6 个两节块，块内节次。 */
const BLOCK_PERIODS = [[1, 2], [3, 4], [5, 6], [7, 8], [9, 10], [11, 12]];

/** 只支持实测过的本部本科。 */
export const SUPPORTED_CAMPUS = 'benbu';

/**
 * 同时请求的教学楼数量上限。
 *
 * 教务单栋约 4–5 s，8 栋分 2 波 ≈ 9 s；再高会同时压网关，3–4 是既快又稳的范围。
 * 调大之前先在真实教务上确认网关不会限流。
 */
export const BUILDING_CONCURRENCY = 4;

/**
 * 进程内结果缓存；成功结果同时写一份到磁盘。
 *
 * 单栋 / 指定教学楼 60 秒；「全部教学楼」一次要打 8 个请求，属于重查询，放宽到
 * 10 分钟。只缓存**全部教学楼都成功**的完整结果：部分失败的结果不缓存，下一次
 * 查询会重试失败的楼，避免把缺楼的数据缓存下来。
 */
const CACHE_TTL_MS = 60 * 1000;
const CACHE_TTL_ALL_MS = 10 * 60 * 1000;

/** 落盘缓存文件名：宿主数据目录下的独立文件，不并进 state.json。 */
export const EMPTY_ROOMS_CACHE_FILE = 'empty-rooms-cache.json';

/** 落盘缓存保留条数上限，按 fetchedAt 淘汰最旧的。 */
export const CACHE_MAX_ENTRIES = 200;

/** 缓存文件结构版本；字段不兼容时递增。 */
const CACHE_FILE_VERSION = 1;

/**
 * 这些失败原因可以回落到缓存：都是「这次拿不到」，而不是数据本身有问题。
 * 教室使用状况（room-usage.js）共用这份判据，两个只读查询的「缺数据」口径一致。
 */
export const FALLBACK_REASONS = new Set(['session-expired', 'gateway-login', 'network-error', 'no-cookie']);

/**
 * 内存缓存。键是 `文件路径 + 查询键`，不同数据目录（测试 / 多 profile）不会串。
 * 落盘文件只在第一次用到时读入一次；`clearEmptyRoomsCache()` 后重新读。
 */
const cache = new Map();
const loadedCacheFiles = new Set();
/** 同一个缓存文件的写入串行化，避免并发查询互相覆盖。 */
const cacheWriteQueues = new Map();

/** 解析失败要能被上层区分成「页面认不出」，而不是「没有空教室」。 */
export class EmptyRoomsParseError extends Error {
  constructor(message) {
    super(message);
    this.name = 'EmptyRoomsParseError';
  }
}

function failure(reason, message, extra = {}) {
  return { ok: false, reason, message, ...extra };
}

/** 统一的日期校验：yyyy-mm-dd 且真实存在（2026-02-30 不接受）。 */
function parseYmd(value) {
  const text = String(value ?? '').trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) return null;
  const year = Number(text.slice(0, 4));
  const month = Number(text.slice(5, 7));
  const day = Number(text.slice(8, 10));
  const date = new Date(Date.UTC(year, month - 1, day));
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) {
    return null;
  }
  return { text, weekday: ((date.getUTCDay() + 6) % 7) + 1 };
}

/** 只认已知校区；认不出就报参数错，不静默回落成本部。 */
function parseCampusStrict(raw) {
  const text = String(raw ?? '').trim();
  if (text === '') return '';
  const direct = CAMPUS_PROFILES[text] ?? CAMPUS_PROFILES[text.toLowerCase()];
  if (direct !== undefined) return direct.id;
  const lower = text.toLowerCase();
  if (/shenzhen|深圳|hitsz/.test(lower)) return 'shenzhen';
  if (/weihai|威海|hitwh/.test(lower)) return 'weihai';
  if (/grad|研究生|yjsgl/.test(lower)) return 'benbu-grad';
  if (/benbu|本部|harbin|jwts|哈尔滨/.test(lower)) return 'benbu';
  return '';
}

/** 节次区间 → 可读时间范围，例如 5-6 → 13:45-15:30。 */
export function timeRangeOf(beginSection, endSection) {
  const begin = SECTION_TIMES[beginSection - 1];
  const end = SECTION_TIMES[endSection - 1];
  if (begin === undefined || end === undefined) return '';
  return `${begin[0]}-${end[1]}`;
}

function sectionNumber(value) {
  const text = String(value ?? '').trim();
  if (!/^\d+$/.test(text)) return null;
  const number = Number(text);
  return Number.isInteger(number) ? number : null;
}

/**
 * 教室类查询共用的「日期 + 校区 + 学期 + 教学周」校验。
 *
 * 空闲教室与教室使用状况的入参只有节次/教室部分不同，学期、校区、日期与
 * 教学周的规则必须完全同源 —— 否则同一个日期在两个功能里会算出不同的周。
 *
 * @param {object} args 原始参数（只读 date / campus）
 * @param {object} term 当前学期（state.term）
 * @returns {{ok: true, query: object} | {ok: false, reason: string, message: string}}
 */
export function validateClassroomBase(args, term) {
  const input = args !== null && typeof args === 'object' ? args : {};

  const date = parseYmd(input.date);
  if (date === null) {
    return failure('bad-request', 'date 必须是真实存在的 yyyy-mm-dd 日期，例如 2026-12-01。');
  }

  let campus = String(input.campus ?? '').trim();
  if (campus === '') {
    campus = normalizeCampus(term?.campus || SUPPORTED_CAMPUS);
  } else {
    const resolved = parseCampusStrict(campus);
    if (resolved === '') {
      return failure('bad-request', `不认识的校区「${campus}」。可用值：benbu（本部本科）。`);
    }
    campus = resolved;
  }
  if (campus !== SUPPORTED_CAMPUS) {
    return failure(
      'unsupported-campus',
      '空闲教室与教室使用状况目前只支持本部本科（benbu）。本部研究生、深圳、威海教务没有接入这条查询，未做实测。',
      { campus },
    );
  }

  const totalWeeks = Number(term?.totalWeeks);
  if (!Number.isFinite(totalWeeks) || totalWeeks < 1 || String(term?.startDate ?? '') === '') {
    return failure('term-unknown', '还没有学期信息（开学日期 / 总周数），请先导入一次课表或手动设置学期。');
  }
  const termCode = String(term?.code ?? '').trim();
  if (termCode === '') {
    return failure('term-unknown', '还没有学期代码，无法向教务查询教室占用。请先导入一次课表或手动设置学期。');
  }
  const week = weekOf(term, date.text);
  if (week < 1 || week > totalWeeks) {
    return failure(
      'outside-term',
      `${date.text} 不在当前学期内（当前学期第 1-${totalWeeks} 周，该日期是第 ${week} 周）。`,
    );
  }

  return {
    ok: true,
    query: {
      date: date.text,
      weekday: date.weekday,
      campus,
      week,
      termCode,
      termStart: mondayOf(term?.startDate),
    },
  };
}

/**
 * 空闲教室参数校验。HTTP 路由、agent 工具与抓取层共用这一份，三处不会各认一套。
 *
 * @param {object} args 原始参数（`beginSection` / `endSection`；HTTP 层的 begin/end 由路由映射）
 * @param {object} term 当前学期（state.term），用来把日期换算成教学周
 * @returns {{ok: true, query: object} | {ok: false, reason: string, message: string}}
 */
export function validateEmptyRoomQuery(args, term) {
  const input = args !== null && typeof args === 'object' ? args : {};

  const base = validateClassroomBase(input, term);
  if (base.ok !== true) return base;

  if (input.beginSection === undefined || input.beginSection === null || String(input.beginSection).trim() === '') {
    return failure('bad-request', 'beginSection 是必填项，取 1-12 的整数（第几节开始）。');
  }
  const beginSection = sectionNumber(input.beginSection);
  if (beginSection === null || beginSection < 1 || beginSection > 12) {
    return failure('bad-request', 'beginSection 必须是 1-12 的整数。');
  }

  const endRaw = input.endSection;
  const endSection = endRaw === undefined || endRaw === null || String(endRaw).trim() === ''
    ? beginSection
    : sectionNumber(endRaw);
  if (endSection === null || endSection < 1 || endSection > 12) {
    return failure('bad-request', 'endSection 必须是 1-12 的整数。');
  }
  if (endSection < beginSection) {
    return failure('bad-request', `endSection（${endSection}）不能小于 beginSection（${beginSection}）。`);
  }

  const building = String(input.building ?? '').trim();
  if (building.length > 60) {
    return failure('bad-request', 'building 太长，请填教务里的教学楼名称，例如「正心楼」。');
  }

  return {
    ok: true,
    query: {
      ...base.query,
      beginSection,
      endSection,
      timeRange: timeRangeOf(beginSection, endSection),
      building,
    },
  };
}

/* --------------------------------------------------------------- 解析 */

function decodeEntities(text) {
  return text
    .replace(/&#(\d+);/g, (_, code) => String.fromCharCode(Number(code)))
    .replace(/&#x([0-9a-f]+);/gi, (_, code) => String.fromCharCode(parseInt(code, 16)))
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&apos;/gi, "'")
    .replace(/&ensp;/gi, ' ')
    .replace(/&emsp;/gi, ' ');
}

/** HTML 片段 → 纯文本（压缩空白，去标签）。 */
export function htmlText(html) {
  return decodeEntities(String(html ?? '').replace(/<[^>]*>/g, ' '))
    .replace(/\u00a0/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * 解析教学楼列表。真实接口直接回 JSON 数组（登录探活也按数组判），
 * 这里同时兼容 `{content: [...]}` 包装；结构认不出就抛错，不返回空数组冒充。
 * @param {string} body
 * @returns {Array<{id: string, name: string}>}
 */
export function parseBuildingRows(body) {
  let data;
  try {
    data = JSON.parse(String(body ?? '').trim());
  } catch {
    throw new EmptyRoomsParseError('教学楼列表不是 JSON');
  }
  const list = Array.isArray(data) ? data : data?.content;
  if (!Array.isArray(list)) throw new EmptyRoomsParseError('教学楼列表结构无法识别');
  const rows = [];
  for (const item of list) {
    if (item === null || typeof item !== 'object') throw new EmptyRoomsParseError('教学楼条目结构无法识别');
    const id = String(item.DM ?? item.dm ?? item.id ?? '').trim();
    const name = String(item.MC ?? item.mc ?? item.name ?? '').trim();
    if (id === '') throw new EmptyRoomsParseError('教学楼缺少代码（DM）');
    rows.push({ id, name: name || id });
  }
  return rows;
}

/** 在一批教学楼里按名称或代码找；找不到返回空数组，由调用方给可读错误。 */
export function selectBuilding(buildings, wanted) {
  const text = String(wanted ?? '').trim();
  if (text === '') return [];
  const exact = buildings.filter((row) => row.name === text || row.id === text);
  if (exact.length > 0) return exact;
  // 教务的楼名可能带「楼」而用户没带，反之亦然；只做一层确定性的等价匹配。
  const normalized = (value) => String(value ?? '').trim().replace(/教学楼$/, '').replace(/楼$/, '');
  return buildings.filter((row) => normalized(row.name) === normalized(text));
}

/**
 * 解析空教室 HTML 表。
 *
 * 返回每间教室的全部「占用 / 未知」时段；空闲是「两者都没有」。
 * @param {string} html
 * @returns {Array<{name: string, capacity: number|null, occupied: Array<{day: number, period: number}>, unknown: Array<{day: number, period: number}>}>}
 */
export function parseEmptyClassroomHtml(html) {
  const source = String(html ?? '');
  const tables = /<table\b([^>]*)>([\s\S]*?)<\/table\s*>/gi;
  let table;
  let selected = '';
  let widest = -1;
  while ((table = tables.exec(source)) !== null) {
    if (!/\bclass\s*=\s*["'][^"']*\bdataTable\b[^"']*["']/i.test(table[1])) continue;
    const rows = table[2].match(/<tr\b[^>]*>[\s\S]*?<\/tr\s*>/gi) ?? [];
    let width = 0;
    for (const row of rows) {
      const cells = row.match(/<t[dh]\b/gi) ?? [];
      width = Math.max(width, cells.length);
    }
    if (width > widest) {
      widest = width;
      selected = table[0];
    }
  }
  if (selected === '') {
    if (/暂无(?:数据|记录)|未查询到|没有(?:相关|符合|可用)?(?:数据|记录|教室)/.test(htmlText(source))) {
      return [];
    }
    throw new EmptyRoomsParseError('页面里没有空教室表格（table.dataTable）');
  }

  const rooms = [];
  const seen = new Set();
  let sawNoData = false;
  const rowPattern = /<tr\b[^>]*>([\s\S]*?)<\/tr\s*>/gi;
  let row;
  while ((row = rowPattern.exec(selected)) !== null) {
    const rowHtml = row[1];
    if (/<th\b/i.test(rowHtml)) continue;
    const rowText = htmlText(rowHtml);
    if (/暂无(?:数据|记录)|未查询到|没有(?:相关|符合|可用)?(?:数据|记录|教室)/.test(rowText)) {
      sawNoData = true;
      continue;
    }

    const cells = [];
    let spans = false;
    const cellPattern = /<td\b([^>]*)>([\s\S]*?)<\/td\s*>/gi;
    let cell;
    while ((cell = cellPattern.exec(rowHtml)) !== null) {
      if (/\b(?:colspan|rowspan)\s*=\s*["']?(?:[2-9]|\d{2,})/i.test(cell[1])) spans = true;
      cells.push(cell[2]);
    }
    if (cells.length === 0) continue;
    if (/^(?:教室|场地)(?:名称)?$/.test(htmlText(cells[0]))) continue;
    if (spans) {
      throw new EmptyRoomsParseError('空教室表含合并单元格，无法安全判断每间教室的状态');
    }
    if (cells.length < SCHEDULE_CELL_COUNT + 1) {
      throw new EmptyRoomsParseError(`空教室行缺少时段格（只有 ${cells.length} 格）`);
    }

    const fixed = cells.length - SCHEDULE_CELL_COUNT;
    const name = htmlText(cells[0]);
    if (name === '') throw new EmptyRoomsParseError('空教室行缺少教室名称');
    if (seen.has(name)) throw new EmptyRoomsParseError(`教室 ${name} 在表里重复出现`);
    seen.add(name);

    let capacity = null;
    for (let i = 1; i < fixed; i++) {
      const raw = htmlText(cells[i]);
      const match = /^(\d+)\s*(?:人|座)?$/.exec(raw);
      if (match !== null) {
        capacity = Number(match[1]);
        break;
      }
    }

    const room = { name, capacity, occupied: [], unknown: [] };
    for (let i = 0; i < SCHEDULE_CELL_COUNT; i++) {
      const content = cells[fixed + i];
      const occupied = /\bkjs_icon01\b/i.test(content);
      const unfamiliar = /\bkjs_icon(?!01\b|02\b)\d+\b/i.test(content);
      const text = htmlText(content);
      // 容量列错位到时段格里说明整行已经串位，不能当成空闲。
      if (/^\d+\s*(?:人|座)?$/.test(text)) {
        throw new EmptyRoomsParseError(`教室 ${name} 的行结构错位（时段格里出现人数）`);
      }
      const unknown = !occupied && (unfamiliar || (text !== '' && text !== '空闲' && text !== '空'));
      if (occupied || unknown) {
        const day = Math.floor(i / 6) + 1;
        const periods = BLOCK_PERIODS[i % 6];
        const list = occupied ? room.occupied : room.unknown;
        for (const period of periods) list.push({ day, period });
      }
    }
    rooms.push(room);
  }

  if (rooms.length === 0 && !sawNoData) {
    throw new EmptyRoomsParseError('空教室表里没有可识别的教室行');
  }
  return rooms;
}

/**
 * 某间教室在「星期 day 的第 start-end 节」是否空闲。
 * 未知状态不算空闲 —— 宁可少报，不能把可能占用的教室说成空着。
 * @returns {'free'|'occupied'|'unknown'}
 */
export function availabilityOf(room, day, start, end) {
  const hit = (slots) => (slots ?? []).some((slot) => slot.day === day && slot.period >= start && slot.period <= end);
  if (hit(room?.occupied)) return 'occupied';
  if (hit(room?.unknown)) return 'unknown';
  return 'free';
}

/* --------------------------------------------------------------- 抓取 */

function looksLikeLogin(body) {
  const text = String(body ?? '');
  return /页面过期|会话(?:已失效|超时)|请(?:先|重新)登录|未登录/.test(text)
    || /authentication\/require|\/cas\/login|authserver|type\s*=\s*["']password["']/i.test(text);
}

function sessionFailure() {
  return failure('session-expired', '教务会话已失效（返回登录页或「页面过期」），请重新登录一次本部教务。');
}

/**
 * 把一次教务响应翻译成稳定的失败原因；200 返回 null。
 */
function requestFailure(response) {
  if (response.gateway === 'network-error') {
    return failure(
      'network-error',
      `连不上教务（${response.detail ?? '网络不可达'}）。请检查网络或 VPN 是否已连接。`,
      { detail: response.detail ?? '' },
    );
  }
  if (response.gateway === 'need-login') {
    return failure('gateway-login', 'iVPN/aTrust 网关判定未登录，请重新登录一次。');
  }
  if (response.gateway === 'session-expired') {
    return failure('session-expired', '教务会话已失效（返回「页面过期」），请重新登录一次。');
  }
  if (response.status === 401 || response.status === 403) return sessionFailure();
  if (response.status !== 200) {
    return failure('http-error', `教务返回 HTTP ${response.status}。可能是网关或网络问题，请稍后重试。`);
  }
  return null;
}

async function safeRequest(jar, base, path, options) {
  try {
    return await request(jar, base, path, options);
  } catch (error) {
    return { status: 0, body: '', gateway: 'network-error', detail: String(error?.message ?? error) };
  }
}

/**
 * 有并发上限的 map：按输入顺序返回结果，不引第三方并发库。
 *
 * 用共享游标的几个 runner 而不是整块 `Promise.all`：8 栋楼里有一栋特别慢时，
 * 其它 runner 会接着取下一栋，不会空等整批。
 */
async function mapWithConcurrency(items, limit, worker) {
  const results = new Array(items.length);
  let next = 0;
  const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const index = next;
      next += 1;
      results[index] = await worker(items[index], index);
    }
  });
  await Promise.all(runners);
  return results;
}

/** 读教学楼列表：教务分两个校区片区（1、2），两边的楼都要。 */
export async function fetchBuildings(jar, base) {
  const rows = [];
  const seen = new Set();
  for (const area of ['1', '2']) {
    const response = await safeRequest(jar, base, '/kjscx/queryJxlListBySjid?sf_request_type=ajax', {
      method: 'POST',
      form: `id=${encodeURIComponent(area)}`,
      headers: {
        accept: 'application/json, text/javascript, */*; q=0.01',
        'x-requested-with': 'XMLHttpRequest',
      },
    });
    const failed = requestFailure(response);
    if (failed !== null) return failed;

    let list;
    try {
      list = parseBuildingRows(response.body);
    } catch (error) {
      if (looksLikeLogin(response.body)) return sessionFailure();
      return failure(
        'parse-error',
        `教务返回的教学楼列表无法识别（片区 ${area}），这不代表没有空教室。请稍后重试或到教务页面核对。`,
        { detail: String(error?.message ?? error) },
      );
    }
    for (const row of list) {
      const key = `${area}\u0000${row.id}`;
      if (seen.has(key)) continue;
      seen.add(key);
      rows.push({ ...row, area });
    }
  }
  if (rows.length === 0) {
    return failure(
      'parse-error',
      '教务返回的教学楼列表是空的，无法判断是没有空闲教室还是页面异常。请稍后重试或到教务页面核对。',
    );
  }
  return { ok: true, rows };
}

/** 读某教学楼某周的教室占用网格（整周 × 两节块的 42 格）。 */
export async function fetchBuildingRooms(jar, base, query, building) {
  const form = new URLSearchParams({
    pageXnxq: query.termCode,
    pageZc1: String(query.week),
    pageZc2: String(query.week),
    pageXiaoqu: '',
    pageLhdm: building.id,
    pageCddm: '',
  }).toString();
  const response = await safeRequest(jar, base, '/kjscx/queryKjs', { method: 'POST', form });
  const failed = requestFailure(response);
  if (failed !== null) return failed;

  try {
    return { ok: true, rooms: parseEmptyClassroomHtml(response.body) };
  } catch (error) {
    if (looksLikeLogin(response.body)) return sessionFailure();
    return failure(
      'parse-error',
      `教务返回的空教室页面无法识别（${building.name}），这不代表没有空教室。请稍后重试或到教务页面核对。`,
      { detail: String(error?.message ?? error) },
    );
  }
}

function formatRoom(room, building) {
  const roomName = String(room.name ?? '').trim();
  const buildingName = String(building.name ?? '').trim();
  const name = buildingName !== '' && !roomName.includes(buildingName)
    ? `${buildingName}-${roomName}`
    : roomName;
  return {
    name,
    building: buildingName,
    room: roomName,
    capacity: Number.isFinite(room.capacity) && room.capacity > 0 ? room.capacity : null,
  };
}

function cloneResult(value) {
  return {
    ...value,
    rooms: (value.rooms ?? []).map((room) => ({
      ...room,
      // 教室使用状况会在每间教室里带 slots（逐块状态）；空闲教室没有这个字段。
      // 缓存命中时必须深拷贝，否则调用方改一个 slot 会污染进程内缓存。
      ...(Array.isArray(room?.slots)
        ? {
          slots: room.slots.map((slot) => ({
            ...slot,
            ...(Array.isArray(slot?.weeks) ? { weeks: [...slot.weeks] } : {}),
          })),
        }
        : {}),
    })),
    ...(Array.isArray(value.warnings) ? { warnings: [...value.warnings] } : {}),
    ...(Array.isArray(value.failedBuildings)
      ? { failedBuildings: value.failedBuildings.map((item) => ({ ...item })) }
      : {}),
  };
}

/* ------------------------------------------------------- 缓存读写（共用） */

/**
 * 读一条缓存（会先按需把落盘文件读进内存）。
 *
 * 空闲教室与教室使用状况共用 `empty-rooms-cache.json`：两边的缓存条目只是
 * `key` 不同，条目结构相同。这个函数与 `writeCacheEntry` / `removeCacheEntry`
 * 是给 `room-usage.js` 复用的最小接口，缓存上限、按学期清理、损坏自愈
 * 等行为仍然只有这一份实现。
 *
 * @param {string|null} cacheFile
 * @param {string} key
 */
export async function readCacheEntry(cacheFile, key) {
  await loadDiskCache(cacheFile);
  return cache.get(memoryKeyOf(cacheFile, key)) ?? null;
}

/** 记一条缓存并落盘（原子写）。 */
export async function writeCacheEntry(cacheFile, entry) {
  rememberCacheEntry(cacheFile, entry);
  await persistCache(cacheFile);
}

/** 删掉一条缓存并落盘；失败结果只清自己那条，不连坐别的查询。 */
export async function removeCacheEntry(cacheFile, key) {
  cache.delete(memoryKeyOf(cacheFile, key));
  await persistCache(cacheFile);
}

/**
 * 由调用方构造一条缓存条目。
 * @param {{key: string, termCode: string, fetchedAt: string, ttl: number,
 *   dataFrom: object, payload: object}} options
 */
export function makeCacheEntry(options) {
  return {
    key: String(options.key ?? ''),
    termCode: String(options.termCode ?? ''),
    fetchedAtMs: Date.parse(options.fetchedAt),
    ttl: Number(options.ttl),
    dataFrom: { ...options.dataFrom },
    payload: cloneResult(options.payload),
  };
}

/** 查询键不含教务 base：会话换了网关入口，同一组条件的查询结果仍然适用。 */
function cacheKeyOf(query) {
  return [
    query.termCode,
    query.date,
    query.beginSection,
    query.endSection,
    query.campus,
    String(query.building ?? '').trim(),
  ].join('\u0000');
}

/** 「全部教学楼」是重查询，缓存得比单栋久。 */
function cacheTtlMsOf(query) {
  return String(query.building ?? '').trim() === '' ? CACHE_TTL_ALL_MS : CACHE_TTL_MS;
}

/** 内存缓存键：同一个查询键在不同数据目录下不能串。 */
function memoryKeyOf(file, key) {
  return `${file ?? ''}\u0001${key}`;
}

/** ISO 时间 → 「yyyy-mm-dd HH:mm」（与 dataFrom.fetchedAt 一样用 UTC），notice 直接可展示。 */
function cacheStamp(fetchedAt) {
  const text = String(fetchedAt ?? '');
  const match = /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})/.exec(text);
  return match === null ? text : `${match[1]} ${match[2]}`;
}

/** 落盘行 → 内存条目；结构不合法就当没有这条，绝不因为一条坏数据让整份缓存失效。 */
function normalizeCacheEntry(row, file) {
  if (row === null || typeof row !== 'object') return null;
  const key = String(row.key ?? '');
  const fetchedAt = String(row.fetchedAt ?? '');
  const fetchedAtMs = Date.parse(fetchedAt);
  if (key === '' || !Number.isFinite(fetchedAtMs)) return null;
  const payload = row.payload;
  if (payload === null || typeof payload !== 'object' || payload.ok !== true || !Array.isArray(payload.rooms)) {
    return null;
  }
  const ttl = Number(row.ttl);
  return {
    file,
    key,
    termCode: String(row.termCode ?? ''),
    fetchedAtMs,
    ttl: Number.isFinite(ttl) && ttl > 0 ? ttl : CACHE_TTL_MS,
    dataFrom: {
      fetchedAt,
      queryDate: String(row.dataFrom?.queryDate ?? payload.date ?? ''),
      campus: String(row.dataFrom?.campus ?? 'benbu'),
      sessionSavedAt: String(row.dataFrom?.sessionSavedAt ?? ''),
    },
    payload: cloneResult(payload),
  };
}

/** 第一次用到某个缓存文件时读入内存；损坏 / 截断当没有缓存，不抛异常。 */
async function loadDiskCache(file) {
  if (file === null || file === undefined || loadedCacheFiles.has(file)) return;
  loadedCacheFiles.add(file);
  let raw;
  try {
    raw = JSON.parse(await readFile(file, 'utf8'));
  } catch {
    return;
  }
  if (raw === null || typeof raw !== 'object' || !Array.isArray(raw.entries)) return;
  for (const row of raw.entries) {
    const entry = normalizeCacheEntry(row, file);
    if (entry !== null) cache.set(memoryKeyOf(file, entry.key), entry);
  }
}

/** 记一条新结果：顺手清掉同一文件里其它学期的条目（按学期清理）。 */
function rememberCacheEntry(file, entry) {
  entry.file = file;
  if (file !== null && file !== undefined) {
    for (const [mapKey, item] of cache) {
      if (item.file === file && item.termCode !== entry.termCode) cache.delete(mapKey);
    }
  }
  cache.set(memoryKeyOf(file, entry.key), entry);
}

/** 写回磁盘：按 fetchedAt 保留最近 N 条，原子替换。写不了就只留内存缓存。 */
async function persistCache(file) {
  if (file === null || file === undefined) return;
  const previous = cacheWriteQueues.get(file) ?? Promise.resolve();
  const next = previous.then(async () => {
    const entries = [...cache.values()]
      .filter((item) => item.file === file)
      .sort((left, right) => right.fetchedAtMs - left.fetchedAtMs)
      .slice(0, CACHE_MAX_ENTRIES);
    // 内存里也按同一份上限收缩，避免进程内缓存无限增长。
    for (const [mapKey, item] of cache) {
      if (item.file === file && !entries.includes(item)) cache.delete(mapKey);
    }
    const savedAt = entries.length > 0 ? new Date(entries[0].fetchedAtMs).toISOString() : new Date().toISOString();
    const text = JSON.stringify({
      version: CACHE_FILE_VERSION,
      savedAt,
      entries: entries.map((item) => ({
        key: item.key,
        termCode: item.termCode,
        fetchedAt: item.dataFrom.fetchedAt,
        ttl: item.ttl,
        dataFrom: item.dataFrom,
        payload: item.payload,
      })),
    }, null, 2);
    await mkdir(dirname(file), { recursive: true });
    const tmp = `${file}.tmp-${process.pid}-${Date.now()}`;
    await writeFile(tmp, text, 'utf8');
    await rename(tmp, file);
  }).catch(() => { /* 缓存写失败不影响查询结果 */ });
  cacheWriteQueues.set(file, next);
  await next;
}

/** 由成功结果生成一条缓存条目；`jar` 与每次响应不同的字段不进缓存。 */
function cacheEntryOf(result, query, dataFrom) {
  const {
    jar, source, cached, stale, sessionExpired, ageSeconds, notice, dataFrom: ignored, ...payload
  } = result;
  void jar;
  void source;
  void cached;
  void stale;
  void sessionExpired;
  void ageSeconds;
  void notice;
  void ignored;
  return {
    key: cacheKeyOf(query),
    termCode: query.termCode,
    fetchedAtMs: Date.parse(dataFrom.fetchedAt),
    ttl: cacheTtlMsOf(query),
    dataFrom,
    payload: cloneResult(payload),
  };
}

/** 命中缓存的统一响应：日期、年龄、来源与提示都在这里补齐，调用方不用自己拼。 */
export function cacheResponse(entry, { stale, sessionExpired, nowMs, notice }) {
  const ageSeconds = Math.max(0, Math.floor((nowMs - entry.fetchedAtMs) / 1000));
  return {
    ...cloneResult(entry.payload),
    source: 'cache',
    cached: true,
    stale,
    sessionExpired,
    dataFrom: { ...entry.dataFrom },
    ageSeconds,
    notice,
  };
}

/** 缓存命中（会话仍有效 / TTL 内）的提示，日期精确到分钟。 */
export function cacheHitNotice(entry) {
  return `数据来自 ${cacheStamp(entry.dataFrom.fetchedAt)} 的缓存（会话仍有效，未重新请求教务；需要最新结果请传 force:true）`;
}

/** 回落到缓存的提示：说明为什么没拿到实时数据，日期精确到分钟。 */
export function fallbackNotice(entry, failed, forced) {
  const why = {
    'session-expired': '教务会话已过期',
    'gateway-login': '教务登录已失效（网关）',
    'network-error': '连不上教务',
    'no-cookie': '没有可用的教务会话',
  }[failed.reason] ?? `回源失败（${failed.reason}）`;
  const prefix = forced === true ? `force 回源失败：${why}` : why;
  return `${prefix}，以下结果来自 ${cacheStamp(entry.dataFrom.fetchedAt)} 抓取的缓存。`;
}

/**
 * 查询空闲教室。
 *
 * 只读：不发任何写请求，不写状态；成功时把网关轮换后的 Cookie 放在 `jar`
 * 里交给调用方回存（与现有导入一致）。
 *
 * 并发查楼，但不改变输出的确定性：按教学楼顺序收集，最后统一排序。单栋失败
 * 不再拖垮整次查询 —— 成功的楼照常返回，失败的楼进 `warnings` / `failedBuildings`；
 * 只有**全部**教学楼都失败才整体 `ok:false`。
 *
 * 缓存：成功结果写 `empty-rooms-cache.json`（原子写）；TTL 内直接应答；
 * 会话过期 / 网关登录失效 / 网络不可用时回落到缓存并在 `notice` 说明原因；
 * 没有缓存则保持原来的失败原因，绝不返回空列表冒充「没有空教室」。
 *
 * @param {{cookies?: Array<object>, query: object, base?: string, force?: boolean,
 *   cacheFile?: string|null, sessionSavedAt?: string, nowMs?: number}} options
 *   query 是 `validateEmptyRoomQuery` 返回的 `query`；`force:true` 跳过缓存读，
 *   仍会把本次完整结果写回缓存（部分失败的结果不缓存）。`cacheFile:null` 只用
 *   进程内缓存（测试 / 无数据目录时）；`nowMs` 只给自检用的固定时钟。
 * @returns {Promise<object>}
 */
export async function fetchEmptyRooms(options = {}) {
  const q = options.query;
  if (q === null || typeof q !== 'object' || q.date === undefined || q.weekday === undefined) {
    return failure('bad-request', '查询参数没有通过校验。');
  }

  const nowMs = Number.isFinite(options.nowMs) ? Number(options.nowMs) : Date.now();
  const cacheFile = options.cacheFile === undefined
    ? join(resolveDataDir().dir, EMPTY_ROOMS_CACHE_FILE)
    : options.cacheFile;
  const sessionSavedAt = String(options.sessionSavedAt ?? '');
  const cookies = Array.isArray(options.cookies) ? options.cookies : [];
  const force = options.force === true;

  await loadDiskCache(cacheFile);
  const key = cacheKeyOf(q);
  const cachedEntry = cache.get(memoryKeyOf(cacheFile, key)) ?? null;

  /** 回落到缓存；不是「拿不到」类失败或没有缓存时返回 null，保持原失败。 */
  const fallback = (failed) => {
    if (cachedEntry === null || !FALLBACK_REASONS.has(failed.reason)) return null;
    return cacheResponse(cachedEntry, {
      stale: true,
      sessionExpired: failed.reason === 'session-expired',
      nowMs,
      notice: fallbackNotice(cachedEntry, failed, force),
    });
  };

  // 没有会话时不存在「会话仍有效」，即使 TTL 内也按回落处理，并如实说明。
  if (cookies.length === 0) {
    const failed = failure('no-cookie', '还没有教务会话。请先在「导入」里登录一次本部本科教务，再查空闲教室。');
    return fallback(failed) ?? failed;
  }

  // TTL 内命中缓存：不再请求教务，`stale:false` 表示我们按「会话仍有效」处理。
  if (!force && cachedEntry !== null && nowMs - cachedEntry.fetchedAtMs < cachedEntry.ttl) {
    return cacheResponse(cachedEntry, {
      stale: false,
      sessionExpired: false,
      nowMs,
      notice: cacheHitNotice(cachedEntry),
    });
  }

  const base = String(options.base ?? resolveBase(q.campus, cookies)).replace(/\/$/, '');
  let hostname = '';
  try {
    hostname = new URL(base).hostname;
  } catch {
    const failed = failure('network-error', `教务地址无效（${base}）。`);
    return fallback(failed) ?? failed;
  }

  const jar = new Jar(cookies, hostname);
  const buildings = await fetchBuildings(jar, base);
  if (buildings.ok !== true) return fallback(buildings) ?? buildings;

  let targets = buildings.rows;
  const wantedBuilding = String(q.building ?? '').trim();
  if (wantedBuilding !== '') {
    targets = selectBuilding(buildings.rows, wantedBuilding);
    if (targets.length === 0) {
      return failure(
        'unknown-building',
        `没有找到教学楼「${wantedBuilding}」。请用教务里的全名（如「正心楼」）或留空查全部教学楼。`,
        { buildings: buildings.rows.map((row) => row.name) },
      );
    }
  }

  const pages = await mapWithConcurrency(
    targets,
    BUILDING_CONCURRENCY,
    (building) => fetchBuildingRooms(jar, base, q, building),
  );

  const rooms = [];
  const seen = new Set();
  const failedBuildings = [];
  let unknownCount = 0;
  for (let index = 0; index < targets.length; index += 1) {
    const building = targets[index];
    const page = pages[index];
    if (page.ok !== true) {
      // 单栋失败只记下来，其它楼的成功结果照样返回。
      failedBuildings.push({ building: building.name, reason: page.reason, message: page.message });
      continue;
    }
    for (const room of page.rooms) {
      const verdict = availabilityOf(room, q.weekday, q.beginSection, q.endSection);
      if (verdict === 'unknown') {
        unknownCount += 1;
        continue;
      }
      if (verdict !== 'free') continue;
      const formatted = formatRoom(room, building);
      const dedupe = `${building.id}\u0000${formatted.room}`;
      if (seen.has(dedupe)) continue;
      seen.add(dedupe);
      rooms.push(formatted);
    }
  }

  if (failedBuildings.length === targets.length) {
    // 一栋都没查成：整次失败；带上每栋的原因，便于判断是会话、网关还是页面问题。
    const first = failedBuildings[0];
    const failed = failure(first.reason, first.message, { failedBuildings });
    return fallback(failed) ?? failed;
  }

  rooms.sort((left, right) => (
    left.building.localeCompare(right.building, 'zh-CN', { numeric: true })
    || left.room.localeCompare(right.room, 'zh-CN', { numeric: true })
  ));

  const checkedAt = new Date(nowMs).toISOString();
  const dataFrom = {
    fetchedAt: checkedAt,
    queryDate: q.date,
    campus: q.campus,
    sessionSavedAt,
  };
  const warnings = [];
  if (unknownCount > 0) {
    warnings.push(`有 ${unknownCount} 间教室的时段状态无法识别，已排除，没有当成空闲教室。`);
  }
  for (const failed of failedBuildings) {
    warnings.push(`「${failed.building}」查询失败（${failed.reason}）：${failed.message} 该楼结果已缺失。`);
  }

  const result = {
    ok: true,
    date: q.date,
    beginSection: q.beginSection,
    endSection: q.endSection,
    timeRange: q.timeRange,
    rooms,
    count: rooms.length,
    dataSource: 'jwts',
    source: 'live',
    cached: false,
    stale: false,
    sessionExpired: false,
    fetchedAt: checkedAt,
    checkedAt,
    dataFrom,
    ageSeconds: 0,
    ...(failedBuildings.length > 0 ? { failedBuildings } : {}),
    ...(warnings.length > 0 ? { warnings } : {}),
  };

  // 完整结果才写缓存；部分成功不写，并清掉旧缓存，下一次查询会重试失败的楼。
  if (failedBuildings.length === 0) {
    rememberCacheEntry(cacheFile, cacheEntryOf(result, q, dataFrom));
    await persistCache(cacheFile);
  } else {
    cache.delete(memoryKeyOf(cacheFile, key));
    await persistCache(cacheFile);
  }

  return { ...result, jar: jar.export() };
}

/** 测试用：清空进程内缓存（下次查询会重新读落盘文件）。 */
export function clearEmptyRoomsCache() {
  cache.clear();
  loadedCacheFiles.clear();
}
