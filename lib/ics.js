/**
 * dsh-hita · 日历文件（.ics）导入
 *
 * 为什么要这个入口：联网导入需要走浏览器登录；日历文件是另一条完全离线的路 ——
 * 学校发的校历、手机日历导出的课程、别人分享的 schedule.ics，都能直接读进来。
 *
 * 关键转换：ICS 里是**一次一条的具体日期事件**（8/31 08:00 那节课），
 * 而本插件的课程模型是**每周重复**（周一第 1-2 节，第 1-9 周）。
 * 所以导入要把同一门课的若干条事件合并回一条课程，并把日期折算成周次。
 * 合并键是「课名 + 地点 + 星期 + 起始节」，合并后的周次取并集。
 */

import { SECTION_TIMES, ymd, newId, PALETTE, mondayOf } from './store.js';
import { sectionOfClock, weekOf, parseWeeksText } from './schedule.js';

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
      exams.push({
        id: newId('e'),
        name,
        type: String(event.categories ?? '').includes('期中') ? '期中' : '期末',
        time: `${event.dtstart.date} ${start}${end ? `-${end}` : ''}`,
        date: event.dtstart.date,
        start,
        end,
        beginSection: begin,
        sectionCount: begin > 0 ? spanFromClock(begin, start, end) : 0,
        room: String(event.location ?? '').trim(),
        seat: '',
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
 * @param {string} text
 * @param {object} [termHint] 现有学期；给了就用它的 startDate
 * @returns {{courses: Array<object>, exams: Array<object>, term: object, skipped: number, total: number}}
 */
export function importIcs(text, termHint = null) {
  const events = parseIcsEvents(text);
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

/**
 * 扫一遍常见目录里能导入的 .ics 文件，给页面列出来点。
 * 只扫这几个已知位置，不做全盘遍历 —— 插件不该翻用户的磁盘。
 * @param {string} [dataDir] 插件自己的数据目录（用户可能把 .ics 放这儿）
 * @returns {Promise<Array<{path: string, name: string, size: number, mtime: string, where: string}>>}
 */
export async function listIcsCandidates(dataDir) {
  const { readdir, stat } = await import('node:fs/promises');
  const { join } = await import('node:path');
  const { homedir } = await import('node:os');
  const roots = [];
  if (dataDir) roots.push({ dir: dataDir, where: '插件数据目录' });
  roots.push({ dir: join(homedir(), 'Downloads'), where: '下载' });
  roots.push({ dir: join(homedir(), 'Desktop'), where: '桌面' });
  roots.push({ dir: join(homedir(), 'Documents'), where: '文档' });

  const found = [];
  for (const root of roots) {
    let names;
    try {
      names = await readdir(root.dir);
    } catch { continue; }
    for (const name of names) {
      if (!/\.ics$/i.test(name)) continue;
      const path = join(root.dir, name);
      try {
        const info = await stat(path);
        if (!info.isFile()) continue;
        found.push({
          path,
          name,
          size: info.size,
          mtime: info.mtime.toISOString(),
          where: root.where,
        });
      } catch { /* 单个文件读不到就跳过 */ }
    }
  }
  return found.sort((a, b) => b.mtime.localeCompare(a.mtime));
}

export { parseWeeksText };
