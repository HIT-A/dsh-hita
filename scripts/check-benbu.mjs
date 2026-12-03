/**
 * 自检：本部三个只读接口（学习进度 / 毕业学分要求 / 学生选课）。
 *
 * 覆盖：
 * 1. HTML 表格 / 表单解析：按表头认列、rowspan、form action/method、select 默认值；
 * 2. 三个页面解析：进度三块、培养方案三块、选课已选/备选、时间与余量；
 * 3. 培养方案组装：要求与完成情况按模块名合并，未知完成情况保留 null；
 * 4. 本地假教务端到端：GET/POST、表单字段、Cookie 回存、失败分级、need-parameters；
 * 5. 只读边界：模块里没有提交选课 / 写 state / 写快照的代码；
 * 6. 选课建议：用组装出的缺口与候选跑冲突与排序。
 *
 * 真实教务会话未拿到；下面的 HTML 是按 issue #28 记录的 2026-12-02 表头与样例行
 * 构造的 fixture，不是原始抓包。它证明解析与请求逻辑，不证明线上页面完全一致。
 */

import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtemp, mkdir, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createStore, emptyState, normalizeState } from '../lib/store.js';
import {
  parseMeetingText, parseProgressPage, parseCreditRequirementsPage,
  parseSelectedCoursesPage, parseYxkcPage, parseCatalogListPage, parseSelectionPage,
  curriculumFromBenbu, fetchProgress, fetchCreditRequirements, fetchSelectionBenbu,
  fetchBenbuCurriculum, BENBU_SELECTION_CATEGORIES, READ_ONLY,
} from '../lib/benbu-eas.js';
import { gapsFromCurriculum } from '../lib/curriculum.js';
import { advise, occupiedSlots, selectedSlots } from '../lib/advising.js';
import { createActions } from '../lib/routes.js';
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

/* ------------------------------------------------------------ fixtures */

const progressHtml = `<html><body>
<div class="title">进度查询</div>
<div class="info">截至学年学期到：2026秋季</div>
<table class="addlist_01">
  <tr><th>要求门数</th><th>已完成门数</th><th>未完成门数</th><th>要求学分</th><th>已完成学分</th><th>未完成学分</th></tr>
  <tr><td>43</td><td>38</td><td>5</td><td>100.0</td><td>86.5</td><td>13.5</td></tr>
</table>
<table class="addlist_01">
  <tr><th>指标名称</th><th>学分类别</th><th>要求学分</th><th>已完成</th><th>未完成</th></tr>
  <tr><td>创新创业与社会实践</td><td>创新创业,创新学分课程,创新MOOC</td><td>6</td><td>3.5</td><td>2.5</td></tr>
  <tr><td>四史</td><td>素质核心（四史）,素质选修（四史）</td><td>1</td><td>0</td><td>1</td></tr>
  <tr><td>艺术与审美</td><td>素质核心（艺术与审美）</td><td>2</td><td>0</td><td>2</td></tr>
</table>
<table class="addlist_01">
  <tr><th>模块名称</th><th>是否必修</th><th>已完成门数|要求门数</th><th>已完成学分|要求学分</th><th>已完成模块数|要求模块数</th><th>模块是否通过</th></tr>
  <tr><td>专业选修课</td><td>是</td><td>2|0</td><td>4|2.0</td><td>0|0</td><td>已通过</td></tr>
  <tr><td>专业核心课</td><td>是</td><td>7|10</td><td>20|30</td><td>0|0</td><td>未通过</td></tr>
</table>
</body></html>`;

const creditPageHtml = `<html><body>
<table><tr><th>专业方向名称</th><th>要求模块数</th><th>学分</th></tr></table>
<form action="/pyfa/queryPyfx" method="post">
  <input type="hidden" name="fhlj" value="pyfa/queryPyfx" />
  <select name="pageBbh">
    <option value="">请选择</option>
    <option value="2022版执行培养方案" selected>2022版执行培养方案</option>
    <option value="2012版">2012版</option>
  </select>
  <select name="pageYxdm">
    <option value="">请选择</option>
    <option value="16" selected>物理学院</option>
  </select>
  <select name="pageZydm">
    <option value="">请选择</option>
    <option value="0702" selected>物理学</option>
  </select>
  <input type="submit" value="查 询" />
</form>
</body></html>`;

const creditNoParamsHtml = `<html><body>
<form action="/pyfa/queryPyfx" method="post">
  <select name="pageBbh"><option value="">请选择</option><option value="2022版执行培养方案">2022版执行培养方案</option></select>
  <select name="pageYxdm"><option value="">请选择</option><option value="16">物理学院</option></select>
  <select name="pageZydm"><option value="">请选择</option><option value="0702">物理学</option></select>
</form>
</body></html>`;

const creditResultHtml = `<html><body>
<table><tr><th>专业方向名称</th><th>要求模块数</th><th>学分</th></tr>
  <tr><td>物理学</td><td>5</td><td>160</td></tr></table>
<table><tr><th>模块代码</th><th>模块名称</th><th>要求门数</th><th>要求学分</th><th>是否必修</th><th>课程类别</th></tr>
  <tr><td>M01</td><td>专业核心课</td><td>10</td><td>30</td><td>必修</td><td>专业课程</td></tr>
  <tr><td>M02</td><td>专业选修课</td><td>4</td><td>2</td><td>选修</td><td>专业课程</td></tr>
  <tr><td>M03</td><td>通识课</td><td>2</td><td>4</td><td>选修</td><td>通识课程</td></tr></table>
<table><tr><th>课程类别</th><th>学分</th></tr>
  <tr><td>专业课程</td><td>32</td></tr>
  <tr><td>通识课程</td><td>4</td></tr></table>
</body></html>`;

const selectedHtml = `<html><body>
<select name="xnxq"><option value="2026-20271" selected>2026秋季</option><option value="2027-20281">2027春季</option></select>
<table class="addlist_01">
  <tr><th>学年学期</th><th>课程代码</th><th>课程名称</th><th>课序号</th><th>课程类别</th><th>课程性质</th><th>开课院系</th><th>上课老师</th><th>上课地点</th><th>学分</th><th>总学时</th><th>教参数量</th><th>操作</th></tr>
  <tr><td>2026秋季</td><td>22PH22017</td><td>量子力学</td><td>001</td><td>其他</td><td>必修</td><td>物理学院</td><td>霍雷</td><td>致知21</td><td>4</td><td>64</td><td>0</td><td>查看</td></tr>
  <tr><td>2026秋季</td><td>22PE13005</td><td>体育（5）</td><td>030</td><td>体育</td><td>必修</td><td>体育部</td><td>王忠波</td><td>游泳馆</td><td>0.5</td><td>16</td><td>0</td><td>查看</td></tr>
</table>
</body></html>`;

const yxkcHtml = `<html><body>
<table>
  <tr><th>序号</th><th>课程代码</th><th>课程名称</th><th>校区</th><th>上课信息</th><th>课程类别</th><th>课程性质</th><th>开课院系</th><th>学分</th><th>已选/容量</th><th>选课时间</th><th>选课结果</th></tr>
  <tr><td>1</td><td>22PH22017</td><td>量子力学</td><td>一校区</td><td>霍雷 · [1-17周]星期二第5,6节◇致知21，[1-17周]星期四第3,4节◇致知12</td><td>其他</td><td>必修</td><td>物理学院</td><td>4.0</td><td>98/94</td><td>2026-08-24 08:04:18</td><td>已生效</td></tr>
  <tr><td>2</td><td>22PE13005</td><td>体育（5）</td><td>一校区</td><td>王忠波 · [1-17周]星期三第3,4节◇游泳馆</td><td>体育</td><td>必修</td><td>体育部</td><td>0.5</td><td>30/30</td><td>2026-08-24 08:04:21</td><td>已生效</td></tr>
</table>
</body></html>`;

const catalogPageHtml = `<html><body>
<div class="warn">不在学生选课时间范围内！</div>
<div>学生选课时间：2026-09-07 12:30 ~ 2026-09-14 16:00</div>
<form action="/xsxk/queryXsxkList" method="post">
  <input type="hidden" name="pageXklb" value="bx" />
  <input type="hidden" name="pageXnxq" value="2026-20271" />
  <input type="text" name="pageKcmc" value="" />
  <select name="pageKkxiaoqu"><option value="">全部校区</option><option value="1">一校区</option></select>
  <input type="submit" value="查 询" />
</form>
<table><tr><th>序号</th><th>课程代码</th><th>课程名称</th><th>校区</th><th>上课信息</th><th>课程类别</th><th>课程性质</th><th>开课院系</th><th>学分</th><th>学时</th><th>已选/容量</th></tr></table>
</body></html>`;

const catalogListHtml = `<html><body>
<table>
  <tr><th>序号</th><th>课程代码</th><th>课程名称</th><th>校区</th><th>上课信息</th><th>课程类别</th><th>课程性质</th><th>开课院系</th><th>学分</th><th>学时</th><th>已选/容量</th></tr>
  <tr><td>1</td><td>22MA47003</td><td>概率论与数理统计思维训练与实践</td><td>一校区</td><td>方茹 · [3,4周]周二1,2,3,4节◇正心14,[3,4周]周四1,2,3,4节◇正心14</td><td>全校任选</td><td>任选</td><td>数学学院</td><td>0.0</td><td>16</td><td>135/250</td></tr>
  <tr><td>2</td><td>22MA47003</td><td>概率论与数理统计思维训练与实践</td><td>二校区</td><td>方茹 · [3,4周]周二1,2,3,4节◇B11,[3,4周]周四1,2,3,4节◇B11</td><td>全校任选</td><td>任选</td><td>数学学院</td><td>0.0</td><td>16</td><td>13/300</td></tr>
  <tr><td>3</td><td>22PH32027</td><td>等离子体物理</td><td>一校区</td><td>王莹 · [1-16周]星期一第1,2节◇正心603</td><td>其他</td><td>选修</td><td>物理学院</td><td>2.0</td><td>32</td><td>10/40</td></tr>
</table>
</body></html>`;

/* --------------------------------------------------------- 1. 解析器 */

console.log('=== 1. 培养方案页面解析 ===');
const progress = parseProgressPage(progressHtml);
must('进度页能解析', progress !== undefined);
check('截至学期', progress.termLabel, '2026秋季');
check('必修汇总学分', [progress.summary.requiredCredits, progress.summary.completedCredits, progress.summary.remainingCredits], [100, 86.5, 13.5]);
check('必修汇总门数', [progress.summary.requiredCourses, progress.summary.completedCourses, progress.summary.remainingCourses], [43, 38, 5]);
check('学分类别数', progress.categories.length, 3);
check('学分类别字段', [progress.categories[1].name, progress.categories[1].required, progress.categories[1].completed, progress.categories[1].remaining], ['四史', 1, 0, 1]);
check('模块数', progress.modules.length, 2);
check('模块完成情况', [progress.modules[1].name, progress.modules[1].completedCredits, progress.modules[1].requiredCredits, progress.modules[1].passed], ['专业核心课', 20, 30, false]);
check('模块两值一格', [progress.modules[0].completedCourses, progress.modules[0].requiredCourses], [2, 0]);
check('坏 HTML 返回 undefined', parseProgressPage('<html><body>没有表格</body></html>'), undefined);

const creditPage = parseCreditRequirementsPage(creditPageHtml);
must('毕业要求页面能解析', creditPage !== undefined);
check('表单参数默认值', creditPage.params, { bbh: '2022版执行培养方案', yxdm: '16', zydm: '0702' });
check('院系可选项', creditPage.options.yxdm.map((row) => row.label), ['请选择', '物理学院']);
check('空表不编造模块', creditPage.modules, []);
const creditResult = parseCreditRequirementsPage(creditResultHtml);
check('专业方向', creditResult.directions, [{ name: '物理学', requiredModules: 5, credits: 160 }]);
check('模块要求', [creditResult.modules.length, creditResult.modules[0].code, creditResult.modules[0].requiredCredits, creditResult.modules[0].requiredNature], [3, 'M01', 30, true]);
check('课程类别学分', creditResult.creditCategories, [{ name: '专业课程', credits: 32 }, { name: '通识课程', credits: 4 }]);

console.log('=== 2. 选课页面解析 ===');
const selectedPage = parseSelectedCoursesPage(selectedHtml);
check('选课学期列表', selectedPage.terms.map((row) => row.value), ['2026-20271', '2027-20281']);
check('已选课程数', selectedPage.courses.length, 2);
check('已选课程字段', [selectedPage.courses[0].code, selectedPage.courses[0].name, selectedPage.courses[0].classNumber, selectedPage.courses[0].credits], ['22PH22017', '量子力学', '001', 4]);
const yxkc = parseYxkcPage(yxkcHtml);
check('已选明细数', yxkc.courses.length, 2);
check('已选明细时间', yxkc.courses[0].slots.map((slot) => [slot.dayOfWeek, slot.beginSection, slot.endSection, slot.weeks.length, slot.classroom]), [[2, 5, 6, 17, '致知21'], [4, 3, 4, 17, '致知12']]);
check('已选明细余量', [yxkc.courses[0].selectedCount, yxkc.courses[0].capacity, yxkc.courses[0].remaining], [98, 94, -4]);
check('已选明细教师', yxkc.courses[0].teacher, '霍雷');
const catalog = parseCatalogListPage(catalogListHtml);
check('备选课程数（同一门课两个教学班）', catalog.courses.length, 3);
check('0 学分保留', catalog.courses[0].credits, 0);
check('备选课程余量', [catalog.courses[0].selectedCount, catalog.courses[0].capacity, catalog.courses[0].remaining], [135, 250, 115]);
check('备选课程时间', catalog.courses[2].slots[0].weeks.length, 16);
const selectionPage = parseSelectionPage(catalogPageHtml);
must('选课页能认出查询表单', selectionPage.form !== null);
check('查询表单 action/method', [selectionPage.form.action, selectionPage.form.method], ['/xsxk/queryXsxkList', 'post']);
check('选课时间提示', [selectionPage.inSelectionWindow, selectionPage.notice.includes('不在学生选课时间范围内')], [false, true]);
check('查询表单字段', Object.fromEntries(selectionPage.form.fields.filter((field) => field.name.startsWith('page')).map((field) => [field.name, field.value])), {
  pageXklb: 'bx', pageXnxq: '2026-20271', pageKcmc: '', pageKkxiaoqu: '',
});

console.log('=== 3. 上课信息时间 ===');
const meetings = parseMeetingText('霍雷 · [1-17周]星期二第5,6节◇致知21，[1-17周]星期四第3,4节◇致知12');
check('两段上课信息', meetings.length, 2);
check('周次 / 节次 / 教室', [meetings[0].weeks.length, meetings[0].beginSection, meetings[0].endSection, meetings[0].classroom], [17, 5, 6, '致知21']);
check('同一天多个连续节次', parseMeetingText('崔洪国 · [1-4周]周四9,10,11,12节◇B12')[0].sectionCount, 4);
check('不连续节次拆开', parseMeetingText('[1周]周一第1,3节◇正心')[1].beginSection, 3);
check('实验课没有星期节次 → 时间未知', parseMeetingText('王健 · {2-16周}'), []);

/* ----------------------------------------------- 4. 培养方案组装 */

console.log('=== 4. 培养方案组装 ===');
const requirements = {
  fetchedAt: '2026-12-03T01:00:00.000Z',
  params: { bbh: '2022版执行培养方案', yxdm: '16', zydm: '0702' },
  directions: creditResult.directions,
  modules: creditResult.modules,
  creditCategories: creditResult.creditCategories,
  notices: [],
};
const curriculum = curriculumFromBenbu({
  progress: { fetchedAt: '2026-12-03T00:00:00.000Z', ...progress },
  requirements,
});
check('总学分取必修汇总', [curriculum.totalRequired, curriculum.totalCompleted, curriculum.totalRemaining], [100, 86.5, 13.5]);
check('学分类别数', curriculum.categories.length, 3);
check('模块按名称合并', curriculum.groups.map((group) => [group.name, group.required, group.completed, group.passed]), [
  ['专业核心课', 30, 20, false],
  ['专业选修课', 2, 4, true],
  ['通识课', 4, null, null],
]);
check('来源标记', [curriculum.source, curriculum.sourceLabel.includes('本部教务')], ['benbu-eas', true]);
const gaps = gapsFromCurriculum({ ...curriculum, fetchedAt: curriculum.fetchedAt, categories: curriculum.categories, groups: curriculum.groups });
must('缺口包含四史', gaps.categories.some((item) => item.name === '四史'));
must('缺口包含未修满模块', gaps.groups.some((item) => item.name === '专业核心课'));
must('未知完成情况的模块不算缺口', !gaps.groups.some((item) => item.name === '通识课'), JSON.stringify(gaps.groups.map((item) => item.name)));

/* ------------------------------------------------- 5. 假教务端到端 */

console.log('=== 5. 端到端：本地假教务 ===');
const seen = [];
let mode = 'ok';
let creditPageFixture = creditPageHtml;
const server = createServer(async (req, res) => {
  const url = new URL(req.url, 'http://local');
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  const body = Buffer.concat(chunks).toString('utf8');
  const form = new URLSearchParams(body);
  seen.push({ path: url.pathname, method: req.method, query: url.searchParams, form, headers: req.headers });
  const html = (payload, status = 200) => {
    res.writeHead(status, { 'content-type': 'text/html; charset=utf-8' });
    res.end(payload);
  };
  if (mode === 'expired') {
    res.writeHead(401, { 'content-type': 'text/html' });
    res.end('页面过期，请重新登录');
    return;
  }
  if (mode === 'page-expired') return html('页面过期，请重新登录');
  if (mode === 'login') return html('<html><body><form action="/authserver/login"><input name="username" /></form></body></html>');
  if (mode === 'bad-html') return html('<html><body>oops</body></html>');
  if (url.pathname === '/jdcx/queryXsjdcx') return html(progressHtml);
  if (url.pathname === '/pyfa/queryPyfx') {
    if (req.method === 'POST') {
      const bbh = form.get('pageBbh');
      if (bbh === '' || bbh === null) return html(creditNoParamsHtml);
      return html(creditResultHtml);
    }
    return html(creditPageFixture);
  }
  if (url.pathname === '/kbcx/queryXsxkXq') return html(selectedHtml);
  if (url.pathname === '/xsxk/queryYxkc') return html(yxkcHtml);
  if (url.pathname === '/xsxk/queryXsxk') return html(catalogPageHtml);
  if (url.pathname === '/xsxk/queryXsxkList') return html(catalogListHtml);
  res.writeHead(404);
  res.end('not found');
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const base = `http://127.0.0.1:${server.address().port}`;
const cookies = [
  { name: 'JSESSIONID', value: 'fixture', path: '/', domain: '127.0.0.1' },
  { name: 'HIT', value: 'fixture', path: '/', domain: '127.0.0.1' },
];

const progressFetched = await fetchProgress({ cookies, base, now: '2026-12-03T02:00:00.000Z' });
check('进度接口成功', progressFetched.ok, true);
check('进度 fetchedAt', progressFetched.progress.fetchedAt, '2026-12-03T02:00:00.000Z');
check('进度 Cookie 回存', Array.isArray(progressFetched.jar) && progressFetched.jar.length > 0, true);

const creditFetched = await fetchCreditRequirements({ cookies, base, now: '2026-12-03T02:00:00.000Z' });
check('毕业要求接口成功', creditFetched.ok, true);
check('毕业要求模块数', creditFetched.requirements.modules.length, 3);
check('毕业要求参数', creditFetched.requirements.params, { bbh: '2022版执行培养方案', yxdm: '16', zydm: '0702' });
const creditPost = seen.filter((row) => row.path === '/pyfa/queryPyfx' && row.method === 'POST').at(-1);
check('毕业要求用表单值 POST', [creditPost?.form.get('pageBbh'), creditPost?.form.get('pageYxdm'), creditPost?.form.get('pageZydm')], ['2022版执行培养方案', '16', '0702']);

const selectionFetched = await fetchSelectionBenbu({ cookies, base, semester: '2026-20271', now: '2026-12-03T02:00:00.000Z' });
check('选课接口成功', selectionFetched.ok, true);
check('已选两门', selectionFetched.selected.length, 2);
check('已选补上上课时间', selectionFetched.selected[0].slots.length, 2);
check('备选三门', selectionFetched.available.length, 3);
check('备选同一门课两个教学班', selectionFetched.available.filter((course) => course.code === '22MA47003').length, 2);
check('非选课期提示', [selectionFetched.inSelectionWindow, selectionFetched.notice.includes('不在学生选课时间范围内')], [false, true]);
check('选课学期代码', selectionFetched.term.code, '2026-20271');
const selectedCall = seen.find((row) => row.path === '/kbcx/queryXsxkXq');
check('学生选课 GET + xnxq', [selectedCall?.method, selectedCall?.query.get('xnxq')], ['GET', '2026-20271']);
const detailCall = seen.find((row) => row.path === '/xsxk/queryYxkc');
check('已选明细 GET + pageXnxq', [detailCall?.method, detailCall?.query.get('pageXnxq')], ['GET', '2026-20271']);
const catalogCall = seen.find((row) => row.path === '/xsxk/queryXsxk');
check('备选页面 GET + pageXklb', [catalogCall?.method, catalogCall?.query.get('pageXklb')], ['GET', 'bx']);
const listCall = seen.find((row) => row.path === '/xsxk/queryXsxkList');
check('备选查询按表单 POST', [listCall?.method, listCall?.form.get('pageXklb'), listCall?.form.get('pageXnxq')], ['POST', 'bx', '2026-20271']);

const onlySelected = await fetchSelectionBenbu({ cookies, base, includeAvailable: false });
check('include=selected 不查备选', onlySelected.ok === true && onlySelected.available.length === 0, true);
check('非法学期 → bad-request', (await fetchSelectionBenbu({ cookies, base, semester: '2027' })).reason, 'bad-request');

const curriculumFetched = await fetchBenbuCurriculum({ cookies, base, now: '2026-12-03T02:00:00.000Z' });
check('培养方案接口成功', curriculumFetched.ok, true);
check('培养方案来源', curriculumFetched.curriculum.sourceLabel.includes('本部教务'), true);
check('培养方案模块数', curriculumFetched.curriculum.groups.length, 3);

/* need-parameters：下拉框都停在「请选择」。 */
creditPageFixture = creditNoParamsHtml;
const needParams = await fetchCreditRequirements({ cookies, base });
check('缺参数 → need-parameters', [needParams.ok, needParams.reason], [false, 'need-parameters']);
must('缺参数时给出可选项', needParams.options?.yxdm?.some((row) => row.label === '物理学院'), JSON.stringify(needParams.options));
const explicit = await fetchCreditRequirements({ cookies, base, bbh: '2022版执行培养方案', yxdm: '16', zydm: '0702' });
check('显式参数可查询', explicit.ok && explicit.requirements.modules.length === 3, true);
creditPageFixture = creditPageHtml;

mode = 'expired';
check('401 → session-expired', (await fetchProgress({ cookies, base })).reason, 'session-expired');
mode = 'page-expired';
check('页面过期 → session-expired', (await fetchProgress({ cookies, base })).reason, 'session-expired');
mode = 'login';
check('登录页 → session-expired', (await fetchProgress({ cookies, base })).reason, 'session-expired');
mode = 'bad-html';
check('坏 HTML → parse-error', (await fetchProgress({ cookies, base })).reason, 'parse-error');
mode = 'ok';
check('无 Cookie → no-cookie', (await fetchProgress({ cookies: [], base })).reason, 'no-cookie');
check('连不上 → network-error', (await fetchProgress({ cookies, base: 'http://127.0.0.1:1' })).reason, 'network-error');

/* ------------------------------------------- 5b. actions：路由层行为 */

console.log('=== 5b. 宿主 actions：三个只读接口 / 刷新 / 建议 ===');
const sandbox = await mkdtemp(join(tmpdir(), 'hita-benbu-selftest-'));
process.env.DSH_PROFILE_DIR = sandbox;
process.env.HITA_BENBU_BASE = base;
const store = createStore();
await mkdir(store.info().dir, { recursive: true });
await writeFile(join(store.info().dir, 'session.json'), JSON.stringify({
  campus: 'benbu',
  savedAt: '2026-12-03T00:00:00.000Z',
  cookies: [
    { name: 'JSESSIONID', value: 'fixture', domain: 'jwts-hit-edu-cn.vpn.hit.edu.cn', path: '/' },
    { name: 'HIT', value: 'fixture', domain: 'jwts-hit-edu-cn.vpn.hit.edu.cn', path: '/' },
  ],
}), 'utf8');
const actions = createActions({ store, news: null });
const stateFile = join(store.info().dir, 'state.json');
const stateBefore = await readFile(stateFile, 'utf8').catch(() => '');

const progressAction = await actions.progress();
check('actions.progress 成功', progressAction.ok, true);
check('actions.progress 不写 state', (await readFile(stateFile, 'utf8').catch(() => '')), stateBefore);
const creditAction = await actions.creditRequirements({});
check('actions.creditRequirements 成功', creditAction.ok, true);
check('actions.creditRequirements 不写 state', (await readFile(stateFile, 'utf8').catch(() => '')), stateBefore);
const selectionAction = await actions.selection({ semester: '2026-20271' });
check('actions.selection 成功', selectionAction.ok, true);
check('actions.selection 不写 state', (await readFile(stateFile, 'utf8').catch(() => '')), stateBefore);
check('三个接口都带 fetchedAt', [Boolean(progressAction.progress.fetchedAt), Boolean(creditAction.requirements.fetchedAt), Boolean(selectionAction.fetchedAt)], [true, true, true]);

const refreshAction = await actions.refreshCurriculum();
check('actions.refreshCurriculum 成功', refreshAction.ok, true);
check('刷新后 curriculum 来源', [refreshAction.curriculum.source, refreshAction.curriculum.sourceLabel.includes('本部教务')], ['benbu-eas', true]);
check('刷新后课程进度落 state（页面卡片用）', JSON.parse(await readFile(stateFile, 'utf8')).curriculum.source, 'benbu-eas');
check('刷新后模块数', refreshAction.curriculum.groups.length, 3);
check('未知完成情况的模块保留 null', refreshAction.curriculum.groups.find((group) => group.name === '通识课')?.completed, null);
const storedCurriculum = JSON.parse(await readFile(stateFile, 'utf8')).curriculum;
check('落盘后未知完成情况仍为 null（不是 0）', storedCurriculum.groups.find((group) => group.name === '通识课')?.completed, null);
check('落盘后未知完成门数仍为 null', storedCurriculum.groups.find((group) => group.name === '通识课')?.completedCourses, null);

const adviseAction = await actions.advising({ action: 'suggest', limit: 5 });
check('actions.advising 成功', adviseAction.ok, true);
must('actions.advising 有候选', Array.isArray(adviseAction.suggestions) && adviseAction.suggestions.length > 0, JSON.stringify(adviseAction.suggestions?.map((row) => row.name)));
must('actions.advising 是只读', adviseAction.readOnly === true);
server.close();

/* ------------------------------------------------------- 6. 选课建议 */

console.log('=== 6. 选课建议（复用 advising 引擎） ===');
const state = normalizeState({
  ...emptyState(),
  term: { code: '2026-20271', label: '2026 秋季', startDate: '2026-08-31', totalWeeks: 20, campus: 'benbu' },
  timetables: [{ id: 'tt1', name: '2026 秋季', kind: 'imported', term: '2026-20271' }],
  activeTimetableId: 'tt1',
  courses: [
    { id: 'c1', timetableId: 'tt1', name: '高等数学', classroom: '正心603', dayOfWeek: 1, beginSection: 1, sectionCount: 2, weeks: Array.from({ length: 16 }, (_, index) => index + 1), source: 'jwts' },
  ],
});
const candidates = [
  { id: 'a', code: '22PH32027', name: '等离子体物理', credits: 2, teacher: '王莹', department: '物理学院', nature: '选修', category: '其他', campus: '一校区', classroom: '正心603', capacity: 40, selectedCount: 10, remaining: 30, slots: [{ dayOfWeek: 1, beginSection: 1, endSection: 2, sectionCount: 2, weeks: [1, 2, 3], classroom: '正心603' }] },
  { id: 'b', code: '22MA47003', name: '概率论与数理统计思维训练与实践', credits: 0, teacher: '方茹', department: '数学学院', nature: '任选', category: '全校任选', campus: '一校区', classroom: '正心14', capacity: 250, selectedCount: 135, remaining: 115, slots: [{ dayOfWeek: 2, beginSection: 1, endSection: 4, sectionCount: 4, weeks: [3, 4], classroom: '正心14' }] },
  { id: 'c', code: '22SZ0001', name: '四史专题', credits: 1, teacher: '某老师', department: '马克思主义学院', nature: '任选', category: '素质选修（四史）', campus: '一校区', classroom: '正心14', capacity: 100, selectedCount: 90, remaining: 10, slots: [{ dayOfWeek: 5, beginSection: 5, endSection: 6, sectionCount: 2, weeks: [1, 2, 3], classroom: '正心14' }] },
];
const advice = advise({ state, curriculum, candidates, selected: selectionFetched.selected, limit: 10 });
check('候选总数', advice.total, 2);
check('冲突课被硬过滤', advice.excluded.map((row) => row.name), ['等离子体物理']);
must('缺口课排第一', advice.suggestions[0].name === '四史专题', JSON.stringify(advice.suggestions.map((row) => row.name)));
must('命中四史缺口', advice.suggestions[0].reasons.some((reason) => reason.includes('四史')), JSON.stringify(advice.suggestions[0].reasons));
must('0 学分课仍保留', advice.suggestions.some((row) => row.credits === 0));
must('已选课程也计入占用', selectedSlots(selectionFetched.selected).length === 3 && occupiedSlots(state).length === 1, `${selectedSlots(selectionFetched.selected).length}/${occupiedSlots(state).length}`);

/* ------------------------------------------------------- 7. 工具输出 */

console.log('=== 7. 工具输出 ===');
const toolDefs = buildToolDefs({
  progress: async () => ({ ok: true, progress: { fetchedAt: '2026-12-03T02:00:00.000Z', ...progress } }),
  creditRequirements: async (args) => (args?.bbh
    ? { ok: true, requirements: { fetchedAt: '2026-12-03T02:00:00.000Z', ...requirements } }
    : { ok: false, reason: 'need-parameters', message: '先选参数', options: { yxdm: [{ value: '16', label: '物理学院', selected: false }] } }),
  selection: async () => ({ ok: true, ...selectionFetched }),
  readState: async () => ({}),
}, () => ({}));
const byName = Object.fromEntries(toolDefs.map((definition) => [definition.name, definition]));
must('注册 hita_progress', byName.hita_progress !== undefined);
must('注册 hita_credit_requirements', byName.hita_credit_requirements !== undefined);
must('注册 hita_selection', byName.hita_selection !== undefined);
const progressTool = await byName.hita_progress.execute({}, {});
must('进度文本含 fetchedAt 与缺口', progressTool.text.includes('学习进度') && progressTool.text.includes('13.5'), progressTool.text.slice(0, 120));
const creditTool = await byName.hita_credit_requirements.execute({}, {});
must('毕业要求 need-parameters 文本列 options', creditTool.text.includes('need-parameters') && creditTool.text.includes('物理学院'), creditTool.text.slice(0, 200));
const creditToolOk = await byName.hita_credit_requirements.execute({ bbh: '2022版执行培养方案' }, {});
must('毕业要求文本含模块', creditToolOk.text.includes('专业核心课') && creditToolOk.text.includes('M01'), creditToolOk.text.slice(0, 120));
const selectionTool = await byName.hita_selection.execute({}, {});
must('选课文本含已选与备选', selectionTool.text.includes('已选课程') && selectionTool.text.includes('备选课程') && selectionTool.text.includes('不在学生选课时间范围内'), selectionTool.text.slice(0, 200));

/* ------------------------------------------------------- 8. 只读边界 */

console.log('=== 8. 只读边界 ===');
const source = await readFile(new URL('../lib/benbu-eas.js', import.meta.url), 'utf8');
must('模块声明 READ_ONLY', READ_ONLY === true);
must('没有提交选课的写路径', !/saveXsxk|addGouwuche|submitXsxk|queryXsxkSave|xsxk\/save/i.test(source));
must('没有写 state / 快照', !/writeFile|store\.update|saveSnapshot|createSnapshots/i.test(source));
must('选课类别清单含必修/全校任选', BENBU_SELECTION_CATEGORIES.some((row) => row.code === 'bx') && BENBU_SELECTION_CATEGORIES.some((row) => row.code === 'qxrx'));
must('全程没有提交选课请求', !seen.some((row) => /save|gouwuche|submit/i.test(row.path)), JSON.stringify(seen.map((row) => row.path)));

/* ---------------------------------------------------------------- 汇总 */

console.log('');
if (fail > 0) {
  console.log(`✗ 本部只读接口自检失败：${fail} 项（通过 ${pass} 项）`);
  process.exit(1);
}
console.log(`✓ 本部只读接口自检通过：${pass} 项`);
