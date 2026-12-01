/**
 * 自检：.ics 导出（buildIcs）与导出 → 导入往返。
 *
 * 完全离线：用一份构造的 state 覆盖常见的周次形态（连续 / 单双周 / 不连续 /
 * 不规则），逐条断言 RFC 5545 的转义、折行、CRLF、UID 稳定性与 RRULE，
 * 再把导出的文本交回 `importIcs`，确认课程数、星期、节次、周次与特殊字符不变。
 *
 * 真实日历客户端（Google / Outlook / 手机）的导入仍要人工验收；
 * 这里验证的是文本与解析行为，不替代那一步。
 */

import assert from 'node:assert/strict';
import { emptyState, normalizeState } from '../lib/store.js';
import {
  buildIcs, icsFilename, unfold, importIcs, escapeIcsText, weekRuns,
} from '../lib/ics.js';

let pass = 0;
let fail = 0;
function check(label, actual, expected) {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  if (ok) { pass += 1; console.log(`  ✓ ${label}`); }
  else { fail += 1; console.log(`  ✗ ${label}\n      期望 ${JSON.stringify(expected)}\n      实际 ${JSON.stringify(actual)}`); }
}
function ok(label, detail = '') {
  pass += 1;
  console.log(`  ✓ ${label}${detail === '' ? '' : `（${detail}）`}`);
}
function must(label, condition, detail = '') {
  if (condition) ok(label, detail);
  else { fail += 1; console.log(`  ✗ ${label}${detail === '' ? '' : `\n      ${detail}`}`); }
}

/* ------------------------------------------------------------ 1. 构造数据 */

const base = emptyState();
const state = normalizeState({
  ...base,
  term: { code: '2026-20271', label: '2026 秋季', startDate: '2026-08-31', totalWeeks: 20, campus: 'benbu' },
  timetables: [
    { id: 'tt_import', name: '2026 秋季', kind: 'imported', term: '2026-20271', createdAt: '2026-08-31T00:00:00.000Z' },
    { id: 'tt_custom', name: '自定义课表', kind: 'custom', term: '', createdAt: '2026-08-31T00:00:00.000Z' },
  ],
  activeTimetableId: 'tt_import',
  courses: [
    {
      id: 'c_plasma', timetableId: 'tt_import', name: '等离子体物理', teacher: '王莹', classroom: '正心603',
      dayOfWeek: 1, beginSection: 1, sectionCount: 2, weeks: [1, 2, 3, 4, 5, 6, 7, 8, 9],
    },
    {
      id: 'c_quantum', timetableId: 'tt_import', name: '量子力学', teacher: '霍雷', classroom: '致知21',
      dayOfWeek: 2, beginSection: 5, sectionCount: 2, weeks: [1, 3, 5, 7, 9, 11, 13, 15],
    },
    {
      id: 'c_split', timetableId: 'tt_import', name: '光电信号检测与处理', teacher: '靳辰飞', classroom: '正心524',
      dayOfWeek: 3, beginSection: 3, sectionCount: 2, weeks: [1, 2, 3, 4, 5, 6, 7, 8, 9, 11, 12, 13, 14, 15, 16],
    },
    {
      id: 'c_irregular', timetableId: 'tt_import', name: '加速器物理导论', teacher: '刘剑利', classroom: '正心217',
      dayOfWeek: 4, beginSection: 7, sectionCount: 2, weeks: [1, 2, 4, 6],
    },
    {
      id: 'c_special', timetableId: 'tt_import',
      name: '量子,力学;实验\\A\nB（超长课程名称用于验证 RFC 5545 折行）', teacher: '姜越', classroom: '正心,603;东',
      dayOfWeek: 5, beginSection: 10, sectionCount: 2, weeks: [2, 4, 6, 8],
    },
    {
      id: 'c_other', timetableId: 'tt_custom', name: '别的课表', teacher: '', classroom: 'D404',
      dayOfWeek: 6, beginSection: 1, sectionCount: 2, weeks: [1, 2],
    },
  ],
  exams: [
    {
      id: 'e_final', timetableId: 'tt_import', name: '加速器物理导论', type: '期末',
      date: '2026-11-27', start: '10:00', end: '11:30', beginSection: 3, sectionCount: 2,
      room: '正心217', seat: '12', time: '2026年11月27日(第13周 星期五)10:00-11:30',
    },
    {
      id: 'e_undated', timetableId: 'tt_import', name: '日期没识别', type: '补考',
      date: '', start: '', end: '', beginSection: 0, sectionCount: 0, room: '', seat: '', time: '等通知',
    },
  ],
});

const NOW = '2026-12-01T12:00:00Z';
const text = buildIcs(state, { now: NOW });

/* ------------------------------------------------------- 2. RFC 5545 外形 */

console.log('=== 1. RFC 5545 外形 ===');
must('以 BEGIN:VCALENDAR 开头', text.startsWith('BEGIN:VCALENDAR\r\n'));
must('以 END:VCALENDAR + CRLF 结尾', text.endsWith('END:VCALENDAR\r\n'));
must('只有 CRLF 换行', !/[^\r]\n/.test(text), '出现裸 LF');
must('行宽不超过 75 字节', text.split('\r\n').every((line) => Buffer.byteLength(line, 'utf8') <= 75));
const unfolded = unfold(text);
must('包含 VERSION:2.0', unfolded.some((line) => line === 'VERSION:2.0'));
must('包含 PRODID', unfolded.some((line) => line.startsWith('PRODID:')));
must('包含 X-WR-CALNAME', unfolded.some((line) => line.startsWith('X-WR-CALNAME:2026 秋季')));
const begins = unfolded.filter((line) => line === 'BEGIN:VEVENT').length;
const ends = unfolded.filter((line) => line === 'END:VEVENT').length;
check('VEVENT 数量', begins, 8);
check('VEVENT 成对', ends, begins);
ok('CRLF / 折行 / 日历头');

/* -------------------------------------------------------------- 3. RRULE */

console.log('=== 2. 周次 → RRULE ===');
const has = (needle) => unfolded.includes(needle);
const byNameSource = (id) => state.courses.find((course) => course.id === id);
must('连续周次用 COUNT=9', has('RRULE:FREQ=WEEKLY;COUNT=9'));
must('单双周用 INTERVAL=2', has('RRULE:FREQ=WEEKLY;INTERVAL=2;COUNT=8'));
must('不连续拆出第二段 COUNT=6', has('RRULE:FREQ=WEEKLY;COUNT=6'));
must('不规则周次拆成多段（1-2 连续）', has('RRULE:FREQ=WEEKLY;COUNT=2'));
must('RRULE 行数', unfolded.filter((line) => line.startsWith('RRULE:')).length === 7,
  'plasma / quantum / split×2 / irregular×2 / special；单周段不出 RRULE');
check('周次分段函数', weekRuns([1, 3, 5, 8, 9]), [
  { weeks: [1, 3, 5], interval: 2 },
  { weeks: [8, 9], interval: 1 },
]);
check('空周次分段', weekRuns([]), []);
check('单周分段', weekRuns([7]), [{ weeks: [7], interval: 1 }]);

/* ------------------------------------------------------------- 4. 字段 */

console.log('=== 3. 字段与转义 ===');
must('课程 SUMMARY 在', has('SUMMARY:等离子体物理'));
must('课程 LOCATION 在', has('LOCATION:正心603'));
must('考试 LOCATION 用考场', has('LOCATION:正心217'));
must('考试 DESCRIPTION 带类型与座位', has('DESCRIPTION:类型 期末 · 座位 12'));
must('课程事件标记 X-HITA-KIND:course', unfolded.filter((line) => line === 'X-HITA-KIND:course').length === 7);
must('考试事件标记 X-HITA-KIND:exam', unfolded.filter((line) => line === 'X-HITA-KIND:exam').length === 1);
must('逗号转义', has(`SUMMARY:${escapeIcsText(byNameSource('c_special').name)}`));
must('教室里的逗号与分号转义', has('LOCATION:正心\\,603\\;东'));
check('转义纯函数', escapeIcsText('a,b;c\\d\ne'), 'a\\,b\\;c\\\\d\\ne');
must('长标题确实折行', text.split('\r\n').some((line) => line.startsWith(' ')));
must('折行后仍能还原完整转义标题', unfolded.some((line) => line.startsWith('SUMMARY:量子\\,力学\\;实验\\\\A\\nB')));
ok('字段完整 / 特殊字符转义');

/* --------------------------------------------------------------- 5. 筛选 */

console.log('=== 4. include / timetable 筛选 ===');
const onlyCourses = buildIcs(state, { include: 'course', now: NOW });
must('include=course 不含考试', !unfold(onlyCourses).some((line) => line === 'X-HITA-KIND:exam'));
const onlyExams = buildIcs(state, { include: 'exam', now: NOW });
must('include=exam 只有考试', unfold(onlyExams).filter((line) => line === 'BEGIN:VEVENT').length === 1);
const other = buildIcs(state, { timetableId: 'tt_custom', now: NOW });
must('指定课表只导出那份', unfold(other).some((line) => line === 'SUMMARY:别的课表') && !unfold(other).some((line) => line === 'SUMMARY:等离子体物理'));
let unknownThrew = false;
try { buildIcs(state, { timetableId: 'tt_missing', now: NOW }); } catch (error) { unknownThrew = String(error.message).includes('没有这份课表'); }
must('未知课表报错而不是静默空文件', unknownThrew);
must('缺省文件名用学期代码', icsFilename(state, {}) === 'hita-2026-20271.ics');
ok('include / timetable 参数');

/* ------------------------------------------------------------ 6. 往返 */

console.log('=== 5. 导出 → 导入往返 ===');
const roundtrip = importIcs(text, state.term);
check('往返课程数', roundtrip.courses.length, 5);
const byName = new Map(roundtrip.courses.map((course) => [course.name, course]));
for (const expected of state.courses.filter((course) => course.timetableId === 'tt_import')) {
  const actual = byName.get(expected.name);
  const label = `往返 ${expected.name.replace(/\n/g, '\\n')}`;
  if (actual === undefined) { check(label, null, { dayOfWeek: expected.dayOfWeek }); continue; }
  check(`${label} · 星期`, actual.dayOfWeek, expected.dayOfWeek);
  check(`${label} · 起始节`, actual.beginSection, expected.beginSection);
  check(`${label} · 节数`, actual.sectionCount, expected.sectionCount);
  check(`${label} · 周次`, actual.weeks, expected.weeks);
  check(`${label} · 教师`, actual.teacher, expected.teacher);
  check(`${label} · 教室`, actual.classroom, expected.classroom);
}
check('往返考试数', roundtrip.exams.length, 1);
const exam = roundtrip.exams[0];
check('往返考试名称', exam.name, '加速器物理导论');
check('往返考试类型', exam.type, '期末');
check('往返考试座位', exam.seat, '12');
check('往返考试考场', exam.room, '正心217');
check('往返考试日期', exam.date, '2026-11-27');
check('往返考试时刻', [exam.start, exam.end], ['10:00', '11:30']);
ok('导出再导入：课程数 / 星期 / 节次 / 周次 / 考试');

/* ------------------------------------------------------- 7. UID 稳定性 */

console.log('=== 6. UID 稳定性 ===');
const uids = unfolded.filter((line) => line.startsWith('UID:')).map((line) => line.slice(4));
must('每个 VEVENT 一个 UID', uids.length === begins);
must('UID 不重复', new Set(uids).size === uids.length);
must('课程 UID 用 course.id', uids.includes('c_plasma@dsh-hita'));
must('多段课程 UID 带段号', uids.includes('c_split-1@dsh-hita') && uids.includes('c_split-2@dsh-hita'));
must('考试 UID 用 exam.id', uids.includes('e_final@dsh-hita'));
const again = buildIcs(state, { now: NOW });
check('同一份数据重复导出完全一致', again, text);
ok('UID 唯一且稳定');

/* ---------------------------------------------------------------- 汇总 */

console.log('');
if (fail > 0) {
  console.log(`✗ .ics 导出自检失败：${fail} 项（通过 ${pass} 项）`);
  process.exit(1);
}
console.log(`✓ .ics 导出自检通过：${pass} 项`);
