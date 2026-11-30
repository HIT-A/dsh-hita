/**
 * 离线验收：不依赖网络，验证整条数据处理链。
 *
 * 网络断了（aTrust 网卡 Not Present）也能验证的部分：
 *   1. 真实教务 HTML → 15 门理论课
 *   2. sjjx HTML → 实验课
 *   3. eelab JSON → 实验课
 *   4. 合并去重 → 完整课表
 *   5. 考试 / 成绩解析
 *   6. 空闲教室 HTML / 参数校验（只读）
 */
import { parseTimetable, parseExams, parseScores, parseTerms } from '../lib/registrar.js';
import { parseSjjxHtml, parseEelabJson } from '../lib/experiments.js';
import {
  parseBuildingRows, parseEmptyClassroomHtml, availabilityOf,
  validateEmptyRoomQuery, timeRangeOf, EmptyRoomsParseError,
} from '../lib/empty-rooms.js';

let pass = 0;
let fail = 0;
function check(label, actual, expected) {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  if (ok) { pass += 1; console.log(`  ✓ ${label}`); }
  else { fail += 1; console.log(`  ✗ ${label}\n      期望 ${JSON.stringify(expected)}\n      实际 ${JSON.stringify(actual)}`); }
}

/* ---------------- 1. 真实教务 HTML（2026-11-27 抓取的结构） ---------------- */
console.log('=== 1. 教务理论课 ===');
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

const theory = parseTimetable(kbcxHtml);
// 5 门：等离子体物理、光电信号检测与处理、加速器物理导论、热力学与统计物理、体育（5）(游泳)
check('理论课门数', theory.length, 5);
const plasma = theory.find((c) => c.name === '等离子体物理');
check('课程名', plasma.name, '等离子体物理');
check('教师', plasma.teacher, '王莹');
check('教室', plasma.classroom, '正心603');
check('星期', plasma.dayOfWeek, 1);
check('起始节', plasma.beginSection, 1);
check('周次', plasma.weeks, [1, 2, 3, 4, 5, 6, 7, 8, 9]);
const swim = theory.find((c) => c.name === '体育（5）(游泳)');
check('游泳课周次', swim.weeks, [10, 11, 12, 13, 14, 15, 16, 17]);

/* ---------------- 2. sjjx 实验课（真实格式） ---------------- */
console.log('\n=== 2. sjjx 实验课 ===');
// 真实结构：表头 8 格（[空][星期一]…），数据 9 格（[时段][节次][周一]…）。
// 单元格用 `||` 分隔多门课，每门课是
//   |课程名|教师 [N周第M，K节] 上课形式[线下]教室，|时间||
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
const sjjx = parseSjjxHtml(sjjxHtml);
check('sjjx 门数', sjjx.length, 4);
check('课程名不是节次', sjjx.every((c) => !/^第?\d+[,，]\d+节$/.test(c.name)), true);
const physicsLab = sjjx.find((c) => c.name === '大学物理实验');
check('sjjx 教师', physicsLab.teacher, '张三');
check('sjjx 教室', physicsLab.classroom, '实验楼301');
check('sjjx 周次', physicsLab.weeks, [3]);
check('sjjx 节次', physicsLab.beginSection, 1);
const circuitLab = sjjx.find((c) => c.name === '电路实验');
check('一格多课：第二门也出来', circuitLab !== undefined, true);
check('sjjx 第二门教师', circuitLab.teacher, '李四');
const chem = sjjx.find((c) => c.name === '化学实验');
check('晚上时段定位到周六', chem.dayOfWeek, 6);
check('晚上时段节次', chem.beginSection, 9);

/* ---------------- 3. eelab 电子实验 ---------------- */
console.log('\n=== 3. eelab 电子实验 ===');
const eelab = parseEelabJson(JSON.stringify({
  code: 0,
  data: [
    { subjectName: '模拟电路实验', classDate: '2026-11-27', startTime: '10:00', endTime: '11:45', teacher: '赵六', address: '实验楼B302', labsName: '电子实验室' },
    { subjectName: '数字电路实验', classDate: '2026-12-04', startTime: '14:00', endTime: '15:45', teacher: '钱七', address: '实验楼B305', labsName: '' },
    { subjectName: '', classDate: '2026-12-01', startTime: '08:00' },
    { subjectName: '坏日期', classDate: 'not-a-date', startTime: '08:00' },
  ],
}));
check('eelab 有效门数（2 条坏数据被丢弃）', eelab.length, 2);
check('eelab 星期（11-27 是周五）', eelab[0].dayOfWeek, 5);
check('eelab 节次（10:00）', eelab[0].beginSection, 3);
check('eelab 教室合并', eelab[0].classroom, '实验楼B302(电子实验室)');
check('eelab source', eelab[0].source, 'eelab');
check('eelab 无 labsName 时不加括号', eelab[1].classroom, '实验楼B305');

/* ---------------- 4. 考试 ---------------- */
console.log('\n=== 4. 考试 ===');
/**
 * 表头用教务真实列名（课程名称 / 考试地点 / 考试时间）。
 * 解析器按表头文字定位列，不靠内容猜 —— 这是照 HITA Android / Aura 的
 * LegacyWebExams 改的，之前靠「找含年份的格当时间」在教务加列后会读错。
 */
const examHtml = `
<table>
<tr><th>序号</th><th>课程名称</th><th>考试地点</th><th>考试时间</th><th>座位号</th></tr>
<tr><td>1</td><td>加速器物理导论</td><td>一校区-正心楼-正心217</td><td>2026年12月18日(第16周 星期五)10:00-11:30</td><td>A12</td></tr>
</table>`;
const exams = parseExams(examHtml);
check('考试门数', exams === null ? -1 : exams.length, 1);
check('考试课程名', exams[0].name, '加速器物理导论');
check('考试日期', exams[0].date, '2026-12-18');
check('考试开始', exams[0].start, '10:00');
check('考试结束', exams[0].end, '11:30');
check('考试地点', exams[0].room, '一校区-正心楼-正心217');
check('考试节次', exams[0].beginSection, 3);

/** 「读不懂」与「没考试」必须分开 —— 认不出表头返回 null，不是空数组。 */
check('认不出表头 → null', parseExams('<table><tr><td>x</td></tr></table>'), null);
check('认出表头但无数据 → 空数组',
  parseExams('<table><tr><th>课程名称</th><th>考试地点</th><th>考试时间</th></tr></table>').length, 0);

/* ---------------- 5. 成绩 ---------------- */
console.log('\n=== 5. 成绩 ===');
const scoreHtml = `
<table>
<tr><th>最终成绩</th><th>课程名称</th><th>学分</th><th>参与学分绩</th></tr>
<tr><td>92</td><td>等离子体物理</td><td>3</td><td>是</td></tr>
<tr><td>优秀</td><td>量子力学</td><td>3</td><td>否</td></tr>
<tr><td></td><td>未出分</td><td>3</td><td>是</td></tr>
</table>`;
const scores = parseScores(scoreHtml);
check('成绩条数（空成绩跳过）', scores.length, 2);
check('成绩课程名', scores[0].name, '等离子体物理');
check('成绩分数', scores[0].score, '92');
check('参与学分绩-是', scores[0].inGpa, true);
check('参与学分绩-否', scores[1].inGpa, false);

/* ---------------- 6. 学期 ---------------- */
console.log('\n=== 6. 学期 ===');
const terms = parseTerms(`<select name="xnxq">
<option value="2026-20271" selected>2026秋季</option>
<option value="2026-20272">2027春季</option>
</select>`);
check('学期数', terms.length, 2);
check('当前学期', terms[0].current, true);
check('学期代码', terms[0].code, '2026-20271');

/* ---------------- 7. 空闲教室 ---------------- */
console.log('\n=== 7. 空闲教室（只读） ===');

/**
 * 构造与教务一致的 `table.dataTable`：第一列教室名，第二列人数，
 * 其后固定 42 格 = 7 天 × 6 个两节块。
 *
 * 第 3 个块（下标 2）是周一的第 5,6 节 —— 正好是验收里「今天下午 5-6 节」。
 */
const slotCells = (overrides = {}) => Array.from({ length: 42 }, (_, i) => (
  `<td>${overrides[i] ?? '&nbsp;'}</td>`
)).join('');
const emptyRoomHtml = `<table class="dataTable">
<tr><th>教室名称</th><th>人数</th>${'<th>时段</th>'.repeat(42)}</tr>
<tr><td>正心101</td><td>60人</td>${slotCells({ 2: '<div class="kjs_icon kjs_icon01"></div>' })}</tr>
<tr><td>正心102</td><td>40人</td>${slotCells()}</tr>
<tr><td>正心103</td><td></td>${slotCells({ 2: '<div class="kjs_icon kjs_icon03"></div>' })}</tr>
</table>`;
const roomRows = parseEmptyClassroomHtml(emptyRoomHtml);
check('教室数', roomRows.length, 3);
check('教室名', roomRows[0].name, '正心101');
check('容量', roomRows[0].capacity, 60);
check('容量缺失 → null', roomRows[2].capacity, null);
check('占用格 → 周一 5,6 节', roomRows[0].occupied, [{ day: 1, period: 5 }, { day: 1, period: 6 }]);
check('认不出的图标 → 未知（不当作空闲）', roomRows[2].unknown, [{ day: 1, period: 5 }, { day: 1, period: 6 }]);
check('周一 5-6：有课 → occupied', availabilityOf(roomRows[0], 1, 5, 6), 'occupied');
check('周一 5-6：无课 → free', availabilityOf(roomRows[1], 1, 5, 6), 'free');
check('周一 5-6：状态未知 → unknown', availabilityOf(roomRows[2], 1, 5, 6), 'unknown');
check('周二 5-6：周一那门课不影响', availabilityOf(roomRows[0], 2, 5, 6), 'free');

// 「没有空教室」与「页面认不出」必须分开：前者是空数组，后者抛错。
check('暂无数据 → 空数组', parseEmptyClassroomHtml(
  '<table class="dataTable"><tr><th>教室名称</th></tr><tr><td>暂无数据</td></tr></table>',
).length, 0);
let parseThrew = false;
try {
  parseEmptyClassroomHtml('<html><body>服务异常</body></html>');
} catch (error) {
  parseThrew = error instanceof EmptyRoomsParseError;
}
check('没有表格 → 解析错误（不是空列表）', parseThrew, true);

check('教学楼 JSON 数组', parseBuildingRows(JSON.stringify([{ DM: '01', MC: '正心楼' }])), [{ id: '01', name: '正心楼' }]);
check('教学楼 content 包装', parseBuildingRows(JSON.stringify({ content: [{ DM: '02', MC: '致知楼' }] })), [{ id: '02', name: '致知楼' }]);
parseThrew = false;
try {
  parseBuildingRows('<html>login</html>');
} catch (error) {
  parseThrew = error instanceof EmptyRoomsParseError;
}
check('教学楼非 JSON → 解析错误', parseThrew, true);

const term = { code: '2026-20271', startDate: '2026-08-31', totalWeeks: 20, campus: 'benbu' };
const good = validateEmptyRoomQuery({ date: '2026-12-01', beginSection: 5, endSection: 6 }, term);
check('合法参数 → ok', good.ok, true);
check('日期换算周次', good.query.week, 14);
check('日期换算星期（周二）', good.query.weekday, 2);
check('节次换算时间', good.query.timeRange, '13:45-15:30');
check('endSection 默认等于 beginSection',
  validateEmptyRoomQuery({ date: '2026-12-01', beginSection: 5 }, term).query.endSection, 5);
check('时间范围函数', [timeRangeOf(1, 1), timeRangeOf(9, 10)], ['08:00-08:50', '18:30-20:15']);

const badCases = [
  ['不存在的日期', { date: '2026-02-30', beginSection: 5 }, 'bad-request'],
  ['缺开始节', { date: '2026-12-01' }, 'bad-request'],
  ['开始节越界', { date: '2026-12-01', beginSection: 13 }, 'bad-request'],
  ['结束节早于开始节', { date: '2026-12-01', beginSection: 6, endSection: 5 }, 'bad-request'],
  ['不认识的校区', { date: '2026-12-01', beginSection: 5, campus: '火星' }, 'bad-request'],
  ['深圳校区不支持', { date: '2026-12-01', beginSection: 5, campus: 'shenzhen' }, 'unsupported-campus'],
  ['本部研究生不支持', { date: '2026-12-01', beginSection: 5, campus: 'benbu-grad' }, 'unsupported-campus'],
  ['日期不在学期内', { date: '2027-06-01', beginSection: 5 }, 'outside-term'],
];
for (const [label, args, reason] of badCases) {
  const result = validateEmptyRoomQuery(args, term);
  check(`${label} → ${reason}`, [result.ok, result.reason], [false, reason]);
  check(`${label} 有可读中文提示`, typeof result.message === 'string' && result.message.length > 8, true);
}
const noTerm = validateEmptyRoomQuery({ date: '2026-12-01', beginSection: 5 }, { ...term, code: '' });
check('没有学期代码 → term-unknown', [noTerm.ok, noTerm.reason], [false, 'term-unknown']);

console.log(`\n${fail === 0 ? '✓' : '✗'} 离线验收：${pass} 通过 / ${fail} 失败`);
process.exit(fail === 0 ? 0 : 1);
