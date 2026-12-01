/**
 * dsh-hita · 日历文件（.ics）导入 / 导出
 *
 * 为什么要这个入口：联网导入需要走浏览器登录；日历文件是另一条完全离线的路 ——
 * 学校发的校历、手机日历导出的课程、别人分享的 schedule.ics，都能直接读进来。
 *
 * 关键转换：ICS 里是**一次一条的具体日期事件**（8/31 08:00 那节课），
 * 而本插件的课程模型是**每周重复**（周一第 1-2 节，第 1-9 周）。
 * 所以导入要把同一门课的若干条事件合并回一条课程，并把日期折算成周次。
 * 合并键是「课名 + 地点 + 星期 + 起始节」，合并后的周次取并集。
 *
 * 导出（buildIcs）走的是相反方向，且只做零依赖的 RFC 5545 文本生成：
 * 连续周次用 `RRULE:FREQ=WEEKLY;COUNT=n`，单双周加 `INTERVAL=2`，
 * 不连续周次拆成多个 VEVENT。导入侧也认这种 WEEKLY 规则，
 * 保证「导出 → 再导入」得到的星期、节次、周次与原来一致。
 */

import { SECTION_TIMES, ymd, newId, PALETTE, mondayOf } from './store.js';
import {
  sectionOfClock, weekOf, parseWeeksText, courseTime, mondayOfWeek,
  activeCourses, activeExams,
} from './schedule.js';
import { listCandidateFiles } from './file-scan.js';

/**
 * RFC 5545 的折行还原：以空格或制表符开头的行是上一行的延续。
 * 不还原的话，长标题会被截成两半，第二半被当成非法行丢掉。
 * @param {string} text
 * @returns {string[]}
 */
export function unfold(text) {
  const raw = String(text ?? '').replace(/\r\n?/g, '\n').split('\n');
  const lines = [];
  for (const line of raw) {
    if ((line.startsWith(' ') || line.startsWith('\t')) && lines.length > 0) {
      lines[lines.length - 1] += line.slice(1);
      continue;
    }
    lines.push(line);
  }
  return lines;
}

/** 解码 ICS 文本转义：\\n → 换行，\\, → 逗号，\\; → 分号，\\\\ → 反斜杠。 */
function unescapeText(value) {
  return String(value ?? '')
    .replace(/\\[nN]/g, '\n')
    .replace(/\\,/g, ',')
    .replace(/\\;/g, ';')
    .replace(/\\\\/g, '\\')
    .trim();
}

/**
 * 解析一行 `NAME;PARAM=VAL;PARAM2=VAL2:VALUE`。
 * @param {string} line
 * @returns {{name: string, params: Record<string,string>, value: string} | null}
 */
function parseLine(line) {
  const colon = line.indexOf(':');
  if (colon < 0) return null;
  const head = line.slice(0, colon);
  const value = line.slice(colon + 1);
  const parts = head.split(';');
  const name = parts[0].toUpperCase();
  const params = {};
  for (const part of parts.slice(1)) {
    const eq = part.indexOf('=');
    if (eq < 0) continue;
    params[part.slice(0, eq).toUpperCase()] = part.slice(eq + 1).replace(/^"|"$/g, '');
  }
  return { name, params, value };
}

/**
 * 解析 ICS 的日期时间。
 *
 * 三种写法都要认：
 * - `20260831T080000`（本地时间，最常见）
 * - `20260831T000000Z`（UTC，要换算成本地）
 * - `20260831`（整天，VALUE=DATE）
 * @param {string} value
 * @param {Record<string,string>} params
 * @returns {{date: string, time: string, allDay: boolean} | null}
 */
export function parseIcsDate(value, params = {}) {
  const text = String(value ?? '').trim();
  const dateOnly = text.match(/^(\d{4})(\d{2})(\d{2})$/);
  if (dateOnly !== null) {
    return { date: `${dateOnly[1]}-${dateOnly[2]}-${dateOnly[3]}`, time: '', allDay: true };
  }
  const dateTime = text.match(/^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})(Z)?$/);
  if (dateTime === null) return null;
  const [, year, month, day, hour, minute, , utc] = dateTime;
  if (utc === 'Z') {
    // UTC 转本地：用 Date 的时区换算，再取本地字段。
    const instant = new Date(Date.UTC(Number(year), Number(month) - 1, Number(day), Number(hour), Number(minute)));
    return { date: ymd(instant), time: `${String(instant.getHours()).padStart(2, '0')}:${String(instant.getMinutes()).padStart(2, '0')}`, allDay: false };
  }
  void params;
  return { date: `${year}-${month}-${day}`, time: `${hour}:${minute}`, allDay: false };
}

/**
 * 把 ICS 拆成事件数组。只取 VEVENT，忽略 VTODO/VJOURNAL/时区定义。
 * @param {string} text
 * @returns {Array<object>}
 */
export function parseIcsEvents(text) {
  const lines = unfold(text);
  const events = [];
  let current = null;
  for (const line of lines) {
    const trimmed = line.trim();
    if (trimmed === '') continue;
    if (/^BEGIN:VEVENT$/i.test(trimmed)) { current = {}; continue; }
    if (/^END:VEVENT$/i.test(trimmed)) {
      if (current !== null && current.dtstart !== undefined) events.push(current);
      current = null;
      continue;
    }
    if (current === null) continue;
    const parsed = parseLine(trimmed);
    if (parsed === null) continue;
    switch (parsed.name) {
      case 'SUMMARY': current.summary = unescapeText(parsed.value); break;
      case 'LOCATION': current.location = unescapeText(parsed.value); break;
      case 'DESCRIPTION': current.description = unescapeText(parsed.value); break;
      case 'CATEGORIES': current.categories = unescapeText(parsed.value); break;
      case 'UID': current.uid = parsed.value.trim(); break;
      case 'DTSTART': current.dtstart = parseIcsDate(parsed.value, parsed.params); break;
      case 'DTEND': current.dtend = parseIcsDate(parsed.value, parsed.params); break;
      case 'RRULE': current.rrule = parsed.value.trim(); break;
      case 'EXDATE': current.exdates = String(parsed.value).split(',').map((value) => value.trim()).filter((value) => value !== ''); break;
      case 'X-HITA-KIND': current.hitaKind = parsed.value.trim().toLowerCase(); break;
      default: break;
    }
  }
  return events;
}

/** 两个 HH:mm 之间的分钟数；认不出返回 0。 */
function minutesBetween(start, end) {
  const parse = (value) => {
    const m = String(value ?? '').match(/^(\d{2}):(\d{2})$/);
    return m === null ? null : Number(m[1]) * 60 + Number(m[2]);
  };
  const a = parse(start);
  const b = parse(end);
  if (a === null || b === null || b <= a) return 0;
  return b - a;
}

/**
 * 时长 → 节数。不足一节的按一节算，跨到 12 节之后的截断。
 * 用「至少覆盖几节」而不是四舍五入：90 分钟横跨第 1-2 节的两段，
 * 四舍五入会得到 2，但 45 分钟的四舍五入会得到 1 —— 都对；
 * 而 100 分钟若按 45 分钟一节去舍入会变成 2 节，实际它压到了第 3 节，
 * 所以这里按「结束时刻落在第几节」算，和 examSpan 同一套逻辑。
 * @param {number} begin
 * @param {string} start
 * @param {string} end
 * @returns {number}
 */
function spanFromClock(begin, start, end) {
  if (begin <= 0) return 1;
  if (minutesBetween(start, end) === 0) return 1;
  const lastSection = sectionOfClock(end);
  if (lastSection <= 0) return 1;
  const exact = SECTION_TIMES.some((row) => row[0] === String(end ?? '').slice(0, 5));
  const count = Math.max(1, (exact ? lastSection - 1 : lastSection) - begin + 1);
  return Math.max(1, Math.min(13 - begin, count));
}

/**
 * 事件 → 课程。同一门课的多次出现合并成一条，周次取并集。
 *
 * 合并键包含起始节：同一门课在周一第 1 节和周三第 3 节是两个不同的「课次」，
 * 合并成一个会让课表少画一格。
 * @param {Array<object>} events
 * @param {object} term 学期（需要 startDate 来折算周次）
 * @returns {{courses: Array<object>, exams: Array<object>, skipped: number}}
 */
export function eventsToCourses(events, term) {
  const groups = new Map();
  const exams = [];
  let skipped = 0;

  for (const event of events) {
    const name = String(event.summary ?? '').trim();
    if (name === '' || event.dtstart === null) { skipped++; continue; }

    const kind = event.hitaKind === 'exam' || /考试|期末|期中|补考/.test(`${event.categories ?? ''}${name}`)
      ? 'exam'
      : 'course';

    if (kind === 'exam') {
      const start = event.dtstart.time;
      const end = event.dtend?.time ?? '';
      const begin = sectionOfClock(start);
      /**
       * 类型：优先认 CATEGORIES（本插件导出的考试会写），其次认 DESCRIPTION
       * 里的「类型 X」，最后按有没有「期中」字样回落到期中 / 期末。
       * 座位号同理放在 DESCRIPTION 里，导出再导入不会丢。
       */
      const category = String(event.categories ?? '');
      const description = String(event.description ?? '');
      const type = ['期中', '期末', '补考'].find((name) => category.includes(name) || description.includes(name))
        ?? (/期中/.test(`${category}${description}${name}`) ? '期中' : '期末');
      const seat = (description.match(/座位\s*([^·\n]+)/)?.[1] ?? '').trim();
      exams.push({
        id: newId('e'),
        name,
        type,
        time: `${event.dtstart.date} ${start}${end ? `-${end}` : ''}`,
        date: event.dtstart.date,
        start,
        end,
        beginSection: begin,
        sectionCount: begin > 0 ? spanFromClock(begin, start, end) : 0,
        room: String(event.location ?? '').trim(),
        seat,
      });
      continue;
    }

    const start = event.dtstart.time || '08:00';
    const end = event.dtend?.time || '';
    const begin = sectionOfClock(start);
    const dayOfWeek = ((new Date(`${event.dtstart.date}T00:00:00`).getDay() + 6) % 7) + 1;
    const week = weekOf(term, event.dtstart.date);
    if (week < 1) { skipped++; continue; }

    const key = `${name}|${String(event.location ?? '').trim()}|${dayOfWeek}|${begin}`;
    let group = groups.get(key);
    if (group === undefined) {
      group = {
        name,
        teacher: '',
        classroom: String(event.location ?? '').trim(),
        dayOfWeek,
        beginSection: begin,
        sectionCount: spanFromClock(begin, start, end),
        startTime: start,
        endTime: end,
        weeks: new Set(),
        note: '',
      };
      groups.set(key, group);
    }
    group.weeks.add(week);
    // 教师名只在 DESCRIPTION 里，形如「课程 · 教师 王莹 · 1-9周」。
    if (group.teacher === '' && typeof event.description === 'string') {
      const match = event.description.match(/教师\s*([^·\n]+)/);
      if (match !== null) group.teacher = match[1].trim();
    }
  }

  const courses = [...groups.values()].map((group, index) => ({
    id: newId('c'),
    name: group.name,
    teacher: group.teacher,
    classroom: group.classroom,
    dayOfWeek: group.dayOfWeek,
    beginSection: group.beginSection,
    sectionCount: group.sectionCount,
    startTime: group.startTime,
    endTime: group.endTime,
    weeks: [...group.weeks].sort((a, b) => a - b),
    color: PALETTE[index % PALETTE.length],
    note: group.note,
    source: 'ics',
  }));

  return { courses, exams, skipped };
}

/**
 * 从 ICS 文本导入。学期起始日可以从 CALENDAR 的 X-WR 或首条事件的日期反推：
 * 取所有事件里最早的日期所在周的周一。
 *
 * 导出的 .ics 用 `RRULE:FREQ=WEEKLY` 表示连续周次；导入时先把这种规则展开成
 * 一条条具体日期，再交给 `eventsToCourses` 合并回课程，这样「导出再导入」
 * 的周次、星期、节次不会缩水。只认 WEEKLY 的 COUNT / UNTIL / INTERVAL / EXDATE，
 * 其他重复规则原样保留、不猜。
 *
 * @param {string} text
 * @param {object} [termHint] 现有学期；给了就用它的 startDate
 * @returns {{courses: Array<object>, exams: Array<object>, term: object, skipped: number, total: number}}
 */
export function importIcs(text, termHint = null) {
  const events = expandIcsEvents(parseIcsEvents(text));
  if (events.length === 0) {
    throw new Error('这个文件里没有可用的日历事件（没找到 BEGIN:VEVENT）。');
  }
  const dates = events.map((event) => event.dtstart?.date).filter((date) => typeof date === 'string' && date !== '').sort();
  const earliest = dates[0] ?? ymd();
  const term = {
    ...(termHint ?? {}),
    startDate: termHint?.startDate && termHint.startDate !== '' ? mondayOf(termHint.startDate) : mondayOf(earliest),
  };
  const converted = eventsToCourses(events, term);
  return {
    ...converted,
    total: events.length,
    term,
    earliest,
  };
}

/* ------------------------------------------------------------- 导出 .ics */

const ICS_CRLF = '\r\n';
const ICS_PRODID = '-//dsh-hita//HITA//CN';

/** 本地日期加减；不用 UTC，避免东八区零点后退一天。 */
function shiftDay(day, days) {
  const date = new Date(`${String(day).slice(0, 10)}T00:00:00`);
  date.setDate(date.getDate() + days);
  return ymd(date);
}

/**
 * 解析 WEEKLY 的 RRULE 子集。认不出 FREQ=WEEKLY 返回 null（原样保留）。
 * @param {string} text
 * @returns {{interval: number, count: number, until: string}|null}
 */
function parseWeeklyRule(text) {
  if (typeof text !== 'string' || text.trim() === '') return null;
  const parts = {};
  for (const piece of text.split(';')) {
    const eq = piece.indexOf('=');
    if (eq < 0) continue;
    parts[piece.slice(0, eq).trim().toUpperCase()] = piece.slice(eq + 1).trim();
  }
  if (String(parts.FREQ ?? '').toUpperCase() !== 'WEEKLY') return null;
  const interval = Number(parts.INTERVAL ?? 1);
  const count = Number(parts.COUNT ?? 0);
  const until = String(parts.UNTIL ?? '').trim();
  return {
    interval: Number.isFinite(interval) && interval > 0 ? Math.min(52, Math.round(interval)) : 1,
    count: Number.isFinite(count) && count > 0 ? Math.min(400, Math.round(count)) : 0,
    until: /^\d{8}/.test(until) ? `${until.slice(0, 4)}-${until.slice(4, 6)}-${until.slice(6, 8)}` : '',
  };
}

/**
 * 把带 WEEKLY RRULE 的 VEVENT 展开成逐次事件。
 *
 * 只用于导入侧。没有 COUNT / UNTIL 的规则理论上是无限重复，导入最多展开 60 次，
 * 不把一份外部日历变成几万条事件。
 *
 * @param {Array<object>} events
 * @returns {Array<object>}
 */
export function expandIcsEvents(events) {
  const out = [];
  for (const event of events) {
    const rule = parseWeeklyRule(event.rrule);
    if (rule === null || event.hitaKind === 'exam' || !event.dtstart) {
      out.push(event);
      continue;
    }
    const excluded = new Set();
    for (const raw of event.exdates ?? []) {
      const parsed = parseIcsDate(raw);
      if (parsed !== null) excluded.add(parsed.date);
    }
    const { rrule, exdates, ...rest } = event;
    void rrule;
    void exdates;
    const limit = rule.count > 0 ? rule.count : (rule.until !== '' ? 400 : 60);
    for (let index = 0; index < limit; index++) {
      const offset = index * 7 * rule.interval;
      const day = shiftDay(event.dtstart.date, offset);
      if (rule.until !== '' && day > rule.until) break;
      if (excluded.has(day)) continue;
      const occurrence = { ...rest, dtstart: { ...event.dtstart, date: day } };
      if (event.dtend) occurrence.dtend = { ...event.dtend, date: shiftDay(event.dtend.date, offset) };
      out.push(occurrence);
    }
  }
  return out;
}

/** RFC 5545 文本转义：反斜杠、换行、分号、逗号。 */
export function escapeIcsText(value) {
  return String(value ?? '')
    .replace(/\\/g, '\\\\')
    .replace(/\r\n|\r|\n/g, '\\n')
    .replace(/;/g, '\\;')
    .replace(/,/g, '\\,');
}

/**
 * 按 75 字节折行（RFC 5545 §3.1）。按 UTF-8 字节而不是字符数：
 * 中文一行 25 个字就到 75 字节，按字符折会超过上限；也不能从多字节字符中间切开。
 * @param {string} line
 * @returns {string}
 */
export function foldIcsLine(line) {
  const text = String(line ?? '');
  if (Buffer.byteLength(text, 'utf8') <= 75) return text;
  const parts = [];
  let current = '';
  let bytes = 0;
  for (const ch of text) {
    const size = Buffer.byteLength(ch, 'utf8');
    // 续行开头的空格也算在 75 字节里，所以之后每行只能放 74 字节。
    const limit = parts.length === 0 ? 75 : 74;
    if (bytes + size > limit) {
      parts.push(current);
      current = '';
      bytes = 0;
    }
    current += ch;
    bytes += size;
  }
  parts.push(current);
  return parts.join(`${ICS_CRLF} `);
}

/** UTC 时间戳（DTSTAMP 必填）；固定格式便于重复导出时只在这一行不同。 */
function icsStamp(date) {
  const value = date instanceof Date ? date : new Date(date);
  const safe = Number.isNaN(value.getTime()) ? new Date() : value;
  return safe.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z');
}

function icsDateTime(day, clock) {
  return `${String(day).replace(/-/g, '')}T${String(clock).replace(':', '')}00`;
}

function icsDateValue(day) {
  return String(day).replace(/-/g, '');
}

/** 起止时刻算时数；用于考试没有结束时间时给一个 1 小时默认值。 */
function plusMinutes(clock, minutes) {
  const match = String(clock ?? '').match(/^(\d{2}):(\d{2})$/);
  if (match === null) return '';
  const total = Math.min(23 * 60 + 59, Number(match[1]) * 60 + Number(match[2]) + minutes);
  const pad = (n) => String(n).padStart(2, '0');
  return `${pad(Math.floor(total / 60))}:${pad(total % 60)}`;
}

/**
 * 周次 → 重复段。
 *
 * 连续（步长 1）与单双周（步长 2）各成一段：`[1..9,11..16]` 得到两段，
 * `[1,3,5,7]` 得到一段 INTERVAL=2。每段用一个 VEVENT + RRULE，
 * 不连续处自然拆开，不用 RDATE 也能让日历正确显示。
 * @param {number[]} weeks
 * @returns {Array<{weeks: number[], interval: number}>}
 */
export function weekRuns(weeks) {
  const list = [...new Set((Array.isArray(weeks) ? weeks : []).map(Number))]
    .filter((week) => Number.isInteger(week) && week >= 1)
    .sort((a, b) => a - b);
  const runs = [];
  let start = 0;
  while (start < list.length) {
    let end = start + 1;
    const step = end < list.length ? list[end] - list[start] : 1;
    if (step === 1 || step === 2) {
      while (end < list.length && list[end] - list[end - 1] === step) end++;
    }
    runs.push({ weeks: list.slice(start, end), interval: step === 2 ? 2 : 1 });
    start = end;
  }
  return runs;
}

/** include 参数：缺省两样都要；只认 course / exam。 */
function includeSet(raw) {
  if (raw === undefined || raw === null || String(raw).trim() === '') return new Set(['course', 'exam']);
  const tokens = (Array.isArray(raw) ? raw : String(raw).split(','))
    .map((token) => String(token).trim().toLowerCase())
    .filter((token) => token === 'course' || token === 'exam');
  return tokens.length > 0 ? new Set(tokens) : new Set(['course', 'exam']);
}

/** 只导出学期周数以内的周次；超出总周数的周次画在页面上也看不见。 */
function exportWeeks(weeks, totalWeeks) {
  const list = [...new Set((Array.isArray(weeks) ? weeks : []).map(Number))]
    .filter((week) => Number.isInteger(week) && week >= 1 && week <= totalWeeks)
    .sort((a, b) => a - b);
  return list.length > 0 ? list : Array.from({ length: totalWeeks }, (_, index) => index + 1);
}

function eventBlock(fields) {
  const lines = ['BEGIN:VEVENT', `UID:${fields.uid}`, `DTSTAMP:${fields.dtstamp}`];
  if (fields.allDay === true) {
    lines.push(`DTSTART;VALUE=DATE:${icsDateValue(fields.startDay)}`);
    lines.push(`DTEND;VALUE=DATE:${icsDateValue(fields.endDay)}`);
  } else {
    lines.push(`DTSTART:${icsDateTime(fields.startDay, fields.startClock)}`);
    if (fields.endDay) lines.push(`DTEND:${icsDateTime(fields.endDay, fields.endClock)}`);
  }
  lines.push(`SUMMARY:${escapeIcsText(fields.summary)}`);
  if (fields.location !== '') lines.push(`LOCATION:${escapeIcsText(fields.location)}`);
  if (fields.description !== '') lines.push(`DESCRIPTION:${escapeIcsText(fields.description)}`);
  if (fields.categories !== '') lines.push(`CATEGORIES:${escapeIcsText(fields.categories)}`);
  lines.push(`X-HITA-KIND:${fields.kind}`);
  if (fields.rrule !== '') lines.push(`RRULE:${fields.rrule}`);
  lines.push('END:VEVENT');
  return lines;
}

/**
 * 把当前状态导出成 RFC 5545 的 .ics 文本（零依赖）。
 *
 * 课程：
 * - 连续周次 → `RRULE:FREQ=WEEKLY;COUNT=n`
 * - 单双周 → `RRULE:FREQ=WEEKLY;INTERVAL=2;COUNT=n`
 * - 不连续 → 拆成多个 VEVENT，UID 用 `course.id`（多段时带段号，保证唯一且稳定）
 * 考试：单次 VEVENT，`LOCATION` 放考场、`DESCRIPTION` 放类型与座位号。
 * `UID` 用课程 / 考试 id，重复导出结果稳定，重复导入不会重复创建。
 *
 * @param {object} state 已规范化的 state
 * @param {object} [options] timetableId / include / now
 * @returns {string}
 */
export function buildIcs(state, options = {}) {
  const term = state?.term ?? {};
  const totalWeeksRaw = Number(term.totalWeeks);
  const totalWeeks = Number.isFinite(totalWeeksRaw) && totalWeeksRaw > 0
    ? Math.max(1, Math.min(30, Math.round(totalWeeksRaw)))
    : 20;
  const timetableId = String(options.timetableId ?? options.timetable ?? '');
  if (timetableId !== '' && !(state?.timetables ?? []).some((timetable) => timetable.id === timetableId)) {
    throw new Error(`没有这份课表：${timetableId}`);
  }
  const include = includeSet(options.include);
  const dtstamp = icsStamp(options.now ?? new Date());
  const calendarName = String(term.label || term.code || 'HITA 课表');
  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    `PRODID:${ICS_PRODID}`,
    'CALSCALE:GREGORIAN',
    'METHOD:PUBLISH',
    `X-WR-CALNAME:${escapeIcsText(calendarName)}`,
    'X-WR-TIMEZONE:Asia/Shanghai',
  ];

  const scopedTimetable = timetableId === '' ? undefined : timetableId;

  if (include.has('course')) {
    for (const course of activeCourses(state, scopedTimetable)) {
      const weeks = exportWeeks(course.weeks, totalWeeks);
      if (weeks.length === 0) continue;
      const time = courseTime(course);
      const runs = weekRuns(weeks);
      runs.forEach((run, index) => {
        const firstWeek = run.weeks[0];
        const day = shiftDay(
          mondayOfWeek(term, firstWeek),
          Math.max(0, Math.min(6, (Number(course.dayOfWeek) || 1) - 1)),
        );
        const rrule = run.weeks.length > 1
          ? `FREQ=WEEKLY;${run.interval === 2 ? 'INTERVAL=2;' : ''}COUNT=${run.weeks.length}`
          : '';
        const description = [
          '课程',
          course.teacher === '' ? '' : `教师 ${course.teacher}`,
          runs.length > 1 ? `第 ${firstWeek} 周起` : `第 ${firstWeek} 周起 · 共 ${run.weeks.length} 周`,
        ].filter((part) => part !== '').join(' · ');
        lines.push(...eventBlock({
          uid: runs.length > 1 ? `${course.id}-${index + 1}@dsh-hita` : `${course.id}@dsh-hita`,
          dtstamp,
          kind: 'course',
          summary: course.name,
          location: String(course.classroom ?? ''),
          description,
          categories: '',
          rrule,
          startDay: day,
          startClock: time.start,
          endDay: day,
          endClock: time.end,
        }));
      });
    }
  }

  if (include.has('exam')) {
    for (const exam of activeExams(state, scopedTimetable)) {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(String(exam.date ?? ''))) continue;
      const start = String(exam.start ?? '').slice(0, 5);
      const allDay = start === '';
      const end = allDay ? start : (String(exam.end ?? '').slice(0, 5) || plusMinutes(start, 60) || start);
      const description = [
        exam.type === '' ? '' : `类型 ${exam.type}`,
        exam.seat === '' ? '' : `座位 ${exam.seat}`,
      ].filter((part) => part !== '').join(' · ');
      lines.push(...eventBlock({
        uid: `${exam.id}@dsh-hita`,
        dtstamp,
        kind: 'exam',
        summary: exam.name === '' ? `${exam.type || '考试'}` : exam.name,
        location: String(exam.room ?? ''),
        description,
        categories: String(exam.type ?? ''),
        rrule: '',
        allDay,
        startDay: exam.date,
        startClock: start,
        endDay: allDay ? shiftDay(exam.date, 1) : exam.date,
        endClock: end,
      }));
    }
  }

  lines.push('END:VCALENDAR');
  return `${lines.map(foldIcsLine).join(ICS_CRLF)}${ICS_CRLF}`;
}

/**
 * 导出文件名：`hita-<term>.ics`。文件头里的中文文件名在部分日历里会变乱码，
 * 所以这里只保留 ASCII 安全字符，认不出时退回 `term`。
 * @param {object} state
 * @param {object} [options]
 * @returns {string}
 */
export function icsFilename(state, options = {}) {
  const term = state?.term ?? {};
  const timetableId = String(options.timetableId ?? options.timetable ?? '');
  const timetable = (state?.timetables ?? []).find((row) => row.id === timetableId);
  const raw = String(timetable?.term || term.code || term.label || 'term');
  const safe = raw.replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '');
  return `hita-${safe || 'term'}.ics`;
}

/** 可导入的 .ics 候选。扫插件数据目录、下载、桌面、文档。 */
export async function listIcsCandidates(dataDir) {
  const rows = await listCandidateFiles(dataDir, ['.ics']);
  return rows.map(({ ext, ...row }) => row);
}

export { parseWeeksText };
