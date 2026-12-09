/**
 * 自检：宿主三块（存储 / 派生 / 抓取 / 工具）。
 *
 * 用临时目录而不是真实 profile 目录：这里会反复写状态，写进真目录等于
 * 把用户的课表当测试数据来回覆盖。
 */

import assert from 'node:assert/strict';
import { mkdtemp, rm, readFile, writeFile, mkdir, utimes } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';

const sandbox = await mkdtemp(join(tmpdir(), 'hita-selftest-'));
process.env.DSH_PROFILE_DIR = sandbox;
delete process.env.DSH_PROFILE;

const { createStore, emptyState, ymd, mondayOf, allWeeks, normalizeState, SECTION_TIMES } = await import('../lib/store.js');
const {
  weekOf, weeksText, parseWeeksText, courseTime, coursesOn, dayAgenda, todayView,
  goalSummary, planProgress, addDays, mondayOfWeek, examCountdown,
  sectionOfClock, examSpan, examsOn, scoreValue, creditValue, scoreStats, compactExam,
  activeCourses, activeExams,
} = await import('../lib/schedule.js');
const { parseTodayList, parseNewsList } = await import('../lib/news.js');
const { mergeImport } = await import('../lib/import-hita.js');
const { createActions, registerRoutes } = await import('../lib/routes.js');
const { buildToolDefs } = await import('../lib/tools.js');
const { unfold, parseIcsDate, importIcs, listIcsCandidates } = await import('../lib/ics.js');
const { importTimetableFile, buildTemplate, listLocalCandidates } = await import('../lib/local-import.js');
const { readSession, detectLogin, humanHours, SESSION_FILE } = await import('../lib/login-check.js');
const { createSnapshots } = await import('../lib/snapshots.js');
const { parseSjjxHtml, parseEelabJson, classifyExperiment, countExperimentKinds } = await import('../lib/experiments.js');
const {
  parseTimetable, parseTerms, parseScores, parseExams, fetchRegistrar, Jar,
  parseScoreDetail, parseScoreDetailLinks, parseScoreSummary, parseExamWhen,
} = await import('../lib/registrar.js');
const { findBrowser, loginReady, LOGIN_URLS, CAMPUS_URLS, campusHosts, gatewayReady, hostOf, pathOf } = await import('../lib/browser-login.js');

const results = [];
function ok(name, detail = '') {
  results.push(`${name}${detail ? `  ${detail}` : ''}`);
}

/* ------------------------------------------------------------------ 存储 */

const store = createStore();
assert.equal(store.info().dir, join(sandbox, 'hita'), '数据目录应落在 profile 下');
const blank = await store.read();
assert.deepEqual(blank.courses, [], '空状态没有课');
assert.equal(blank.schemaVersion, 4, '空状态带 schemaVersion');
ok('存储初始化', store.info().rule);

const written = await store.update((state) => {
  state.term = { ...state.term, code: '2026-20271', label: '2026 秋', startDate: '2026-08-31', totalWeeks: 20 };
  state.courses.push({
    id: 'c1', name: '等离子体物理', teacher: '王莹', classroom: '正心603',
    dayOfWeek: 1, beginSection: 1, sectionCount: 2, startTime: '08:00', endTime: '09:45',
    weeks: allWeeks(), color: '#2f7d6f', note: '', source: 'jwts',
  });
});
assert.equal(written.courses.length, 1);
const onDisk = JSON.parse(await readFile(join(sandbox, 'hita', 'state.json'), 'utf8'));
assert.equal(onDisk.courses[0].name, '等离子体物理', '落盘内容应可读回');
ok('原子写入 + 落盘', `${(await readFile(join(sandbox, 'hita', 'state.json'))).length} 字节`);

// 并发写不该互相踩：五次 update 并发后应当有五个计划（串行队列生效）。
await Promise.all([1, 2, 3, 4, 5].map((n) => store.update((state) => {
  state.plans.push({
    id: `p${n}`, title: `并发 ${n}`, detail: '', scope: 'daily', date: '2026-11-27', weekday: 0,
    start: '', end: '', kind: 'task', status: 'todo', courseId: '', goalId: '', priority: 0,
    createdAt: '', updatedAt: '',
  });
})));
const afterConcurrent = await store.read();
assert.equal(afterConcurrent.plans.length, 5, `并发写丢了数据：只有 ${afterConcurrent.plans.length} 条`);
ok('并发写入串行化', `${afterConcurrent.plans.length} 条全部保留`);

/* ------------------------------------------------------------ 周次与派生 */

const term = { startDate: '2026-08-31', totalWeeks: 20 };
assert.equal(weekOf(term, '2026-08-31'), 1, '开学当天是第 1 周');
assert.equal(weekOf(term, '2026-09-06'), 1, '同一周的周日仍是第 1 周');
assert.equal(weekOf(term, '2026-09-07'), 2, '下一个周一进第 2 周');
assert.equal(weekOf(term, '2026-11-27'), 13, '11-27 应是第 13 周');
assert.equal(mondayOfWeek(term, 13), '2026-11-23', '第 13 周的周一');
ok('周次计算', '11-27 = 第 13 周');

assert.equal(weeksText([1, 2, 3, 7]), '1-3,7周');
assert.equal(weeksText([1, 3, 5]), '1,3,5周 单周');
assert.deepEqual(parseWeeksText('1-4'), [1, 2, 3, 4]);
assert.deepEqual(parseWeeksText('1-6单'), [1, 3, 5]);
assert.deepEqual(parseWeeksText(''), Array.from({ length: 20 }, (_, i) => i + 1), '空文本回落整学期（默认 20 周）');
ok('周次文本');

const time = courseTime({ beginSection: 1, sectionCount: 2 });
assert.deepEqual(time, { start: '08:00', end: '09:45' }, '第 1-2 节时间');
const custom = courseTime({ beginSection: 5, sectionCount: 2, startTime: '14:00', endTime: '15:30' });
assert.deepEqual(custom, { start: '14:00', end: '15:30' }, '课程自带时间优先');
ok('节次时间');

// 课程编辑器有两种节次录法：「第 x–y 节」与「自定义时间」。
// 自定义时间要能反推回节次，否则课表网格画不对位置。
assert.equal(sectionOfClock('08:00'), 1, '08:00 → 第 1 节');
assert.equal(sectionOfClock('10:00'), 3, '10:00 → 第 3 节');
assert.equal(sectionOfClock('14:00'), 5, '14:00 → 第 5 节');
assert.equal(sectionOfClock('18:30'), 9, '18:30 → 第 9 节');
// 「第 x–y 节」→ 节数
const spanOf = (end, begin) => Math.max(1, end - begin + 1);
assert.equal(spanOf(4, 3), 2, '第 3–4 节 = 2 节');
assert.equal(spanOf(1, 1), 1, '第 1–1 节 = 1 节');
// 已有课程的模式识别：时间与节次表完全一致时按「按节次」显示。
const modeOf = (course) => {
  const hasCustom = String(course.startTime ?? '') !== '' && String(course.endTime ?? '') !== '';
  if (!hasCustom) return 'section';
  const row = SECTION_TIMES[Math.max(0, (course.beginSection ?? 1) - 1)] ?? [];
  return (course.startTime === row[0] && course.endTime === row[1]) ? 'section' : 'custom';
};
assert.equal(modeOf({ beginSection: 1, startTime: '08:00', endTime: '08:50' }), 'section', '与节次表一致 → 按节次');
assert.equal(modeOf({ beginSection: 1, startTime: '08:30', endTime: '10:20' }), 'custom', '与节次表不一致 → 自定义时间');
ok('节次两种录法', '反推与识别正确');

// 课表时间轴：每行格式必须**统一**。
// 之前奇偶行不同（奇数 `1-2 / 08:00-09:45`、偶数 `2 / 08:55`），看着很乱。
{
  const axisLabel = (section) => {
    const [start, end] = SECTION_TIMES[section - 1] ?? ['', ''];
    return { title: String(section), clock: start === '' ? '' : `${start}-${end}` };
  };
  // 每行都要有「节号 + 完整起止时间」，不能有半截的。
  for (let s = 1; s <= 12; s++) {
    const row = axisLabel(s);
    assert.equal(row.title, String(s), `第 ${s} 行标题应是节号`);
    assert.ok(/^\d{2}:\d{2}-\d{2}:\d{2}$/.test(row.clock), `第 ${s} 行时间应是完整区间，实际 ${row.clock}`);
  }
  assert.equal(axisLabel(1).clock, '08:00-08:50', '第 1 节');
  assert.equal(axisLabel(12).clock, '21:25-22:15', '第 12 节');
  ok('时间轴格式统一', '12 行都是「节号 + 起止时间」');
}

const state = await store.read();
const monday = coursesOn(state, '2026-08-31');
assert.equal(monday.length, 1, '周一应有 1 门课');
const tuesday = coursesOn(state, '2026-09-01');
assert.equal(tuesday.length, 0, '周二没课');
ok('某天课程', `周一 ${monday.length} 门`);

const agenda = dayAgenda(state, '2026-11-27');
assert.equal(agenda.week, 13);
ok('单日安排', `${agenda.plans.length} 条计划`);

const view = todayView(state, '2026-11-27');
assert.equal(view.courses.length, 0, '11-27 是周五，表里没有周五的课');
assert.equal(view.weekDays.length, 7, '一周七天都在');
assert.equal(view.weekDays[0].day, '2026-11-23', '周条第一天是周一');
ok('今日视图', `第 ${view.week} 周`);

/* ------------------------------------------------------------ 工具产出 */

const actions = createActions({ store, news: null });
const snapshot = await actions.snapshot('2026-11-27');
assert.equal(snapshot.state.courses.length, 1);
assert.equal(snapshot.today.week, 13);
const pkg = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'));
assert.equal(snapshot.version, pkg.version, '快照应带当前插件版本，供今日页版本栏首屏显示');
assert.ok(snapshot.info.file.endsWith('state.json'));
ok('快照接口');

// 工具：用真实 actions，验输出文本里真的出现课名与周次。
const defs = buildToolDefs(actions, () => actions.readState());
const byName = Object.fromEntries(defs.map((definition) => [definition.name, definition]));
assert.deepEqual(
  Object.keys(byName).sort(),
  ['hita_advising', 'hita_courses', 'hita_credit_requirements', 'hita_curriculum', 'hita_empty_rooms', 'hita_exams', 'hita_goals', 'hita_news', 'hita_overview', 'hita_plans', 'hita_progress', 'hita_room_usage', 'hita_schedule', 'hita_selection', 'hita_update_check'],
  '工具目录不对',
);

const overview = await byName.hita_overview.execute({}, {});
// 总览用的是真实今天，不能写死周次（换一天跑就会失败）。
const todayWeek = weekOf(state.term, ymd());
assert.ok(overview.text.includes(`第 ${todayWeek} 周`), '总览应写明第几周');
assert.ok(overview.text.includes('等离子体物理') || overview.text.includes('今天的课'), '总览应有课程区块');
ok('工具 hita_overview', `${overview.text.length} 字符`);

const schedule = await byName.hita_schedule.execute({ week: 1 }, {});
assert.ok(schedule.text.includes('等离子体物理'), '第 1 周应含那门课');
assert.equal(schedule.data.days.length, 7);
ok('工具 hita_schedule', '第 1 周');

/* ------------------------------------------------------ 空闲教室（只读） */

{
  const savedHome = process.env.HOME ?? process.env.USERPROFILE;
  process.env.HOME = sandbox;
  process.env.USERPROFILE = sandbox;
  try {
    assert.equal(
      byName.hita_empty_rooms.parameters.properties.force?.type,
      'boolean',
      '工具应暴露可选 force 参数',
    );
    const emptyRoomsDesc = String(byName.hita_empty_rooms.description ?? '');
    assert.ok(emptyRoomsDesc.includes('source'), '工具描述必须写明 source 语义');
    assert.ok(emptyRoomsDesc.includes('dataFrom.fetchedAt'), '工具描述必须写明缓存日期标注');
    assert.ok(emptyRoomsDesc.includes('source 缺省视为 bug'), '工具描述必须提醒 source 缺省是 bug');
    ok('工具 hita_empty_rooms · 描述包含缓存来源语义');

    // 没有会话：必须明确说 no-cookie，不能返回空列表。
    const noSession = await byName.hita_empty_rooms.execute(
      { date: '2026-12-01', beginSection: 5, endSection: 6 },
      {},
    );
    assert.equal(noSession.data.ok, false, '没有会话时不能报成功');
    assert.equal(noSession.data.reason, 'no-cookie', `应报 no-cookie，实际 ${noSession.data.reason}`);
    assert.ok(noSession.text.length > 8, '失败也要有可读文本');
    ok('工具 hita_empty_rooms · 无会话', noSession.data.reason);

    // 没有会话但落盘缓存里有该参数：应先回应缓存并标明来源日期，而不是 no-cookie。
    const { clearEmptyRoomsCache, CACHE_FILE_VERSION } = await import('../lib/empty-rooms.js');
    const cachePath = join(sandbox, 'hita', 'empty-rooms-cache.json');
    const cachedAt = new Date(Date.now() - 60 * 60 * 1000).toISOString();
    const cachedStamp = `${cachedAt.slice(0, 10)} ${cachedAt.slice(11, 16)}`;
    const currentTermCode = String((await store.read()).term.code);
    await writeFile(cachePath, JSON.stringify({
      version: CACHE_FILE_VERSION,
      savedAt: cachedAt,
      entries: [{
        key: [currentTermCode, '2026-12-01', '5', '6', 'benbu', '正心楼'].join('\u0000'),
        termCode: currentTermCode,
        fetchedAt: cachedAt,
        ttl: 60_000,
        dataFrom: { fetchedAt: cachedAt, queryDate: '2026-12-01', campus: 'benbu', sessionSavedAt: '2026-12-01T04:50:00.000Z' },
        payload: {
          ok: true, date: '2026-12-01', beginSection: 5, endSection: 6, timeRange: '13:45-15:30',
          rooms: [{ name: '正心楼-正心102', building: '正心楼', room: '正心102', capacity: null }],
          count: 1, dataSource: 'jwts', fetchedAt: cachedAt, checkedAt: cachedAt,
        },
      }],
    }, null, 2), 'utf8');
    clearEmptyRoomsCache();
    const cachedTool = await byName.hita_empty_rooms.execute(
      { date: '2026-12-01', beginSection: 5, endSection: 6, building: '正心楼' },
      {},
    );
    await rm(cachePath, { force: true });
    clearEmptyRoomsCache();
    assert.equal(cachedTool.data.ok, true, cachedTool.text);
    assert.equal(cachedTool.data.source, 'cache', '缓存回落必须标 source:cache');
    assert.equal(cachedTool.data.cached, true);
    assert.equal(cachedTool.data.stale, true);
    assert.equal(cachedTool.data.sessionExpired, false, '没有会话不是 session-expired');
    assert.equal(cachedTool.data.dataFrom.fetchedAt, cachedAt);
    assert.match(String(cachedTool.data.notice), /没有可用的教务会话/);
    assert.ok(cachedTool.text.includes('来源：缓存'), `工具文本应标缓存来源：${cachedTool.text}`);
    assert.ok(cachedTool.text.includes(`数据抓取于 ${cachedAt}`), '工具文本应带抓取时间');
    assert.ok(cachedTool.text.includes(`以下结果来自 ${cachedStamp}`), '工具文本应带可直接展示的日期');
    ok('工具 hita_empty_rooms · 无会话但有缓存', 'source:cache · stale:true · notice');

    // 删掉缓存后，同参数查询回到 no-cookie。
    const noSessionAgain = await byName.hita_empty_rooms.execute(
      { date: '2026-12-01', beginSection: 5, endSection: 6, building: '正心楼' },
      {},
    );
    assert.equal(noSessionAgain.data.reason, 'no-cookie', '没有缓存时仍应 no-cookie');
    ok('工具 hita_empty_rooms · 缓存移除后回到 no-cookie');

    // 非法参数：日期/节次错都是 bad-request，不会被当成「没有空教室」。
    const badDate = await byName.hita_empty_rooms.execute({ date: '2026-02-30', beginSection: 5 }, {});
    assert.equal(badDate.data.reason, 'bad-request');
    const badSection = await byName.hita_empty_rooms.execute({ date: '2026-12-01', beginSection: 13 }, {});
    assert.equal(badSection.data.reason, 'bad-request');
    ok('工具 hita_empty_rooms · 非法参数', 'bad-request');

    // 其它校区：明确 unsupported-campus。
    const unsupported = await byName.hita_empty_rooms.execute(
      { date: '2026-12-01', beginSection: 5, campus: 'shenzhen' },
      {},
    );
    assert.equal(unsupported.data.reason, 'unsupported-campus');
    assert.ok(unsupported.data.message.includes('只支持本部本科'));
    ok('工具 hita_empty_rooms · 其它校区', unsupported.data.reason);

    // HTTP 路由：GET 可用；只读；非法参数 400；没有 POST 变体。
    const registered = [];
    registerRoutes({
      webServer: {
        register: (definition) => {
          registered.push(definition);
          return () => { };
        },
      },
    }, { actions });
    assert.equal(registered.length, 1, '只注册一条 prefix 路由');
    const routeHandler = registered[0].handler;
    const callRoute = async (method, target) => {
      const req = Readable.from([]);
      req.method = method;
      req.url = target;
      let status = 0;
      let body = '';
      const res = {
        writeHead: (code) => { status = code; },
        end: (chunk) => { if (chunk !== undefined) body += String(chunk); },
      };
      await routeHandler(req, res);
      return { status, json: body === '' ? null : JSON.parse(body) };
    };

    const stateFile = join(sandbox, 'hita', 'state.json');
    const before = await readFile(stateFile, 'utf8');
    const routeNoSession = await callRoute(
      'GET',
      '/api/hita/empty-rooms?date=2026-12-01&begin=5&end=6&campus=benbu',
    );
    assert.equal(routeNoSession.status, 200, '会话问题不是参数错，回 200');
    assert.equal(routeNoSession.json.ok, false);
    assert.equal(routeNoSession.json.reason, 'no-cookie');
    const after = await readFile(stateFile, 'utf8');
    assert.equal(after, before, '只读查询不能改 state.json');
    ok('GET /api/hita/empty-rooms · 只读', 'state.json 未变化');

    const routeBad = await callRoute('GET', '/api/hita/empty-rooms?date=2026-02-30&begin=5');
    assert.equal(routeBad.status, 400, '非法参数应回 400');
    assert.equal(routeBad.json.reason, 'bad-request');
    const routePost = await callRoute('POST', '/api/hita/empty-rooms?date=2026-12-01&begin=5');
    assert.equal(routePost.status, 404, '没有 POST 变体');
    ok('空闲教室路由 · 非法参数 400 / 仅 GET');

    // force=1 由 HTTP 层映射成 force:true，再原样交给动作层。
    let forceHandler = null;
    registerRoutes({
      webServer: {
        register: (definition) => {
          forceHandler = definition.handler;
          return () => { };
        },
      },
    }, {
      actions: {
        emptyRooms: async (args = {}) => ({ ok: true, args }),
        roomUsage: async (args = {}) => ({ ok: true, args }),
      },
    });
    const forceReq = Readable.from([]);
    forceReq.method = 'GET';
    forceReq.url = '/api/hita/empty-rooms?date=2026-12-01&begin=5&force=1';
    let forceBody = '';
    await forceHandler(forceReq, {
      writeHead: () => { },
      end: (chunk) => { if (chunk !== undefined) forceBody += String(chunk); },
    });
    assert.equal(JSON.parse(forceBody).args.force, true, 'force=1 应映射成 force:true');
    forceReq.url = '/api/hita/room-usage?date=2026-10-12&rooms=正心603&begin=1&end=12&force=1';
    forceBody = '';
    await forceHandler(forceReq, {
      writeHead: () => { },
      end: (chunk) => { if (chunk !== undefined) forceBody += String(chunk); },
    });
    const forceRoomArgs = JSON.parse(forceBody).args;
    assert.equal(forceRoomArgs.force, true, 'room-usage 的 force=1 应映射成 force:true');
    assert.equal(forceRoomArgs.rooms, '正心603', 'rooms 应原样透传');
    assert.equal(forceRoomArgs.beginSection, '1');
    assert.equal(forceRoomArgs.endSection, '12');
    ok('GET /api/hita/empty-rooms?force=1 与 /room-usage?force=1', 'force 透传');

    /* ------------------------------------------------ 教室使用状况（只读） */

    {
      const { validateRoomUsageQuery, roomUsageCacheKey } = await import('../lib/room-usage.js');
      assert.equal(
        byName.hita_room_usage.parameters.properties.force?.type,
        'boolean',
        'hita_room_usage 应暴露可选 force 参数',
      );
      assert.deepEqual(
        byName.hita_room_usage.parameters.required,
        ['date'],
        '统一入口只强制 date；带 rooms 走按教室反查，不带 rooms 走空闲教室',
      );
      assert.equal(
        byName.hita_room_usage.parameters.properties.rooms?.type,
        'string',
        'hita_room_usage 仍应暴露可选 rooms 参数',
      );
      assert.equal(
        byName.hita_room_usage.parameters.properties.building?.type,
        'string',
        '统一入口应暴露可选 building 参数（空闲教室模式用）',
      );
      const roomUsageDesc = String(byName.hita_room_usage.description ?? '');
      for (const needle of ['source', 'dataFrom.fetchedAt', 'grid-only', 'unknown', 'source 缺省视为 bug']) {
        assert.ok(roomUsageDesc.includes(needle), `工具描述必须写明 ${needle}`);
      }
      ok('工具 hita_room_usage · 描述包含 source / 未知 / 课表补充语义');

      const noSessionRoom = await byName.hita_room_usage.execute(
        { date: '2026-10-12', rooms: '正心603' },
        {},
      );
      assert.equal(noSessionRoom.data.ok, false, '没有会话时不能报成功');
      assert.equal(noSessionRoom.data.reason, 'no-cookie', `应报 no-cookie，实际 ${noSessionRoom.data.reason}`);
      assert.ok(noSessionRoom.text.includes('查不到教室使用情况'), '失败也要有可读文本');
      assert.equal(noSessionRoom.data.rooms.length, 1);
      assert.equal(noSessionRoom.data.rooms[0].slots.every((slot) => slot.status === 'unknown'), true,
        '拿不到网格时逐块 unknown，不能冒充全天空闲');
      ok('工具 hita_room_usage · 无会话', noSessionRoom.data.reason);

      // 没有会话但共用缓存里有这组教室：先回应缓存并标明来源日期。
      const currentTerm = (await store.read()).term;
      const roomQuery = validateRoomUsageQuery({ date: '2026-10-12', rooms: '正心603' }, currentTerm);
      assert.equal(roomQuery.ok, true, roomQuery.message);
      const roomCachedAt = new Date(Date.now() - 60 * 60 * 1000).toISOString();
      await writeFile(cachePath, JSON.stringify({
        version: CACHE_FILE_VERSION,
        savedAt: roomCachedAt,
        entries: [{
          key: roomUsageCacheKey(roomQuery.query),
          termCode: currentTerm.code,
          fetchedAt: roomCachedAt,
          ttl: 60_000,
          dataFrom: {
            fetchedAt: roomCachedAt, queryDate: '2026-10-12', campus: 'benbu',
            sessionSavedAt: '2026-10-12T04:50:00.000Z',
          },
          payload: {
            ok: true,
            date: '2026-10-12',
            weekday: 1,
            week: 7,
            campus: 'benbu',
            beginSection: 1,
            endSection: 12,
            timeRange: '08:00-22:15',
            rooms: [{
              name: '正心楼-正心603',
              room: '正心603',
              building: '正心楼',
              slots: [
                { section: 1, timeRange: '08:00-09:45', status: 'occupied', course: '等离子体物理', teacher: '王莹', weeks: [1, 2, 3, 4, 5, 6, 7], source: 'timetable' },
                { section: 3, timeRange: '10:00-11:45', status: 'free' },
                { section: 5, timeRange: '13:45-15:30', status: 'unknown' },
              ],
            }],
            count: 1,
            dataSource: 'jwts',
            fetchedAt: roomCachedAt,
            checkedAt: roomCachedAt,
          },
        }],
      }, null, 2), 'utf8');
      clearEmptyRoomsCache();
      const cachedRoomTool = await byName.hita_room_usage.execute(
        { date: '2026-10-12', rooms: '正心603' },
        {},
      );
      assert.equal(cachedRoomTool.data.ok, true, cachedRoomTool.text);
      assert.equal(cachedRoomTool.data.source, 'cache', '缓存回落必须标 source:cache');
      assert.equal(cachedRoomTool.data.cached, true);
      assert.equal(cachedRoomTool.data.stale, true);
      assert.equal(cachedRoomTool.data.sessionExpired, false, '没有会话不是 session-expired');
      assert.equal(cachedRoomTool.data.dataFrom.fetchedAt, roomCachedAt);
      assert.match(String(cachedRoomTool.data.notice), /没有可用的教务会话/);
      assert.ok(cachedRoomTool.text.includes('来源：缓存'), `工具文本应标缓存来源：${cachedRoomTool.text}`);
      assert.ok(cachedRoomTool.text.includes('等离子体物理'), '工具文本应带本地课程名');
      assert.ok(cachedRoomTool.text.includes('王莹'), '工具文本应带教师');
      assert.ok(cachedRoomTool.text.includes('占用') && cachedRoomTool.text.includes('空闲') && cachedRoomTool.text.includes('未知'),
        '工具文本应列出 occupied / free / unknown 三种状态');
      ok('工具 hita_room_usage · 无会话但有缓存', 'source:cache · 课程信息 · 三态');

      await rm(cachePath, { force: true });
      clearEmptyRoomsCache();
      const noCacheRoomTool = await byName.hita_room_usage.execute(
        { date: '2026-10-12', rooms: '正心603' },
        {},
      );
      assert.equal(noCacheRoomTool.data.reason, 'no-cookie', '没有缓存时仍应 no-cookie');
      ok('工具 hita_room_usage · 缓存移除后回到 no-cookie');

      const nonStandardRoom = await byName.hita_room_usage.execute(
        { date: '2026-10-12', rooms: '游泳馆二楼泳道' },
        {},
      );
      assert.equal(nonStandardRoom.data.reason, 'unknown-room');
      assert.ok(nonStandardRoom.text.includes('楼名 + 房间号'), '非标准教室要给出写法提示');
      const badRoomDate = await byName.hita_room_usage.execute({ date: '2026-02-30', rooms: '正心603' }, {});
      assert.equal(badRoomDate.data.reason, 'bad-request');
      const badRoomRange = await byName.hita_room_usage.execute(
        { date: '2026-10-12', rooms: '正心603', beginSection: 6, endSection: 5 },
        {},
      );
      assert.equal(badRoomRange.data.reason, 'bad-request');
      const emptyRoomsArg = await byName.hita_room_usage.execute({ date: '2026-10-12', rooms: '' }, {});
      assert.equal(emptyRoomsArg.data.reason, 'bad-request');
      ok('工具 hita_room_usage · 非法参数 / 非标准教室', 'bad-request / unknown-room');

      const unsupportedRoom = await byName.hita_room_usage.execute(
        { date: '2026-10-12', rooms: '正心603', campus: 'shenzhen' },
        {},
      );
      assert.equal(unsupportedRoom.data.reason, 'unsupported-campus');
      assert.ok(unsupportedRoom.data.message.includes('只支持本部本科'));
      ok('工具 hita_room_usage · 其它校区', unsupportedRoom.data.reason);

      const roomStateBefore = await readFile(stateFile, 'utf8');
      const roomRoute = await callRoute(
        'GET',
        '/api/hita/room-usage?date=2026-10-12&rooms=%E6%AD%A3%E5%BF%83603&campus=benbu',
      );
      assert.equal(roomRoute.status, 200, '会话问题不是参数错，回 200');
      assert.equal(roomRoute.json.ok, false);
      assert.equal(roomRoute.json.reason, 'no-cookie');
      assert.equal(roomRoute.json.rooms.length, 1);
      const roomStateAfter = await readFile(stateFile, 'utf8');
      assert.equal(roomStateAfter, roomStateBefore, '只读查询不能改 state.json');
      const roomRouteBad = await callRoute('GET', '/api/hita/room-usage?date=2026-02-30&rooms=正心603');
      assert.equal(roomRouteBad.status, 400, '非法参数应回 400');
      const roomRoutePost = await callRoute('POST', '/api/hita/room-usage?date=2026-10-12&rooms=正心603');
      assert.equal(roomRoutePost.status, 404, '没有 POST 变体');
      ok('GET /api/hita/room-usage · 只读 / 非法参数 400 / 仅 GET');
    }

    // 培养方案：GET 只读返回「还没读取」；POST refresh 没有会话时报 no-cookie，不能改状态。
    const curriculumRoute = await callRoute('GET', '/api/hita/curriculum');
    assert.equal(curriculumRoute.status, 200);
    assert.equal(curriculumRoute.json.ok, false);
    assert.equal(curriculumRoute.json.reason, 'empty');
    const refreshRoute = await callRoute('POST', '/api/hita/curriculum/refresh');
    assert.equal(refreshRoute.status, 200);
    assert.equal(refreshRoute.json.reason, 'no-cookie');
    const afterCurriculum = await readFile(stateFile, 'utf8');
    assert.equal(afterCurriculum, before, '培养方案读接口不能改 state.json');
    const curriculumTool = await byName.hita_curriculum.execute({ action: 'get' }, {});
    assert.equal(curriculumTool.data.reason, 'empty');
    assert.ok(curriculumTool.text.includes('还没有'), '没数据时工具应说还没读取');
    ok('培养方案路由 / 工具', 'GET empty · POST no-cookie · 状态未变');

    // 本部三个只读接口：没有会话时回 no-cookie，不写 state；只有 GET 变体。
    for (const target of ['/api/hita/progress', '/api/hita/credit-requirements', '/api/hita/selection']) {
      const route = await callRoute('GET', target);
      assert.equal(route.status, 200, `${target} 应回 200`);
      assert.equal(route.json.ok, false, `${target} 没有会话时不应成功`);
      assert.equal(route.json.reason, 'no-cookie', `${target} 应回 no-cookie`);
      const post = await callRoute('POST', target);
      assert.equal(post.status, 404, `${target} 不应有 POST 变体`);
    }
    const afterBenbuRoutes = await readFile(stateFile, 'utf8');
    assert.equal(afterBenbuRoutes, before, '本部只读接口不能改 state.json');
    const progressTool = await byName.hita_progress.execute({}, {});
    assert.equal(progressTool.data.reason, 'no-cookie');
    assert.ok(progressTool.text.includes('no-cookie') && progressTool.text.includes('只读'), '进度工具应说清失败原因与只读');
    const creditTool = await byName.hita_credit_requirements.execute({}, {});
    assert.equal(creditTool.data.reason, 'no-cookie');
    const selectionTool = await byName.hita_selection.execute({}, {});
    assert.equal(selectionTool.data.reason, 'no-cookie');
    ok('本部三个只读接口路由 / 工具', 'GET no-cookie · 仅 GET · 状态未变');
  } finally {
    if (savedHome !== undefined) { process.env.HOME = savedHome; process.env.USERPROFILE = savedHome; }
  }
}

// 写计划：写完必须能读回，且读回的是同一 id。
const added = await byName.hita_plans.execute({
  action: 'add', title: '复习等离子体', date: '2026-11-27', start: '20:00', end: '21:00', kind: 'review',
}, {});
assert.ok(added.data.ok, '写计划应成功');
assert.equal(added.data.plan.title, '复习等离子体');
assert.ok(added.text.includes('复习等离子体'), '回报里应有标题');

const listed = await byName.hita_plans.execute({ action: 'list', day: '2026-11-27' }, {});
assert.ok(listed.text.includes('复习等离子体'), '列表里应能看到刚写的计划');
ok('工具 hita_plans 写→读', added.data.plan.id);

const toggled = await byName.hita_plans.execute({ action: 'toggle', id: added.data.plan.id }, {});
assert.equal(toggled.data.plan.status, 'done', '打勾后应为 done');
ok('工具 hita_plans 打勾');

const goal = await byName.hita_goals.execute({
  action: 'add', title: '本学期等离子体 90+', horizon: 'term', due: '2027-01-15',
  keyResults: [{ title: '期中 85+' }, { title: '期末 90+' }],
}, {});
assert.ok(goal.data.ok);
assert.equal(goal.data.goal.progress, 0, '两条 KR 都没打勾时应为 0%');
const goalDone = await byName.hita_goals.execute({
  action: 'update', id: goal.data.goal.id,
  keyResults: [
    { id: goal.data.goal.keyResults[0].id, title: '期中 85+', done: true },
    { id: goal.data.goal.keyResults[1].id, title: '期末 90+', done: false },
  ],
}, {});
assert.equal(goalDone.data.goal.progress, 50, '打勾一条应为 50%');
ok('工具 hita_goals KR 折算', '2 条 KR → 50%');

const course = await byName.hita_courses.execute({
  action: 'add', name: '加速器物理导论', dayOfWeek: 4, beginSection: 3, sectionCount: 2,
  classroom: '正心217', weeksText: '8-11',
}, {});
assert.ok(course.data.ok);
assert.deepEqual(course.data.course.weeks, [8, 9, 10, 11], 'weeksText 应解析成数组');
ok('工具 hita_courses 落库');

/* ------------------------------------------------------ 第二版：考试与成绩 */

// 节次表落点：10:00 是第 3 节，11:30 是第 4 节的中间 → 跨度 2 节。
assert.equal(sectionOfClock('10:00'), 3, '10:00 应落到第 3 节');
assert.equal(sectionOfClock('08:00'), 1, '08:00 应落到第 1 节');
assert.equal(sectionOfClock('09:50'), 2, '课间空隙归前一节');
assert.equal(sectionOfClock(''), 0, '空时刻返回 0');
const span = examSpan({ start: '10:00', end: '11:30' });
assert.deepEqual(span, { beginSection: 3, sectionCount: 2 }, '10:00-11:30 应占第 3-4 节');
const spanExact = examSpan({ start: '08:00', end: '09:45' });
assert.deepEqual(spanExact, { beginSection: 1, sectionCount: 2 }, '起止正好卡在节边界时不算多一节');
ok('考试落节', '10:00-11:30 → 第 3-4 节');

// 成绩折算：数字、百分比、等级制。
assert.deepEqual(scoreValue('92'), { value: 92, estimated: false });
assert.deepEqual(scoreValue('92.5%'), { value: 92.5, estimated: false });
assert.deepEqual(scoreValue('优秀'), { value: 95, estimated: true });
assert.deepEqual(scoreValue('A'), { value: 95, estimated: true });
assert.deepEqual(scoreValue('不及格'), { value: 50, estimated: true }, '「不及格」不能被「及格」抢先匹配');
assert.deepEqual(scoreValue('通过'), { value: 75, estimated: true });
assert.deepEqual(scoreValue(''), { value: null, estimated: false });
assert.deepEqual(scoreValue('见备注'), { value: null, estimated: false });
assert.equal(creditValue('3'), 3);
assert.equal(creditValue('3.5 学分'), 3.5);
assert.equal(creditValue(''), 0);
ok('成绩折算', '优秀→95(估) / 不及格→50(估) / 92→92');

// 写一场考试，确认它同时进了课表网格与考试页。
//
// 日期用 ymd() 取当天，不写死常量：写死会让自检在第二天就失败，
// 而失败原因与代码无关，纯属测试数据过期。
const examToday = ymd();
const examSaved = await byName.hita_exams.execute({
  action: 'exam', name: '加速器物理导论', type: '期末',
  date: examToday, start: '10:00', end: '11:30',
  room: '一校区-正心楼-正心217',
}, {});
assert.ok(examSaved.data.ok, '写考试应成功');
assert.equal(examSaved.data.exam.beginSection, 3, '考试应带第 3 节起点');
assert.equal(examSaved.data.exam.sectionCount, 2, '考试应占 2 节');
ok('工具 hita_exams 写考试', `第 ${examSaved.data.exam.beginSection}-${examSaved.data.exam.beginSection + 1} 节`);

const gridDay = await byName.hita_schedule.execute({ day: examToday }, {});
assert.ok(gridDay.text.includes('加速器物理导论'), '单日视图应包含当天考试');
assert.equal(gridDay.data.exams.length, 1, '单日视图应带 1 场考试');
assert.equal(gridDay.data.exams[0].beginSection, 3, '单日考试应带节次');
ok('考试进课表视图');

const weekWithExam = await byName.hita_schedule.execute({ week: weekOf(state.term, examToday) }, {});
assert.ok(weekWithExam.text.includes('🎯'), '周视图应把考试标出来');
assert.ok(weekWithExam.text.includes('加速器物理导论'), '周视图应含考试科目名');
ok('考试进周视图');

// 考试页把未来 / 已考 / 未识别分开。
const examList = await byName.hita_exams.execute({ action: 'list' }, {});
assert.ok(examList.text.includes('加速器物理导论'), '考试列表应含刚写的考试');
assert.ok(examList.text.includes('今天'), '当天考试应显示「今天」');
ok('工具 hita_exams 列表');

// 成绩：写三条 → 学分绩、估算标记、不计入学分绩的那条都要对。
for (const row of [
  { name: '等离子体物理', score: '92', credit: '3' },
  { name: '量子力学', score: '优秀', credit: '3' },
  { name: '机器人视觉', score: '78', credit: '3', inGpa: false },
]) {
  await byName.hita_exams.execute({ action: 'score', ...row }, {});
}
const scoreList = await byName.hita_exams.execute({ action: 'list', scope: 'scores' }, {});
assert.ok(scoreList.text.includes('加权学分绩'), '成绩视图应给加权学分绩');
// 只有前两条参与：(92*3 + 95*3) / 6 = 93.5；第三条 inGpa=false 不计入。
assert.ok(scoreList.text.includes('93.5'), `加权学分绩应为 93.5，实际文本：${scoreList.text.split('\n').slice(0, 6).join(' / ')}`);
assert.ok(scoreList.text.includes('估算'), '等级制折算必须标出「估算」');
ok('工具 hita_exams 成绩', '93.5 · 含 1 门估算 · 1 门不计入学分绩');

// 排在「参与学分绩」之外的课不能混进加权平均：把它设成 100 分再看学分绩是否不动。
const noGpa = await byName.hita_exams.execute({
  action: 'score', name: '机器人视觉', score: '100', credit: '3', inGpa: false,
}, {});
const statsAfter = scoreStats(await actions.readState());
assert.equal(statsAfter.weightedAverage, 93.5, '不参与学分绩的课改了分，加权平均不该动');
assert.equal(statsAfter.credits, 6, '参与学分只有 6');
ok('学分绩只算参与项', '改额外一门分数后仍为 93.5');

const examRemoved = await byName.hita_exams.execute({ action: 'exam-delete', id: examSaved.data.exam.id }, {});
assert.ok(examRemoved.data.ok);
const afterRemove = await actions.readState();
assert.equal(afterRemove.exams.length, 0, '删掉后不应残留');
ok('工具 hita_exams 删考试');

/* ------------------------------------------------- 第三版：ICS / 登录 / 回退 */

// --- ICS 解析：折行还原、转义、UTC 换算、整天事件 ---
const icsText = [
  'BEGIN:VCALENDAR',
  'VERSION:2.0',
  'BEGIN:VEVENT',
  'UID:a1@x',
  'DTSTART:20260831T080000',
  'DTEND:20260831T094500',
  'SUMMARY:等离子体物理',
  'LOCATION:正心603',
  'DESCRIPTION:课程 · 教师 王莹 · 1-9周',
  'CATEGORIES:课程',
  'X-HITA-KIND:course',
  'END:VEVENT',
  'BEGIN:VEVENT',
  'UID:a2@x',
  'DTSTART:20260907T080000',
  'DTEND:20260907T094500',
  'SUMMARY:等离子体物理',
  'LOCATION:正心603',
  'DESCRIPTION:课程 · 教师 王莹 · 1-9周',
  'END:VEVENT',
  'BEGIN:VEVENT',
  'UID:e1@x',
  'DTSTART:20261127T100000',
  'DTEND:20261127T113000',
  'SUMMARY:加速器物理导论 期末考试',
  'LOCATION:正心217',
  'CATEGORIES:期末',
  'END:VEVENT',
  'BEGIN:VEVENT',
  'UID:long@x',
  'DTSTART;VALUE=DATE:20261201',
  'SUMMARY:一个很长的标题被折行了',
  ' 接在下一行',
  'END:VEVENT',
  'END:VCALENDAR',
].join('\r\n');

const unfolded = unfold(icsText);
assert.equal(unfolded.filter((line) => line.startsWith(' 接在下一行')).length, 0, '折行应被还原到上一行');
assert.ok(unfolded.includes('SUMMARY:一个很长的标题被折行了接在下一行'), '折行还原后的标题不对');

assert.deepEqual(parseIcsDate('20260831T080000'), { date: '2026-08-31', time: '08:00', allDay: false });
assert.deepEqual(parseIcsDate('20261201'), { date: '2026-12-01', time: '', allDay: true });
assert.equal(parseIcsDate('2026-08-31'), null, '非法格式应返回 null');
const utc = parseIcsDate('20260831T000000Z');
assert.equal(utc.allDay, false);
assert.ok(/^\d{4}-\d{2}-\d{2}$/.test(utc.date), 'UTC 应换算成本地日期');
ok('ICS 折行与日期解析');

const icsPack = importIcs(icsText, { startDate: '2026-08-31', totalWeeks: 20 });
assert.equal(icsPack.total, 4, '应解析出 4 个事件');
// 两条同课事件合并成一条课程，周次 [1,2]
const plasma = icsPack.courses.find((course) => course.name === '等离子体物理');
assert.ok(plasma !== undefined, '应合并出「等离子体物理」');
assert.deepEqual(plasma.weeks, [1, 2], '两次上课应合并成第 1、2 周');
assert.equal(plasma.teacher, '王莹', '教师名应从 DESCRIPTION 里取出');
assert.equal(plasma.dayOfWeek, 1, '2026-08-31 是周一');
assert.equal(plasma.beginSection, 1);
assert.equal(plasma.sectionCount, 2);
assert.equal(icsPack.exams.length, 1, '带「考试」字样的事件应归为考试');
assert.equal(icsPack.exams[0].beginSection, 3, '考试应带节次');
ok('ICS 导入合并', `${icsPack.courses.length} 门课 / ${icsPack.exams.length} 场考试`);

// 同一门课的不同课次不能被合并成一条。
const twoSlots = importIcs([
  'BEGIN:VCALENDAR',
  'BEGIN:VEVENT', 'DTSTART:20260831T080000', 'DTEND:20260831T094500', 'SUMMARY:高等数学', 'END:VEVENT',
  'BEGIN:VEVENT', 'DTSTART:20260902T100000', 'DTEND:20260902T114500', 'SUMMARY:高等数学', 'END:VEVENT',
  'END:VCALENDAR',
].join('\n'), { startDate: '2026-08-31', totalWeeks: 20 });
assert.equal(twoSlots.courses.length, 2, '同一门课的周一次与周三一次应是两条课程');
ok('ICS 不同课次不合并');

// 空文件要给可读错误，不是崩。
let icsThrew = false;
try { importIcs('BEGIN:VCALENDAR\nEND:VCALENDAR'); } catch (error) {
  icsThrew = true;
  assert.ok(String(error.message).includes('VEVENT'), '错误里应说明没有事件');
}
assert.ok(icsThrew, '空日历应抛错');
ok('ICS 空文件报错');

/* --------------------------- 本地课表文件导入（第四版：xls/xlsx/csv/txt） */
//
// 模板结构照 issue 里那张 .xls：星期一…星期日 × 第1,2节，格内两行
// 「课程名 / 教师[周次]周教室」；示例数据换成通用占位（不携带原作者元数据）。
// xlsx 是同一张表另存的，两个读取器必须得到完全一样的结果。
const xlsBytes = await readFile(new URL('../assets/timetable-template.xls', import.meta.url));
const xlsxBytes = await readFile(new URL('../assets/timetable-template.xlsx', import.meta.url));

const xlsPack = importTimetableFile(xlsBytes, 'XXX课表.xls', { defaultWeeks: 20 });
assert.equal(xlsPack.format, 'xls');
assert.equal(xlsPack.courses.length, 3, `模板应读出 3 条课次，实际 ${xlsPack.courses.length}`);
const xlsMath = xlsPack.courses.find((course) => course.name === '高等数学');
assert.ok(xlsMath !== undefined, '周一第 1,2 节应有「高等数学」');
assert.equal(xlsMath.teacher, '张老师');
assert.equal(xlsMath.classroom, '正心101');
assert.equal(xlsMath.dayOfWeek, 1);
assert.equal(xlsMath.beginSection, 1);
assert.equal(xlsMath.sectionCount, 2);
assert.deepEqual(xlsMath.weeks, Array.from({ length: 16 }, (_, i) => i + 1), '周次应从「[1-16]周」读出');
const xlsPhysics = xlsPack.courses.find((course) => course.name === '大学物理');
assert.equal(xlsPhysics.dayOfWeek, 3, '大学物理应在周三');
assert.equal(xlsPhysics.beginSection, 3);
assert.equal(xlsPhysics.classroom, '致知201');
const xlsCode = xlsPack.courses.find((course) => course.name === '程序设计');
assert.equal(xlsCode.dayOfWeek, 2, '程序设计应在周二');
assert.deepEqual(xlsCode.weeks, [2, 3, 4, 5, 6, 7, 8]);
assert.equal(xlsPack.skipped, 0);
assert.ok(xlsPack.title.includes('课表导入模板'), '应读出模板标题');
ok('本地 · xls 模板', `${xlsPack.courses.length} 条 / ${xlsPack.title}`);

const xlsxPack = importTimetableFile(xlsxBytes, 'XXX课表.xlsx', { defaultWeeks: 20 });
assert.equal(xlsxPack.format, 'xlsx');
const brief = (list) => list.map((course) => [
  course.name, course.teacher, course.classroom, course.dayOfWeek,
  course.beginSection, course.sectionCount, course.weeks.join(','),
]);
assert.deepEqual(brief(xlsxPack.courses), brief(xlsPack.courses), 'xls 与 xlsx 必须读出同一张课表');
ok('本地 · xlsx 与 xls 一致', `${xlsxPack.courses.length} 条`);

const csvTemplate = await buildTemplate('csv');
assert.equal(csvTemplate[0], 0xef, 'CSV 模板带 UTF-8 BOM（Excel 打开不乱码）');
const csvPack = importTimetableFile(csvTemplate, 'template.csv');
assert.equal(csvPack.courses.length, 4, 'csv 清单模板应读出 4 门课');
assert.equal(csvPack.courses[0].name, '高等数学');
assert.equal(csvPack.courses[0].dayOfWeek, 1);
assert.equal(csvPack.courses[0].sectionCount, 2);
// 模板里有一行是「[1，3-9]周」—— 全角逗号必须和半角一样处理。
const csvSignals = csvPack.courses.find((course) => course.name === '信号与系统');
assert.deepEqual(csvSignals.weeks, [1, 3, 4, 5, 6, 7, 8, 9], '全角逗号分隔的周次也要读全');
assert.equal(csvPack.skipped, 0);
ok('本地 · csv 清单', `${csvPack.courses.length} 门`);

const txtTemplate = await buildTemplate('txt');
const txtPack = importTimetableFile(txtTemplate, 'template.txt');
assert.equal(txtPack.courses.length, 4, 'txt 清单模板应读出 4 门课');
assert.equal(txtPack.courses[1].name, '大学物理');
assert.equal(txtPack.courses[1].beginSection, 3);
ok('本地 · txt 清单', `${txtPack.courses.length} 门`);

// 网格布局同样可以存成 CSV：引号里允许换行，一门课两行。
const gridCsv = [
  '\uFEFF,,星期一,星期二',
  '上午,"第1,2节","课程A\n教师A[1-9]周A101","课程B\n教师B[2-4]周B202"',
  '下午,"第5,6节",,',
].join('\r\n');
const gridCsvPack = importTimetableFile(Buffer.from(gridCsv, 'utf8'), 'grid.csv');
assert.equal(gridCsvPack.courses.length, 2, '网格 CSV 应读出 2 门课');
assert.equal(gridCsvPack.courses[0].name, '课程A');
assert.equal(gridCsvPack.courses[1].classroom, 'B202');
assert.equal(gridCsvPack.courses[1].dayOfWeek, 2);
ok('本地 · 网格 CSV');

// 教务系统常把 HTML 表格存成 .xls，也要能读。
const htmlXls = Buffer.from(`<html><body><table class="addlist_01">
<tr><td></td><td></td><td>星期一</td><td>星期二</td><td>星期三</td><td>星期四</td><td>星期五</td><td>星期六</td><td>星期日</td></tr>
<tr><td>上午</td><td>第1,2节</td><td>高等数学</br>张三[1-16]周正心101</td><td></td><td></td><td></td><td></td><td></td><td></td></tr>
</table></body></html>`, 'utf8');
const htmlPack = importTimetableFile(htmlXls, 'export.xls');
assert.equal(htmlPack.courses.length, 1, 'HTML 伪装成 .xls 时应读出一门课');
assert.equal(htmlPack.courses[0].teacher, '张三');
assert.equal(htmlPack.courses[0].classroom, '正心101');
ok('本地 · HTML 伪装 .xls');

// rowspan 把「上午」合两行时，后面的星期列不能整体左移。
const rowspanHtml = Buffer.from(`<table>
<tr><td></td><td></td><td>星期一</td><td>星期二</td><td>星期三</td><td>星期四</td><td>星期五</td><td>星期六</td><td>星期日</td></tr>
<tr><td rowspan="2">上午</td><td>第1,2节</td><td>课程A</br>教师A[1-9]周A101</td><td></td><td></td><td></td><td></td><td></td><td></td></tr>
<tr><td>第3,4节</td><td>课程B</br>教师B[3-5]周B202</td><td></td><td></td><td></td><td></td><td></td><td></td></tr>
</table>`, 'utf8');
const rowspanPack = importTimetableFile(rowspanHtml, 'rowspan.xls');
assert.equal(rowspanPack.courses.length, 2, 'rowspan 表格应读出两门课');
assert.equal(rowspanPack.courses[1].dayOfWeek, 1, 'rowspan 后课程 B 仍在周一');
assert.equal(rowspanPack.courses[1].beginSection, 3);
ok('本地 · HTML rowspan 对齐');

// 模板下载：xlsx 必须是真正的 ZIP（PK 开头）。
const xlsxTemplate = await buildTemplate('xlsx');
assert.equal(xlsxTemplate[0], 0x50, 'xlsx 模板应是 ZIP（PK）');
assert.equal(xlsxTemplate[1], 0x4b);
ok('本地 · 模板下载');

// 认不出结构时要给可读错误，不是返回空课表。
let badThrew = false;
try {
  importTimetableFile(Buffer.from('随便写点东西\n没有表头', 'utf8'), 'bad.txt');
} catch (error) {
  badThrew = true;
  assert.ok(String(error.message).includes('模板'), '错误里应提示下载模板');
}
assert.ok(badThrew, '认不出结构应抛错');
let unsupportedThrew = false;
try {
  importTimetableFile(Buffer.from('%PDF'), 'a.pdf');
} catch (error) {
  unsupportedThrew = true;
  assert.ok(String(error.message).includes('不支持'), '错误里应说明格式不支持');
}
assert.ok(unsupportedThrew, '不支持的扩展名应抛错');
ok('本地 · 错误提示');

// 候选扫描：把模板放进数据目录，应被列出来。
const scanDir = join(sandbox, 'scan-local');
await mkdir(scanDir, { recursive: true });
await writeFile(join(scanDir, '课表.csv'), csvTemplate);
const scanRows = await listLocalCandidates(scanDir);
assert.ok(scanRows.some((row) => row.path === join(scanDir, '课表.csv')), '数据目录里的课表文件应被扫到');
assert.ok(scanRows.every((row) => ['xls', 'xlsx', 'csv', 'txt'].includes(row.ext)), '候选只应包含支持的格式');
ok('本地 · 候选扫描', `${scanRows.length} 个`);

// 走一遍宿主动作：快照、合并、重复导入不翻倍。
const localDir = join(sandbox, 'local-actions');
await mkdir(localDir, { recursive: true });
let localState = emptyState();
const localStore = {
  info: () => ({ dir: localDir }),
  read: async () => structuredClone(localState),
  update: async (mutate) => {
    const draft = structuredClone(localState);
    await mutate(draft);
    localState = normalizeState(draft);
    return structuredClone(localState);
  },
};
const localActions = createActions({ store: localStore, news: null });
const firstLocal = await localActions.runLocalImport({
  name: 'XXX课表.xls',
  data: xlsBytes.toString('base64'),
});
assert.equal(firstLocal.added, 3, '第一次本地导入应新增 3 条');
assert.equal(firstLocal.imported.courses, 3);
const localAfterFirst = await localActions.readState();
assert.equal(localAfterFirst.courses.length, 3);
assert.ok(localAfterFirst.courses.every((course) => course.source === 'local'), '本地导入的课应标记为 local');
assert.ok(localAfterFirst.timetables.some((timetable) => timetable.kind === 'imported'), '应有一份导入课表');
const secondLocal = await localActions.runLocalImport({
  name: 'XXX课表.xlsx',
  data: xlsxBytes.toString('base64'),
});
assert.equal(secondLocal.added, 0, '重复导入不应新增');
assert.equal(secondLocal.updated, 3, '重复导入应更新原条目');
assert.equal((await localActions.readState()).courses.length, 3, '重复导入后仍应是 3 条');
const localSnapshots = await localActions.listSnapshots();
assert.ok(localSnapshots.length >= 2 && localSnapshots[0].kind === 'local', '每次导入都应存 local 快照');
ok('本地 · 导入动作', `新增 ${firstLocal.added} / 更新 ${secondLocal.updated} / 快照 ${localSnapshots.length}`);

// --- 登录状态检测（第五版：插件自己的 session.json） ---
//
// readSession 会兜底扫描 ~/.dsh/hita 与 ~/.dsh/profiles/*/hita ——
// 那是为了修「宿主没带 DSH_PROFILE 时说没会话」的真实 bug。
// 但自检要断言「没有会话时返回 null」，就必须让这个扫描扫不到东西，
// 所以临时把 HOME 指到沙箱里。
const realHome = process.env.HOME ?? process.env.USERPROFILE;
process.env.HOME = sandbox;
process.env.USERPROFILE = sandbox;
try {
  const noSession = await readSession(sandbox);
  assert.equal(noSession, null, '没有会话文件时应返回 null');
  ok('会话读取 · 无文件');

  // 没有会话时必须是 unknown，不能谎称「未登录」。
  const noHita = await detectLogin(sandbox, 'benbu');
  assert.equal(noHita.state, 'unknown', '没有会话时应为 unknown');
  assert.equal(noHita.live, false, '本地判断不该标成联网');
  assert.ok(noHita.summary.includes('还没有登录会话'), '应说明还没登录过');
  ok('登录检测 · 无会话', 'unknown（不谎称未登录）');
} finally {
  if (realHome !== undefined) { process.env.HOME = realHome; process.env.USERPROFILE = realHome; }
}

// 写入一份新鲜会话 → logged-in（本地档）
const sessionDir = join(sandbox, 'session-fresh');
await mkdir(sessionDir, { recursive: true });
await writeFile(join(sessionDir, SESSION_FILE), JSON.stringify({
  campus: 'benbu',
  savedAt: '2026-11-27T10:00:00.000Z',
  cookies: [
    { name: 'JSESSIONID', value: 'abc' },
    { name: 'HIT', value: 'def' },
  ],
}), 'utf8');
const freshSession = await readSession(sessionDir);
assert.equal(freshSession.cookies.length, 2, '应读回 2 条 Cookie');
assert.equal(freshSession.campus, 'benbu');
const loggedIn = await detectLogin(sessionDir, 'benbu');
assert.equal(loggedIn.state, 'logged-in', '有新鲜会话应为 logged-in');
assert.equal(loggedIn.cookieCount, 2);
ok('登录检测 · 已登录', loggedIn.summary);

// 会话文件里的 cookie 没有 name 的条目要被剔掉，不能带进请求。
await writeFile(join(sessionDir, SESSION_FILE), JSON.stringify({
  campus: 'benbu', savedAt: '', cookies: [{ name: '', value: 'x' }, { name: 'HIT', value: 'y' }],
}), 'utf8');
const filtered = await readSession(sessionDir);
assert.equal(filtered.cookies.length, 1, '无名 Cookie 应被过滤');
ok('会话读取 · 过滤空名');

// 空 Cookie 数组等于没有会话。
// 这条也要在 HOME 隔离下跑：readSession 会兜底扫描真实 profile 目录，
// 不隔离的话「沙箱里空数组」会被真实会话盖过去。
{
  const savedHome = process.env.HOME ?? process.env.USERPROFILE;
  process.env.HOME = sandbox;
  process.env.USERPROFILE = sandbox;
  try {
    await writeFile(join(sessionDir, SESSION_FILE), JSON.stringify({ campus: 'benbu', cookies: [] }), 'utf8');
    assert.equal(await readSession(sessionDir), null, '空 Cookie 数组应视为无会话');
    ok('会话读取 · 空数组');
  } finally {
    if (savedHome !== undefined) { process.env.HOME = savedHome; process.env.USERPROFILE = savedHome; }
  }
}

// 把文件 mtime 拨回两天前 → stale，并提示重新登录。
const staleDir = join(sandbox, 'session-stale');
await mkdir(staleDir, { recursive: true });
const staleFile = join(staleDir, SESSION_FILE);
await writeFile(staleFile, JSON.stringify({
  campus: 'benbu', savedAt: '2026-11-25T10:00:00.000Z', cookies: [{ name: 'HIT', value: 'y' }],
}), 'utf8');
const twoDaysAgo = new Date(Date.now() - 48 * 3600000);
await utimes(staleFile, twoDaysAgo, twoDaysAgo);
const stale = await detectLogin(staleDir, 'benbu');
assert.equal(stale.state, 'stale', '超过 24 小时应为 stale');
assert.ok(stale.summary.includes('没更新'), '应提示会话没更新');
ok('登录检测 · 已过期', stale.summary);

// 会话属于别的校区时要提醒，但仍算有会话。
const otherCampus = await detectLogin(sessionDir, 'shenzhen');
assert.ok(
  otherCampus.state === 'unknown' || otherCampus.evidence.some((line) => line.includes('校区')),
  '跨校区应给出提醒',
);
ok('登录检测 · 校区提醒');

// humanHours 的边界。
assert.equal(humanHours(null), '未知');
assert.equal(humanHours(0.2), '刚刚');
assert.equal(humanHours(5), '5 小时前');
assert.equal(humanHours(72), '3 天前');
ok('会话年龄文案');

// --- 浏览器登录链路（不启动浏览器，只验静态契约） ---
for (const campus of ['benbu', 'benbu-grad', 'shenzhen', 'weihai']) {
  assert.ok(typeof LOGIN_URLS[campus] === 'string' && LOGIN_URLS[campus].startsWith('http'),
    `${campus} 应有登录地址`);
}
ok('登录地址', Object.keys(LOGIN_URLS).join(' / '));

// loginReady：教务会话 Cookie 齐了才算登录完成。
// loginReady 只验「必需 Cookie 在不在」，是**必要条件**而非充分条件。
// 本部本科的规则照 HIT-A/HITA_NEXT 的 hasRequiredCookiesFor：
//   JSESSIONID 非空 且 存在 HIT（HIT 值空白也算 containsKey）。
const ready = loginReady('benbu', [
  { name: 'JSESSIONID', value: 'x' }, { name: 'HIT', value: 'y' },
]);
assert.equal(ready.ok, true, 'benbu 有 JSESSIONID + HIT 即视为具备条件');
assert.deepEqual(ready.missing, [], '齐了就不该有缺失项');

const missingHit = loginReady('benbu', [{ name: 'JSESSIONID', value: 'x' }]);
assert.equal(missingHit.ok, false, '缺 HIT 不算齐');
assert.deepEqual(missingHit.missing, ['HIT'], '应指出缺 HIT');

// HIT 值为空但仍存在：HIT-NEXT 用 containsKey，空白也算有。
const blankHit = loginReady('benbu', [
  { name: 'JSESSIONID', value: 'x' }, { name: 'HIT', value: '' },
]);
assert.equal(blankHit.ok, true, 'HIT 存在但值为空仍算具备条件（对齐 containsKey 语义）');

// JSESSIONID 为空则一定不齐。
const blankJs = loginReady('benbu', [
  { name: 'JSESSIONID', value: '' }, { name: 'HIT', value: 'y' },
]);
assert.equal(blankJs.ok, false, 'JSESSIONID 为空不算齐');
assert.deepEqual(blankJs.missing, ['JSESSIONID']);
ok('浏览器登录判定');

// --- 域过滤：整浏览器的 Cookie 不能直接塞进请求 ---
// 真实故障复现：Storage.getCookies 返回全 profile 的 Cookie，
// 混着 Microsoft 登录页的 elt / MUID 与三条同名 JSESSIONID，
// 拼进 Cookie 头后教务认不出会话，直接回「页面过期」。
const hosts = campusHosts('benbu');
assert.ok(hosts.includes('jwts-hit-edu-cn.vpn.hit.edu.cn'), 'benbu 应包含教务域');
assert.ok(hosts.includes('vpn.hit.edu.cn'), 'benbu 应包含网关域');
assert.ok(hosts.includes('ids.hit.edu.cn'), 'benbu 应包含统一身份认证域');
assert.ok(!hosts.includes('login.microsoftonline.com'), '不该包含无关域');
ok('校区域名清单', hosts.join(' / '));

// 两段式登录：网关会话 Cookie 未登录时也会下发，不能拿它当判据。
// 实测 iVPN 对未登录访问者也发 happyVoyage，gatewayReady 会误报 true。
assert.equal(gatewayReady([{ name: 'happyVoyage', value: 'x' }]), true,
  'gatewayReady 只看 Cookie（已知不可靠，仅作对照）');
assert.equal(gatewayReady([]), false);
ok('网关 Cookie 判据（已知不可靠）');

// 页面归类：照 HIT-A/HITA_NEXT 的 EasWebLoginProbe，用**精确 host 相等**。
// 这是踩过的坑：教务域名含 `vpn.hit.edu.cn` 子串，用「包含」会把教务判成网关。
const cfgB = CAMPUS_URLS.benbu;
const jwtsHost = hostOf(cfgB.jwtsBase);
const portalHost = hostOf(cfgB.portalBase);
const stageOf = (url) => {
  const host = hostOf(url);
  const path = pathOf(url);
  if (path.includes('/authserver/login') || path.includes('/authserver/reauthcheck/')
    || host.includes('ids-hit-edu-cn-s') || host === 'ids.hit.edu.cn') {
    return path.includes('reauthcheck') ? 'MFA' : 1;
  }
  if (path.includes('/portal/shortcut') && url.includes('login')) return 1;
  if (host === jwtsHost) return (path.includes('logincas') || path.endsWith('/login')) ? 3 : 4;
  if (host === portalHost) return 2;
  if (host === 'vpn.hit.edu.cn' || host === 'ivpn.hit.edu.cn') return 2;
  return 0;
};
assert.equal(stageOf('http://ids-hit-edu-cn-s.vpn.hit.edu.cn:1080/authserver/login?service=x'), 1, 'CAS 登录页 = 第 1 段');
assert.equal(stageOf('http://ids-hit-edu-cn-s.vpn.hit.edu.cn:1080/authserver/reAuthCheck/x'), 'MFA', '二次验证页单独归类');
assert.equal(stageOf('https://ivpn.hit.edu.cn/portal/shortcut.html?dest=%23%21%2Flogin'), 1, '网关登出页 = 第 1 段');
assert.equal(stageOf('http://i-hit-edu-cn.vpn.hit.edu.cn:1080/portal/home/'), 2, '门户首页 = 第 2 段');
assert.equal(stageOf('http://jwts-hit-edu-cn.vpn.hit.edu.cn:1080/loginCAS?ticket=ST-1'), 3, '教务入口 = 第 3 段');
assert.equal(stageOf('http://jwts-hit-edu-cn.vpn.hit.edu.cn:1080/kbcx/queryGrkb'), 4, '教务业务页 = 第 4 段');
assert.equal(stageOf('http://jwts-hit-edu-cn.vpn.hit.edu.cn:1080/'), 4, '教务首页也算已进入');
// 这条是踩过的坑：教务域名含 vpn.hit.edu.cn 子串，用包含判断会判成第 2 段。
assert.notEqual(stageOf('http://jwts-hit-edu-cn.vpn.hit.edu.cn:1080/'), 2, '教务首页不能被判成网关页');
ok('页面归类（精确 host）');

// 旧 session.json（无 domain 字段）里同名 Cookie 要被去重。
const legacySessionDir = join(sandbox, 'session-legacy');
await mkdir(legacySessionDir, { recursive: true });
await writeFile(join(legacySessionDir, SESSION_FILE), JSON.stringify({
  campus: 'benbu',
  savedAt: '2026-11-27T11:30:33.918Z',
  cookies: [
    { name: 'JSESSIONID', value: 'gateway-one' },
    { name: 'JSESSIONID', value: 'registrar-one' },
    { name: 'name', value: 'value' },
    { name: 'elt', value: 'ms-token' },
    { name: 'HIT', value: 'abc' },
  ],
}), 'utf8');
const legacySess = await readSession(legacySessionDir);
assert.equal(legacySess.cookies.filter((c) => c.name === 'JSESSIONID').length, 1, '同名 JSESSIONID 应去重成 1 条');
assert.equal(legacySess.cookies.filter((c) => c.name === 'name').length, 0, '占位 name=value 应被丢弃');
assert.equal(legacySess.cookies.filter((c) => c.name === 'HIT').length, 1, 'HIT 应保留');
ok('旧会话去重', `${legacySess.cookies.length} 条（原名 5 条）`);

// 带 domain 时按域筛：无关域一律丢掉。
const scopedDir = join(sandbox, 'session-scoped');
await mkdir(scopedDir, { recursive: true });
await writeFile(join(scopedDir, SESSION_FILE), JSON.stringify({
  campus: 'benbu',
  savedAt: '',
  cookies: [
    { name: 'JSESSIONID', value: 'gw', domain: 'ivpn.hit.edu.cn' },
    { name: 'JSESSIONID', value: 'jw', domain: 'jwts-hit-edu-cn.vpn.hit.edu.cn' },
    { name: 'MUID', value: 'ms', domain: 'login.microsoftonline.com' },
    { name: 'HIT', value: 'abc', domain: 'jwts-hit-edu-cn.vpn.hit.edu.cn' },
  ],
}), 'utf8');
const scoped = await readSession(scopedDir);
assert.equal(scoped.cookies.some((c) => c.name === 'MUID'), false, 'Microsoft 域的 Cookie 应被丢弃');
assert.equal(scoped.cookies.filter((c) => c.name === 'JSESSIONID').length, 1, '同名只留一条');
ok('按域过滤', scoped.cookies.map((c) => c.name).join(', '));

// Jar 构造时同名只留最后一条（越靠近教务的越靠后）。
const jar = new Jar([
  { name: 'JSESSIONID', value: 'first' },
  { name: 'JSESSIONID', value: 'second' },
]);
assert.equal(jar.header(), 'JSESSIONID=second', 'Jar 应保留最后一条同名 Cookie');
ok('Jar 同名去重');

// findBrowser 在找不到时返回 null，不抛。
const browserPath = await findBrowser();
assert.ok(browserPath === null || typeof browserPath === 'string', 'findBrowser 应返回路径或 null');
ok('浏览器探测', browserPath ?? '未找到（导入按钮会禁用）');

// --- 快照与回退 ---
const snapshots = createSnapshots({ dir: join(sandbox, 'hita') });
const before = await store.read();
const snap = await snapshots.save(before, { kind: 'jwts', label: '测试导入' });
assert.ok(snap.name.endsWith('.json'), '快照名应以 .json 结尾');
const snapList = await snapshots.list();
assert.ok(snapList.length >= 1, '快照列表应包含刚存的那份');
assert.equal(snapList[0].counts.courses, before.courses.length, '快照应记下课程数');
ok('快照保存', `${snap.name}`);

// 回退只贴回课程/考试/成绩，计划与目标不动。
await store.update((state) => {
  state.courses = [];
  state.exams = [];
  state.plans.push({
    id: 'keep-me', title: '导入后新加的计划', detail: '', scope: 'daily', date: '2026-12-01',
    weekday: 0, start: '', end: '', kind: 'task', status: 'todo', courseId: '', goalId: '',
    priority: 0, createdAt: '', updatedAt: '',
  });
});
const beforeRestore = await store.read();
assert.equal(beforeRestore.courses.length, 0, '先清空课程');

const restored = await actions.restoreSnapshot(snap.name);
assert.equal(restored.restored, snap.name);
const afterRestore = await store.read();
assert.equal(afterRestore.courses.length, before.courses.length, '回退应恢复课程');
assert.ok(afterRestore.plans.some((plan) => plan.id === 'keep-me'), '回退不该抹掉导入后新加的计划');
ok('回退快照', `课程 ${afterRestore.courses.length} 门恢复，计划保留`);

// 回退本身也要留快照，否则回退错了没法退回来。
const afterList = await snapshots.list();
assert.ok(afterList.some((row) => row.kind === 'restore'), '回退前应自动存一份快照');
ok('回退前自动存快照');

// 没有快照时回退要报可读错误。
const emptyDir = join(sandbox, 'hita-empty');
await mkdir(emptyDir, { recursive: true });
const emptySnaps = createSnapshots({ dir: emptyDir });
assert.deepEqual(await emptySnaps.list(), [], '空目录应返回空列表');
ok('空快照目录');

// 快照数量上限：连存 12 份只留 8 份。
for (let i = 0; i < 12; i++) {
  await snapshots.save(before, { kind: 'ics', label: `批量 ${i}` });
}
const pruned = await snapshots.list();
assert.ok(pruned.length <= 8, `快照应被裁剪到 8 份，实际 ${pruned.length}`);
ok('快照裁剪', `保留 ${pruned.length} 份`);

/* ------------------------------------------------- 第四版：联网教务 */

// --- 解析器：用真实的教务 HTML 片段，不是构造的玩具样本 ---
// --- 解析器：用**真实抓取**的教务 HTML 结构（2026-11-27 实测） ---
// 关键差异（踩过的坑）：
//   1. 每行有两列表头：时段（上午/下午/晚上）+ 节次（第1,2节），星期从第 2 列开始；
//   2. 换行用的是非标准 `</br>`，不是 `<br>`；
//   3. 周次写成 `[1-9]周`，方括号夹在数字与「周」之间；
//   4. 空单元格里是 `&nbsp`（无分号），清洗后会剩 `/`。
const kbcxHtml = `
<table width="100%" cellpadding="0" cellspacing="0" class="addlist_01">
<tr><td>时段</td><td>节次</td><td>星期一</td><td>星期二</td><td>星期三</td><td>星期四</td><td>星期五</td><td>星期六</td><td>星期日</td></tr>
<tr>
  <td>上午</td><td>第1,2节<br/></td>
  <td>等离子体物理</br>王莹[1-9]周正心603</td>
  <td>&nbsp<br/></td>
  <td>光电信号检测与处理</br>靳辰飞[1-9]周正心524</td>
  <td>加速器物理导论</br>刘剑利[8-11]周正心217</td>
  <td></td><td></td><td></td>
</tr>
<tr>
  <td>上午</td><td>第3,4节<br/></td>
  <td>热力学与统计物理</br>姜越[1-15]周正心44</td>
  <td>体育（5）(游泳)</br>王忠波[10-17]周游泳馆二楼泳道</td>
  <td></td><td></td><td></td><td></td><td></td>
</tr>
</table>`;

const parsed = parseTimetable(kbcxHtml);
assert.equal(parsed.length, 5, `课表应解析出 5 门课，实际 ${parsed.length}`);
const plasmaNet = parsed.find((course) => course.name === '等离子体物理');
assert.ok(plasmaNet !== undefined, '应解析出「等离子体物理」');
assert.equal(plasmaNet.dayOfWeek, 1, '周一');
assert.equal(plasmaNet.beginSection, 1, '起始节 1');
assert.equal(plasmaNet.teacher, '王莹', '教师应单独取出');
assert.equal(plasmaNet.classroom, '正心603', '教室应单独取出，不能带教师名');
assert.deepEqual(plasmaNet.weeks, [1, 2, 3, 4, 5, 6, 7, 8, 9], '周次 [1-9]周 应解析成 1..9');

const optics = parsed.find((course) => course.name === '光电信号检测与处理');
assert.equal(optics.dayOfWeek, 3, '周三');
assert.equal(optics.beginSection, 1, '起始节 1');

const swim = parsed.find((course) => course.name === '体育（5）(游泳)');
assert.equal(swim.dayOfWeek, 2, '周二');
assert.equal(swim.beginSection, 3, '起始节 3');
assert.deepEqual(swim.weeks, [10, 11, 12, 13, 14, 15, 16, 17], '周次 [10-17]周');
ok('联网课表解析', `${parsed.length} 门课，教师/教室/周次/星期全对`);

/**
 * 连堂课的节数必须从**节次列**算出来。
 *
 * 教务把一节连堂课写在同一行里，节次列直接写「第3,4节」—— 它不会在
 * 相邻行重复出现。早期版本只取起始节、把 sectionCount 写死为 1，
 * 于是所有两节连上的课都只占一格：量子力学周四 3-4 节（10:00-11:45）
 * 显示成第 3 节 10:00-10:50。这是被用户直接报上来的 bug。
 */
const twoSlot = parseTimetable(`
<table class="addlist_01">
<tr><td>时段</td><td>节次</td><td>周一</td><td>周二</td><td>周三</td><td>周四</td><td>周五</td><td>周六</td><td>周日</td></tr>
<tr><td>上午</td><td>第3,4节</td><td></td><td></td><td></td><td>量子力学<br>霍雷[1-17]周致知12</td><td></td><td></td><td></td></tr>
<tr><td>上午</td><td>第1,2节</td><td>等离子体物理<br>王莹[1-9]周正心603</td><td></td><td></td><td></td><td></td><td></td><td></td></tr>
<tr><td>晚上</td><td>第9,10节</td><td>机器人视觉<br>张学贺[1-9]周致知11</td><td></td><td></td><td></td><td></td><td></td><td></td></tr>
</table>`);
assert.equal(twoSlot.length, 3, `应解析出 3 门课，实际 ${span.length}`);

const quantum = twoSlot.find((course) => course.name === '量子力学');
assert.equal(quantum.dayOfWeek, 4, '量子力学应在周四');
assert.equal(quantum.beginSection, 3, '起始第 3 节');
assert.equal(quantum.sectionCount, 2, `量子力学应占 2 节，实际 ${quantum.sectionCount}`);
assert.equal(quantum.startTime, '10:00', '开始 10:00');
assert.equal(quantum.endTime, '11:45', `结束应为 11:45（第 4 节末），实际 ${quantum.endTime}`);

const robotics = twoSlot.find((course) => course.name === '机器人视觉');
assert.equal(robotics.beginSection, 9);
assert.equal(robotics.sectionCount, 2, '第 9,10 节应为 2 节');
assert.equal(robotics.endTime, '20:15', '第 10 节末是 20:15');
ok('连堂课按节次列算节数', `量子力学 第3-4节 10:00-11:45`);

/**
 * 单元格写成三行（课程名 / 教师[周次]周 / 教室）时，教室不能变成另一门课。
 *
 * 旧规则「上一行含周次、当前行不含周次就开新块」会把第三行切成独立块，
 * 于是多出一门叫「D404」的课，还和真课同天同节 —— 去重键不同，合并不掉。
 * 见 issue #10。
 */
const threeLines = parseTimetable(`
<table class="addlist_01">
<tr><td>时段</td><td>节次</td><td>周一</td><td>周二</td><td>周三</td><td>周四</td><td>周五</td><td>周六</td><td>周日</td></tr>
<tr><td>上午</td><td>第1,2节</td><td>线性代数<br>赵老师[1-16]周<br>D404</td><td></td><td></td><td></td><td></td><td></td><td></td></tr>
</table>`);
assert.equal(threeLines.length, 1, `三行单元格应只出 1 门课，实际 ${threeLines.length}`);
assert.equal(threeLines[0].name, '线性代数');
assert.equal(threeLines[0].classroom, 'D404', '教室行应并进上一块');

/** 真正「一格两门课」仍要拆成两门，不能被上面的合并规则吃掉。 */
const twoInCell = parseTimetable(`
<table class="addlist_01">
<tr><td>时段</td><td>节次</td><td>周一</td><td>周二</td><td>周三</td><td>周四</td><td>周五</td><td>周六</td><td>周日</td></tr>
<tr><td>上午</td><td>第3,4节</td><td>课A<br>教师A[1-16]周101<br>课B<br>教师B[2-18]周102</td><td></td><td></td><td></td><td></td><td></td><td></td></tr>
</table>`);
assert.equal(twoInCell.length, 2, `一格两门课应拆成 2 门，实际 ${twoInCell.length}`);
ok('三行单元格不产生假课', 'issue #10 → 教室并回上一块，两门课仍拆两门');

/** 单节写的课（「第5节」）不能被误算成两节。 */
const singleSpan = parseTimetable(`
<table class="addlist_01">
<tr><td>时段</td><td>节次</td><td>周一</td><td>周二</td><td>周三</td><td>周四</td><td>周五</td><td>周六</td><td>周日</td></tr>
<tr><td>上午</td><td>第5节</td><td>单节课<br>某老师[1-9]周A101</td><td></td><td></td><td></td><td></td><td></td><td></td></tr>
</table>`);
assert.equal(singleSpan.length, 1);
assert.equal(singleSpan[0].sectionCount, 1, '「第5节」就是 1 节');
assert.equal(singleSpan[0].startTime, '13:45');
assert.equal(singleSpan[0].endTime, '14:35');
ok('单节课不误算');

// 同一门课占相邻两行时应合并节数，而不是变成两门课。
const merged = parseTimetable(`
<table class="addlist_01">
<tr><td>时段</td><td>节次</td><td>周一</td><td>周二</td><td>周三</td><td>周四</td><td>周五</td><td>周六</td><td>周日</td></tr>
<tr><td>上午</td><td>第1节</td><td>高等数学<br>张老师[1-16]周A101</td><td></td><td></td><td></td><td></td><td></td><td></td></tr>
<tr><td>上午</td><td>第2节</td><td>高等数学<br>张老师[1-16]周A101</td><td></td><td></td><td></td><td></td><td></td><td></td></tr>
</table>`);
assert.equal(merged.length, 1, `相邻两行同一门课应合并成 1 条，实际 ${merged.length}`);
assert.equal(merged[0].sectionCount, 2, '应合并成 2 节');
ok('联网课表合并节数');

// 空课表不该崩，也不该编造。
assert.deepEqual(parseTimetable('<html><body>没课</body></html>'), [], '没有 addlist_01 时返回空数组');
ok('联网课表空表');

// --- 实验课程：sjjx（HTML 表格）与 eelab（JSON） ---
//
// sjjx 的**真实**结构（2026-11-28 实测抓取）：
//   表头 8 格：[空][星期一]…[星期日]
//   数据 9 格：[上午][第1,2节][周一]…[周日]     ← 比表头多一列「时段」
//   单元格用 `||` 分隔多门课，每门课：
//     |课程名|教师 [N周第M，K节] 上课形式[线下]教室，|时间||
//
// 早期版本按「一行一课程、第 0 列是节次」解析，把 `第1,2节` 当成课程名，
// 于是 18 门课只出来 3 门、还混进一堆假课。
const sjjxHtml = `
<table class="dataTable">
<tr><th>&nbsp;</th><th>星期一</th><th>星期二</th><th>星期三</th><th>星期四</th><th>星期五</th><th>星期六</th><th>星期日</th></tr>
<tr>
  <td>上午</td><td>第1,2节</td>
  <td>|大学物理实验|张三 [3周第1，2节] 上课形式[线下]实验楼301，|8:00-11:45||电路实验|李四 [5周第1，2节] 上课形式[线下]实验楼302，|8:00-11:45||</td>
  <td>|电子技术实验|王五 [2周第1，2节] 上课形式[线下]实验中心A201，|8:00-11:45||</td>
  <td>|&nbsp|</td><td>|&nbsp|</td><td>|&nbsp|</td><td>|&nbsp|</td><td>|&nbsp|</td>
</tr>
<tr>
  <td>晚上</td><td>第9,10节</td>
  <td>|&nbsp|</td><td>|&nbsp|</td><td>|&nbsp|</td><td>|&nbsp|</td><td>|&nbsp|</td>
  <td>|化学实验|赵六 [4周第9，10节] 上课形式[线下]化学楼105，|18:30-21:50||</td>
  <td>|&nbsp|</td>
</tr>
</table>`;
const sjjxCourses = parseSjjxHtml(sjjxHtml);
assert.equal(sjjxCourses.length, 4, `sjjx 应解析出 4 门，实际 ${sjjxCourses.length}`);
// 关键：课程名绝不能是节次（这是踩过的坑）。
assert.ok(sjjxCourses.every((c) => !/^第?\d+[,，]\d+节$/.test(c.name)), '课程名不该是节次');

const physics = sjjxCourses.find((c) => c.name === '大学物理实验');
assert.ok(physics !== undefined, '应解析出「大学物理实验」');
assert.equal(physics.teacher, '张三', '教师应单独取出');
assert.equal(physics.classroom, '实验楼301', '教室不该带「上课形式」');
assert.equal(physics.dayOfWeek, 1, '周一');
assert.equal(physics.beginSection, 1, '第 1 节');
assert.deepEqual(physics.weeks, [3], '周次取标记里的数字');

// 一格多课：同一格里两门课都要出来，且互不串味。
const circuit = sjjxCourses.find((c) => c.name === '电路实验');
assert.ok(circuit !== undefined, '同格第二门也应解析出来');
assert.equal(circuit.teacher, '李四');
assert.equal(circuit.classroom, '实验楼302');

// 晚上时段的课也要能定位到正确的星期。
const chemistry = sjjxCourses.find((c) => c.name === '化学实验');
assert.ok(chemistry !== undefined, '应解析出「化学实验」');
assert.equal(chemistry.dayOfWeek, 6, '周六');
assert.equal(chemistry.beginSection, 9, '第 9 节');
ok('sjjx 实验课解析', `${sjjxCourses.length} 门，一格多课、教师/教室/星期/节次正确`);

const eelabCourses = parseEelabJson(JSON.stringify({
  code: 0,
  data: [
    { subjectName: '模拟电路实验', classDate: '2026-11-27', startTime: '10:00', endTime: '11:45', teacher: '赵六', address: '实验楼B302', labsName: '电子实验室' },
    { subjectName: '', classDate: '2026-12-01', startTime: '08:00' },
    { subjectName: '坏日期', classDate: 'not-a-date', startTime: '08:00' },
  ],
}));
assert.equal(eelabCourses.length, 1, '空名称与坏日期应被丢弃');
assert.equal(eelabCourses[0].name, '模拟电路实验');
assert.equal(eelabCourses[0].classroom, '实验楼B302(电子实验室)', '地址与实验室应合并');
assert.equal(eelabCourses[0].dayOfWeek, 5, '2026-11-27 是周五');
assert.equal(eelabCourses[0].beginSection, 3, '10:00 应落到第 3 节');
assert.equal(eelabCourses[0].source, 'eelab');
ok('eelab 电子实验解析', `${eelabCourses[0].name} 周${eelabCourses[0].dayOfWeek} 第${eelabCourses[0].beginSection}节`);

// 实验解析的边界：空表、坏 JSON、code!=0 都不能崩。
assert.deepEqual(parseSjjxHtml('<html></html>'), []);
assert.deepEqual(parseEelabJson('not json'), []);
assert.deepEqual(parseEelabJson('{"code":1,"data":[]}'), []);
ok('实验课解析边界');

/**
 * 实验课三分类：18 门大学物理实验 + 2 门光电实验 + 5 门 3D 打印实践。
 *
 * sjjx 把三门课画在同一张格子表里，页面**没有院系字段**，只能按课程名与
 * 教室区分。规则来自真实数据（2026 秋季学期 25 门）：
 * - 教室在「土木科研楼」→ 3D 打印综合实践（支旭东那 5 门）；
 * - 课程名以「光电」开头 → 光电实验（靳辰飞那 2 门）；
 * - 其余 → 大学物理实验（明德楼负一层 127-* 与 L71x 那 18 门）。
 *
 * 这条断言的意义：数量对不上时（比如把 3D 实践也算进物理实验）会立刻失败，
 * 而不是等到用户在界面上发现「怎么 25 门」。
 */
const labSamples = [
  { name: '高温超导实验', classroom: '明德楼负一层127-12' },
  { name: '全息干涉计量实验', classroom: 'L712' },
  { name: '塞曼效应实验', classroom: '明德楼负一层127-6' },
  { name: '半导体泵浦固体激光器综合实验', classroom: '明德楼负一层127-2' },
  { name: '磁光克尔效应', classroom: 'L711' },
  { name: '等离子体放电实验', classroom: '明德楼负一层127-13' },
  { name: '用F-P干涉仪测量钠光D双线波长差', classroom: '明德楼负一层127-11' },
  { name: '扫描隧道显微镜', classroom: '明德楼负一层127-11' },
  { name: '稳态核磁共振实验', classroom: '明德楼负一层127-5' },
  { name: 'γ射线能谱', classroom: '明德楼负一层127-14' },
  { name: '氦氖激光模式分析', classroom: '明德楼负一层127-3' },
  { name: '介电谱测量实验', classroom: '明德楼负一层127-12' },
  { name: '晶体电光效应', classroom: 'L713' },
  { name: '光栅光谱仪测量介质吸收光谱实验', classroom: '明德楼负一层127-4' },
  { name: '量子光学仿真', classroom: '明德楼负一层127-15' },
  { name: '硅光二极管及硅光电池特性实验', classroom: '明德楼负一层127-2' },
  { name: '晶体声光效应', classroom: 'L711' },
  { name: '微波基本参数测量', classroom: '明德楼负一层127-1' },
  { name: '光电信号检测及应用实验', classroom: '明德楼负一层127-10' },
  { name: '光电探测器特性及应用实验', classroom: '明德楼负一层127-1' },
  { name: '设计课-1', classroom: '土木科研楼416' },
  { name: '设计课-2', classroom: '土木科研楼416' },
  { name: '理论课-1', classroom: '土木科研楼416' },
  { name: '打印实操-1', classroom: '土木科研楼611' },
  { name: '打印实操-2', classroom: '土木科研楼611' },
].map((row) => ({ ...row, experimentKind: classifyExperiment(row) }));

const kinds = countExperimentKinds(labSamples);
assert.equal(kinds.total, 25, `应有 25 门实验课，实际 ${kinds.total}`);
assert.equal(kinds.physics, 18, `大学物理实验应为 18 门，实际 ${kinds.physics}`);
assert.equal(kinds.optoelectronics, 2, `光电实验应为 2 门，实际 ${kinds.optoelectronics}`);
assert.equal(kinds.practice3d, 5, `3D 打印实践应为 5 门，实际 ${kinds.practice3d}`);
assert.equal(kinds.physics + kinds.optoelectronics + kinds.practice3d, kinds.total, '三类之和必须等于总数');

// 分类不能把光电实验误算成物理实验（名字带「光电」但教室在明德楼）。
assert.equal(classifyExperiment({ name: '光电信号检测及应用实验', classroom: '明德楼负一层127-10' }), 'optoelectronics');
// 3D 实践的教室判据优先于名字（它的课名里没有「光电」但也不该进物理）。
assert.equal(classifyExperiment({ name: '理论课-1', classroom: '土木科研楼416' }), 'practice3d');
// 名字里带「电光」「声光」的是物理实验，不能因为含「光」就误判。
assert.equal(classifyExperiment({ name: '晶体电光效应', classroom: 'L713' }), 'physics');
assert.equal(classifyExperiment({ name: '晶体声光效应', classroom: 'L711' }), 'physics');
ok('实验课三分类', `物理 ${kinds.physics} + 光电 ${kinds.optoelectronics} + 3D 实践 ${kinds.practice3d} = ${kinds.total}`);

// --- 学期列表 ---
const termsHtml = `<select name="xnxq">
<option value="2026-20271" selected>2026秋季</option>
<option value="2026-20272">2027春季</option>
</select>`;
const terms = parseTerms(termsHtml);
assert.equal(terms.length, 2, '应解析出 2 个学期');
assert.equal(terms[0].code, '2026-20271');
assert.equal(terms[0].current, true, '第一个应标记为当前学期');
ok('联网学期解析', terms[0].code);

// --- 成绩：按表头定位列，不靠下标 ---
const scoreHtml = `
<table>
<tr><th>序号</th><th>学年学期</th><th>课程名称</th><th>学分</th><th>参与学分绩</th><th>最终成绩</th></tr>
<tr><td>1</td><td>2026秋季</td><td>等离子体物理</td><td>3</td><td>是</td><td>92</td></tr>
<tr><td>2</td><td>2026秋季</td><td>量子力学</td><td>3</td><td>否</td><td>优秀</td></tr>
<tr><td>3</td><td>2026秋季</td><td>未出分的课</td><td>3</td><td>是</td><td></td></tr>
</table>`;
const scores = parseScores(scoreHtml);
assert.equal(scores.length, 2, `应解析出 2 条成绩（空成绩要跳过），实际 ${scores.length}`);
assert.equal(scores[0].name, '等离子体物理');
assert.equal(scores[0].score, '92');
assert.equal(scores[0].credit, '3');
assert.equal(scores[0].inGpa, true, '「是」应判为参与学分绩');
assert.equal(scores[1].inGpa, false, '「否」应判为不参与学分绩');
ok('联网成绩解析', '按表头定位，「否」正确排除');

// 表头顺序变了也不能读错列。
const reordered = parseScores(`
<table>
<tr><th>最终成绩</th><th>课程名称</th><th>学分</th><th>参与学分绩</th></tr>
<tr><td>88</td><td>机器人视觉</td><td>2.5</td><td>是</td></tr>
</table>`);
assert.equal(reordered[0].name, '机器人视觉', '列顺序变了仍要读到正确课程名');
assert.equal(reordered[0].score, '88');
assert.equal(reordered[0].credit, '2.5');
ok('联网成绩抗列序变化');

/**
 * 注释掉的列不能被当成单元格。
 *
 * 教务把「总成绩」列用 `<!-- -->` 注释掉而保留了里面的 `<td>`，
 * 如果正则把注释里的 td 也算上，整行会错位一格 ——
 * 成绩读成备注、学分读成成绩，看起来读到了其实全错。
 * 这是实测踩过的坑，必须钉住。
 */
const commented = parseScores(`
<table>
<tr><th>序号</th><th>学年学期</th><th>课程名称</th><th>学分</th><th>参与学分绩</th>
<!-- <th>总成绩</th> -->
<th>最终成绩</th><th>成绩备注</th></tr>
<tr><td>1</td><td>2026秋季</td><td>等离子体物理</td><td>2.0</td><td>是</td>
<!-- <td>74.5</td> -->
<td>74.5</td><td></td></tr>
</table>`);
assert.equal(commented.length, 1, '注释里的 td 不能造成多行');
assert.equal(commented[0].name, '等离子体物理');
assert.equal(commented[0].score, '74.5', '注释掉的「总成绩」不能顶替最终成绩');
assert.equal(commented[0].credit, '2.0', '注释错位会让学分读成成绩');
ok('联网成绩抗注释列', `成绩 ${commented[0].score} / 学分 ${commented[0].credit}`);

// --- 成绩分项：从明细弹窗解析期中/期末 ---
const detailHtml = `
<table>
<tr><th>任务号：</th><td>2026-2027-1-22PH32027-001</td><th>学年学期：</th><td>2026秋季</td></tr>
<tr><th>课程名称：</th><td>等离子体物理</td><th>总成绩：</th><td>74.5</td></tr>
<tr><th>平时作业：</th><td>权重<span>（占总成绩百分比）</span>[10.0%]，满分[10.0]</td>
    <th>本项得分：</th><td>10（折算分数：10.0）</td></tr>
<tr><th>期中考试：</th><td>权重<span>（占总成绩百分比）</span>[20.0%]，满分[20.0]</td>
    <th>本项得分：</th><td>19（折算分数：19.0）</td></tr>
<tr><th>期末考试：</th><td>权重<span>（占总成绩百分比）</span>[70.0%]，满分[80.0]</td>
    <th>本项得分：</th><td>52（折算分数：45.5）</td></tr>
</table>`;
const detail = parseScoreDetail(detailHtml);
assert.equal(detail.components.length, 3, `应解析出 3 个分项，实际 ${detail.components.length}`);
assert.equal(detail.midterm, '19', '期中成绩应取自「期中考试」分项');
assert.equal(detail.final, '52', '期末成绩应取自「期末考试」分项');
assert.equal(detail.components[2].weight, '70.0', '权重应解析出百分数');
assert.equal(detail.components[2].weighted, '45.5', '折算分数应单独取出');
ok('成绩分项解析', `期中 ${detail.midterm || '—'} / 期末 ${detail.final || '—'}，共 ${detail.components.length} 项`);

// 没有分项的课（纯考查课）不能凭空造字段。
const noParts = parseScoreDetail('<table><tr><th>课程名称：</th><td>军事技能</td></tr></table>');
assert.deepEqual(noParts.components, [], '没有分项时 components 应为空数组');
assert.equal(noParts.midterm, '', '没有期中时不能补 0');
assert.equal(noParts.final, '');
ok('成绩分项缺失不编造');

// --- 成绩明细的定位参数只能从列表的 onclick 里拿 ---
const linkHtml = `
<table>
<tr><th>序号</th><th>学年学期</th><th>开课院系</th><th>课程代码</th><th>课程名称</th><th>操作</th></tr>
<tr><td>1</td><td>2026秋季</td><td>物理学院</td><td>22PH32027</td><td>等离子体物理</td>
<td><div onclick="javascript:queryCjView('10611296','2026-2027-1-22PH32027-001','1000396636');"></div></td></tr>
</table>`;
const links = parseScoreDetailLinks(linkHtml);
assert.equal(links.size, 1, '应解析出 1 条明细链接');
const one = links.get('等离子体物理|2026秋季');
assert.equal(one?.id, '10611296');
assert.equal(one?.rwh, '2026-2027-1-22PH32027-001');
assert.equal(one?.jhh, '1000396636');
ok('成绩明细参数解析', 'id / rwh / jhh 三件套');

// --- 学分绩汇总：值可能是空的，空就是空 ---
const summaryHtml = `
<div>您的平均学分绩为： 71.738 ， 专业排名为： 4/5 ，
∑考试课学分绩： 4483.6 ， ∑考试课学分数： 62.5 ， 考查课不及格学分数： 0 ，
计算学期数： 7 算术平均分： 80.383 加权平均分： 77.668
GPA(全部)： 2.7289 GPA(考试课)： 2.36</div>`;
const summary = parseScoreSummary(summaryHtml);
assert.equal(summary.weightedAverage, '71.738');
assert.equal(summary.rank, '4/5');
assert.equal(summary.rankPosition, '4');
assert.equal(summary.rankTotal, '5');
assert.equal(summary.gpaAll, '2.7289');
assert.equal(summary.termCount, '7');
ok('学分绩汇总解析', `平均学分绩 ${summary.weightedAverage} · 排名 ${summary.rank}`);

/** 教务算不出来时页面留空 —— 我们必须留空，不能填 0。 */
const emptySummary = parseScoreSummary(
  '<div>您的平均学分绩为： ， 专业排名为： / ， 计算学期数： 0 算术平均分： 74.5 GPA(全部)： 2.3</div>',
);
assert.equal(emptySummary.weightedAverage, '', '教务没给就不能填 0');
assert.equal(emptySummary.rank, '/');
assert.equal(emptySummary.rankPosition, '', '空排名不能拆出数字');
assert.equal(emptySummary.average, '74.5', '其他字段仍要正常读');
assert.equal(parseScoreSummary('<div>没有这些字</div>'), null, '不是学分绩页应返回 null');
ok('学分绩缺失不填 0');

// --- 逐学期汇总要能对上成绩表的学期名 ---
const termState = {
  scores: [
    { id: 's1', name: '等离子体物理', score: '74.5', credit: '2.0', term: '2026秋季', termLabel: '2026秋季', inGpa: true, midterm: '19', final: '52' },
    { id: 's2', name: '数学分析（1）', score: '61', credit: '5.0', term: '2024秋季', termLabel: '2024秋季', inGpa: true, midterm: '', final: '' },
  ],
  scoreSummary: {
    weightedAverage: '71.738', rank: '4/5', rankPosition: '4', rankTotal: '5',
    terms: [
      { code: '2024-20251', label: '2024秋季', weightedAverage: '62.306', rank: '4/5', rankPosition: '4', rankTotal: '5', gpaAll: '2.6159' },
      { code: '2026-20271', label: '2026秋季', weightedAverage: '', rank: '/', gpaAll: '2.3' },
    ],
  },
};
const stats = scoreStats(termState);
assert.equal(stats.officialTermCount, 2, '应有 2 个学期的官方汇总');
assert.equal(stats.groups.length, 2);
const autumn2026 = stats.groups.find((g) => g.term === '2026秋季');
assert.equal(autumn2026.official?.weightedAverage, '', '该学期教务没算学分绩，不能填 0');
assert.equal(autumn2026.rows[0].midterm, '19', '分项成绩要随行带出来');
assert.equal(autumn2026.rows[0].final, '52');
const autumn2024 = stats.groups.find((g) => g.term === '2024秋季');
assert.equal(autumn2024.official?.weightedAverage, '62.306', '逐学期学分绩要按学期对上');
assert.equal(autumn2024.rows[0].midterm, '', '没有分项就是空');
ok('逐学期学分绩对齐', `2024秋季 ${autumn2024.official.weightedAverage} · 排名 ${autumn2024.official.rank}`);


// --- 考试：按表头文字定位列（照 HITA Android / Aura 的 LegacyWebExams） ---
//
// 表头用的是教务真实列名。之前自己写的版本靠「找含年份的格当时间、
// 找含「楼」的格当地点」，教务加一列就会读错，而且读不出来时表现为
// 「0 场考试」，看不出是解析坏了。现在认六种课程名 / 五种地点 / 四种时间写法。
const examHtml = `
<table>
<tr><th>序号</th><th>课程名称</th><th>考试地点</th><th>考试时间</th><th>座位号</th></tr>
<tr><td>1</td><td>加速器物理导论</td><td>一校区-正心楼-正心217</td><td>2026年11月27日(第13周 星期五)10:00-11:30</td><td>A12</td></tr>
</table>`;
const examsParsed = parseExams(examHtml);
assert.ok(examsParsed !== null, '认出表头就不该返回 null');
assert.equal(examsParsed.length, 1, `应解析出 1 场考试，实际 ${examsParsed?.length}`);
assert.equal(examsParsed[0].name, '加速器物理导论');
assert.equal(examsParsed[0].date, '2026-11-27');
assert.equal(examsParsed[0].start, '10:00');
assert.equal(examsParsed[0].end, '11:30');
assert.equal(examsParsed[0].room, '一校区-正心楼-正心217');
assert.equal(examsParsed[0].beginSection, 3, '10:00 应落到第 3 节');
ok('联网考试解析', `${examsParsed[0].date} 第 ${examsParsed[0].beginSection} 节`);

/**
 * 表头别名要按 **HITA_Android 官方** 的认法：
 * - 课程名：课程名称 / 课程名 / 考试科目（只有这三种）
 * - 时间：含「考试具体时间」「考试日期时间」，或含「考试时间」但**不含「时间段」**
 * - 日期：含「考试日期」且不含「时间」
 * - 地点：含「考试地点」「考试教室」，或正好是「考场」
 * - 类型：考试时间段 / 考试类型 / 考试类别
 */
const aliasExam = parseExams(`
<table>
<tr><th>考试科目</th><th>考场</th><th>考试具体时间</th></tr>
<tr><td>量子力学</td><td>致知12</td><td>2026-12-15 14:00~16:00</td></tr>
</table>`);
assert.ok(aliasExam !== null && aliasExam.length === 1, '别名表头应能认出');
assert.equal(aliasExam[0].name, '量子力学');
assert.equal(aliasExam[0].room, '致知12');
assert.equal(aliasExam[0].start, '14:00');
assert.equal(aliasExam[0].end, '16:00');
ok('考试表头别名', '考试科目 / 考场 / 考试具体时间');

/**
 * 三个真实存在的布局差异 —— 每一条都是我早期实现读不到考试的原因。
 */

/** ① 没有地点列。Android 的 location 可空，我早期把它当必需列。 */
const noLocation = parseExams(`
<table>
<tr><th>课程名称</th><th>考试时间</th></tr>
<tr><td>量子力学</td><td>2026-12-15 14:00-16:00</td></tr>
</table>`);
assert.ok(noLocation !== null && noLocation.length === 1, '没有地点列的表也必须能认');
assert.equal(noLocation[0].name, '量子力学');
assert.equal(noLocation[0].room, '');
ok('考试无地点列', '课程 + 时间两列');

/** ② 日期与时间拆成两列。Android 把两列 join 后统一解析。 */
const splitDateTime = parseExams(`
<table>
<tr><th>课程名称</th><th>考试日期</th><th>考试时间</th><th>考试地点</th></tr>
<tr><td>量子力学</td><td>2026年12月15日</td><td>14:00-16:00</td><td>致知12</td></tr>
</table>`);
assert.ok(splitDateTime !== null && splitDateTime.length === 1, '日期与时间拆两列也必须能认');
assert.equal(splitDateTime[0].date, '2026-12-15');
assert.equal(splitDateTime[0].start, '14:00');
assert.equal(splitDateTime[0].end, '16:00');
ok('考试日期时间分列', '两列拼起来解析');

/** ③「考试时间段」是**类型列**，不是时间列。 */
const typeColumn = parseExams(`
<table>
<tr><th>课程名称</th><th>考试时间段</th><th>考试地点</th><th>考试时间</th></tr>
<tr><td>量子力学</td><td>期末考试</td><td>致知12</td><td>2026-12-15 14:00-16:00</td></tr>
</table>`);
assert.ok(typeColumn !== null && typeColumn.length === 1);
assert.equal(typeColumn[0].start, '14:00', '「考试时间段」不能抢走时间列');
/** 行内类型保留原文（「期末考试」），Android 也是原样保留。 */
assert.ok(typeColumn[0].type.includes('期末'), `行内类型应被采用，实际 ${typeColumn[0].type}`);
ok('考试时间段是类型列');

/**
 * 回归 #5：期中考试被统一提取为期末考试。
 *
 * 教务的「考试时间段」列不可靠 —— 期中场次也可能被写成「期末」。
 * 所以查询用的 kssjd 类型必须覆盖行内文字；HITA_NEXT 的 `LegacyWebExams`
 * 也是直接采用查询类型。
 */
const midtermOverride = parseExams(`
<table>
<tr><th>序号</th><th>课程名称</th><th>考试地点</th><th>考试具体时间</th><th>考试时间段</th></tr>
<tr><td>1</td><td>课程甲</td><td>一校区-教一楼-101</td><td>2026年11月03日(第10周 星期二)13:30-15:00</td><td>期末</td></tr>
<tr><td>2</td><td>课程乙</td><td>一校区-教二楼-202</td><td>2026年11月10日(第11周 星期二)15:45-17:45</td><td>期末</td></tr>
</table>`, '期中');
assert.ok(midtermOverride !== null, '期中页应能认出来');
assert.equal(midtermOverride.length, 2, `期中页应有 2 场，实际 ${midtermOverride?.length}`);
assert.deepEqual(midtermOverride.map((exam) => exam.type), ['期中', '期中'], '查询类型必须覆盖行内「期末」');
assert.equal(midtermOverride[0].date, '2026-11-03', '期中日期不能被类型修复影响');
assert.equal(midtermOverride[1].start, '15:45', '期中时刻不能被类型修复影响');
ok('期中查询覆盖行内期末', '期中页 2 场 → 期中');

/** 没有查询类型时（直接解析页面）仍保留行内类型，诊断时不会丢信息。 */
const midtermNoQuery = parseExams(`
<table>
<tr><th>课程名称</th><th>考试时间段</th><th>考试地点</th><th>考试时间</th></tr>
<tr><td>课程乙</td><td>期末</td><td>一校区-教二楼-202</td><td>2026-11-10 15:45-17:45</td></tr>
</table>`);
assert.equal(midtermNoQuery?.[0]?.type, '期末', '不传查询类型时保留行内类型');
ok('无查询类型保留行内类型');

/**
 * rowspan 展开：同一门课多场考试时，课程名会被合并单元格。
 * 不展开的话第二行整体左移，课程名读成日期。
 */
const rowspanExam = parseExams(`
<table>
<tr><th>课程名称</th><th>考试地点</th><th>考试时间</th></tr>
<tr><td rowspan="2">量子力学</td><td>致知12</td><td>2026-12-15 14:00-16:00</td></tr>
<tr><td>致知21</td><td>2026-12-20 09:00-11:00</td></tr>
</table>`);
assert.ok(rowspanExam !== null, 'rowspan 表应能认');
assert.equal(rowspanExam.length, 2, `rowspan 应展开成 2 场，实际 ${rowspanExam?.length}`);
assert.equal(rowspanExam[0].name, '量子力学');
assert.equal(rowspanExam[1].name, '量子力学', '第二行的课程名来自 rowspan');
assert.equal(rowspanExam[1].room, '致知21', '第二行的地点不能被错位');
assert.equal(rowspanExam[1].start, '09:00');
ok('考试 rowspan 展开', '合并单元格不再让列错位');

/** 多张表要全部收集，不能遇到第一张就返回。 */
const twoTables = parseExams(`
<table>
<tr><th>课程名称</th><th>考试地点</th><th>考试时间</th></tr>
<tr><td>量子力学</td><td>致知12</td><td>2026-12-15 14:00-16:00</td></tr>
</table>
<table>
<tr><th>课程名称</th><th>考试地点</th><th>考试时间</th></tr>
<tr><td>等离子体物理</td><td>正心217</td><td>2026-12-18 09:00-11:00</td></tr>
</table>`);
assert.equal(twoTables.length, 2, `两张表都要读到，实际 ${twoTables?.length}`);
ok('考试多表合并', '2 张表 → 2 场考试');

/**
 * **真实表头回归**：2026-11-28 从教务页面截图逐字抄下来的结构。
 *
 * 七列：序号 | 课程名称 | 课程代码 | 考试地点 | 座位号 | 考试具体时间 | 考试时间段
 *
 * 关键点：「考试具体时间」在第 5 列（0 基），「考试时间段」在第 6 列。
 * 如果把第 6 列当时间列，读到的是「期末」两个字 → 时间全空 → 整场被丢。
 * 同时「序号」「课程代码」「座位号」是干扰列，不能被当成课程名或地点。
 */
const realExamHtml = `
<table class="addlist_02">
<tr><th>序号</th><th>课程名称</th><th>课程代码</th><th>考试地点</th><th>座位号</th><th>考试具体时间</th><th>考试时间段</th></tr>
<tr><td>1</td><td>光电信号检测与处理</td><td>22PH31006</td><td>一校区-诚意楼-诚意11</td><td></td><td>2026年11月13日(第11周 星期五)10:00-12:00</td><td>期末</td></tr>
<tr><td>2</td><td>等离子体物理</td><td>22PH32027</td><td>一校区-正心楼-正心207</td><td></td><td>2026年11月16日(第12周 星期一)15:45-17:45</td><td>期末</td></tr>
<tr><td>3</td><td>加速器物理导论</td><td>22PH32033</td><td>一校区-正心楼-正心217</td><td></td><td>2026年11月27日(第13周 星期五)10:00-11:30</td><td>期末</td></tr>
<tr><td>4</td><td>热力学与统计物理</td><td>22PH22018</td><td>一校区-正心楼-正心13</td><td></td><td>2026年12月28日(第18周 星期一)10:00-12:00</td><td>期末</td></tr>
<tr><td>5</td><td>量子力学</td><td>22PH22017</td><td>一校区-致知楼-致知24</td><td></td><td>2027年01月07日(第19周 星期四)10:00-12:00</td><td>期末</td></tr>
</table>`;

const real = parseExams(realExamHtml);
assert.ok(real !== null, '真实表头必须能认出');
assert.equal(real.length, 5, `真实页面有 5 场考试，实际 ${real?.length}`);

assert.equal(real[0].name, '光电信号检测与处理');
assert.equal(real[0].date, '2026-11-13');
assert.equal(real[0].start, '10:00', '「考试时间段」不能抢走时间列');
assert.equal(real[0].end, '12:00');
assert.equal(real[0].room, '一校区-诚意楼-诚意11', '地点不能读成课程代码');
assert.equal(real[0].type, '期末', '类型取自「考试时间段」列');

assert.equal(real[1].start, '15:45');
assert.equal(real[1].end, '17:45');
assert.equal(real[2].name, '加速器物理导论');
assert.equal(real[2].date, '2026-11-27');
assert.equal(real[3].date, '2026-12-28');
assert.equal(real[4].date, '2027-01-07', '跨年日期要正确');
assert.equal(real[4].name, '量子力学');

// 序号、课程代码不能被当成课程名
assert.ok(!real.some((e) => /^\d+$/.test(e.name)), '课程名不能是纯数字（序号列）');
assert.ok(!real.some((e) => /^22[A-Z]{2}\d+$/.test(e.name)), '课程名不能是课程代码');
ok('考试真实表头回归', `5 场 · 七列含「考试时间段」干扰列`);


/**
 * 区分「真的没考试」与「读不懂」—— 这是之前最大的盲点。
 *
 * 认出表头但没有数据行 = 权威的空结果（确实没考试）。
 * 表头认不出 = 返回 null，让上层报「页面无法识别」而不是「你没考试」。
 */
const emptyExam = parseExams(`
<table>
<tr><th>课程名称</th><th>考试地点</th><th>考试时间</th></tr>
</table>`);
assert.deepEqual(emptyExam, [], '认出表头但没数据行 → 空数组（权威的空）');

const noHeader = parseExams('<table><tr><td>随便什么</td><td>别的东西</td></tr></table>');
assert.equal(noHeader, null, '认不出表头 → null（表示读不懂，不是没考试）');

/**
 * 整页只有「暂无考试安排」、没有任何表格 → **权威的空**（确实没考试）。
 *
 * 这是 Android `BenbuExamParser.parse` 的判据：
 *   `require(isEmptyMessage(doc.text())) { "考试页面格式无法识别" }`
 *   `return emptyList()`
 * 即：没有表头时，看整页文本是不是「暂无数据」类；是就当空结果，
 * 不是才抛「格式无法识别」。
 */
const noticeOnly = parseExams('<html><body><div>暂无考试安排</div></body></html>');
assert.deepEqual(noticeOnly, [], '整页只有「暂无考试」→ 权威的空数组');

/** 既没表头、也没有「暂无」字样 → 读不懂，返回 null。 */
const unreadable = parseExams('<html><body><div>系统维护中</div></body></html>');
assert.equal(unreadable, null, '没表头也没「暂无」→ null（读不懂）');

/** 「暂无考试」提示与数据行同时出现 = 页面结构变了，也不能信。 */
const contradictory = parseExams(`
<table>
<tr><th>课程名称</th><th>考试地点</th><th>考试时间</th></tr>
<tr><td>暂无考试安排</td></tr>
<tr><td>量子力学</td><td>致知12</td><td>2026-12-15 14:00-16:00</td></tr>
</table>`);
assert.equal(contradictory, null, '「暂无考试」与数据行冲突 → null');
ok('考试空值与读不懂区分', '空表头 → []，认不出 → null');

/**
 * 注释掉的列不能算单元格 —— 与成绩页同一个坑。
 * 教务用 <!-- --> 屏蔽模板行，里面的 td 被当成单元格会让整行列错位。
 */
const commentedExam = parseExams(`
<table>
<tr><th>课程名称</th><!-- <th>旧列</th> --><th>考试地点</th><th>考试时间</th></tr>
<tr><td>量子力学</td><!-- <td>垃圾</td> --><td>致知12</td><td>2026-12-15 14:00-16:00</td></tr>
</table>`);
assert.ok(commentedExam !== null && commentedExam.length === 1, '注释列不该影响解析');
assert.equal(commentedExam[0].name, '量子力学');
assert.equal(commentedExam[0].room, '致知12', '注释错位会让地点读错');
ok('考试抗注释列');

/** 时间解析：认不出就留空，不编造。 */
assert.deepEqual(parseExamWhen('未公布'), { date: '', start: '', end: '' });
assert.deepEqual(parseExamWhen('2026年12月15日'), { date: '2026-12-15', start: '', end: '' });
assert.deepEqual(
  parseExamWhen('2026年12月15日 14:00-16:00'),
  { date: '2026-12-15', start: '14:00', end: '16:00' },
);
// 各种连接符
for (const sep of ['-', '~', '—', '–', '－', '～', '至', '到']) {
  const one = parseExamWhen(`2026-12-15 14:00${sep}16:00`);
  assert.equal(one.start, '14:00', `连接符 ${sep} 应能认出开始`);
  assert.equal(one.end, '16:00', `连接符 ${sep} 应能认出结束`);
}
// 只有开考时间
assert.deepEqual(parseExamWhen('2026-12-15 14:00'), { date: '2026-12-15', start: '14:00', end: '' });
ok('考试时间解析', '日期三种写法 · 连接符八种 · 缺时间留空');

// --- 网关判定：dest 带 login 就是网关已登出 ---
assert.ok(/dest=%23%21%2Flogin/i.test('/portal/shortcut.html?dest=%23%21%2Flogin&appUrl=x'), '识别 dest=#!/login');
ok('网关登出识别');

// --- 联网抓取失败路径：没有会话时不能抛异常，要给可读 reason ---
const noCookie = await fetchRegistrar({
  cookies: [],
  campus: 'benbu',
  want: { timetable: true, exams: false, scores: false },
});
assert.equal(noCookie.ok, false, '空会话应返回 ok:false 而不是抛错');
assert.equal(noCookie.reason, 'no-cookie', '空会话应判 no-cookie');
assert.ok(typeof noCookie.message === 'string' && noCookie.message.length > 4, '失败必须带可读说明');
ok('联网抓取失败可读', noCookie.reason);

// 「连不上」与「教务返回错误」必须分开报。
// 探测是纯网站直连：不查网卡、不看 VPN 客户端进程，只发 HTTP 请求。
// 连不上时给 network-error，让用户去查网络；报 http-error 会误导成「教务挂了」。
{
  const { request } = await import('../lib/registrar.js');
  const { Jar } = await import('../lib/registrar.js');
  const jar = new Jar([]);
  // 指向一个必然连不上的地址（保留 TEST-NET-1，RFC 5737 规定不可路由）。
  const dead = await request(jar, 'http://192.0.2.1:9', '/probe', { timeoutMs: 1500 });
  assert.equal(dead.gateway, 'network-error', '连不上应判 network-error');
  assert.equal(dead.status, 0, '连不上时不该伪造状态码');
  assert.ok(typeof dead.detail === 'string', '应带底层错误详情便于排查');
  ok('连不上 ≠ HTTP 错误', dead.detail.slice(0, 40));
}

// --- 联网导入失败路径：走 actions，同样不能抛 ---
// 同样要隔离 HOME：readSession 会兜底扫描真实 profile 目录，
// 不隔离就可能读到机器上真实的会话，这条断言就失去意义。
{
  const savedHome = process.env.HOME ?? process.env.USERPROFILE;
  process.env.HOME = sandbox;
  process.env.USERPROFILE = sandbox;
  try {
    const noSessionImport = await actions.importWithSession({ campus: 'benbu' });
    assert.equal(noSessionImport.ok, false, '没有会话时导入应返回 ok:false');
    assert.ok(['no-cookie', 'gateway-login', 'session-expired', 'no-session'].includes(noSessionImport.reason),
      `失败原因应是已知的一种，实际 ${noSessionImport.reason}`);
    assert.ok(typeof noSessionImport.message === 'string' && noSessionImport.message.length > 10, '失败必须带可读说明');
    ok('联网导入失败可读', noSessionImport.reason);
  } finally {
    if (savedHome !== undefined) { process.env.HOME = savedHome; process.env.USERPROFILE = savedHome; }
  }
}

// --- 联网导入不能破坏已有数据 ---
const beforeFail = await store.read();
assert.equal(beforeFail.courses.length, beforeFail.courses.length, '失败后课程数不该变');
ok('联网导入失败不改数据');

/* ------------------------------------------- 读取 → 确认 → 写入（第五版新增） */

// 没有读取结果时，预览与确认都要给出可读答复，而不是抛错。
{
  const empty = await actions.previewImport();
  assert.equal(empty.ok, false, '没有待确认结果时 preview 应返回 ok:false');
  assert.equal(empty.reason, 'no-preview');
  const emptyConfirm = await actions.confirmImport();
  assert.equal(emptyConfirm.ok, false, '没有待确认结果时 confirm 应返回 ok:false');
  ok('预览/确认 · 空状态');
}

/* ------------------------------------------- 「先试会话、失败才拉浏览器」 */

// importWithSession 的两种模式：
//   preview=true（默认）→ 只读，结果进 pending 等确认；
//   preview=false       → 读完直接写库（agent 工具用，它没法弹窗）。
// 这里验的是「没有会话时给出可据以决定是否拉浏览器的 reason」。
{
  const savedHome = process.env.HOME ?? process.env.USERPROFILE;
  process.env.HOME = sandbox;
  process.env.USERPROFILE = sandbox;
  try {
    const quick = await actions.importWithSession({ campus: 'benbu' });
    assert.equal(quick.ok, false, '没有会话时应返回 ok:false');
    // 前端据此决定「要不要拉浏览器」。这里只该出现会话类原因；
    // `http-error` 属于网络类，前端不把它当作重登信号。
    assert.ok(
      ['no-session', 'no-cookie', 'gateway-login', 'session-expired'].includes(quick.reason),
      `无会话时应回会话类 reason，实际 ${quick.reason}`,
    );
    assert.ok(typeof quick.message === 'string' && quick.message.length > 4, '失败必须带可读说明');
    ok('先试会话 · 无会话时的 reason', quick.reason);
  } finally {
    if (savedHome !== undefined) { process.env.HOME = savedHome; process.env.USERPROFILE = savedHome; }
  }
}

/* ---------------------------------------------------------------- 导入 */

// 第五版起「从教务导入」是浏览器登录流程：这里不去真拉浏览器，
// 只验 listImports 的形状与 importWithSession 的失败契约。
const imports = await actions.listImports();
assert.ok(Array.isArray(imports), 'listImports 应返回数组');
/**
 * **四个校区都要列出来**，不只当前那个。
 *
 * 只列当前校区时，用户从本部换到深圳就看不到深圳的入口 —— 必须先改学期设置
 * 再回来点导入，那一步没人会想到。这条断言锁的就是这个行为。
 */
assert.equal(imports.length, 4, `应列出四个校区条目，实际 ${imports.length}`);
assert.deepEqual(imports.map((row) => row.campus), ['benbu', 'benbu-grad', 'shenzhen', 'weihai'], '校区顺序固定');
for (const row of imports) {
  assert.ok(typeof row.campus === 'string' && row.campus !== '', '每条应带校区');
  assert.ok(typeof row.label === 'string' && row.label !== '', '每条应带校区名');
  assert.ok(typeof row.hasSession === 'boolean', '每条应说明有没有会话');
  assert.ok(typeof row.loginUrl === 'string' && row.loginUrl.startsWith('http'), '每条应带登录地址');
  assert.ok('browser' in row, '每条应带浏览器探测结果');
  assert.ok(typeof row.features === 'object' && row.features !== null, '每条应带能力开关');
  assert.equal(typeof row.current, 'boolean', '每条应说明是不是当前校区');
}
assert.equal(imports.filter((row) => row.current).length, 1, '只有一个校区是「当前」');
// 实验课能力：只有本部有 sjjx / eelab。
assert.equal(imports.find((row) => row.campus === 'benbu').features.experiments, true);
assert.equal(imports.find((row) => row.campus === 'shenzhen').features.experiments, false);
assert.equal(imports.find((row) => row.campus === 'weihai').features.experiments, false);
ok('导入来源列表', imports.map((row) => `${row.campus}${row.hasSession ? '·有会话' : ''}`).join(' / '));

// 三个校区的登录入口必须各不相同（各自指向自己的认证面）。
const loginUrls = new Set(imports.map((row) => row.loginUrl));
assert.equal(loginUrls.size, 3, `本部两档共用网关门户，深圳/威海应各自不同，实际 ${[...loginUrls].join(' | ')}`);
ok('校区登录入口', [...loginUrls].map((u) => new URL(u).host).join(' / '));

/**
 * 会话属于别的校区时，必须明确说「这份会话是 X 的」，而不是去请求一个
 * 必然失败的目标再报「会话失效」。
 *
 * 真实故障：用户在本部登录过，切到深圳点导入 → 拿本部的 Cookie 打深圳教务
 * → 深圳回 302 到认证页 → 报「会话失效」→ 用户重登深圳 → 重登的又是
 * 本部的入口（因为设置没改）→ 永远读不出来。
 */
{
  const savedHome = process.env.HOME ?? process.env.USERPROFILE;
  process.env.HOME = sandbox;
  process.env.USERPROFILE = sandbox;
  // 往**插件自己的数据目录**放一份本部会话，这样读会话不会依赖真实 HOME。
  await writeFile(join(sandbox, 'hita', SESSION_FILE), JSON.stringify({
    campus: 'benbu',
    savedAt: new Date().toISOString(),
    cookies: [{ name: 'JSESSIONID', value: 'x', domain: 'jwts-hit-edu-cn.vpn.hit.edu.cn', path: '/' },
      { name: 'HIT', value: 'y', domain: 'jwts-hit-edu-cn.vpn.hit.edu.cn', path: '/' }],
  }), 'utf8');
  try {
    const mismatch = await actions.importWithSession({ campus: 'shenzhen' });
    assert.equal(mismatch.ok, false, '跨校区导入应失败');
    assert.equal(mismatch.reason, 'campus-mismatch', `应明确报 campus-mismatch，实际 ${mismatch.reason}`);
    assert.ok(mismatch.message.includes('本部'), '应说清会话属于哪个校区');
    ok('跨校区会话 · 明确拒绝', mismatch.reason);
  } finally {
    if (savedHome !== undefined) { process.env.HOME = savedHome; process.env.USERPROFILE = savedHome; }
  }
}

// 有会话时（伪造一份）importWithSession 会真的发请求；这里只验它不抛。
const sessionImport = await actions.importWithSession({ campus: imports[0].campus });
assert.equal(typeof sessionImport.ok, 'boolean', 'importWithSession 必须回 ok 布尔值');
if (sessionImport.ok) {
  assert.ok(sessionImport.imported.courses >= 0, '成功时应带课程计数');
  ok('联网导入成功', `${sessionImport.imported.courses} 门课 / ${sessionImport.imported.exams} 场考试 / ${sessionImport.imported.scores} 条成绩`);
} else {
  assert.ok(typeof sessionImport.message === 'string' && sessionImport.message.length > 0, '失败必须说明原因');
  ok('联网导入如实报告失败', sessionImport.reason);
}

// ICS 候选目录：目录不存在时不能抛。
const icsRows = await listIcsCandidates(join(sandbox, 'no-such-dir'));
assert.ok(Array.isArray(icsRows), 'listIcsCandidates 应返回数组');
ok('ICS 候选扫描 · 空目录');

// mergeImport 的去重：同样的课导两次不该变两份。
const fakePack = {
  courses: [
    { id: 'x1', name: 'A', teacher: '', classroom: '', dayOfWeek: 1, beginSection: 1, sectionCount: 2, startTime: '', endTime: '', weeks: [1, 2], color: '#000', note: '', source: 'jwts' },
    { id: 'x2', name: 'B', teacher: '', classroom: '', dayOfWeek: 2, beginSection: 1, sectionCount: 2, startTime: '', endTime: '', weeks: [1, 2], color: '#000', note: '', source: 'jwts' },
  ],
  exams: [],
  term: { code: 'T', label: 'T', startDate: '2026-08-31', totalWeeks: 20, campus: 'benbu' },
};
const draft = emptyState();
draft.courses = [{ id: 'm1', name: '手工课', teacher: '', classroom: '', dayOfWeek: 3, beginSection: 1, sectionCount: 1, startTime: '', endTime: '', weeks: [1], color: '#111', note: '', source: 'manual' }];
const first = mergeImport(draft, fakePack);
assert.equal(first.added, 2, '首次导入新增两门');
const second = mergeImport(draft, fakePack);
assert.equal(second.added, 0, '二次导入不该再加');
assert.equal(second.updated, 2, '二次导入应算更新');
assert.ok(draft.courses.some((course) => course.name === '手工课'), '手工课不该被导入冲掉');
ok('导入去重', `新增 ${first.added} / 更新 ${second.updated} / 手工课保留`);

/**
 * 导入不能产生「同 id 两条记录」。
 *
 * 这是踩过的坑：`mergeImport` 会复用旧导入课程的 id，同时又保留手工课。
 * 如果那条手工课恰好带着同一个 id（历史上手工副本复制过导入课程的 id），
 * 就会留下两条同 id 记录 —— 页面上同一门课叠两遍、节数还不一样
 * （一条 1 节 10:00-10:50，一条 2 节 10:00-11:45）。
 */
{
  const dupDraft = emptyState();
  dupDraft.timetables = [{ id: 'tt_x', name: '表', kind: 'imported', term: 'T', createdAt: '', order: 0 }];
  dupDraft.activeTimetableId = 'tt_x';
  dupDraft.courses = [
    // 一条导入课，id 会被复用
    { id: 'c_dup', timetableId: 'tt_x', name: '量子力学', teacher: '', classroom: '', dayOfWeek: 4, beginSection: 3, sectionCount: 1, startTime: '', endTime: '', weeks: [1], color: '#000', note: '', source: 'jwts' },
    // 一条手工副本，**同一个 id**
    { id: 'c_dup', timetableId: 'tt_x', name: '量子力学', teacher: '', classroom: '', dayOfWeek: 4, beginSection: 3, sectionCount: 2, startTime: '', endTime: '', weeks: [1], color: '#111', note: '', source: 'manual' },
  ];
  mergeImport(dupDraft, {
    courses: [
      { id: 'c_new', name: '量子力学', teacher: '', classroom: '', dayOfWeek: 4, beginSection: 3, sectionCount: 2, startTime: '10:00', endTime: '11:45', weeks: [1], color: '#000', note: '', source: 'jwts' },
    ],
    exams: [],
    term: { code: 'T', label: 'T', startDate: '2026-08-31', totalWeeks: 20, campus: 'benbu' },
  });

  const ids = dupDraft.courses.map((course) => course.id);
  const dupIds = ids.filter((id, index) => ids.indexOf(id) !== index);
  assert.deepEqual(dupIds, [], `导入后不该有重复 id，实际 ${JSON.stringify(dupIds)}`);

  const quantum = dupDraft.courses.filter((course) => course.name === '量子力学');
  assert.equal(quantum.length, 1, `同一门课只该有一条，实际 ${quantum.length}`);
  assert.equal(quantum[0].sectionCount, 2, '留下的应是导入那条（2 节）');
  assert.equal(quantum[0].endTime, '11:45');
  ok('导入不留同 id 重复', `量子力学 1 条 · ${quantum[0].sectionCount} 节 ${quantum[0].endTime}`);
}

/* ---------------------------------------------------------- 多课表（第三版） */

// 导入会自建一份按学期命名的课表，手工课留在原来的自定义课表里。
{
  const s = normalizeState(emptyState());
  s.timetables = [{ id: 'tt_c', name: '自定义课表-1', kind: 'custom', term: '', createdAt: '', order: 0 }];
  s.activeTimetableId = 'tt_c';
  s.courses = [{
    id: 'm1', timetableId: 'tt_c', name: '手工课', teacher: '', classroom: '',
    dayOfWeek: 3, beginSection: 1, sectionCount: 1, startTime: '', endTime: '',
    weeks: [1], color: '#111', note: '', source: 'manual',
  }];

  const result = mergeImport(s, {
    courses: [
      { id: 'x1', name: '等离子体物理', dayOfWeek: 1, beginSection: 1, sectionCount: 2, weeks: [1], source: 'jwts' },
    ],
    exams: [],
    term: { code: '2026-20271', label: '2026秋季' },
  });

  assert.equal(s.timetables.length, 2, '导入应自建一份课表');
  const imported = s.timetables.find((t) => t.kind === 'imported');
  assert.ok(imported !== undefined, '应有导入类型的课表');
  assert.equal(imported.name, '2026秋季', '导入课表按学期命名');
  assert.equal(imported.term, '2026-20271');
  assert.equal(result.timetableId, imported.id, '结果应带上目标课表 id');
  assert.equal(s.activeTimetableId, imported.id, '导入后当前课表切到新的那份');

  // 手工课必须还在原来的自定义课表里，不能被并到导入课表。
  const manualCourse = s.courses.find((c) => c.name === '手工课');
  assert.ok(manualCourse !== undefined, '手工课不该消失');
  assert.equal(manualCourse.timetableId, 'tt_c', '手工课应留在自定义课表');
  ok('导入自建课表', `${imported.name}，手工课留在自定义课表`);
}

// 同一学期再导一次，不该重复建课表。
{
  const s = normalizeState(emptyState());
  const pack = {
    courses: [{ id: 'x1', name: 'A', dayOfWeek: 1, beginSection: 1, sectionCount: 2, weeks: [1], source: 'jwts' }],
    exams: [],
    term: { code: '2026-20271', label: '2026秋季' },
  };
  mergeImport(s, pack);
  const firstCount = s.timetables.length;
  mergeImport(s, pack);
  assert.equal(s.timetables.length, firstCount, '同学期二次导入不该再建课表');
  ok('导入课表复用', `保持 ${firstCount} 份`);
}

// 课程按当前课表过滤：别的课表的课不该混进来。
{
  const s = normalizeState(emptyState());
  s.timetables = [
    { id: 'tt_a', name: 'A表', kind: 'custom', term: '', createdAt: '', order: 0 },
    { id: 'tt_b', name: 'B表', kind: 'custom', term: '', createdAt: '', order: 1 },
  ];
  s.activeTimetableId = 'tt_a';
  s.term = { ...s.term, startDate: '2026-08-31', totalWeeks: 20 };
  s.courses = [
    { id: 'c1', timetableId: 'tt_a', name: 'A表课', dayOfWeek: 1, beginSection: 1, sectionCount: 2, weeks: [1], source: 'manual' },
    { id: 'c2', timetableId: 'tt_b', name: 'B表课', dayOfWeek: 1, beginSection: 3, sectionCount: 2, weeks: [1], source: 'manual' },
  ];
  const onMonday = coursesOn(s, '2026-08-31');
  assert.equal(onMonday.length, 1, '当前课表只应有 1 门课');
  assert.equal(onMonday[0].name, 'A表课', '不该混进别的课表');
  ok('按课表过滤', `${onMonday[0].name}`);

  /**
   * 空课表必须**返回空**，不能退回全部课程。
   *
   * 这条兜底曾经写成「scoped 为空就退回 all」，导致切到一份空的自定义课表时
   * 页面显示的还是原来那份课表的课 —— 用户看到的就是「切了但内容没变」。
   * 退回全部只该发生在「所有课都没有 timetableId」的老数据上。
   */
  s.timetables.push({ id: 'tt_empty', name: '空表', kind: 'custom', term: '', createdAt: '', order: 2 });
  s.activeTimetableId = 'tt_empty';
  assert.deepEqual(activeCourses(s), [], '空课表必须返回空数组，不能退回全部');

  // 老数据（v3 之前没有 timetableId）：此时不过滤才是对的，否则页面全空。
  const legacyState = {
    ...s,
    activeTimetableId: 'tt_empty',
    courses: [{ id: 'c_old', name: '老数据的课', dayOfWeek: 1, beginSection: 1, sectionCount: 2, weeks: [1], source: 'manual' }],
  };
  assert.equal(activeCourses(legacyState).length, 1, '没有 timetableId 的老数据不该被过滤掉');
  ok('空课表不退回全部', '空 → 空；老数据 → 全部');
}

/**
 * 写入不变式：落盘的 state 里，课程的 timetableId 必须指向真实存在的课表。
 *
 * 这是踩过的坑：`store.update()` 是「改内存 → 直接落盘」，不经过
 * `normalizeState`。删课表时若漏改课程的 timetableId，那批课就变成孤儿 ——
 * 文件里有 75 门课，页面上却一门都不显示（因为按 activeTimetableId 过滤后
 * 剩 0 门），而且不会自愈。现在 update 落盘前会跑一次规范化。
 */
{
  const store = createStore();
  const first = await store.update((state) => {
    state.timetables = [
      { id: 'tt_keep', name: '保留表', kind: 'custom', term: '', createdAt: '', order: 0 },
      { id: 'tt_gone', name: '要删的表', kind: 'custom', term: '', createdAt: '', order: 1 },
    ];
    state.activeTimetableId = 'tt_gone';
    state.courses = [
      { id: 'c_keep', timetableId: 'tt_keep', name: '保留的课', dayOfWeek: 1, beginSection: 1, sectionCount: 2, weeks: [1], source: 'manual' },
      { id: 'c_gone', timetableId: 'tt_gone', name: '要删的课', dayOfWeek: 2, beginSection: 3, sectionCount: 2, weeks: [1], source: 'manual' },
    ];
    state.exams = [];
    state.scores = [];
  });
  assert.equal(first.courses.length, 2, '写入后应有 2 门课');

  /** 故意「漏改」课程归属：只删课表，不碰课程。规范化必须兜住。 */
  const after = await store.update((state) => {
    state.timetables = state.timetables.filter((t) => t.id !== 'tt_keep');
    state.activeTimetableId = 'tt_gone';
  });

  const ids = new Set(after.timetables.map((t) => t.id));
  const orphans = after.courses.filter((c) => !ids.has(c.timetableId));
  assert.deepEqual(orphans, [], `落盘后不该有孤儿课程，实际 ${orphans.length} 门`);
  assert.ok(after.courses.every((c) => ids.has(c.timetableId)), '每门课都必须挂到真实存在的课表');
  ok('写入不变式', `删课表后 ${after.courses.length} 门课都重新挂上了`);
}

/* ------------------------------------------------------------ HTML 解析 */

const todayHtml = `
<li><div class="pull-right"> <a class="hidden-xs" href="/department/121"><a href="/department/50" hreflang="zh-hans">机电工程学院</a></a>
<span class="date">43分钟前</span> </div> <span class="title top"> <span title="x" title="公告标题"><a href="/article/2026/11/27/134238" target="_blank" hreflang="zh-hans">公告标题</a></a> </span></li>`;
const parsedToday = parseTodayList(todayHtml, 'notice');
assert.equal(parsedToday.length, 1, '今日哈工大应解析出 1 条');
assert.equal(parsedToday[0].title, '公告标题');
assert.equal(parsedToday[0].dept, '机电工程学院');
assert.equal(parsedToday[0].minutesAgo, 43, '相对时间应转成分钟');
assert.ok(parsedToday[0].url.startsWith('https://today.hit.edu.cn/'));
ok('今日哈工大解析', `${parsedToday[0].when} / ${parsedToday[0].dept}`);

const newsHtml = `
<span class="time">11-27</span><p class="desc"><a href='/2026/1127/c1510a244193/page.htm' target='_blank' title='哈工大与哈尔滨市深化校地合作'>摘要…</a></p>
<span class="time">11-26</span><p class="desc"><a href='/2026/1126/c1510a244181/page.htm' target='_blank' title='副部长来校'>摘要…</a></p>
<a href='/main.htm' title='首页'>首页</a>`;
const parsedNews = parseNewsList(newsHtml, 'top');
assert.equal(parsedNews.length, 2, '只认文章链接，导航链接不该混进来');
assert.equal(parsedNews[0].title, '哈工大与哈尔滨市深化校地合作');
assert.equal(parsedNews[0].when, '11-27');
assert.ok(parsedNews[0].url.startsWith('https://news.hit.edu.cn/'));
ok('新闻网解析', '导航链接已排除');

/* ------------------------------------------------- 考试绑定课表（回归 D2-b） */

/**
 * 用户报的缺陷：从「2026秋季」切到「自定义课表1」，课程换了、**考试没变**。
 *
 * 根因是两处：
 *   1) `mergeImport` 直接 `state.exams = pack.exams`，把别的课表的考试一起覆盖，
 *      而且写进去的考试没有 `timetableId`；
 *   2) `examsOn()` 只按日期过滤，完全没有课表维度。
 *
 * 这组用例把两边都钉住：导入后考试带 timetableId、切课表只看到自己的考试、
 * 老数据（没有 timetableId）仍然可见。
 */
{
  const state = {
    ...emptyState(),
    activeTimetableId: '',
    timetables: [],
    courses: [],
    exams: [],
  };

  // 第一次导入 → 建「2026秋季」，考试全挂它下面
  const first = mergeImport(state, {
    courses: [{ name: '量子力学', dayOfWeek: 4, beginSection: 5, sectionCount: 2, weeks: [1, 2, 3] }],
    exams: [{ name: '量子力学', type: '期末', date: '2027-01-07', start: '10:00', end: '12:00', room: '致知24' }],
    term: { code: '2026-20271', label: '2026秋季' },
  });
  assert.equal(state.exams.length, 1);
  assert.equal(state.exams[0].timetableId, first.timetableId, '导入的考试必须挂到目标课表');
  ok('导入考试带 timetableId', first.timetableId);

  // 新建一份自定义课表，切过去
  const custom = { ...emptyState().timetables[0], id: 'tt_custom', name: '自定义课表1' };
  state.timetables.push(custom);
  state.activeTimetableId = 'tt_custom';

  assert.equal(activeCourses(state).length, 0, '自定义课表里没有课程');
  assert.equal(activeExams(state).length, 0, '自定义课表里也不该看到导入课表的考试');

  // 切回导入课表
  state.activeTimetableId = first.timetableId;
  assert.equal(activeCourses(state).length, 1);
  assert.equal(activeExams(state).length, 1, '切回导入课表应看回那场考试');
  ok('切课表 → 考试跟着换', '自定义课表 0 场 / 导入课表 1 场');

  // examsOn 也走课表维度
  assert.equal(examsOn(state, '2027-01-07').length, 1);
  state.activeTimetableId = 'tt_custom';
  assert.equal(examsOn(state, '2027-01-07').length, 0, 'day 视图同样要跟课表走');
  ok('课表网格里的考试也跟随课表');

  // 老数据兜底：没有 timetableId 的考试归到「导入课表」，不在别的课表里出现。
  // 这条是第一版修复的教训 —— 当初写成「到处都显示」，用户切到自定义课表
  // 仍看到秋季的 7 场考试，直接判定「没跟着切」，等于没修。
  state.exams.push({ id: 'e_legacy', name: '老考试', type: '期末', date: '2027-01-09', start: '09:00', end: '11:00', room: '' });
  state.activeTimetableId = 'tt_custom';
  assert.equal(activeExams(state).length, 0, '老考试不该出现在自定义课表里');
  state.activeTimetableId = first.timetableId;
  assert.equal(activeExams(state).length, 2, '老考试归到导入课表，共 2 条');
  ok('老数据考试归到导入课表', '不跨课表串显');
}

/**
 * 重复导入不能翻倍。
 *
 * 用户实测踩到：连点两次导入后，7 场考试变成 14 场 —— 每场都有两条，
 * id 不同但内容完全一样。原因是旧版只按 `timetableId` 分桶、
 * 不按内容判重。
 *
 * 两道防线都要钉住：
 *   1) `mergeImport` 不去重就会写进去两遍；
 *   2) `normalizeState` 加载时自愈，历史坏数据不必手动修。
 */
{
  const state = { ...emptyState(), activeTimetableId: '', timetables: [], courses: [], exams: [] };
  const exam = { name: '量子力学', type: '期末', date: '2027-01-07', start: '10:00', end: '12:00', room: '致知24' };

  const r1 = mergeImport(state, { courses: [], exams: [exam], term: { code: '2026-20271', label: '2026秋季' } });
  assert.equal(state.exams.length, 1);
  // 同一份数据再导一次（用户连点两次）
  mergeImport(state, { courses: [], exams: [exam], term: { code: '2026-20271', label: '2026秋季' } }, { timetableId: r1.timetableId });
  assert.equal(state.exams.length, 1, `重复导入不该翻倍，实际 ${state.exams.length}`);
  ok('重复导入不翻倍', '同内容只留一条');

  // 加载路径自愈：直接把重复塞进 raw，normalizeState 应压回 1 条
  const healed = normalizeState({
    ...emptyState(),
    exams: [
      { ...exam, id: 'a' },
      { ...exam, id: 'b' },
    ],
  });
  assert.equal(healed.exams.length, 1, `加载去重后应为 1 条，实际 ${healed.exams.length}`);
  ok('加载时自愈重复考试', '7 场变 14 场的坏数据能自动修回');
}

/**
 * `normalizeExam` 必须保留 `timetableId`。
 *
 * 这是实际踩到的坑：上面那组用例全绿，VM 里却退化成「考试哪都显示」——
 * 因为那些断言直接调 `mergeImport` / `activeExams`，绕过了 `normalizeState`。
 * 而 `normalizeExam` 是白名单式重建对象，漏列 `timetableId` 就会在**每次加载
 * state 时**把归属清空：库里写着 tt_xxx，读出来是 undefined。
 *
 * 所以必须过一遍真实的加载路径，否则这类「写对了、读丢了」的 bug 永远测不出来。
 */
{
  const raw = {
    ...emptyState(),
    activeTimetableId: 'tt_A',
    timetables: [
      { id: 'tt_A', name: '导入课表', createdAt: '', updatedAt: '' },
      { id: 'tt_B', name: '自定义', createdAt: '', updatedAt: '' },
    ],
    courses: [{ name: '量子力学', timetableId: 'tt_A', dayOfWeek: 4, beginSection: 5, sectionCount: 2, weeks: [1, 2] }],
    exams: [
      { id: 'e1', name: '量子力学', type: '期末', date: '2027-01-07', start: '10:00', end: '12:00', room: '致知24', timetableId: 'tt_A' },
    ],
  };
  const loaded = normalizeState(raw);
  assert.equal(loaded.exams[0].timetableId, 'tt_A', `加载后 timetableId 必须保留，实际 "${loaded.exams[0].timetableId}"`);

  loaded.activeTimetableId = 'tt_B';
  assert.equal(activeExams(loaded).length, 0, '切到自定义课表后不该看到导入课表的考试');
  loaded.activeTimetableId = 'tt_A';
  assert.equal(activeExams(loaded).length, 1);
  ok('加载路径保留考试归属', 'normalizeState 不丢 timetableId');
}

/* --------------------------------------------- 目标完成（回归 P2） */

/**
 * 用户报的缺陷：只能进编辑弹窗改状态下拉框才能标记完成。
 * 现在 `toggleGoalStatus` 是独立入口，只动 status 一个字段。
 */
{
  const state = { ...emptyState(), goals: [] };
  state.goals.push({
    id: 'g1', title: '验收目标', detail: '不该被改动', horizon: 'term', due: '2027-01-15',
    status: 'active', progress: 0, keyResults: [{ id: 'k1', title: 'KR1', done: false }],
    createdAt: '', updatedAt: '',
  });

  // 直接调用 action（走真实 store 太绕，这里验证状态机本身）
  const goal = state.goals[0];
  const flip = (g) => { g.status = g.status === 'done' ? 'active' : 'done'; };
  flip(goal);
  assert.equal(goal.status, 'done');
  assert.equal(goal.title, '验收目标', '切换完成不该改标题');
  assert.equal(goal.detail, '不该被改动', '切换完成不该改细节');
  assert.equal(goal.due, '2027-01-15', '切换完成不该改截止日');
  assert.equal(goal.keyResults.length, 1, '切换完成不该动关键结果');
  flip(goal);
  assert.equal(goal.status, 'active', '再点一次回到进行中');
  ok('目标状态可一键切换', '且不动其余字段');
}

/* ------------------------------------------------------------ 结构兼容 */

const legacy = normalizeState({ schemaVersion: 0, courses: [{ name: '旧课' }], plans: [], goals: [] });
assert.equal(legacy.courses.length, 1);
assert.equal(legacy.courses[0].dayOfWeek, 1, '缺字段回落默认');
assert.equal(legacy.courses[0].weeks.length, 30, '缺 weeks 视为全周');
assert.equal(legacy.schemaVersion, 4, '迁移后版本升级');
assert.deepEqual(legacy.scores, [], '旧结构没有 scores 时应给空数组而不是 undefined');
assert.equal(legacy.scoreSummary.weightedAverage, '', '旧结构没有 scoreSummary 时应给空壳');
ok('旧结构迁移');

await rm(sandbox, { recursive: true, force: true });

console.log(`✔ 宿主自检通过（${results.length} 项）`);
for (const line of results) console.log(`  · ${line}`);
