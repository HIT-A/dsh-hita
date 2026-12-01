/**
 * 自检：培养方案 / 学分进度（只读）。
 *
 * 两部分：
 * 1. 纯解析：用 Android / ArkTS 参考实现里的 JSON 形状（含嵌套课组、缺字段、
 *    字符串数字）验证 parse* 与 gaps。
 * 2. 端到端（本地假教务）：起一个 http server，按接口路径返回固定 JSON，
 *    验证请求顺序 / 请求体 / 失败分级 / Cookie 回存，完全离线。
 *
 * 真实教务仍未实测：这一套只能证明「给定的 JSON 形状能正确解析、失败能说清原因」，
 * 不能证明本部教务真的返回这些形状。
 */

import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { emptyState, normalizeState, SCHEMA_VERSION } from '../lib/store.js';
import {
  parseIdentity, parseRecordId, parseCurrentTerm, parseRecordTotal, parsePlanId,
  parseSummary, parseCategories, parseGroups, parseGroupCourses,
  assembleCurriculum, gapsFromCurriculum, fetchCurriculum,
} from '../lib/curriculum.js';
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

/* ------------------------------------------------------------ 1. 纯解析 */

console.log('=== 1. 解析：身份 / 学期 / 方案 ===');
const identity = parseIdentity('{"XH":"2024000001","ID":"local-record","NJMC":"2024级","PYLX":"本科"}');
check('学号', identity?.studentNumber, '2024000001');
check('学籍标识', identity?.recordId, 'local-record');
check('培养类型 本科→1', identity?.studentType, '1');
check('入学年级', identity?.grade, '2024');
check('嵌套响应也能找学号', parseIdentity('{"content":{"student":{"xh":"2024000002","nj":"2023级","pylx":"1"}}}')?.studentNumber, '2024000002');
check('recordId', parseRecordId('{"content":[{"xjid":"rec-1"}]}'), 'rec-1');
check('recordId 小写', parseRecordId('{"content":[{"id":"rec-2"}]}'), 'rec-2');
check('当前学期拼接', parseCurrentTerm('{"XN":"2026-2027","XQ":"1","R":23}'), '2026-20271');
check('当前学期小写', parseCurrentTerm('{"xn":"2025-2026","xq":"2"}'), '2025-20262');
check('成绩条数', parseRecordTotal('{"XN":"2026-2027","XQ":"1","R":23}'), 23);
check('方案 id 对象', parsePlanId('{"FAH":"local-credit-plan","BGID":"x"}'), 'local-credit-plan');
check('方案 id 裸字符串', parsePlanId('"fallback-plan"'), 'fallback-plan');
check('方案 id 无引号字符串', parsePlanId('plain-plan-demo'), 'plain-plan-demo');
check('方案 id 太短不认', parsePlanId('"abc"'), '');

console.log('=== 2. 解析：汇总 / 类别 ===');
const summaryBody = '{"code":200,"content":{'
  + '"ywcxf":"89.5","wwcxf":"73.0","ywcms":"40","wwcms":"27",'
  + '"yqmsxf":{"YQMS":"67","ZYRS":"609","XFJ":"90.367","PM":"56","YQXF":"162.5"},'
  + '"xflbyq":[{"kclbdm":"01","kclbmc":"专业必修","yqwcxf":"30","ywcxf":"20"}]}}';
const summary = parseSummary(summaryBody);
check('总要求', summary?.totalRequired, 162.5);
check('已完成', summary?.totalCompleted, 89.5);
check('剩余', summary?.totalRemaining, 73);
check('要求门数', summary?.requiredCourses, 67);
check('已完成门数', summary?.completedCourses, 40);
check('平均学分绩', summary?.average, 90.367);
check('排名', summary?.rank, 56);
check('专业人数', summary?.cohortSize, 609);
check('汇总里的类别兜底', summary?.categories?.length, 1);

const categoriesBody = '{"content":{"xflbyq":[{'
  + '"kclbdm":"29","kclbmc":"跨专业发展课程",'
  + '"yqwcxf":"10.0","ywcxf":"4.0","wwcxf":"6.0","ywcxs":"64"},'
  + '{"kcxzdm":"03","kclbdm":"04","kcxzmc":"任选","kclbmc":"文理通识",'
  + '"skyymc":"英文","yqwcxf":"8.0","ywcxf":"9.0","wwcxf":"0",'
  + '"ywcxs":"160","moochdxf":"1","moocsjhdxf":"3"}]},"code":200}';
const categories = parseCategories(categoriesBody);
check('类别数', categories?.length, 2);
check('类别名称', categories?.[0]?.name, '跨专业发展课程');
check('类别要求', categories?.[0]?.required, 10);
check('类别已完成', categories?.[0]?.completed, 4);
check('类别剩余', categories?.[0]?.remaining, 6);
check('未修满 passed=false', categories?.[0]?.passed, false);
check('已修满 passed=true', categories?.[1]?.passed, true);
check('课程性质', categories?.[1]?.nature, '任选');
check('授课语言', categories?.[1]?.language, '英文');
check('已修学时', categories?.[0]?.completedHours, 64);
check('MOOC 已认定', categories?.[1]?.moocCredited, 1);
check('MOOC 已获得', categories?.[1]?.moocEarned, 3);
check('嵌套 list 形状', parseCategories('{"content":{"xflbyq":{"list":[{"kclbmc":"专业必修","yqwcxf":"20","ywcxf":"8"}]}}}')?.length, 1);
check('无要求字段的行被丢弃', parseCategories('{"content":{"xflbyq":[{"kclbmc":"没有要求"}]}}'), []);

console.log('=== 3. 解析：课组与课组课程 ===');
const groupsBody = '{"content":[{"kzid":"ROOT","fkzid":"-1","title":"培养方案",'
  + '"children":[{"kzid":"TRACK","fkzid":"ROOT","title":"计算机轨道",'
  + '"yqxdms":1,"wc_ms":2,"wc_xf":6.5,"sftg":true,"children":[]}]}]}';
const groups = parseGroups(groupsBody);
check('课组数', groups?.length, 2);
check('父节点深度', groups?.[0]?.depth, 0);
check('子节点深度', groups?.[1]?.depth, 1);
check('parentId', groups?.[1]?.parentId, 'ROOT');
check('hasChildren', groups?.[0]?.hasChildren, true);
check('sftg=true', groups?.[1]?.passed, true);
const unknownGroups = parseGroups('{"content":[{"kzid":"G","title":"没有要求的组","children":[]}]}');
check('没有要求时 passed=null 而不是假装通过', unknownGroups?.[0]?.passed, null);
const nestedGroups = parseGroups('{"content":{"mkyq":[{"kzid":"MODULE","title":"专业模块","yqxdxf":"10","wc_xf":"4"}]}}');
check('嵌套 mkyq 形状', nestedGroups?.[0]?.id, 'MODULE');

const groupCourseBody = '{"content":{"pages":1,"list":[{'
  + '"kcdm":"COMP2012","kcmc":"计算机设计与实践","xf":"3","kcxzmc":"必修",'
  + '"tjkkxnxq":"第二学年夏季","sfyxkc":"0"}]}}';
const groupCourses = parseGroupCourses(groupCourseBody);
check('课组课程名', groupCourses?.[0]?.name, '计算机设计与实践');
check('课组课程学分', groupCourses?.[0]?.credits, 3);
check('课组课程未修', groupCourses?.[0]?.completed, false);
check('课组课程页数', parseGroupCourses('{"content":{"list":[]}}')?.length, 0);

console.log('=== 4. 组装与缺口 ===');
const curriculum = assembleCurriculum({
  identity,
  term: '2026-20271',
  planId: 'local-credit-plan',
  summary,
  categories,
  groups,
  groupCourses: { TRACK: groupCourses },
  notices: [],
  now: '2026-12-01T12:00:00.000Z',
});
check('元数据', [curriculum.planId, curriculum.studentType, curriculum.grade, curriculum.term], ['local-credit-plan', '1', '2024', '2026-20271']);
check('来源', curriculum.source, 'jwts');
check('课组挂上课程', curriculum.groups[1].courses.length, 1);
const gaps = gapsFromCurriculum(curriculum);
check('缺口类别数', gaps.categories.length, 1);
check('缺口类别排序/剩余', [gaps.categories[0].name, gaps.categories[0].remaining], ['跨专业发展课程', 6]);
check('缺口课组数', gaps.groups.length, 0);
check('总剩余', gaps.totalRemaining, 73);
check('空 curriculum 的 gaps', gapsFromCurriculum(null), {
  fetchedAt: '', totalRequired: null, totalCompleted: null, totalRemaining: null, categories: [], groups: [],
});

// 工具输出：gaps 只列缺口；刷新失败时带上一次成功结果。
const toolDefs = buildToolDefs({
  curriculum: async () => ({ ok: true, curriculum, gaps }),
  refreshCurriculum: async () => ({ ok: false, reason: 'no-cookie', message: '还没有教务会话。', curriculum, gaps }),
  readState: async () => ({}),
}, () => ({}));
const curriculumTool = toolDefs.find((definition) => definition.name === 'hita_curriculum');
must('注册 hita_curriculum 工具', curriculumTool !== undefined);
const gapsOutput = await curriculumTool.execute({ action: 'gaps' }, {});
must('gaps 工具文本含缺口与剩余学分', gapsOutput.text.includes('跨专业发展课程') && gapsOutput.text.includes('还差 6'));
must('gaps 工具不列已修满类别', !gapsOutput.text.includes('文理通识'));
const getOutput = await curriculumTool.execute({ action: 'get' }, {});
must('get 工具文本含总学分', getOutput.text.includes('总学分：已完成 89.5 / 要求 162.5'));
const refreshOutput = await curriculumTool.execute({ action: 'refresh' }, {});
must('refresh 失败时带原因', refreshOutput.text.includes('no-cookie') && refreshOutput.text.includes('还没有教务会话'));
must('refresh 失败时带上次成功结果', refreshOutput.text.includes('上一次成功读取') && refreshOutput.text.includes('跨专业发展课程'));

console.log('=== 5. 状态规范化 ===');
check('SCHEMA_VERSION 递增到 4', SCHEMA_VERSION, 4);
const normalized = normalizeState({
  ...emptyState(),
  curriculum: { ...curriculum, fetchedAt: '2026-12-01T12:00:00.000Z' },
});
check('curriculum 被保留', normalized.curriculum?.categories.length, 2);
check('坏数据回落 null', normalizeState({ ...emptyState(), curriculum: { totalRequired: 10 } }).curriculum, null);

/* ------------------------------------------------------ 6. 端到端假教务 */

console.log('=== 6. 端到端：本地假教务 ===');
let mode = 'ok';
let expired = false;
const seen = [];
const identityFixture = JSON.stringify({ XH: '2024000001', ID: 'local-record', NJMC: '2024级', PYLX: '本科' });
const summaryFixture = JSON.stringify({
  code: 200,
  content: {
    ywcxf: '6', wwcxf: '14', ywcms: '8', wwcms: '4',
    yqmsxf: { YQMS: '8', YQXF: '20', XFJ: '90.367', PM: '56', ZYRS: '609' },
    xflbyq: [{ kclbdm: '01', kclbmc: '专业必修', yqwcxf: '20', ywcxf: '6', wwcxf: '14' }],
  },
});
const categoriesFixture = JSON.stringify({
  content: {
    xflbyq: [
      { kclbdm: '01', kclbmc: '专业必修', yqwcxf: '20', ywcxf: '6', wwcxf: '14' },
      { kclbdm: '02', kclbmc: '通识', yqwcxf: '8', ywcxf: '8', wwcxf: '0' },
    ],
  },
});
const groupsFixture = JSON.stringify({
  content: [{
    kzid: 'ROOT', fkzid: '-1', title: '培养方案', children: [
      { kzid: 'CORE', fkzid: 'ROOT', title: '专业核心', yqxdxf: '20', wc_xf: '6', children: [] },
      { kzid: 'DONE', fkzid: 'ROOT', title: '已修满组', yqxdxf: '4', wc_xf: '4', sftg: true, children: [] },
    ],
  }],
});

const server = createServer(async (req, res) => {
  const url = new URL(req.url, 'http://local');
  const path = url.pathname;
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  const body = Buffer.concat(chunks).toString('utf8');
  seen.push({ path, method: req.method, body, headers: req.headers });
  if (expired) {
    res.writeHead(401, { 'content-type': 'application/json' });
    res.end('{"content":"访问的服务需要身份认证，请引导用户到登录页"}');
    return;
  }
  const json = (payload) => {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify(payload));
  };
  if (path === '/UserManager/queryxsxx') return json(JSON.parse(identityFixture));
  if (path === '/cjgl/cjzhtjcx/cjcx/getXs') return json({ content: [{ xjid: 'local-record' }] });
  if (path === '/cjgl/cjzhtjcx/cjcx/queryqxnxq') return json({ XN: '2026-2027', XQ: '1', R: 23 });
  if (path === '/cjgl/cjzhtjcx/cjcx/queryfahHljdx') return json({ FAH: 'local-credit-plan' });
  if (path === '/cjgl/cjzhtjcx/cjcx/queryfah') return json({ FAH: 'fallback-plan' });
  if (path === '/cjgl/cjzhtjcx/cjcx/queryBxkqk') {
    if (mode === 'no-summary') { res.writeHead(404); res.end('{}'); return; }
    if (mode === 'bad-summary') { res.writeHead(200, { 'content-type': 'text/html' }); res.end('<html>登录</html>'); return; }
    return json(JSON.parse(summaryFixture));
  }
  if (path === '/cjgl/cjzhtjcx/cjcx/queryXflbyq1') return json(JSON.parse(categoriesFixture));
  if (path === '/cjgl/cjzhtjcx/cjcx/queryMkyq') return json(JSON.parse(groupsFixture));
  if (path === '/cjgl/cjzhtjcx/cjcx/queryFaKzkc') {
    const request = JSON.parse(body || '{}');
    return json({ content: { pages: 1, list: [{ kcdm: `C-${request.kzid}`, kcmc: `${request.kzid} 课程`, xf: '3', kcxzmc: '必修', sfyxkc: '0' }] } });
  }
  res.writeHead(404);
  res.end('{}');
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const base = `http://127.0.0.1:${server.address().port}`;
const cookies = [
  { name: 'JSESSIONID', value: 'fixture', path: '/', domain: '127.0.0.1' },
  { name: 'HIT', value: 'fixture', path: '/', domain: '127.0.0.1' },
];

const fetched = await fetchCurriculum({ cookies, base, now: '2026-12-01T12:00:00.000Z' });
check('刷新成功', fetched.ok, true);
check('计划 id', fetched.curriculum?.planId, 'local-credit-plan');
check('总要求', fetched.curriculum?.totalRequired, 20);
check('已完成', fetched.curriculum?.totalCompleted, 6);
check('类别数', fetched.curriculum?.categories.length, 2);
check('课组数', fetched.curriculum?.groups.length, 3);
check('叶子课组课程', fetched.curriculum?.groups.find((group) => group.id === 'CORE')?.courses.length, 1);
check('已修满课组不拉课程', fetched.curriculum?.groups.find((group) => group.id === 'DONE')?.courses.length, 0);
must('有 Cookie 回存', Array.isArray(fetched.jar) && fetched.jar.length > 0);
const summaryCall = seen.find((row) => row.path === '/cjgl/cjzhtjcx/cjcx/queryBxkqk');
must('汇总请求是 JSON POST', summaryCall?.method === 'POST' && summaryCall.headers['content-type'].includes('application/json'));
const summaryPayload = JSON.parse(summaryCall.body);
check('汇总请求参数', [summaryPayload.xjid, summaryPayload.pylx, summaryPayload.fah, summaryPayload.jzxnxq, summaryPayload.zyfxdm], ['local-record', '1', 'local-credit-plan', '2026-20271', null]);
const identityCall = seen.find((row) => row.path === '/UserManager/queryxsxx');
check('身份请求 Referer', identityCall?.headers.referer, `${base}/authentication/main`);
check('请求头 RoleCode', summaryCall?.headers.rolecode, '01');
check('请求头 X-Requested-With', summaryCall?.headers['x-requested-with'], 'XMLHttpRequest');
const planCalls = seen.filter((row) => row.path.endsWith('queryfahHljdx'));
check('方案接口先试 queryfahHljdx', planCalls.length, 1);
check('取到了就不退 queryfah', seen.some((row) => row.path.endsWith('/queryfah')), false);
check('课组课程只查未修满的叶子', seen.filter((row) => row.path.endsWith('queryFaKzkc')).map((row) => JSON.parse(row.body).kzid), ['CORE']);
check('刷新时间', fetched.curriculum?.fetchedAt, '2026-12-01T12:00:00.000Z');
must('无 notice（全部读到时）', fetched.curriculum.notices.length === 0, JSON.stringify(fetched.curriculum.notices));

// 汇总 404：仍然成功，但 totals 必须是 null，不能是 0。
mode = 'no-summary';
const missing = await fetchCurriculum({ cookies, base });
check('汇总 404 仍成功', missing.ok, true);
check('汇总缺失时 totalRequired=null', missing.curriculum?.totalRequired, null);
check('汇总缺失时 totalCompleted=null', missing.curriculum?.totalCompleted, null);
must('汇总缺失有 notice', missing.curriculum.notices.some((notice) => notice.includes('汇总学分')));

// 坏 JSON → parse-error，不能静默当成空。
mode = 'bad-summary';
const bad = await fetchCurriculum({ cookies, base });
check('坏 JSON → parse-error', [bad.ok, bad.reason], [false, 'parse-error']);
mode = 'ok';

// 会话过期 → session-expired；网络失败 → network-error；无 Cookie → no-cookie。
expired = true;
const expiredResult = await fetchCurriculum({ cookies, base });
check('会话过期 → session-expired', [expiredResult.ok, expiredResult.reason], [false, 'session-expired']);
expired = false;
const offline = await fetchCurriculum({ cookies, base: 'http://127.0.0.1:1' });
check('连不上 → network-error', [offline.ok, offline.reason], [false, 'network-error']);
const noCookie = await fetchCurriculum({ cookies: [], base });
check('无会话 → no-cookie', [noCookie.ok, noCookie.reason], [false, 'no-cookie']);

// 研究生 → 明确 unsupported-student-type，不按本科硬解析。
const graduateServer = createServer(async (req, res) => {
  res.writeHead(200, { 'content-type': 'application/json' });
  res.end(JSON.stringify({ XH: '2024000001', NJMC: '2024级', PYLX: '研究生' }));
});
await new Promise((resolve) => graduateServer.listen(0, '127.0.0.1', resolve));
const graduate = await fetchCurriculum({ cookies, base: `http://127.0.0.1:${graduateServer.address().port}` });
check('研究生 → unsupported-student-type', [graduate.ok, graduate.reason], [false, 'unsupported-student-type']);
graduateServer.close();
server.close();

/* ---------------------------------------------------------------- 汇总 */

console.log('');
if (fail > 0) {
  console.log(`✗ 培养方案自检失败：${fail} 项（通过 ${pass} 项）`);
  process.exit(1);
}
console.log(`✓ 培养方案自检通过：${pass} 项`);
