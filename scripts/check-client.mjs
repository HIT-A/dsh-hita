/**
 * 自检：在 Node 里把 client.js 当成浏览器插件跑一遍。
 *
 * 为什么值得写：`node --check` 只验语法。真正会炸的是槽位注册的形状
 * （漏 id、label 传了字符串而不是 thunk）、工厂里 require 了不存在的模块、
 * 以及纯函数算错周次 —— 这三类在浏览器里都表现为「页面一片空白且没有报错」，
 * 靠人点页面要试很久。
 */

import { readFile } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..');

/* ---------------------------------------------------------- 搭一个浏览器环境 */

const registrations = [];
const bundles = [];
let localeDicts = null;
const styles = [];
const effects = [];

globalThis.window = {
  __ModuleLoader__: {
    load(bundle) {
      bundles.push(bundle);
    },
  },
};
globalThis.document = {
  querySelector: () => null,
  createElement: () => ({ dataset: {}, textContent: '', remove() { } }),
  head: { appendChild: (el) => { styles.push(el); } },
  addEventListener: () => { },
  removeEventListener: () => { },
};
globalThis.setInterval = () => 0;
globalThis.clearInterval = () => { };

/**
 * 可变 state 槽位：`null` 时 useState 走一次性求值（绝大多数断言的行为），
 * 指向数组时由 `renderWithState` 驱动真正的「setState → 重渲染」。
 *
 * 必须声明在 React 替身**之前**：useState 的闭包要读它。
 */
const stateScope = { slots: null, cursor: 0 };

/**
 * 极简 React 替身。
 *
 * hooks 必须在 factory 调用之前就在 React 对象上：client.js 在工厂体顶部
 * `const { useState, ... } = React` 一次性解构，晚挂上去就已经是 undefined 了。
 * 这些替身只做一次性求值，不实现重渲染 —— 自检关心的是「构建出的元素树里有
 * 没有那几条内容」，不是交互。
 */
const React = {
  createElement: (type, props, ...children) => ({ type, props, children }),
  Component: class {
    constructor(props) { this.props = props; this.state = {}; }
    setState(next) { this.state = { ...this.state, ...next }; }
  },
  Fragment: Symbol('fragment'),
  /**
   * useState 读外部可变槽位。
   *
   * `stateScope.slots === null` 时（绝大多数断言）走原来的「一次性求值」，
   * 行为与之前完全一致；只有 `renderWithState` 会把它指向真实数组，
   * 从而实现 setState → 重渲染。
   */
  useState: (initial) => {
    const fallback = () => (typeof initial === 'function' ? initial() : initial);
    if (stateScope.slots === null) return [fallback(), () => { }];
    const at = stateScope.cursor++;
    if (stateScope.slots[at] === undefined) stateScope.slots[at] = fallback();
    return [stateScope.slots[at], (next) => {
      stateScope.slots[at] = typeof next === 'function' ? next(stateScope.slots[at]) : next;
    }];
  },
  /**
   * useEffect 立即执行一次回调（丢弃 cleanup）。
   *
   * 真实 React 在挂载后跑它。替身里如果不跑，弹窗就永远停在
   * `data === null` 的「正在读取…」分支，任何断言都测不到真实内容 ——
   * 早期的空实现让「确认弹窗」这一类页面根本没法验证。
   *
   * 回调里通常是 `api(...).then(...)`，是异步的；替身不等待，
   * 所以需要等结果的地方在断言前自己 `await Promise.resolve()`。
   */
  useEffect: (fn) => { try { fn(); } catch { /* 替身里忽略副作用错误 */ } },
  useMemo: (fn) => fn(),
  useCallback: (fn) => fn,
  useRef: (initial) => ({ current: initial }),
};

function requireShim(name) {
  if (name === 'react') return React;
  throw new Error(`client.js 里 require 了不存在的模块：${name}`);
}

/* ---------------------------------------------------------------- 跑一遍 */

const source = await readFile(join(root, 'client.js'), 'utf8');
// 浏览器里插件是一段脚本：直接在函数作用域里执行，拿到 window 上的登记。
const run = new Function('window', 'document', 'setInterval', 'clearInterval', source);
run(globalThis.window, globalThis.document, globalThis.setInterval, globalThis.clearInterval);

assert.equal(bundles.length, 1, '应当只登记一个 bundle');
const bundle = bundles[0];
assert.equal(bundle.id, 'dsh-hita', 'bundle id 必须是 dsh-hita（boot graph 认这个键）');

const factory = bundle.factory;
assert.equal(typeof factory, 'function', 'factory 必须是函数');

const client = factory(requireShim);
assert.deepEqual(client.inject, ['slots', 'locale'], 'inject 必须是 slots + locale');
assert.equal(typeof client.apply, 'function', 'apply 必须是函数');

/* ------------------------------------------------------------ 假 ctx */

const ctx = {
  effect(callback, label) {
    effects.push(label);
    const dispose = callback();
    return typeof dispose === 'function' ? dispose : () => { };
  },
  get(name) {
    if (name === 'layout') return { selectPanel() { } };
    if (name === 'uiWorkspace') return { openSession() { }, startSession() { } };
    return undefined;
  },
  locale: {
    register(ns, dicts) {
      localeDicts = { ns, dicts };
      return () => { };
    },
    /**
     * 真实实现按当前语言从词典取值；替身固定取 zh。
     *
     * 这一点很关键：如果这里只回键名，页面上画出来的就是 `label.officialGpa`
     * 这种字符串，断言「有没有画出总学分绩」就永远测不到真实文案 ——
     * 早期版本正是因此把「键名渲染」当成通过。
     */
    bind() {
      return (key) => localeDicts?.dicts?.zh?.[key] ?? key;
    },
  },
  slots: {
    inject(slot, callback) {
      registrations.push({ slot, result: callback() });
      return () => { };
    },
    register(options, component) {
      return { options, component };
    },
  },
};

client.apply(ctx);

/* ---------------------------------------------------------------- 断言 */

assert.equal(localeDicts.ns, 'hita', 'locale 命名空间应为 hita');
assert.ok(Object.keys(localeDicts.dicts.zh).length > 80, 'zh 词条太少（漏搬了一半）');
assert.ok(Object.keys(localeDicts.dicts.en).length > 80, 'en 词条太少');
const zhKeys = new Set(Object.keys(localeDicts.dicts.zh));
const missing = Object.keys(localeDicts.dicts.en).filter((key) => !zhKeys.has(key));
assert.deepEqual(missing, [], `en 有而 zh 没有的词条：${missing.join(', ')}`);
const enKeys = new Set(Object.keys(localeDicts.dicts.en));
const missingEn = [...zhKeys].filter((key) => !enKeys.has(key));
assert.deepEqual(missingEn, [], `zh 有而 en 没有的词条：${missingEn.join(', ')}`);

assert.equal(registrations.length, 2, '应当注册两个槽位：sidebar.panellist 与 main');
const panel = registrations.find((row) => row.slot === 'sidebar.panellist');
const main = registrations.find((row) => row.slot === 'main');
assert.ok(panel !== undefined, '缺 sidebar.panellist 注册');
assert.ok(main !== undefined, '缺 main 注册');

const panelOptions = panel.result.options;
assert.equal(panelOptions.name, 'sidebar.panellist');
assert.equal(panelOptions.id, 'hita', '面板 id 必须是 hita（与 main 的 key 成对）');
assert.equal(typeof panelOptions.label, 'function', 'label 必须是 thunk，否则切语言不跟随');

const mainOptions = main.result.options;
assert.equal(mainOptions.name, 'main');
assert.equal(mainOptions.key, 'hita', 'main 的 key 必须等于面板 id');

assert.equal(typeof panel.result.component, 'function', '面板图标必须是组件');
assert.equal(typeof main.result.component, 'function', '整页必须是组件');

// 图标能渲染：只验不抛，不看形状。
const icon = panel.result.component({ active: true, size: 16 });
assert.ok(icon !== null && icon !== undefined, '图标渲染出空值');

/* ------------------------------------------------- 纯函数的真账（周次压缩） */

const { parseWeeks, compactWeeks, sectionOfClock, examSpanOf } = client.__test;
assert.deepEqual(parseWeeks('1-3'), [1, 2, 3], 'parseWeeks 区间');
assert.deepEqual(parseWeeks('1-3,7'), [1, 2, 3, 7], 'parseWeeks 逗号');
assert.deepEqual(parseWeeks('1-6单'), [1, 3, 5], 'parseWeeks 单周');
assert.deepEqual(parseWeeks('2-6双'), [2, 4, 6], 'parseWeeks 双周');
assert.deepEqual(parseWeeks(''), [], 'parseWeeks 空串');
assert.equal(compactWeeks([1, 2, 3, 7]), '1-3,7', 'compactWeeks 压缩');
assert.equal(compactWeeks([1, 2, 3, 4]), '1-4', 'compactWeeks 连续');
assert.equal(compactWeeks([]), '', 'compactWeeks 空');

/* ------------------------------------------- 节次落点必须与服务端逐字一致 */

// 这几个用例在 scripts/check-host.mjs 里对 lib/schedule.js 也有同名断言。
// 两份实现漂移时，编辑器提示（客户端）和网格位置（服务端）就会说两种话，
// 而这种错在页面上极难看出来 —— 所以两边用同一批用例钉住。
assert.equal(sectionOfClock('10:00'), 3, '10:00 → 第 3 节');
assert.equal(sectionOfClock('08:00'), 1, '08:00 → 第 1 节');
assert.equal(sectionOfClock('09:50'), 2, '课间空隙归前一节');
assert.equal(sectionOfClock(''), 0, '空时刻 → 0');
assert.deepEqual(examSpanOf('10:00', '11:30'), { beginSection: 3, sectionCount: 2 }, '10:00-11:30 → 第 3-4 节');
assert.deepEqual(examSpanOf('10:00', '12:00'), { beginSection: 3, sectionCount: 2 }, '10:00-12:00 也应是 2 节');
assert.deepEqual(examSpanOf('08:00', '09:45'), { beginSection: 1, sectionCount: 2 }, '正好卡边界不算多一节');
assert.deepEqual(examSpanOf('15:45', '17:45'), { beginSection: 7, sectionCount: 2 }, '15:45-17:45 → 第 7-8 节（17:45 落在第 8 节之后的空隙）');
assert.deepEqual(examSpanOf('13:30', '15:00'), { beginSection: 5, sectionCount: 2 }, '13:30-15:00 → 第 5-6 节');

/* ------------------------------------------------- 页面组件能建出元素树 */

const snapshot = {
  state: {
    term: { code: '2026-20271', label: '2026 秋', startDate: '2026-08-31', totalWeeks: 20, campus: 'benbu' },
    courses: [{
      id: 'c1', name: '等离子体物理', teacher: '王莹', classroom: '正心603',
      dayOfWeek: 1, beginSection: 1, sectionCount: 2, startTime: '08:00', endTime: '09:45',
      weeks: [1, 2, 3, 4, 5], color: '#2f7d6f', note: '', source: 'jwts',
      /** 课程属于「2026秋季」—— 有它才能测出「切课表后考试不串显」。 */
      timetableId: 'tt_main',
    }],
    exams: [{
      id: 'e1', name: '加速器物理导论', type: '期末', date: '2026-11-27',
      start: '10:00', end: '11:30', time: '2026年11月27日(第13周 星期五)10:00-11:30',
      room: '一校区-正心楼-正心217', seat: '', beginSection: 3, sectionCount: 2,
      /** 同理：考试也跟着「2026秋季」。 */
      timetableId: 'tt_main',
    }],
    scores: [{
      id: 's1', name: '等离子体物理', score: '92', credit: '3', term: '2026-20271',
      termLabel: '2026 秋季', inGpa: true, source: 'jwts',
    }],
    scoreSummary: { weightedAverage: '', rank: '', total: '', scope: '', source: '', message: '', updatedAt: '' },
    plans: [{
      id: 'p1', title: '复习第 5 章', detail: '', scope: 'daily', date: '2026-11-27', weekday: 0,
      start: '20:00', end: '21:00', kind: 'review', status: 'todo', courseId: '', goalId: '', priority: 1,
    }],
    goals: [],
    news: { fetchedAt: '', items: [], groups: [], error: '' },
    settings: { newsRefreshMinutes: 30, todayLimit: 12 },
    /** 课表：默认落在「2026秋季」，切课表的测试会改成自定义那份。 */
    activeTimetableId: 'tt_main',
    timetables: [{ id: 'tt_main', name: '2026秋季', createdAt: '', updatedAt: '' }],
  },
  today: {
    now: '2026-11-27', clock: '10:00', week: 13, weekday: 5, weekdayLabel: '周五',
    weekStart: '2026-11-23',
    term: { code: '2026-20271', label: '2026 秋', startDate: '2026-08-31', totalWeeks: 20 },
    courses: [], remaining: [], next: null, plans: [],
    exams: [{
      id: 'e1', name: '加速器物理导论', type: '期末', date: '2026-11-27',
      start: '10:00', end: '11:30', time: '2026年11月27日 10:00-11:30',
      room: '一校区-正心楼-正心217', seat: '', beginSection: 3, sectionCount: 2,
    }],
    weekDays: [{
      label: '周五', day: '2026-11-27', date: 27, isToday: true, courses: [],
      exams: [{ id: 'e1', name: '加速器物理导论', type: '期末', start: '10:00', end: '11:30', room: '正心217' }],
    }],
    goalProgress: { active: 0, done: 0, progress: 100, goals: [] },
    examCountdown: [],
    scoreStats: {
      count: 3, counted: 3, estimated: 1, failed: 0,
      weightedAverage: 88.5, credits: 9,
      buckets: { 优秀: 1, 良好: 2, 中等: 0, 及格: 0, 不及格: 0 },
      groups: [{
        term: '2026秋季', label: '2026秋季', credits: 9, average: 88.5, scorable: 3,
        official: { code: '2026-20271', label: '2026秋季', weightedAverage: '74.5', rank: '4/5', rankPosition: '4', rankTotal: '5', gpaAll: '2.3' },
        rows: [
          {
            id: 's1', name: '等离子体物理', score: '92', credit: '3', scoreValue: 92, estimated: false, inGpa: true,
            termLabel: '2026秋季', term: '2026秋季', midterm: '19', final: '52',
            components: [
              { name: '平时作业', weight: '10.0', score: '10', weighted: '10.0' },
              { name: '期中考试', weight: '20.0', score: '19', weighted: '19.0' },
              { name: '期末考试', weight: '70.0', score: '52', weighted: '45.5' },
            ],
          },
          {
            id: 's2', name: '量子力学', score: '优秀', credit: '3', scoreValue: 95, estimated: true, inGpa: true,
            termLabel: '2026秋季', term: '2026秋季', midterm: '', final: '', components: [],
          },
          {
            id: 's3', name: '机器人视觉', score: '78', credit: '3', scoreValue: 78, estimated: false, inGpa: false,
            termLabel: '2026秋季', term: '2026秋季', midterm: '', final: '', components: [],
          },
        ],
      }, {
        term: '2024秋季', label: '2024秋季', credits: 5, average: 61, scorable: 1,
        official: { code: '2024-20251', label: '2024秋季', weightedAverage: '62.306', rank: '4/5', rankPosition: '4', rankTotal: '5', gpaAll: '2.6159' },
        rows: [
          {
            id: 's4', name: '数学分析（1）', score: '61', credit: '5', scoreValue: 61, estimated: false, inGpa: true,
            termLabel: '2024秋季', term: '2024秋季', midterm: '', final: '', components: [],
          },
        ],
      }],
      official: {
        weightedAverage: '71.738', rank: '4/5', rankPosition: '4', rankTotal: '5',
        average: '80.383', weightedMean: '77.668', gpaAll: '2.7289', gpaExam: '2.36',
        examCredit: '4483.6', examCreditTotal: '62.5', failedCredit: '0', termCount: '7',
        terms: [
          { code: '2024-20251', label: '2024秋季', weightedAverage: '62.306', rank: '4/5', rankPosition: '4', rankTotal: '5', gpaAll: '2.6159' },
          { code: '2026-20271', label: '2026秋季', weightedAverage: '74.5', rank: '4/5', rankPosition: '4', rankTotal: '5', gpaAll: '2.3' },
        ],
      },
      officialTermCount: 2,
    },
  },
  info: { dir: 'C:/x', file: 'C:/x/state.json', rule: 'env:DSH_PROFILE' },
};

// 直接调页面组件（不挂载）：只要它不在构建阶段抛错就算过。
// hooks 已经在一开始挂到 React 对象上（见文件开头），这里不再改写。
const hooks = [];

const page = main.result.component({ useSessions: undefined, useWorkspaces: undefined });
assert.ok(page !== null && page !== undefined, '整页组件返回空值');

/* ------------------------------------------- 第二版：考试与成绩必须画得出来 */

// 页面把每个页签都渲一遍。tab 是 useState，替身里回落到初值 'today'，
// 所以要验证其余页签存在，直接调 __test 里暴露出来的组件。
const pages = client.__test.pages ?? {};
for (const name of ['TodayPage', 'WeekPage', 'ExamsPage', 'PlansPage', 'NewsPage']) {
  assert.equal(typeof pages[name], 'function', `__test.pages 缺少 ${name}`);
  const tree = pages[name]({
    snapshot, onEdit: () => { }, busy: false, onRefresh: () => { },
  });
  assert.ok(tree !== null && tree !== undefined, `${name} 返回空值`);
}

// 考试页必须真的把考试与成绩写进树里 —— 只验「不抛错」会让「整页空白」也算过。
/**
 * 把元素树摊平成文本。
 *
 * 关键一点：`h(ExamRow, {...})` 得到的是 `{ type: ExamRow, children: [] }`，
 * 真正的文本在组件被调用之后才出现。真实 React 会替我们调，替身不会 ——
 * 所以这里遇到函数型 type 就把它当成无状态组件调一遍。
 */
const flat = (node, out = [], depth = 0) => {
  if (depth > 40 || node === null || node === undefined || node === false) return out;
  if (Array.isArray(node)) { for (const item of node) flat(item, out, depth + 1); return out; }
  if (typeof node === 'string' || typeof node === 'number') { out.push(String(node)); return out; }
  if (typeof node !== 'object') return out;
  const { type, props, children } = node;
  if (typeof type === 'function') {
    flat(type({ ...props, children }), out, depth + 1);
    return out;
  }
  if (children) flat(children, out, depth + 1);
  if (props) {
    if (props.children) flat(props.children, out, depth + 1);
    if (props.title) flat(props.title, out, depth + 1);
    if (typeof props.sub === 'string') out.push(props.sub);
    if (typeof props.label === 'string') out.push(props.label);
  }
  return out;
};
const examText = flat(pages.ExamsPage({
  snapshot, onEdit: () => { }, busy: false, onRefresh: () => { },
})).join(' ');
assert.ok(examText.includes('加速器物理导论'), '考试页没画出考试科目');
assert.ok(examText.includes('等离子体物理'), '考试页没画出成绩行');

/**
 * 切课表后，课表页与考试页都不该再显示别的课表的考试。
 *
 * 这是用户实际报的缺陷，而且在后端修好之后**界面上依然复现** ——
 * 因为课表页 / 考试页不走 `/week` `/exams` 接口，而是拿 `snapshot.state`
 * 在浏览器里自己算。后端 `activeExams` 改得再对，页面不用也没用。
 *
 * 所以必须在页面这一层钉住：把 activeTimetableId 切成一份没有考试的自定义
 * 课表，两页渲染出来的文本里都不该出现导入课表的考科目名。
 */
{
  const withCustom = {
    ...snapshot,
    state: {
      ...snapshot.state,
      activeTimetableId: 'tt_custom_test',
      timetables: [
        ...(snapshot.state.timetables ?? []),
        { id: 'tt_custom_test', name: '自定义课表-测试' },
      ],
    },
  };

  const weekText = flat(pages.WeekPage({
    snapshot: withCustom, onEdit: () => { }, busy: false, onRefresh: () => { },
  })).join(' ');

  const examPageText = flat(pages.ExamsPage({
    snapshot: withCustom, onEdit: () => { }, busy: false, onRefresh: () => { },
  })).join(' ');

  /**
   * 只检查「仅出现在考试里」的科目名。
   *
   * 注意别用 `等离子体物理` —— 它在测试快照里同时是成绩行，考试页的成绩表
   * 本来就会画出它，拿它断言必然误报。
   */
  const importedNames = ['加速器物理导论'];
  for (const name of importedNames) {
    assert.ok(!weekText.includes(name), `切到自定义课表后，课表页仍显示导入课表的考试「${name}」`);
    assert.ok(!examPageText.includes(name), `切到自定义课表后，考试页仍显示导入课表的考试「${name}」`);
  }
  // 反向确认：切回去必须还能看见 —— 否则「过滤太狠」也会被当成通过。
  const backText = flat(pages.WeekPage({
    snapshot, onEdit: () => { }, busy: false, onRefresh: () => { },
  })).join(' ');
  assert.ok(backText.includes('加速器物理导论'), '切回导入课表后，课表页应重新显示那场考试');
}

/* --------------------------------- 成绩页：总学分绩 / 排名 / 期中期末 / 学期切换 */

/**
 * 成绩页要同时满足用户的三条要求，这里逐条钉住：
 * 1. 总学分绩与排名是**教务原值**（71.738 / 4 of 5），不能是本地算的 88.5；
 * 2. 期中、期末是独立两列，没有分项的课显示「—」而不是 0；
 * 3. 有分项切换的学期条（全部学期 + 两个学期）。
 */
assert.ok(examText.includes('71.738'), '成绩页没画出教务给的总学分绩');
assert.ok(examText.includes('4 of 5') || examText.includes('第 4 / 共 5'), '成绩页没画出专业排名');
assert.ok(!examText.includes('加权学分绩 · 算不了'), '有教务原值时不该显示「算不了」');
assert.ok(examText.includes('2.7289'), '成绩页没画出 GPA(全部)');

// 期中 / 期末两列的表头必须在。
assert.ok(examText.includes('期中'), '成绩表缺少「期中」列');
assert.ok(examText.includes('期末'), '成绩表缺少「期末」列');
// 有分项的课把分数画出来。
assert.ok(examText.includes('19'), '期中成绩 19 没画出来');
assert.ok(examText.includes('52'), '期末成绩 52 没画出来');

// 学期切换条：全部学期 + 两个学期。
assert.ok(examText.includes('全部学期'), '缺少「全部学期」切换项');
assert.ok(examText.includes('2026秋季'), '缺少 2026秋季 切换项');
assert.ok(examText.includes('2024秋季'), '缺少 2024秋季 切换项');

/**
 * 本地加权平均（88.5）必须标成「参考」，不能和教务原值混在一起显示。
 * 之前的实现把本地值当成主数值放在最上面，用户会以为那就是学校的学分绩。
 */
assert.ok(examText.includes('本地加权平均（参考）'), '本地加权平均没有标注为参考值');

/* ------------------------------------- 切到单个学期时看的是该学期的官方汇总 */

/**
 * 学期切换是 useState，替身固定回落到初值（全部学期）。
 * 所以这里直接验证分组里挂上了该学期的官方汇总 —— 界面据此显示，
 * 而不需要真的点一下。
 */
const groups = snapshot.today.scoreStats.groups;
const autumn2024 = groups.find((g) => g.term === '2024秋季');
assert.equal(autumn2024.official?.weightedAverage, '62.306', '逐学期学分绩没挂到分组上');
const autumn2026 = groups.find((g) => g.term === '2026秋季');
assert.equal(autumn2026.official?.weightedAverage, '74.5');

/* ------------------------------------------- 没有分项时不能凭空造一个「0 分」 */

const noPartRow = autumn2026.rows.find((row) => row.name === '量子力学');
assert.deepEqual(noPartRow.components, [], '没有分项的课 components 必须为空');
assert.equal(noPartRow.midterm, '', '没有期中不能填 0');
assert.equal(noPartRow.final, '', '没有期末不能填 0');

/* ----------------------------------------- 课表管理弹窗：改名 / 删除必须画出来 */

/**
 * 这里钉住一个真实踩过的 bug：主组件把 `state`（hook 返回值
 * `{snapshot, error, loading}`）而不是 `snapshot.state` 传给了课表管理弹窗，
 * 于是 `state.timetables` 是 undefined → 列表为空 → 改名和删除按钮全都不渲染。
 * 用户看到的就是「管理课表页面没办法改名和删除」。
 *
 * 两层都要测：
 * 1. 弹窗本身在收到正确数据时能画出按钮；
 * 2. 主组件真的把 `snapshot.state` 传了进去（防止再次传错）。
 */
const TimetableDialog = client.__test.dialogs?.TimetableDialog;
assert.equal(typeof TimetableDialog, 'function', '__test.dialogs 缺少 TimetableDialog');

const dialogState = {
  timetables: [
    { id: 'tt1', name: '2026秋季', kind: 'imported', term: '2026-20271' },
    { id: 'tt2', name: '自定义课表-1', kind: 'custom', term: '' },
  ],
  activeTimetableId: 'tt1',
};
const dialogTree = TimetableDialog({ state: dialogState, onClose: () => { }, onSaved: async () => { } });

const buttonTexts = [];
(function collectButtons(node, depth = 0) {
  if (depth > 40 || node === null || typeof node !== 'object') return;
  if (Array.isArray(node)) { for (const child of node) collectButtons(child, depth + 1); return; }
  if (node.type === 'button') buttonTexts.push(flat(node).join(''));
  collectButtons(node.children, depth + 1);
  collectButtons(node.props?.children, depth + 1);
  // Modal 把 footer 当 prop 传，不挂在 children 上 —— 漏了它就会漏掉「关闭」。
  collectButtons(node.props?.footer, depth + 1);
})(dialogTree);

assert.ok(buttonTexts.includes('改名'), `课表管理弹窗没有「改名」按钮，实际按钮：${JSON.stringify(buttonTexts)}`);
assert.ok(buttonTexts.includes('删除'), `课表管理弹窗没有「删除」按钮，实际按钮：${JSON.stringify(buttonTexts)}`);
assert.ok(buttonTexts.includes('关闭'), `课表管理弹窗的关闭按钮不是中文，实际：${JSON.stringify(buttonTexts)}`);
assert.ok(buttonTexts.includes('设为当前'), '课表管理弹窗没有「设为当前」按钮');

/**
 * 关闭按钮必须是中文「关闭」，不能是词典里没定义的键。
 * `btn.close` 曾经只被引用、没有词条，T() 原样返回 `btn.close`，
 * 用户看到的就是一串英文字符。
 */
assert.ok(!buttonTexts.some((text) => text.includes('btn.')), `按钮文案漏了词条：${JSON.stringify(buttonTexts)}`);
assert.ok(!buttonTexts.some((text) => /clone/i.test(text)), '按钮文案里出现了 clone');

/** 传错 state 时必须暴露出来：`state.timetables` 为 undefined 时列表应给空提示。 */
const wrongTree = TimetableDialog({
  state: { snapshot: {}, error: '', loading: false },
  onClose: () => { }, onSaved: async () => { },
});
const wrongText = flat(wrongTree).join(' ');
assert.ok(!wrongText.includes('改名'), '收到错误 state 时不该画出改名按钮（说明它悄悄成功了，反而更危险）');

/**
 * 主组件必须把 `snapshot.state` 传给课表弹窗。
 *
 * 这一条是源码级断言：只要有人再写成 `state,`（hook 返回值），就立刻失败。
 */
const clientSource = await readFile(join(root, 'client.js'), 'utf8');
const dialogAt = clientSource.indexOf("kind === 'timetables'");
assert.ok(dialogAt >= 0, '找不到课表管理弹窗的调用点');
/** 从调用点往后找第一个 `state:` —— 注释里虽然有 `snapshot.state`，但不会写成 `state:`。 */
const dialogCall = clientSource.slice(dialogAt, dialogAt + 900);
assert.ok(/state:\s*snapshot\.state/.test(dialogCall),
  `课表管理弹窗必须传 snapshot.state，实际是：${dialogCall.slice(0, 700)}`);

/* ------------------------------- 确认弹窗：实验课必须按三门课分开列 */

/**
 * sjjx 一张表里混了三门课：大学物理实验、光电实验、3D 打印实践。
 * 混着列会让人以为「物理实验有 25 门」，实际是 18 + 2 + 5。
 *
 * 这里直接渲染确认弹窗，断言三个分组标题都出现，并且每组数量对得上。
 */
const labels = client.__test.LAB_KIND_LABELS;
assert.equal(labels.physics, '大学物理实验');
assert.equal(labels.optoelectronics, '光电实验');
assert.equal(labels.practice3d, '3D 打印实践');

const PreviewDialog = client.__test.dialogs?.PreviewDialog;
assert.equal(typeof PreviewDialog, 'function', '__test.dialogs 缺少 PreviewDialog');

/** 让 api('/import/preview') 返回一份带三组实验的预览数据。 */
const previewPayload = {
  ok: true,
  at: '2026-11-28T13:00:00.000Z',
  campus: 'benbu',
  preview: {
    campus: 'benbu',
    term: '2026-20271',
    termLabel: '2026秋季',
    theory: [{ name: '等离子体物理', teacher: '张老师', classroom: '正心217', dayOfWeek: 1, beginSection: 1, sectionCount: 2, weeks: [1, 2, 3], source: 'jwts' }],
    labs: [],
    labGroups: [
      { key: 'physics', rows: [{ name: '高温超导实验', teacher: '高波', classroom: '明德楼负一层127-12', dayOfWeek: 6, beginSection: 1, sectionCount: 2, weeks: [8], source: 'sjjx' }] },
      { key: 'optoelectronics', rows: [{ name: '光电信号检测及应用实验', teacher: '靳辰飞', classroom: '明德楼负一层127-10', dayOfWeek: 2, beginSection: 9, sectionCount: 2, weeks: [8], source: 'sjjx' }] },
      { key: 'practice3d', rows: [{ name: '打印实操-1', teacher: '支旭东', classroom: '土木科研楼611', dayOfWeek: 2, beginSection: 9, sectionCount: 2, weeks: [8], source: 'sjjx' }] },
    ],
    exams: [],
    scores: [],
    scoreSummary: null,
    counts: { theory: 1, labs: 3, exams: 0, scores: 0, labPhysics: 18, labOptoelectronics: 2, labPractice3d: 5 },
    warnings: [],
  },
};

globalThis.fetch = async () => ({
  ok: true,
  status: 200,
  text: async () => JSON.stringify(previewPayload),
});

/**
 * 渲染一个带状态的组件。
 *
 * 替身的 `useState` setter 是空的、`useEffect` 只跑一次，所以像确认弹窗
 * 这种「挂载 → 异步取数据 → setState → 重渲染」的流程，单次调用永远只能
 * 看到「正在读取…」。
 *
 * 难点：`client.js` 在工厂体顶部就 `const { useState } = React` 解构了，
 * 之后再改 `React.useState` 对它无效。所以这里不用替换 React，
 * 而是让 React.useState 读一个**外部可变槽位** —— 解构出来的引用不变，
 * 但它内部读的存储换了，重渲染就能拿到上一次 setState 的值。
 */
async function renderWithState(component, props, rounds = 8) {
  stateScope.slots = [];
  let tree = null;
  for (let round = 0; round < rounds; round++) {
    stateScope.cursor = 0;
    tree = component(props);
    // 让 effect 里的 promise 结算，下一轮才能读到新值。
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
  stateScope.slots = null;
  return tree;
}

const previewTree = await renderWithState(PreviewDialog, { onClose: () => { }, onConfirmed: () => { } });
const previewText = flat(previewTree).join(' ');
assert.ok(previewText.includes('大学物理实验'), '确认弹窗没列出「大学物理实验」分组');
assert.ok(previewText.includes('光电实验'), '确认弹窗没列出「光电实验」分组');
assert.ok(previewText.includes('3D 打印实践'), '确认弹窗没列出「3D 打印实践」分组');
assert.ok(previewText.includes('高温超导实验'), '物理实验分组里没有课程');
assert.ok(previewText.includes('光电信号检测及应用实验'), '光电分组里没有课程');
assert.ok(previewText.includes('打印实操-1'), '3D 实践分组里没有课程');
/** 分组数量必须显示出来，用户要能直接看到 1 / 1 / 1，而不是自己数。 */
assert.ok(!previewText.includes('label.'), `确认弹窗漏了词条：${previewText.slice(0, 200)}`);

/* ------------------------- 确认弹窗必须挂在页面顶层，不能随子组件卸载消失 */

/**
 * 这里钉住一个真实 bug：确认弹窗曾经渲染在今日页的 `ImportStatus` 内部，
 * 靠轮询 `hasPreview` 自动弹。导入对话框一关、或用户切页签，那个组件卸载，
 * 弹窗和它的状态一起消失 —— 用户必须切一下页面（重新挂载）才看得到。
 *
 * 两条断言：
 * 1. `ImportStatus` 里不能再渲染 PreviewDialog；
 * 2. 顶层的 `HitaPage` 必须渲染它，并且开关来自 `previewOpen`。
 */
const importStatusAt = clientSource.indexOf('function ImportStatus');
const importDialogAt = clientSource.indexOf('function ImportDialog');
assert.ok(importStatusAt > 0 && importDialogAt > importStatusAt, '找不到 ImportStatus / ImportDialog');
const importStatusBody = clientSource.slice(importStatusAt, importDialogAt);
assert.ok(!importStatusBody.includes('h(PreviewDialog'),
  'ImportStatus 里不该渲染确认弹窗（它会随组件卸载一起消失）');

/** 顶层渲染点：必须在 HitaPage 里，用 previewOpen 控制。 */
const hitaPageAt = clientSource.indexOf('function HitaPage');
assert.ok(hitaPageAt > 0, '找不到 HitaPage');
const hitaPageBody = clientSource.slice(hitaPageAt);
assert.ok(/previewOpen \? h\(PreviewDialog/.test(hitaPageBody),
  'HitaPage 顶层必须用 previewOpen 渲染确认弹窗');

/** 读到数据后必须先通知外层再关闭自己，否则中间有一帧没有弹窗。 */
const quickOkAt = clientSource.indexOf('if (quick !== null && quick.ok === true)');
assert.ok(quickOkAt > 0, '找不到「先试会话」成功分支');
const quickOkBlock = clientSource.slice(quickOkAt, quickOkAt + 700);
const notifyAt = quickOkBlock.indexOf('onPreviewReady?.()');
const closeAt = quickOkBlock.indexOf('onClose()');
assert.ok(notifyAt > 0, '读到数据后必须调用 onPreviewReady');
assert.ok(closeAt === -1 || notifyAt < closeAt,
  '必须「先通知、后关闭」；顺序反了会漏掉弹窗');

/** 服务端 /snapshot 也要带 hasPreview，页面常规刷新才能把它捞回来。 */
const routesSource = await readFile(join(root, 'lib/routes.js'), 'utf8');
assert.ok(/hasPreview: loginRun\.pending !== null/.test(routesSource),
  '/snapshot 的 login 状态必须带 hasPreview');


// 课表页必须把考试画进网格。
const weekText = flat(pages.WeekPage({
  snapshot, onEdit: () => { }, busy: false, onRefresh: () => { },
})).join(' ');
assert.ok(weekText.includes('🎯'), '课表没画出考试格');
assert.ok(weekText.includes('加速器物理导论'), '课表考试格没有科目名');

/* ---------------------------------------- 切换课表后网格内容必须跟着换 */

/**
 * 这里钉住一个真实 bug：`WeekPage` 直接遍历 `state.courses`（全部课表的课），
 * 没有按 `activeTimetableId` 过滤。结果切换课表后下拉框显示「自定义课表-1」，
 * 网格里画的还是原来那份课表的课 —— 用户看到的就是「切了但没变」。
 *
 * 造两份课表，课程名完全不同，切到第二份后网格里只能出现第二份的课。
 */
const twoTables = {
  ...snapshot,
  state: {
    ...snapshot.state,
    timetables: [
      { id: 'tt-a', name: '2026秋季', kind: 'imported', term: '2026-20271' },
      { id: 'tt-b', name: '自定义课表-1', kind: 'custom', term: '' },
    ],
    activeTimetableId: 'tt-a',
    courses: [
      {
        id: 'c-a', timetableId: 'tt-a', name: '课表A的课', teacher: '甲', classroom: 'A101',
        dayOfWeek: 1, beginSection: 1, sectionCount: 2, startTime: '08:00', endTime: '09:45',
        weeks: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16], color: '#2f7d6f', note: '', source: 'jwts',
      },
      {
        id: 'c-b', timetableId: 'tt-b', name: '课表B的课', teacher: '乙', classroom: 'B202',
        dayOfWeek: 2, beginSection: 3, sectionCount: 2, startTime: '10:00', endTime: '11:45',
        weeks: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16], color: '#7d6f2f', note: '', source: 'manual',
      },
    ],
  },
};

const textFor = (activeId) => flat(pages.WeekPage({
  snapshot: { ...twoTables, state: { ...twoTables.state, activeTimetableId: activeId } },
  onEdit: () => { }, busy: false, onRefresh: () => { },
})).join(' ');

const textA = textFor('tt-a');
assert.ok(textA.includes('课表A的课'), '当前课表是 tt-a 时没画出它自己的课');
assert.ok(!textA.includes('课表B的课'), '当前课表是 tt-a 时混进了 tt-b 的课');

const textB = textFor('tt-b');
assert.ok(textB.includes('课表B的课'), '切到 tt-b 后没画出它的课（切换失效）');
assert.ok(!textB.includes('课表A的课'), '切到 tt-b 后仍显示 tt-a 的课（这就是用户报的 bug）');

/**
 * 空课表必须显示为空，不能拿别的课表的课来填。
 *
 * 这里曾经有过一条「该课表没课就退回全部」的兜底，本意是「新建的空课表
 * 显示空白会让人以为数据丢了」。但那个判断是错的：用户主动切到一份课表，
 * 看到的必须是它的真实内容 —— 哪怕是空的。退回全部会让「切到自定义课表-1」
 * 看起来像没切换（下拉框变了、课还是旧的），这正是被报上来的 bug。
 */
const textEmpty = flat(pages.WeekPage({
  snapshot: {
    ...twoTables,
    state: {
      ...twoTables.state,
      activeTimetableId: 'tt-empty',
      timetables: [...twoTables.state.timetables, { id: 'tt-empty', name: '空课表', kind: 'custom', term: '' }],
    },
  },
  onEdit: () => { }, busy: false, onRefresh: () => { },
})).join(' ');
assert.ok(!textEmpty.includes('课表A的课'), '空课表不该显示别的课表的课');
assert.ok(!textEmpty.includes('课表B的课'), '空课表不该显示别的课表的课');

/**
 * 唯一该退回全部的情况：v3 之前的老数据（所有课都没有 timetableId）。
 * 那时课程不属于任何课表，不过滤才是对的，否则页面会全空。
 */
const legacy = {
  ...snapshot,
  state: {
    ...snapshot.state,
    activeTimetableId: 'tt-a',
    courses: [
      {
        ...snapshot.state.courses[0],
        id: 'c-old',
        timetableId: '',
        name: '老数据的课',
        // 周次要覆盖当前显示的那一周（第 13 周），否则会被周次过滤掉，
        // 测到的就不是「课表过滤」而是「周次过滤」了。
        weeks: [13],
      },
    ],
  },
};
const textLegacy = flat(pages.WeekPage({
  snapshot: legacy, onEdit: () => { }, busy: false, onRefresh: () => { },
})).join(' ');
assert.ok(textLegacy.includes('老数据的课'), '没有 timetableId 的老数据不该被过滤掉');

/**
 * 时间轴每行格式必须统一。
 *
 * 之前奇偶行不同（奇数 `1-2 / 08:00-09:45`、偶数 `2 / 08:55`），
 * 看着很乱。现在每行都是「节号 + 完整起止时间」。
 *
 * 这里直接从渲染出的树里捞 `hta-tt-slot` 节点，检查它们的文本形状 ——
 * 只断言「渲染不抛错」的话，格式退化回奇偶行也能通过。
 */
const axisNodes = [];
(function collect(node) {
  if (node === null || node === undefined || typeof node !== 'object') return;
  if (Array.isArray(node)) { for (const child of node) collect(child); return; }
  if (node.props?.className === 'hta-tt-slot') axisNodes.push(node);
  collect(node.children);
  collect(node.props?.children);
})(pages.WeekPage({ snapshot, onEdit: () => { }, busy: false, onRefresh: () => { } }));

assert.equal(axisNodes.length, 12, `时间轴应有 12 行，实际 ${axisNodes.length}`);
for (const node of axisNodes) {
  const row = String(node.props?.style?.gridRow ?? '');
  const texts = (node.children ?? [])
    .map((child) => (child?.children ?? []).map(String).join(''))
    .filter((t) => t !== '');
  assert.equal(texts.length, 2, `第 ${row} 行应有两段文本（节号 + 时间），实际 ${JSON.stringify(texts)}`);
  assert.ok(/^\d{1,2}$/.test(texts[0]), `第 ${row} 行第一段应是节号，实际 ${texts[0]}`);
  assert.ok(/^\d{2}:\d{2}-\d{2}:\d{2}$/.test(texts[1]), `第 ${row} 行第二段应是完整起止时间，实际 ${texts[1]}`);
}

// 今日页的周条与时间轴都要带考试。
const todayText = flat(pages.TodayPage({
  snapshot, onEdit: () => { }, busy: false, onRefresh: () => { },
})).join(' ');
assert.ok(todayText.includes('加速器物理导论'), '今日页没显示今天的考试');
assert.ok(todayText.includes('查空教室'), '今日页没有「查空教室」轻量入口');
assert.ok(todayText.includes('更多功能'), '今日页的入口没说明跳转到更多功能');
assert.ok(!todayText.includes('起始节'),
  '今日页不该再渲染完整查询表单；查询表单只应出现在更多功能 → 空教室查询');

/* ------------------------------------------------ 版本更新横幅与详情 */

/**
 * 更新提示是只读的：有更新才出现、同一版本可忽略、兼容性不足要写清楚，
 * 详情里只能看到说明与安装命令，不能有任何「点一下就装」的入口。
 */
const { UpdateBanner, UpdateDialog, shouldShowUpdate } = client.__test;
assert.equal(typeof UpdateBanner, 'function', '__test 缺少 UpdateBanner');
assert.equal(typeof UpdateDialog, 'function', '__test 缺少 UpdateDialog');
assert.equal(typeof shouldShowUpdate, 'function', '__test 缺少 shouldShowUpdate');

const updateBase = {
  ok: true, current: '1.1.0', latest: '1.1.0', hasUpdate: false, severity: 'none',
  dshCompatible: true, requiredDsh: '^0.2.1-rc.1',
  publishedAt: '2026-12-01T02:00:00.000Z',
  releaseUrl: 'https://github.com/HIT-A/dsh-hita/releases/tag/v1.1.0',
  installHint: 'plugin_manager install_bundle dsh-hita',
  checkedAt: '2026-12-01T02:10:00.000Z', cached: false,
};

// 本地 1.1.0 + registry 1.1.0：没有横幅，也不该被当成「可忽略的更新」。
assert.equal(UpdateBanner({ update: updateBase }), null, '无更新时不应出现横幅');
assert.equal(shouldShowUpdate(updateBase, ''), false);
assert.equal(shouldShowUpdate(null, ''), false);

const updateAvailable = {
  ...updateBase, latest: '1.2.0', hasUpdate: true, severity: 'minor',
  releaseUrl: 'https://github.com/HIT-A/dsh-hita/releases/tag/v1.2.0',
};
assert.equal(shouldShowUpdate(updateAvailable, ''), true);
assert.equal(shouldShowUpdate(updateAvailable, '1.2.0'), false, '忽略同一版本后不再提示');
assert.equal(shouldShowUpdate(updateAvailable, '1.1.0'), true, '出现更新的版本后重新提示');

const bannerText = flat(UpdateBanner({
  update: updateAvailable, busy: false,
  onOpen: () => { }, onDismiss: () => { }, onRetry: () => { },
})).join(' ');
assert.ok(bannerText.includes('有新版本 1.2.0（当前 1.1.0）'), `横幅文案不对：${bannerText}`);
assert.ok(bannerText.includes('查看'), '横幅应有「查看」入口');
assert.ok(bannerText.includes('×'), '横幅应可关闭');

const incompatible = { ...updateAvailable, dshCompatible: false, requiredDsh: '^9.0.0' };
const incompatibleText = flat(UpdateBanner({
  update: incompatible, busy: false,
  onOpen: () => { }, onDismiss: () => { }, onRetry: () => { },
})).join(' ');
assert.ok(incompatibleText.includes('需要 DSH ^9.0.0'), `不兼容时横幅应写明要求：${incompatibleText}`);

const failedText = flat(UpdateBanner({
  update: { ok: false, reason: 'network-error', message: '离线', cached: false },
  busy: false, onOpen: () => { }, onDismiss: () => { }, onRetry: () => { },
})).join(' ');
assert.ok(failedText.includes('更新检查失败，稍后重试'), '失败时应显示可读文案');
assert.ok(failedText.includes('重试'), '失败时应提供重试');

const updateDialogTree = UpdateDialog({
  update: updateAvailable, busy: false,
  onClose: () => { }, onRetry: () => { },
});
const anchors = [];
(function walk(node, depth = 0) {
  if (depth > 40 || node === null || node === undefined || typeof node !== 'object') return;
  if (Array.isArray(node)) { for (const item of node) walk(item, depth + 1); return; }
  if (typeof node.type === 'function') {
    walk(node.type({ ...node.props, children: node.children }), depth + 1);
    return;
  }
  if (node.type === 'a') anchors.push(node.props ?? {});
  walk(node.children, depth + 1);
  walk(node.props?.children, depth + 1);
})(updateDialogTree);
const dialogText = flat(updateDialogTree).join(' ');
assert.ok(dialogText.includes('版本更新'), '详情标题');
assert.ok(dialogText.includes('1.2.0') && dialogText.includes('1.1.0'), '详情应展示当前/最新版本');
assert.ok(dialogText.includes('2026'), '详情应展示发布时间');
assert.ok(dialogText.includes('次版本'), '详情应展示更新幅度');
assert.ok(anchors.some((props) => props.href === updateAvailable.releaseUrl), '详情应带 Release 链接');
assert.ok(dialogText.includes('plugin_manager install_bundle dsh-hita'), '详情应带安装命令');
assert.ok(dialogText.includes('不会自动安装'), '详情应明确不会自动安装');
assert.ok(!dialogText.includes('立即更新') && !dialogText.includes('安装更新'), '详情不应出现安装按钮文案');

// 不兼容：必须写清要求，而且不能给安装命令（避免把不兼容版本当成可装）。
const incompatibleDialogText = flat(UpdateDialog({
  update: incompatible, busy: false,
  onClose: () => { }, onRetry: () => { },
})).join(' ');
assert.ok(incompatibleDialogText.includes('需要 DSH ^9.0.0'), '不兼容详情应写明 DSH 要求');
assert.ok(incompatibleDialogText.includes('请先升级 DSH'), '不兼容详情应提示先升级 DSH');
assert.ok(!incompatibleDialogText.includes('plugin_manager install_bundle dsh-hita'),
  '不兼容详情不该给安装命令');

/* ------------------------------- 今日页版本栏（版本显示 + 主动检查） */

const { VersionCard } = client.__test;
assert.equal(typeof VersionCard, 'function', '__test 缺少 VersionCard');

const versionIdle = flat(VersionCard({
  version: '1.2.0', update: null, busy: false, onCheck: () => { }, onOpen: () => { },
})).join(' ');
assert.ok(versionIdle.includes('当前版本 1.2.0'), `版本栏应显示当前版本：${versionIdle}`);
assert.ok(versionIdle.includes('尚未检查'), '未检查时应说明');
assert.ok(versionIdle.includes('检查更新'), '版本栏应有主动检查按钮');

const versionCurrent = flat(VersionCard({
  version: '1.2.0', update: updateBase, busy: false, onCheck: () => { }, onOpen: () => { },
})).join(' ');
assert.ok(versionCurrent.includes('已是最新版本'), '同版本时版本栏应显示已是最新');

const versionNewer = { ...updateAvailable, latest: '1.3.0' };
const versionAvailable = flat(VersionCard({
  version: '1.2.0', update: versionNewer, busy: false, onCheck: () => { }, onOpen: () => { },
})).join(' ');
assert.ok(versionAvailable.includes('有新版本 1.3.0'), '有更新时版本栏应显示新版本');
assert.ok(versionAvailable.includes('查看'), '有更新时版本栏应能打开详情');

const versionFailed = flat(VersionCard({
  version: '1.2.0',
  update: { ok: false, reason: 'network-error', message: '离线' },
  busy: false, onCheck: () => { }, onOpen: () => { },
})).join(' ');
assert.ok(versionFailed.includes('更新检查失败，稍后重试'), '失败时版本栏应有可读文案');
assert.ok(versionFailed.includes('检查更新'), '失败后仍应能重新检查');

const versionBusy = flat(VersionCard({
  version: '1.2.0', update: null, busy: true, onCheck: () => { }, onOpen: () => { },
})).join(' ');
assert.ok(versionBusy.includes('正在检查…'), '检查中应显示进行中文案');

/* ------------------------------------ 更多功能页：卡片入口与可扩展页面壳 */

/**
 * 需求：顶栏在「今日哈工大」与「智能体」之间多一个「更多功能」；页面是
 * 卡片式入口，第一张卡是空教室查询；加功能只需注册一张卡，不写死在壳里。
 */
const {
  MorePage, EmptyRoomsPage, EmptyRoomsResult, TopBar,
  MORE_FEATURES, emptyRoomsFormError, groupEmptyRooms,
  emptyRoomsSourceOf, emptyRoomsStampOf,
  RoomUsagePage, RoomUsageResult, roomUsageFormError, ROOM_USAGE_MAX_ROOMS,
} = client.__test;
assert.equal(typeof MorePage, 'function', '__test 缺少 MorePage');
assert.equal(typeof EmptyRoomsPage, 'function', '__test 缺少 EmptyRoomsPage');
assert.equal(typeof EmptyRoomsResult, 'function', '__test 缺少 EmptyRoomsResult');
assert.equal(typeof TopBar, 'function', '__test 缺少 TopBar');
assert.ok(Array.isArray(MORE_FEATURES) && MORE_FEATURES.length === 2, '更多功能应注册两张卡片');
assert.equal(MORE_FEATURES[0].id, 'empty-rooms', '第一张卡必须是空教室查询');
assert.equal(MORE_FEATURES[0].component, EmptyRoomsPage, '卡片注册的组件不对');
assert.equal(MORE_FEATURES[1].id, 'room-usage', '第二张卡必须是教室使用状况');
assert.equal(MORE_FEATURES[1].component, RoomUsagePage, '教室使用状况卡片注册的组件不对');

/** 收集树里所有 button，附带它们的可见文本。 */
function buttonsOf(tree) {
  const out = [];
  (function walk(node, depth = 0) {
    if (depth > 40 || node === null || node === undefined || typeof node !== 'object') return;
    if (Array.isArray(node)) { for (const item of node) walk(item, depth + 1); return; }
    if (typeof node.type === 'function') {
      walk(node.type({ ...node.props, children: node.children }), depth + 1);
      return;
    }
    if (node.type === 'button') out.push({ node, text: flat(node).join('') });
    walk(node.children, depth + 1);
    walk(node.props?.children, depth + 1);
    walk(node.props?.footer, depth + 1);
  })(tree, 0);
  return out;
}

/** 收集某个元素类型（input / select），方便断言表单默认值。 */
function nodesOfType(tree, type) {
  const out = [];
  (function walk(node, depth = 0) {
    if (depth > 40 || node === null || node === undefined || typeof node !== 'object') return;
    if (Array.isArray(node)) { for (const item of node) walk(item, depth + 1); return; }
    if (typeof node.type === 'function') {
      walk(node.type({ ...node.props, children: node.children }), depth + 1);
      return;
    }
    if (node.type === type) out.push(node);
    walk(node.children, depth + 1);
    walk(node.props?.children, depth + 1);
  })(tree, 0);
  return out;
}

// 顶栏：七个页签，更多功能在今日哈工大之后、智能体之前。
const topbar = TopBar({ tab: 'more', setTab: () => { }, snapshot, onRefresh: () => { }, busy: false });
const tabTexts = buttonsOf(topbar).map((row) => row.text);
assert.deepEqual(tabTexts,
  ['今日', '课表', '考试', '计划', '今日哈工大', '更多功能', '智能体', '刷新'],
  `顶栏页签不对：${JSON.stringify(tabTexts)}`);

// 卡片列表：标题 + 一句话说明 + 进入；点卡会带功能 id。
const moreText = flat(MorePage({
  snapshot, view: '', onSelect: () => { }, onBack: () => { }, onLogin: () => { },
})).join(' ');
assert.ok(moreText.includes('更多功能'), '更多功能页没有标题');
assert.ok(moreText.includes('空教室查询'), `更多功能页没有空教室查询卡片：${moreText}`);
assert.ok(moreText.includes('按日期、节次和教学楼'), '卡片没有一句话说明');
assert.ok(moreText.includes('教室使用状况'), `更多功能页没有教室使用状况卡片：${moreText}`);
assert.ok(moreText.includes('按教室反查'), '教室使用状况卡片没有一句话说明');
assert.ok(moreText.includes('进入'), '卡片没有进入提示');

let selectedFeature = '';
const featureCard = buttonsOf(MorePage({
  snapshot, view: '', onSelect: (id) => { selectedFeature = id; }, onBack: () => { }, onLogin: () => { },
})).find((row) => row.node.props?.['data-feature'] === 'empty-rooms');
assert.ok(featureCard !== undefined, '找不到空教室卡片按钮');
featureCard.node.props.onClick();
assert.equal(selectedFeature, 'empty-rooms', '点卡片没有进入空教室查询');
const roomFeatureCard = buttonsOf(MorePage({
  snapshot, view: '', onSelect: (id) => { selectedFeature = id; }, onBack: () => { }, onLogin: () => { },
})).find((row) => row.node.props?.['data-feature'] === 'room-usage');
assert.ok(roomFeatureCard !== undefined, '找不到教室使用状况卡片按钮');
roomFeatureCard.node.props.onClick();
assert.equal(selectedFeature, 'room-usage', '点卡片没有进入教室使用状况');

// 今日页的轻量入口必须跳到更多功能，而不是在今日页再写一套查询 UI。
let jumped = 0;
const todayWithJump = pages.TodayPage({
  snapshot, onEdit: () => { }, onOpenMore: () => { jumped += 1; },
});
const shortcut = buttonsOf(todayWithJump).find((row) => row.text.includes('查空教室'));
assert.ok(shortcut !== undefined, '今日页没有「查空教室」按钮');
shortcut.node.props.onClick();
assert.equal(jumped, 1, '今日页的「查空教室」没有接到跳转');

/* ------------------------------ 空教室查询页：表单默认值、来源标注与四种状态 */

const savedFetch = globalThis.fetch;
const buildingProbeResult = {
  ok: false,
  reason: 'unknown-building',
  message: '没有找到教学楼「__hita_building_list__」。',
  buildings: ['正心楼', '诚意楼'],
};
globalThis.fetch = async (url) => {
  const payload = String(url).includes('building=__hita_building_list__')
    ? buildingProbeResult
    : { ok: false, reason: 'no-cookie', message: '还没有教务会话。' };
  return { ok: true, status: 200, text: async () => JSON.stringify(payload) };
};

const emptyPageTree = await renderWithState(EmptyRoomsPage, { snapshot, onLogin: () => { } });
const dateInput = nodesOfType(emptyPageTree, 'input').find((node) => node.props?.type === 'date');
assert.ok(dateInput !== undefined, '空教室页没有日期输入框');
assert.equal(dateInput.props.value, '2026-11-27', '日期没有默认今天');
const selects = nodesOfType(emptyPageTree, 'select');
assert.deepEqual(selects.map((node) => node.props.value), [5, 6, 'benbu', ''],
  `节次 / 校区 / 教学楼默认值不对：${JSON.stringify(selects.map((node) => node.props.value))}`);
const buildingSelect = selects.find((node) => node.props.value === '');
const buildingOptions = nodesOfType(buildingSelect, 'option').map((node) => flat(node).join(''));
assert.equal(buildingOptions[0], '全部教学楼', '教学楼第一个选项应是「全部教学楼」');
assert.ok(buildingOptions.includes('正心楼') && buildingOptions.includes('诚意楼'),
  `教学楼选项没来自真实列表：${JSON.stringify(buildingOptions)}`);

// 当前学期不是本部本科：明确提示不支持，且查询按钮禁用。
const shenzhenSnapshot = {
  ...snapshot,
  state: { ...snapshot.state, term: { ...snapshot.state.term, campus: 'shenzhen' } },
};
const shenzhenTree = await renderWithState(EmptyRoomsPage, { snapshot: shenzhenSnapshot, onLogin: () => { } });
const shenzhenText = flat(shenzhenTree).join(' ');
assert.ok(shenzhenText.includes('只支持本部本科'), `非本部校区没有明确提示不支持：${shenzhenText}`);
const disabledQuery = buttonsOf(shenzhenTree).find((row) => row.text === '查询');
assert.ok(disabledQuery !== undefined && disabledQuery.node.props.disabled === true,
  '非本部校区时查询按钮应禁用');

// 前端参数校验：结束节不能小于起始节；日期必须真实存在。
assert.ok(emptyRoomsFormError({
  date: '2026-11-27', beginSection: 6, endSection: 5, campus: 'benbu',
}).includes('结束节不能小于起始节'), '结束节小于起始节时没有就地提示');
assert.ok(emptyRoomsFormError({
  date: '2026-02-30', beginSection: 5, endSection: 6, campus: 'benbu',
}).includes('有效日期'), '非法日期没有就地提示');
assert.ok(emptyRoomsFormError({
  date: '2026-11-27', beginSection: 5, endSection: 6, campus: 'shenzhen',
}).includes('只支持本部本科'), '非本部校区没有参数级提示');

// 四种状态文案必须各不相同，且都不能拿空列表冒充结果。
const statusTextOf = (result) => flat(EmptyRoomsResult({
  result, onLogin: () => { }, onRetry: () => { },
})).join(' ');

const loginText = statusTextOf({ ok: false, reason: 'no-cookie', message: '还没有教务会话。' });
assert.ok(loginText.includes('先登录教务'), `未登录文案不对：${loginText}`);
assert.ok(loginText.includes('还没有教务会话'), '未登录时没有显示服务端原因');
assert.ok(!loginText.includes('这个时段没有空闲教室'), '未登录不能显示「没有空闲教室」');

const networkText = statusTextOf({ ok: false, reason: 'network-error', message: 'fetch failed' });
assert.ok(networkText.includes('连不上教务，请检查网络或 VPN'), `网络失败文案不对：${networkText}`);
assert.ok(networkText.includes('重试'), '网络失败没有重试入口');
assert.ok(!networkText.includes('这个时段没有空闲教室'), '网络失败不能显示「没有空闲教室」');

const badText = statusTextOf({ ok: false, reason: 'bad-request', message: 'endSection 不能小于 beginSection。' });
assert.ok(badText.includes('查询参数不正确'), `参数非法文案不对：${badText}`);
assert.ok(!badText.includes('这个时段没有空闲教室'), '参数非法不能显示「没有空闲教室」');

const liveResult = {
  ok: true, date: '2026-11-27', beginSection: 5, endSection: 6, timeRange: '13:45-15:30',
  rooms: [
    { name: '正心楼-正心102', building: '正心楼', room: '正心102', capacity: 60 },
    { name: '正心楼-正心103', building: '正心楼', room: '正心103', capacity: null },
    { name: '诚意楼-诚意201', building: '诚意楼', room: '诚意201', capacity: 30 },
  ],
  count: 3, source: 'live', cached: false, stale: false, sessionExpired: false,
  fetchedAt: '2026-11-30T05:12:00.000Z', checkedAt: '2026-11-30T05:12:00.000Z',
  dataFrom: {
    fetchedAt: '2026-11-30T05:12:00.000Z', queryDate: '2026-11-30', campus: 'benbu',
    sessionSavedAt: '2026-11-30T04:50:00.000Z',
  },
};
const liveText = statusTextOf(liveResult);
assert.ok(liveText.includes('13:45-15:30'), '结果区没有 timeRange');
assert.ok(liveText.includes('3 间空闲教室'), '结果区没有条数');
assert.ok(liveText.includes('实时查询 · 抓取于 2026-11-30 05:12'), '实时结果没有来源与抓取时间');
assert.ok(liveText.includes('正心楼') && liveText.includes('诚意楼'), '结果没有按教学楼显示');
assert.ok(liveText.includes('正心103') && liveText.includes('—'), '容量为 null 时应显示「—」');
assert.ok(!liveText.includes('教务会话已过期'), '实时结果不该显示过期横幅');

const emptyResult = { ...liveResult, rooms: [], count: 0 };
const emptyText = statusTextOf(emptyResult);
assert.ok(emptyText.includes('这个时段没有空闲教室'), `没有空教室时文案不对：${emptyText}`);
assert.ok(emptyText.includes('这不是查询失败'), '「没有空教室」要说明不是失败');
assert.ok(!emptyText.includes('查询失败：'), '「没有空教室」不等于查询失败');
assert.ok(emptyText.includes('实时查询 · 抓取于 2026-11-30 05:12'), '空结果也要显示来源');

// 缓存来源、过期横幅与重新登录入口。
const cachedEmptyRooms = {
  ...liveResult,
  source: 'cache', cached: true, stale: true, sessionExpired: true,
  dataFrom: {
    fetchedAt: '2026-11-30T05:12:00.000Z', queryDate: '2026-11-30', campus: 'benbu',
    sessionSavedAt: '2026-11-30T04:50:00.000Z',
  },
  notice: '教务会话已过期，以下结果来自 2026-11-30 05:12 抓取的缓存。',
};
let reloginClicks = 0;
const cachedTree = EmptyRoomsResult({
  result: cachedEmptyRooms,
  onLogin: () => { reloginClicks += 1; },
  onRetry: () => { },
});
const cachedText = flat(cachedTree).join(' ');
assert.ok(cachedText.includes('缓存 · 抓取自 2026-11-30 05:12'), `缓存来源标注不对：${cachedText}`);
assert.ok(cachedText.includes('教务会话已过期 · 数据来自 2026-11-30'), `过期横幅不对：${cachedText}`);
assert.ok(cachedText.includes('2026-11-30 05:12'), '缓存结果没有抓取时间');
const reloginButton = buttonsOf(cachedTree).find((row) => row.text === '重新登录');
assert.ok(reloginButton !== undefined, '过期横幅没有重新登录入口');
reloginButton.node.props.onClick();
assert.equal(reloginClicks, 1, '重新登录按钮没接到现有登录流程');

// 分组与来源口径。
const roomGroups = groupEmptyRooms(cachedEmptyRooms.rooms);
assert.deepEqual(roomGroups.map((group) => group.building), ['正心楼', '诚意楼'], '教学楼分组不对');
assert.equal(roomGroups[0].rooms.length, 2, '正心楼的教室数不对');
assert.equal(emptyRoomsSourceOf({ source: 'cache' }), 'cache');
assert.equal(emptyRoomsSourceOf({ source: 'live' }), 'live');
assert.equal(emptyRoomsSourceOf({ source: 'jwts', cached: false }), 'live', '老接口的 jwts 不是缓存');
assert.equal(emptyRoomsSourceOf({ cached: true }), 'cache', '老接口 cached:true 应按缓存显示');
assert.equal(emptyRoomsStampOf({ dataFrom: { fetchedAt: '2026-11-30T05:12:00.000Z' } }).time,
  '2026-11-30 05:12', '抓取时间格式不对');

/* ------------------------------ 教室使用状况页：表单默认值、三态与缓存横幅 */

assert.equal(typeof RoomUsagePage, 'function', '__test 缺少 RoomUsagePage');
assert.equal(typeof RoomUsageResult, 'function', '__test 缺少 RoomUsageResult');
assert.equal(ROOM_USAGE_MAX_ROOMS, 8, '前端与宿主的最多教室数应一致');

const roomPageTree = await renderWithState(RoomUsagePage, { snapshot, onLogin: () => { } });
const roomDateInput = nodesOfType(roomPageTree, 'input').find((node) => node.props?.type === 'date');
assert.ok(roomDateInput !== undefined, '教室使用状况页没有日期输入框');
assert.equal(roomDateInput.props.value, '2026-11-27', '日期没有默认今天');
const roomInput = nodesOfType(roomPageTree, 'input').find((node) => String(node.props?.placeholder ?? '').includes('正心603'));
assert.ok(roomInput !== undefined, '教室使用状况页没有教室输入框');
assert.equal(roomInput.props.value, '', '教室输入框默认应为空');
const roomSelects = nodesOfType(roomPageTree, 'select');
assert.deepEqual(roomSelects.map((node) => node.props.value), [1, 12, 'benbu'],
  `节次 / 校区默认值不对：${JSON.stringify(roomSelects.map((node) => node.props.value))}`);
const roomPageText = flat(roomPageTree).join(' ');
assert.ok(roomPageText.includes('教室使用状况'), '教室使用状况页没有标题');
assert.ok(roomPageText.includes('两节连排块'), '页面没有说明占用粒度是两节块');
assert.ok(roomPageText.includes('正心楼-正心603'), '页面没有给出教室写法提示');

const roomShenzhenTree = await renderWithState(RoomUsagePage, {
  snapshot: {
    ...snapshot,
    state: { ...snapshot.state, term: { ...snapshot.state.term, campus: 'shenzhen' } },
  },
  onLogin: () => { },
});
const roomShenzhenText = flat(roomShenzhenTree).join(' ');
assert.ok(roomShenzhenText.includes('只支持本部本科'), `非本部校区没有明确提示不支持：${roomShenzhenText}`);
const roomDisabledQuery = buttonsOf(roomShenzhenTree).find((row) => row.text === '查询');
assert.ok(roomDisabledQuery !== undefined && roomDisabledQuery.node.props.disabled === true,
  '非本部校区时教室使用状况查询按钮应禁用');

assert.ok(roomUsageFormError({
  date: '2026-10-12', beginSection: 1, endSection: 12, campus: 'benbu', rooms: '',
}).includes('至少填一间教室'), '空教室列表没有就地提示');
assert.ok(roomUsageFormError({
  date: '2026-10-12', beginSection: 1, endSection: 12, campus: 'benbu',
  rooms: Array.from({ length: ROOM_USAGE_MAX_ROOMS + 1 }, (_, i) => `正心${600 + i}`).join(','),
}).includes('最多查 8'), '超过最多教室数没有就地提示');
assert.ok(roomUsageFormError({
  date: '2026-02-30', beginSection: 1, endSection: 12, campus: 'benbu', rooms: '正心603',
}).includes('有效日期'), '非法日期没有就地提示');
assert.ok(roomUsageFormError({
  date: '2026-10-12', beginSection: 6, endSection: 5, campus: 'benbu', rooms: '正心603',
}).includes('结束节不能小于起始节'), '结束节小于起始节时没有就地提示');
assert.ok(roomUsageFormError({
  date: '2026-10-12', beginSection: 1, endSection: 12, campus: 'shenzhen', rooms: '正心603',
}).includes('只支持本部本科'), '非本部校区没有参数级提示');

const roomStatusTextOf = (result) => flat(RoomUsageResult({
  result, onLogin: () => { }, onRetry: () => { },
})).join(' ');

const roomLoginText = roomStatusTextOf({ ok: false, reason: 'no-cookie', message: '还没有教务会话。' });
assert.ok(roomLoginText.includes('先登录教务才能查教室使用状况'), `未登录文案不对：${roomLoginText}`);
assert.ok(roomLoginText.includes('还没有教务会话'), '未登录时没有显示服务端原因');
assert.ok(!roomLoginText.includes('空闲'), '未登录不能显示空闲结果');

const roomNetworkText = roomStatusTextOf({ ok: false, reason: 'network-error', message: 'fetch failed' });
assert.ok(roomNetworkText.includes('连不上教务，请检查网络或 VPN'), `网络失败文案不对：${roomNetworkText}`);
assert.ok(roomNetworkText.includes('重试'), '网络失败没有重试入口');

const roomBadText = roomStatusTextOf({ ok: false, reason: 'bad-request', message: 'rooms 是必填项。' });
assert.ok(roomBadText.includes('查询参数不正确'), `参数非法文案不对：${roomBadText}`);
const roomUnknownRoomText = roomStatusTextOf({ ok: false, reason: 'unknown-room', message: '「游泳馆二楼泳道」不在教务空教室体系内。' });
assert.ok(roomUnknownRoomText.includes('不在教务空教室体系内'), '教室名问题没有显示服务端原因');
assert.ok(roomUnknownRoomText.includes('重试'), '教室名问题应允许改参数后重试');

const roomLiveResult = {
  ok: true, date: '2026-10-12', weekday: 1, week: 7, campus: 'benbu',
  beginSection: 1, endSection: 12, timeRange: '08:00-22:15',
  rooms: [{
    name: '正心楼-正心603', room: '正心603', building: '正心楼',
    slots: [
      { section: 1, timeRange: '08:00-09:45', status: 'occupied', course: '等离子体物理', teacher: '王莹', weeks: [1, 2, 3, 4, 5, 6, 7, 8, 9], source: 'timetable' },
      { section: 3, timeRange: '10:00-11:45', status: 'free' },
      { section: 5, timeRange: '13:45-15:30', status: 'occupied', source: 'grid-only' },
      { section: 7, timeRange: '15:45-17:30', status: 'unknown' },
    ],
  }],
  count: 1, source: 'live', cached: false, stale: false, sessionExpired: false,
  fetchedAt: '2026-10-12T05:12:00.000Z', checkedAt: '2026-10-12T05:12:00.000Z',
  dataFrom: {
    fetchedAt: '2026-10-12T05:12:00.000Z', queryDate: '2026-10-12', campus: 'benbu',
    sessionSavedAt: '2026-10-12T04:50:00.000Z',
  },
};
const roomLiveText = roomStatusTextOf(roomLiveResult);
assert.ok(roomLiveText.includes('2026-10-12') && roomLiveText.includes('第 7 周'), '结果区没有日期 / 周次');
assert.ok(roomLiveText.includes('1 间教室'), '结果区没有教室数');
assert.ok(roomLiveText.includes('实时查询 · 抓取于 2026-10-12 05:12'), '实时结果没有来源与抓取时间');
assert.ok(roomLiveText.includes('正心楼') && roomLiveText.includes('正心603'), '结果没有显示楼名与教室');
assert.ok(roomLiveText.includes('等离子体物理') && roomLiveText.includes('王莹') && roomLiveText.includes('1-9周'),
  '占用格没有显示课程 / 教师 / 周次');
assert.ok(roomLiveText.includes('教务占用；本地课表里没有对应课程'), 'grid-only 占用没有说明来源');
assert.ok(roomLiveText.includes('未知（教务网格认不出') || roomLiveText.includes('未当成空闲'), 'unknown 状态没有说明原因');
assert.ok(roomLiveText.includes('占用') && roomLiveText.includes('空闲'), '没有同时列出占用与空闲');
assert.ok(!roomLiveText.includes('教务会话已过期'), '实时结果不该显示过期横幅');

const roomCachedResult = {
  ...roomLiveResult,
  source: 'cache', cached: true, stale: true, sessionExpired: true,
  notice: '教务会话已过期，以下结果来自 2026-10-12 05:12 抓取的缓存。',
};
let roomReloginClicks = 0;
const roomCachedTree = RoomUsageResult({
  result: roomCachedResult,
  onLogin: () => { roomReloginClicks += 1; },
  onRetry: () => { },
});
const roomCachedText = flat(roomCachedTree).join(' ');
assert.ok(roomCachedText.includes('缓存 · 抓取自 2026-10-12 05:12'), `缓存来源标注不对：${roomCachedText}`);
assert.ok(roomCachedText.includes('教务会话已过期 · 数据来自 2026-10-12'), `过期横幅不对：${roomCachedText}`);
assert.ok(roomCachedText.includes('教务会话已过期，以下结果来自'), '缓存结果没有 notice');
const roomReloginButton = buttonsOf(roomCachedTree).find((row) => row.text === '重新登录');
assert.ok(roomReloginButton !== undefined, '过期横幅没有重新登录入口');
roomReloginButton.node.props.onClick();
assert.equal(roomReloginClicks, 1, '重新登录按钮没接到现有登录流程');

// 窄屏：教室使用状况表单也纵向排列，教室输入占满整行。
assert.ok(/@media \(max-width: 420px\)[\s\S]*?\.hta-roomusage-form \.hta-roomusage-rooms \{ flex: 1 1 auto;/
  .test(clientSource), '窄屏下教室使用状况表单没有纵向排列');

// 窄屏：表单纵向排列、结果单列，不能横向溢出。
assert.ok(clientSource.includes('@media (max-width: 420px)'), '缺少窄屏（≤420px）媒体查询');
assert.ok(/@media \(max-width: 420px\)[\s\S]*?\.hta-emptyrooms-form \{ flex-direction: column;/
  .test(clientSource), '窄屏下空教室表单没有纵向排列');
assert.ok(/@media \(max-width: 420px\)[\s\S]*?\.hta-emptyrooms-groups \{ grid-template-columns: minmax\(0, 1fr\);/
  .test(clientSource), '窄屏下空教室结果没有单列');

stateScope.slots = null;
globalThis.fetch = savedFetch;
console.log('✔ 更多功能与空教室查询页自检通过');

console.log('✔ client.js 自检通过');
console.log(`  槽位：${registrations.map((row) => row.slot).join(', ')}`);
console.log(`  词条：zh ${zhKeys.size} / en ${enKeys.size}`);
console.log(`  样式：${styles.length} 段`);
console.log(`  effect：${effects.join(' | ')}`);
console.log(`  页签：${Object.keys(pages).join(', ')}`);
