/**
 * 空闲教室端到端自检：本地假教务 + 真实 lib/empty-rooms.js。
 *
 * 不连外网，验证：
 *   1. 教学楼列表与空教室表的请求路径/表单参数与真实页面一致；
 *   2. 按日期换算的星期、节次真的筛掉了有课的教室；
 *   3. 教学楼过滤、全部教学楼合并、结果缓存；
 *   4. 会话失效 / 登录页 / 页面认不出 / HTTP 错误各有不同 reason，
 *      不会被静默报成「没有空教室」。
 */

import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import {
  fetchEmptyRooms, validateEmptyRoomQuery, clearEmptyRoomsCache,
} from '../lib/empty-rooms.js';

const term = { code: '2026-20271', startDate: '2026-08-31', totalWeeks: 20, campus: 'benbu' };
const cookies = [{ name: 'JSESSIONID', value: 'fixture-not-a-real-cookie', domain: '127.0.0.1', path: '/' }];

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

const state = { mode: 'ok', lastRoomQuery: null, paths: [] };
const server = createServer(async (req, res) => {
  const url = new URL(req.url ?? '/', 'http://local');
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  const body = Buffer.concat(chunks).toString('utf8');
  state.paths.push(url.pathname);
  res.setHeader('content-type', 'text/html; charset=utf-8');

  if (state.mode === 'http-error') {
    res.statusCode = 500;
    res.end('upstream failure');
    return;
  }

  if (url.pathname === '/kjscx/queryJxlListBySjid') {
    const area = new URLSearchParams(body).get('id');
    res.setHeader('content-type', 'application/json; charset=utf-8');
    res.end(JSON.stringify(area === '1'
      ? [{ DM: '01', MC: '正心楼' }, { DM: '02', MC: '致知楼' }]
      : []));
    return;
  }

  if (url.pathname === '/kjscx/queryKjs') {
    const params = new URLSearchParams(body);
    state.lastRoomQuery = Object.fromEntries(params);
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
    res.end(params.get('pageLhdm') === '01' ? buildingOne : buildingTwo);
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

let pass = 0;
function ok(label) {
  pass += 1;
  console.log(`  ✓ ${label}`);
}

try {
  /* ---------------- 1. 指定教学楼 ---------------- */
  clearEmptyRoomsCache();
  state.mode = 'ok';
  const single = await fetchEmptyRooms({ cookies, query: queryFor({ building: '正心楼' }), base });
  assert.equal(single.ok, true, single.message);
  assert.equal(single.source, 'jwts');
  assert.equal(single.date, '2026-12-01');
  assert.equal(single.beginSection, 5);
  assert.equal(single.endSection, 6);
  assert.equal(single.timeRange, '13:45-15:30');
  assert.equal(single.count, 1, '正心楼周二 5-6 只有正心102 空着');
  assert.deepEqual(single.rooms, [{ name: '正心楼-正心102', building: '正心楼', room: '正心102', capacity: null }]);
  ok('指定教学楼：按星期/节次筛出空教室，容量缺失如实为 null');

  assert.equal(state.lastRoomQuery.pageXnxq, '2026-20271', '学期代码');
  assert.equal(state.lastRoomQuery.pageZc1, '14', '起始周');
  assert.equal(state.lastRoomQuery.pageZc2, '14', '结束周');
  assert.equal(state.lastRoomQuery.pageLhdm, '01', '教学楼代码');
  assert.equal(state.lastRoomQuery.pageXiaoqu, '', '校区留空');
  assert.equal(state.lastRoomQuery.pageCddm, '', '场地留空');
  ok('查询参数与教务页面一致（pageXnxq / pageZc1 / pageZc2 / pageLhdm）');

  /* ---------------- 2. 全部教学楼 ---------------- */
  const all = await fetchEmptyRooms({ cookies, query: queryFor(), base });
  assert.equal(all.ok, true, all.message);
  assert.equal(all.count, 2, '两个教学楼各 1 间空着');
  assert.deepEqual(all.rooms.map((room) => room.name), ['正心楼-正心102', '致知楼-致知201']);
  ok('不指定教学楼：合并两个片区的教学楼');

  /* ---------------- 3. 缓存与克隆 ---------------- */
  const cached = await fetchEmptyRooms({ cookies, query: queryFor({ building: '正心楼' }), base });
  assert.equal(cached.rooms[0].name, '正心楼-正心102', '缓存命中');
  assert.equal(cached.jar, undefined, '缓存结果不再回传旧 Cookie，避免覆盖更新的会话');
  cached.rooms[0].name = '被调用方改坏';
  const again = await fetchEmptyRooms({ cookies, query: queryFor({ building: '正心楼' }), base });
  assert.equal(again.rooms[0].name, '正心楼-正心102', '缓存返回副本，不被调用方污染');
  ok('60 秒进程内缓存 · 返回副本 · 不缓存 Cookie');

  /* ---------------- 4. 找不到教学楼 ---------------- */
  const missing = await fetchEmptyRooms({ cookies, query: queryFor({ building: '不存在的楼' }), base });
  assert.equal(missing.ok, false);
  assert.equal(missing.reason, 'unknown-building');
  assert.ok(missing.message.includes('不存在的楼'));
  assert.deepEqual(missing.buildings, ['正心楼', '致知楼'], '要把可选教学楼带回去，便于模型纠正');
  ok('找不到教学楼 → unknown-building + 可选列表');

  /* ---------------- 5. 失败原因不混成「没有空教室」 ---------------- */
  const cases = [
    ['expired', 'session-expired'],
    ['login', 'session-expired'],
    ['parse', 'parse-error'],
    ['http-error', 'http-error'],
  ];
  for (const [mode, reason] of cases) {
    clearEmptyRoomsCache();
    state.mode = mode;
    const result = await fetchEmptyRooms({ cookies, query: queryFor({ building: '正心楼' }), base });
    assert.equal(result.ok, false, `${mode} 应失败`);
    assert.equal(result.reason, reason, `${mode} 的 reason 不对：${result.reason}`);
    assert.ok(typeof result.message === 'string' && result.message.length > 8, `${mode} 要有可读提示`);
    ok(`${mode} → ${reason}`);
  }

  /* ---------------- 6. 没有会话 ---------------- */
  clearEmptyRoomsCache();
  state.mode = 'ok';
  const noCookie = await fetchEmptyRooms({ cookies: [], query: queryFor({ building: '正心楼' }), base });
  assert.equal(noCookie.ok, false);
  assert.equal(noCookie.reason, 'no-cookie');
  ok('没有会话 → no-cookie（不是空列表）');
} finally {
  await new Promise((resolve) => server.close(resolve));
}

console.log(`\n✓ 空闲教室端到端自检：${pass} 项通过`);
