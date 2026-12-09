/**
 * dsh-hita · 教室使用状况（按教室反查占用，只读）
 *
 * 教务的「空教室查询」页（`/kjscx/queryKjs`）返回的本来就是一张
 * **教室 × 星期 × 两节块** 的占用网格：一次请求覆盖一栋楼一整周的 42 格。
 * 空闲教室查询只是在网格上按「星期 + 节次」筛出空格；这里反过来，先按
 * 「教室名 → 教学楼」定位到教学楼的整周网格，再切出目标教室那一行，
 * 所以多间同楼教室只发一次请求。
 *
 * 与空闲教室（`lib/empty-rooms.js`）的关系：
 * - 共用同一套解析（`parseEmptyClassroomHtml`）、同一套分页抓取
 *   （`fetchBuildingRooms`，必须翻完 `pageCount` 页）与同一份落盘缓存
 *   `empty-rooms-cache.json`、同一套 `source` / `stale` / `sessionExpired` /
 *   `dataFrom` / `notice` 语义；
 * - 对外是同一个「教室使用情况查询」：`hita_room_usage` / `GET /api/hita/room-usage`
 *   是统一入口 —— 传 `rooms` 就是这里（`mode:"room-usage"`），不传 `rooms` 就按
 *   `beginSection` / `endSection` 委托给空闲教室（`mode:"free-rooms"`）；
 *   `hita_empty_rooms` / `GET /api/hita/empty-rooms` 是兼容别名，走同一实现；
 * - 只读：不写 state.json、不写快照、不触发导入。网格缓存写在宿主数据目录的
 *   独立文件里；唯一会回写的是网关轮换后的会话 Cookie（与现有导入一致）。
 *
 * 占用状态只有三种：
 * - `occupied`：教务网格红点；能在本地课表里匹配到课程时补 `course` / `teacher` /
 *   `weeks` 并标 `source: "timetable"`，匹配不到就只给 `source: "grid-only"`；
 * - `free`：网格空白；
 * - `unknown`：网格里认不出的图标/文字，或本次根本拿不到网格。
 * 后两种都不会被当成空闲 —— 宁可说不知道，也不能把有课的教室推荐给用户。
 *
 * 另外，网格的粒度是**两节连排块**（1-2 / 3-4 / … / 11-12）。`begin` / `end`
 * 会筛出与请求区间相交的块，但一个块里的两节无法拆开判断；`timeRange` 也是
 * 这个块的真实起止时刻。这一点在 README 与工具描述里写明。
 */

import { join } from 'node:path';

import { resolveDataDir } from './store.js';
import { resolveBase } from './campuses.js';
import { Jar } from './http.js';
import {
  EMPTY_ROOMS_CACHE_FILE,
  FALLBACK_REASONS,
  availabilityOf,
  cacheHitNotice,
  cacheResponse,
  fallbackNotice,
  fetchBuildingRooms,
  fetchBuildings,
  makeCacheEntry,
  readCacheEntry,
  removeCacheEntry,
  timeRangeOf,
  validateClassroomBase,
  writeCacheEntry,
} from './empty-rooms.js';

/** 一次最多查几间教室：多间同楼只发一次网格请求，但请求数仍随楼数增长。 */
export const MAX_ROOMS = 8;

/** 教室使用状况缓存 TTL：与单栋空教室查询一致（60 秒）。 */
export const ROOM_USAGE_CACHE_TTL_MS = 60 * 1000;

/** 缓存键前缀，与空闲教室的查询键区分（同一个缓存文件，不同键空间）。 */
export const ROOM_USAGE_CACHE_KEY_PREFIX = 'room-usage';

/** 教务网格固定 6 个两节块/天。 */
const BLOCK_PERIODS = [[1, 2], [3, 4], [5, 6], [7, 8], [9, 10], [11, 12]];

function failure(reason, message, extra = {}) {
  return { ok: false, reason, message, ...extra };
}

function sectionNumber(value) {
  const text = String(value ?? '').trim();
  if (!/^\d+$/.test(text)) return null;
  const number = Number(text);
  return Number.isInteger(number) ? number : null;
}

/* --------------------------------------------------------------- 教室名解析 */

/** 去空白、统一各种横线：教室名容错的第一步。 */
export function normalizeRoomText(value) {
  return String(value ?? '')
    .replace(/[\u3000\s]+/g, '')
    .replace(/[－—–‐]/g, '-')
    .trim();
}

/**
 * 把用户写的教室名拆成「教学楼提示 + 教室原文」。
 *
 * 接受的写法：
 * - `正心603`（楼名前缀 + 房间号）
 * - `正心楼-正心603` / `正心 603`（带楼名、分隔符或空格）
 * - `二区主楼101`
 *
 * 没有房间号的（`游泳馆二楼泳道`）返回 null，由调用方给出可读原因；
 * `L712` 这种楼名前缀不是中文楼名的写法会先通过语法解析，再由教学楼匹配
 * 返回 `unknown-building` 并带回可选楼名，而不是抛异常。
 *
 * @param {unknown} raw
 * @returns {{input: string, compact: string, buildingHint: string, roomText: string} | null}
 */
export function parseRoomInput(raw) {
  const input = String(raw ?? '').trim();
  if (input === '' || input.length > 60) return null;
  const compact = normalizeRoomText(input);
  if (compact.length < 3) return null;

  let buildingHint = '';
  let roomText = compact;
  const dash = compact.indexOf('-');
  if (dash > 0 && dash < compact.length - 1) {
    buildingHint = compact.slice(0, dash);
    roomText = compact.slice(dash + 1);
  } else {
    // 没有分隔符时，用「第一个数字之前的部分」当楼名提示；房间号必须存在。
    const match = /^([^\d]+)(\d[\w]*)$/.exec(compact);
    if (match === null) return null;
    buildingHint = match[1];
    roomText = compact;
  }
  if (!/\d/.test(roomText) || buildingHint === '') return null;
  return { input, compact, buildingHint, roomText };
}

/**
 * 解析 rooms 参数：接受数组或逗号/顿号/分号分隔的字符串。
 * @returns {{ok: true, rooms: Array<object>} | {ok: false, reason: string, message: string}}
 */
export function parseRoomList(raw) {
  const list = Array.isArray(raw)
    ? raw
    : (raw === undefined || raw === null || String(raw).trim() === ''
      ? []
      : String(raw).split(/[,，、;；\n\r]+/));
  const rooms = [];
  const seen = new Set();
  for (const item of list) {
    const text = String(item ?? '').trim();
    if (text === '') continue;
    const parsed = parseRoomInput(text);
    if (parsed === null) {
      return failure(
        'unknown-room',
        `「${text}」不在教务空教室体系内。教室要写成「楼名 + 房间号」，例如「正心603」「正心楼-正心603」或「致知21」。`,
      );
    }
    if (seen.has(parsed.compact)) continue;
    seen.add(parsed.compact);
    rooms.push(parsed);
  }
  if (rooms.length === 0) {
    return failure('bad-request', 'rooms 是必填项：一个或多个教室，用逗号分隔，例如「正心603,致知21」。');
  }
  if (rooms.length > MAX_ROOMS) {
    return failure('bad-request', `一次最多查 ${MAX_ROOMS} 间教室。`);
  }
  return { ok: true, rooms };
}

/**
 * 在教学楼列表里按用户写的楼名提示找目标楼。
 *
 * 先精确匹配楼名/代码；否则按「去掉楼/教学楼后缀的前缀」匹配，
 * 让 `正心603` 里的「正心」落到「正心楼」。返回所有候选，由调用方判断歧义。
 */
export function matchBuildings(buildings, hint) {
  const wanted = normalizeRoomText(hint);
  if (wanted === '') return [];
  const exact = buildings.filter((row) => normalizeRoomText(row.name) === wanted
    || String(row.id ?? '').trim() === wanted);
  if (exact.length > 0) return exact;
  return buildings.filter((row) => {
    const name = normalizeRoomText(row.name);
    const short = name.replace(/(?:教学)?楼$/, '');
    return short === wanted || short.startsWith(wanted) || name.startsWith(wanted);
  });
}

/**
 * 教室名（可能是 `正心603` / `正心楼-正心603` / `一校区-正心楼-正心603`）→
 * 只保留房间号部分，用来跟网格里的行名对齐。
 *
 * @param {unknown} text
 * @param {string} [buildingName]
 */
export function canonicalRoomToken(text, buildingName = '') {
  let token = normalizeRoomText(text);
  if (token === '') return '';
  // 去掉「一校区-」「正心楼-」这类前缀，只留最后一段。
  if (token.includes('-')) token = token.split('-').filter((part) => part !== '').pop() ?? token;
  const full = normalizeRoomText(buildingName);
  const short = full.replace(/(?:教学)?楼$/, '');
  for (const prefix of [full, short]) {
    if (prefix !== '' && token.startsWith(prefix)) {
      token = token.slice(prefix.length);
      break;
    }
  }
  return token;
}

/** 在网格里找到目标教室行；找不到返回 null。 */
export function findGridRoom(rooms, room, building) {
  const wanted = canonicalRoomToken(room.roomText, building.name);
  if (wanted === '') return null;
  return (rooms ?? []).find((row) => canonicalRoomToken(row.name, building.name) === wanted) ?? null;
}

/**
 * 把已解析的教室按教学楼分组；同时报告认不出/有歧义的楼。
 * @returns {{groups: Array<{building: object, rooms: Array<object>}>, unresolved: Array<object>}}
 */
export function resolveRooms(buildings, rooms) {
  const groups = [];
  const byBuilding = new Map();
  const unresolved = [];
  for (const room of rooms) {
    const matches = matchBuildings(buildings, room.buildingHint);
    if (matches.length === 0) {
      unresolved.push({
        room,
        reason: 'unknown-building',
        message: `没有找到教室「${room.input}」所属的教学楼「${room.buildingHint}」。请用「正心603」「致知21」这种楼名 + 房间号写法。`,
      });
      continue;
    }
    if (matches.length > 1) {
      unresolved.push({
        room,
        reason: 'ambiguous-building',
        message: `「${room.input}」里的教学楼「${room.buildingHint}」有多个候选：${matches.map((row) => row.name).join('、')}。请写全楼名。`,
      });
      continue;
    }
    const building = matches[0];
    let group = byBuilding.get(building.id);
    if (group === undefined) {
      group = { building, rooms: [] };
      byBuilding.set(building.id, group);
      groups.push(group);
    }
    group.rooms.push(room);
  }
  return { groups, unresolved };
}

/* --------------------------------------------------------------- 参数校验 */

/**
 * 教室使用状况参数校验。与空闲教室共用学期/校区/日期校验。
 *
 * @param {object} args 原始参数（date / rooms / beginSection / endSection / campus）
 * @param {object} term 当前学期
 * @returns {{ok: true, query: object} | {ok: false, reason: string, message: string}}
 */
export function validateRoomUsageQuery(args, term) {
  const input = args !== null && typeof args === 'object' ? args : {};
  const base = validateClassroomBase(input, term);
  if (base.ok !== true) return base;

  let beginSection = 1;
  const beginRaw = input.beginSection;
  if (beginRaw !== undefined && beginRaw !== null && String(beginRaw).trim() !== '') {
    beginSection = sectionNumber(beginRaw);
    if (beginSection === null || beginSection < 1 || beginSection > 12) {
      return failure('bad-request', 'beginSection 必须是 1-12 的整数。');
    }
  }

  let endSection = 12;
  const endRaw = input.endSection;
  if (endRaw !== undefined && endRaw !== null && String(endRaw).trim() !== '') {
    endSection = sectionNumber(endRaw);
    if (endSection === null || endSection < 1 || endSection > 12) {
      return failure('bad-request', 'endSection 必须是 1-12 的整数。');
    }
  }
  if (endSection < beginSection) {
    return failure('bad-request', `endSection（${endSection}）不能小于 beginSection（${beginSection}）。`);
  }

  const parsed = parseRoomList(input.rooms);
  if (parsed.ok !== true) return parsed;

  return {
    ok: true,
    query: {
      ...base.query,
      beginSection,
      endSection,
      timeRange: timeRangeOf(beginSection, endSection),
      rooms: parsed.rooms,
    },
  };
}

/** 与请求区间相交的两节块。 */
function blocksOf(query) {
  return BLOCK_PERIODS.filter(([start, end]) => end >= query.beginSection && start <= query.endSection);
}

/** 缓存键：同一组教室（顺序无关）+ 日期 + 节次 + 校区 + 学期。 */
export function roomUsageCacheKey(query) {
  const rooms = (query.rooms ?? [])
    .map((room) => String(room.compact ?? room))
    .sort()
    .join(',');
  return [
    ROOM_USAGE_CACHE_KEY_PREFIX,
    query.termCode,
    query.date,
    query.beginSection,
    query.endSection,
    query.campus,
    rooms,
  ].join('\u0000');
}

/* --------------------------------------------------------------- 课表叠加 */

/**
 * 找某个占用块对应的本地课程，用来补课程名 / 教师 / 周次。
 *
 * 不是用本地课表判断占用（占用以教务网格为准），只在网格说 `occupied` 时
 * 尽量回答「被什么课占」。匹配不上就返回 null，由调用方标 `grid-only`。
 *
 * @param {Array<object>} courses state.courses
 * @param {{roomToken: string, buildingName: string, weekday: number, start: number, end: number, week: number}} slot
 * @returns {object|null}
 */
export function courseForSlot(courses, slot) {
  const matches = [];
  for (const course of courses ?? []) {
    if (!course || typeof course !== 'object') continue;
    if (Number(course.dayOfWeek) !== slot.weekday) continue;
    const weeks = Array.isArray(course.weeks) ? course.weeks : [];
    if (weeks.length > 0 && !weeks.includes(slot.week)) continue;
    if (canonicalRoomToken(course.classroom, slot.buildingName) !== slot.roomToken) continue;
    const begin = Number(course.beginSection);
    const count = Number(course.sectionCount) > 0 ? Number(course.sectionCount) : 1;
    if (!Number.isInteger(begin) || begin < 1) continue;
    if (begin > slot.end || begin + count - 1 < slot.start) continue;
    matches.push(course);
  }
  if (matches.length === 0) return null;
  matches.sort((left, right) => (Number(left.beginSection) - Number(right.beginSection))
    || String(left.name).localeCompare(String(right.name), 'zh-CN'));
  // 多份课表里可能有同一条课（例如重复导入）；按内容去重，只留第一条。
  const seen = new Set();
  for (const course of matches) {
    const key = [
      course.name,
      course.teacher,
      course.beginSection,
      course.sectionCount,
      (course.weeks ?? []).join(','),
    ].join('\u0000');
    if (seen.has(key)) continue;
    seen.add(key);
    return course;
  }
  return null;
}

/* --------------------------------------------------------------- 结果构造 */

function unknownSlots(query) {
  return blocksOf(query).map(([start, end]) => ({
    section: start,
    timeRange: timeRangeOf(start, end),
    status: 'unknown',
  }));
}

function unknownRoomEntry(room, buildingName = '') {
  return {
    name: buildingName === '' ? room.input : `${buildingName}-${room.roomText}`,
    room: room.roomText,
    building: buildingName,
    slots: [],
  };
}

function roomsOf(query, resolved = null) {
  const buildingOf = new Map();
  if (resolved !== null) {
    for (const group of resolved.groups) {
      for (const room of group.rooms) buildingOf.set(room, group.building.name);
    }
  }
  return query.rooms.map((room) => {
    const entry = unknownRoomEntry(room, buildingOf.get(room) ?? '');
    entry.slots = unknownSlots(query);
    return entry;
  });
}

function failureOf(reason, message, query, extra = {}) {
  const { resolved, ...rest } = extra;
  return {
    ok: false,
    mode: 'room-usage',
    reason,
    message,
    date: query.date,
    weekday: query.weekday,
    week: query.week,
    campus: query.campus,
    beginSection: query.beginSection,
    endSection: query.endSection,
    timeRange: query.timeRange,
    rooms: roomsOf(query, resolved ?? null),
    ...rest,
  };
}

/** 构造一间教室的结果：网格状态 + 本地课表补充信息。 */
function roomResultOf(room, building, gridRoom, query, courses) {
  const roomToken = canonicalRoomToken(gridRoom.name, building.name);
  const slots = blocksOf(query).map(([start, end]) => {
    const status = availabilityOf(gridRoom, query.weekday, start, end);
    /** @type {{section: number, timeRange: string, status: string, course?: string, teacher?: string, weeks?: number[], source?: string}} */
    const slot = { section: start, timeRange: timeRangeOf(start, end), status };
    if (status !== 'occupied') return slot;

    const course = courseForSlot(courses, {
      roomToken,
      buildingName: building.name,
      weekday: query.weekday,
      start,
      end,
      week: query.week,
    });
    if (course === null) {
      // 教务红点确实被占，但本地课表里没有这门课：不能编课程名。
      slot.source = 'grid-only';
      return slot;
    }
    slot.course = String(course.name ?? '');
    if (String(course.teacher ?? '').trim() !== '') slot.teacher = String(course.teacher).trim();
    slot.weeks = Array.isArray(course.weeks) ? [...course.weeks] : [];
    slot.source = 'timetable';
    return slot;
  });

  const roomName = String(gridRoom.name ?? '').trim();
  const buildingName = String(building.name ?? '').trim();
  return {
    name: buildingName !== '' && !roomName.includes(buildingName) ? `${buildingName}-${roomName}` : roomName,
    room: roomName,
    building: buildingName,
    slots,
  };
}

/* --------------------------------------------------------------- 抓取 */

/**
 * 查询指定教室在某一天的占用。
 *
 * 校验由 `validateRoomUsageQuery` 做；这里假定 query 已合法。
 *
 * 缓存：成功结果写入共用的 `empty-rooms-cache.json`（原子写、60 秒 TTL、
 * 按学期清理）；会话过期 / 网关登录失效 / 网络不可用时回落到同一组参数的
 * 缓存并带 `source:cache` / `stale` / `sessionExpired` / `dataFrom` / `notice`。
 * 没有缓存则如实失败，同时返回逐块 `unknown` 的空结果（不是空数组冒充空闲）。
 *
 * @param {{cookies?: Array<object>, query: object, courses?: Array<object>, base?: string,
 *   force?: boolean, cacheFile?: string|null, sessionSavedAt?: string, nowMs?: number}} options
 * @returns {Promise<object>}
 */
export async function fetchRoomUsage(options = {}) {
  const query = options.query;
  if (query === null || typeof query !== 'object'
    || !Array.isArray(query.rooms) || query.rooms.length === 0) {
    return failure('bad-request', '查询参数没有通过校验。');
  }

  const nowMs = Number.isFinite(options.nowMs) ? Number(options.nowMs) : Date.now();
  const cacheFile = options.cacheFile === undefined
    ? join(resolveDataDir().dir, EMPTY_ROOMS_CACHE_FILE)
    : options.cacheFile;
  const sessionSavedAt = String(options.sessionSavedAt ?? '');
  const cookies = Array.isArray(options.cookies) ? options.cookies : [];
  const courses = Array.isArray(options.courses) ? options.courses : [];
  const force = options.force === true;

  const key = roomUsageCacheKey(query);
  const cachedEntry = await readCacheEntry(cacheFile, key);

  /** 回落到缓存；不是「这次拿不到」类失败或没有缓存时返回 null。 */
  const fallback = (failed) => {
    if (cachedEntry === null || !FALLBACK_REASONS.has(failed.reason)) return null;
    return cacheResponse(cachedEntry, {
      stale: true,
      sessionExpired: failed.reason === 'session-expired',
      nowMs,
      notice: fallbackNotice(cachedEntry, failed, force),
    });
  };
  const failedResult = (failed, extra = {}) => fallback(failed)
    ?? failureOf(failed.reason, failed.message, query, {
      ...(failed.failedBuildings !== undefined ? { failedBuildings: failed.failedBuildings } : {}),
      ...extra,
    });

  // 没有会话时不存在「会话仍有效」，即使 TTL 内也按回落处理，并如实说明。
  if (cookies.length === 0) {
    return failedResult(failure('no-cookie', '还没有教务会话。请先在「导入」里登录一次本部本科教务，再查教室使用状况。'));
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

  const base = String(options.base ?? resolveBase(query.campus, cookies)).replace(/\/$/, '');
  let hostname = '';
  try {
    hostname = new URL(base).hostname;
  } catch {
    return failedResult(failure('network-error', `教务地址无效（${base}）。`));
  }

  const jar = new Jar(cookies, hostname);
  const buildings = await fetchBuildings(jar, base);
  if (buildings.ok !== true) return failedResult(buildings);

  const resolved = resolveRooms(buildings.rows, query.rooms);
  if (resolved.unresolved.length > 0) {
    const first = resolved.unresolved[0];
    // 教室名问题不是「拿不到数据」，不回落到缓存：回一份同类旧结果会掩盖写错的教室名。
    // 同时删掉同键旧缓存，避免下一次没有会话时又把旧结果当成这次的答案。
    await removeCacheEntry(cacheFile, key);
    return failureOf(first.reason, first.message, query, {
      buildings: buildings.rows.map((row) => row.name),
      resolved,
    });
  }

  const pages = await Promise.all(resolved.groups.map(async (group) => ({
    group,
    page: await fetchBuildingRooms(jar, base, query, group.building),
  })));

  const failedGroups = pages.filter((entry) => entry.page.ok !== true);
  if (failedGroups.length === pages.length) {
    // 一栋都没查成：沿用第一个楼的原因（会话 / 网关 / 网络 / 页面），没有缓存就整体失败。
    const first = failedGroups[0].page;
    return failedResult(first, {
      resolved,
      failedBuildings: failedGroups.map((entry) => ({
        building: entry.group.building.name,
        reason: entry.page.reason,
        message: entry.page.message,
      })),
    });
  }

  const failedBuildingNames = new Set(failedGroups.map((entry) => entry.group.building.name));
  const results = [];
  const warnings = [];
  const missingRooms = [];
  for (const room of query.rooms) {
    const entry = pages.find((candidate) => candidate.group.rooms.includes(room));
    if (entry === undefined) continue;
    if (entry.page.ok !== true) {
      // 单栋失败不拖垮其它楼：这间教室逐块标 unknown，并进 warnings。
      const target = unknownRoomEntry(room, entry.group.building.name);
      target.slots = unknownSlots(query);
      target.reason = entry.page.reason;
      target.message = entry.page.message;
      results.push(target);
      continue;
    }
    const gridRoom = findGridRoom(entry.page.rooms, room, entry.group.building);
    if (gridRoom === null) {
      missingRooms.push(room);
      const target = unknownRoomEntry(room, entry.group.building.name);
      target.slots = unknownSlots(query);
      results.push(target);
      continue;
    }
    results.push(roomResultOf(room, entry.group.building, gridRoom, query, courses));
  }

  if (missingRooms.length > 0) {
    const first = missingRooms[0];
    const entry = pages.find((candidate) => candidate.group.rooms.includes(first));
    const building = entry?.group.building.name ?? '';
    const pageCount = entry?.page.ok === true ? Number(entry.page.pages ?? 1) : 0;
    await removeCacheEntry(cacheFile, key);
    return failureOf(
      'unknown-room',
      `教务「${building || '该教学楼'}」的教室表里没有「${first.input}」。`
      + `这栋楼的 ${pageCount} 页教室表已经全部读完，不是分页没取到；`
      + '请核对教室名（例如「正心603」）或确认它属于哪栋教学楼。',
      query,
      { rooms: results },
    );
  }

  for (const name of failedBuildingNames) {
    warnings.push(`「${name}」的占用网格查询失败，该楼教室的逐节状态标为 unknown，没有当成空闲。`);
  }
  if (failedBuildingNames.size > 0) {
    warnings.push('本次结果不完整，没有写入缓存；下次查询会重试失败的楼。');
  }

  const checkedAt = new Date(nowMs).toISOString();
  const dataFrom = {
    fetchedAt: checkedAt,
    queryDate: query.date,
    campus: query.campus,
    sessionSavedAt,
  };
  const result = {
    ok: true,
    mode: 'room-usage',
    date: query.date,
    weekday: query.weekday,
    week: query.week,
    campus: query.campus,
    beginSection: query.beginSection,
    endSection: query.endSection,
    timeRange: query.timeRange,
    rooms: results,
    count: results.length,
    dataSource: 'jwts',
    source: 'live',
    cached: false,
    stale: false,
    sessionExpired: false,
    fetchedAt: checkedAt,
    checkedAt,
    dataFrom,
    ageSeconds: 0,
    ...(failedGroups.length > 0 ? { partial: true } : {}),
    ...(warnings.length > 0 ? { warnings } : {}),
  };

  if (failedGroups.length === 0) {
    const { jar: ignored, source, cached, stale, sessionExpired, ageSeconds, notice, dataFrom: from, ...payload } = result;
    void ignored;
    void source;
    void cached;
    void stale;
    void sessionExpired;
    void ageSeconds;
    void notice;
    void from;
    await writeCacheEntry(cacheFile, makeCacheEntry({
      key,
      termCode: query.termCode,
      fetchedAt: checkedAt,
      ttl: ROOM_USAGE_CACHE_TTL_MS,
      dataFrom,
      payload,
    }));
  } else {
    // 部分失败的结果不缓存：下一次必须重试失败的楼，不能把缺楼的数据留在磁盘上。
    await removeCacheEntry(cacheFile, key);
  }

  return { ...result, jar: jar.export() };
}

