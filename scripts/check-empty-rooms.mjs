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
 *   7. 落盘缓存：source / cached / stale / sessionExpired / dataFrom / notice；
 *      TTL 内命中不发请求，清掉内存（模拟重启）后仍从磁盘命中；
 *      force 回源成功刷新缓存时间，回源失败回落缓存并说明原因；
 *   8. 没有缓存时会话过期仍返回 ok:false，不拿空列表冒充「没有空教室」；
 *   9. 缓存文件损坏按无缓存处理，下一次成功查询自愈；
 *  10. 落盘缓存按 fetchedAt 保留最近 200 条，并按学期清理；
 *  11. 会话失效 / 登录页 / 页面认不出 / HTTP 错误各有不同 reason，
 *      不会被静默报成「没有空教室」。
 */

import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  fetchEmptyRooms, validateEmptyRoomQuery, clearEmptyRoomsCache, BUILDING_CONCURRENCY,
  CACHE_MAX_ENTRIES,
} from '../lib/empty-rooms.js';

const term = { code: '2026-20271', startDate: '2026-08-31', totalWeeks: 20, campus: 'benbu' };
const cookies = [{ name: 'JSESSIONID', value: 'fixture-not-a-real-cookie', domain: '127.0.0.1', path: '/' }];
const SESSION_SAVED_AT = '2026-12-01T04:50:00.000Z';
/** 固定时钟：notice / fetchedAt / ageSeconds 都能逐字断言。 */
const T0 = Date.parse('2026-12-01T05:12:00.000Z');
let clock = T0;

const cacheRoot = await mkdtemp(join(tmpdir(), 'hita-empty-rooms-'));
const cacheFile = join(cacheRoot, 'empty-rooms-cache.json');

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

const singleQuery = queryFor({ building: '正心楼' });
const allQuery = queryFor();

async function resetState() {
  clearEmptyRoomsCache();
  await rm(cacheFile, { force: true });
  state.mode = 'ok';
  state.buildings = DEFAULT_BUILDINGS.slice();
  state.roomsFail.clear();
  state.delayMs = 0;
  state.roomRequests.length = 0;
  state.inFlight = 0;
  state.maxInFlight = 0;
  clock = T0;
}

/** 统一入口：固定缓存文件、会话保存时间与时钟，避免自检写到真实 profile。 */
async function call(query, extra = {}) {
  return fetchEmptyRooms({
    cookies,
    query,
    base,
    cacheFile,
    sessionSavedAt: SESSION_SAVED_AT,
    nowMs: clock,
    ...extra,
  });
}

async function cachedFile() {
  try {
    return JSON.parse(await readFile(cacheFile, 'utf8'));
  } catch {
    return null;
  }
}

const roomRequests = () => state.roomRequests.length;

/** 构造落盘缓存条目，用来验条数上限与按学期清理。 */
function seedEntry(index, { termCode = term.code, fetchedAt = new Date(T0 - (300 + index) * 1000).toISOString() } = {}) {
  return {
    key: `seed-${index}`,
    termCode,
    fetchedAt,
    ttl: 60_000,
    dataFrom: { fetchedAt, queryDate: '2026-12-01', campus: 'benbu', sessionSavedAt: SESSION_SAVED_AT },
    payload: {
      ok: true, date: '2026-12-01', beginSection: 5, endSection: 6, timeRange: '13:45-15:30',
      rooms: [], count: 0, dataSource: 'jwts', fetchedAt, checkedAt: fetchedAt,
    },
  };
}

async function seedCache(entries) {
  await writeFile(cacheFile, JSON.stringify({
    version: 1,
    savedAt: new Date(T0).toISOString(),
    entries,
  }, null, 2), 'utf8');
  clearEmptyRoomsCache();
}

let pass = 0;
function ok(label) {
  pass += 1;
  console.log(`  ✓ ${label}`);
}

try {
  /* ---------------- 1. 首次查询：live + dataFrom + 落盘 ---------------- */
  await resetState();
  const single = await call(singleQuery);
  assert.equal(single.ok, true, single.message);
  assert.equal(single.source, 'live', '首次查询必须标 live');
  assert.equal(single.dataSource, 'jwts', '上游来源仍保留在 dataSource');
  assert.equal(single.cached, false, '首次查询不是缓存');
  assert.equal(single.stale, false, '实时结果不算过期');
  assert.equal(single.sessionExpired, false);
  assert.equal(single.notice, undefined, '实时结果不需要缓存提示');
  assert.equal(single.date, '2026-12-01');
  assert.equal(single.beginSection, 5);
  assert.equal(single.endSection, 6);
  assert.equal(single.timeRange, '13:45-15:30');
  assert.equal(single.count, 1, '正心楼周二 5-6 只有正心102 空着');
  assert.deepEqual(single.rooms, [{ name: '正心楼-正心102', building: '正心楼', room: '正心102', capacity: null }]);
  assert.match(single.checkedAt, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/, 'checkedAt 是 ISO 时间');
  assert.equal(single.fetchedAt, single.checkedAt, 'fetchedAt 保持兼容，与 checkedAt 同值');
  assert.equal(single.fetchedAt, new Date(T0).toISOString(), 'fetchedAt 等于本次请求时间');
  assert.deepEqual(single.dataFrom, {
    fetchedAt: new Date(T0).toISOString(),
    queryDate: '2026-12-01',
    campus: 'benbu',
    sessionSavedAt: SESSION_SAVED_AT,
  }, 'dataFrom 回答「什么时候、基于哪一天的查询抓的」');
  assert.equal(single.ageSeconds, 0);
  assert.equal(roomRequests(), 1, '单栋只查一次 queryKjs');

  const firstDisk = await cachedFile();
  assert.ok(firstDisk !== null, '成功查询应落盘 empty-rooms-cache.json');
  assert.equal(firstDisk.entries.length, 1, '落盘一条完整结果');
  assert.equal(firstDisk.entries[0].termCode, '2026-20271');
  assert.equal(firstDisk.entries[0].dataFrom.fetchedAt, new Date(T0).toISOString());
  assert.equal(firstDisk.entries[0].ttl, 60_000, '单栋 TTL 60 秒');
  assert.deepEqual(firstDisk.entries[0].payload.rooms, single.rooms, '落盘内容包含结果');
  ok('首次查询：source:live · dataFrom 完整 · 结果落盘');

  assert.equal(state.lastRoomQuery.pageXnxq, '2026-20271', '学期代码');
  assert.equal(state.lastRoomQuery.pageZc1, '14', '起始周');
  assert.equal(state.lastRoomQuery.pageZc2, '14', '结束周');
  assert.equal(state.lastRoomQuery.pageLhdm, '01', '教学楼代码');
  assert.equal(state.lastRoomQuery.pageXiaoqu, '', '校区留空');
  assert.equal(state.lastRoomQuery.pageCddm, '', '场地留空');
  ok('查询参数与教务页面一致（pageXnxq / pageZc1 / pageZc2 / pageLhdm）');

  /* ---------------- 2. TTL 内命中：source:cache + 日期 + 不发请求 ---------------- */
  clock = T0 + 1000;
  const beforeCached = roomRequests();
  const cached = await call(singleQuery);
  assert.equal(cached.source, 'cache', 'TTL 内再次查询应来自缓存');
  assert.equal(cached.cached, true);
  assert.equal(cached.stale, false, '会话仍有效 + TTL 内 → 不算过期');
  assert.equal(cached.sessionExpired, false);
  assert.equal(cached.fetchedAt, single.fetchedAt, '缓存命中时 fetchedAt 仍是首次抓取时间');
  assert.equal(cached.checkedAt, single.checkedAt);
  assert.deepEqual(cached.dataFrom, single.dataFrom);
  assert.equal(cached.ageSeconds, 1);
  assert.equal(cached.notice, '数据来自 2026-12-01 05:12 的缓存（会话仍有效，未重新请求教务；需要最新结果请传 force:true）');
  assert.deepEqual(cached.rooms, single.rooms, '缓存结果一致');
  assert.equal(roomRequests(), beforeCached, '缓存命中不应再请求教务');
  assert.equal(cached.jar, undefined, '缓存结果不回传旧 Cookie，避免覆盖更新的会话');
  ok('TTL 内命中缓存：source:cache · stale:false · notice 带抓取日期 · 不发请求');

  cached.rooms[0].name = '被调用方改坏';
  const again = await call(singleQuery);
  assert.equal(again.rooms[0].name, '正心楼-正心102', '缓存返回副本，不被调用方污染');
  ok('缓存返回副本');

  /* ---------------- 3. 重启进程后仍从磁盘命中 ---------------- */
  clearEmptyRoomsCache();
  clock = T0 + 2000;
  const afterRestart = await call(singleQuery);
  assert.equal(afterRestart.source, 'cache', '清掉内存后应由落盘缓存应答');
  assert.equal(afterRestart.cached, true);
  assert.equal(afterRestart.fetchedAt, single.fetchedAt);
  assert.equal(roomRequests(), beforeCached, '落盘缓存命中同样不发请求');
  ok('重启（清空进程内缓存）后仍命中落盘缓存 · 不发请求');

  /* ---------------- 4. TTL 过期后重新回源 ---------------- */
  clock = Date.parse(afterRestart.fetchedAt) + 61_000;
  const refreshed = await call(singleQuery);
  assert.equal(refreshed.source, 'live', '超过 60 秒 TTL 应重新请求');
  assert.equal(refreshed.fetchedAt, new Date(clock).toISOString());
  assert.equal(roomRequests(), beforeCached + 1, 'TTL 过期后重新请求 queryKjs');
  ok('TTL 过期后回源：source:live 且 fetchedAt 刷新');

  /* ---------------- 5. force 会话有效：回源并刷新缓存 ---------------- */
  clock += 1000;
  const forced = await call(singleQuery, { force: true });
  assert.equal(forced.source, 'live', 'force 必须真实请求');
  assert.deepEqual(forced.rooms, single.rooms, 'force 结果与首次一致');
  assert.equal(forced.fetchedAt, new Date(clock).toISOString(), 'force 成功刷新抓取时间');
  assert.equal(roomRequests(), beforeCached + 2, 'force:true 应重新请求 queryKjs');
  const forcedDisk = await cachedFile();
  assert.equal(forcedDisk.entries[0].fetchedAt, forced.fetchedAt, 'force 结果写回落盘缓存');
  ok('force 回源成功：source:live · 落盘缓存时间刷新');

  /* ---------------- 6. 会话过期 + force：回落缓存并标 sessionExpired ---------------- */
  state.mode = 'expired';
  clock += 1000;
  const beforeFallback = roomRequests();
  const fallback = await call(singleQuery, { force: true });
  assert.equal(fallback.ok, true, '有缓存时不能整体失败');
  assert.equal(fallback.source, 'cache', '回落缓存必须改回 source:cache');
  assert.equal(fallback.cached, true);
  assert.equal(fallback.stale, true, '会话过期 → 数据可能过期');
  assert.equal(fallback.sessionExpired, true, '本次是因为会话过期才回落');
  assert.equal(fallback.fetchedAt, forced.fetchedAt, '缓存时间保持首次 / 最近一次成功抓取时间');
  assert.deepEqual(fallback.dataFrom, forced.dataFrom);
  assert.match(fallback.notice, /^force 回源失败：教务会话已过期/);
  assert.ok(fallback.notice.includes('2026-12-01 05:13'), `notice 要带抓取日期：${fallback.notice}`);
  assert.equal(roomRequests(), beforeFallback + 1, 'force 仍会尝试请求一次');
  ok('会话过期 + force：回落缓存 · stale:true · sessionExpired:true · notice 说明原因');

  /* ---------------- 7. 会话过期 + 缓存过期：仍然回落 ---------------- */
  clock += 61_000;
  const fallbackExpired = await call(singleQuery);
  assert.equal(fallbackExpired.source, 'cache');
  assert.equal(fallbackExpired.stale, true);
  assert.equal(fallbackExpired.sessionExpired, true);
  assert.equal(fallbackExpired.fetchedAt, forced.fetchedAt);
  ok('会话过期 + TTL 过期：仍回落缓存并标注来源日期');

  /* ---------------- 8. 会话过期 + 没有缓存：如实失败 ---------------- */
  await resetState();
  state.mode = 'expired';
  const noCache = await call(singleQuery);
  assert.equal(noCache.ok, false, '没有缓存时不能报成功');
  assert.equal(noCache.reason, 'session-expired');
  assert.equal(noCache.rooms, undefined, '不能用空列表冒充「没有空教室」');
  assert.ok(noCache.message.length > 8);
  assert.equal(await cachedFile(), null, '失败不会写缓存');
  ok('会话过期 + 该参数无缓存：ok:false / session-expired（不是空列表）');

  /* ---------------- 9. 网络不可用：回落缓存但 sessionExpired:false ---------------- */
  await resetState();
  const liveForNetwork = await call(singleQuery);
  clock += 61_000;
  const networkFallback = await call(singleQuery, { base: 'http://127.0.0.1:1', force: true });
  assert.equal(networkFallback.ok, true);
  assert.equal(networkFallback.source, 'cache');
  assert.equal(networkFallback.stale, true);
  assert.equal(networkFallback.sessionExpired, false, '断网回落不算会话过期');
  assert.equal(networkFallback.fetchedAt, liveForNetwork.fetchedAt);
  assert.ok(networkFallback.notice.includes('连不上教务'), `notice 应说明断网：${networkFallback.notice}`);
  ok('网络不可用：回落缓存 · stale:true · sessionExpired:false · notice 说明原因');

  /* ---------------- 10. HTTP / 解析失败不拿缓存掩盖 ---------------- */
  for (const [mode, reason] of [['parse', 'parse-error'], ['http-error', 'http-error']]) {
    await resetState();
    await call(singleQuery);
    state.mode = mode;
    clock += 61_000;
    const failed = await call(singleQuery, { force: true });
    assert.equal(failed.ok, false, `${mode} 应如实失败，不能用缓存掩盖`);
    assert.equal(failed.reason, reason);
    ok(`${mode} 不回落缓存 → ${reason}`);
  }

  /* ---------------- 11. 没有缓存 + 没有会话：no-cookie / 缓存回落 ---------------- */
  await resetState();
  const noCookie = await call(singleQuery, { cookies: [] });
  assert.equal(noCookie.ok, false);
  assert.equal(noCookie.reason, 'no-cookie');
  const noCookieLive = await call(singleQuery);
  const noCookieFresh = await call(singleQuery, { cookies: [] });
  assert.equal(noCookieFresh.ok, true, '没有会话但有缓存时应先应答缓存');
  assert.equal(noCookieFresh.source, 'cache');
  assert.equal(noCookieFresh.stale, true, '没有会话不能算「会话仍有效」');
  assert.equal(noCookieFresh.sessionExpired, false);
  assert.equal(noCookieFresh.fetchedAt, noCookieLive.fetchedAt);
  assert.ok(noCookieFresh.notice.includes('没有可用的教务会话'));
  clock += 61_000;
  const noCookieFallback = await call(singleQuery, { cookies: [], force: true });
  assert.equal(noCookieFallback.ok, true, '没有会话但有缓存时应先应答缓存');
  assert.equal(noCookieFallback.source, 'cache');
  assert.equal(noCookieFallback.stale, true);
  assert.equal(noCookieFallback.sessionExpired, false);
  assert.equal(noCookieFallback.fetchedAt, noCookieLive.fetchedAt);
  assert.ok(noCookieFallback.notice.includes('没有可用的教务会话'));
  ok('没有会话：无缓存 → no-cookie；有缓存 → 缓存回落并说明');

  /* ---------------- 12. 缓存损坏：当无缓存处理，下一次成功自愈 ---------------- */
  await resetState();
  await call(singleQuery);
  await writeFile(cacheFile, '{"entries": [ truncated', 'utf8');
  clearEmptyRoomsCache();
  state.mode = 'expired';
  const corrupt = await call(singleQuery);
  assert.equal(corrupt.ok, false, '损坏文件不能抛异常，也不能当缓存命中');
  assert.equal(corrupt.reason, 'session-expired');
  state.mode = 'ok';
  clock += 1000;
  const healed = await call(singleQuery);
  assert.equal(healed.ok, true, '损坏后成功查询应恢复');
  assert.equal(healed.source, 'live');
  const healedDisk = await cachedFile();
  assert.ok(healedDisk !== null, '自愈后缓存文件重新可读');
  assert.equal(healedDisk.entries.length, 1);
  ok('缓存损坏 → 当无缓存 · 不抛异常 · 下一次成功查询自愈');

  /* ---------------- 13. 条数上限：按 fetchedAt 保留最近 200 条 ---------------- */
  await resetState();
  await seedCache(Array.from({ length: CACHE_MAX_ENTRIES + 5 }, (_, i) => seedEntry(i)));
  const afterPrune = await call(singleQuery);
  assert.equal(afterPrune.source, 'live');
  const pruned = await cachedFile();
  assert.equal(pruned.entries.length, CACHE_MAX_ENTRIES, `落盘应只保留 ${CACHE_MAX_ENTRIES} 条`);
  const keys = new Set(pruned.entries.map((entry) => entry.key));
  for (let i = CACHE_MAX_ENTRIES - 1; i < CACHE_MAX_ENTRIES + 5; i += 1) {
    assert.equal(keys.has(`seed-${i}`), false, `最旧的 seed-${i} 应被淘汰`);
  }
  assert.equal(keys.has(`seed-${CACHE_MAX_ENTRIES - 2}`), true, '淘汰线之后的最新条目应保留');
  assert.ok(pruned.entries.some((entry) => entry.key !== ''), '新查询结果应在文件里');
  ok(`条数上限：${CACHE_MAX_ENTRIES + 5} 条 → 保留最近 ${CACHE_MAX_ENTRIES} 条（按 fetchedAt）`);

  /* ---------------- 14. 按学期清理：换学期后旧学期条目被清掉 ---------------- */
  await resetState();
  await seedCache([
    seedEntry(0, { termCode: '2025-20261' }),
    seedEntry(1, { termCode: '2025-20261' }),
    seedEntry(2, { termCode: term.code }),
  ]);
  await call(singleQuery);
  const termPruned = await cachedFile();
  assert.ok(termPruned.entries.length >= 1);
  assert.ok(termPruned.entries.every((entry) => entry.termCode === term.code),
    '换学期查询后只应保留当前学期缓存');
  ok('按学期清理：旧学期条目在新学期查询后移除');

  /* ---------------- 15. 部分失败结果不缓存 ---------------- */
  await resetState();
  state.roomsFail.add('02');
  const partial = await call(allQuery);
  assert.equal(partial.ok, true, '单栋失败不应整体失败');
  assert.equal(partial.source, 'live');
  assert.equal(partial.count, 1, '成功的正心楼照常返回');
  assert.deepEqual(partial.rooms.map((room) => room.name), ['正心楼-正心102']);
  assert.equal(partial.failedBuildings.length, 1);
  assert.equal(partial.failedBuildings[0].building, '致知楼');
  assert.ok(partial.warnings.some((warning) => warning.includes('致知楼')), 'warnings 要点名失败的楼');
  assert.equal((await cachedFile())?.entries.length ?? 0, 0, '部分失败结果不落盘');
  const requestsAfterPartial = roomRequests();
  const retryPartial = await call(allQuery);
  assert.equal(retryPartial.source, 'live', '部分失败结果不缓存，下一次查询必须重试');
  assert.equal(roomRequests(), requestsAfterPartial + 2, '重试会重新请求全部教学楼');
  state.roomsFail.clear();
  const recovered = await call(allQuery);
  assert.equal(recovered.ok, true, recovered.message);
  assert.equal(recovered.count, 2, '失败的楼恢复后补齐结果');
  assert.equal(recovered.failedBuildings, undefined, '全部成功时没有 failedBuildings');
  assert.equal(recovered.source, 'live');
  assert.ok((await cachedFile())?.entries.length === 1, '完整结果已进缓存');

  state.roomsFail.add('02');
  const partialAfterCache = await call(allQuery, { force: true });
  assert.equal(partialAfterCache.ok, true);
  assert.equal(partialAfterCache.source, 'live');
  assert.equal((await cachedFile())?.entries.length, 0, '部分失败应清掉旧缓存');
  const afterInvalidate = await call(allQuery);
  assert.equal(afterInvalidate.source, 'live', '旧缓存已清，下一次必须重试失败的楼');
  ok('部分失败：成功的楼返回 · 失败楼进 warnings / failedBuildings · 不缓存 · 清旧缓存 · 下次重试');

  /* ---------------- 16. 全部教学楼失败 ---------------- */
  await resetState();
  state.roomsFail.add('01');
  state.roomsFail.add('02');
  const allFailed = await call(allQuery);
  assert.equal(allFailed.ok, false, '全部失败才整体失败');
  assert.equal(allFailed.reason, 'http-error');
  assert.equal(allFailed.failedBuildings.length, 2, '每栋失败原因都带回来');
  ok('全部教学楼失败 → ok:false + failedBuildings');

  /* ---------------- 17. 失败原因不混成「没有空教室」 ---------------- */
  for (const [mode, reason] of [['expired', 'session-expired'], ['login', 'session-expired'], ['parse', 'parse-error'], ['http-error', 'http-error']]) {
    await resetState();
    state.mode = mode;
    const result = await call(singleQuery);
    assert.equal(result.ok, false, `${mode} 应失败`);
    assert.equal(result.reason, reason, `${mode} 的 reason 不对：${result.reason}`);
    assert.ok(typeof result.message === 'string' && result.message.length > 8, `${mode} 要有可读提示`);
    ok(`${mode} → ${reason}`);
  }

  /* ---------------- 18. 全部教学楼 TTL / 并发 / 顺序 ---------------- */
  await resetState();
  state.buildings = ALL_BUILDINGS.slice();
  state.delayMs = 100;
  const startedAt = Date.now();
  const concurrent = await call(allQuery);
  const elapsed = Date.now() - startedAt;
  assert.equal(concurrent.ok, true, concurrent.message);
  assert.equal(concurrent.count, 8, '8 栋楼各 1 间空着');
  assert.equal(concurrent.source, 'live');
  assert.equal(roomRequests(), 8, '8 栋楼各请求一次');
  assert.ok(state.maxInFlight <= BUILDING_CONCURRENCY,
    `同时请求数不能超过 ${BUILDING_CONCURRENCY}，实际 ${state.maxInFlight}`);
  assert.ok(state.maxInFlight > 1, '应当并发查楼，而不是逐栋串行');
  const serialMs = 8 * state.delayMs;
  assert.ok(elapsed < serialMs * 0.75,
    `并发应明显快于串行：串行至少 ${serialMs}ms，实际 ${elapsed}ms（上限 ${BUILDING_CONCURRENCY}）`);
  const allDisk = await cachedFile();
  assert.equal(allDisk.entries[0].ttl, 10 * 60 * 1000, '全部教学楼 TTL 10 分钟');
  ok(`并发查楼：8 栋 / 上限 ${BUILDING_CONCURRENCY} / ${elapsed}ms / 同时最多 ${state.maxInFlight} 个请求`);

  const orderRuns = [];
  for (let round = 0; round < 3; round += 1) {
    clearEmptyRoomsCache();
    clock += 1000;
    const run = await call(allQuery, { force: true });
    assert.equal(run.ok, true, run.message);
    assert.equal(run.source, 'live');
    orderRuns.push(run.rooms.map((room) => room.name));
  }
  assert.equal(orderRuns[0].length, 8);
  assert.deepEqual(orderRuns[1], orderRuns[0], '第 2 次 rooms 顺序应与第 1 次一致');
  assert.deepEqual(orderRuns[2], orderRuns[0], '第 3 次 rooms 顺序应与第 1 次一致');
  ok('并发查楼连续 3 次：rooms 顺序稳定');
} finally {
  await new Promise((resolve) => server.close(resolve));
  await rm(cacheRoot, { recursive: true, force: true });
}

console.log(`\n✓ 空闲教室端到端自检：${pass} 项通过`);
