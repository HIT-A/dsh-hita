/**
 * 自检：选课建议（只读）。
 *
 * 覆盖：
 * 1. 选课模块响应解析：学期 / 选课池 / 课程页 / 时间（pkjgmx 与结构化 sksjList）；
 * 2. 校区楼栋映射：同楼 / 未知 / 跨校区，未知不当作同楼；
 * 3. 冲突检测：已有课程、已选课程、考试、周次不相交、服务端冲突标记；
 * 4. 建议排序：缺口优先、硬过滤冲突、余量提示、跨校区提示、学分效率；
 * 5. 本地假教务端到端：请求方法 / 表单 / 头 / Cookie 回存 / 失败分级；
 * 6. 关键：整个过程没有提交选课的请求。
 *
 * 真实教务未实测；本自检只证明解析与排序逻辑正确、失败能说清原因。
 */

import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { emptyState, normalizeState } from '../lib/store.js';
import {
  parseSelectionTerm, parseSemester, parseSelectionPools, parseWeeks,
  parseWeekday, parseScheduleFragment, parseMeetings, parseCatalogPage, fetchSelection,
} from '../lib/selection.js';
import {
  buildingOf, locationRelation, sameBuilding, distanceMeters, normalizeCampusKey,
} from '../lib/campus-map.js';
import {
  weeksOverlap, slotsConflict, conflictsWith, conflictsInWeek, occupiedSlots,
  selectedSlots, filterCandidates, advise,
} from '../lib/advising.js';
import { buildToolDefs } from '../lib/tools.js';

let pass = 0;
let fail = 0;
function check(label, actual, expected) {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  if (ok) { pass += 1; console.log(`  ✓ ${label}`); }
  else { fail += 1; console.log(`  ✗ ${label}\n      期望 ${JSON.stringify(expected)}\n      实际 ${JSON.stringify(actual)}`); }
}
function must(label, condition, detail = '') {
  if (condition) { pass += 1; console.log(`  ✓ ${label}${detail ? `（${detail}）` : ''}`); }
  else { fail += 1; console.log(`  ✗ ${label}${detail ? `\n      ${detail}` : ''}`); }
}

/* ---------------------------------------------------------- 1. 解析 */

console.log('=== 1. 选课学期 / 池 / 周次 ===');
const term = parseSelectionTerm('{"p_xn":"2026-2027","p_xq":"1","p_dqxn":"2025-2026","p_dqxq":"3"}');
check('选课学期优先 p_xn/p_xq', term, { yearCode: '2026-2027', termCode: '1', code: '2026-20271' });
check('选课学期回退 p_dq*', parseSelectionTerm('{"content":{"p_xn":"","p_xq":"","p_dqxn":"2025-2026","p_dqxq":"3"}}')?.code, '2025-20263');
check('semester 2027-1', parseSemester('2027-1'), { yearCode: '2027-2028', termCode: '1', code: '2027-20281' });
check('semester 2026-20271', parseSemester('2026-20271'), { yearCode: '2026-2027', termCode: '1', code: '2026-20271' });
check('semester 非法', parseSemester('2027'), null);
const pools = parseSelectionPools('{"xkgzszList":[{"xkfsdm":"xx-b-b","xkfsmc":"限选"},{"XKFSDM":"xx-b-b","XKFSMC":"重复"},{"xkfsdm":"shsj-b-b","xkfsmc":"社会实践"}]}');
check('选课池去重', pools.map((pool) => pool.code), ['xx-b-b', 'shsj-b-b']);
check('选课池名称', pools[1].name, '社会实践');
check('连续周次', parseWeeks('1-16'), Array.from({ length: 16 }, (_, index) => index + 1));
check('不连续周次', parseWeeks('1-9,11-16'), [1, 2, 3, 4, 5, 6, 7, 8, 9, 11, 12, 13, 14, 15, 16]);
check('单周', parseWeeks('1-9单'), [1, 3, 5, 7, 9]);
check('双周', parseWeeks('2-8双'), [2, 4, 6, 8]);
const bitmask = `${'1'.repeat(4)}${'0'.repeat(29)}`;
check('33 位位图', parseWeeks(bitmask), [1, 2, 3, 4]);
check('星期中文', [parseWeekday('星期一'), parseWeekday('周日'), parseWeekday('7')], [1, 7, 7]);
check('时间行', parseScheduleFragment('1-16周,星期一第1-2节 T3401'), {
  weeks: Array.from({ length: 16 }, (_, index) => index + 1), weekday: 1, beginPeriod: 1, endPeriod: 2, location: 'T3401',
});
check('时间行带「第」字', parseScheduleFragment('3-5周 星期三 第3-4节 教学楼I 101')?.location, '教学楼I 101');

const availableBody = JSON.stringify({
  kxrwList: {
    total: 21, pageNum: 1, pageSize: 20, list: [{
      id: 'RW-1', rwh: 'TASK-1', kcid: 'COURSE-1', kcdm: 'COMP1001', kcmc: '程序设计',
      dgjsmc: '张老师', xf: '3.0', kkyxmc: '计算机学院', kcxzmc: '限选', kclbmc: '专业课程',
      xkyq: '计算机轨道', pkjgmx: '<div><p>1-16周,星期一第1-2节</p><p>教学楼I 101</p></div>',
      bksrl: '40', bksyxrs: '38',
    }],
  },
});
const page = parseCatalogPage(availableBody, { source: 'available', studentType: '1', selectionPoolName: '限选' });
check('候选课程数', page?.items.length, 1);
check('候选课程名', page?.items[0]?.name, '程序设计');
check('候选课程学分', page?.items[0]?.credits, 3);
check('候选课程教师', page?.items[0]?.teacher, '张老师');
check('候选课程周次', page?.items[0]?.slots[0]?.weeks.length, 16);
check('候选课程节次', [page?.items[0]?.slots[0]?.beginSection, page?.items[0]?.slots[0]?.endSection], [1, 2]);
check('候选课程容量', [page?.items[0]?.capacity, page?.items[0]?.selectedCount, page?.items[0]?.remaining], [40, 38, 2]);
check('候选课程分页', page?.hasNextPage, true);
check('候选课程池', page?.items[0]?.pool, '限选');
check('候选课程地点', page?.items[0]?.slots[0]?.classroom, '教学楼I 101');

const structured = parseCatalogPage(JSON.stringify({
  kxrwList: { total: 1, list: [{ rwh: 'TASK-9', kcdm: 'MATH1001', kcmc: '数学', sksjList: [{ xqj: '5', ksjc: '7', jsjc: '8', zc: bitmask, skjs: '李老师', jasmc: 'A101' }] }] },
}), { source: 'available', studentType: '1' });
check('结构化时间', structured?.items[0]?.slots[0], {
  dayOfWeek: 5, beginSection: 7, endSection: 8, sectionCount: 2, weeks: [1, 2, 3, 4], classroom: 'A101',
});
check('结构化教师', structured?.items[0]?.teacher, '李老师');
const selectedBody = '{"yxkcList":[{"id":"selection-local-1","rwh":"2026-2027-1-CS1001-001","kcdm":"CS1001","kcmc":"数据结构","dgjsmc":"测试教师甲","kkyxmc":"测试学院","xf":"3.0","kcxzmc":"必修","kclbmc":"专业课程","rwlxmc":"普通课程"}]}';
const selectedPage = parseCatalogPage(selectedBody, { source: 'selected', studentType: '1' });
check('已选课程', [selectedPage?.items.length, selectedPage?.items[0]?.name], [1, '数据结构']);
const conflictBody = '{"yxkcList":[{"id":"RW-3","rwh":"TASK-3","kcdm":"COMP2001","kcmc":"算法","xf":"3","sfkct":"1","ctkcxx":"与 已选课程 冲突","pkjgmx":"<p>1-16周,星期一第1-2节 T3401</p>"}]}';
const conflictPage = parseCatalogPage(conflictBody, { source: 'selected', studentType: '1' });
check('服务端冲突标记', [conflictPage?.items[0]?.hasServerConflict, conflictPage?.items[0]?.serverConflict], [true, '与 已选课程 冲突']);
check('坏 JSON 返回 undefined', parseCatalogPage('<html>登录</html>', { source: 'available' }), undefined);

/* ------------------------------------------------------- 2. 校区楼栋 */

console.log('=== 2. 校区 / 楼栋 ===');
check('楼栋识别', buildingOf('正心603'), { raw: '正心603', name: '正心楼', campus: 'benbu', known: true });
check('带楼字识别', buildingOf('正心楼603')?.name, '正心楼');
check('未知楼栋', buildingOf('D404').known, false);
check('同楼', locationRelation({ fromRoom: '正心603', toRoom: '正心217' }).kind, 'same-building');
check('同楼文本', locationRelation({ fromRoom: '正心603', toRoom: '正心217' }).text.includes('同楼'), true);
check('没坐标只能 unknown', locationRelation({ fromRoom: '正心603', toRoom: '致知21' }).kind, 'unknown');
check('未知楼栋 unknown', locationRelation({ fromRoom: '正心603', toRoom: 'D404' }).kind, 'unknown');
check('跨校区', locationRelation({ fromRoom: '正心603', toRoom: 'A101', fromCampus: 'benbu', toCampus: 'shenzhen' }).kind, 'cross-campus');
check('未知不当成同楼', sameBuilding('D404', 'D404'), false);
check('坐标缺失距离为 null', distanceMeters('正心楼', '致知楼'), null);
check('校区归一', [normalizeCampusKey('本部'), normalizeCampusKey('深圳'), normalizeCampusKey('威海')], ['benbu', 'shenzhen', 'weihai']);

/* ------------------------------------------------------- 3. 冲突检测 */

console.log('=== 3. 冲突检测 ===');
const state = normalizeState({
  ...emptyState(),
  term: { code: '2026-20271', label: '2026 秋季', startDate: '2026-08-31', totalWeeks: 20, campus: 'benbu' },
  timetables: [{ id: 'tt1', name: '2026 秋季', kind: 'imported', term: '2026-20271' }],
  activeTimetableId: 'tt1',
  courses: [
    { id: 'c1', timetableId: 'tt1', name: '高等数学', classroom: '正心603', dayOfWeek: 1, beginSection: 1, sectionCount: 2, weeks: [1, 2, 3, 4, 5, 6, 7, 8, 9], source: 'jwts' },
    { id: 'c2', timetableId: 'tt1', name: '大学物理', classroom: '致知21', dayOfWeek: 2, beginSection: 3, sectionCount: 2, weeks: [1, 2, 3, 4, 5, 6, 7, 8, 9], source: 'jwts' },
  ],
  exams: [{ id: 'e1', timetableId: 'tt1', name: '量子力学期末', type: '期末', date: '2026-09-09', start: '09:00', end: '11:00', beginSection: 3, sectionCount: 2, room: '正心217' }],
});
check('周次相交', weeksOverlap([1, 2, 3], [3, 4]), true);
check('周次不相交', weeksOverlap([1, 2, 3], [4, 5]), false);
check('空周次视为不限制', weeksOverlap([], [4]), true);
check('同天同节冲突', slotsConflict(
  { dayOfWeek: 1, beginSection: 1, sectionCount: 2, weeks: [3] },
  { dayOfWeek: 1, beginSection: 2, sectionCount: 2, weeks: [3] },
), true);
check('周次不重叠不冲突', slotsConflict(
  { dayOfWeek: 1, beginSection: 1, sectionCount: 2, weeks: [10] },
  { dayOfWeek: 1, beginSection: 1, sectionCount: 2, weeks: [3] },
), false);
const occupied = occupiedSlots(state);
check('占用时段含课程+考试', occupied.length, 3);
check('考试落在学期周次', occupied.find((slot) => slot.kind === 'exam')?.weeks, [2]);
const conflictCandidate = {
  name: '冲突课', code: 'X', slots: [{ dayOfWeek: 1, beginSection: 1, sectionCount: 2, weeks: [2, 3] }],
};
const conflicts = conflictsWith(conflictCandidate, occupied);
must('与高数冲突', conflicts.some((conflict) => conflict.name === '高等数学'), JSON.stringify(conflicts));
const noConflictCandidate = {
  name: '不冲突课', code: 'Y', slots: [{ dayOfWeek: 1, beginSection: 1, sectionCount: 2, weeks: [12, 13] }],
};
check('周次不重叠不报冲突', conflictsWith(noConflictCandidate, occupied).length, 0);
check('服务端冲突标记优先', conflictsWith({ name: 'S', hasServerConflict: true, serverConflict: '与已选冲突', slots: [] }, occupied)[0].detail, '与已选冲突');
const stateWithConflict = { ...state, courses: [...state.courses, { id: 'c3', timetableId: 'tt1', name: '撞车课', dayOfWeek: 1, beginSection: 2, sectionCount: 2, weeks: [2] }] };
const inWeek = conflictsInWeek(stateWithConflict, 2);
must('conflictsInWeek 找出两门课', inWeek.length > 0 && inWeek[0].left.name !== undefined, JSON.stringify(inWeek));
check('有冲突的周次', inWeek[0]?.week, 2);

/* ------------------------------------------------------- 4. 建议排序 */

console.log('=== 4. 建议排序 ===');
const curriculum = {
  fetchedAt: '2026-12-01T12:00:00.000Z',
  totalRequired: 100, totalCompleted: 60, totalRemaining: 40,
  categories: [{ id: 'cat1', name: '专业核心', required: 30, completed: 18, remaining: 12, passed: false }],
  groups: [{
    id: 'CORE', parentId: 'ROOT', name: '专业核心课程', depth: 1, required: 30, completed: 18,
    requiredCourses: 6, completedCourses: 4, passed: false, hasChildren: false,
    courses: [{ code: 'PHYS2001', name: '量子力学', credits: 3, term: '秋季', nature: '必修', completed: false }],
  }],
};
const candidates = [
  {
    id: 'a', code: 'PHYS2001', name: '量子力学', credits: 3, teacher: '霍雷', department: '物理学院',
    nature: '必修', category: '专业核心', campus: '本部', classroom: '正心217',
    capacity: 120, selectedCount: 42, remaining: 78,
    slots: [{ dayOfWeek: 3, beginSection: 5, endSection: 6, sectionCount: 2, weeks: [1, 2, 3, 4, 5, 6, 7, 8], classroom: '正心217' }],
  },
  {
    id: 'b', code: 'CONFLICT', name: '撞车课', credits: 4, teacher: '某老师', nature: '必修', campus: '本部',
    capacity: 30, selectedCount: 10, remaining: 20,
    slots: [{ dayOfWeek: 1, beginSection: 1, endSection: 2, sectionCount: 2, weeks: [2, 3], classroom: '正心101' }],
  },
  {
    id: 'c', code: 'FULL', name: '已满课', credits: 2, teacher: '某老师', nature: '任选', campus: '本部',
    capacity: 10, selectedCount: 10, remaining: 0,
    slots: [{ dayOfWeek: 4, beginSection: 1, endSection: 2, sectionCount: 2, weeks: [1, 2, 3], classroom: '格物101' }],
  },
  {
    id: 'd', code: 'SZ', name: '跨校区课', credits: 3, teacher: '某老师', nature: '任选', campus: '深圳',
    capacity: 50, selectedCount: 5, remaining: 45,
    slots: [{ dayOfWeek: 2, beginSection: 5, endSection: 6, sectionCount: 2, weeks: [1, 2, 3], classroom: 'A101' }],
  },
];
const advice = advise({ state, curriculum, candidates, selected: [], limit: 10 });
check('建议总数', advice.total, 3);
check('冲突被硬过滤', advice.excluded.map((row) => row.name), ['撞车课']);
must('排除理由点名撞了哪门', advice.excluded[0].detail.includes('高等数学'), JSON.stringify(advice.excluded[0]));
check('缺口课程排第一', advice.suggestions[0].name, '量子力学');
must('命中课组理由', advice.suggestions[0].reasons.some((reason) => reason.includes('还差 12 学分')), JSON.stringify(advice.suggestions[0].reasons));
const full = advice.suggestions.find((row) => row.name === '已满课');
must('余量低标可能选不上', full?.lowCapacity === true && full.reasons.includes('余量：可能选不上'), JSON.stringify(full?.reasons));
const cross = advice.suggestions.find((row) => row.name === '跨校区课');
must('跨校区明确标出', cross?.crossCampus === true && cross.reasons.some((reason) => reason.includes('跨校区')), JSON.stringify(cross?.reasons));
must('跨校区排最后', advice.suggestions[advice.suggestions.length - 1].name === '跨校区课', JSON.stringify(advice.suggestions.map((row) => row.name)));
check('学分效率', advice.suggestions[0].efficiency, 1.5);
check('筛选开课学院', filterCandidates(candidates, { department: '物理' }).length, 1);
check('筛选学分', filterCandidates(candidates, { maxCredits: 2 }).map((row) => row.name), ['已满课']);
const unknownAdvice = advise({
  state: { ...state, curriculum: null },
  curriculum: null,
  candidates: [{ id: 'u', code: 'U', name: '时间未知课', credits: 2, slots: [], campus: '本部' }],
});
must('时间未知不冒充无冲突', unknownAdvice.suggestions[0].reasons[0].includes('无法确认'), JSON.stringify(unknownAdvice.suggestions[0].reasons));
must('时间未知有警告', unknownAdvice.warnings.some((warning) => warning.includes('冲突未确认')));

/* --------------------------------------------- 5. 端到端：本地假教务 */

console.log('=== 5. 端到端：本地假教务 ===');
const seen = [];
let mode = 'ok';
const termBody = '{"p_xn":"2026-2027","p_xq":"1","p_dqxn":"2025-2026","p_dqxq":"3"}';
const selectedFixture = JSON.stringify({
  yxkcList: [{
    id: 'SEL-1', rwh: 'SEL-TASK-1', kcdm: 'CS1001', kcmc: '数据结构', xf: '3',
    dgjsmc: '张老师', kkyxmc: '计算学部', kcxzmc: '必修', pkjgmx: '<p>1-16周,星期二第1-2节 正心101</p>',
  }],
  xkgzszList: [{ xkfsdm: 'pool-a', xkfsmc: '合成池甲' }, { xkfsdm: 'pool-b', xkfsmc: '合成池乙' }],
});
const candidateFixture = (pool, page, keyword) => JSON.stringify({
  kxrwList: {
    total: 2, pageNum: page, pageSize: 200,
    list: [{
      id: `C-${pool}-${page}`, rwh: `TASK-${pool}-${page}`, kcdm: `CODE-${pool}`, kcmc: keyword === '' ? `${pool} 课程` : `${keyword} 课程`,
      xf: '3', dgjsmc: '李老师', kkyxmc: '测试学院', kcxzmc: '限选', bksrl: '80', bksyxrs: '20',
      pkjgmx: '<p>1-16周,星期一第3-4节 正心101</p>',
    }],
  },
});
const server = createServer(async (req, res) => {
  const url = new URL(req.url, 'http://local');
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  const body = Buffer.concat(chunks).toString('utf8');
  const form = new URLSearchParams(body);
  seen.push({ path: url.pathname, method: req.method, form, headers: req.headers });
  const json = (payload) => {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify(payload));
  };
  if (mode === 'expired') {
    res.writeHead(401, { 'content-type': 'application/json' });
    res.end('{"content":"访问的服务需要身份认证"}');
    return;
  }
  if (url.pathname === '/Xsxk/queryXkdqXnxq') return json(JSON.parse(termBody));
  if (url.pathname === '/Xsxk/queryYxkc') {
    if (mode === 'bad-json') { res.writeHead(200, { 'content-type': 'text/html' }); res.end('<html>登录</html>'); return; }
    return json(JSON.parse(selectedFixture));
  }
  if (url.pathname === '/Xsxk/queryKxrw') {
    if (mode === 'bad-candidates') { res.writeHead(200, { 'content-type': 'text/html' }); res.end('<html>oops</html>'); return; }
    return json(JSON.parse(candidateFixture(form.get('p_xkfsdm'), Number(form.get('pageNum')), form.get('p_gjz'))));
  }
  res.writeHead(404);
  res.end('{}');
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const base = `http://127.0.0.1:${server.address().port}`;
const cookies = [
  { name: 'JSESSIONID', value: 'fixture', path: '/', domain: '127.0.0.1' },
  { name: 'route', value: 'fixture', path: '/', domain: '127.0.0.1' },
];
const fetched = await fetchSelection({ cookies, base, now: '2026-12-01T12:00:00.000Z' });
check('选课查询成功', fetched.ok, true);
check('学期', fetched.term, { yearCode: '2026-2027', termCode: '1', code: '2026-20271' });
check('运行时选课池', fetched.pools.map((pool) => pool.code), ['pool-a', 'pool-b']);
check('已选课程数', fetched.selected.length, 1);
check('候选课程数（两池各一门）', fetched.candidates.length, 2);
must('候选课程时间', fetched.candidates[0].slots[0].beginSection === 3 && fetched.candidates[0].slots[0].weeks.length === 16);
must('Cookie 回存', Array.isArray(fetched.jar) && fetched.jar.length > 0);
const termCall = seen.find((row) => row.path === '/Xsxk/queryXkdqXnxq');
check('学期接口 POST 表单', [termCall.method, termCall.headers['content-type'].includes('application/x-www-form-urlencoded')], ['POST', true]);
check('学期接口 Referer', termCall.headers.referer, `${base}/Xsxk/query/1`);
check('学期接口 RoleCode', termCall.headers.rolecode, '01');
const selectedCall = seen.find((row) => row.path === '/Xsxk/queryYxkc' && row.form.get('p_xkfsdm') === 'yixuan');
check('已选查询用 yixuan', selectedCall?.form.get('p_xkfsdm'), 'yixuan');
const candidateCall = seen.find((row) => row.path === '/Xsxk/queryKxrw');
check('候选查询池', candidateCall?.form.get('p_xkfsdm'), 'pool-a');
check('候选查询学期', candidateCall?.form.get('p_xnxq'), '2026-20271');
must('全程没有提交选课', !seen.some((row) => row.path.includes('addGouwuche')), JSON.stringify(seen.map((row) => row.path)));

const keywordFetched = await fetchSelection({ cookies, base, keyword: '量子', maxPools: 1 });
check('关键字透传', seen.filter((row) => row.path === '/Xsxk/queryKxrw').at(-1)?.form.get('p_gjz'), '量子');
must('关键字候选名', keywordFetched.candidates[0].name.includes('量子'), keywordFetched.candidates[0].name);
check('semester 覆盖', (await fetchSelection({ cookies, base, semester: '2027-1', includeCandidates: false })).term.code, '2027-20281');

mode = 'bad-json';
const badSelected = await fetchSelection({ cookies, base, maxPools: 1 });
must('已选坏 JSON 仍可继续并警告', badSelected.ok === true && badSelected.warnings.some((warning) => warning.includes('已选课程')), JSON.stringify(badSelected.warnings));
mode = 'bad-candidates';
const badCandidates = await fetchSelection({ cookies, base, maxPools: 1 });
check('候选坏 JSON → parse-error', [badCandidates.ok, badCandidates.reason], [false, 'parse-error']);
mode = 'expired';
const expired = await fetchSelection({ cookies, base });
check('会话过期 → session-expired', [expired.ok, expired.reason], [false, 'session-expired']);
mode = 'ok';
check('无 Cookie → no-cookie', (await fetchSelection({ cookies: [], base })).reason, 'no-cookie');
check('连不上 → network-error', (await fetchSelection({ cookies, base: 'http://127.0.0.1:1' })).reason, 'network-error');
check('非法 semester', (await fetchSelection({ cookies, base, semester: '2027' })).reason, 'bad-request');
server.close();

/* ------------------------------------------------------- 6. 工具输出 */

console.log('=== 6. 工具输出 ===');
const toolDefs = buildToolDefs({
  advising: async () => ({
    ok: true,
    action: 'suggest',
    term: { code: '2026-20271' },
    fetchedAt: '2026-12-01T12:00:00.000Z',
    selectedCount: 1,
    ...advice,
    warnings: advice.warnings,
    readOnly: true,
  }),
  readState: async () => ({}),
}, () => ({}));
const advisingTool = toolDefs.find((definition) => definition.name === 'hita_advising');
must('注册 hita_advising 工具', advisingTool !== undefined);
const toolOut = await advisingTool.execute({ action: 'suggest' }, {});
must('建议文本含建议与理由', toolOut.text.includes('选课建议') && toolOut.text.includes('量子力学') && toolOut.text.includes('命中：'));
must('建议文本说明只读', toolOut.text.includes('不会提交选课'));
must('建议文本列出硬过滤', toolOut.text.includes('已硬过滤') && toolOut.text.includes('撞车课'));

/* ---------------------------------------------------------------- 汇总 */

console.log('');
if (fail > 0) {
  console.log(`✗ 选课建议自检失败：${fail} 项（通过 ${pass} 项）`);
  process.exit(1);
}
console.log(`✓ 选课建议自检通过：${pass} 项`);
