/**
 * 教室使用状况端到端自检：本地假教务 + 真实 lib/room-usage.js。
 *
 * 不连外网，验证：
 *   1. 教室名三种写法（正心603 / 正心楼-正心603 / 正心 603）解析到同一间；
 *   2. 一次网格请求切出整栋楼所有教室：同楼多间教室只发一次 queryKjs；
 *   3. 占用格从本地课表补 course / teacher / weeks；补不到标 grid-only；
 *   4. 认不出的格子标 unknown，不当成空闲；
 *   5. 非标准教室（游泳馆二楼泳道 / L712）返回明确 reason，不抛异常；
 *   6. begin / end 只保留相交的两节块；
 *   7. 缓存与空闲教室共用 empty-rooms-cache.json：TTL 命中、清内存后落盘命中、
 *      force 回源、无会话回落、会话过期回落、缓存返回副本；
 *   8. 没有缓存时如实失败（no-cookie / session-expired），逐块 unknown；
 *   9. 部分教学楼失败：成功楼照常返回，失败楼标 unknown + warnings，不写缓存；
 *  10. 请求参数与真实教务一致（pageXnxq / pageZc1 / pageZc2 / pageLhdm / pageCddm）；
 *  11. 分页：教室表翻完 pageCount 页后，第 2 页的教室（正心21）不再被报成
 *      unknown-room；第 2 页失败时该楼逐块 unknown + warnings，不写缓存。
 */

import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  fetchRoomUsage, validateRoomUsageQuery, parseRoomInput, parseRoomList,
  matchBuildings, canonicalRoomToken, courseForSlot, roomUsageCacheKey, MAX_ROOMS,
} from '../lib/room-usage.js';
import {
  fetchEmptyRooms, validateEmptyRoomQuery, clearEmptyRoomsCache,
  ROOM_PAGE_ATTEMPTS, ROOM_PAGE_SIZE,
} from '../lib/empty-rooms.js';

const term = { code: '2026-20271', startDate: '2026-08-31', totalWeeks: 20, campus: 'benbu' };
const cookies = [{ name: 'JSESSIONID', value: 'fixture-not-a-real-cookie', domain: '127.0.0.1', path: '/' }];
const SESSION_SAVED_AT = '2026-12-01T04:50:00.000Z';
/** 固定时钟：notice / fetchedAt / ageSeconds 都能逐字断言。 */
const T0 = Date.parse('2026-12-01T05:12:00.000Z');
let clock = T0;

/** 2026-10-12 是第 7 周周一；等离子体物理在第 1-9 周。 */
const QUERY_DATE = '2026-10-12';

const cacheRoot = await mkdtemp(join(tmpdir(), 'hita-room-usage-'));
const cacheFile = join(cacheRoot, 'empty-rooms-cache.json');

const BUILDINGS = [
  { DM: '01', MC: '正心楼' },
  { DM: '02', MC: '致知楼' },
];
/** fetchBuildings 解析后的形状；纯函数测试用它。 */
const BUILDING_ROWS = BUILDINGS.map((row) => ({ id: row.DM, name: row.MC }));

/** 42 格：day 从 1 开始，block 从 1 开始。 */
function indexOf(day, block) {
  return (day - 1) * 6 + (block - 1);
}
const OCCUPIED_CELL = '<td><div class="kjs_icon kjs_icon01"></div></td>';
const UNKNOWN_CELL = '<td><div class="kjs_icon kjs_icon03"></div></td>';
const FREE_CELL = '<td>&nbsp;</td>';

/**
 * 正心603：周一 1-2 占用（本地有等离子体物理）、周一 5-6 占用（课表里没有）、
 * 周一 7-8 认不出、其余空闲；正心604 全天空闲。
 * 致知21：周二 3-4 占用（本地有大学物理）；致知202 全天空闲。
 *
 * 正心楼另有 22 间填充教室 + 「正心21」（排到第 25 位），用来验分页：服务端每页
 * 只认 20 行时，正心21 在第 2 页，旧实现只读第一页就会把它报成 unknown-room。
 */
const ROOMS_BY_BUILDING = {
  '01': [
    { name: '正心603', capacity: 60, marks: { [indexOf(1, 1)]: OCCUPIED_CELL, [indexOf(1, 3)]: OCCUPIED_CELL, [indexOf(1, 4)]: UNKNOWN_CELL } },
    { name: '正心604', capacity: null, marks: {} },
    ...Array.from({ length: 22 }, (_, i) => ({ name: `正心${700 + i}`, capacity: null, marks: {} })),
    { name: '正心21', capacity: 40, marks: { [indexOf(3, 2)]: OCCUPIED_CELL, [indexOf(3, 3)]: OCCUPIED_CELL } },
  ],
  '02': [
    { name: '致知21', capacity: 30, marks: { [indexOf(1, 3)]: OCCUPIED_CELL, [indexOf(2, 2)]: OCCUPIED_CELL } },
    { name: '致知202', capacity: 80, marks: {} },
  ],
};

function rowHtml(room) {
  const cells = Array.from({ length: 42 }, (_, index) => room.marks[index] ?? FREE_CELL).join('');
  return `<tr><td>${room.name}</td><td>${room.capacity === null ? '' : `${room.capacity}人`}</td>${cells}</tr>`;
}

/**
 * 渲染一页响应：场地下拉框（整栋楼，不受分页影响）+ 翻页表单 + 当前页的表格。
 * 与真实教务一致：一页装得下时不渲染翻页表单。
 */
function pageHtml(rooms, { pageCount, pageSize, optionNames }) {
  const options = optionNames.map((name, i) => `<option value="${3000 + i}">${name}</option>`).join('');
  const pager = pageCount > 1
    ? `<form name="page" action="/kjscx/queryKjs" method="post">
<input type="hidden" id="pageNo" name="pageNo" />
<input type="hidden" id="pageSize" name="pageSize" value="${pageSize}" />
<input type="hidden" id="pageCount" name="pageCount" value="${pageCount}" />
</form>`
    : '';
  const rows = rooms.map(rowHtml).join('');
  return `<html><body><form id="queryform" name="queryform" method="post">
<select name="pageCddm"><option value="">-全部-</option>${options}</select>
</form>${pager}<table class="dataTable"><tr><th>教室名称</th><th>人数</th>${'<th>时段</th>'.repeat(42)}</tr>${rows}</table></body></html>`;
}

const state = {
  mode: 'ok',
  /** 这些教学楼代码的 queryKjs 返回 500，用来验部分失败。 */
  roomsFail: new Set(),
  /** 只让某一栋楼的某一页返回 500；null = 不按页失败。 */
  failPage: null,
  /** 服务端认可的每页行数上限；null = 完全按请求的 pageSize 走。 */
  pageSizeCap: null,
  lastRoomQuery: null,
  roomRequests: [],
};

const server = createServer(async (req, res) => {
  const url = new URL(req.url ?? '/', 'http://local');
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  const body = Buffer.concat(chunks).toString('utf8');
  res.setHeader('content-type', 'text/html; charset=utf-8');

  if (url.pathname === '/kjscx/queryJxlListBySjid') {
    if (state.mode === 'expired') {
      res.statusCode = 401;
      res.end('<html><body>页面过期，请重新登录</body></html>');
      return;
    }
    const area = new URLSearchParams(body).get('id');
    const half = Math.ceil(BUILDINGS.length / 2);
    res.setHeader('content-type', 'application/json; charset=utf-8');
    res.end(JSON.stringify(area === '1' ? BUILDINGS.slice(0, half) : BUILDINGS.slice(half)));
    return;
  }

  if (url.pathname === '/kjscx/queryKjs') {
    const params = new URLSearchParams(body);
    state.lastRoomQuery = Object.fromEntries(params);
    const building = params.get('pageLhdm') ?? '';
    const pageNo = Math.max(1, Number(params.get('pageNo') ?? '1') || 1);
    const requestedSize = Math.max(1, Number(params.get('pageSize') ?? '20') || 20);
    const pageCountParam = params.get('pageCount');
    state.roomRequests.push({ building, pageNo, at: Date.now() });

    if (state.mode === 'expired') {
      res.statusCode = 401;
      res.end('<html><body>页面过期，请重新登录</body></html>');
      return;
    }
    if (state.roomsFail.has(building)
      || (state.failPage !== null && state.failPage.building === building && state.failPage.page === pageNo)) {
      res.statusCode = 500;
      res.end('upstream failure');
      return;
    }

    const rooms = ROOMS_BY_BUILDING[building] ?? [];
    const optionNames = rooms.map((room) => room.name);
    // 与真实教务一致：请求里没有 pageCount（或 pageCount=0）时回一张 0 行的空表。
    if (pageCountParam === null || Number(pageCountParam) === 0) {
      res.end(pageHtml([], { pageCount: 1, pageSize: requestedSize, optionNames }));
      return;
    }
    const size = state.pageSizeCap === null ? requestedSize : Math.min(requestedSize, state.pageSizeCap);
    const pageCount = Math.max(1, Math.ceil(rooms.length / size));
    res.end(pageHtml(rooms.slice((pageNo - 1) * size, pageNo * size), {
      pageCount,
      pageSize: size,
      optionNames,
    }));
    return;
  }

  res.statusCode = 404;
  res.end('not found');
});

await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const base = `http://127.0.0.1:${server.address().port}`;

const COURSES = [
  {
    id: 'c1', name: '等离子体物理', teacher: '王莹', classroom: '正心603',
    dayOfWeek: 1, beginSection: 1, sectionCount: 2, weeks: [1, 2, 3, 4, 5, 6, 7, 8, 9],
  },
  {
    id: 'c2', name: '大学物理', teacher: '李老师', classroom: '致知21',
    dayOfWeek: 2, beginSection: 3, sectionCount: 2, weeks: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16],
  },
  {
    id: 'c4', name: '大学物理', teacher: '李老师', classroom: '致知21',
    dayOfWeek: 1, beginSection: 5, sectionCount: 2, weeks: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16],
  },
  // 同一门课出现在另一份课表里：叠加时要去重，不能把两门课叠成两个结果。
  {
    id: 'c3', name: '等离子体物理', teacher: '王莹', classroom: '正心楼-正心603',
    dayOfWeek: 1, beginSection: 1, sectionCount: 2, weeks: [1, 2, 3, 4, 5, 6, 7, 8, 9],
  },
];

async function resetState() {
  clearEmptyRoomsCache();
  await rm(cacheFile, { force: true });
  state.mode = 'ok';
  state.roomsFail.clear();
  state.failPage = null;
  state.pageSizeCap = null;
  state.roomRequests.length = 0;
  state.lastRoomQuery = null;
  clock = T0;
}

function queryFor(extra = {}) {
  const validated = validateRoomUsageQuery({
    date: QUERY_DATE,
    rooms: '正心603',
    campus: 'benbu',
    ...extra,
  }, term);
  assert.equal(validated.ok, true, validated.message);
  return validated.query;
}

/** 统一入口：固定缓存文件、会话保存时间、课程与时钟，避免写到真实 profile。 */
async function call(query, extra = {}) {
  return fetchRoomUsage({
    cookies,
    query,
    courses: COURSES,
    base,
    cacheFile,
    sessionSavedAt: SESSION_SAVED_AT,
    nowMs: clock,
    ...extra,
  });
}

const roomRequests = () => state.roomRequests.length;

async function cachedFile() {
  try {
    return JSON.parse(await readFile(cacheFile, 'utf8'));
  } catch {
    return null;
  }
}

let pass = 0;
function ok(label) {
  pass += 1;
  console.log(`  ✓ ${label}`);
}

try {
  /* ---------------- 0. 纯解析：教室名容错与不可查询的写法 ---------------- */
  const variants = ['正心603', '正心楼-正心603', '正心 603'];
  const parsedVariants = variants.map((text) => parseRoomInput(text));
  for (const parsed of parsedVariants) {
    assert.ok(parsed !== null, '三种写法都应能解析');
    assert.equal(parsed.roomText, '正心603', '三种写法的房间号部分应一致');
  }
  assert.equal(parsedVariants[0].compact, parsedVariants[2].compact, '空格不影响归一后的写法');
  assert.equal(matchBuildings(BUILDING_ROWS, parsedVariants[0].buildingHint)[0]?.name, '正心楼');
  assert.equal(matchBuildings(BUILDING_ROWS, parsedVariants[1].buildingHint)[0]?.name, '正心楼');
  assert.equal(parseRoomInput('游泳馆二楼泳道'), null, '没有房间号的教室应判为不可查询');
  assert.ok(parseRoomInput('L712') !== null, 'L712 先通过语法解析，再由教学楼匹配给出明确原因');
  const nonStandard = parseRoomList('游泳馆二楼泳道');
  assert.equal(nonStandard.ok, false);
  assert.equal(nonStandard.reason, 'unknown-room');
  assert.ok(nonStandard.message.includes('楼名 + 房间号'), '非标准教室要给出写法提示');
  assert.equal(parseRoomList('').reason, 'bad-request');
  assert.match(parseRoomList('').message, /rooms 是必填项/);
  assert.ok(parseRoomList(Array.from({ length: MAX_ROOMS + 1 }, (_, i) => `正心${600 + i}`)).message.includes('最多'));
  const matched = matchBuildings(BUILDING_ROWS, '正心');
  assert.equal(matched.length, 1);
  assert.equal(matched[0].name, '正心楼');
  assert.equal(canonicalRoomToken('正心楼-正心603', '正心楼'), '603');
  assert.equal(canonicalRoomToken('一校区-正心楼-正心603', '正心楼'), '603');
  assert.equal(courseForSlot(COURSES, {
    roomToken: '603', buildingName: '正心楼', weekday: 1, start: 1, end: 2, week: 7,
  }).name, '等离子体物理', '本地课表应能匹配到课程');
  assert.equal(courseForSlot(COURSES, {
    roomToken: '603', buildingName: '正心楼', weekday: 1, start: 1, end: 2, week: 12,
  }), null, '不在周次内的课不匹配');
  ok('纯解析：三种写法 / 非标准教室 / 教学楼前缀 / 课表匹配');

  /* ---------------- 1. 首次查询：live + 逐块状态 ---------------- */
  await resetState();
  const singleQuery = queryFor();
  const single = await call(singleQuery);
  assert.equal(single.ok, true, single.message);
  assert.equal(single.source, 'live', '首次查询必须标 live');
  assert.equal(single.date, QUERY_DATE);
  assert.equal(single.weekday, 1);
  assert.equal(single.week, 7);
  assert.equal(single.beginSection, 1);
  assert.equal(single.endSection, 12);
  assert.equal(single.timeRange, '08:00-22:15');
  assert.equal(single.count, 1);
  assert.equal(single.rooms.length, 1);
  assert.equal(single.rooms[0].room, '正心603');
  assert.equal(single.rooms[0].building, '正心楼');
  assert.equal(single.rooms[0].name, '正心楼-正心603');
  const slots = single.rooms[0].slots;
  assert.equal(slots.length, 6, '整天应有 6 个两节块');
  assert.deepEqual(slots[0], {
    section: 1, timeRange: '08:00-09:45', status: 'occupied',
    course: '等离子体物理', teacher: '王莹', weeks: [1, 2, 3, 4, 5, 6, 7, 8, 9], source: 'timetable',
  }, '第 1-2 节应被等离子体物理占用并补全课程信息');
  assert.equal(slots[1].status, 'free');
  assert.equal(slots[1].section, 3);
  assert.equal(slots[1].timeRange, '10:00-11:45');
  assert.deepEqual(slots[2], {
    section: 5, timeRange: '13:45-15:30', status: 'occupied', source: 'grid-only',
  }, '教务有红点但本地课表没有对应课程时，只能标 grid-only');
  assert.deepEqual(slots[3], {
    section: 7, timeRange: '15:45-17:30', status: 'unknown',
  }, '认不出的格子必须是 unknown，不能是 free');
  assert.equal(slots[4].status, 'free');
  assert.equal(slots[5].status, 'free');
  assert.deepEqual(single.dataFrom, {
    fetchedAt: new Date(T0).toISOString(),
    queryDate: QUERY_DATE,
    campus: 'benbu',
    sessionSavedAt: SESSION_SAVED_AT,
  });
  assert.equal(single.fetchedAt, new Date(T0).toISOString());
  assert.equal(single.ageSeconds, 0);
  assert.equal(roomRequests(), 1, '一间教室只发一次 queryKjs');
  ok('首次查询：live · 逐块 occupied / free / grid-only / unknown · 本地课表叠加');

  assert.equal(state.lastRoomQuery.pageXnxq, '2026-20271', '学期代码');
  assert.equal(state.lastRoomQuery.pageZc1, '7', '起始周');
  assert.equal(state.lastRoomQuery.pageZc2, '7', '结束周');
  assert.equal(state.lastRoomQuery.pageXiaoqu, '', '校区留空');
  assert.equal(state.lastRoomQuery.pageLhdm, '01', '教学楼代码');
  assert.equal(state.lastRoomQuery.pageCddm, '', '场地留空（整楼网格由插件切行）');
  assert.equal(state.lastRoomQuery.pageNo, '1', '必须带 pageNo');
  assert.equal(state.lastRoomQuery.pageSize, String(ROOM_PAGE_SIZE), '必须带 pageSize');
  assert.equal(state.lastRoomQuery.pageCount, '1', '必须带 pageCount（缺了服务端回空表）');
  ok('请求参数与真实教务一致（含翻页三参数）');

  /* ---------------- 2. begin / end 只保留相交的两节块 ---------------- */
  clock += 1000;
  const ranged = await call(queryFor({ beginSection: 5, endSection: 6 }), { force: true });
  assert.equal(ranged.ok, true, ranged.message);
  assert.equal(ranged.rooms[0].slots.length, 1);
  assert.deepEqual(ranged.rooms[0].slots[0], {
    section: 5, timeRange: '13:45-15:30', status: 'occupied', source: 'grid-only',
  });
  assert.equal(ranged.timeRange, '13:45-15:30');
  const crossBlock = await call(queryFor({ beginSection: 2, endSection: 3 }), { force: true });
  assert.deepEqual(crossBlock.rooms[0].slots.map((slot) => slot.section), [1, 3], '跨块区间应取两个相交块');
  ok('begin / end：按两节块裁剪，区间相交即保留');

  /* ---------------- 3. 同楼多间教室只查一次；跨楼各查一次 ---------------- */
  await resetState();
  const sameBuilding = await call(queryFor({ rooms: '正心603,正心604,正心 603' }));
  assert.equal(sameBuilding.ok, true, sameBuilding.message);
  assert.deepEqual(sameBuilding.rooms.map((room) => room.room), ['正心603', '正心604'], '重复教室应去重且保持请求顺序');
  assert.equal(roomRequests(), 1, '同楼多间教室只发一次 queryKjs');
  assert.equal(sameBuilding.rooms[1].slots.every((slot) => slot.status === 'free'), true, '正心604 全天空闲');

  await resetState();
  const multi = await call(queryFor({ rooms: '正心603,致知21' }));
  assert.equal(multi.ok, true, multi.message);
  assert.deepEqual(multi.rooms.map((room) => room.room), ['正心603', '致知21']);
  assert.deepEqual(multi.rooms.map((room) => room.building), ['正心楼', '致知楼']);
  assert.equal(roomRequests(), 2, '两栋楼各一次 queryKjs');
  assert.equal(multi.rooms[1].slots[2].section, 5);
  assert.equal(multi.rooms[1].slots[2].status, 'occupied');
  assert.equal(multi.rooms[1].slots[2].course, '大学物理');
  assert.equal(multi.rooms[1].slots[2].teacher, '李老师');
  ok('多教室：同楼合并为一次请求 · 跨楼分组 · 课程信息正确');

  /* ---------------- 4. 教室名三种写法解析到同一间 ---------------- */
  await resetState();
  const baseResult = await call(queryFor({ rooms: '正心603' }));
  const sameRoomResults = [];
  for (const text of ['正心楼-正心603', '正心 603']) {
    clock += 1000;
    sameRoomResults.push(await call(queryFor({ rooms: text }), { force: true }));
  }
  for (const result of sameRoomResults) {
    assert.equal(result.ok, true, result.message);
    assert.equal(result.rooms[0].room, baseResult.rooms[0].room);
    assert.equal(result.rooms[0].building, baseResult.rooms[0].building);
    assert.equal(result.rooms[0].name, baseResult.rooms[0].name);
    assert.deepEqual(result.rooms[0].slots, baseResult.rooms[0].slots);
  }
  ok('教室名容错：正心603 / 正心楼-正心603 / 正心 603 → 同一间同一结果');

  /* ---------------- 5. 非标准教室 / 找不到的教室：明确 reason ---------------- */
  await resetState();
  const nonStandardCall = validateRoomUsageQuery({ date: QUERY_DATE, rooms: '游泳馆二楼泳道', campus: 'benbu' }, term);
  assert.equal(nonStandardCall.ok, false);
  assert.equal(nonStandardCall.reason, 'unknown-room');
  assert.ok(nonStandardCall.message.includes('楼名 + 房间号'));
  assert.equal(roomRequests(), 0, '写法问题不应该先打教务');

  const latinRoom = await call(queryFor({ rooms: 'L712' }));
  assert.equal(latinRoom.ok, false);
  assert.equal(latinRoom.reason, 'unknown-building');
  assert.ok(Array.isArray(latinRoom.buildings) && latinRoom.buildings.includes('正心楼'), '应带回真实教学楼列表');

  const missingRoomQuery = queryFor({ rooms: '正心999' });
  const missingRoom = await call(missingRoomQuery);
  assert.equal(missingRoom.ok, false);
  assert.equal(missingRoom.reason, 'unknown-room');
  assert.ok(missingRoom.message.includes('正心999'));
  assert.equal(missingRoom.rooms[0].slots.every((slot) => slot.status === 'unknown'), true);
  ok('非标准 / 不存在的教室：返回明确 reason 与 unknown，不抛异常');

  /* ---------------- 6. TTL 内缓存命中、清内存后落盘命中、force ---------------- */
  await resetState();
  const live = await call(queryFor());
  assert.equal(live.source, 'live');
  clock = T0 + 1000;
  const beforeCached = roomRequests();
  const cached = await call(queryFor());
  assert.equal(cached.source, 'cache');
  assert.equal(cached.cached, true);
  assert.equal(cached.stale, false, '会话仍有效 + TTL 内 → 不算过期');
  assert.equal(cached.sessionExpired, false);
  assert.equal(cached.fetchedAt, live.fetchedAt);
  assert.deepEqual(cached.dataFrom, live.dataFrom);
  assert.equal(cached.ageSeconds, 1);
  assert.match(String(cached.notice), /数据来自 2026-12-01 05:12 的缓存/);
  assert.deepEqual(cached.rooms, live.rooms);
  assert.equal(roomRequests(), beforeCached, 'TTL 内不应再请求教务');
  assert.equal(cached.jar, undefined, '缓存命中不回传旧 Cookie');

  cached.rooms[0].slots[0].course = '被调用方改坏';
  const cachedAgain = await call(queryFor());
  assert.equal(cachedAgain.rooms[0].slots[0].course, '等离子体物理', '缓存返回深拷贝，slot 不被污染');

  clearEmptyRoomsCache();
  clock = T0 + 2000;
  const afterRestart = await call(queryFor());
  assert.equal(afterRestart.source, 'cache', '清掉内存后应由落盘缓存应答');
  assert.equal(afterRestart.fetchedAt, live.fetchedAt);
  assert.equal(roomRequests(), beforeCached, '落盘缓存命中不发请求');

  clock = Date.parse(afterRestart.fetchedAt) + 61_000;
  const forced = await call(queryFor(), { force: true });
  assert.equal(forced.source, 'live', 'force 必须真实请求');
  assert.equal(forced.fetchedAt, new Date(clock).toISOString());
  assert.equal(roomRequests(), beforeCached + 1);
  ok('缓存：TTL 命中 · 深拷贝 · 清内存后落盘命中 · force 回源');

  /* ---------------- 7. 无会话 / 会话过期：回落缓存或如实失败 ---------------- */
  clock += 1000;
  const noCookieCached = await call(queryFor(), { cookies: [] });
  assert.equal(noCookieCached.ok, true, '没有会话但有缓存时应先应答缓存');
  assert.equal(noCookieCached.source, 'cache');
  assert.equal(noCookieCached.stale, true, '没有会话不能算「会话仍有效」');
  assert.equal(noCookieCached.sessionExpired, false);
  assert.match(String(noCookieCached.notice), /没有可用的教务会话/);

  state.mode = 'expired';
  clock = Date.parse(noCookieCached.fetchedAt) + 61_000;
  const expiredFallback = await call(queryFor(), { force: true });
  assert.equal(expiredFallback.ok, true);
  assert.equal(expiredFallback.source, 'cache');
  assert.equal(expiredFallback.stale, true);
  assert.equal(expiredFallback.sessionExpired, true);
  assert.match(String(expiredFallback.notice), /^force 回源失败：教务会话已过期/);
  ok('无会话 / 会话过期：有缓存时回落并标 stale / sessionExpired / notice');

  await resetState();
  state.mode = 'expired';
  const expiredNoCache = await call(queryFor());
  assert.equal(expiredNoCache.ok, false, '没有缓存时不能报成功');
  assert.equal(expiredNoCache.reason, 'session-expired');
  assert.equal(expiredNoCache.rooms.length, 1);
  assert.equal(expiredNoCache.rooms[0].slots.length, 6);
  assert.equal(expiredNoCache.rooms[0].slots.every((slot) => slot.status === 'unknown'), true,
    '拿不到网格时逐块必须 unknown，不能返回空数组冒充全天空闲');
  assert.equal(await cachedFile(), null, '失败不会写缓存');

  const noCookieNoCache = await call(queryFor(), { cookies: [] });
  assert.equal(noCookieNoCache.ok, false);
  assert.equal(noCookieNoCache.reason, 'no-cookie');
  assert.equal(noCookieNoCache.rooms[0].slots.every((slot) => slot.status === 'unknown'), true);
  ok('无会话且无缓存：no-cookie / session-expired + 逐块 unknown');

  /* ---------------- 8. 与空闲教室共用缓存文件 ---------------- */
  await resetState();
  const roomUsageLive = await call(queryFor());
  assert.equal(roomUsageLive.source, 'live');
  const emptyValidated = validateEmptyRoomQuery({
    date: QUERY_DATE, beginSection: 1, endSection: 2, campus: 'benbu', building: '正心楼',
  }, term);
  assert.equal(emptyValidated.ok, true, emptyValidated.message);
  const emptyLive = await fetchEmptyRooms({
    cookies,
    query: emptyValidated.query,
    base,
    cacheFile,
    sessionSavedAt: SESSION_SAVED_AT,
    nowMs: clock,
  });
  assert.equal(emptyLive.ok, true, emptyLive.message);
  // 交叉验证两个格子：教务说被占的正心603 不在空列表里，空着的正心604 在。
  const emptyRoomNames = emptyLive.rooms.map((room) => room.room);
  assert.equal(emptyRoomNames.includes('正心603'), false, '正心603 周一 1-2 被占，不应出现在空教室列表');
  assert.equal(emptyRoomNames.includes('正心604'), true, '正心604 周一 1-2 空闲，应出现在空教室列表');
  const cross604 = await call(queryFor({ rooms: '正心604' }), { force: true });
  assert.equal(cross604.ok, true, cross604.message);
  assert.equal(cross604.rooms[0].slots[0].status, 'free', '正心604 周一 1-2 在教室使用状况里也应是空闲');
  const sharedDisk = await cachedFile();
  assert.equal(sharedDisk.entries.length, 3, '两个功能的多次查询结果应写进同一个缓存文件');
  const keys = sharedDisk.entries.map((entry) => entry.key);
  assert.ok(keys.includes(roomUsageCacheKey(queryFor())), '文件里应有教室使用状况的键');
  assert.ok(keys.some((key) => !key.startsWith('room-usage')), '文件里应有空闲教室的键');
  clearEmptyRoomsCache();
  const crossRead = await call(queryFor(), { cookies: [] });
  assert.equal(crossRead.source, 'cache', '清内存后仍能从共用文件读到教室使用状况缓存');
  assert.equal(crossRead.rooms[0].slots[0].course, '等离子体物理');
  ok('共用 empty-rooms-cache.json：两种键空间共存，清内存后仍命中');

  /* ---------------- 9. 部分教学楼失败：成功楼返回，失败楼 unknown ---------------- */
  await resetState();
  state.roomsFail.add('02');
  const partialQuery = queryFor({ rooms: '正心603,致知21' });
  const partial = await call(partialQuery);
  assert.equal(partial.ok, true, '单栋失败不应拖垮整次查询');
  assert.equal(partial.partial, true);
  assert.equal(partial.rooms[0].slots[0].status, 'occupied', '正心楼结果照常返回');
  assert.equal(partial.rooms[0].slots[0].course, '等离子体物理');
  assert.equal(partial.rooms[1].building, '致知楼');
  assert.equal(partial.rooms[1].slots.every((slot) => slot.status === 'unknown'), true);
  assert.equal(partial.rooms[1].reason, 'http-error');
  assert.ok(partial.warnings.some((warning) => warning.includes('致知楼')), 'warnings 要点名失败的楼');
  assert.equal((await cachedFile())?.entries.length ?? 0, 0, '部分失败结果不落盘');
  const requestsAfterPartial = roomRequests();
  const retryPartial = await call(partialQuery);
  assert.equal(retryPartial.source, 'live', '部分失败不缓存，下一次必须重试');
  assert.equal(roomRequests(), requestsAfterPartial + 2 + (ROOM_PAGE_ATTEMPTS - 1),
    '重试会重新请求两栋楼（失败的那栋按 ROOM_PAGE_ATTEMPTS 重试）');
  state.roomsFail.clear();
  const recovered = await call(partialQuery);
  assert.equal(recovered.ok, true, recovered.message);
  assert.equal(recovered.partial, undefined);
  assert.equal(recovered.rooms[1].slots[2].status, 'occupied');
  assert.ok((await cachedFile())?.entries.length === 1, '全部成功后写回缓存');
  ok('部分失败：成功楼照常返回 · 失败楼 unknown + warnings · 不缓存 · 下次重试');

  /* ---------------- 10. 全部失败才整体失败 ---------------- */
  await resetState();
  state.roomsFail.add('01');
  const allFailed = await call(queryFor());
  assert.equal(allFailed.ok, false);
  assert.equal(allFailed.reason, 'http-error');
  assert.equal(allFailed.rooms[0].slots.every((slot) => slot.status === 'unknown'), true);
  ok('全部教学楼失败 → ok:false + 逐块 unknown');

  /* ---------------- 11. 分页：第 2 页的教室不再被报成 unknown-room ---------------- */
  await resetState();
  state.pageSizeCap = 20;
  const page2Query = queryFor({ rooms: '正心21', date: '2026-10-14' });
  const page2 = await call(page2Query, { force: true });
  assert.equal(page2.ok, true, page2.message);
  assert.equal(page2.mode, 'room-usage', '按教室反查带 mode:room-usage');
  assert.notEqual(page2.reason, 'unknown-room', '第 2 页的教室不能被当成「表里没有」');
  assert.equal(page2.rooms[0].room, '正心21');
  assert.equal(page2.rooms[0].building, '正心楼');
  assert.deepEqual(
    page2.rooms[0].slots.map((slot) => [slot.section, slot.status]),
    [[1, 'free'], [3, 'occupied'], [5, 'occupied'], [7, 'free'], [9, 'free'], [11, 'free']],
    '周三 3-4 / 5-6 占用，其余四块空闲',
  );
  assert.equal(roomRequests(), 2, '正心楼 25 间 / 每页 20 行 → 翻 2 页');
  ok('分页：第 2 页的「正心21」查得到 · 周三 3-4 / 5-6 占用，其余空闲');

  /* ---------------- 12. 第 2 页失败：不能把「表里没有」当成答案 ---------------- */
  await resetState();
  state.pageSizeCap = 20;
  state.failPage = { building: '01', page: 2 };
  const brokenPage = await call(page2Query, { force: true });
  assert.equal(brokenPage.ok, false, '唯一的楼缺页时不能回 ok:true');
  assert.notEqual(brokenPage.reason, 'unknown-room', '缺页时不能报「表里没有这间教室」');
  assert.equal(brokenPage.reason, 'http-error');
  assert.equal(brokenPage.rooms[0].slots.every((slot) => slot.status === 'unknown'), true,
    '拿不到完整网格时逐块必须 unknown，不能冒充空闲');
  assert.equal((await cachedFile())?.entries.length ?? 0, 0, '残缺结果不落盘');
  ok('第 2 页 500（只查这栋楼）：ok:false · 不报 unknown-room · 逐块 unknown · 不写缓存');

  const mixedPage = await call(queryFor({ rooms: '正心21,致知21', date: '2026-10-14' }), { force: true });
  assert.equal(mixedPage.ok, true, '别的楼成功时整体仍成功');
  assert.equal(mixedPage.partial, true);
  assert.notEqual(mixedPage.reason, 'unknown-room');
  assert.equal(mixedPage.rooms[0].slots.every((slot) => slot.status === 'unknown'), true, '缺页的楼逐块 unknown');
  assert.equal(mixedPage.rooms[1].building, '致知楼', '成功的楼照常返回');
  assert.ok(mixedPage.warnings.some((warning) => warning.includes('正心楼')), 'warnings 要点名失败的楼');
  assert.equal((await cachedFile())?.entries.length ?? 0, 0, '部分失败不落盘');
  ok('第 2 页 500 + 其它楼成功：partial · warnings 点名 · 成功楼照常返回 · 不写缓存');
} finally {
  await new Promise((resolve) => server.close(resolve));
  await rm(cacheRoot, { recursive: true, force: true });
}

console.log(`\n✓ 教室使用状况端到端自检：${pass} 项通过`);
