/**
 * dsh-hita · agent 工具
 *
 * 设计原则与 dsh-stock-desk 一致：
 * 1. 每条输出都自带「这是哪一天 / 第几周 / 数据从哪来」，避免模型把上周的课表当今天讲；
 * 2. 拿不到就明确说拿不到，不返回编造的占位值；
 * 3. render 里给的是人能读的完整文本 —— 模型看到的就是这一段。
 *
 * 为什么读写合成一个工具（用 action 参数）而不是拆成 12 个：模型在上下文里
 * 维持的工具目录越小，选错的概率越低；而读取与写入共享同一份参数含义
 * （比如 title / date），拆开后两边迟早写歪。
 */

import { ymd } from './store.js';
import {
  todayView, weekOf, coursesOn, examsOn, weeksText, compactCourse, compactExam,
  dayAgenda, goalSummary, mondayOfWeek, addDays, WEEKDAY_NAMES, PLAN_KINDS, GOAL_HORIZONS,
  planProgress, scoreStats, creditValue, isPlanOverdue,
} from './schedule.js';
import { campusLabel } from './campuses.js';
import { gapsFromCurriculum } from './curriculum.js';

/** 工具产出的统一形状：给模型看的文本块 + 结构化值。 */
const OUT = {
  type: 'object',
  additionalProperties: true,
  properties: {
    text: { type: 'string', description: '给人看的完整文本' },
    data: { type: 'object', description: '结构化值', additionalProperties: true },
  },
};

/** 把结构化值渲染成一个 text 块。 */
function render(args, value) {
  return [{ type: 'text', text: String(value?.text ?? '') }];
}

/**
 * 建工具定义数组。与注册分离是为了能在 DSH 之外直接跑 execute 验输出文本，
 * 不必先起一个 Harness。
 * @param {object} actions createActions 的返回值
 * @param {() => object} readState 读原始 state
 * @returns {Array<object>}
 */
export function buildToolDefs(actions, readState) {
  return [
    /* ------------------------------------------------------------ 总览 */
    {
      name: 'hita_overview',
      description:
        'HITA 校园工作台总览：今天是第几周、今天与本周的课、今天的计划完成度、目标进度、两周内的考试。'
        + '给用户做任何规划或建议前先调用它，拿到真实课表与计划，不要凭印象编。',
      parameters: { type: 'object', additionalProperties: false, properties: {} },
      output: { schema: OUT, render },
      async execute() {
        const state = await readState();
        const view = todayView(state, ymd());
        const lines = [
          `# HITA 总览 · ${view.now}（${view.weekdayLabel}，第 ${view.week} 周）`,
          `学期：${state.term.label || state.term.code || '未设置'} · 第 1 周周一 ${state.term.startDate} · 共 ${state.term.totalWeeks} 周`,
          '',
          `## 今天的课（${view.courses.length} 节）`,
          ...(view.courses.length === 0 ? ['今天没课。'] : view.courses.map(fmtCourse)),
          '',
          `## 今天的计划（${view.plans.filter((p) => p.status === 'done').length}/${view.plans.length} 完成）`,
          ...(view.plans.length === 0 ? ['今天还没排计划。'] : view.plans.map(fmtPlan)),
          ...(view.overduePlans.length === 0 ? [] : [
            '',
            `## 已截止但未完成（${view.overduePlans.length} 条，已从今日清单移出）`,
            ...view.overduePlans.map((plan) => `- ${plan.date} ${plan.title}（逾期 ${Math.max(1, Math.round((new Date(`${view.now}T00:00:00`) - new Date(`${plan.date}T00:00:00`)) / 86400000))} 天）`),
          ]),
          '',
          `## 目标（${view.goalProgress.active} 个进行中，总进度 ${view.goalProgress.progress}%）`,
          ...(view.goalProgress.goals.length === 0 ? ['还没有设定目标。'] : view.goalProgress.goals.map((goal) => (
            `- [${goal.progress}%] ${goal.title}（${GOAL_HORIZONS[goal.horizon] ?? goal.horizon}${goal.due ? ` · 截止 ${goal.due}` : ''}）`
          ))),
          '',
          `## 两周内的考试（${view.examCountdown.length} 场）`,
          ...(view.examCountdown.length === 0 ? ['两周内没有考试。'] : view.examCountdown.map((exam) => (
            `- ${exam.daysLeft === 0 ? '今天' : `${exam.daysLeft} 天后`} ${exam.name} ${exam.type} ${exam.time} ${exam.room}`
          ))),
        ];
        if (view.scoreStats.count > 0) {
          const stats = view.scoreStats;
          lines.push(
            '',
            `## 成绩（${stats.count} 门，已出分 ${stats.counted} 门）`,
            stats.weightedAverage === null
              ? '参与学分绩的课程还没有成绩。'
              : `加权学分绩 ${stats.weightedAverage}（${stats.credits} 学分${stats.estimated > 0 ? `，其中 ${stats.estimated} 门为等级制估算` : ''}）`,
          );
          if (stats.failed > 0) lines.push(`有 ${stats.failed} 门不及格。`);
        }
        return {
          text: lines.join('\n'),
          data: {
            date: view.now,
            week: view.week,
            term: state.term,
            coursesToday: view.courses,
            plansToday: view.plans,
            plansOverdue: view.overduePlans,
            goals: view.goalProgress,
            exams: view.examCountdown,
            scores: view.scoreStats,
          },
        };
      },
    },

    /* ------------------------------------------------------------ 课表 */
    {
      name: 'hita_schedule',
      description:
        '查 HITA 课表。day=某一天的 yyyy-mm-dd，week=某一周（1 起），都不传则给本周。'
        + '返回每天有哪些课（课程名/教师/教室/起止时间/周次）。',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          day: { type: 'string', description: '某一天，yyyy-mm-dd' },
          week: { type: 'number', description: '第几周，1 起；与 day 二选一' },
        },
      },
      output: { schema: OUT, render },
      async execute(args) {
        const state = await readState();
        if (typeof args?.day === 'string' && args.day !== '') {
          const agenda = dayAgenda(state, args.day);
          const lines = [
            `# ${args.day}（${WEEKDAY_NAMES[agenda.weekday - 1]}，第 ${agenda.week} 周）`,
            ...(agenda.courses.length === 0 ? ['没课。'] : agenda.courses.map((course) => fmtCourse(compactCourse(course)))),
          ];
          if (agenda.exams.length > 0) {
            lines.push('', '## 考试', ...agenda.exams.map((exam) => `- ${exam.start}${exam.end ? `-${exam.end}` : ''} ${exam.name} ${exam.type} ${exam.room}`));
          }
          if (agenda.plans.length > 0) {
            lines.push('', '## 计划', ...agenda.plans.map(fmtPlan));
          }
          return { text: lines.join('\n'), data: { day: args.day, ...agenda } };
        }
        const week = Math.max(1, Math.min(state.term.totalWeeks, Number(args?.week) || weekOf(state.term, ymd())));
        const start = mondayOfWeek(state.term, week);
        const days = Array.from({ length: 7 }, (_, i) => (i));
        const lines = [`# 第 ${week} 周（${start} 起）`, ''];
        let total = 0;
        let examTotal = 0;
        for (const i of days) {
          const day = addDays(start, i);
          const courses = coursesOn(state, day);
          const exams = examsOn(state, day);
          total += courses.length;
          examTotal += exams.length;
          lines.push(`## ${WEEKDAY_NAMES[i]} ${day}`);
          if (exams.length > 0) {
            lines.push(...exams.map((exam) => `- 🎯 考试 ${exam.start}${exam.end ? `-${exam.end}` : ''} ${exam.name} ${exam.type} ${exam.room}`));
          }
          if (courses.length === 0 && exams.length === 0) lines.push('没课。');
          else lines.push(...courses.map((course) => fmtCourse(compactCourse(course))));
          lines.push('');
        }
        if (total === 0 && examTotal === 0) {
          lines.push('这一周整周没课也没考试 —— 若用户预期有课，请先让用户在 HITA 页面确认学期起始日与总周数，或先导入教务课表。');
        }
        return {
          text: lines.join('\n'),
          data: { week, start, days: days.map((i) => {
            const day = addDays(start, i);
            return {
              day,
              weekday: i + 1,
              courses: coursesOn(state, day).map(compactCourse),
              exams: examsOn(state, day).map(compactExam),
            };
          }) },
        };
      },
    },

    /* ------------------------------------------------------------ 空闲教室 */
    {
      name: 'hita_empty_rooms',
      description:
        '「教室使用情况查询」的兼容别名：按时段查空闲教室（只读，不会改课表/考试/成绩，也不写状态）。'
        + '统一入口是 hita_room_usage（不传 rooms 就是这个语义）；保留本工具名是为了不破坏已有调用。'
        + '需要已登录的教务会话，目前只支持本部本科（benbu）；其他校区会返回 unsupported-campus。'
        + '参数：date=yyyy-mm-dd，beginSection=1-12，可选 endSection（默认等于 beginSection）、'
        + 'campus（默认当前学期校区）、building（教务里的教学楼全名，如「正心楼」；不传则查全部教学楼）、'
        + 'force（默认 false；true 跳过本地缓存、真实向教务请求一次，仍只读）。'
        + '返回里 source 必有且只会是 live（本次真请求了教务）或 cache（来自内存或落盘缓存）；'
        + 'source=cache 时必带 dataFrom.fetchedAt 与可直接展示的 notice，日期精确到分钟，'
        + 'stale 表示数据可能过期，sessionExpired 表示因会话过期回落到缓存。'
        + '会话过期/断网时若有缓存会先回应缓存并在 notice 说明原因；没有任何缓存时返回 '
        + 'no-cookie / session-expired，不会用空列表冒充「没有空教室」。'
        + '不要把缓存结果当成实时数据；source 缺省视为 bug。',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          date: { type: 'string', description: '某一天，yyyy-mm-dd' },
          beginSection: { type: 'number', description: '起始节次，1-12' },
          endSection: { type: 'number', description: '结束节次，1-12；不传默认等于 beginSection' },
          campus: { type: 'string', description: '校区键，默认当前学期校区；空闲教室目前只支持 benbu' },
          building: { type: 'string', description: '按教学楼过滤，填教务里的全名，例如「正心楼」' },
          force: { type: 'boolean', description: '设为 true 跳过本地缓存，真实向教务请求一次；默认 false' },
        },
        required: ['date', 'beginSection'],
      },
      output: { schema: OUT, render },
      async execute(args) {
        const result = await actions.emptyRooms(args ?? {});
        if (result.ok !== true) {
          return { text: `查不到教室使用情况：${result.message}`, data: result };
        }
        return { text: fmtFreeRooms(result), data: result };
      },
    },

    /* -------------------------------------------------------- 教室使用状况 */
    {
      name: 'hita_room_usage',
      description:
        '教室使用情况查询（只读，不会改课表/考试/成绩，也不写状态）。两种用法共用同一个入口：'
        + '① 传 rooms（一个或多个教室，逗号分隔，接受「正心603」「正心楼-正心603」「正心 603」）按教室反查某天各节占用，'
        + '返回 mode:"room-usage"，默认查整天第 1-12 节，可用 beginSection / endSection 缩到某个区间；'
        + '② 不传 rooms 就是按时段查空闲教室：date + beginSection（1-12），可选 endSection（默认等于 beginSection）'
        + '与 building（教务里的教学楼全名，如「正心楼」），返回 mode:"free-rooms"。'
        + '状态只有 occupied / free / unknown：占用格会尽量从本地课表补 course / teacher / weeks，'
        + '补不到就标 source:"grid-only"（教务确实被占，但本地课表没有那门课）；unknown 表示认不出或本次拿不到，'
        + '绝不当成空闲。占用网格的粒度是教务的两节连排块（1-2 / 3-4 / …），一个块内的两节不能拆开判断。'
        + '整栋楼的教室表会翻完教务的分页（默认一页只有 20 行）并用场地列表交叉校验；任何一页没取到都会整体失败，'
        + '不会把少报的结果当成完整答案。'
        + '目前只支持本部本科（benbu）；其他校区返回 unsupported-campus。'
        + '返回里 source 必有且只会是 live 或 cache；source=cache 时必带 dataFrom.fetchedAt 与可直接展示的 notice，'
        + 'stale 表示数据可能过期，sessionExpired 表示因会话过期回落到缓存。force=true 跳过缓存真实请求一次，仍只读。'
        + '没有会话也没有缓存时返回 no-cookie / session-expired，逐节状态标 unknown，'
        + '不会用空数组或「全天空闲」冒充结果。不要把缓存结果当成实时数据；source 缺省视为 bug。',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          rooms: {
            type: 'string',
            description: '一个或多个教室，逗号分隔；接受「正心603」「正心楼-正心603」「正心 603」「致知21」。不传则按时段查空闲教室',
          },
          date: { type: 'string', description: '某一天，yyyy-mm-dd' },
          beginSection: { type: 'number', description: '起始节次，1-12；按教室反查时默认 1，按时段查空教室时必填' },
          endSection: { type: 'number', description: '结束节次，1-12；按教室反查时默认 12，按时段查空教室时默认等于 beginSection' },
          campus: { type: 'string', description: '校区键，默认当前学期校区；教室使用情况目前只支持 benbu' },
          building: { type: 'string', description: '只在不传 rooms（按时段查空教室）时生效：按教学楼过滤，填教务里的全名，例如「正心楼」' },
          force: { type: 'boolean', description: '设为 true 跳过本地缓存，真实向教务请求一次；默认 false' },
        },
        required: ['date'],
      },
      output: { schema: OUT, render },
      async execute(args) {
        const result = await actions.roomUsage(args ?? {});
        if (result.ok !== true) {
          const lines = [`查不到教室使用情况：${result.message}`];
          if (result.mode === 'room-usage' && Array.isArray(result.rooms) && result.rooms.length > 0) {
            lines.push('', '逐节状态均标为 unknown，没有把拿不到的格子当成空闲。');
          }
          return { text: lines.join('\n'), data: result };
        }
        return { text: result.mode === 'free-rooms' ? fmtFreeRooms(result) : fmtRoomUsage(result), data: result };
      },
    },

    /* -------------------------------------------------------- 学分 / 培养方案 */
    {
      name: 'hita_curriculum',
      description:
        '读培养方案与学分进度（只读）。action=get（默认）读上一次成功结果；'
        + 'refresh 从教务重新读取一次（需要已登录的本部本科教务会话，失败保留上一次结果）；'
        + 'gaps 只返回还没修满的学分类别与培养课组，按剩余学分降序 —— 做选课建议前先取它。'
        + '拿不到时返回 reason（no-cookie / session-expired / gateway-login / network-error / parse-error），'
        + '不会用 0 学分冒充「已修满」。',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          action: { type: 'string', enum: ['get', 'refresh', 'gaps'], description: '操作；默认 get' },
        },
      },
      output: { schema: OUT, render },
      async execute(args) {
        const action = ['get', 'refresh', 'gaps'].includes(String(args?.action ?? '')) ? String(args.action) : 'get';
        const result = action === 'refresh'
          ? await actions.refreshCurriculum()
          : await actions.curriculum();
        if (result.ok !== true) {
          const lines = [`读取学分进度失败（${result.reason ?? 'unknown'}）：${result.message ?? ''}`];
          if (result.curriculum !== null && result.curriculum !== undefined) {
            lines.push(
              '',
              `下面是上一次成功读取的结果（数据来自 ${fmtStamp(result.curriculum.fetchedAt)}），不是本次刷新：`,
              '',
              fmtCurriculum(result.curriculum),
            );
          } else {
            lines.push('', '还没有成功读取过培养方案，所以没有可回退的数据。');
          }
          return { text: lines.join('\n'), data: result };
        }
        const curriculum = result.curriculum;
        if (action === 'gaps') {
          const gaps = result.gaps ?? gapsFromCurriculum(curriculum);
          return { text: fmtCurriculumGaps(gaps), data: { ...gaps } };
        }
        return { text: fmtCurriculum(curriculum), data: { curriculum, gaps: result.gaps ?? gapsFromCurriculum(curriculum) } };
      },
    },

    /* -------------------------------------------------- 本部三个只读接口 */
    {
      name: 'hita_progress',
      description:
        '读本部教务「学习进度」（只读，`GET /jdcx/queryXsjdcx`）：必修汇总（要求/已完成/未完成 门数与学分）、'
        + '学分类别要求、模块完成情况，返回体带 fetchedAt。不写 state.json、不写快照、不触发导入。'
        + '需要已登录的本部本科教务会话；会话失效返回 session-expired，不会用空数组或 0 学分冒充。',
      parameters: { type: 'object', additionalProperties: false, properties: {} },
      output: { schema: OUT, render },
      async execute() {
        const result = await actions.progress();
        if (result.ok !== true) {
          return {
            text: [`读取学习进度失败（${result.reason ?? 'unknown'}）：${result.message ?? ''}`, '', '本工具只读，不会提交选课或写状态。'].join('\n'),
            data: result,
          };
        }
        return { text: fmtProgress(result.progress), data: result };
      },
    },
    {
      name: 'hita_credit_requirements',
      description:
        '读本部教务「毕业学分要求」（只读，`POST /pyfa/queryPyfx`）：模块代码 / 模块名称 / 要求门数 / '
        + '要求学分 / 是否必修 / 课程类别，返回体带 fetchedAt。需要已登录的本部本科教务会话。'
        + '教务要求先选版本号（bbh）/ 院系（yxdm）/ 专业（zydm）；不知道时先不带参数调用，'
        + '返回 need-parameters 与 options，再带上选择重试。不写 state.json、不写快照。',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          bbh: { type: 'string', description: '培养方案版本号（页面上的「版本号」）' },
          yxdm: { type: 'string', description: '院系代码' },
          zydm: { type: 'string', description: '专业代码' },
        },
      },
      output: { schema: OUT, render },
      async execute(args) {
        const result = await actions.creditRequirements(args ?? {});
        if (result.ok !== true) {
          const lines = [`读取毕业学分要求失败（${result.reason ?? 'unknown'}）：${result.message ?? ''}`];
          const options = result.options ?? {};
          for (const [key, rows] of Object.entries(options)) {
            if (!Array.isArray(rows) || rows.length === 0) continue;
            lines.push('', `${key} 可选项：`);
            for (const row of rows.slice(0, 20)) {
              lines.push(`- ${row.value || '(空)'}${row.label && row.label !== row.value ? ` · ${row.label}` : ''}${row.selected ? '（当前）' : ''}`);
            }
            if (rows.length > 20) lines.push(`- …另有 ${rows.length - 20} 项`);
          }
          if (result.reason === 'need-parameters') {
            lines.push('', '带上 bbh / yxdm / zydm 再调用一次；不要用猜的院系专业。');
          }
          lines.push('', '本工具只读：不会写 state.json、不会写快照。');
          return { text: lines.join('\n'), data: result };
        }
        return { text: fmtCreditRequirements(result.requirements), data: result };
      },
    },
    {
      name: 'hita_selection',
      description:
        '读本部教务「学生选课」（只读，`/kbcx/queryXsxkXq` + `/xsxk/queryXsxkList`）：已选课程与备选课程，'
        + '字段含学分 / 课程性质 / 教师 / 地点 / 上课时间，返回体带 fetchedAt。'
        + '备选课程一次只查一个类别（默认必修 bx），避免把 18 个选课页面全打一遍。'
        + '当前不在选课时间范围内时仍可查询，但会明确标出；不提交选课、不写 state.json。',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          semester: { type: 'string', description: '学期代码，例如 2026-20271 / 2026-2027-1；缺省用教务页面当前学期' },
          category: { type: 'string', description: '备选课程类别：bx / qxrx / xx / ty / szxx / cxyx / cxsy / cxcy / xsyt / mooc / szjz / kzy / wzy 等；默认 bx' },
          keyword: { type: 'string', description: '课程名关键字（页面有筛选字段时才生效）' },
          include: { type: 'string', enum: ['selected', 'both'], description: '取已选课程还是两者都要；默认 both' },
        },
      },
      output: { schema: OUT, render },
      async execute(args) {
        const result = await actions.selection(args ?? {});
        if (result.ok !== true) {
          return {
            text: [`读取选课信息失败（${result.reason ?? 'unknown'}）：${result.message ?? ''}`, '', '本工具只读，不会提交选课。'].join('\n'),
            data: result,
          };
        }
        return { text: fmtSelection(result), data: result };
      },
    },

    /* ---------------------------------------------------------- 选课建议 */
    {
      name: 'hita_advising',
      description:
        '只读的选课建议：候选课程 / 建议排序 / 冲突检查。**不提交选课**（写操作不在范围）。'
        + 'action=candidates 列候选，suggest 按「补学分缺口 → 时间不冲突 → 地点可衔接 → 学分效率 → 余量」排序，'
        + 'conflicts 只列与当前课表 / 已选课程冲突的候选。需要已登录的教务会话：'
        + '本部走 `/kbcx` + `/xsxk` HTML 页面，深圳走原有 `/Xsxk` JSON 接口。'
        + '本部候选一次只查一个类别，category 缺省 bx（必修）；semester 缺省用教务当前学期。'
        + '缺口优先读 state.curriculum（由 hita_curriculum refresh 或 hita_progress 得到）；'
        + '还没刷新过时会实时读一次学习进度。拿不到时返回 reason（no-cookie / session-expired / '
        + 'gateway-login / network-error / parse-error），不会用空列表冒充「没有冲突」。',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          action: { type: 'string', enum: ['candidates', 'suggest', 'conflicts'], description: '操作；默认 suggest' },
          semester: { type: 'string', description: '选课学期，例如 2027-1 或 2026-20271；缺省用教务当前选课学期' },
          category: { type: 'string', description: '本部备选课程类别（pageXklb），默认 bx；深圳忽略' },
          filters: {
            type: 'object',
            additionalProperties: false,
            properties: {
              department: { type: 'string', description: '开课学院关键字' },
              nature: { type: 'string', description: '课程性质关键字，如 必修 / 限选 / 任选' },
              keyword: { type: 'string', description: '课程名 / 课程号 / 教师关键字' },
              minCredits: { type: 'number', description: '最小学分' },
              maxCredits: { type: 'number', description: '最大学分' },
              campus: { type: 'string', description: '校区键或校区名，如 benbu / 深圳' },
            },
          },
        },
      },
      output: { schema: OUT, render },
      async execute(args) {
        const result = await actions.advising(args ?? {});
        if (result.ok !== true) {
          const lines = [`读取选课信息失败（${result.reason ?? 'unknown'}）：${result.message ?? ''}`];
          lines.push('', '本工具只读，不会提交选课；检查教务会话后再试。');
          return { text: lines.join('\n'), data: result };
        }
        if (result.action === 'candidates') return { text: fmtAdviceCandidates(result), data: result };
        if (result.action === 'conflicts') return { text: fmtAdviceConflicts(result), data: result };
        return { text: fmtAdviceSuggestions(result), data: result };
      },
    },

    /* ------------------------------------------------------------ 计划 */
    {
      name: 'hita_plans',
      description:
        '读写 HITA 计划。action：list（默认，按天或范围列）/ add / update / toggle（打勾切换）/ delete。'
        + 'scope=daily 挂具体某天（date），scope=weekly 挂每周几（weekday，0=周一）。'
        + '用户说「帮我排个计划」「把这件事加进去」「这条做完了」时调用它，写完回报具体条目标题。',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          action: { type: 'string', enum: ['list', 'add', 'update', 'toggle', 'delete'], description: '操作' },
          id: { type: 'string', description: 'update / toggle / delete 时必填' },
          title: { type: 'string', description: '计划标题' },
          detail: { type: 'string', description: '细节说明' },
          scope: { type: 'string', enum: ['daily', 'weekly'], description: '按天还是按周几' },
          date: { type: 'string', description: 'scope=daily 时的日期 yyyy-mm-dd' },
          weekday: { type: 'number', description: 'scope=weekly 时 0=周一 … 6=周日' },
          start: { type: 'string', description: '开始时间 HH:mm' },
          end: { type: 'string', description: '结束时间 HH:mm' },
          kind: { type: 'string', enum: ['task', 'study', 'review', 'exam', 'event'], description: '类型' },
          status: { type: 'string', enum: ['todo', 'done'], description: '状态' },
          priority: { type: 'number', description: '0=普通 1=重要 2=紧急 3=最高' },
          goalId: { type: 'string', description: '关联到哪个目标' },
          courseId: { type: 'string', description: '关联到哪门课' },
          from: { type: 'string', description: 'list 时的起始日（含）' },
          to: { type: 'string', description: 'list 时的结束日（含）' },
          day: { type: 'string', description: 'list 时只看某一天' },
        },
      },
      output: { schema: OUT, render },
      async execute(args) {
        const action = String(args?.action ?? 'list');
        if (action === 'add' || action === 'update') {
          if (String(args?.title ?? '').trim() === '' && action === 'add') {
            return { text: '没给计划标题，什么都没写。请先确认要做的事是什么。', data: { ok: false } };
          }
          const next = await actions.savePlan({
            id: args?.id,
            title: args?.title,
            detail: args?.detail,
            scope: args?.scope,
            date: args?.date ?? ymd(),
            weekday: args?.weekday,
            start: args?.start,
            end: args?.end,
            kind: args?.kind,
            status: args?.status,
            priority: args?.priority,
            goalId: args?.goalId,
            courseId: args?.courseId,
          });
          const saved = next.plans.find((plan) => plan.id === (args?.id ?? next.plans[next.plans.length - 1]?.id));
          return {
            text: `已写入计划${saved ? `：${saved.title}（${planWhen(saved)}）` : ''}。今天共 ${next.plans.filter((p) => p.date === ymd()).length} 条计划。`,
            data: { ok: true, plan: saved ?? null },
          };
        }
        if (action === 'toggle') {
          if (!args?.id) return { text: 'toggle 需要 id。', data: { ok: false } };
          const next = await actions.togglePlan(String(args.id), args?.status);
          const plan = next.plans.find((item) => item.id === args.id);
          return {
            text: plan ? `「${plan.title}」现在是 ${plan.status === 'done' ? '已完成' : '待办'}。` : '没找到这条计划。',
            data: { ok: plan !== undefined, plan: plan ?? null },
          };
        }
        if (action === 'delete') {
          if (!args?.id) return { text: 'delete 需要 id。', data: { ok: false } };
          const next = await actions.removePlan(String(args.id));
          return { text: `已删除一条计划，剩余 ${next.plans.length} 条。`, data: { ok: true } };
        }
        /* list */
        const state = await readState();
        const day = typeof args?.day === 'string' && args.day !== '' ? args.day : '';
        const from = typeof args?.from === 'string' && args.from !== '' ? args.from : '';
        const to = typeof args?.to === 'string' && args.to !== '' ? args.to : '';
        let rows = state.plans;
        let scope = '全部';
        if (day !== '') {
          const dow = (new Date(`${day}T00:00:00`).getDay() + 6) % 7;
          rows = rows.filter((plan) => plan.scope === 'daily' ? plan.date === day : plan.weekday === dow);
          scope = day;
        } else if (from !== '') {
          const end = to === '' ? from : to;
          rows = rows.filter((plan) => plan.scope === 'daily' && plan.date >= from && plan.date <= end);
          scope = `${from} ~ ${end}`;
        }
        rows = [...rows].sort((a, b) => (a.date + (a.start || '99:99')).localeCompare(b.date + (b.start || '99:99')));
        const progress = planProgress(rows);
        /**
         * 逾期未完成的行在 list 里单独标出来。
         *
         * 今日清单已经不列它们了（见 dayAgenda），但计划页与工具必须还看得见 ——
         * 否则用户以为计划被系统吞了。这里在每条后面加 `[已截止但未完成]`，
         * 模型读到的就是事实，不会把逾期任务当成今天要做的事。
         */
        const overdueIds = new Set(
          rows.filter((plan) => isPlanOverdue(plan, ymd())).map((plan) => plan.id),
        );
        const lines = [
          `# 计划 · ${scope}（${progress.done}/${progress.total} 完成，${progress.percent}%）`,
          ...(rows.length === 0 ? ['没有计划。'] : rows.map((plan) => (
            overdueIds.has(plan.id) ? `${fmtPlan(plan)} [已截止但未完成]` : fmtPlan(plan)
          ))),
          ...(overdueIds.size === 0 ? [] : [
            '',
            `其中 ${overdueIds.size} 条已过截止日期且未完成，已从今日清单移出。`,
          ]),
        ];
        return {
          text: lines.join('\n'),
          data: {
            scope,
            plans: rows,
            progress,
            overdue: [...overdueIds],
            ids: rows.map((plan) => ({ id: plan.id, title: plan.title })),
          },
        };
      },
    },

    /* ------------------------------------------------------------ 目标 */
    {
      name: 'hita_goals',
      description:
        '读写 HITA 目标。action：list（默认）/ add / update / status / delete。'
        + 'keyResults 是关键结果清单，传了会整体替换（按 id 合并），不传保留原样。'
        + 'status 是轻量操作：只给 id 即可在 active / done 之间切换，也可显式给 status。'
        + '用户说「设个目标」「这学期想…」「把这个目标标成完成」时调用它。',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          action: { type: 'string', enum: ['list', 'add', 'update', 'status', 'delete'], description: '操作' },
          id: { type: 'string', description: 'update / status / delete 时必填' },
          title: { type: 'string', description: '目标标题' },
          detail: { type: 'string', description: '动机与验收标准' },
          horizon: { type: 'string', enum: ['week', 'month', 'term', 'year'], description: '周期' },
          due: { type: 'string', description: '截止日 yyyy-mm-dd' },
          status: { type: 'string', enum: ['active', 'done', 'paused'], description: '状态' },
          progress: { type: 'number', description: '0-100；有关键结果时由关键结果推算，此值被忽略' },
          keyResults: {
            type: 'array',
            description: '关键结果清单；每项 {id?, title, done?}',
            items: {
              type: 'object',
              additionalProperties: true,
              properties: {
                id: { type: 'string' },
                title: { type: 'string' },
                done: { type: 'boolean' },
              },
            },
          },
        },
      },
      output: { schema: OUT, render },
      async execute(args) {
        const action = String(args?.action ?? 'list');
        if (action === 'add' || action === 'update') {
          if (String(args?.title ?? '').trim() === '' && action === 'add') {
            return { text: '没给目标标题，什么都没写。', data: { ok: false } };
          }
          const next = await actions.saveGoal({
            id: args?.id,
            title: args?.title,
            detail: args?.detail,
            horizon: args?.horizon,
            due: args?.due,
            status: args?.status,
            progress: args?.progress,
            keyResults: args?.keyResults,
          });
          const saved = next.goals.find((goal) => goal.id === (args?.id ?? next.goals[next.goals.length - 1]?.id));
          return {
            text: `已写入目标${saved ? `：${saved.title}（${GOAL_HORIZONS[saved.horizon] ?? saved.horizon}${saved.due ? ` · 截止 ${saved.due}` : ''}）` : ''}。`,
            data: { ok: true, goal: saved ?? null },
          };
        }
        if (action === 'status') {
          if (!args?.id) return { text: 'status 需要 id。', data: { ok: false } };
          const next = await actions.toggleGoalStatus(String(args.id), args?.status);
          const saved = next.goals.find((goal) => goal.id === String(args.id));
          const label = saved?.status === 'done' ? '已完成' : (saved?.status === 'paused' ? '已暂停' : '进行中');
          return {
            text: saved ? `目标「${saved.title}」现在是${label}。` : '状态已更新，但没读回目标。',
            data: { ok: true, goal: saved ?? null },
          };
        }
        if (action === 'delete') {
          if (!args?.id) return { text: 'delete 需要 id。', data: { ok: false } };
          const next = await actions.removeGoal(String(args.id));
          return { text: `已删除一个目标，剩余 ${next.goals.length} 个。`, data: { ok: true } };
        }
        const state = await readState();
        const summary = goalSummary(state);
        const lines = [`# 目标（${summary.active} 进行中 / ${summary.done} 已完成，总进度 ${summary.progress}%）`];
        if (state.goals.length === 0) lines.push('还没有设定目标。');
        for (const goal of state.goals) {
          lines.push('', `## ${goal.title}  [${GOAL_HORIZONS[goal.horizon] ?? goal.horizon}${goal.due ? ` · 截止 ${goal.due}` : ''}${goal.status === 'done' ? ' · 已完成' : ''}]`);
          lines.push(`id: ${goal.id}`);
          if (goal.detail) lines.push(goal.detail);
          for (const kr of goal.keyResults) lines.push(`- ${kr.done ? '[x]' : '[ ]'} ${kr.title}（${kr.id}）`);
          if (goal.keyResults.length === 0) lines.push(`进度 ${goal.progress}%`);
        }
        return { text: lines.join('\n'), data: { goals: state.goals, summary } };
      },
    },

    /* ------------------------------------------------------------ 课程编辑 */
    {
      name: 'hita_courses',
      description:
        '读写 HITA 课表里的课程。action：list（默认）/ add / update / delete / import。'
        + 'import 用已保存的教务会话联网刷新（需要用户先在页面走一次浏览器登录）。'
        + 'add/update 必须给 dayOfWeek(1-7)、beginSection(1-12)、sectionCount；'
        + 'weeksText 写「1-16」「1-16单」这类，或直接给 weeks 数组。',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          action: { type: 'string', enum: ['list', 'add', 'update', 'delete', 'import'], description: '操作' },
          id: { type: 'string', description: 'update / delete 时必填' },
          name: { type: 'string', description: '课程名' },
          teacher: { type: 'string', description: '教师' },
          classroom: { type: 'string', description: '教室' },
          dayOfWeek: { type: 'number', description: '1=周一 … 7=周日' },
          beginSection: { type: 'number', description: '起始节次 1-12' },
          sectionCount: { type: 'number', description: '连上几节' },
          weeksText: { type: 'string', description: '周次文本，如 1-16、1-16单' },
          weeks: { type: 'array', description: '周次数组；给了就忽略 weeksText', items: { type: 'number' } },
          startTime: { type: 'string', description: '开始时间 HH:mm；留空按节次表推' },
          endTime: { type: 'string', description: '结束时间 HH:mm' },
          note: { type: 'string', description: '备注' },
          campus: {
            type: 'string',
            description: 'import 时指定校区：benbu（本部本科）/ benbu-grad（本部研究生）/ shenzhen / weihai；留空用当前设置',
          },
        },
      },
      output: { schema: OUT, render },
      async execute(args) {
        const action = String(args?.action ?? 'list');
        if (action === 'import') {
          /**
           * 工具里不拉起浏览器 —— 登录要用户手动操作，agent 代替不了。
           *
           * 但**用已有会话读取**是完全可以的：用户先自己在页面导入过一次，
           * 之后 agent 就能反复刷新数据，不必每次都让他登录。
           *
           * 工具没有弹窗、没法让用户确认，所以显式要求直接写库（preview: false）。
           * 页面上那条路默认是 preview 模式（先看清单再写），两者不冲突。
           */
          const result = await actions.importWithSession({ campus: args?.campus, preview: false });
          if (result.ok !== true) {
            return {
              text: `${result.message ?? '导入失败'}\n如果原因是会话失效，需要用户在 HITA 页面点「导入」走一次浏览器登录；之后我就能直接用已保存的会话刷新。`,
              data: { ok: false, reason: result.reason ?? 'unknown' },
            };
          }
          /**
           * 回话里带上校区名。
           *
           * 三个校区的学期代码格式不同（本部 `2026-20271`、深圳 `2026-20271`、
           * 威海 `2025-20262`），只说「学期 2026-20271」用户没法判断
           * 读的是不是他要的那个校区。
           */
          const where = campusLabel(result.campus ?? args?.campus ?? 'benbu');
          const warn = Array.isArray(result.warnings) && result.warnings.length > 0
            ? `\n注意：${result.warnings.join('；')}`
            : '';
          return {
            text: `已从${where}教务联网导入：课程 ${result.imported?.courses ?? 0} 门（新增 ${result.added}，更新 ${result.updated}），考试 ${result.imported?.exams ?? 0} 场，成绩 ${result.imported?.scores ?? 0} 条。学期 ${result.term || '未标注'}。${warn}`,
            data: { ok: true, ...result },
          };
        }
        if (action === 'add' || action === 'update') {
          if (String(args?.name ?? '').trim() === '' && action === 'add') {
            return { text: '没给课程名，什么都没写。', data: { ok: false } };
          }
          const next = await actions.saveCourse({
            id: args?.id,
            name: args?.name,
            teacher: args?.teacher,
            classroom: args?.classroom,
            dayOfWeek: args?.dayOfWeek,
            beginSection: args?.beginSection,
            sectionCount: args?.sectionCount,
            weeksText: args?.weeksText,
            weeks: args?.weeks,
            startTime: args?.startTime,
            endTime: args?.endTime,
            note: args?.note,
          });
          const saved = next.courses.find((course) => course.id === (args?.id ?? next.courses[next.courses.length - 1]?.id));
          return {
            text: saved
              ? `已写入课程：${saved.name} ${WEEKDAY_NAMES[saved.dayOfWeek - 1]} 第 ${saved.beginSection}-${saved.beginSection + saved.sectionCount - 1} 节 ${saved.classroom}（${weeksText(saved.weeks)}）。`
              : '写入后没读到这门课，请复查输入。',
            data: { ok: saved !== undefined, course: saved ?? null },
          };
        }
        if (action === 'delete') {
          if (!args?.id) return { text: 'delete 需要 id。', data: { ok: false } };
          const next = await actions.removeCourse(String(args.id));
          return { text: `已删除课程，剩余 ${next.courses.length} 门。`, data: { ok: true } };
        }
        const state = await readState();
        const week = weekOf(state.term, ymd());
        const lines = [
          `# 课表（${state.term.label || state.term.code || '未设置'} · 第 ${week} 周 · 共 ${state.courses.length} 门）`,
          `第 1 周周一 ${state.term.startDate}`,
        ];
        if (state.courses.length === 0) {
          lines.push('', '课表是空的。可以 action=import 联网从教务导入（需用户先在页面登录一次），或 action=add 手工加课。');
        }
        const sorted = [...state.courses].sort((a, b) => a.dayOfWeek - b.dayOfWeek || a.beginSection - b.beginSection);
        for (const course of sorted) {
          lines.push('', `- ${course.name}｜${WEEKDAY_NAMES[course.dayOfWeek - 1]} ${course.beginSection}-${course.beginSection + course.sectionCount - 1} 节｜${weeksText(course.weeks)}`);
          lines.push(`  id: ${course.id}${course.teacher ? ` · 教师 ${course.teacher}` : ''}${course.classroom ? ` · ${course.classroom}` : ''}${course.source === 'jwts' ? ' · 教务导入' : ' · 手工'}`);
        }
        return {
          text: lines.join('\n'),
          data: { courses: state.courses, term: state.term, ids: state.courses.map((c) => ({ id: c.id, name: c.name })) },
        };
      },
    },

    /* -------------------------------------------------------- 考试与成绩 */
    {
      name: 'hita_exams',
      description:
        '读写 HITA 的考试与成绩。action：list（默认，考试 + 成绩一起给）/ exam（新增或改一场考试）'
        + ' / exam-delete / score（新增或改一条成绩）/ score-delete。'
        + '考试会同时进课表网格，所以给 date + start + end 就够，节次跨度自动算。'
        + '用户问「什么时候考试」「我这学期考得怎么样」「绩点多少」时用它，不要凭记忆讲。',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          action: {
            type: 'string',
            enum: ['list', 'exam', 'exam-delete', 'score', 'score-delete'],
            description: '操作',
          },
          scope: {
            type: 'string',
            enum: ['all', 'upcoming', 'past', 'scores'],
            description: 'list 时看哪一段，默认 all',
          },
          id: { type: 'string', description: 'exam-delete / score-delete 时必填' },
          /* 考试字段 */
          name: { type: 'string', description: '科目名（考试与成绩共用）' },
          type: { type: 'string', description: '考试类型：期末 / 期中 / 补考' },
          date: { type: 'string', description: '考试日期 yyyy-mm-dd' },
          start: { type: 'string', description: '开始时刻 HH:mm' },
          end: { type: 'string', description: '结束时刻 HH:mm' },
          room: { type: 'string', description: '考场' },
          seat: { type: 'string', description: '座位号' },
          /* 成绩字段 */
          score: { type: 'string', description: '成绩原文，可以是 92 / 优秀 / A' },
          credit: { type: 'string', description: '学分，如 3' },
          inGpa: { type: 'boolean', description: '是否参与学分绩，默认 true' },
          note: { type: 'string', description: '备注' },
        },
      },
      output: { schema: OUT, render },
      async execute(args) {
        const action = String(args?.action ?? 'list');

        if (action === 'exam' || action === 'score') {
          if (String(args?.name ?? '').trim() === '') {
            return { text: '没给科目名，什么都没写。', data: { ok: false } };
          }
          if (action === 'exam') {
            const next = await actions.saveExam({
              name: args?.name,
              type: args?.type,
              date: args?.date,
              start: args?.start,
              end: args?.end,
              room: args?.room,
              seat: args?.seat,
            });
            // 同名考试可能有期中/期末两场：取最近写入的那条（state.exams 已按时间排）。
            const saved = next.exams
              .filter((exam) => exam.name === args.name)
              .filter((exam) => args?.date === undefined || exam.date === args.date)[0]
              ?? next.exams.filter((exam) => exam.name === args.name)[0];
            return {
              text: saved
                ? `已写入考试：${saved.name} ${saved.type} ${saved.date} ${saved.start}${saved.end ? `-${saved.end}` : ''} ${saved.room}（课表第 ${saved.beginSection}-${saved.beginSection + saved.sectionCount - 1} 节）`
                : '写入后没读到这场考试，请复查输入。',
              data: { ok: saved !== undefined, exam: saved ?? null },
            };
          }
          const next = await actions.saveScore({
            name: args?.name,
            score: args?.score,
            credit: args?.credit,
            inGpa: args?.inGpa,
            note: args?.note,
          });
          const saved = next.scores.find((row) => row.name === args.name);
          return {
            text: saved
              ? `已写入成绩：${saved.name} ${saved.score}（${saved.credit} 学分）`
              : '写入后没读到这条成绩，请复查输入。',
            data: { ok: saved !== undefined, score: saved ?? null },
          };
        }

        if (action === 'exam-delete' || action === 'score-delete') {
          if (!args?.id) return { text: '需要 id。', data: { ok: false } };
          const next = action === 'exam-delete'
            ? await actions.removeExam(String(args.id))
            : await actions.removeScore(String(args.id));
          return {
            text: `已删除。现在有 ${next.exams.length} 场考试、${next.scores.length} 条成绩。`,
            data: { ok: true },
          };
        }

        /* list */
        const view = await actions.examView();
        const state = await readState();
        const scope = String(args?.scope ?? 'all');
        const stats = view.scores;
        const lines = [];

        if (scope !== 'scores') {
          lines.push(`# 考试（${view.upcoming.length} 场待考${view.past.length > 0 ? ` · ${view.past.length} 场已考` : ''}）`);
          if (view.upcoming.length === 0 && view.past.length === 0) {
            lines.push('还没有考试安排。可以 action=exam 手工加，或先在页面导入教务。');
          }
          for (const exam of view.upcoming) {
            lines.push(`- ${exam.daysLeft === 0 ? '今天' : `${exam.daysLeft} 天后`}　${exam.date} ${exam.start}${exam.end ? `-${exam.end}` : ''}　${exam.name} ${exam.type}　${exam.room}${exam.seat ? ` · ${exam.seat} 号` : ''}　<${exam.id}>`);
          }
          if (view.undated.length > 0) {
            lines.push('', '## 日期未能识别的考试（不进课表，但没丢）');
            for (const exam of view.undated) lines.push(`- ${exam.time || '（无时间）'} ${exam.name} ${exam.type} ${exam.room}　<${exam.id}>`);
          }
          if (scope === 'all' && view.past.length > 0) {
            lines.push('', `## 已考（${view.past.length} 场）`);
            for (const exam of view.past.slice(0, 8)) {
              lines.push(`- ${exam.date}　${exam.name} ${exam.type}　${exam.room}`);
            }
          }
        }

        if (scope !== 'upcoming' && scope !== 'past') {
          if (lines.length > 0) lines.push('');
          lines.push(`# 成绩（${stats.count} 门，已出分 ${stats.counted} 门）`);
          if (stats.count === 0) {
            lines.push('还没有成绩记录。可以 action=score 手工补录，或在页面导入教务成绩。');
          } else {
            lines.push(stats.weightedAverage === null
              ? `加权学分绩：算不了（参与学分绩的课程都没有数值成绩）`
              : `加权学分绩 ${stats.weightedAverage}　参与学分 ${stats.credits}　${stats.estimated > 0 ? `其中 ${stats.estimated} 门为等级制折算（估算）` : '全部为教务原值'}`);
            if (stats.failed > 0) lines.push(`不及格 ${stats.failed} 门。`);
            for (const group of stats.groups) {
              lines.push('', `## ${group.label}（${group.rows.length} 门${group.scorable > 0 ? ` · 均分 ${group.average}` : ''}）`);
              for (const row of group.rows) {
                lines.push(`- ${row.name}　${row.score || '未出分'}　${row.credit ? `${creditValue(row.credit)} 学分` : ''}${row.inGpa === false ? ' · 不计入学分绩' : ''}`);
              }
            }
          }
        }

        return {
          text: lines.join('\n'),
          data: {
            exams: scope === 'scores' ? [] : [...view.upcoming, ...view.undated],
            pastExams: scope === 'upcoming' ? [] : view.past,
            scores: scope === 'upcoming' || scope === 'past' ? null : stats,
          },
        };
      },
    },

    /* ------------------------------------------------------------ 资讯 */
    {
      name: 'hita_news',
      description:
        '读取「今日哈工大」资讯：公告公示、新闻快讯、学校要闻、综合新闻、媒体看工大、热点专题。'
        + '默认用缓存；refresh=true 重新抓取。可用 keyword 过滤、category 只看某栏。'
        + '回答「今天学校有什么通知/新闻」时用它，不要凭记忆讲。',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          refresh: { type: 'boolean', description: 'true = 立刻重新抓取（会走网络）' },
          keyword: { type: 'string', description: '按标题/院系过滤的关键字' },
          category: {
            type: 'string',
            description: '栏目 id：notice | news | top | general | media | topic',
          },
          limit: { type: 'number', description: '最多几条，默认 20' },
        },
      },
      output: { schema: OUT, render },
      async execute(args) {
        let news;
        try {
          const result = await actions.refreshNews({ force: args?.refresh === true });
          news = result.news;
        } catch (error) {
          return {
            text: `资讯拿不到：${String(error?.message ?? error)}。先说清拿不到，不要根据记忆编造今天的通知。`,
            data: { ok: false },
          };
        }
        const keyword = String(args?.keyword ?? '').trim();
        const category = String(args?.category ?? '').trim();
        const limit = Math.max(1, Math.min(60, Number(args?.limit) || 20));
        let rows = news.items ?? [];
        if (category !== '') rows = rows.filter((item) => item.category === category);
        if (keyword !== '') {
          rows = rows.filter((item) => `${item.title}${item.dept}`.includes(keyword));
        }
        rows = rows.slice(0, limit);
        const groups = (news.groups ?? []).filter((group) => category === '' || group.id === category);
        const lines = [
          `# 今日哈工大（抓取于 ${fmtStamp(news.fetchedAt)}${news.error ? ` · ${news.error}` : ''}）`,
          `共 ${(news.items ?? []).length} 条，本次列出 ${rows.length} 条${category ? `（栏目 ${category}）` : ''}${keyword ? `（关键字 ${keyword}）` : ''}`,
          '',
          ...(groups.length > 0 && category === '' ? [`栏目分布：${groups.map((group) => `${group.label} ${group.count}`).join(' · ')}`, ''] : []),
          ...(rows.length === 0
            ? ['没有匹配的条目。若刚抓过且上游正常，说明确实没有相关的。']
            : rows.map((item) => `- [${item.categoryLabel ?? item.category}] ${item.title}${item.dept ? `（${item.dept}）` : ''}${item.when ? ` · ${item.when}` : ''}\n  ${item.url}`)),
        ];
        return {
          text: lines.join('\n'),
          data: {
            fetchedAt: news.fetchedAt,
            total: (news.items ?? []).length,
            error: news.error ?? '',
            items: rows,
          },
        };
      },
    },

    /* ------------------------------------------------------ 更新检查 */
    {
      name: 'hita_update_check',
      description:
        '只读查询 dsh-hita 插件是否有新版本：返回当前版本、npm registry 上的最新版本、'
        + '更新幅度（major/minor/patch/none）、新版本要求的 DSH 范围、发布时间与 Release 链接。'
        + '本工具只读：不会安装、下载、重启或写入任何课表/计划数据；安装由用户通过 '
        + 'plugin_manager 自己完成。查询失败时返回 ok:false 与可读原因，不会抛异常。',
      parameters: { type: 'object', additionalProperties: false, properties: {} },
      output: { schema: OUT, render },
      async execute() {
        const result = await actions.checkUpdate({ force: false });
        return { text: updateCheckText(result), data: result };
      },
    },
  ];
}

/**
 * 把更新检查结果渲染成人能读的一段。失败也要可读 —— 模型会照着这段回答用户。
 * @param {object} result
 */
function updateCheckText(result) {
  if (result?.ok !== true) {
    return [
      '# HITA 更新检查（只读）',
      `检查失败：${result?.message || result?.reason || '未知原因'}`,
      '可以稍后重试。这次查询没有触发任何安装、下载或重启。',
    ].join('\n');
  }
  const compatible = result.dshCompatible === true
    ? '兼容'
    : (result.dshCompatible === false
      ? `不兼容，需要 DSH ${result.requiredDsh || '未声明'}（当前 ${result.dshVersion || '未知'}）`
      : `无法确认当前 DSH 版本，新版本要求 DSH ${result.requiredDsh || '未声明'}`);
  const lines = [
    '# HITA 更新检查（只读）',
    `当前 ${result.current} · 最新 ${result.latest} · ${result.hasUpdate ? `有新版本（${result.severity}）` : '已是最新版本'}`,
    `兼容性：${compatible}`,
    `发布时间：${result.publishedAt || '未提供'}`,
    `发布说明：${result.releaseUrl}`,
  ];
  if (result.hasUpdate) {
    if (result.dshCompatible === false) {
      lines.push(`暂不可更新：先升级 DSH 到满足 ${result.requiredDsh || '新版本要求'} 的版本。`);
    } else {
      lines.push(`安装（由用户执行）：${result.installHint}`);
    }
  }
  lines.push('', '本工具只读：不会安装、下载或重启；安装由用户通过 plugin_manager 完成。');
  return lines.join('\n');
}

/**
 * 学分进度的人可读文本。页面、工具与自检共用同一套措辞。
 * @param {object} curriculum
 */
function fmtCurriculum(curriculum) {
  const lines = [];
  const term = String(curriculum.term ?? '');
  lines.push(`# 学分进度${term === '' ? '' : ` · ${term}`}（数据来自 ${fmtStamp(curriculum.fetchedAt)}）`);
  const show = (value) => (typeof value === 'number' ? String(value) : '教务未提供');
  const totalRequired = typeof curriculum.totalRequired === 'number' ? curriculum.totalRequired : null;
  const totalCompleted = typeof curriculum.totalCompleted === 'number' ? curriculum.totalCompleted : null;
  const totalRemaining = typeof curriculum.totalRemaining === 'number'
    ? curriculum.totalRemaining
    : (totalRequired !== null && totalCompleted !== null ? Math.max(0, totalRequired - totalCompleted) : null);
  lines.push(
    `总学分：已完成 ${show(totalCompleted)} / 要求 ${show(totalRequired)}`
    + `${totalRemaining !== null ? `（还差 ${totalRemaining}）` : ''}`,
  );
  if (curriculum.planId) lines.push(`培养方案：${curriculum.planId}${curriculum.grade ? ` · ${curriculum.grade} 级` : ''}`);
  lines.push('', `## 学分类别（${curriculum.categories.length}）`);
  if (curriculum.categories.length === 0) lines.push('没有读到学分类别。');
  for (const category of curriculum.categories) {
    const remaining = typeof category.remaining === 'number'
      ? category.remaining
      : (typeof category.required === 'number' && typeof category.completed === 'number'
        ? Math.max(0, category.required - category.completed)
        : null);
    lines.push(
      `- ${category.name}：${show(category.completed)} / ${show(category.required)} 学分`
      + `${remaining !== null && remaining > 0 ? `（还差 ${remaining}）` : ''}`
      + `${category.passed === true ? ' ✓' : ''}`,
    );
  }
  lines.push('', `## 培养课组（${curriculum.groups.length}）`);
  if (curriculum.groups.length === 0) lines.push('没有读到培养课组。');
  for (const group of curriculum.groups) {
    const remaining = typeof group.required === 'number' && typeof group.completed === 'number'
      ? Math.max(0, group.required - group.completed)
      : null;
    const indent = '  '.repeat(Math.min(6, group.depth));
    lines.push(
      `${indent}- ${group.name}：${show(group.completed)} / ${show(group.required)} 学分`
      + `${remaining !== null && remaining > 0 ? `（还差 ${remaining}）` : ''}`
      + (typeof group.requiredCourses === 'number' ? ` · 课程 ${show(group.completedCourses)} / ${group.requiredCourses}` : '')
      + `${group.passed === true ? ' ✓' : (group.passed === null ? '（要求未知）' : '')}`,
    );
    for (const course of group.courses) {
      lines.push(`${indent}  · ${course.name}${course.code ? `（${course.code}）` : ''} ${course.credits} 学分${course.completed ? ' 已修' : ''}`);
    }
  }
  if (Array.isArray(curriculum.notices) && curriculum.notices.length > 0) {
    lines.push('', ...curriculum.notices.map((notice) => `注意：${notice}`));
  }
  lines.push('', `来源：${curriculum.sourceLabel || '教务培养方案查询'}（只读）` + (curriculum.fetchedAt ? ` · 数据抓取于 ${fmtStamp(curriculum.fetchedAt)}` : ''));
  return lines.join('\n');
}

/** 只列未修满的类别与课组，按剩余学分降序。 */
function fmtCurriculumGaps(gaps) {
  const lines = [`# 学分缺口（数据来自 ${fmtStamp(gaps.fetchedAt)}）`];
  const show = (value) => (typeof value === 'number' ? String(value) : '未知');
  lines.push(`总学分：已完成 ${show(gaps.totalCompleted)} / 要求 ${show(gaps.totalRequired)}`
    + `${typeof gaps.totalRemaining === 'number' ? `（还差 ${gaps.totalRemaining}）` : ''}`);
  lines.push('', `## 未修满的学分类别（${gaps.categories.length}）`);
  if (gaps.categories.length === 0) {
    lines.push('没有未修满的学分类别。');
  } else {
    for (const item of gaps.categories) {
      lines.push(`- ${item.name}：还差 ${item.remaining} 学分（已完成 ${show(item.completed)} / 要求 ${show(item.required)}）`);
    }
  }
  lines.push('', `## 未修满的培养课组（${gaps.groups.length}）`);
  if (gaps.groups.length === 0) {
    lines.push('没有未修满的培养课组。');
  } else {
    for (const group of gaps.groups) {
      const courseText = group.requiredCourses !== null
        ? ` · 课程 ${group.completedCourses} / ${group.requiredCourses}`
        : '';
      lines.push(`- ${'  '.repeat(Math.min(6, group.depth))}${group.name}：还差 ${group.remaining} 学分（已完成 ${show(group.completed)} / 要求 ${show(group.required)}${courseText}）`);
    }
  }
  return lines.join('\n');
}

/** 学习进度（本部 `/jdcx/queryXsjdcx`）。 */
function fmtProgress(progress) {
  const show = (value) => (typeof value === 'number' ? String(value) : '教务未提供');
  const summary = progress?.summary ?? {};
  const categories = progress?.categories ?? [];
  const modules = progress?.modules ?? [];
  const term = String(progress?.termLabel ?? '');
  const lines = [`# 学习进度${term === '' ? '' : ` · ${term}`}（数据来自 ${fmtStamp(progress?.fetchedAt)}）`];
  lines.push(
    `必修汇总：学分 已完成 ${show(summary.completedCredits)} / 要求 ${show(summary.requiredCredits)}`
    + `${typeof summary.remainingCredits === 'number' ? `（未完成 ${summary.remainingCredits}）` : ''}`,
  );
  lines.push(
    `门数：已完成 ${show(summary.completedCourses)} / 要求 ${show(summary.requiredCourses)}`
    + `${typeof summary.remainingCourses === 'number' ? `（未完成 ${summary.remainingCourses}）` : ''}`,
  );
  lines.push('', `## 学分类别（${categories.length}）`);
  if (categories.length === 0) lines.push('没有读到学分类别。');
  for (const category of categories) {
    lines.push(
      `- ${category.name}：已完成 ${show(category.completed)} / 要求 ${show(category.required)} 学分`
      + `${typeof category.remaining === 'number' ? `（未完成 ${category.remaining}）` : ''}`
      + `${category.passed === true ? ' ✓' : ''}`
      + `${category.detail ? ` · ${category.detail}` : ''}`,
    );
  }
  lines.push('', `## 模块完成情况（${modules.length}）`);
  if (modules.length === 0) lines.push('没有读到模块要求。');
  for (const module of modules) {
    lines.push(
      `- ${module.name}：学分 ${show(module.completedCredits)} / ${show(module.requiredCredits)}`
      + ` · 门数 ${show(module.completedCourses)} / ${show(module.requiredCourses)}`
      + `${module.requiredNature === true ? ' · 必修' : (module.requiredNature === false ? ' · 选修' : '')}`
      + `${module.passed === true ? ' ✓ 已通过' : (module.passed === false ? ' 未通过' : '')}`,
    );
  }
  lines.push('', '来源：本部教务「学习进度」（只读） · 数据抓取于 ' + fmtStamp(progress?.fetchedAt));
  return lines.join('\n');
}

/** 毕业学分要求（本部 `/pyfa/queryPyfx`）。 */
function fmtCreditRequirements(requirements) {
  const show = (value) => (typeof value === 'number' ? String(value) : '未知');
  const params = requirements?.params ?? {};
  const modules = requirements?.modules ?? [];
  const directions = requirements?.directions ?? [];
  const credits = requirements?.creditCategories ?? [];
  const lines = [`# 毕业学分要求（数据来自 ${fmtStamp(requirements?.fetchedAt)}）`];
  lines.push(`查询参数：版本号 ${params.bbh || '—'} · 院系 ${params.yxdm || '—'} · 专业 ${params.zydm || '—'}`);
  if (directions.length > 0) {
    lines.push('', `## 专业方向（${directions.length}）`);
    for (const direction of directions) {
      lines.push(`- ${direction.name}：要求模块 ${show(direction.requiredModules)} 个 · ${show(direction.credits)} 学分`);
    }
  }
  lines.push('', `## 模块要求（${modules.length}）`);
  if (modules.length === 0) lines.push('没有读到模块要求。');
  for (const module of modules) {
    lines.push(
      `- ${module.name}${module.code ? `（${module.code}）` : ''}：要求 ${show(module.requiredCourses)} 门 / ${show(module.requiredCredits)} 学分`
      + `${module.requiredNature === true ? ' · 必修' : (module.requiredNature === false ? ' · 选修' : '')}`
      + `${module.category ? ` · ${module.category}` : ''}`,
    );
  }
  if (credits.length > 0) {
    lines.push('', `## 课程类别学分（${credits.length}）`);
    for (const row of credits) lines.push(`- ${row.name}：${show(row.credits)} 学分`);
  }
  for (const notice of requirements?.notices ?? []) lines.push('', `注意：${notice}`);
  lines.push('', '来源：本部教务「毕业学分要求」（只读） · 数据抓取于 ' + fmtStamp(requirements?.fetchedAt));
  return lines.join('\n');
}

/** 选课已选 + 备选。 */
function fmtSelection(result) {
  const time = (course) => {
    const slots = course.slots ?? [];
    if (slots.length === 0) return '时间未知';
    return slots.map((slot) => `${WEEKDAY_NAMES[(slot.dayOfWeek ?? 1) - 1] ?? ''} ${slot.beginSection}-${slot.beginSection + slot.sectionCount - 1}节`).join(' / ');
  };
  const term = result.term?.code ?? '';
  const lines = [`# 学生选课 · ${term || '学期未知'}（数据来自 ${fmtStamp(result.fetchedAt)}）`];
  if (result.inSelectionWindow === false) {
    lines.push('当前不在学生选课时间范围内：可以查询课程，但暂时不能提交选课。');
  }
  if (result.notice) lines.push(`教务提示：${result.notice}`);
  lines.push('', `## 已选课程（${result.selected.length}）`);
  if (result.selected.length === 0) lines.push('没有读到已选课程。');
  for (const course of result.selected) {
    lines.push(
      `- ${course.name}${course.code ? `（${course.code}）` : ''}${course.classNumber ? ` · 课序号 ${course.classNumber}` : ''}`
      + ` · ${course.credits} 学分 · ${course.nature || '性质未知'} · ${course.teacher || '教师未知'}`
      + ` · ${course.classroom || '地点未知'} · ${time(course)}`,
    );
  }
  lines.push('', `## 备选课程（类别 ${result.category || '—'}，${result.available.length} 门）`);
  if (result.available.length === 0) lines.push('没有读到备选课程。');
  for (const course of result.available.slice(0, 50)) {
    const remaining = typeof course.remaining === 'number' ? `余量 ${course.remaining}` : '余量未知';
    lines.push(
      `- ${course.name}${course.code ? `（${course.code}）` : ''} · ${course.credits} 学分 · ${course.nature || '性质未知'}`
      + ` · ${course.teacher || '教师未知'} · ${course.campus || '校区未知'} · ${time(course)} · ${remaining}`,
    );
  }
  if (result.available.length > 50) lines.push(`…另有 ${result.available.length - 50} 门未列出。`);
  for (const warning of result.warnings ?? []) lines.push('', `注意：${warning}`);
  lines.push('', '来源：本部教务选课查询（只读，不提交选课）。');
  return lines.join('\n');
}

/** 候选课程列表。 */
function fmtAdviceCandidates(result) {
  const term = result.term?.code ?? '';
  const lines = [`# 选课候选 · ${term}（${result.candidates.length} 门，已选 ${result.selectedCount} 门）`];
  if (result.candidates.length === 0) {
    lines.push('没有候选课程（可能不在选课时间，或筛选条件太窄）。');
  }
  for (const course of result.candidates.slice(0, 50)) {
    const time = (course.slots ?? []).length === 0
      ? '时间未知'
      : course.slots.map((slot) => `${WEEKDAY_NAMES[(slot.dayOfWeek ?? 1) - 1] ?? ''} ${slot.beginSection}-${slot.beginSection + slot.sectionCount - 1}`).join(' / ');
    const remaining = typeof course.remaining === 'number' ? `余量 ${course.remaining}` : '余量未知';
    lines.push(`- ${course.name}${course.code ? `（${course.code}）` : ''} · ${course.credits} 学分 · ${course.teacher || '教师未知'} · ${time} · ${remaining}`);
  }
  if (result.candidates.length > 50) lines.push(`…另有 ${result.candidates.length - 50} 门未列出。`);
  for (const warning of result.warnings ?? []) lines.push(`注意：${warning}`);
  lines.push('', '来源：教务选课查询（只读，不提交选课）。');
  return lines.join('\n');
}

/** 建议列表，格式与 issue 的示例一致。 */
function fmtAdviceSuggestions(result) {
  const term = result.term?.code ?? '';
  const lines = [`# 选课建议 · ${term}（候选 ${result.total} 门，已选 ${result.selectedCount} 门）`];
  if (result.suggestions.length === 0) {
    lines.push('没有可建议的课程（候选为空，或全部与已有安排冲突）。');
  }
  result.suggestions.forEach((course, index) => {
    lines.push('', `${index + 1}. ${course.name}${course.code ? `（${course.code}）` : ''}（${course.credits} 学分，${course.teacher || '教师未知'}）`);
    for (const reason of course.reasons) lines.push(`   ${reason}`);
    if (typeof course.remaining === 'number' && typeof course.capacity === 'number') {
      lines.push(`   余量：${course.remaining}/${course.capacity}${course.lowCapacity ? '（可能选不上）' : ''}`);
    }
  });
  if (result.excluded.length > 0) {
    lines.push('', `已硬过滤 ${result.excluded.length} 门（时间冲突）：`);
    for (const row of result.excluded.slice(0, 8)) lines.push(`- ${row.name}：${row.detail}`);
    if (result.excluded.length > 8) lines.push(`- …另有 ${result.excluded.length - 8} 门`);
  }
  for (const warning of result.warnings ?? []) lines.push('', `注意：${warning}`);
  lines.push('', '本工具只读：不会提交选课；写操作不在本 issue 范围。做建议前先用 hita_curriculum 的 gaps 拿学分缺口。');
  return lines.join('\n');
}

/** 冲突检查结果。 */
function fmtAdviceConflicts(result) {
  const term = result.term?.code ?? '';
  const lines = [`# 选课冲突检查 · ${term}（检查 ${result.checked} 门候选）`];
  if (result.conflicts.length === 0) {
    lines.push('没有发现与当前课表 / 已选课程冲突的候选。');
  }
  for (const row of result.conflicts.slice(0, 30)) {
    lines.push('', `- ${row.candidate.name}（${row.candidate.timeLabel}）`);
    for (const conflict of row.conflicts) lines.push(`  · ${conflict.detail}`);
  }
  for (const warning of result.warnings ?? []) lines.push('', `注意：${warning}`);
  lines.push('', '只读检查：没有提交选课。');
  return lines.join('\n');
}

/** 教室使用情况 · 按时段查空闲教室。 */
function fmtFreeRooms(result) {
  const sectionText = result.beginSection === result.endSection
    ? `第 ${result.beginSection} 节`
    : `第 ${result.beginSection}-${result.endSection} 节`;
  const lines = [`# 教室使用情况 · 空闲教室 · ${result.date} ${sectionText}（${result.timeRange}）`];
  if (result.count === 0) {
    lines.push('这个时段没有空闲教室。');
  } else {
    lines.push(`共 ${result.count} 间：`);
    for (const room of result.rooms) {
      lines.push(`- ${room.name}${room.capacity === null ? '' : `（${room.capacity} 人）`}`);
    }
  }
  if (Array.isArray(result.warnings) && result.warnings.length > 0) {
    lines.push('', ...result.warnings.map((warning) => `注意：${warning}`));
  }
  const sourceText = result.source === 'cache'
    ? '缓存'
    : (result.source === 'live' ? '教务实时查询' : '来源未知');
  const fetchedAt = String(result.dataFrom?.fetchedAt ?? result.checkedAt ?? '');
  lines.push('', `来源：${sourceText}（只读） · 数据抓取于 ${fetchedAt}`);
  if (result.source !== 'live' && result.source !== 'cache') {
    lines.push('注意：响应缺少 source，无法判断是实时还是缓存，请不要把这份数据当成实时。');
  }
  if (result.source === 'cache' && String(result.notice ?? '') !== '') {
    lines.push(result.notice);
  }
  return lines.join('\n');
}

/** 教室使用情况 · 按教室反查：逐块给出状态与课程信息。 */
function fmtRoomUsage(result) {
  const weekday = WEEKDAY_NAMES[(Number(result.weekday) || 1) - 1] ?? '';
  const lines = [`# 教室使用情况 · 按教室反查 · ${result.date} ${weekday}（第 ${result.week} 周）`];
  for (const room of result.rooms ?? []) {
    lines.push('', `## ${room.name || `${room.building ?? ''}-${room.room ?? ''}`}`);
    if (String(room.reason ?? '') !== '') {
      lines.push(`- 这间教室的结果不完整：${room.message ?? room.reason}`);
    }
    for (const slot of room.slots ?? []) {
      const sectionText = `第${slot.section}-${slot.section + 1}节`;
      if (slot.status === 'occupied') {
        const detail = [slot.course, slot.teacher, Array.isArray(slot.weeks) && slot.weeks.length > 0 ? weeksText(slot.weeks) : '']
          .filter((part) => typeof part === 'string' && part.trim() !== '')
          .join(' · ');
        lines.push(`- ${sectionText} ${slot.timeRange} 占用${slot.source === 'grid-only' ? '（教务占用；本地课表里没有对应课程）' : ''}${detail === '' ? '' : ` · ${detail}`}`);
      } else if (slot.status === 'free') {
        lines.push(`- ${sectionText} ${slot.timeRange} 空闲`);
      } else {
        lines.push(`- ${sectionText} ${slot.timeRange} 未知（未当成空闲）`);
      }
    }
  }
  if (result.partial === true) {
    lines.push('', '注意：部分教学楼的占用网格查询失败，相关教室的逐节状态标为 unknown，结果不完整。');
  }
  for (const warning of result.warnings ?? []) lines.push(`注意：${warning}`);
  const sourceText = result.source === 'cache'
    ? '缓存'
    : (result.source === 'live' ? '教务实时查询' : '来源未知');
  const fetchedAt = String(result.dataFrom?.fetchedAt ?? result.checkedAt ?? '');
  lines.push('', `来源：${sourceText}（只读） · 数据抓取于 ${fetchedAt}`);
  if (result.source !== 'live' && result.source !== 'cache') {
    lines.push('注意：响应缺少 source，无法判断是实时还是缓存，请不要把这份数据当成实时。');
  }
  if (result.source === 'cache' && String(result.notice ?? '') !== '') lines.push(result.notice);
  return lines.join('\n');
}

/** 一行课程。 */
function fmtCourse(course) {
  return `- ${course.start}–${course.end} ${course.name}${course.teacher ? ` · ${course.teacher}` : ''}${course.classroom ? ` · ${course.classroom}` : ''}`;
}

/** 一行计划。 */
function fmtPlan(plan) {
  const mark = plan.status === 'done' ? '[x]' : '[ ]';
  const time = plan.start ? `${plan.start}${plan.end ? `–${plan.end}` : ''} ` : '';
  const kind = PLAN_KINDS[plan.kind] ?? plan.kind;
  return `- ${mark} ${time}${plan.title}（${kind}）${plan.detail ? ` — ${plan.detail}` : ''}  <${plan.id}>`;
}

/** 计划挂在哪：按天显示日期，按周显示周几。 */
function planWhen(plan) {
  return plan.scope === 'weekly' ? `每周${WEEKDAY_NAMES[plan.weekday] ?? ''}` : plan.date;
}

/** ISO 时间 → 本地「MM-DD HH:mm」。 */
function fmtStamp(iso) {
  if (!iso) return '从未';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return String(iso);
  const p = (n) => String(n).padStart(2, '0');
  return `${p(date.getMonth() + 1)}-${p(date.getDate())} ${p(date.getHours())}:${p(date.getMinutes())}`;
}

export const TOOL_NAMES = [
  'hita_overview', 'hita_schedule', 'hita_exams', 'hita_plans', 'hita_goals', 'hita_courses', 'hita_news',
  'hita_empty_rooms', 'hita_room_usage', 'hita_update_check', 'hita_curriculum',
  'hita_progress', 'hita_credit_requirements', 'hita_selection', 'hita_advising',
];
