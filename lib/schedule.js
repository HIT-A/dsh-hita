/**
 * dsh-hita · 课表与今日视图的纯计算
 *
 * 这一层不碰文件、不碰网络、不碰 React：给它一份 state 和一天，它给出那天
 * 有什么课、第几周、接下来是什么。页面、HTTP 接口、agent 工具三处共用同一批
 * 函数，这样「界面上说第 13 周、工具里说第 12 周」这种分歧在结构上就不可能出现。
 */

import { SECTION_TIMES, ymd, hm, mondayOf, allWeeks } from './store.js';

export { SECTION_TIMES };

/** 一周七天的中文名，索引 0 = 周一。 */
export const WEEKDAY_NAMES = ['周一', '周二', '周三', '周四', '周五', '周六', '周日'];

/** 课程状态的显示名。 */
export const PLAN_KINDS = {
  task: '任务',
  study: '学习',
  review: '复习',
  exam: '考试',
  event: '活动',
};

/** 目标周期的显示名。 */
export const GOAL_HORIZONS = { week: '本周', month: '本月', term: '本学期', year: '本年度' };

/** 缓存住的日期解析；一屏渲染会把同一个日期解析几十次。 */
const dayCache = new Map();

/**
 * yyyy-mm-dd → Date（本地零点）。非法输入回落今天。
 * @param {string} value
 * @returns {Date}
 */
export function parseDay(value) {
  if (dayCache.has(value)) return new Date(dayCache.get(value));
  const text = typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) ? value : ymd();
  const date = new Date(`${text}T00:00:00`);
  const safe = Number.isNaN(date.getTime()) ? new Date(`${ymd()}T00:00:00`) : date;
  if (dayCache.size > 400) dayCache.clear();
  dayCache.set(value, safe.getTime());
  return new Date(safe.getTime());
}

/**
 * 加天数，返回 yyyy-mm-dd。
 * @param {string} day
 * @param {number} delta
 */
export function addDays(day, delta) {
  const date = parseDay(day);
  date.setDate(date.getDate() + delta);
  return ymd(date);
}

/**
 * 某天是第几周（1 起）。开学前返回 0 或负数，页面据此显示「未开学 / 已放假」。
 * @param {object} term
 * @param {string} day
 * @returns {number}
 */
export function weekOf(term, day) {
  const start = parseDay(mondayOf(term?.startDate)).getTime();
  const target = parseDay(day).getTime();
  return Math.floor((target - start) / 86400000 / 7) + 1;
}

/**
 * 某周周一。
 * @param {object} term
 * @param {number} week
 */
export function mondayOfWeek(term, week) {
  const start = mondayOf(term?.startDate);
  return addDays(start, (week - 1) * 7);
}

/**
 * 解析「1-16,18」「1-16单」「3-5,8」这类周次文本。
 * 手工加课用；从教务导入的课程直接带 weeks 数组，不走这里。
 * @param {string} text
 * @param {number} total 学期总周数
 * @returns {number[]}
 */
export function parseWeeksText(text, total = 20) {
  const raw = String(text ?? '').trim();
  if (raw === '') return allWeeks().filter((w) => w <= total);
  const odd = /单/.test(raw);
  const even = /双/.test(raw);
  const set = new Set();
  for (const part of raw.replace(/[单双周週\s]/g, '').split(/[,，、]/)) {
    if (part === '') continue;
    const range = part.match(/^(\d+)\s*[-–~]\s*(\d+)$/);
    if (range) {
      const from = Number(range[1]);
      const to = Number(range[2]);
      if (!Number.isFinite(from) || !Number.isFinite(to)) continue;
      for (let w = Math.min(from, to); w <= Math.max(from, to); w++) set.add(w);
      continue;
    }
    const single = Number(part);
    if (Number.isInteger(single) && single > 0) set.add(single);
  }
  const weeks = [...set].filter((w) => w > 0 && w <= 30).sort((a, b) => a - b);
  if (weeks.length === 0) return allWeeks().filter((w) => w <= total);
  if (odd) return weeks.filter((w) => w % 2 === 1);
  if (even) return weeks.filter((w) => w % 2 === 0);
  return weeks;
}

/**
 * 把周次数组压成「1-9周」「1-16周 单周」这样的短文本。列表里塞 20 个数字读不动。
 * @param {number[]} weeks
 */
export function weeksText(weeks) {
  const list = [...new Set(weeks)].sort((a, b) => a - b);
  if (list.length === 0) return '未设周次';
  const ranges = [];
  let from = list[0];
  let prev = list[0];
  for (const w of list.slice(1)) {
    if (w === prev + 1) { prev = w; continue; }
    ranges.push(from === prev ? `${from}` : `${from}-${prev}`);
    from = w;
    prev = w;
  }
  ranges.push(from === prev ? `${from}` : `${from}-${prev}`);
  const odd = list.length > 2 && list.every((w) => w % 2 === 1);
  const even = list.length > 2 && list.every((w) => w % 2 === 0);
  return `${ranges.join(',')}周${odd ? ' 单周' : even ? ' 双周' : ''}`;
}

/**
 * 一节课的实际起止时间。课程自己带 startTime 就用它（深圳/威海的节次表不同），
 * 否则回落到本部节次表。
 * @param {object} course
 * @returns {{start: string, end: string}}
 */
export function courseTime(course) {
  const begin = Math.max(1, Math.min(12, Number(course?.beginSection) || 1));
  const count = Math.max(1, Math.min(13 - begin, Number(course?.sectionCount) || 1));
  const first = SECTION_TIMES[begin - 1] ?? SECTION_TIMES[0];
  const last = SECTION_TIMES[begin + count - 2] ?? first;
  return {
    start: course?.startTime || first[0],
    end: course?.endTime || last[1],
  };
}

/**
 * 把一节「HH:mm」落到节次表里的第几节。找不到就返回 0（页面按「整块跨到底」画）。
 * 用开始时刻匹配、而不是靠中文里的「第 N 节」：教务给的时间才是准的，
 * 而 10:00 可能是第 3 节，也可能是别的校区的第 2 节。
 *
 * 落在课间空隙时吸附到最近的节次边界，而不是一律归前一节：
 * 09:50 离第 2 节结束（09:45）更近 → 第 2 节；
 * 13:30 离第 5 节开始（13:45）更近 → 第 5 节。
 * 一律归前一节的话，下午 13:30 的考试会被画到上午第 4 节那一行，肉眼就能看出错。
 * @param {string} clock HH:mm
 * @returns {number} 1..12，或 0
 */
export function sectionOfClock(clock) {
  const text = String(clock ?? '').slice(0, 5);
  if (!/^\d{2}:\d{2}$/.test(text)) return 0;
  for (let i = 0; i < SECTION_TIMES.length; i++) {
    const [start, end] = SECTION_TIMES[i];
    if (text >= start && text < end) return i + 1;
  }
  const toMinutes = (value) => Number(value.slice(0, 2)) * 60 + Number(value.slice(3, 5));
  const target = toMinutes(text);
  let best = 0;
  let bestDistance = Infinity;
  for (let i = 0; i < SECTION_TIMES.length; i++) {
    for (const boundary of SECTION_TIMES[i]) {
      const distance = Math.abs(toMinutes(boundary) - target);
      if (distance < bestDistance) {
        bestDistance = distance;
        best = i + 1;
      }
    }
  }
  return best;
}

/**
 * 一场考试占哪几节。有 start/end 就按节次表算跨度，没有就当作 1 节。
 * 跨到 12 节之后的部分截掉 —— 网格只有 12 行，多出来的画不出来，
 * 但原文时间仍然在考试页上完整显示。
 * @param {object} exam
 * @returns {{beginSection: number, sectionCount: number}}
 */
export function examSpan(exam) {
  const begin = Number(exam?.beginSection) || sectionOfClock(exam?.start);
  if (begin <= 0) return { beginSection: 0, sectionCount: 0 };
  const endClock = String(exam?.end ?? '').slice(0, 5);
  let count = Number(exam?.sectionCount) || 0;
  if (count <= 0) {
    const lastSection = endClock === '' ? begin : sectionOfClock(endClock);
    // 结束时刻正好落在下一节的起始点时，sectionOfClock 已指向下一节，要减回去。
    const exact = SECTION_TIMES.some((row) => row[0] === endClock);
    count = Math.max(1, (exact ? lastSection - 1 : lastSection) - begin + 1);
  }
  return {
    beginSection: Math.max(0, Math.min(12, begin)),
    sectionCount: Math.max(0, Math.min(13 - begin, count)),
  };
}

/**
 * 某份课表下的考试。
 *
 * 考试与课程一样挂在课表下：切课表时考试必须跟着换，否则「课表 A 是
 * 秋季的课、考试却还显示另一份课表的」会让人以为数据串了。
 *
 * **老数据（`timetableId` 为空）的归属**：归到「导入课表」，而不是到处都显示。
 *
 * 这里踩过坑：最初把没有 `timetableId` 的考试在所有课表里都兜底显示，
 * 想着「宁可多显示」。结果用户切到自定义课表仍看到秋季的 7 场考试，
 * 直接判定「考试没跟着课表切换」—— 修复等于没修。
 * 兜底不该等于「在哪都算」，而应该等于「有个确定的归属」。
 *
 * 归属规则：来源是教务（`source === 'jwts'`，或没有任何标记）的课最多的
 * 那份课表就是导入课表。找不到就退回当前课表，避免把人看空。
 *
 * @param {object} state
 * @param {string} [timetableId] 指定课表；省略用当前的
 * @returns {Array<object>}
 */
export function activeExams(state, timetableId = undefined) {
  const all = state.exams ?? [];
  const id = String(timetableId ?? state.activeTimetableId ?? '');
  if (id === '') return all;

  /**
   * 老考试（`timetableId` 为空）的归属课表。
   *
   * 判据按可靠性排序，**不靠 `source` 标记** —— 那条路不成立：
   * `mergeImport` 写进去的课程未必带 `source`（ICS 导入、老版本导入都没有），
   * 测试用例里就复现了「识别不出导入课表 → 退回全部显示」的退化。
   *
   *   1. 有课的课表里，**课程最多的那一份** —— 教务导入一定带一堆课，
   *      自定义课表通常只有手工零散几门；
   *   2. 一份课程都没有（纯空状态）时返回空串，交给调用方处理。
   */
  const importTimetableId = (() => {
    const counts = new Map();
    for (const course of state.courses ?? []) {
      const key = String(course.timetableId ?? '');
      if (key === '') continue;
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
    let best = '';
    let bestCount = 0;
    for (const [key, count] of counts) {
      if (count > bestCount) { bestCount = count; best = key; }
    }
    return best;
  })();

  /**
   * 「整份数据都是 v3 之前的」—— 课程和考试**都**没有任何课表归属。
   * 只有这种情况才该无视过滤、全量显示：那时根本没有课表概念，
   * 强行按课表切分只会把老用户的数据切成空白。
   */
  const legacyState = !(state.courses ?? []).some((c) => String(c.timetableId ?? '') !== '')
    && !all.some((e) => String(e.timetableId ?? '') !== '');

  return all.filter((exam) => {
    const owner = String(exam.timetableId ?? '');
    if (owner === id) return true;
    if (owner !== '') return false;
    // 以下只处理老考试（owner === ''）
    if (legacyState) return true;
    // 认不出导入课表（当前所有课表都没课）时，跟着当前课表走，至少不会是空的。
    if (importTimetableId === '') return true;
    return importTimetableId === id;
  });
}

/**
 * 某天的考试，补上网格要用的节次跨度。
 * 只有日期对得上的才算 —— 考试日期解析失败（date 为空）的不进课表，
 * 但仍然在「考试」页里列出来，不会凭空消失。
 * @param {object} state
 * @param {string} day
 * @param {string} [timetableId] 指定课表；省略用当前的
 * @returns {Array<object>}
 */
export function examsOn(state, day, timetableId = undefined) {
  return activeExams(state, timetableId)
    .filter((exam) => exam.date === day)
    .map((exam) => ({ ...exam, ...examSpan(exam) }))
    .sort((a, b) => (a.start || '99:99').localeCompare(b.start || '99:99'));
}

/**
 * 当前课表的课程。
 *
 * 第三版起课程挂在某份课表下，页面默认只看 `activeTimetableId` 那一份。
 * 所有「今天/本周」的视图都从这里取，保证同一屏内不会混进别的课表。
 *
 * 没有 `activeTimetableId`（老数据或空状态）时退回全部课程 ——
 * 宁可多显示，也不要因为字段缺失变成空白页。
 *
 * @param {object} state
 * @param {string} [timetableId] 指定课表；省略用当前的
 * @returns {Array<object>}
 */
export function activeCourses(state, timetableId = undefined) {
  const all = state.courses ?? [];
  const id = timetableId ?? state.activeTimetableId ?? '';
  if (id === '') return all;
  const scoped = all.filter((course) => course.timetableId === id);
  if (scoped.length > 0) return scoped;
  /**
   * 空课表：**该空就空**，不能退回全部。
   *
   * 这里曾经写的是「scoped 为空就退回 all」，理由是「刚建的空课表显示空白
   * 会让人以为数据丢了」。但那是个错误判断：用户主动新建一份课表、
   * 或切到另一份课表时，看到的必须是那份课表的真实内容 —— 哪怕是空的。
   * 退回全部会让「切到自定义课表-1」看起来像没切换（下拉框变了、课还是旧的），
   * 这是实际被报上来的 bug。
   *
   * 唯一该退回的情况是**老数据**：v3 之前课程没有 `timetableId` 字段，
   * 那时所有课都不属于任何课表，不过滤才是对的。判据是「没有任何一门课
   * 带 timetableId」，而不是「当前课表恰好没课」。
   */
  const hasAssignment = all.some((course) => String(course.timetableId ?? '') !== '');
  return hasAssignment ? [] : all;
}

/**
 * 某天要上的课，按时间排序。周次不匹配的自动剔除。
 * @param {object} state
 * @param {string} day yyyy-mm-dd
 * @param {string} [timetableId] 指定课表；省略用当前的
 * @returns {Array<object>}
 */
export function coursesOn(state, day, timetableId = undefined) {
  const dow = ((parseDay(day).getDay() + 6) % 7) + 1; // 周一=1
  const week = weekOf(state.term, day);
  return activeCourses(state, timetableId)
    .filter((course) => course.dayOfWeek === dow)
    .filter((course) => course.weeks.length === 0 || course.weeks.includes(week))
    .map((course) => ({ ...course, ...courseTime(course), week }))
    .sort((a, b) => a.start.localeCompare(b.start));
}

/**
 * 一条计划是否「已截止但未完成」。
 *
 * 判定只用 `date`（daily 计划挂的具体日期）与 `status`：
 * - `weekly` 计划没有单一日期，不参与逾期判定 —— 它每周都会再来一次；
 * - `status === 'done'` 的计划无论多老都不算逾期。
 *
 * @param {object} plan
 * @param {string} [now] yyyy-mm-dd
 * @returns {boolean}
 */
export function isPlanOverdue(plan, now = ymd()) {
  if (plan === null || typeof plan !== 'object') return false;
  if (plan.status === 'done') return false;
  if (plan.scope === 'weekly') return false;
  const date = String(plan.date ?? '').slice(0, 10);
  if (date === '') return false;
  return date < now;
}

/**
 * 一天的完整安排：课程 + 当天计划 + 当天考试。
 *
 * **逾期未完成的计划不进来。** 用户对「今天的计划」的期待是「今天要做的事」，
 * 一条上周就过期的任务留在里面，清单会越滚越长、完成度也永远到不了 100%。
 * 它们没有消失 —— `todayView().overduePlans` 会单独给出，页面上明确标
 * 「已截止但未完成」。
 *
 * @param {object} state
 * @param {string} day
 */
export function dayAgenda(state, day) {
  const dow = ((parseDay(day).getDay() + 6) % 7); // 周一=0
  const week = weekOf(state.term, day);
  const courses = coursesOn(state, day);
  const exams = examsOn(state, day);
  const plans = (state.plans ?? [])
    .filter((plan) => (plan.scope === 'daily' ? plan.date === day : plan.weekday === dow))
    .filter((plan) => !isPlanOverdue(plan, day))
    .sort((a, b) => (a.start || '99:99').localeCompare(b.start || '99:99'));
  return { day, week, weekday: dow + 1, courses, exams, plans };
}

/**
 * 今日页要的全部信息。页面只认这一个返回值，避免各块各算一遍而对不上。
 * @param {object} state
 * @param {string} [now] yyyy-mm-dd
 */
export function todayView(state, now = ymd()) {
  const agenda = dayAgenda(state, now);
  const weekStart = mondayOfWeek(state.term, Math.max(1, agenda.week));
  const weekDays = WEEKDAY_NAMES.map((label, i) => {
    const day = addDays(weekStart, i);
    const list = coursesOn(state, day);
    return {
      label,
      day,
      date: parseDay(day).getDate(),
      isToday: day === now,
      courses: list.map(compactCourse),
      /** 周条上也要能看出哪天有考试 —— 考试常常比课更值得提前看到。 */
      exams: examsOn(state, day).map(compactExam),
    };
  });
  const clock = hm();
  const pending = agenda.courses.filter((c) => c.end >= clock);
  /**
   * 已截止但未完成的计划：从今日清单移出后**单独列出来**。
   *
   * 不能只是「过滤掉」—— 用户会以为计划被删了。这里给页面与工具一份明确清单，
   * 页面上标「已截止但未完成」，工具里也照样报，免得模型以为事情做完了。
   */
  const overduePlans = (state.plans ?? [])
    .filter((plan) => isPlanOverdue(plan, now))
    .sort((a, b) => (a.date || '').localeCompare(b.date || ''));
  return {
    now,
    clock,
    week: agenda.week,
    weekday: agenda.weekday,
    weekdayLabel: WEEKDAY_NAMES[agenda.weekday - 1],
    weekStart,
    term: state.term,
    courses: agenda.courses.map(compactCourse),
    /** 还没上完的课；页面用它算「下一节」。 */
    remaining: pending.map(compactCourse),
    next: pending.length > 0 ? compactCourse(pending[0]) : null,
    plans: agenda.plans,
    overduePlans,
    exams: agenda.exams.map(compactExam),
    weekDays,
    goalProgress: goalSummary(state),
    examCountdown: examCountdown(state, now),
    scoreStats: scoreStats(state),
  };
}

/** 课程转成页面/工具都用得上的紧凑形状。 */
export function compactCourse(course) {
  return {
    id: course.id,
    name: course.name,
    teacher: course.teacher,
    classroom: course.classroom,
    start: course.start,
    end: course.end,
    beginSection: course.beginSection,
    sectionCount: course.sectionCount,
    weeksText: weeksText(course.weeks ?? []),
    color: course.color,
    note: course.note ?? '',
  };
}

/** 考试转成紧凑形状；网格、周条、工具共用一份。 */
export function compactExam(exam) {
  return {
    id: exam.id,
    name: exam.name,
    type: exam.type,
    date: exam.date,
    start: exam.start ?? '',
    end: exam.end ?? '',
    time: exam.time,
    room: exam.room,
    seat: exam.seat,
    beginSection: exam.beginSection ?? 0,
    sectionCount: exam.sectionCount ?? 0,
  };
}

/**
 * 未来 14 天内的考试，带倒计时天数。
 * 与课表一致：只看当前课表那份。
 * @param {object} state
 * @param {string} now
 * @param {string} [timetableId] 指定课表；省略用当前的
 */
export function examCountdown(state, now = ymd(), timetableId = undefined) {
  const from = parseDay(now).getTime();
  return activeExams(state, timetableId)
    .filter((exam) => exam.date !== '')
    .map((exam) => ({
      ...exam,
      daysLeft: Math.round((parseDay(exam.date).getTime() - from) / 86400000),
    }))
    .filter((exam) => exam.daysLeft >= 0 && exam.daysLeft <= 14)
    .sort((a, b) => a.daysLeft - b.daysLeft);
}

/**
 * 目标总览：完成率、本周到期、停滞项。
 * @param {object} state
 */
export function goalSummary(state) {
  const goals = (state.goals ?? []).filter((goal) => goal.status !== 'done');
  const done = (state.goals ?? []).filter((goal) => goal.status === 'done').length;
  const progress = goals.length === 0
    ? 100
    : Math.round(goals.reduce((sum, goal) => {
      const krs = goal.keyResults ?? [];
      if (krs.length === 0) return sum + (Number(goal.progress) || 0);
      return sum + Math.round((krs.filter((kr) => kr.done).length / krs.length) * 100);
    }, 0) / goals.length);
  return {
    active: goals.length,
    done,
    progress,
    goals: goals.map((goal) => ({
      id: goal.id,
      title: goal.title,
      horizon: goal.horizon,
      due: goal.due,
      status: goal.status,
      progress: (goal.keyResults ?? []).length === 0
        ? Number(goal.progress) || 0
        : Math.round(((goal.keyResults ?? []).filter((kr) => kr.done).length / goal.keyResults.length) * 100),
    })),
  };
}

/**
 * 一天的完成度：计划做完几项、占比多少。
 * @param {Array<object>} plans
 */
export function planProgress(plans) {
  const total = plans.length;
  const done = plans.filter((plan) => plan.status === 'done').length;
  return { total, done, percent: total === 0 ? 0 : Math.round((done / total) * 100) };
}

/* ------------------------------------------------------------------ 成绩 */

/** 等级制成绩 → 百分制区间的中点；认不出返回 null。 */
const GRADE_POINTS = [
  ['优秀', 95], ['良好', 85], ['中等', 75], ['及格', 65], ['不及格', 50],
  ['A+', 98], ['A-', 90], ['A', 95], ['B+', 87], ['B-', 80], ['B', 85],
  ['C+', 77], ['C-', 70], ['C', 75], ['D+', 67], ['D', 62], ['F', 40],
  ['通过', 75], ['合格', 75], ['不通过', 0], ['不合格', 0],
];

/**
 * 把一条成绩的「原文」折成能参与计算的数。
 *
 * 三种情况要分开：
 * 1. 纯数字（92、92.5）→ 直接用；
 * 2. 百分制带百分号（92%）→ 去掉符号；
 * 3. 等级制（优秀、A、通过）→ 折算成区间中点，并标记 estimated，
 *    这样界面上能明确区分「教务给的数」和「我们估的数」。
 * @param {string} text
 * @returns {{value: number|null, estimated: boolean}}
 */
export function scoreValue(text) {
  const raw = String(text ?? '').trim();
  if (raw === '') return { value: null, estimated: false };
  const numeric = raw.replace(/%$/, '').trim();
  if (/^-?\d+(\.\d+)?$/.test(numeric)) {
    const value = Number(numeric);
    return Number.isFinite(value) ? { value, estimated: false } : { value: null, estimated: false };
  }
  // 先试长标签（「不及格」要先于「及格」匹配，否则永远命中后者）。
  for (const [label, value] of GRADE_POINTS) {
    if (raw === label || raw.startsWith(label)) return { value, estimated: true };
  }
  return { value: null, estimated: false };
}

/** 学分解析：教务给的是字符串，可能是「3」「3.0」「3学分」。 */
export function creditValue(text) {
  const match = String(text ?? '').match(/\d+(\.\d+)?/);
  if (match === null) return 0;
  const value = Number(match[0]);
  return Number.isFinite(value) ? value : 0;
}

/**
 * 成绩总览：学分绩、按学期分组、等级分布。
 *
 * 学分绩按「参与学分绩」的课程算加权平均；等级制成绩会折算成区间中点并计入，
 * 但 overall.estimated 会标出「这里面有估算值」，不让用户误以为全是教务原值。
 * @param {object} state
 */
export function scoreStats(state) {
  const rows = state.scores ?? [];
  const official = state.scoreSummary ?? {};
  /**
   * 教务逐学期的官方汇总，按学期名（label，如「2026秋季」）索引。
   *
   * 成绩表里的 `term` 就是「2026秋季」这种可读名，而学分绩页给的是
   * 「2026-20271」这种代码 —— 两边靠 label 对上，所以这里用 label 建索引。
   */
  const officialTerms = new Map(
    (Array.isArray(official.terms) ? official.terms : [])
      .filter((row) => row !== null && typeof row === 'object' && String(row.label ?? '') !== '')
      .map((row) => [String(row.label), row]),
  );
  const terms = new Map();
  let weighted = 0;
  let credits = 0;
  let estimated = 0;
  let counted = 0;
  let failed = 0;
  const buckets = { 优秀: 0, 良好: 0, 中等: 0, 及格: 0, 不及格: 0 };

  for (const row of rows) {
    const term = row.term || '未标注学期';
    if (!terms.has(term)) terms.set(term, { term, label: row.termLabel || term, rows: [], credits: 0, average: 0 });
    const bucket = terms.get(term);
    const credit = creditValue(row.credit);
    const { value, estimated: isEstimate } = scoreValue(row.score);
    bucket.rows.push({ ...row, creditValue: credit, scoreValue: value, estimated: isEstimate });
    bucket.credits += credit;

    if (isEstimate) estimated++;
    if (value === null) continue;
    counted++;
    if (value < 60) failed++;

    if (row.inGpa !== false && credit > 0) {
      weighted += value * credit;
      credits += credit;
    }

    if (value >= 90) buckets['优秀']++;
    else if (value >= 80) buckets['良好']++;
    else if (value >= 70) buckets['中等']++;
    else if (value >= 60) buckets['及格']++;
    else buckets['不及格']++;
  }

  const groups = [...terms.values()]
    .map((bucket) => {
      const scorable = bucket.rows.filter((row) => row.scoreValue !== null);
      const simple = scorable.length === 0
        ? 0
        : Math.round((scorable.reduce((sum, row) => sum + row.scoreValue, 0) / scorable.length) * 10) / 10;
      /**
       * 挂上教务该学期的官方汇总。没有就挂 null ——
       * 界面据此显示「教务未提供」，而不是拿本地算的数冒充官方值。
       */
      const officialTerm = officialTerms.get(bucket.label) ?? officialTerms.get(bucket.term) ?? null;
      return { ...bucket, average: simple, scorable: scorable.length, official: officialTerm };
    })
    .sort((a, b) => b.term.localeCompare(a.term));

  return {
    count: rows.length,
    counted,
    estimated,
    failed,
    /** 加权学分绩；参与学分绩的课程一门都没有时为 null（不是 0）。 */
    weightedAverage: credits > 0 ? Math.round((weighted / credits) * 100) / 100 : null,
    credits: Math.round(credits * 10) / 10,
    buckets,
    groups,
    /** 教务给的官方汇总原样回显；我们没有就去空，绝不编一个。 */
    official,
    /** 有官方逐学期汇总的学期数，便于界面判断「能不能切学期看学分绩」。 */
    officialTermCount: officialTerms.size,
  };
}
