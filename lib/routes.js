/**
 * dsh-hita · HTTP 接口（宿主侧）
 *
 * 只注册一条 prefix 路由：webServer 对同一组 (kind, path) 重复注册会抛错，
 * 注册多条各带 disposer 既啰嗦又容易在重载时漏清。一条入口内部再分派，
 * 只有一个 disposer，卸载时不会留下半截路由。
 *
 * 为什么浏览器不直连 providers：抓取逻辑与 agent 工具共用同一份缓存和健康度，
 * 页面刷一次不该把上游再打一遍；而且今日哈工大对无 UA 的请求返回空壳，
 * 这些细节留在宿主一处处理。
 */

import { ymd, newId, PALETTE, normalizeState, mondayOf } from './store.js';
import { readFile, writeFile, unlink, mkdir } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';
import {
  todayView, weekOf, coursesOn, examsOn, activeExams, parseWeeksText, goalSummary, examCountdown, weeksText, mondayOfWeek,
  scoreStats, examSpan, scoreValue, creditValue, compactExam,
} from './schedule.js';
import { fetchNews } from './news.js';
import { createUpdateChecker } from './update-check.js';
import { mergeImport } from './import-hita.js';
import { importIcs, listIcsCandidates, buildIcs, icsFilename } from './ics.js';
import { importTimetableFile, listLocalCandidates, buildTemplate, TEMPLATE_FORMATS } from './local-import.js';
import { detectLogin, probeLoginLive, readSession, SESSION_FILE } from './login-check.js';
import { createSnapshots, pickBackup } from './snapshots.js';
import { fetchRegistrar } from './registrar.js';
import { fetchEmptyRooms, validateEmptyRoomQuery, EMPTY_ROOMS_CACHE_FILE } from './empty-rooms.js';
import { fetchRoomUsage, validateRoomUsageQuery } from './room-usage.js';
import { fetchCurriculum, gapsFromCurriculum } from './curriculum.js';
import { fetchSelection } from './selection.js';
import {
  fetchProgress, fetchCreditRequirements, fetchSelectionBenbu, fetchBenbuCurriculum,
  curriculumFromBenbu, BENBU_SELECTION_CATEGORIES,
} from './benbu-eas.js';
import { advise, conflictsWith, filterCandidates, occupiedSlots, selectedSlots } from './advising.js';
import { CAMPUS_ORDER, campusProfile, campusFeatures, normalizeCampus, campusLabel, resolveBase } from './campuses.js';
import {
  beginLogin, waitForLogin, findBrowser, LOGIN_URLS,
  probeLoggedIn, enterRegistrar, pathOf, delay,
} from './browser-login.js';

/** 接口前缀；前端与工具共用这一份，避免两边各写一遍写歪。 */
export const API_PREFIX = '/api/hita';

/** 本插件的包名（boot graph 与 clientModules 认的键）。 */
export const PKG_NAME = 'dsh-hita';

/** POST 请求体上限：状态就几十 KB，256 KB 足够挡住明显异常的大包。 */
const MAX_BODY = 256 * 1024;
/** 文件上传走 base64，课表文件通常几十 KB；12 MB 足够且仍能挡住异常包。 */
const MAX_IMPORT_BODY = 12 * 1024 * 1024;

function json(res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'content-length': Buffer.byteLength(body),
  });
  res.end(body);
}

async function readBody(req, max = MAX_BODY) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > max) throw new Error(`请求体超过 ${max} 字节`);
    chunks.push(chunk);
  }
  if (chunks.length === 0) return {};
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

/**
 * 注册路由与工具共用的那套操作。页面和 agent 都走这里，
 * 一份逻辑两个调用者，行为不会分叉。
 * @param {{store: object, news: object, updateChecker?: object}} deps
 */
export function createActions({ store, news, updateChecker }) {
  const snapshots = createSnapshots(store.info());
  /**
   * 版本检查器：页面接口与 agent 工具共用一份缓存。
   * 测试可以注入自己的 checker（假 registry），生产默认读 npm registry。
   */
  const versionChecker = updateChecker ?? createUpdateChecker();

  /**
   * 导入前先存一份快照。所有导入入口都必须走这里 ——
   * 漏掉一个入口，用户在那一处导错了就没得回退。
   * @param {string} kind 快照类型，用于列表里区分
   * @param {string} label 人可读的说明
   */
  async function backupBefore(kind, label) {
    const state = await store.read();
    return snapshots.save(state, { kind, label });
  }

  /** 当前状态的整页快照。 */
  async function snapshot(now = ymd()) {
    const state = await store.read();
    /**
     * 登录状态与快照列表一起带上：今日页要把它们显示在「导入状态」栏，
     * 分三次请求会让那一栏先空着再跳出来，而且三者本来就该是同一时刻的答案。
     * 登录检测要读日志，失败不该让整页读不出来 —— 所以单独兜住。
     */
    const [login, snapshotRows] = await Promise.all([
      loginStatus().catch((error) => ({
        state: 'unknown',
        summary: `登录检测失败：${String(error?.message ?? error)}`,
        evidence: [],
      })),
      listSnapshots().catch(() => []),
    ]);
    return {
      state: redact(state),
      today: todayView(state, now),
      info: store.info(),
      /** 当前插件版本：今日页「版本」栏首屏就要显示，不能等更新检查返回。 */
      version: typeof versionChecker?.currentVersion === 'string' ? versionChecker.currentVersion : '',
      login,
      snapshots: snapshotRows,
    };
  }

  /** 状态里没有秘密，但把大对象裁一下，避免每次刷新都拖 120 条资讯。 */
  function redact(state) {
    return {
      ...state,
      news: { ...state.news, items: (state.news?.items ?? []).slice(0, 40) },
    };
  }

  /* -------------------------------------------------------------- 学期 */

  async function saveTerm(patch) {
    return store.update((state) => {
      const next = { ...state.term, ...(patch ?? {}) };
      if (typeof next.startDate === 'string') next.startDate = mondayOf(next.startDate);
      const weeks = Number(next.totalWeeks);
      next.totalWeeks = Number.isFinite(weeks) && weeks >= 1 && weeks <= 30 ? Math.round(weeks) : 20;
      state.term = next;
    });
  }

  /* -------------------------------------------------------------- 课程 */

  /**
   * 新增或修改一门课。upsert 语义：带 id 就改，不带就建。
   *
   * **update 时只有 `name` 是必填的例外**：带 id 且库里已有这门课时，
   * 没给 `name` 就沿用原来的名字。之前的实现在函数开头统一校验 `name`，
   * 于是「只改教室」这种最普通的编辑也会抛「课程名不能为空」——
   * 页面每次都把整份表单发上来所以看不出来，agent 工具按字段局部更新就必炸。
   *
   * @param {object} input
   */
  async function saveCourse(input) {
    const id = String(input?.id ?? '');
    const prev = id === '' ? undefined : (await store.read()).courses.find((course) => course.id === id);
    const name = String(input?.name ?? prev?.name ?? '').trim();
    if (name === '') throw new Error('课程名不能为空');
    const begin = clamp(Number(input?.beginSection) || prev?.beginSection || 1, 1, 12);
    const count = clamp(Number(input?.sectionCount) || prev?.sectionCount || 1, 1, 13 - begin);
    const weeks = Array.isArray(input?.weeks) && input.weeks.length > 0
      ? input.weeks.map((w) => Number(w)).filter((w) => Number.isInteger(w) && w > 0 && w <= 30)
      : (String(input?.weeksText ?? '').trim() === ''
        ? (prev?.weeks ?? parseWeeksText('', 20))
        : parseWeeksText(String(input?.weeksText ?? ''), 20));
    const dayOfWeek = clamp(Number(input?.dayOfWeek) || prev?.dayOfWeek || 1, 1, 7);
    return store.update((state) => {
      const courseId = id || newId('c');
      const current = state.courses.find((course) => course.id === courseId);
      // 归属课表：显式指定优先，其次是这门课原来的，最后落到当前课表。
      const requested = String(input?.timetableId ?? '') || current?.timetableId || state.activeTimetableId || '';
      const fallback = state.timetables?.[0]?.id ?? '';
      const timetableId = state.timetables?.some((t) => t.id === requested) ? requested : fallback;
      const next = {
        id: courseId,
        timetableId,
        name,
        teacher: String(input?.teacher ?? current?.teacher ?? '').trim(),
        classroom: String(input?.classroom ?? current?.classroom ?? '').trim(),
        dayOfWeek,
        beginSection: begin,
        sectionCount: count,
        startTime: String(input?.startTime ?? current?.startTime ?? ''),
        endTime: String(input?.endTime ?? current?.endTime ?? ''),
        weeks: weeks.length > 0 ? weeks : [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16],
        color: String(input?.color ?? current?.color ?? PALETTE[state.courses.length % PALETTE.length]),
        note: String(input?.note ?? current?.note ?? ''),
        source: current?.source === 'jwts' ? 'jwts' : (current?.source === 'sjjx' || current?.source === 'eelab' ? current.source : 'manual'),
      };
      if (current === undefined) state.courses.push(next);
      else state.courses = state.courses.map((course) => course.id === courseId ? next : course);
    });
  }

  async function removeCourse(id) {
    return store.update((state) => {
      state.courses = state.courses.filter((course) => course.id !== id);
      // 引用了这门课的计划不能悬空：解绑而不是连计划一起删。
      state.plans = state.plans.map((plan) => plan.courseId === id ? { ...plan, courseId: '' } : plan);
    });
  }

  /* -------------------------------------------------------------- 课表 */

  /**
   * 新建一份课表。
   *
   * 自定义课表默认叫「自定义课表-x」，x 取当前已有的自定义课表里最大的编号 +1，
   * 这样删掉中间的再建也不会撞名。用户随后可以改名。
   *
   * @param {{name?: string, kind?: string, term?: string}} [input]
   */
  async function saveTimetable(input = {}) {
    return store.update((state) => {
      const kind = input.kind === 'imported' ? 'imported' : 'custom';
      let name = String(input.name ?? '').trim();
      if (name === '') {
        if (kind === 'custom') {
          // 找「自定义课表-N」里最大的 N
          let max = 0;
          for (const tt of state.timetables) {
            const m = /^自定义课表-(\d+)$/.exec(tt.name);
            if (m !== null) max = Math.max(max, Number(m[1]));
          }
          name = `自定义课表-${max + 1}`;
        } else {
          name = state.term.label || state.term.code || '导入课表';
        }
      }
      const tt = {
        id: newId('tt'),
        name,
        kind,
        term: String(input.term ?? (kind === 'imported' ? state.term.code : '')),
        createdAt: new Date().toISOString(),
        order: state.timetables.length,
      };
      state.timetables.push(tt);
      // 新建后立刻切过去：用户的意图就是要看它。
      state.activeTimetableId = tt.id;
    });
  }

  /** 改名 / 切换当前课表。 */
  async function updateTimetable(input = {}) {
    return store.update((state) => {
      const id = String(input.id ?? '');
      if (id === '') throw new Error('缺少课表 id');
      const tt = state.timetables.find((row) => row.id === id);
      if (tt === undefined) throw new Error('课表不存在');
      const name = String(input.name ?? '').trim();
      if (name !== '') tt.name = name;
      if (input.active === true) state.activeTimetableId = id;
    });
  }

  /**
   * 删掉一份课表**及其课程**。
   *
   * 会先确认这不是最后一份 —— 删光了页面上就没有课表可看，
   * 而「没有任何课表」是个用户很难自己走出来的状态。
   */
  async function removeTimetable(id) {
    const target = String(id ?? '');
    return store.update((state) => {
      if (state.timetables.length <= 1) {
        throw new Error('至少要保留一份课表');
      }
      const tt = state.timetables.find((row) => row.id === target);
      if (tt === undefined) throw new Error('课表不存在');
      state.timetables = state.timetables.filter((row) => row.id !== target);
      const removedCourses = new Set(state.courses.filter((c) => c.timetableId === target).map((c) => c.id));
      state.courses = state.courses.filter((c) => c.timetableId !== target);
      // 计划里引用了被删课程的，解绑。
      state.plans = state.plans.map((plan) => removedCourses.has(plan.courseId) ? { ...plan, courseId: '' } : plan);
      if (state.activeTimetableId === target) state.activeTimetableId = state.timetables[0]?.id ?? '';
    });
  }

  /** 切换当前课表。 */
  async function setActiveTimetable(id) {
    return store.update((state) => {
      const target = String(id ?? '');
      if (!state.timetables.some((row) => row.id === target)) throw new Error('课表不存在');
      state.activeTimetableId = target;
    });
  }

  /* ---------------------------------------------------------- 考试/成绩 */

  /**
   * 新增或修改一场考试。课表要把考试画进网格，所以这里必须把
   * 起止时刻补成节次跨度 —— 页面只填了「10:00-11:30」也能落到第 3-4 节。
   * @param {object} input
   */
  async function saveExam(input) {
    const id = String(input?.id ?? '');
    return store.update((state) => {
      const prev = id === '' ? undefined : state.exams.find((exam) => exam.id === id);
      if (prev === undefined && String(input?.name ?? '').trim() === '') {
        throw new Error('考试科目不能为空');
      }
      const start = String(input?.start ?? prev?.start ?? '').slice(0, 5);
      const end = String(input?.end ?? prev?.end ?? '').slice(0, 5);
      const span = examSpan({ start, end, beginSection: input?.beginSection ?? prev?.beginSection, sectionCount: input?.sectionCount ?? prev?.sectionCount });
      const date = String(input?.date ?? prev?.date ?? '').slice(0, 10);
      const merged = {
        ...(prev ?? {}),
        id: prev?.id ?? newId('e'),
        name: String(input?.name ?? prev?.name ?? '').trim(),
        type: String(input?.type ?? prev?.type ?? '期末').trim(),
        date,
        start,
        end,
        beginSection: span.beginSection,
        sectionCount: span.sectionCount,
        /** 原文时间优先用用户给的，其次沿用旧的，最后用解析出来的拼一句。 */
        time: String(input?.time ?? prev?.time ?? (date === '' ? '' : `${date} ${start}${end ? `-${end}` : ''}`)).trim(),
        room: String(input?.room ?? prev?.room ?? '').trim(),
        seat: String(input?.seat ?? prev?.seat ?? '').trim(),
        /**
         * 新加的考试挂到当前课表。
         *
         * 不写这个字段，考试就不属于任何课表 —— 切课表时它不会跟着走，
         * 而且 `activeExams()` 只能把它当老数据兜底显示，等于绑不上。
         */
        timetableId: String(prev?.timetableId ?? input?.timetableId ?? state.activeTimetableId ?? ''),
      };
      if (prev === undefined) state.exams.push(merged);
      else state.exams = state.exams.map((exam) => exam.id === merged.id ? merged : exam);
      state.exams.sort((left, right) => `${left.date}T${left.start || '23:59'}`.localeCompare(`${right.date}T${right.start || '23:59'}`));
    });
  }

  async function removeExam(id) {
    return store.update((state) => {
      state.exams = state.exams.filter((exam) => exam.id !== id);
    });
  }

  /**
   * 新增或修改一条成绩。手工补录（source=manual）与教务导入（jwts）区分开，
   * 导入时只会覆盖 jwts 那批，用户手抄的旧成绩不会被冲掉。
   * @param {object} input
   */
  async function saveScore(input) {
    const id = String(input?.id ?? '');
    return store.update((state) => {
      const prev = id === '' ? undefined : state.scores.find((row) => row.id === id);
      if (prev === undefined && String(input?.name ?? '').trim() === '') {
        throw new Error('课程名不能为空');
      }
      const merged = {
        ...(prev ?? {}),
        id: prev?.id ?? newId('s'),
        name: String(input?.name ?? prev?.name ?? '').trim(),
        score: String(input?.score ?? prev?.score ?? '').trim(),
        credit: String(input?.credit ?? prev?.credit ?? '').trim(),
        term: String(input?.term ?? prev?.term ?? state.term.code).trim(),
        termLabel: String(input?.termLabel ?? prev?.termLabel ?? state.term.label).trim(),
        nature: String(input?.nature ?? prev?.nature ?? '').trim(),
        category: String(input?.category ?? prev?.category ?? '').trim(),
        inGpa: input?.inGpa === undefined ? (prev?.inGpa !== false) : input.inGpa === true,
        retake: String(input?.retake ?? prev?.retake ?? '').trim(),
        note: String(input?.note ?? prev?.note ?? '').trim(),
        source: prev?.source === 'jwts' ? 'jwts' : 'manual',
      };
      if (prev === undefined) state.scores.push(merged);
      else state.scores = state.scores.map((row) => row.id === merged.id ? merged : row);
    });
  }

  async function removeScore(id) {
    return store.update((state) => {
      state.scores = state.scores.filter((row) => row.id !== id);
    });
  }

  /* ---------------------------------------------------------- 计划/目标 */

  /**
   * 新增或修改一条计划。补丁语义：只改传进来的字段，其余保留。
   * @param {object} input
   */
  async function savePlan(input) {
    const id = String(input?.id ?? '');
    return store.update((state) => {
      const prev = id === '' ? undefined : state.plans.find((plan) => plan.id === id);
      if (prev === undefined && String(input?.title ?? '').trim() === '') {
        throw new Error('计划标题不能为空');
      }
      const now = new Date().toISOString();
      const merged = {
        ...(prev ?? {}),
        id: prev?.id ?? newId('p'),
        scope: input?.scope === 'weekly' ? 'weekly' : (prev?.scope ?? 'daily'),
        kind: input?.kind ?? prev?.kind ?? 'task',
        status: input?.status ?? prev?.status ?? 'todo',
        title: String(input?.title ?? prev?.title ?? '').trim(),
        detail: String(input?.detail ?? prev?.detail ?? ''),
        date: String(input?.date ?? prev?.date ?? ymd()).slice(0, 10),
        weekday: clamp(Number(input?.weekday ?? prev?.weekday ?? 0), 0, 6),
        start: String(input?.start ?? prev?.start ?? ''),
        end: String(input?.end ?? prev?.end ?? ''),
        courseId: String(input?.courseId ?? prev?.courseId ?? ''),
        goalId: String(input?.goalId ?? prev?.goalId ?? ''),
        priority: clamp(Number(input?.priority ?? prev?.priority ?? 0), 0, 3),
        createdAt: prev?.createdAt ?? now,
        updatedAt: now,
      };
      if (prev === undefined) state.plans.push(merged);
      else state.plans = state.plans.map((plan) => plan.id === merged.id ? merged : plan);
    });
  }

  async function togglePlan(id, status) {
    return store.update((state) => {
      const next = status === undefined
        ? (state.plans.find((plan) => plan.id === id)?.status === 'done' ? 'todo' : 'done')
        : (status === 'done' ? 'done' : 'todo');
      state.plans = state.plans.map((plan) => plan.id === id
        ? { ...plan, status: next, updatedAt: new Date().toISOString() }
        : plan);
    });
  }

  async function removePlan(id) {
    return store.update((state) => {
      state.plans = state.plans.filter((plan) => plan.id !== id);
    });
  }

  /**
   * 新增或修改目标。带 keyResults 时按 id 合并（agent 常用「把第 2 条打勾」），
   * 不带就保留原样，避免一次重写把用户的进度冲掉。
   * @param {object} input
   */
  async function saveGoal(input) {
    const id = String(input?.id ?? '');
    return store.update((state) => {
      const prev = id === '' ? undefined : state.goals.find((goal) => goal.id === id);
      if (prev === undefined && String(input?.title ?? '').trim() === '') {
        throw new Error('目标标题不能为空');
      }
      const now = new Date().toISOString();
      const krs = Array.isArray(input?.keyResults)
        ? input.keyResults.map((kr) => ({
          id: String(kr?.id ?? '') || newId('k'),
          title: String(kr?.title ?? '').trim(),
          done: kr?.done === true,
        })).filter((kr) => kr.title !== '')
        : (prev?.keyResults ?? []);
      const merged = {
        ...(prev ?? {}),
        id: prev?.id ?? newId('g'),
        title: String(input?.title ?? prev?.title ?? '').trim(),
        detail: String(input?.detail ?? prev?.detail ?? ''),
        horizon: input?.horizon ?? prev?.horizon ?? 'month',
        due: String(input?.due ?? prev?.due ?? '').slice(0, 10),
        status: input?.status ?? prev?.status ?? 'active',
        keyResults: krs,
        progress: krs.length === 0
          ? clamp(Number(input?.progress ?? prev?.progress ?? 0), 0, 100)
          : Math.round((krs.filter((kr) => kr.done).length / krs.length) * 100),
        createdAt: prev?.createdAt ?? now,
        updatedAt: now,
      };
      if (prev === undefined) state.goals.push(merged);
      else state.goals = state.goals.map((goal) => goal.id === merged.id ? merged : goal);
    });
  }

  /**
   * 只切换目标状态（active / done / paused）。
   *
   * 为什么单独开一个入口：`saveGoal` 要整份表单（标题、周期、截止、关键结果），
   * 而「把目标标记完成」是最常用的操作 —— 让人为了打个勾进编辑弹窗、
   * 还要担心误改别的字段，是设计错误。页面上的完成按钮走这里。
   *
   * @param {string} id
   * @param {string} [status] 省略时在 active / done 之间切换
   */
  async function toggleGoalStatus(id, status = undefined) {
    return store.update((state) => {
      const goal = state.goals.find((row) => row.id === id);
      if (goal === undefined) throw new Error('目标不存在');
      const next = String(status ?? '').trim();
      if (next !== '') {
        if (!['active', 'done', 'paused'].includes(next)) throw new Error(`未知状态 ${next}`);
        goal.status = next;
      } else {
        goal.status = goal.status === 'done' ? 'active' : 'done';
      }
      goal.updatedAt = new Date().toISOString();
    });
  }

  async function removeGoal(id) {
    return store.update((state) => {
      state.goals = state.goals.filter((goal) => goal.id !== id);
      state.plans = state.plans.map((plan) => plan.goalId === id ? { ...plan, goalId: '' } : plan);
    });
  }

  /* -------------------------------------------------------------- 资讯 */

  /**
   * 拉资讯并落盘。带上 force=false 时会看缓存新旧，
   * 避免用户切几次页面就把上游打十几遍。
   * @param {{force?: boolean, minutes?: number}} [options]
   */
  async function refreshNews(options = {}) {
    const state = await store.read();
    const ttlMinutes = Number(options.minutes ?? state.settings?.newsRefreshMinutes ?? 30);
    const fetchedAt = state.news?.fetchedAt ? Date.parse(state.news.fetchedAt) : 0;
    const fresh = fetchedAt > 0 && (Date.now() - fetchedAt) < Math.max(0, ttlMinutes) * 60000;
    if (options.force !== true && fresh && (state.news?.items ?? []).length > 0) {
      return { cached: true, news: state.news };
    }
    const pack = await fetchNews();
    await store.update((draft) => {
      draft.news = {
        fetchedAt: pack.fetchedAt,
        today: pack.today,
        items: pack.items,
        groups: pack.groups,
        error: pack.error,
      };
    });
    return { cached: false, news: pack };
  }

  /* -------------------------------------------------------------- 导入 */

  /**
   * 导入来源一览。第五版只有两个真来源：浏览器登录（联网）与日历文件。
   * 这里回的是「能不能导入」的事实，不是「HITA 装没装」。
   */
  async function listImports() {
    const state = await store.read();
    const current = normalizeCampus(state.term?.campus || 'benbu');
    const session = await readSession(store.info().dir);
    const browser = await findBrowser();
    /**
     * **四个校区都列**，不只当前那个。
     *
     * 只列当前校区时，用户换了校区（本部 → 深圳）就看不到新校区的入口，
     * 必须先改学期设置再回来点导入 —— 那一步没人会想到。
     * 每个校区带上自己的会话状态：会话文件只有一份，所以「有会话」只对
     * 存它的那个校区成立，其余标成没有。
     */
    return CAMPUS_ORDER.map((campus) => {
      const profile = campusProfile(campus);
      const mine = session !== null && normalizeCampus(session.campus) === campus;
      return {
        campus,
        label: profile.label,
        /** 是不是当前设置里选中的校区。页面据此把主按钮放在第一行。 */
        current: campus === current,
        loginUrl: LOGIN_URLS[campus] ?? LOGIN_URLS.benbu,
        /** 有没有可用的浏览器来走登录流程。 */
        browser: browser ?? '',
        /** 现在手上有没有会话（不代表教务还认）。 */
        hasSession: mine,
        cookieCount: mine ? session.cookies.length : 0,
        sessionSavedAt: mine ? session.savedAt : '',
        /** 该校区支持什么，页面据此隐藏不适用的说明（比如深圳没有实验课）。 */
        features: profile.features,
        /** 会话属于别的校区时，页面上要能说清楚「这份会话不是这里的」。 */
        otherSessionCampus: session !== null && !mine ? normalizeCampus(session.campus) : '',
      };
    });
  }

  /**
   * 走一次浏览器登录。
   *
   * 流程（照 HIT-A/HITA_NEXT 的 EasWebLoginController 状态机）：
   *   网关门户 → 统一身份认证 → 网关放行 → 教务 /loginCAS → 教务业务页
   * 每一步都要用**真抓一次课表**确认，不能只看 URL 或 Cookie。
   *
   * 为什么同步等：用户点「导入」就是期待它做完。5 分钟超时够慢手慢脚，
   * 超时后浏览器会被关掉，不会在后台留一个窗口。
   *
   * @param {{campus?: string, timeoutMs?: number, headless?: boolean}} [options]
   */
  async function loginAndImport(options = {}) {
    const state = await store.read();
    const campus = normalizeCampus(options.campus ?? state.term?.campus ?? 'benbu');

    let session;
    try {
      session = await beginLogin({ campus, headless: options.headless === true });
    } catch (error) {
      return {
        ok: false,
        reason: 'browser-unavailable',
        message: String(error?.message ?? error),
      };
    }

    try {
      // 抓数据的闭包：登录判定通过后会先拿它试抓一次，抓得到才算真登录成功。
      //
      // 这是「假成功」的最终防线，判据照 HIT-A/HITA_NEXT 的 verifyBenbuCookies：
      // 真请求一次 `/kbcx/queryGrkb`，**能解析出学期/课程**才算会话可用。
      // 只看页面 URL 或 Cookie 都会被骗 —— 教务首页对未登录用户也返回 200。
      let fetchedFromVerify = null;
      const verify = async () => {
        const cookies = await session.cookies();
        // 学期代码只在**同一校区**之间才有意义；跨校区拿别处的代码会读到空课表。
        const term = normalizeCampus(state.term?.campus ?? '') === campus ? (state.term?.code ?? '') : '';
        const result = await fetchRegistrar({ cookies, campus, term });
        // 抓到了但一门课都没有：学期可能选错，也可能会话只到「能看到页面」的程度。
        // 后者不能算成功，否则导入完是空的，用户更困惑。
        if (result.ok && (result.courses?.length ?? 0) > 0) {
          fetchedFromVerify = result;
          return result;
        }
        if (result.ok) {
          return {
            ok: false,
            reason: 'empty-timetable',
            message: `${campusLabel(campus)}教务可访问但没读到课程（学期 ${result.term || '未识别'}），可能学期选错或课表未发布。`,
          };
        }
        return result;
      };

      const waited = await waitForLogin(session, {
        timeoutMs: Math.max(30000, Math.min(15 * 60 * 1000, Number(options.timeoutMs) || 5 * 60 * 1000)),
        verify,
        onProgress: options.onProgress,
      });
      if (!waited.ok) {
        return {
          ok: false,
          reason: waited.reason ?? 'login-failed',
          message: waited.message ?? '登录没有完成。',
          waitedMs: waited.waitedMs,
          probe: waited.probe,
        };
      }

      // 存会话：下次开页面就能本地判断「有没有登录过」。
      // 只存教务域下的 Cookie（waited.cookies 已在 browser-login 里按域筛过并去重），
      // 把整个浏览器的 Cookie 塞进来会让请求头里出现重复的同名项。
      //
      // 注意 waited.cookies 是**登录判定成功之后重新抓的**那一份：网关每次响应
      // 都会轮换 sid，用判定开始时的快照会让下一次导入直接撞「页面异常」。
      const savedAt = new Date().toISOString();
      await saveSession(campus, waited.cookies, savedAt);

      // verify 已经抓成功过就直接用，否则再抓一次。
      const fetched = fetchedFromVerify ?? await fetchRegistrar({
        cookies: waited.cookies,
        campus,
        term: normalizeCampus(state.term?.campus ?? '') === campus ? (state.term?.code ?? '') : '',
      });
      if (!fetched.ok) {
        return {
          ...fetched,
          /** 会话已经存下来了，失败是教务/网关层面的。 */
          sessionSaved: true,
        };
      }

      /**
       * 抓取过程本身也会让网关轮换 `sid` / `straceid`，`fetched.jar` 是
       * **这一串请求结束后**的最终 Cookie 集合 —— 比登录判定时那份更新。
       * 有它就再存一次，让下一次「用已有会话读取」不会立刻撞「页面异常」。
       */
      if (Array.isArray(fetched.jar) && fetched.jar.length > 0) {
        await saveSession(campus, fetched.jar, savedAt).catch(() => { });
      }

      const backup = await backupBefore('jwts', `联网教务 · ${campus}`);
      let summary = { added: 0, updated: 0, kept: 0 };
      await store.update((draft) => {
        summary = mergeImport(draft, {
          courses: fetched.courses,
          exams: fetched.exams,
          scores: fetched.scores,
          scoreSummary: fetched.scoreSummary,
          term: {
            ...draft.term,
            campus,
            code: fetched.term || draft.term.code,
            label: fetched.terms.find((row) => row.code === fetched.term)?.label ?? draft.term.label,
          },
          imported: {
            courses: fetched.courses.length,
            exams: fetched.exams.length,
            scores: fetched.scores.length,
          },
        });
      });

      return {
        ok: true,
        reason: 'ok',
        message: `导入成功：课程 ${fetched.courses.length} 门，考试 ${fetched.exams.length} 场，成绩 ${fetched.scores.length} 条`,
        campus,
        term: fetched.term,
        ...summary,
        imported: {
          courses: fetched.courses.length,
          exams: fetched.exams.length,
          scores: fetched.scores.length,
          experiments: fetched.experimentCourses ?? 0,
          experimentKinds: fetched.experimentKinds ?? null,
        },
        /** 实验课读取失败不影响导入成功，但要让用户知道少了什么。 */
        warnings: fetched.warnings ?? [],
        waitedMs: waited.waitedMs,
        sessionSaved: true,
        backup,
      };
    } finally {
      // 无论成功失败都关掉浏览器：不该在用户桌面留一个登录窗口。
      await session.close().catch(() => { });
    }
  }

  /**
   * 用已保存的会话直接抓（不重新登录）。
   * 用户上次登录过、会话还没过期时，这是最快的一条路。
   */
  /**
   * 用已保存的会话直接读（不重新登录）。
   *
   * 两条路：
   * - `preview: true`（默认）：只读，把结果放进 `pending` 等用户确认 ——
   *   与浏览器登录那条路一致，用户总是先看清单再决定是否写入。
   * - `preview: false`：读完直接写库，给 agent 工具用（工具没法弹窗）。
   *
   * 会话不存在或已失效时返回明确的 reason，调用方据此决定要不要拉浏览器。
   */
  async function importWithSession(options = {}) {
    const state = await store.read();
    const campus = normalizeCampus(options.campus ?? state.term?.campus ?? 'benbu');
    const session = await readSession(store.info().dir);
    if (session === null) {
      return {
        ok: false,
        reason: 'no-session',
        message: '还没有登录会话，需要走一次浏览器登录。',
      };
    }

    /**
     * 会话属于哪个校区，就只能用它读那个校区。
     *
     * 会话文件里存着 `campus`。拿深圳的 Cookie 去打本部教务，结果一定是
     * 「网关判定未登录」或「页面过期」—— 用户看到「会话失效」，会去重登，
     * 而重登的还是当前选中的那个校区，于是永远读不出来。所以这里直接
     * 说清楚「这份会话是深圳的」，让页面把他引到正确的那一行。
     */
    const sessionCampus = normalizeCampus(session.campus);
    if (sessionCampus !== campus) {
      return {
        ok: false,
        reason: 'campus-mismatch',
        message: `已保存的会话属于${campusLabel(sessionCampus)}，不是${campusLabel(campus)}。请在上面选${campusLabel(sessionCampus)}那一行，或为${campusLabel(campus)}登录一次。`,
        sessionCampus,
        campus,
      };
    }

    /**
     * 只有**同一校区**的学期代码才有意义。
     *
     * 三个校区的学期代码格式相近但不等价（本部 `2026-20271`、威海 `2025-20262`），
     * 拿别处的代码去请求会读到空课表，看起来像「这学期没排课」。
     */
    const sameCampusTerm = normalizeCampus(state.term?.campus ?? '') === campus
      ? (state.term?.code ?? '')
      : '';

    const fetched = await fetchRegistrar({
      cookies: session.cookies,
      campus,
      term: sameCampusTerm,
      // 先只要课表：这一步只是探活，能读到就说明会话可用，
      // 完整数据等用户确认后再抓，省一次往返。
      want: { timetable: true, exams: true, scores: true },
    });
    if (!fetched.ok) return fetched;

    /**
     * 把抓取后的 Cookie 回存。
     *
     * iVPN 网关每次响应都轮换 `sid` / `straceid`，`fetched.jar` 是这一串请求
     * 结束后的最终集合。不回存的话，**同一份旧 Cookie 只能用一次**：用户点
     * 「用已有会话导入」第二次就会被判「页面异常」，看起来像会话几分钟就过期。
     */
    if (Array.isArray(fetched.jar) && fetched.jar.length > 0) {
      await saveSession(campus, fetched.jar).catch(() => { });
    }

    // 只读模式：交给用户确认。
    if (options.preview !== false) {
      loginRun.pending = {
        campus,
        at: new Date().toISOString(),
        fetched,
      };
      return {
        ok: true,
        reason: 'ok',
        preview: true,
        pending: true,
        campus,
        term: fetched.term,
        message: `已用现有会话读取：课程 ${fetched.courses.length} 门、考试 ${fetched.exams.length} 场、成绩 ${fetched.scores.length} 条`,
        imported: {
          courses: fetched.courses.length,
          exams: fetched.exams.length,
          scores: fetched.scores.length,
          experiments: fetched.experimentCourses ?? 0,
          experimentKinds: fetched.experimentKinds ?? null,
        },
        warnings: fetched.warnings ?? [],
      };
    }

    const backup = await backupBefore('jwts', `联网教务 · ${campus}`);
    let summary = { added: 0, updated: 0, kept: 0 };
    await store.update((draft) => {
      summary = mergeImport(draft, {
        courses: fetched.courses,
        exams: fetched.exams,
        scores: fetched.scores,
        scoreSummary: fetched.scoreSummary,
        term: {
          ...draft.term,
          campus,
          code: fetched.term || draft.term.code,
          label: fetched.terms.find((row) => row.code === fetched.term)?.label ?? draft.term.label,
        },
        imported: {
          courses: fetched.courses.length,
          exams: fetched.exams.length,
          scores: fetched.scores.length,
        },
      });
    });
    return {
      ok: true,
      reason: 'ok',
      message: `导入成功：课程 ${fetched.courses.length} 门，考试 ${fetched.exams.length} 场，成绩 ${fetched.scores.length} 条`,
      campus,
      term: fetched.term,
      ...summary,
      imported: {
        courses: fetched.courses.length,
        exams: fetched.exams.length,
        scores: fetched.scores.length,
        experiments: fetched.experimentCourses ?? 0,
          experimentKinds: fetched.experimentKinds ?? null,
      },
      /** 实验课读取失败不影响导入成功，但要让用户知道少了什么。 */
      warnings: fetched.warnings ?? [],
      backup,
    };
  }

  /** 清掉保存的会话。 */
  async function logout() {
    await clearSession();
    return { ok: true };
  }

  /* ---------------------------------------------------------- 教室使用情况（只读） */

  /**
   * 补上统一的 `mode`：抓取层成功结果自带，参数校验阶段的失败由这里补齐，
   * 两个入口的返回体字段因此完全同构。
   */
  function withMode(result, mode) {
    if (result === null || typeof result !== 'object' || result.mode !== undefined) return result;
    return { mode, ...result };
  }

  /** `rooms` 传了就按教室反查；留空（空串 / 空数组）就是按时段查空教室。 */
  function wantsRooms(args) {
    const raw = args?.rooms;
    if (Array.isArray(raw)) return raw.some((item) => String(item ?? '').trim() !== '');
    return String(raw ?? '').trim() !== '';
  }

  /**
   * 查某天某几节的空闲教室。
   *
   * **只读**：只发教务查询请求，不写 state.json、不存快照、不触发导入。
   * 唯一会落盘的是网关轮换后的会话 Cookie（`session.json`）与宿主维护的
   * `empty-rooms-cache.json`（独立文件，原子写，不并进 state.json）。
   *
   * 参数校验放在最前面：非法参数报 bad-request（HTTP 层映射成 400），
   * 不会被当成「没有空教室」。
   *
   * `force:true` 只绕过本地缓存、真实向教务请求一次，仍是只读查询。
   * 会话过期 / 网络不可用时由 fetchEmptyRooms 回落到落盘缓存，并带
   * `source` / `stale` / `sessionExpired` / `dataFrom` / `notice`；没有缓存
   * 仍是原来的 `session-expired` / `no-cookie` 失败，不返回空列表。
   *
   * @param {object} [args] date / beginSection / endSection / campus / building / force
   */
  async function freeRooms(args = {}) {
    const state = await store.read();
    const validated = validateEmptyRoomQuery(args, state.term);
    if (validated.ok !== true) return validated;

    const session = await readSession(store.info().dir);
    if (session !== null) {
      const sessionCampus = normalizeCampus(session.campus);
      if (sessionCampus !== 'benbu') {
        return {
          ok: false,
          reason: 'campus-mismatch',
          message: `已保存的会话属于${campusLabel(sessionCampus)}，不是本部本科。空闲教室目前只支持本部本科，请为本部登录一次。`,
          sessionCampus,
          campus: 'benbu',
        };
      }
    }

    // 没有会话也交给 fetchEmptyRooms：有落盘缓存时先应答缓存并标明来源，
    // 没有缓存才返回 no-cookie。
    const result = await fetchEmptyRooms({
      cookies: session?.cookies ?? [],
      query: validated.query,
      base: resolveBase('benbu', session?.cookies ?? []),
      force: args.force === true,
      cacheFile: join(store.info().dir, EMPTY_ROOMS_CACHE_FILE),
      sessionSavedAt: session?.savedAt ?? '',
    });

    // 网关每次响应都会轮换 sid；不回存的话下一次查询会用旧 Cookie 撞「页面过期」。
    // 这里只更新会话，不碰课程/考试/成绩与快照。
    if (result.ok === true && Array.isArray(result.jar) && result.jar.length > 0) {
      await saveSession('benbu', result.jar).catch(() => { });
    }
    if (Object.prototype.hasOwnProperty.call(result, 'jar')) {
      const { jar, ...rest } = result;
      void jar;
      return rest;
    }
    return result;
  }

  /* -------------------------------------------------- 教室使用状况（只读） */

  /**
   * 按教室反查某一天的占用（只读）。
   *
   * 与空闲教室共用同一套网格抓取、同一份 `empty-rooms-cache.json` 与
   * `source` / `stale` / `sessionExpired` / `dataFrom` / `notice` 语义。
   * 只读边界与 `freeRooms` 相同：不写 state.json、不存快照、不触发导入；
   * 只有网关轮换后的会话 Cookie 会回存 session.json。
   *
   * @param {object} [args] date / rooms / beginSection / endSection / campus / force
   */
  async function roomUsageByRooms(args = {}) {
    const state = await store.read();
    const validated = validateRoomUsageQuery(args, state.term);
    if (validated.ok !== true) return validated;

    const session = await readSession(store.info().dir);
    if (session !== null) {
      const sessionCampus = normalizeCampus(session.campus);
      if (sessionCampus !== 'benbu') {
        return {
          ok: false,
          reason: 'campus-mismatch',
          message: `已保存的会话属于${campusLabel(sessionCampus)}，不是本部本科。教室使用状况目前只支持本部本科，请为本部登录一次。`,
          sessionCampus,
          campus: 'benbu',
        };
      }
    }

    // 没有会话也交给 fetchRoomUsage：有落盘缓存时先应答缓存并标明来源，
    // 没有缓存才返回 no-cookie。
    const result = await fetchRoomUsage({
      cookies: session?.cookies ?? [],
      query: validated.query,
      courses: state.courses,
      base: resolveBase('benbu', session?.cookies ?? []),
      force: args.force === true,
      cacheFile: join(store.info().dir, EMPTY_ROOMS_CACHE_FILE),
      sessionSavedAt: session?.savedAt ?? '',
    });

    // 网关每次响应都会轮换 sid；不回存的话下一次查询会用旧 Cookie 撞「页面过期」。
    if (result.ok === true && Array.isArray(result.jar) && result.jar.length > 0) {
      await saveSession('benbu', result.jar).catch(() => { });
    }
    if (Object.prototype.hasOwnProperty.call(result, 'jar')) {
      const { jar, ...rest } = result;
      void jar;
      return rest;
    }
    return result;
  }

  /**
   * 统一的「教室使用情况查询」入口（只读）。
   *
   * - 传 `rooms`：`mode:"room-usage"`，按教室反查某天各两节块的占用；
   * - 不传 `rooms`：`mode:"free-rooms"`，按 `beginSection` / `endSection`
   *   返回该时段空闲的教室清单（可选 `building`）。
   *
   * 两条路径共用同一套网格抓取（必须翻完教务的 `pageCount` 页）、同一份缓存与
   * 同一套 `source` / `stale` / `sessionExpired` / `dataFrom` / `notice` 语义。
   */
  async function roomUsage(args = {}) {
    const input = args !== null && typeof args === 'object' ? args : {};
    if (wantsRooms(input)) return withMode(await roomUsageByRooms(input), 'room-usage');
    return withMode(await freeRooms(input), 'free-rooms');
  }

  /** 兼容别名：旧接口 `hita_empty_rooms` / `GET /api/hita/empty-rooms` 走同一实现。 */
  async function emptyRooms(args = {}) {
    return withMode(await freeRooms(args), 'free-rooms');
  }

  /* ------------------------------------------------------ 培养方案（只读） */

  /**
   * 页面 / 工具读学分进度：只读 state.json，不联网。
   * 没读过时 reason=empty，页面据此显示「还没读取」，而不是 0 学分。
   */
  async function curriculumView() {
    const state = await store.read();
    if (state.curriculum === null || state.curriculum === undefined) {
      return {
        ok: false,
        reason: 'empty',
        message: '还没有读取过培养方案。点「读取学分进度」登录教务读一次。',
        curriculum: null,
        gaps: gapsFromCurriculum(null),
      };
    }
    return {
      ok: true,
      curriculum: state.curriculum,
      gaps: gapsFromCurriculum(state.curriculum),
    };
  }

  /* ------------------------------------------------------ 校区 / 会话 */

  /**
   * 读当前会话并归一化校区。三个本部只读接口与课程进度都从这里进。
   * @returns {Promise<{ok: true, session: object, campus: string}|{ok: false, reason: string, message: string}>}
   */
  async function readSessionCampus() {
    const session = await readSession(store.info().dir);
    if (session === null) {
      return {
        ok: false,
        reason: 'no-cookie',
        message: '还没有教务会话。请先在「导入」里登录一次教务。',
      };
    }
    return { ok: true, session, campus: normalizeCampus(session.campus) };
  }

  /** 三个本部只读接口：会话必须属于本部本科。 */
  async function readBenbuSession() {
    const current = await readSessionCampus();
    if (current.ok !== true) return current;
    if (current.campus !== 'benbu') {
      return {
        ok: false,
        reason: 'unsupported-campus',
        message: `已保存的会话属于${campusLabel(current.campus)}，不是本部本科；这个接口目前只支持本部本科。`,
        sessionCampus: current.campus,
      };
    }
    return current;
  }

  /** 把网关轮换后的 Cookie 回存 session.json；失败不影响本次读取结果。 */
  async function rememberJar(campus, result) {
    if (result?.ok === true && Array.isArray(result.jar) && result.jar.length > 0) {
      await saveSession(campus, result.jar).catch(() => { });
    }
  }

  /* ------------------------------------------------------ 培养方案（只读） */

  /**
   * 从教务刷新培养方案。只读查询；成功后写 state.curriculum，失败保留上一次成功结果。
   * 会话 Cookie 轮换会回存 session.json（与导入 / 空闲教室一致）。
   *
   * 校区隔离：本部走旧版 EAS 的 `/jdcx` + `/pyfa` HTML 页面；深圳仍走
   * `lib/curriculum.js` 的 `/cjgl` 接口。由 campuses.js 的能力开关分派。
   */
  async function refreshCurriculum() {
    const state = await store.read();
    const current = await readSessionCampus();
    if (current.ok !== true) {
      return { ...current, curriculum: state.curriculum ?? null, gaps: gapsFromCurriculum(state.curriculum) };
    }
    const feature = campusFeatures(current.campus).curriculum;
    if (feature === undefined || feature === false) {
      return {
        ok: false,
        reason: 'unsupported-campus',
        message: `${campusLabel(current.campus)}的培养方案与学分进度暂不支持。`,
        sessionCampus: current.campus,
        curriculum: state.curriculum ?? null,
        gaps: gapsFromCurriculum(state.curriculum),
      };
    }
    const base = resolveBase(current.campus, current.session.cookies);
    const result = feature === 'benbu-eas'
      ? await fetchBenbuCurriculum({ cookies: current.session.cookies, base })
      : await fetchCurriculum({ cookies: current.session.cookies, base });
    await rememberJar(current.campus, result);
    if (result.ok !== true) {
      return { ...result, curriculum: state.curriculum ?? null, gaps: gapsFromCurriculum(state.curriculum) };
    }
    await store.update((next) => { next.curriculum = result.curriculum; });
    return {
      ok: true,
      curriculum: result.curriculum,
      gaps: gapsFromCurriculum(result.curriculum),
      /** 告诉页面这个结果是刚联网读的，不是缓存。 */
      refreshedAt: result.curriculum.fetchedAt,
    };
  }

  /* ------------------------------------------------ 本部三个只读接口 */

  /**
   * 学习进度（`GET /jdcx/queryXsjdcx`，只读）。
   * 不写 state、不写快照、不触发导入。
   */
  async function progress() {
    const current = await readBenbuSession();
    if (current.ok !== true) return current;
    const result = await fetchProgress({
      cookies: current.session.cookies,
      base: resolveBase('benbu', current.session.cookies),
    });
    await rememberJar('benbu', result);
    return result;
  }

  /**
   * 毕业学分要求（`POST /pyfa/queryPyfx`，只读）。
   * 三个参数（版本号 / 院系 / 专业）可以从参数传，也可以用页面默认值；
   * 都拿不到时返回 need-parameters，不猜。
   */
  async function creditRequirements(args = {}) {
    const current = await readBenbuSession();
    if (current.ok !== true) return current;
    const result = await fetchCreditRequirements({
      cookies: current.session.cookies,
      base: resolveBase('benbu', current.session.cookies),
      bbh: args.bbh ?? args.pageBbh,
      yxdm: args.yxdm ?? args.pageYxdm,
      zydm: args.zydm ?? args.pageZydm,
    });
    await rememberJar('benbu', result);
    return result;
  }

  /**
   * 学生选课（已选 + 备选，只读）。
   * 备选课程只查一个类别（默认必修），避免一次打开 18 个页面把网关打挂。
   */
  async function selection(args = {}) {
    const current = await readBenbuSession();
    if (current.ok !== true) return current;
    const include = String(args.include ?? '').toLowerCase();
    const result = await fetchSelectionBenbu({
      cookies: current.session.cookies,
      base: resolveBase('benbu', current.session.cookies),
      semester: args.semester,
      category: args.category ?? args.pageXklb,
      keyword: args.keyword,
      includeAvailable: include === 'selected' ? false : args.includeAvailable !== false,
    });
    await rememberJar('benbu', result);
    if (result.ok === true) return { ...result, categories: BENBU_SELECTION_CATEGORIES };
    return result;
  }

  /* ------------------------------------------------------ 选课建议（只读） */

  /**
   * 只读的选课建议：候选查询 / 建议 / 冲突。
   *
   * 没有任何提交选课的路径 —— 写操作不在本 issue 范围。查询结果不落盘；
   * 只有网关轮换的 Cookie 回存 session.json。
   *
   * 本部：候选来自 `/xsxk/queryXsxkList`，已选来自 `/kbcx/queryXsxkXq`，
   * 缺口来自 state.curriculum（由 `/jdcx` + `/pyfa` 刷新）或本次实时学习进度。
   * 深圳：保持原有 `/Xsxk/` JSON 链路。
   */
  async function advising(args = {}) {
    const action = ['candidates', 'suggest', 'conflicts'].includes(String(args.action ?? ''))
      ? String(args.action)
      : 'suggest';
    const state = await store.read();
    const current = await readSessionCampus();
    if (current.ok !== true) return current;
    const feature = campusFeatures(current.campus).advising;
    if (feature === undefined || feature === false) {
      return {
        ok: false,
        reason: 'unsupported-campus',
        message: `${campusLabel(current.campus)}的选课建议暂不支持。`,
        sessionCampus: current.campus,
      };
    }
    const filters = args.filters !== null && typeof args.filters === 'object' ? args.filters : {};
    const base = resolveBase(current.campus, current.session.cookies);
    const fetched = feature === 'benbu-eas'
      ? await fetchSelectionBenbu({
        cookies: current.session.cookies,
        base,
        semester: args.semester,
        category: args.category ?? filters.category,
        keyword: filters.keyword,
        includeAvailable: true,
      })
      : await fetchSelection({
        cookies: current.session.cookies,
        base,
        semester: args.semester,
        keyword: filters.keyword,
        studentType: state.curriculum?.studentType || '1',
      });
    await rememberJar(current.campus, fetched);
    if (fetched.ok !== true) return { ...fetched, curriculum: state.curriculum ?? null };

    const warnings = [...(fetched.warnings ?? [])];
    let curriculum = state.curriculum ?? null;
    /**
     * 本部还没有成功刷新过课程进度时，实时读一次学习进度当缺口数据源。
     * 这比让建议在「没有缺口」的状态下裸跑更诚实；失败就只给时间/余量排序并说明。
     */
    if (feature === 'benbu-eas' && (curriculum === null || curriculum.source !== 'benbu-eas')) {
      const live = await fetchProgress({ cookies: current.session.cookies, base });
      if (live.ok === true) {
        curriculum = curriculumFromBenbu({ progress: live.progress });
        warnings.push(...(curriculum.notices ?? []));
      } else {
        warnings.push(`学习进度未读取（${live.reason ?? 'unknown'}）：${live.message ?? ''}，缺口排序不可用。`);
      }
      await rememberJar('benbu', live);
    }
    const candidates = fetched.candidates ?? fetched.available ?? [];

    if (action === 'candidates') {
      return {
        ok: true,
        action,
        term: fetched.term,
        pools: fetched.pools,
        category: fetched.category,
        inSelectionWindow: fetched.inSelectionWindow,
        notice: fetched.notice,
        candidates: filterCandidates(candidates, filters),
        selectedCount: fetched.selected.length,
        warnings,
        fetchedAt: fetched.fetchedAt,
        readOnly: true,
      };
    }

    if (action === 'conflicts') {
      const occupied = [...occupiedSlots(state), ...selectedSlots(fetched.selected)];
      const rows = candidates.map((candidate) => ({
        candidate: { id: candidate.id, name: candidate.name, code: candidate.code, timeLabel: candidate.slots?.length ? candidate.slots.map((slot) => `${slot.dayOfWeek}-${slot.beginSection}-${slot.endSection}`).join('/') : '时间未知' },
        conflicts: conflictsWith(candidate, occupied),
      }));
      return {
        ok: true,
        action,
        term: fetched.term,
        conflicts: rows.filter((row) => row.conflicts.length > 0),
        checked: rows.length,
        warnings,
        fetchedAt: fetched.fetchedAt,
        readOnly: true,
      };
    }

    const advised = advise({
      state,
      curriculum,
      candidates,
      selected: fetched.selected,
      filters,
      limit: args.limit,
    });
    return {
      ok: true,
      action,
      term: fetched.term,
      fetchedAt: fetched.fetchedAt,
      warnings: [...new Set([...warnings, ...advised.warnings])],
      selectedCount: fetched.selected.length,
      ...advised,
      readOnly: true,
    };
  }

  /* ---------------------------------------------------------- 可观测登录 */

  /**
   * 把会话写到磁盘。
   *
   * 写到**主目录**，同时覆盖已存在的其他候选目录 —— 宿主进程不一定带
   * `DSH_PROFILE`，于是主目录可能是 `~/.dsh/hita`，而会话之前存在
   * `~/.dsh/profiles/<name>/hita`。只写一处会出现「这次能读、重启又读不到」，
   * 实测踩过：明明登录成功，页面却一直说没有会话。
   *
   * @param {string} campus
   * @param {Array<object>} cookies
   * @param {string} [savedAt]
   */
  async function saveSession(campus, cookies, savedAt = new Date().toISOString()) {
    const payload = JSON.stringify({
      campus,
      savedAt,
      cookies: cookies.map((cookie) => ({
        name: cookie.name,
        value: cookie.value,
        domain: cookie.domain ?? '',
        path: cookie.path ?? '/',
      })),
    }, null, 2);

    const primary = store.info().dir;
    const targets = new Set([primary]);
    // 已经存在会话文件的目录也一起更新，避免两份不一致。
    try {
      const { readdirSync } = await import('node:fs');
      const home = homedir();
      for (const entry of readdirSync(join(home, '.dsh', 'profiles'), { withFileTypes: true })) {
        if (!entry.isDirectory()) continue;
        const dir = join(home, '.dsh', 'profiles', entry.name, 'hita');
        if (existsSync(join(dir, SESSION_FILE))) targets.add(dir);
      }
      const fallback = join(home, '.dsh', 'hita');
      if (existsSync(join(fallback, SESSION_FILE))) targets.add(fallback);
    } catch { /* 没有 profiles 目录就只写主目录 */ }

    for (const dir of targets) {
      try {
        await mkdir(dir, { recursive: true });
        await writeFile(join(dir, SESSION_FILE), payload, 'utf8');
      } catch { /* 某个目录写不了不影响其他的 */ }
    }
    return [...targets];
  }

  /** 删掉所有位置的会话文件。 */
  async function clearSession() {
    const home = homedir();
    const dirs = new Set([store.info().dir]);
    try {
      const { readdirSync } = await import('node:fs');
      for (const entry of readdirSync(join(home, '.dsh', 'profiles'), { withFileTypes: true })) {
        if (entry.isDirectory()) dirs.add(join(home, '.dsh', 'profiles', entry.name, 'hita'));
      }
    } catch { /* 忽略 */ }
    dirs.add(join(home, '.dsh', 'hita'));
    for (const dir of dirs) {
      await unlink(join(dir, SESSION_FILE)).catch(() => { });
    }
  }

  /**
   * 某个校区「该用哪个学期代码」。
   *
   * 三个校区的学期代码格式相近但**不等价**：本部 `2026-20271`、深圳
   * `2025-20262`、威海 `2025-20262`。拿别处的代码去请求，教务会老老实实
   * 回一个空课表 —— 看起来像「这学期没排课」，实际是代码对不上。
   *
   * 所以只有**当前设置里选中的校区**才沿用已保存的代码，其余一律留空
   * （留空 = 让教务给当前学期）。
   *
   * @param {string} campus
   * @returns {Promise<string>}
   */
  async function termForCampus(campus) {
    const state = await store.read();
    const same = normalizeCampus(state.term?.campus ?? '') === normalizeCampus(campus);
    return same ? (state.term?.code ?? '') : '';
  }
  /**
   * 最后一次「联网确认」的结果。
   *
   * 放在闭包里而不是写进 state.json：它描述的是「上一次探测时教务怎么答的」，
   * 属于会话态，不属于用户数据 —— 不该进导出、快照和备份。
   * 但必须活得比页签长：换页、关弹窗、组件重挂载都要能拿回来。
   */
  const loginProbe = { last: null, at: '' };

  const loginRun = {
    /** @type {import('./browser-login.js').BrowserSession | null} */
    session: null,
    campus: 'benbu',
    startedAt: 0,
    /** @type {Array<{at: number, stage: number, reason: string, detail?: string}>} */
    events: [],
    lastProbe: null,
    lastVerify: null,
    lastEnter: null,
    done: false,
    result: null,
    /**
     * 抓到了但**还没写库**的导入结果，等用户确认。
     *
     * 读取与写入分开：读取只是看一眼，写入要用户点头。否则用户没机会
     * 发现「学期选错了」「实验课没读到」这类问题，只能事后回退。
     *
     * @type {{campus: string, at: string, fetched: object} | null}
     */
    pending: null,
    /** @type {Promise<void> | null} */
    loop: null,
    cancelled: false,
  };

  function pushEvent(probe) {
    if (probe === null || probe === undefined) return;
    const last = loginRun.events[loginRun.events.length - 1];
    // 只在阶段变化时记一条，避免同一状态刷满列表。
    if (last !== undefined && last.stage === probe.stage && last.reason === probe.reason) return;
    loginRun.events.push({
      at: Date.now(),
      stage: probe.stage,
      reason: probe.reason,
      detail: probe.detail ?? '',
    });
    if (loginRun.events.length > 60) loginRun.events.shift();
  }

  async function loginLoop() {
    const session = loginRun.session;
    if (session === null) return;
    const deadline = Date.now() + 5 * 60 * 1000;
    let enterTries = 0;
    let lastEnterAt = 0;
    let streak = 0;
    /** 保底真抓的节流时间戳（毫秒）。 */
    let lastProbeFetchAt = 0;

    /**
     * 抓到了数据 → 收尾。
     *
     * 三件事，顺序有讲究：
     *   1. **立刻关浏览器** —— 用户已经完成登录，留着窗口只会碍事；
     *   2. 存会话（关浏览器前拿到的 Cookie 才完整）；
     *   3. 把结果放进 `pending` 等用户确认，**不直接写库**。
     *
     * 第 3 点是这一版的核心：读取只是「看一眼」，写入要用户点头。
     * 直接把导入结果落盘，用户就没机会发现「学期选错了」「实验课没读到」。
     */
    const finishWith = async (fetched, cookies) => {
      await saveSession(loginRun.campus, cookies).catch(() => { });
      // 关掉浏览器并删临时 profile：这一步做完，桌面上就不该再看到那个窗口。
      await session.close().catch(() => { });
      loginRun.session = null;
      loginRun.pending = {
        campus: loginRun.campus,
        at: new Date().toISOString(),
        fetched,
      };
      loginRun.done = true;
      loginRun.result = { ok: true, fetched, cookies, pending: true };
    };

    try {
      while (Date.now() < deadline && !loginRun.cancelled) {
        const probe = await probeLoggedIn(session).catch((error) => ({
          ok: false, reason: 'probe-failed', stage: 0, detail: String(error?.message ?? error),
        }));
        loginRun.lastProbe = probe;
        pushEvent(probe);

        // 第二段：只在门户首页推进一次（照 HIT-NEXT 的 autoOpenJwts）。
        const atPortalHome = probe.stage === 2 && probe.reason === 'gateway-portal'
          && /\/(portal\/home|portal)\/?$/.test(pathOf(probe.url ?? ''));
        if (atPortalHome && enterTries < 3 && Date.now() - lastEnterAt > 8000) {
          enterTries += 1;
          lastEnterAt = Date.now();
          loginRun.lastEnter = await enterRegistrar(session).catch((error) => ({
            ok: false, detail: String(error?.message ?? error),
          }));
          await delay(1200);
          continue;
        }

        if (probe.ok) {
          streak += 1;
          if (streak >= 2) {
            const cookies = await session.cookies().catch(() => []);
            const fetched = await fetchRegistrar({
              cookies, campus: loginRun.campus, term: await termForCampus(loginRun.campus),
            }).catch((error) => ({ ok: false, reason: 'fetch-failed', message: String(error?.message ?? error) }));

            loginRun.lastVerify = fetched;
            if (fetched.ok && (fetched.courses?.length ?? 0) > 0) {
              // 抓取过程中网关轮换了 sid/straceid，必须重新抓 Cookie 再存，
              // 否则 session.json 里躺的是「已经被换掉」的那一份（见 finishWith）。
              const fresh = await session.cookies().catch(() => cookies);
              await finishWith(fetched, fresh);
              return;
            }
            streak = 0;
          }
        } else {
          streak = 0;
          /**
           * 保底：已经离开统一身份认证、却又没被判成「成功」时，定期真抓一次。
           *
           * 页面分类总有想不到的形状（比如带 ticket 的 loginCAS、或者某个
           * 中间跳转页）。与其干等分类结果，不如直接用数据说话 ——
           * 抓得到课表就是成功，抓不到就继续等。
           */
          if (probe.stage >= 2 && Date.now() - lastProbeFetchAt > 10000) {
            lastProbeFetchAt = Date.now();
            const cookies = await session.cookies().catch(() => []);
            const fetched = await fetchRegistrar({
              cookies, campus: loginRun.campus, term: await termForCampus(loginRun.campus),
            }).catch(() => ({ ok: false }));
            loginRun.lastVerify = fetched;
            if (fetched.ok && (fetched.courses?.length ?? 0) > 0) {
              const fresh = await session.cookies().catch(() => cookies);
              await finishWith(fetched, fresh);
              return;
            }
          }
        }
        await delay(2000);
      }
      if (!loginRun.done) {
        loginRun.done = true;
        loginRun.result = {
          ok: false,
          reason: loginRun.cancelled ? 'cancelled' : 'timeout',
          message: loginRun.cancelled
            ? '已取消。'
            : '等了 5 分钟还没登录完成。请在浏览器里走完统一身份认证，并等页面进入教务。',
          probe: loginRun.lastProbe,
          verify: loginRun.lastVerify,
        };
      }
    } catch (error) {
      loginRun.done = true;
      loginRun.result = { ok: false, reason: 'error', message: String(error?.message ?? error) };
    } finally {
      // 走到这里说明这次登录结束了（成功 / 超时 / 出错 / 取消）。
      // 除了成功那条路已经关过浏览器，其余情况也要关 —— 不该在桌面留窗口。
      const left = loginRun.session;
      loginRun.session = null;
      if (left !== null) await left.close().catch(() => { });
    }
  }

  /** 开始一次可观测登录。 */
  async function startLogin(options = {}) {
    // 先清掉上一次，避免桌面留窗口。
    await cancelLogin().catch(() => { });
    const state = await store.read();
    const campus = normalizeCampus(options.campus ?? state.term?.campus ?? 'benbu');

    let session;
    try {
      session = await beginLogin({ campus, headless: options.headless === true });
    } catch (error) {
      return { ok: false, reason: 'browser-unavailable', message: String(error?.message ?? error) };
    }

    loginRun.session = session;
    loginRun.campus = campus;
    loginRun.startedAt = Date.now();
    loginRun.events = [];
    loginRun.lastProbe = null;
    loginRun.lastVerify = null;
    loginRun.lastEnter = null;
    loginRun.done = false;
    loginRun.result = null;
    loginRun.cancelled = false;
    loginRun.loop = loginLoop();

    return { ok: true, campus, startedAt: loginRun.startedAt, loginUrl: LOGIN_URLS[campus] ?? LOGIN_URLS.benbu };
  }

  /** 看当前进度。 */
  async function loginProgress() {
    const session = loginRun.session;
    const tabs = session === null ? [] : await session.tabs().catch(() => []);
    return {
      active: session !== null && !loginRun.done,
      campus: loginRun.campus,
      startedAt: loginRun.startedAt,
      elapsedMs: loginRun.startedAt === 0 ? 0 : Date.now() - loginRun.startedAt,
      done: loginRun.done,
      cancelled: loginRun.cancelled,
      probe: loginRun.lastProbe,
      verify: loginRun.lastVerify,
      enter: loginRun.lastEnter,
      events: loginRun.events.slice(-20),
      tabs: tabs.map((row) => ({ url: row.url, title: row.title })),
      result: loginRun.result,
      /** 有值说明「读到了、等确认」——页面据此弹清单。 */
      hasPreview: loginRun.pending !== null,
    };
  }

  /**
   * 手动推一次：卡在门户就进教务，已在教务就重试抓数据。
   * 给「用户看着页面觉得该动了」这种情况用。
   */
  async function nudgeLogin() {
    const session = loginRun.session;
    if (session === null) return { ok: false, reason: 'no-session', message: '没有正在进行的登录。' };
    if (loginRun.done) return { ok: false, reason: 'done', message: '这次登录已经结束了。' };

    const probe = await probeLoggedIn(session).catch(() => null);
    if (probe === null) return { ok: false, reason: 'probe-failed' };

    /**
     * 手动推进的兜底顺序，覆盖所有可能停住的位置：
     *
     * 1. 停在统一身份认证（stage 1）→ 真的没法替用户做，如实说明；
     * 2. 停在网关（stage 2）→ 替他进教务；
     * 3. **stage 3 / 其余情况一律「读取课表信息」** —— 这是关键。
     *
     * stage 3 是「教务登录中」（URL 带 logincas 但没有 ticket）。此时会话
     * 往往已经可用，只是页面还停在中间跳转页。所以这一档的动作不是
     * 「再等」，而是**直接去读课表**：读得到就说明登录成功，读不到再等。
     */
    if (probe.stage === 1 && !probe.ok) {
      return {
        ok: false,
        action: 'none',
        message: '现在停在统一身份认证页，需要你在浏览器里输入账号密码完成登录。',
        probe,
      };
    }

    if (probe.stage === 2) {
      const entered = await enterRegistrar(session).catch((error) => ({
        ok: false, detail: String(error?.message ?? error),
      }));
      loginRun.lastEnter = entered;
      if (entered.ok && entered.cookies !== undefined) {
        loginRun.done = true;
        loginRun.result = { ok: true, fetched: null, cookies: entered.cookies };
        return { ok: true, action: 'enter-registrar', ...entered, probe };
      }
    }

    // 兜底（含 stage 3）：动作是「读取课表信息」。
    const cookies = await session.cookies().catch(() => []);
    const fetched = await fetchRegistrar({
      cookies, campus: loginRun.campus, term: await termForCampus(loginRun.campus),
    }).catch((error) => ({ ok: false, reason: 'fetch-failed', message: String(error?.message ?? error) }));
    loginRun.lastVerify = fetched;

    if (fetched.ok && (fetched.courses?.length ?? 0) > 0) {
      // 成功：存会话并标记完成，外层轮询会看到 done。
      await saveSession(loginRun.campus, cookies);
      loginRun.done = true;
      loginRun.result = { ok: true, fetched, cookies };
      return { ok: true, action: 'read-timetable', fetched, probe };
    }

    return {
      ok: false,
      action: 'read-timetable',
      message: fetched.message ?? `读取课表失败：${fetched.reason ?? '未知原因'}`,
      fetched,
      probe,
    };
  }

  /** 关掉浏览器、结束会话。 */
  async function cancelLogin() {
    const session = loginRun.session;
    loginRun.cancelled = true;
    loginRun.session = null;
    if (session !== null) await session.close().catch(() => { });
    loginRun.done = true;
    return { ok: true };
  }

  /**
   * 把「待确认」的读取结果整理成可展示的清单。
   *
   * 只回展示需要的东西，不回原始 HTML / 全部 Cookie。
   * 课程按「理论课 / 实验课」分开列 —— 用户要能一眼看出实验课有没有读到。
   *
   * @param {object} fetched `fetchRegistrar` 的返回
   * @returns {object}
   */
  function summarizePreview(fetched) {
    const courses = fetched.courses ?? [];
    const theory = courses.filter((c) => c.source !== 'sjjx' && c.source !== 'eelab');
    const labs = courses.filter((c) => c.source === 'sjjx' || c.source === 'eelab');

    const brief = (c) => ({
      name: c.name,
      teacher: c.teacher ?? '',
      classroom: c.classroom ?? '',
      dayOfWeek: c.dayOfWeek,
      beginSection: c.beginSection,
      sectionCount: c.sectionCount ?? 1,
      weeks: Array.isArray(c.weeks) ? c.weeks : [],
      startTime: c.startTime ?? '',
      endTime: c.endTime ?? '',
      source: c.source ?? 'jwts',
      /** 实验课归属：physics / optoelectronics / practice3d；理论课为空。 */
      experimentKind: c.experimentKind ?? '',
      note: c.note ?? '',
    });

    /**
     * 实验课按课程拆开列。
     *
     * sjjx 一张表里混了三门课，混着列会让人以为「物理实验有 25 门」。
     * 拆成三组后用户一眼能看出 18 / 2 / 5 的构成。
     */
    const kindOf = (c) => c.experimentKind
      ?? (String(c.classroom ?? '').includes('土木') ? 'practice3d'
        : (/^光电/.test(String(c.name ?? '')) || c.source === 'eelab' ? 'optoelectronics' : 'physics'));

    const labGroups = [
      { key: 'physics', rows: labs.filter((c) => kindOf(c) === 'physics') },
      { key: 'optoelectronics', rows: labs.filter((c) => kindOf(c) === 'optoelectronics') },
      { key: 'practice3d', rows: labs.filter((c) => kindOf(c) === 'practice3d') },
    ].filter((group) => group.rows.length > 0);

    return {
      campus: fetched.campus ?? 'benbu',
      campusLabel: fetched.campusLabel ?? campusLabel(fetched.campus ?? 'benbu'),
      term: fetched.term ?? '',
      termLabel: (fetched.terms ?? []).find((row) => row.code === fetched.term)?.label ?? '',
      theory: theory.map(brief),
      labs: labs.map(brief),
      /** 实验课分组，供确认弹窗按课程分节显示。 */
      labGroups: labGroups.map((group) => ({ key: group.key, rows: group.rows.map(brief) })),
      exams: (fetched.exams ?? []).map((e) => ({
        name: e.name,
        type: e.type ?? '',
        date: e.date ?? '',
        start: e.start ?? '',
        end: e.end ?? '',
        room: e.room ?? '',
        seat: e.seat ?? '',
      })),
      scores: (fetched.scores ?? []).map((s) => ({
        name: s.name,
        score: s.score ?? '',
        credit: s.credit ?? '',
        inGpa: s.inGpa !== false,
        term: s.term ?? '',
        termLabel: s.termLabel ?? s.term ?? '',
        /** 期中 / 期末分项；没有就是空，界面显示「—」。 */
        midterm: s.midterm ?? '',
        final: s.final ?? '',
        components: Array.isArray(s.components) ? s.components : [],
        nature: s.nature ?? '',
        category: s.category ?? '',
      })),
      /** 官方学分绩汇总（全部学期 + 逐学期），确认弹窗里要展示。 */
      scoreSummary: fetched.scoreSummary ?? null,
      counts: {
        theory: theory.length,
        labs: labs.length,
        exams: (fetched.exams ?? []).length,
        scores: (fetched.scores ?? []).length,
        /** 实验课分类计数：18 物理 + 2 光电 + 5 3D 实践。 */
        labPhysics: labGroups.find((g) => g.key === 'physics')?.rows.length ?? 0,
        labOptoelectronics: labGroups.find((g) => g.key === 'optoelectronics')?.rows.length ?? 0,
        labPractice3d: labGroups.find((g) => g.key === 'practice3d')?.rows.length ?? 0,
      },
      warnings: fetched.warnings ?? [],
    };
  }

  /** 取「待确认」的读取结果。 */
  async function previewImport() {
    if (loginRun.pending === null) {
      return { ok: false, reason: 'no-preview', message: '还没有可确认的读取结果。' };
    }
    return {
      ok: true,
      at: loginRun.pending.at,
      campus: loginRun.pending.campus,
      preview: summarizePreview(loginRun.pending.fetched),
    };
  }

  /**
   * 用户点了「确认导入」→ 这时才真正写库。
   *
   * 写之前先存快照（与原来的导入一致），写之后清掉待确认状态。
   */
  async function confirmImport() {
    if (loginRun.pending === null) {
      return { ok: false, reason: 'no-preview', message: '还没有可确认的读取结果。' };
    }
    const { fetched, campus } = loginRun.pending;
    const backup = await backupBefore('jwts', `联网教务 · ${campus}`);

    let summary = { added: 0, updated: 0, kept: 0 };
    await store.update((draft) => {
      summary = mergeImport(draft, {
        courses: fetched.courses,
        exams: fetched.exams,
        scores: fetched.scores,
        scoreSummary: fetched.scoreSummary,
        term: {
          ...draft.term,
          campus,
          code: fetched.term || draft.term.code,
          label: (fetched.terms ?? []).find((row) => row.code === fetched.term)?.label ?? draft.term.label,
        },
        imported: {
          courses: fetched.courses.length,
          exams: fetched.exams.length,
          scores: fetched.scores.length,
        },
      });
    });

    const preview = summarizePreview(fetched);
    loginRun.pending = null;

    return {
      ok: true,
      reason: 'ok',
      message: `导入成功：课程 ${preview.counts.theory} 门、实验 ${preview.counts.labs} 门、考试 ${preview.counts.exams} 场、成绩 ${preview.counts.scores} 条`,
      campus,
      term: fetched.term,
      ...summary,
      imported: {
        courses: fetched.courses.length,
        exams: fetched.exams.length,
        scores: fetched.scores.length,
        experiments: fetched.experimentCourses ?? preview.counts.labs,
        experimentKinds: fetched.experimentKinds ?? null,
      },
      warnings: fetched.warnings ?? [],
      backup,
    };
  }

  /** 用户放弃这次读取结果 → 丢掉，不写库。 */
  async function discardPreview() {
    loginRun.pending = null;
    return { ok: true };
  }

  /**
   * 从 .ics 文件导入。完全离线，不需要登录。
   * @param {string} path 绝对路径
   */
  async function runIcsImport(path) {
    const target = String(path ?? '').trim();
    if (target === '') throw new Error('没给日历文件路径');
    const text = await readFile(target, 'utf8');
    const state = await store.read();
    const pack = importIcs(text, state.term);
    const backup = await backupBefore('ics', `日历导入 · ${target.split(/[\\/]/).pop()}`);

    let summary = { added: 0, updated: 0, kept: 0 };
    await store.update((draft) => {
      // ICS 走和教务导入同一套合并逻辑：手工课保留，按「课名+星期+起始节」去重。
      summary = mergeImport(draft, {
        courses: pack.courses,
        exams: pack.exams,
        term: pack.term,
        imported: { courses: pack.courses.length, exams: pack.exams.length, scores: 0 },
      });
    });
    return {
      file: target,
      ...summary,
      imported: { courses: pack.courses.length, exams: pack.exams.length, scores: 0 },
      skipped: pack.skipped,
      total: pack.total,
      term: pack.term,
      backup,
    };
  }

  /** 可导入的 .ics 候选。扫插件数据目录、下载、桌面、文档。 */
  async function listIcs() {
    return listIcsCandidates(store.info().dir);
  }

  /**
   * 本地课表文件导入（.xls / .xlsx / .csv / .txt）。
   *
   * 两个入口共用这一条：页面上传（base64）和扫描到的路径。
   * 与日历导入一样：先存快照，再走 `mergeImport` 的同一套合并规则。
   * 课表文件里没有考试/成绩，不碰这两块。
   *
   * @param {{path?: string, name?: string, data?: string}} input
   */
  async function runLocalImport(input = {}) {
    const data = String(input.data ?? '');
    const name = String(input.name ?? '').trim();
    let buffer;
    if (data !== '') {
      buffer = Buffer.from(data, 'base64');
      if (buffer.length === 0) throw new Error('上传的文件是空的。');
    } else {
      const target = String(input.path ?? '').trim();
      if (target === '') throw new Error('没给要导入的文件路径。');
      buffer = await readFile(target);
    }
    const label = name !== '' ? name : (String(input.path ?? '').split(/[\\/]/).pop() || '本地课表');
    const state = await store.read();
    const pack = importTimetableFile(buffer, label, {
      defaultWeeks: state.term?.totalWeeks ?? 20,
      source: 'local',
    });
    if (pack.courses.length === 0) throw new Error('这个文件里没有课程。');

    const backup = await backupBefore('local', `本地课表 · ${label}`);
    let summary = { added: 0, updated: 0, kept: 0 };
    await store.update((draft) => {
      summary = mergeImport(draft, {
        courses: pack.courses,
        exams: [],
        imported: { courses: pack.courses.length, exams: 0, scores: 0 },
      });
    });
    return {
      file: label,
      ...summary,
      imported: { courses: pack.courses.length, exams: 0, scores: 0 },
      skipped: pack.skipped,
      total: pack.total,
      title: pack.title,
      termLabel: pack.termLabel,
      format: pack.format,
      sheet: pack.sheet,
      backup,
    };
  }

  /** 可导入的本地课表文件候选。 */
  async function listLocal() {
    return listLocalCandidates(store.info().dir);
  }

  /** 下载导入模板。表格类读随包带的二进制，文本类现场生成。 */
  async function template(format) {
    const ext = String(format ?? 'xlsx').toLowerCase();
    if (!TEMPLATE_FORMATS.includes(ext)) throw new Error(`没有 .${ext} 模板`);
    return buildTemplate(ext);
  }

  /* ---------------------------------------------------------- 登录与快照 */

  /** 教务登录状态。结果直接显示在今日页的导入状态栏。 */
  async function loginStatus() {
    const state = await store.read();
    /**
     * `detectLogin` 是 async 的 —— **必须 await**。
     *
     * 漏了 await 拿到的是 Promise，`{...promise}` 展开成空对象，
     * 页面就永远看不到登录状态（`/snapshot` 的 login 只剩 hasPreview）。
     * 这类错误在类型检查缺失时特别隐蔽：不报错、不抛异常，
     * 只是所有字段默默消失。
     */
    const detected = await detectLogin(store.info().dir, normalizeCampus(state.term?.campus || 'benbu'));
    /**
     * 顺带告诉页面「有没有等着确认的读取结果」。
     *
     * 页面靠它决定要不要弹确认窗。以前只有 `/login/progress` 带这个字段，
     * 而那个接口只被登录进度面板轮询 —— 一旦面板所在组件卸载（比如导入
     * 对话框关掉、用户切了页签），就没人知道有结果待确认了，
     * 弹窗也就再也不出现，必须切页重新挂载才回来。
     *
     * 放进 `/snapshot` 之后，页面每 90 秒的常规刷新也能把它捞回来。
     */
    return { ...detected, hasPreview: loginRun.pending !== null, lastProbe: lastLoginProbe() };
  }

  /**
   * 联网探测登录状态。比 loginStatus 准，但要真发请求（1-3 秒），
   * 所以只在用户点「刷新状态」或导入前调用。
   *
   * **探测结果要记住**：以前只放在页面的 useState 里，一切页签组件就卸载、
   * 结果丢失，回来又得手动点一次「联网确认」。用户报的就是这个。
   * 现在把最后一次结果连同探测时刻存进内存，`/snapshot` 和 `/login`
   * 都会带上它，页面重新挂载后直接沿用（并在界面上标明是什么时候探的）。
   */
  async function loginStatusLive() {
    const state = await store.read();
    const result = await probeLoginLive({ dataDir: store.info().dir, campus: normalizeCampus(state.term?.campus || 'benbu') });
    loginProbe.last = result;
    loginProbe.at = new Date().toISOString();
    return { ...result, probedAt: loginProbe.at, fromCache: false };
  }

  /**
   * 最近一次联网探测结果（可能没有）。
   * 页面重挂载时用它恢复显示，不必再发一次请求。
   */
  function lastLoginProbe() {
    if (loginProbe.last === null) return null;
    return { ...loginProbe.last, probedAt: loginProbe.at, fromCache: true };
  }

  /** 快照列表。 */
  async function listSnapshots() {
    return snapshots.list();
  }

  /**
   * 回退到某份快照。不带名字就回退到最近一份。
   *
   * 只贴回 term / courses / exams / scores / scoreSummary ——
   * 用户导入之后新写的计划与目标不该被连坐抹掉。
   * @param {string} [name]
   */
  async function restoreSnapshot(name) {
    const rows = await snapshots.list();
    if (rows.length === 0) throw new Error('还没有可回退的快照。导入一次之后才会有。');
    const target = name === undefined || name === '' ? rows[0] : rows.find((row) => row.name === name);
    if (target === undefined) throw new Error(`找不到快照 ${name}`);
    const raw = await snapshots.read(target.name);
    // 回退本身也要留一份快照：回退错了还能再退回来。
    await backupBefore('restore', `回退前 · ${target.label || target.at}`);
    const data = raw.data ?? {};
    await store.update((state) => {
      for (const key of ['term', 'courses', 'exams', 'scores', 'scoreSummary']) {
        if (data[key] !== undefined) state[key] = structuredClone(data[key]);
      }
    });
    return {
      restored: target.name,
      at: target.at,
      label: target.label,
      counts: target.counts,
    };
  }

  return {
    snapshot, saveTerm,
    saveCourse, removeCourse,
    saveExam, removeExam,
    saveScore, removeScore,
    saveTimetable, updateTimetable, removeTimetable, setActiveTimetable,
    savePlan, togglePlan, removePlan,
    saveGoal, toggleGoalStatus, removeGoal,
    refreshNews,
    listImports, loginAndImport, importWithSession, logout, runIcsImport, listIcs,
    runLocalImport, listLocal, template,
    emptyRooms,
    roomUsage,
    curriculum: curriculumView, refreshCurriculum,
    progress, creditRequirements, selection,
    advising,
    startLogin, loginProgress, nudgeLogin, cancelLogin,
    previewImport, confirmImport, discardPreview,
    loginStatus, loginStatusLive, lastLoginProbe, listSnapshots, restoreSnapshot,
    /** 供工具使用：直接拿原始 state（工具自己裁剪）。 */
    readState: () => store.read(),
    /** 只读更新检查：页面与工具共用，失败也返回可读结果而不抛错。 */
    checkUpdate: (options = {}) => versionChecker.check(options),
    weekView: async (week) => {
      const state = await store.read();
      const w = clamp(Number(week) || weekOf(state.term, ymd()), 1, state.term.totalWeeks);
      const start = mondayOfWeek(state.term, w);
      const days = Array.from({ length: 7 }, (_, i) => {
        const day = addDay(start, i);
        return {
          day,
          weekday: i + 1,
          courses: coursesOn(state, day),
          /** 考试也进周视图：agent 问「这周有什么」时不能只说课。 */
          exams: examsOn(state, day).map(compactExam),
        };
      });
      return { week: w, start, days, term: state.term };
    },
    /** 考试 + 成绩视图。成绩页与工具共用。 */
    examView: async () => {
      const state = await store.read();
      const now = ymd();
      // 与课表页一致：只列当前课表那份考试。
      const rows = activeExams(state).map((exam) => {
        const daysLeft = exam.date === '' ? null : Math.round((new Date(`${exam.date}T00:00:00`).getTime() - new Date(`${now}T00:00:00`).getTime()) / 86400000);
        return {
          ...compactExam(exam),
          daysLeft,
          past: daysLeft !== null && daysLeft < 0,
        };
      });
      return {
        now,
        upcoming: rows.filter((exam) => !exam.past).sort((a, b) => `${a.date}${a.start}`.localeCompare(`${b.date}${b.start}`)),
        past: rows.filter((exam) => exam.past).sort((a, b) => `${b.date}${b.start}`.localeCompare(`${a.date}${a.start}`)),
        undated: rows.filter((exam) => exam.daysLeft === null),
        scores: scoreStats(state),
      };
    },
    /** 目标 + 计划汇总，agent 给建议时用它当底稿。 */
    overview: async () => {
      const state = await store.read();
      return {
        term: state.term,
        today: todayView(state, ymd()),
        goals: goalSummary(state),
        exams: examCountdown(state, ymd()),
        scores: scoreStats(state),
        counts: {
          courses: state.courses.length,
          plans: state.plans.length,
          goals: state.goals.length,
          exams: activeExams(state).length,
          scores: state.scores.length,
          news: (state.news?.items ?? []).length,
        },
      };
    },
    exportJson: async () => JSON.stringify(await store.read(), null, 2),
    /** 导出 .ics：只读，不写状态；timetable 省略时用当前课表。 */
    exportIcs: async (options = {}) => {
      const state = await store.read();
      return {
        text: buildIcs(state, options),
        filename: icsFilename(state, options),
      };
    },
    importJson: async (text) => {
      const parsed = JSON.parse(text);
      const next = normalizeState(parsed);
      await store.replace(next);
      return { courses: next.courses.length, plans: next.plans.length, goals: next.goals.length };
    },
  };
}

function clamp(value, min, max) {
  const n = Number(value);
  if (!Number.isFinite(n)) return min;
  return Math.max(min, Math.min(max, Math.round(n)));
}

function addDay(day, delta) {
  const date = new Date(`${day}T00:00:00`);
  date.setDate(date.getDate() + delta);
  const p = (n) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${p(date.getMonth() + 1)}-${p(date.getDate())}`;
}

/**
 * @param {object} ctx Cordis 上下文
 * @param {{store: object, news: object, actions: object}} deps
 * @returns {() => void} disposer
 */
export function registerRoutes(ctx, deps) {
  const { actions } = deps;

  async function handler(req, res) {
    let url;
    try {
      url = new URL(req.url ?? '/', 'http://local');
    } catch {
      json(res, 400, { error: '坏请求' });
      return;
    }
    const path = url.pathname.slice(API_PREFIX.length) || '/';
    const method = (req.method ?? 'GET').toUpperCase();

    try {
      /* ------------------------------------------------------ 读 */
      /**
       * 只读更新检查。只注册 GET：这里没有、也不该有「执行更新」的写接口。
       * `force=1` 跳过 6 小时缓存，供页面上的「重试 / 刷新」使用。
       */
      if (method === 'GET' && path === '/update-check') {
        json(res, 200, await actions.checkUpdate({ force: url.searchParams.get('force') === '1' }));
        return;
      }
      if (method === 'GET' && path === '/snapshot') {
        json(res, 200, await actions.snapshot(url.searchParams.get('day') ?? ymd()));
        return;
      }
      if (method === 'GET' && path === '/week') {
        json(res, 200, await actions.weekView(url.searchParams.get('week')));
        return;
      }
      if (method === 'GET' && path === '/overview') {
        json(res, 200, await actions.overview());
        return;
      }
      if (method === 'GET' && path === '/exams') {
        json(res, 200, await actions.examView());
        return;
      }
      if (method === 'GET' && path === '/news') {
        json(res, 200, await actions.refreshNews({ force: url.searchParams.get('force') === '1' }));
        return;
      }
      if (method === 'GET' && path === '/imports') {
        json(res, 200, { rows: await actions.listImports() });
        return;
      }
      if (method === 'GET' && path === '/imports/ics') {
        json(res, 200, { rows: await actions.listIcs() });
        return;
      }
      if (method === 'GET' && path === '/imports/local') {
        json(res, 200, { rows: await actions.listLocal() });
        return;
      }
      if (method === 'GET' && path === '/import/template') {
        const format = String(url.searchParams.get('format') ?? 'xlsx').toLowerCase();
        const buffer = await actions.template(format);
        const types = {
          xls: 'application/vnd.ms-excel',
          xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
          csv: 'text/csv; charset=utf-8',
          txt: 'text/plain; charset=utf-8',
        };
        res.writeHead(200, {
          'content-type': types[format] ?? 'application/octet-stream',
          'content-disposition': `attachment; filename="hita-timetable-template.${format}"`,
          'content-length': buffer.length,
          'cache-control': 'no-store',
        });
        res.end(buffer);
        return;
      }
      /**
       * 空闲教室：只读 GET。
       *
       * 参数非法（日期/节次/不认识的校区）回 400 + 可读错误；会话失效、
       * 校区不支持等业务结果回 200 + `ok:false` + `reason`，前端据此分流。
       * `force=1` 绕过本地缓存真实请求一次，仍只读。
       * 不注册 POST/PUT/DELETE 变体。
       */
      if (method === 'GET' && path === '/empty-rooms') {
        const forceParam = String(url.searchParams.get('force') ?? '').toLowerCase();
        const result = await actions.emptyRooms({
          date: url.searchParams.get('date') ?? '',
          beginSection: url.searchParams.get('begin') ?? url.searchParams.get('beginSection') ?? '',
          endSection: url.searchParams.get('end') ?? url.searchParams.get('endSection') ?? '',
          campus: url.searchParams.get('campus') ?? '',
          building: url.searchParams.get('building') ?? '',
          force: forceParam === '1' || forceParam === 'true',
        });
        json(res, result.ok === false && result.reason === 'bad-request' ? 400 : 200, result);
        return;
      }
      /**
       * 教室使用情况：统一的只读 GET。
       *
       * 传 `rooms`（逗号分隔）按教室反查某一天的占用（`mode:"room-usage"`）；
       * 不传 `rooms` 就按 `begin` / `end` 返回该时段的空闲教室（`mode:"free-rooms"`，
       * 可选 `building`）。参数非法（日期/节次/教室写法）回 400 + 可读错误；
       * 会话失效等业务结果回 200 + `ok:false` + `reason`。`force=1` 绕过缓存
       * 真实请求一次，仍只读。不注册 POST/PUT/DELETE 变体。
       */
      if (method === 'GET' && path === '/room-usage') {
        const forceParam = String(url.searchParams.get('force') ?? '').toLowerCase();
        const result = await actions.roomUsage({
          date: url.searchParams.get('date') ?? '',
          rooms: url.searchParams.get('rooms') ?? '',
          beginSection: url.searchParams.get('begin') ?? url.searchParams.get('beginSection') ?? '',
          endSection: url.searchParams.get('end') ?? url.searchParams.get('endSection') ?? '',
          campus: url.searchParams.get('campus') ?? '',
          building: url.searchParams.get('building') ?? '',
          force: forceParam === '1' || forceParam === 'true',
        });
        json(res, result.ok === false && result.reason === 'bad-request' ? 400 : 200, result);
        return;
      }
      /**
       * 培养方案 / 学分进度：只读 GET，读的是上一次成功落盘的结果。
       * 真正联网刷新是 POST /curriculum/refresh，失败保留旧结果。
       */
      if (method === 'GET' && path === '/curriculum') {
        json(res, 200, await actions.curriculum());
        return;
      }
      /**
       * 本部三个只读接口：GET 即实时查询教务，不写 state.json、不写快照、
       * 不触发导入。业务失败（no-cookie / session-expired / need-parameters …）
       * 回 200 + ok:false + reason，只有参数写法确实非法才回 400。
       */
      if (method === 'GET' && path === '/progress') {
        json(res, 200, await actions.progress());
        return;
      }
      if (method === 'GET' && path === '/credit-requirements') {
        const result = await actions.creditRequirements({
          bbh: url.searchParams.get('bbh') ?? url.searchParams.get('pageBbh') ?? '',
          yxdm: url.searchParams.get('yxdm') ?? url.searchParams.get('pageYxdm') ?? '',
          zydm: url.searchParams.get('zydm') ?? url.searchParams.get('pageZydm') ?? '',
        });
        json(res, result.ok === false && result.reason === 'bad-request' ? 400 : 200, result);
        return;
      }
      if (method === 'GET' && path === '/selection') {
        const include = String(url.searchParams.get('include') ?? '').toLowerCase();
        const result = await actions.selection({
          semester: url.searchParams.get('semester') ?? url.searchParams.get('term') ?? '',
          category: url.searchParams.get('category') ?? url.searchParams.get('pageXklb') ?? '',
          keyword: url.searchParams.get('keyword') ?? '',
          include,
          includeAvailable: include !== 'selected',
        });
        json(res, result.ok === false && result.reason === 'bad-request' ? 400 : 200, result);
        return;
      }
      if (method === 'GET' && path === '/login') {
        json(res, 200, await actions.loginStatus());
        return;
      }
      if (method === 'GET' && path === '/login/live') {
        json(res, 200, await actions.loginStatusLive());
        return;
      }
      // 可观测登录的进度：GET 轮询，不写状态。
      if (method === 'GET' && path === '/login/progress') {
        json(res, 200, await actions.loginProgress());
        return;
      }
      // 待确认的读取清单：GET 轮询，不写状态。
      if (method === 'GET' && path === '/import/preview') {
        json(res, 200, await actions.previewImport());
        return;
      }
      if (method === 'GET' && path === '/snapshots') {
        json(res, 200, { rows: await actions.listSnapshots() });
        return;
      }
      /**
       * 导出 .ics：只读 GET。timetable 省略时导出当前课表；
       * include=course,exam 缺省两样都要。文件名只含 ASCII 安全字符。
       */
      if (method === 'GET' && path === '/export.ics') {
        const result = await actions.exportIcs({
          timetableId: url.searchParams.get('timetable') ?? '',
          include: url.searchParams.get('include') ?? '',
        });
        const body = result.text;
        res.writeHead(200, {
          'content-type': 'text/calendar; charset=utf-8',
          'content-disposition': `attachment; filename="${result.filename}"`,
          'cache-control': 'no-store',
          'content-length': Buffer.byteLength(body),
        });
        res.end(body);
        return;
      }
      if (method === 'GET' && path === '/export') {
        const text = await actions.exportJson();
        res.writeHead(200, {
          'content-type': 'application/json; charset=utf-8',
          'content-disposition': 'attachment; filename="hita-state.json"',
        });
        res.end(text);
        return;
      }

      /* ------------------------------------------------------ 写 */
      if (method === 'POST') {
        const body = await readBody(req, path === '/import/file' ? MAX_IMPORT_BODY : MAX_BODY);
        switch (path) {
          case '/term': json(res, 200, { state: await actions.saveTerm(body) }); return;
          case '/course': json(res, 200, { state: await actions.saveCourse(body) }); return;
          case '/course/delete': json(res, 200, { state: await actions.removeCourse(body.id) }); return;
          case '/exam': json(res, 200, { state: await actions.saveExam(body) }); return;
          case '/exam/delete': json(res, 200, { state: await actions.removeExam(body.id) }); return;
          case '/score': json(res, 200, { state: await actions.saveScore(body) }); return;
          case '/score/delete': json(res, 200, { state: await actions.removeScore(body.id) }); return;
          case '/timetable': json(res, 200, { state: await actions.saveTimetable(body) }); return;
          case '/timetable/update': json(res, 200, { state: await actions.updateTimetable(body) }); return;
          case '/timetable/delete': json(res, 200, { state: await actions.removeTimetable(body.id) }); return;
          case '/timetable/active': json(res, 200, { state: await actions.setActiveTimetable(body.id) }); return;
          case '/plan': json(res, 200, { state: await actions.savePlan(body) }); return;
          case '/plan/toggle': json(res, 200, { state: await actions.togglePlan(body.id, body.status) }); return;
          case '/plan/delete': json(res, 200, { state: await actions.removePlan(body.id) }); return;
          case '/goal': json(res, 200, { state: await actions.saveGoal(body) }); return;
        // 目标完成后直接切换状态，不需要整份表单。
        case '/goal/status': json(res, 200, { state: await actions.toggleGoalStatus(body.id, body.status) }); return;
          case '/goal/delete': json(res, 200, { state: await actions.removeGoal(body.id) }); return;
          case '/news/refresh': json(res, 200, await actions.refreshNews({ force: true })); return;
          case '/curriculum/refresh': json(res, 200, await actions.refreshCurriculum()); return;
          case '/import': json(res, 200, await actions.loginAndImport(body)); return;
          // 可观测登录：start 起一个后台会话，status 轮询进度，nudge 手动推，cancel 收尾。
          case '/login/start': json(res, 200, await actions.startLogin(body)); return;
          case '/login/nudge': json(res, 200, await actions.nudgeLogin()); return;
          case '/login/cancel': json(res, 200, await actions.cancelLogin()); return;
          // 读取 → 确认 → 写入：读到的清单先给用户看，点了确认才落库。
          case '/import/confirm': json(res, 200, await actions.confirmImport()); return;
          case '/import/discard': json(res, 200, await actions.discardPreview()); return;
          case '/import/session': json(res, 200, await actions.importWithSession(body)); return;
          case '/logout': json(res, 200, await actions.logout()); return;
          case '/import/ics': json(res, 200, await actions.runIcsImport(body.path)); return;
          case '/import/file': json(res, 200, await actions.runLocalImport(body)); return;
          case '/snapshot/restore': json(res, 200, await actions.restoreSnapshot(body.name)); return;
          case '/import/json': json(res, 200, await actions.importJson(body.text)); return;
          default: break;
        }
      }

      json(res, 404, { error: `没有这个接口：${method} ${path}` });
    } catch (error) {
      json(res, 400, { error: String(error?.message ?? error) });
    }
  }

  return ctx.webServer.register({ kind: 'prefix', path: API_PREFIX, handler });
}

export { weeksText };
