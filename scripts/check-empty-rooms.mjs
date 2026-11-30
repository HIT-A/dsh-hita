/**
 * 空闲教室端到端自检：本地假教务 + 真实 lib/empty-rooms.js。
 *
 * 不连外网，验证：
 *   1. 教学楼列表与空教室表的请求路径/表单参数与真实页面一致；
 *   2. 按日期换算的星期、节次真的筛掉了有课的教室；
 *   3. 教学楼过滤、全部教学楼合并；
 *   4. 并发查楼：同一 Jar 下有并发上限、耗时不随楼数线性增长；
 *   5. 并发下结果顺序稳定：同一查询连续跑 3 次，rooms 顺序一致；
 *   6. 部分失败：成功的楼照常返回，失败楼进 warnings / failedBuildings；
 *      只有全部失败才 ok:false；
 *   7. 缓存：cached / checkedAt / force 跳过缓存，部分失败结果不缓存；
 *   8. 会话失效 / 登录页 / 页面认不出 / HTTP 错误各有不同 reason，
 *      不会被静默报成「没有空教室」。
 */

import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import {
  fetchEmptyRooms, validateEmptyRoomQuery, clearEmptyRoomsCache, BUILDING_CONCURRENCY,
} from '../lib/empty-rooms.js';

const term = { code: '2026-20271', startDate: '2026-08-31', totalWeeks: 20, campus: 'benbu' };
const cookies = [{ name: 'JSESSIONID', value: 'fixture-not-a-real-cookie', domain: '127.0.0.1', path: '/' }];

const DEFAULT_BUILDINGS = [
  { DM: '01', MC: '正心楼' },
  { DM: '02', MC: '致知楼' },
];
/** 真实教务的 8 栋教学楼，用来验并发与顺序稳定性。 */
const ALL_BUILDINGS = [
  { DM: '01', MC: '格物楼' },
  { DM: '02', MC: '正心楼' },
  { DM: '03', MC: '理学楼' },
  { DM: '04', MC: '电机楼' },
  { DM: '05', MC: '管理楼' },
  { DM: '06', MC: '致知楼' },
  { DM: '07', MC: '二区主楼' },
  { DM: '08', MC: '西配楼' },
];

/** 42 格：第 8 格是周二（day 2）的第 5,6 节。 */
function cells(occupiedIndex = -1) {
  return Array.from({ length: 42 }, (_, i) => (
    i === occupiedIndex
      ? '<td><div class="kjs_icon kjs_icon01"></div></td>'
      : '<td>&nbsp;</td>'
  )).join('');
}
function table(rows) {
  return `<table class="dataTable"><tr><th>教室名称</th><th>人数</th>${'<th>时段</th>'.repeat(42)}</tr>${rows}</table>`;
}

const buildingOne = table(
  `<tr><td>正心101</td><td>60人</td>${cells(8)}</tr>`
  + `<tr><td>正心102</td><td></td>${cells()}</tr>`,
);
const buildingTwo = table(
  `<tr><td>致知201</td><td>80人</td>${cells()}</tr>`
  + `<tr><td>致知202</td><td>30人</td>${cells(8)}</tr>`,
);

const state = {
  mode: 'ok',
  buildings: DEFAULT_BUILDINGS.slice(),
  /** 这些教学楼代码的 queryKjs 返回 500，用来验部分失败。 */
  roomsFail: new Set(),
  /** queryKjs 的响应延迟，用来验并发。 */
  delayMs: 0,
  lastRoomQuery: null,
  /** 每次 queryKjs 请求（含失败）的记录。 */
  roomRequests: [],
  inFlight: 0,
  maxInFlight: 0,
};

/** 按当前教学楼列表生成课表：每栋 1 间空（周二 5-6）、1 间占用。 */
function fixtureFor(code) {
  const row = state.buildings.find((item) => item.DM === code) ?? { DM: code, MC: code };
  if (row.MC === '正心楼') return buildingOne;
  if (row.MC === '致知楼') return buildingTwo;
  const short = row.MC.replace(/楼$/, '');
  return table(
    `<tr><td>${short}101</td><td>60人</td>${cells(8)}</tr>`
    + `<tr><td>${short}102</td><td></td>${cells()}</tr>`,
  );
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url ?? '/', 'http://local');
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  const body = Buffer.concat(chunks).toString('utf8');
  res.setHeader('content-type', 'text/html; charset=utf-8');

  if (state.mode === 'http-error') {
    res.statusCode = 500;
    res.end('upstream failure');
    return;
  }

  if (url.pathname === '/kjscx/queryJxlListBySjid') {
    const area = new URLSearchParams(body).get('id');
    // 与真实教务一样分两个片区返回；顺序影响收集顺序，不影响最终排序。
    const half = Math.ceil(state.buildings.length / 2);
    res.setHeader('content-type', 'application/json; charset=utf-8');
    res.end(JSON.stringify(area === '1'
      ? state.buildings.slice(0, half)
      : state.buildings.slice(half)));
    return;
  }

  if (url.pathname === '/kjscx/queryKjs') {
    const params = new URLSearchParams(body);
    state.lastRoomQuery = Object.fromEntries(params);
    const building = params.get('pageLhdm') ?? '';
    state.roomRequests.push({ building, at: Date.now() });
    state.inFlight += 1;
    state.maxInFlight = Math.max(state.maxInFlight, state.inFlight);
    if (state.delayMs > 0) {
      await new Promise((resolve) => setTimeout(resolve, state.delayMs));
    }
    state.inFlight -= 1;

    if (state.mode === 'expired') {
      res.end('<html><body>页面过期，请重新登录</body></html>');
      return;
    }
    if (state.mode === 'login') {
      res.end('<html><body><form><input type="password" name="password"></form></body></html>');
      return;
    }
    if (state.mode === 'parse') {
      res.end('<html><body><div>服务异常</div></body></html>');
      return;
    }
    if (state.roomsFail.has(building)) {
      res.statusCode = 500;
      res.end('upstream failure');
      return;
    }
    res.end(fixtureFor(building));
    return;
  }

  res.statusCode = 404;
  res.end('not found');
});

await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const base = `http://127.0.0.1:${server.address().port}`;

function queryFor(extra = {}) {
  const validated = validateEmptyRoomQuery(
    { date: '2026-12-01', beginSection: 5, endSection: 6, campus: 'benbu', ...extra },
    term,
  );
  assert.equal(validated.ok, true, validated.message);
  return validated.query;
}

function resetState() {
  clearEmptyRoomsCache();
  state.mode = 'ok';
  state.buildings = DEFAULT_BUILDINGS.slice();
  state.roomsFail.clear();
  state.delayMs = 0;
  state.roomRequests.length = 0;
  state.inFlight = 0;
  state.maxInFlight = 0;
}

const roomRequests = () => state.roomRequests.length;

let pass = 0;
function ok(label) {
  pass += 1;
  console.log(`  ✓ ${label}`);
}

try {
  /* ---------------- 1. 指定教学楼 + cached / checkedAt ---------------- */
  resetState();
  const singleQuery = queryFor({ building: '正心楼' });
  const single = await fetchEmptyRooms({ cookies, query: singleQuery, base });
  assert.equal(single.ok, true, single.message);
  assert.equal(single.source, 'jwts');
  assert.equal(single.date, '2026-12-01');
  assert.equal(single.beginSection, 5);
  assert.equal(single.endSection, 6);
  assert.equal(single.timeRange, '13:45-15:30');
  assert.equal(single.count, 1, '正心楼周二 5-6 只有正心102 空着');
  assert.deepEqual(single.rooms, [{ name: '正心楼-正心102', building: '正心楼', room: '正心102', capacity: null }]);
  assert.equal(single.cached, false, '首次查询不是缓存');
  assert.match(single.checkedAt, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/, 'checkedAt 是 ISO 时间');
  assert.equal(single.fetchedAt, single.checkedAt, 'fetchedAt 保持兼容，与 checkedAt 同值');
  assert.equal(roomRequests(), 1, '单栋只查一次 queryKjs');
  ok('指定教学楼：按星期/节次筛出空教室，容量缺失如实为 null');

  assert.equal(state.lastRoomQuery.pageXnxq, '2026-20271', '学期代码');
  assert.equal(state.lastRoomQuery.pageZc1, '14', '起始周');
  assert.equal(state.lastRoomQuery.pageZc2, '14', '结束周');
  assert.equal(state.lastRoomQuery.pageLhdm, '01', '教学楼代码');
  assert.equal(state.lastRoomQuery.pageXiaoqu, '', '校区留空');
  assert.equal(state.lastRoomQuery.pageCddm, '', '场地留空');
  ok('查询参数与教务页面一致（pageXnxq / pageZc1 / pageZc2 / pageLhdm）');

  /* ---------------- 2. 缓存命中 / force ---------------- */
  const beforeCached = roomRequests();
  const cached = await fetchEmptyRooms({ cookies, query: singleQuery, base });
  assert.equal(cached.cached, true, '同参数第二次应命中缓存');
  assert.equal(cached.checkedAt, single.checkedAt, '缓存命中时 checkedAt 仍是首次抓取时间');
  assert.equal(cached.fetchedAt, single.fetchedAt, 'fetchedAt 也保持首次抓取时间');
  assert.deepEqual(cached.rooms, single.rooms, '缓存结果一致');
  assert.equal(roomRequests(), beforeCached, '缓存命中不应再请求教务');
  assert.equal(cached.jar, undefined, '缓存结果不回传旧 Cookie，避免覆盖更新的会话');
  ok('同参数第二次命中缓存：cached:true · checkedAt 不变 · 不发请求');

  const forced = await fetchEmptyRooms({ cookies, query: singleQuery, base, force: true });
  assert.equal(forced.cached, false, 'force 必须真实请求');
  assert.deepEqual(forced.rooms, single.rooms, 'force 结果与首次一致');
  assert.ok(forced.checkedAt >= single.checkedAt, 'force 重新抓取，checkedAt 不早于首次');
  assert.equal(roomRequests(), beforeCached + 1, 'force:true 应重新请求 queryKjs');
  ok('force:true 跳过缓存并重新请求');

  forced.rooms[0].name = '被调用方改坏';
  const again = await fetchEmptyRooms({ cookies, query: singleQuery, base });
  assert.equal(again.cached, true, 'force 之后的新结果也会进缓存');
  assert.equal(again.rooms[0].name, '正心楼-正心102', '缓存返回副本，不被调用方污染');
  ok('缓存返回副本 · force 结果写回缓存');

  /* ---------------- 3. 全部教学楼 + 全量缓存 ---------------- */
  resetState();
  const all = await fetchEmptyRooms({ cookies, query: queryFor(), base });
  assert.equal(all.ok, true, all.message);
  assert.equal(all.count, 2, '两个教学楼各 1 间空着');
  assert.deepEqual(all.rooms.map((room) => room.name), ['正心楼-正心102', '致知楼-致知201'], '按楼名 + 教室稳定排序');
  assert.equal(all.cached, false);
  assert.equal(roomRequests(), 2, '两个教学楼各查一次');
  const allCached = await fetchEmptyRooms({ cookies, query: queryFor(), base });
  assert.equal(allCached.cached, true, '全部教学楼的成功结果同样缓存');
  assert.equal(allCached.checkedAt, all.checkedAt);
  assert.equal(roomRequests(), 2, '全量缓存命中不再请求');
  ok('不指定教学楼：合并两个片区 · 全量成功结果进缓存');

  /* ---------------- 4. 找不到教学楼 ---------------- */
  const missing = await fetchEmptyRooms({ cookies, query: queryFor({ building: '不存在的楼' }), base });
  assert.equal(missing.ok, false);
  assert.equal(missing.reason, 'unknown-building');
  assert.ok(missing.message.includes('不存在的楼'));
  assert.deepEqual(missing.buildings, ['正心楼', '致知楼'], '要把可选教学楼带回去，便于模型纠正');
  ok('找不到教学楼 → unknown-building + 可选列表');

  /* ---------------- 5. 部分失败 ---------------- */
  resetState();
  state.roomsFail.add('02');
  const partial = await fetchEmptyRooms({ cookies, query: queryFor(), base });
  assert.equal(partial.ok, true, '单栋失败不应整体失败');
  assert.equal(partial.count, 1, '成功的正心楼照常返回');
  assert.deepEqual(partial.rooms.map((room) => room.name), ['正心楼-正心102']);
  assert.equal(partial.cached, false);
  assert.equal(partial.failedBuildings.length, 1);
  assert.equal(partial.failedBuildings[0].building, '致知楼');
  assert.equal(partial.failedBuildings[0].reason, 'http-error');
  assert.ok(partial.warnings.some((warning) => warning.includes('致知楼')), 'warnings 要点名失败的楼');
  assert.ok(partial.warnings.some((warning) => warning.includes('该楼结果已缺失')));
  const requestsAfterPartial = roomRequests();
  const retryPartial = await fetchEmptyRooms({ cookies, query: queryFor(), base });
  assert.equal(retryPartial.cached, false, '部分失败结果不缓存，下一次查询必须重试');
  assert.equal(roomRequests(), requestsAfterPartial + 2, '重试会重新请求全部教学楼');
  state.roomsFail.clear();
  const recovered = await fetchEmptyRooms({ cookies, query: queryFor(), base });
  assert.equal(recovered.ok, true, recovered.message);
  assert.equal(recovered.count, 2, '失败的楼恢复后补齐结果');
  assert.equal(recovered.failedBuildings, undefined, '全部成功时没有 failedBuildings');
  ok('部分失败：成功的楼照常返回 · 失败楼进 warnings / failedBuildings · 下次自动重试');

  /* ---------------- 6. 全部教学楼失败 ---------------- */
  resetState();
  state.roomsFail.add('01');
  state.roomsFail.add('02');
  const allFailed = await fetchEmptyRooms({ cookies, query: queryFor(), base });
  assert.equal(allFailed.ok, false, '全部失败才整体失败');
  assert.equal(allFailed.reason, 'http-error');
  assert.equal(allFailed.failedBuildings.length, 2, '每栋失败原因都带回来');
  assert.ok(allFailed.failedBuildings.every((item) => item.reason === 'http-error'));
  assert.equal(roomRequests(), 2, '并发下仍然两栋都请求了');
  ok('全部教学楼失败 → ok:false + failedBuildings');

  /* ---------------- 7. 失败原因不混成「没有空教室」 ---------------- */
  const cases = [
    ['expired', 'session-expired'],
    ['login', 'session-expired'],
    ['parse', 'parse-error'],
    ['http-error', 'http-error'],
  ];
  for (const [mode, reason] of cases) {
    resetState();
    state.mode = mode;
    const result = await fetchEmptyRooms({ cookies, query: queryFor({ building: '正心楼' }), base });
    assert.equal(result.ok, false, `${mode} 应失败`);
    assert.equal(result.reason, reason, `${mode} 的 reason 不对：${result.reason}`);
    assert.ok(typeof result.message === 'string' && result.message.length > 8, `${mode} 要有可读提示`);
    ok(`${mode} → ${reason}`);
  }

  /* ---------------- 8. 没有会话 ---------------- */
  resetState();
  const noCookie = await fetchEmptyRooms({ cookies: [], query: queryFor({ building: '正心楼' }), base });
  assert.equal(noCookie.ok, false);
  assert.equal(noCookie.reason, 'no-cookie');
  ok('没有会话 → no-cookie（不是空列表）');

  /* ---------------- 9. 并发查楼：上限 / 耗时 / 顺序 ---------------- */
  resetState();
  state.buildings = ALL_BUILDINGS.slice();
  state.delayMs = 100;
  const startedAt = Date.now();
  const concurrent = await fetchEmptyRooms({ cookies, query: queryFor(), base });
  const elapsed = Date.now() - startedAt;
  assert.equal(concurrent.ok, true, concurrent.message);
  assert.equal(concurrent.count, 8, '8 栋楼各 1 间空着');
  assert.equal(roomRequests(), 8, '8 栋楼各请求一次');
  assert.ok(state.maxInFlight <= BUILDING_CONCURRENCY,
    `同时请求数不能超过 ${BUILDING_CONCURRENCY}，实际 ${state.maxInFlight}`);
  assert.ok(state.maxInFlight > 1, '应当并发查楼，而不是逐栋串行');
  const serialMs = 8 * state.delayMs;
  assert.ok(elapsed < serialMs * 0.75,
    `并发应明显快于串行：串行至少 ${serialMs}ms，实际 ${elapsed}ms（上限 ${BUILDING_CONCURRENCY}）`);
  ok(`并发查楼：8 栋 / 上限 ${BUILDING_CONCURRENCY} / ${elapsed}ms / 同时最多 ${state.maxInFlight} 个请求`);

  const orderRuns = [];
  for (let round = 0; round < 3; round += 1) {
    clearEmptyRoomsCache();
    const run = await fetchEmptyRooms({ cookies, query: queryFor(), base, force: true });
    assert.equal(run.ok, true, run.message);
    orderRuns.push(run.rooms.map((room) => room.name));
  }
  assert.equal(orderRuns[0].length, 8);
  assert.deepEqual(orderRuns[1], orderRuns[0], '第 2 次 rooms 顺序应与第 1 次一致');
  assert.deepEqual(orderRuns[2], orderRuns[0], '第 3 次 rooms 顺序应与第 1 次一致');
  ok('并发查楼连续 3 次：rooms 顺序稳定');
} finally {
  await new Promise((resolve) => server.close(resolve));
}

console.log(`\n✓ 空闲教室端到端自检：${pass} 项通过`);
