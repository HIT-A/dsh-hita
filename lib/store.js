/**
 * dsh-hita · 状态持久化（宿主侧）
 *
 * 为什么不用浏览器的 localStorage：课表、计划、目标必须能被 agent 工具读到。
 * 工具跑在宿主进程里，看不见浏览器的 localStorage；写在这里，页面与工具
 * 就读同一份文件，不会出现「界面上有、工具里没有」这种最难查的错。
 *
 * 为什么不用 storageDomain：它要 defineDomain + zod 表，这两个符号不在 profile
 * 的 node_modules 里，无法从磁盘确认版本。按「不猜」原则直接用 node:fs 写 JSON，
 * 并把解析出的目录回传到接口与工具输出里，让「数据到底存哪」永远可回答。
 *
 * 写入一律原子（临时文件 + rename）+ 串行队列：页面自动保存与 agent 写入
 * 可能同时发生，直写会在中途留下半个 JSON，而半个 JSON 等于丢数据。
 */

import { readFile, writeFile, rename, mkdir, readdir } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join, dirname } from 'node:path';

/** 结构版本；不兼容变更时递增并在 migrate 里做迁移。 */
export const SCHEMA_VERSION = 4;

/** 目录名，落在 DSH profile 目录（或 ~/.dsh）之下。 */
const DIR_NAME = 'hita';

/** 主状态文件名。 */
const FILE_NAME = 'state.json';

/**
 * 解析数据目录。三条规则依次尝试，返回命中的那条，让「配置到底存哪了」可回答：
 * 1. `DSH_PROFILE_DIR`（宿主进程里通常没有，DSH 派生的子进程才有）
 * 2. `~/.dsh/profiles/<DSH_PROFILE>/hita`
 * 3. `~/.dsh/hita`
 */
export function resolveDataDir() {
  const profileDir = process.env.DSH_PROFILE_DIR;
  if (profileDir && profileDir.trim()) {
    return { dir: join(profileDir, DIR_NAME), rule: 'env:DSH_PROFILE_DIR' };
  }
  const profile = process.env.DSH_PROFILE;
  if (profile && profile.trim()) {
    return { dir: join(homedir(), '.dsh', 'profiles', profile, DIR_NAME), rule: 'env:DSH_PROFILE' };
  }
  return { dir: join(homedir(), '.dsh', DIR_NAME), rule: 'fallback:dsh-home' };
}

/** 节次 → 时间。本部教务节次；课程自带 startTime 时优先用课程自己的。 */
export const SECTION_TIMES = [
  ['08:00', '08:50'], ['08:55', '09:45'],
  ['10:00', '10:50'], ['10:55', '11:45'],
  ['13:45', '14:35'], ['14:40', '15:30'],
  ['15:45', '16:35'], ['16:40', '17:30'],
  ['18:30', '19:20'], ['19:25', '20:15'],
  ['20:30', '21:20'], ['21:25', '22:15'],
];

/** 课程配色板；新课程按顺序取色，避免一片同色。 */
export const PALETTE = [
  '#2f7d6f', '#3a6ea5', '#a35a2a', '#7a4a8f',
  '#2b7a3d', '#9a3b52', '#4a6b8a', '#8a6d1f',
  '#356f8a', '#6b4a8a', '#2e7d5b', '#8a4a2b',
];

let seq = 0;
/**
 * 生成 id。不用 crypto.randomUUID 是为了让 id 短、可读、可手写进 patch。
 * @param {string} prefix 前缀
 * @returns {string}
 */
export function newId(prefix) {
  seq = (seq + 1) % 100000;
  return `${prefix}_${Date.now().toString(36)}${seq.toString(36).padStart(2, '0')}`;
}

/**
 * 找第 1 周周一。优先用 HITA 已经算好的开学日期，没有再按秋季 9/1 落周一的经验规则推。
 * 推错也只会让「第几周」偏一周，用户可以手改 term.startDate。
 *
 * 必须用本地字段拼字符串，不能 toISOString().slice(0,10)：东八区的本地零点
 * 在 UTC 里是前一天 16:00，切出来会整体退一天，进而让周次全错一位。
 * @param {string} [start] yyyy-mm-dd
 * @returns {string} yyyy-mm-dd，周一
 */
export function mondayOf(start) {
  const date = start ? new Date(`${start}T00:00:00`) : guessTermStart();
  const safe = Number.isNaN(date.getTime()) ? guessTermStart() : date;
  const shift = (safe.getDay() + 6) % 7; // 周一=0
  safe.setDate(safe.getDate() - shift);
  return ymd(safe);
}

/** 秋季学期经验开学日：9 月 1 日所在周的周一。 */
function guessTermStart() {
  const now = new Date();
  const year = now.getMonth() >= 7 ? now.getFullYear() : now.getFullYear() - 1;
  const date = new Date(year, 8, 1);
  const shift = (date.getDay() + 6) % 7;
  date.setDate(date.getDate() - shift);
  return date;
}

/** 本地时区的 yyyy-mm-dd。 */
export function ymd(date = new Date()) {
  const d = date instanceof Date ? date : new Date(date);
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

/** 本地时区的 HH:mm。 */
export function hm(date = new Date()) {
  const d = date instanceof Date ? date : new Date(date);
  const p = (n) => String(n).padStart(2, '0');
  return `${p(d.getHours())}:${p(d.getMinutes())}`;
}

/** 出厂空状态。 */
export function emptyState() {
  return {
    schemaVersion: SCHEMA_VERSION,
    updatedAt: new Date().toISOString(),
    term: {
      code: '',
      label: '',
      startDate: mondayOf(),
      totalWeeks: 20,
      campus: 'benbu',
    },
    /**
     * 课表（第三版新增）。
     *
     * 一个人可能同时需要看多份课表：本学期的、上学期的、帮别人查的、
     * 或者手工排的「理想课表」。所以课表本身成了实体，课程挂在某一份下面。
     *
     * - `kind: 'imported'` 从教务导入的，`term` 记它对应的学期代码；
     * - `kind: 'custom'`   用户自建，`term` 为空。
     *
     * `activeId` 指向当前正在看的那份 —— 页面上所有「今天/本周」都按它算。
     */
    timetables: [],
    activeTimetableId: '',
    /** 课程。每条带 `timetableId` 指明属于哪份课表。 */
    courses: [],
    exams: [],
    /**
     * 成绩。与考试分开存：考试是「将要发生」，成绩是「已经发生」，
     * 两者的生命周期与来源都不同（考试来自教务排考，成绩来自教务成绩单或手工补录）。
     * 字段对齐教务「个人成绩查询」表的列，方便导入时一一对应。
     */
    scores: [],
    /** 官方学分绩汇总；教务只给了人可读的几行字，这里按读到的原样存。 */
    /**
     * 官方学分绩汇总。
     *
     * 全部来自教务「学分绩查询」页（`/xfj/queryListXfj`）的原值，
     * **不做任何本地重算** —— 用户要看到的是学校怎么算的，不是我们怎么算的。
     * 教务在某些情况下（课程太少、成绩未齐）会留空，那就保持空，
     * 页面显示「—」并说明「教务未提供」，而不是填 0 让人误解。
     */
    scoreSummary: {
      /** 平均学分绩（全部学期）。 */
      weightedAverage: '',
      /** 专业排名原文，如「12/156」。 */
      rank: '',
      /** 拆开的排名，便于显示与比较。 */
      rankPosition: '',
      rankTotal: '',
      /** 算术平均分 / 加权平均分。 */
      average: '',
      weightedMean: '',
      /** GPA。 */
      gpaAll: '',
      gpaExam: '',
      /** 学分统计。 */
      examCredit: '',
      examCreditTotal: '',
      failedCredit: '',
      /** 参与统计的学期数。 */
      termCount: '',
      /**
       * 逐学期汇总。
       *
       * 用户要「切换学期看不同学期的成绩」，而每个学期的学分绩与排名
       * 是教务按该学期单独算的，不能用全学期总学分绩代替 ——
       * 所以这里存一份 `{code, label, weightedAverage, rank, …}` 的清单。
       */
      terms: [],
      /** 来源与时间，便于自查。 */
      source: '',
      updatedAt: '',
      message: '',
    },
    /**
     * 培养方案与学分进度（第四版新增，issue #22）。
     *
     * 只存**上一次成功读取**的结果；刷新失败时保留它并在 `fetchedAt` 上标明
     * 数据日期，页面与工具都不会把空对象当成「已修满」。默认 `null` 表示
     * 从来没读过 —— 0 学分要求与「没读过」必须能区分。
     *
     * 形状见 `lib/curriculum.js` 的 `emptyCurriculum` / `normalizeCurriculum`。
     */
    curriculum: null,
    plans: [],
    goals: [],
    daily: {},
    news: { fetchedAt: '', items: [], error: '' },
    settings: {
      /** 资讯缓存多久后自动刷新（分钟）；0 = 只在手动刷新时拉。 */
      newsRefreshMinutes: 30,
      /** 今天页最多显示几条今日计划。 */
      todayLimit: 12,
    },
  };
}

/* ------------------------------------------------------------------ 迁移 */

/** 把任意旧结构修成当前结构。任何字段坏了都回落默认值，不让激活失败。 */
export function normalizeState(raw) {
  const base = emptyState();
  if (raw === null || typeof raw !== 'object') return base;
  const state = { ...base, ...raw };
  state.schemaVersion = SCHEMA_VERSION;
  state.term = { ...base.term, ...(raw.term ?? {}) };
  state.settings = { ...base.settings, ...(raw.settings ?? {}) };
  state.news = { fetchedAt: '', items: [], error: '', ...(raw.news ?? {}) };

  // 先规范课表，课程才有地方挂。
  state.timetables = Array.isArray(raw.timetables)
    ? raw.timetables.map(normalizeTimetable).filter(Boolean)
    : [];

  /**
   * 课程：规范化 + **按 id 去重**。
   *
   * 去重这一步是必须的：课程 id 会被「导入时复用旧 id」和「保留手工课」
   * 两套逻辑同时碰到，一旦同一个 id 出现两条（一条导入、一条手工），
   * 页面上同一门课就会叠两遍、节数还各不相同 —— 表现为「量子力学占了两格，
   * 一格 1 节、一格 2 节」。
   *
   * 保留哪一条：优先非手工（导入才是权威，节数与时间都来自教务）。
   */
  const rawCourses = Array.isArray(raw.courses) ? raw.courses.map(normalizeCourse).filter(Boolean) : [];
  const byCourseId = new Map();
  for (const course of rawCourses) {
    const prev = byCourseId.get(course.id);
    if (prev === undefined) {
      byCourseId.set(course.id, course);
      continue;
    }
    // 冲突时留导入的那条；两条同源就留后出现的（离现在更近）。
    if (prev.source === 'manual' && course.source !== 'manual') byCourseId.set(course.id, course);
  }
  state.courses = [...byCourseId.values()];

  /**
   * 迁移（第二版 → 第三版）：
   *
   * 老数据没有 `timetables`，所有课程都平铺着。这时按来源补一份课表，
   * 把课程挂上去 —— 否则页面上「哪份课表」是空的，所有课都不显示。
   *
   * 导入的课按学期命名（用户要求「导入课表默认按读取学期命名」），
   * 手工课归到「自定义课表-1」。
   */
  if (state.timetables.length === 0 && state.courses.length > 0) {
    const imported = state.courses.filter((c) => c.source === 'jwts');
    const manual = state.courses.filter((c) => c.source !== 'jwts');
    if (imported.length > 0) {
      const tt = {
        id: newId('tt'),
        name: state.term.label || state.term.code || '导入课表',
        kind: 'imported',
        term: state.term.code || '',
        createdAt: new Date().toISOString(),
      };
      state.timetables.push(tt);
      for (const course of imported) course.timetableId = tt.id;
    }
    if (manual.length > 0) {
      const tt = {
        id: newId('tt'),
        name: '自定义课表-1',
        kind: 'custom',
        term: '',
        createdAt: new Date().toISOString(),
      };
      state.timetables.push(tt);
      for (const course of manual) course.timetableId = tt.id;
    }
  }

  // 课程若指向不存在的课表，或没挂课表，归到第一份（必要时补一份）。
  if (state.courses.length > 0) {
    if (state.timetables.length === 0) {
      state.timetables.push({
        id: newId('tt'),
        name: '自定义课表-1',
        kind: 'custom',
        term: '',
        createdAt: new Date().toISOString(),
      });
    }
    const ids = new Set(state.timetables.map((t) => t.id));
    for (const course of state.courses) {
      if (!ids.has(course.timetableId)) course.timetableId = state.timetables[0].id;
    }
  }

  // 当前课表：不合法就取第一份。
  const activeIds = new Set(state.timetables.map((t) => t.id));
  state.activeTimetableId = activeIds.has(String(raw.activeTimetableId ?? ''))
    ? String(raw.activeTimetableId)
    : (state.timetables[0]?.id ?? '');

  /**
   * 考试：加载时按内容去重。
   *
   * 去重放在这里而不只是导入时做，是因为重复可能来自更早的版本 ——
   * 用户连点两次导入、或旧版按 `timetableId` 分桶但没按内容判重，
   * 已经写进文件的 7 场会变 14 场。让加载路径自愈，
   * 用户不必手动改 state.json 或回退快照。
   *
   * 判重键与 `fetchRegistrar` / `mergeImport` 保持一致：
   * 科目 + 日期 + 开始时间 + 考场 + 类型。保留先出现的（id 更稳定）。
   */
  const examSeen = new Set();
  state.exams = Array.isArray(raw.exams)
    ? raw.exams
      .map(normalizeExam)
      .filter(Boolean)
      .filter((exam) => {
        const key = `${exam.name}|${exam.date}|${exam.start}|${exam.room}|${exam.type}`;
        if (examSeen.has(key)) return false;
        examSeen.add(key);
        return true;
      })
      .sort(byStart)
    : [];
  state.scores = Array.isArray(raw.scores) ? raw.scores.map(normalizeScore).filter(Boolean) : [];
  state.scoreSummary = { ...base.scoreSummary, ...(raw.scoreSummary ?? {}) };
  state.curriculum = normalizeCurriculum(raw.curriculum);
  state.plans = Array.isArray(raw.plans) ? raw.plans.map(normalizePlan).filter(Boolean) : [];
  state.goals = Array.isArray(raw.goals) ? raw.goals.map(normalizeGoal).filter(Boolean) : [];
  state.daily = raw.daily !== null && typeof raw.daily === 'object' ? raw.daily : {};
  state.term.startDate = mondayOf(state.term.startDate);
  const weeks = Number(state.term.totalWeeks);
  state.term.totalWeeks = Number.isFinite(weeks) && weeks > 0 && weeks <= 30 ? Math.round(weeks) : 20;
  return state;
}

/**
 * 一份课表。
 *
 * @param {object} raw
 * @param {number} index
 * @returns {object|null}
 */
function normalizeTimetable(raw, index) {
  if (raw === null || typeof raw !== 'object') return null;
  const name = String(raw.name ?? '').trim();
  if (name === '') return null;
  const kind = raw.kind === 'imported' ? 'imported' : 'custom';
  return {
    id: String(raw.id ?? newId('tt')),
    name,
    kind,
    /** 导入课表对应的学期代码；自定义课表为空。 */
    term: String(raw.term ?? ''),
    createdAt: String(raw.createdAt ?? new Date().toISOString()),
    /** 排序用；用户可拖动改顺序。 */
    order: Number.isFinite(Number(raw.order)) ? Number(raw.order) : index,
  };
}

function normalizeCourse(raw, index) {
  if (raw === null || typeof raw !== 'object' || String(raw.name ?? '').trim() === '') return null;
  const begin = clampInt(raw.beginSection, 1, 1, 12);
  const count = clampInt(raw.sectionCount, 1, 1, 12 - begin + 1);
  return {
    id: String(raw.id ?? newId('c')),
    /** 属于哪份课表；由 normalizeState 在迁移时补齐。 */
    timetableId: String(raw.timetableId ?? ''),
    name: String(raw.name).trim(),
    teacher: String(raw.teacher ?? '').trim(),
    classroom: String(raw.classroom ?? '').trim(),
    dayOfWeek: clampInt(raw.dayOfWeek, 1, 1, 7),
    beginSection: begin,
    sectionCount: count,
    startTime: typeof raw.startTime === 'string' ? raw.startTime : '',
    endTime: typeof raw.endTime === 'string' ? raw.endTime : '',
    weeks: Array.isArray(raw.weeks) && raw.weeks.length > 0
      ? raw.weeks.map((w) => Number(w)).filter((w) => Number.isInteger(w) && w > 0 && w <= 30)
      : allWeeks(),
    color: typeof raw.color === 'string' && raw.color ? raw.color : PALETTE[index % PALETTE.length],
    note: String(raw.note ?? ''),
    source: raw.source === 'jwts' ? 'jwts' : (raw.source === 'sjjx' || raw.source === 'eelab' || raw.source === 'local' ? raw.source : 'manual'),
    /**
     * 实验课归属：physics（大学物理实验）/ optoelectronics（光电实验）/
     * practice3d（3D 打印实践）。
     *
     * sjjx 一张表里混了三门课，靠课程名与教室区分（见 experiments.js 的
     * classifyExperiment）。理论课这个字段为空。
     */
    experimentKind: ['physics', 'optoelectronics', 'practice3d'].includes(raw.experimentKind)
      ? raw.experimentKind
      : '',
  };
}

/**
 * 考试。第二版起带开始/结束时刻与节次：
 * 课表要把考试画进当天网格，就得知道它占哪几节，而不是只有一句中文时间。
 * 教务导入时从「2026年11月27日(第13周 星期五)10:00-11:30」里解析出这些字段；
 * 解析不出来也不丢：start/end 留空，页面按「全天」显示。
 */
function normalizeExam(raw) {
  if (raw === null || typeof raw !== 'object') return null;
  const name = String(raw.name ?? '').trim();
  if (name === '' && String(raw.time ?? '').trim() === '') return null;
  const start = String(raw.start ?? '').slice(0, 5);
  const end = String(raw.end ?? '').slice(0, 5);
  return {
    id: String(raw.id ?? newId('e')),
    name,
    type: String(raw.type ?? '').trim(),
    /** 教务原文时间，原样保留：那是唯一权威描述，解析字段只作辅助。 */
    time: String(raw.time ?? '').trim(),
    date: String(raw.date ?? '').slice(0, 10),
    start,
    end,
    beginSection: clampInt(raw.beginSection, 0, 0, 12),
    sectionCount: clampInt(raw.sectionCount, 0, 0, 12),
    room: String(raw.room ?? '').trim(),
    seat: String(raw.seat ?? '').trim(),
    /**
     * 考试所属课表。
     *
     * 这个字段漏过一次：`normalizeExam` 是白名单式重建对象，
     * 没列出来的字段一律丢。漏掉 `timetableId` 的后果是每次加载 state
     * 都把归属清空 —— 库里明明写着 `tt_xxx`，读出来全是 `undefined`，
     * 于是「考试跟课表走」又退化成「哪都显示」。
     * 以后给考试加字段，记得同步加到这里。
     */
    timetableId: String(raw.timetableId ?? ''),
  };
}

/** 按日期 + 开始时间排序；没有日期的排到最后。 */
function byStart(left, right) {
  const a = `${left.date}T${left.start || '23:59'}`;
  const b = `${right.date}T${right.start || '23:59'}`;
  if (a === b) return left.name.localeCompare(right.name);
  if (left.date === '') return 1;
  if (right.date === '') return -1;
  return a.localeCompare(b);
}

/**
 * 成绩。字段对齐教务「个人成绩查询」表的列。
 * score 保留原始字符串（可能是「优秀」「A」「92.5」），数值换算另做，
 * 因为等级制一旦被强行转成数字就再也回不去了。
 */
function normalizeScore(raw) {
  if (raw === null || typeof raw !== 'object') return null;
  const name = String(raw.name ?? '').trim();
  if (name === '') return null;
  return {
    id: String(raw.id ?? newId('s')),
    name,
    /** 最终成绩的原文。 */
    score: String(raw.score ?? '').trim(),
    /** 学分；教务给的是字符串，可能为「3」「3.0」「3学分」，数值在 scoreStats 里解析。 */
    credit: String(raw.credit ?? '').trim(),
    term: String(raw.term ?? '').trim(),
    termLabel: String(raw.termLabel ?? '').trim(),
    nature: String(raw.nature ?? '').trim(),
    category: String(raw.category ?? '').trim(),
    /** 参与学分绩：教务的「是/否」列。 */
    inGpa: raw.inGpa !== false,
    /** 补考重修标记。 */
    retake: String(raw.retake ?? '').trim(),
    note: String(raw.note ?? '').trim(),
    /**
     * 期中 / 期末分项成绩（来自成绩明细弹窗）。
     *
     * 教务只在明细里给分项，且只有一部分课有（考查课、实践课直接给总评）。
     * 没有就保持空字符串，界面显示「—」—— 不补 0，也不拿总评顶替。
     */
    midterm: String(raw.midterm ?? '').trim(),
    final: String(raw.final ?? '').trim(),
    /** 完整分项清单：[{name, weight, score, weighted}]。 */
    components: Array.isArray(raw.components)
      ? raw.components.map((c) => ({
        name: String(c?.name ?? '').trim(),
        weight: String(c?.weight ?? '').trim(),
        score: String(c?.score ?? '').trim(),
        weighted: String(c?.weighted ?? '').trim(),
      })).filter((c) => c.name !== '')
      : [],
    source: raw.source === 'jwts' ? 'jwts' : 'manual',
  };
}

/**
 * 培养方案。只接受「读过一次」的结果（`fetchedAt` 非空）；
 * 旧数据或坏数据一律回落 null，让页面显示「还没读取」，而不是一堆 0。
 */
function normalizeCurriculum(raw) {
  if (raw === null || typeof raw !== 'object') return null;
  const fetchedAt = String(raw.fetchedAt ?? '').trim();
  if (fetchedAt === '') return null;
  const num = (value) => {
    // Number(null) / Number('') 都是 0；这里必须保留「未知」，否则
    // 「模块要求读到了、完成情况没读到」会被存成 0 / 要求，页面上像一门没修。
    if (value === null || value === undefined || String(value).trim() === '') return null;
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  };
  const categories = Array.isArray(raw.categories) ? raw.categories.map((item) => {
    if (item === null || typeof item !== 'object') return null;
    const name = String(item.name ?? '').trim();
    if (name === '') return null;
    return {
      id: String(item.id ?? ''),
      name,
      required: num(item.required),
      // 读不到「已完成」时保留 null（页面显示「—」），不用 0 冒充「一门没修」。
      completed: num(item.completed),
      remaining: num(item.remaining),
      passed: item.passed === true ? true : (item.passed === false ? false : null),
      nature: String(item.nature ?? ''),
      language: String(item.language ?? ''),
      completedHours: num(item.completedHours),
      moocCredited: num(item.moocCredited) ?? 0,
      moocEarned: num(item.moocEarned) ?? 0,
    };
  }).filter(Boolean) : [];
  const groups = Array.isArray(raw.groups) ? raw.groups.map((item) => {
    if (item === null || typeof item !== 'object') return null;
    const id = String(item.id ?? '');
    const name = String(item.name ?? '').trim();
    if (id === '' || name === '') return null;
    return {
      id,
      parentId: String(item.parentId ?? ''),
      name,
      depth: Math.max(0, Math.min(20, Math.round(Number(item.depth) || 0))),
      required: num(item.required),
      // 模块要求只有「要求」、没有「已完成」时保留 null，页面显示「—」而不是 0 / 要求。
      completed: num(item.completed),
      requiredCourses: num(item.requiredCourses),
      completedCourses: num(item.completedCourses),
      passed: item.passed === true ? true : (item.passed === false ? false : null),
      hasChildren: item.hasChildren === true,
      courses: Array.isArray(item.courses) ? item.courses.map((course) => {
        if (course === null || typeof course !== 'object') return null;
        const courseName = String(course.name ?? '').trim();
        if (courseName === '') return null;
        return {
          code: String(course.code ?? ''),
          name: courseName,
          credits: num(course.credits) ?? 0,
          term: String(course.term ?? ''),
          nature: String(course.nature ?? ''),
          completed: course.completed === true,
        };
      }).filter(Boolean) : [],
    };
  }).filter(Boolean) : [];
  return {
    planId: String(raw.planId ?? ''),
    studentType: String(raw.studentType ?? ''),
    grade: String(raw.grade ?? ''),
    fetchedAt,
    source: String(raw.source ?? 'jwts'),
    sourceLabel: String(raw.sourceLabel ?? ''),
    totalRequired: num(raw.totalRequired),
    totalCompleted: num(raw.totalCompleted),
    totalRemaining: num(raw.totalRemaining),
    requiredCourses: num(raw.requiredCourses),
    completedCourses: num(raw.completedCourses),
    remainingCourses: num(raw.remainingCourses),
    categories,
    groups,
    notices: Array.isArray(raw.notices) ? raw.notices.map((notice) => String(notice)).filter((notice) => notice !== '') : [],
  };
}

function normalizePlan(raw) {
  if (raw === null || typeof raw !== 'object') return null;
  const title = String(raw.title ?? '').trim();
  if (title === '') return null;
  const kind = ['task', 'study', 'review', 'exam', 'event'].includes(raw.kind) ? raw.kind : 'task';
  const status = raw.status === 'done' ? 'done' : 'todo';
  return {
    id: String(raw.id ?? newId('p')),
    title,
    detail: String(raw.detail ?? ''),
    /** 'daily' 计划挂在某一天（date）；'weekly' 计划用 weekday 描述每周几。 */
    scope: raw.scope === 'weekly' ? 'weekly' : 'daily',
    date: typeof raw.date === 'string' ? raw.date.slice(0, 10) : ymd(),
    weekday: clampInt(raw.weekday, 0, 0, 6),
    start: typeof raw.start === 'string' ? raw.start : '',
    end: typeof raw.end === 'string' ? raw.end : '',
    kind,
    status,
    courseId: typeof raw.courseId === 'string' ? raw.courseId : '',
    goalId: typeof raw.goalId === 'string' ? raw.goalId : '',
    priority: clampInt(raw.priority, 0, 0, 3),
    createdAt: String(raw.createdAt ?? new Date().toISOString()),
    updatedAt: String(raw.updatedAt ?? new Date().toISOString()),
  };
}

function normalizeGoal(raw) {
  if (raw === null || typeof raw !== 'object') return null;
  const title = String(raw.title ?? '').trim();
  if (title === '') return null;
  const keyResults = Array.isArray(raw.keyResults)
    ? raw.keyResults.map((kr) => ({
      id: String(kr?.id ?? newId('k')),
      title: String(kr?.title ?? '').trim(),
      done: kr?.done === true,
    })).filter((kr) => kr.title !== '')
    : [];
  const progress = Number(raw.progress);
  return {
    id: String(raw.id ?? newId('g')),
    title,
    detail: String(raw.detail ?? ''),
    horizon: ['week', 'month', 'term', 'year'].includes(raw.horizon) ? raw.horizon : 'month',
    due: typeof raw.due === 'string' ? raw.due.slice(0, 10) : '',
    status: raw.status === 'done' ? 'done' : (raw.status === 'paused' ? 'paused' : 'active'),
    keyResults,
    progress: Number.isFinite(progress) ? Math.max(0, Math.min(100, Math.round(progress))) : 0,
    createdAt: String(raw.createdAt ?? new Date().toISOString()),
    updatedAt: String(raw.updatedAt ?? new Date().toISOString()),
  };
}

function clampInt(value, fallback, min, max) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  const i = Math.round(n);
  if (i < min) return min;
  if (i > max) return max;
  return i;
}

/** 1..30 全周。 */
export function allWeeks() {
  return Array.from({ length: 30 }, (_, i) => i + 1);
}

/* ------------------------------------------------------------ 文件仓库 */

/**
 * 建一个状态仓库。读一次缓存进内存，写走串行队列 + 原子替换。
 * @returns {object} store
 */
export function createStore() {
  const { dir, rule } = resolveDataDir();
  const file = join(dir, FILE_NAME);
  let cache = null;
  /** @type {Promise<void>} */
  let queue = Promise.resolve();

  async function load() {
    if (cache !== null) return cache;
    try {
      const text = await readFile(file, 'utf8');
      cache = normalizeState(JSON.parse(text));
    } catch (error) {
      if (error?.code !== 'ENOENT') {
        // 解析失败不抛：把坏文件留作 state.json.broken-<ts>，用户还能捞回内容。
        try {
          await rename(file, `${file}.broken-${Date.now()}`);
        } catch { /* 坏文件挪不动就原地忽略，后面会整体覆盖 */ }
      }
      cache = emptyState();
    }
    return cache;
  }

  async function persist(state) {
    await mkdir(dirname(file), { recursive: true });
    state.updatedAt = new Date().toISOString();
    const text = JSON.stringify(state, null, 2);
    const tmp = `${file}.tmp-${process.pid}`;
    await writeFile(tmp, text, 'utf8');
    await rename(tmp, file);
  }

  return {
    /** 数据目录与命中规则，用于界面与工具自证位置。 */
    info() {
      return { dir, file, rule };
    },
    /** 读一份快照（不要直接改返回值）。 */
    async read() {
      const state = await load();
      return structuredClone(state);
    },
    /**
     * 读-改-写。mutator 可以直接改传入对象。
     * @param {(state: object) => void|Promise<void>} mutate
     */
    async update(mutate) {
      let result;
      const run = queue.then(async () => {
        const state = await load();
        await mutate(state);
        /**
         * 写之前过一遍规范化，**尤其是课表挂载关系**。
         *
         * 为什么要在这里补：`update` 是「改内存对象 → 直接落盘」，不经过
         * `normalizeState`。任何 mutator 只要删了一份课表却漏改课程的
         * `timetableId`，那批课就会变成孤儿 —— 存在文件里、不属于任何课表、
         * 页面上一个也不显示。这个状态很难自愈：下次 `normalizeState`
         * 只会在「`timetables` 为空」时补建课表，孤儿课照样挂着旧 id。
         *
         * 所以把规范化放在落盘前，让它成为**写入的不变式**：
         * 落盘的每一份 state，课程的 `timetableId` 一定指向真实存在的课表。
         */
        const normalized = normalizeState(state);
        for (const key of Object.keys(state)) delete state[key];
        Object.assign(state, normalized);
        await persist(state);
        result = structuredClone(state);
      });
      // 队列不能被一次失败卡死：吞掉错误链，但把错误抛给本次调用者。
      queue = run.catch(() => { });
      await run;
      return result;
    },
    /** 换成外部 JSON（导入课表用）。 */
    async replace(next) {
      const state = normalizeState(next);
      cache = state;
      await this.update((s) => {
        Object.keys(s).forEach((k) => { delete s[k]; });
        Object.assign(s, state);
      });
      return structuredClone(state);
    },
    /** 列出已存在的数据文件，方便用户找到。 */
    async files() {
      try {
        const rows = await readdir(dir);
        return rows;
      } catch {
        return [];
      }
    },
  };
}
