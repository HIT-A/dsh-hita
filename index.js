/**
 * dsh-hita · 宿主半边
 *
 * 这个插件替代了原来的 Flutter / HarmonyOS 客户端，而不是再叠一层壳：
 * 三块数据（课表、计划、资讯）落在 profile 目录下的 state.json，
 * 页面与 agent 工具读同一份；页面写、工具写、工具读，三方看到的是一个东西。
 * 教务数据由插件自己的浏览器登录流程联网获取（lib/browser-login.js），
 * 不依赖任何外部程序、不读别人的缓存、也不保存用户密码。
 *
 * 依赖选择：
 * - `webServer` 给页面注册 HTTP 接口；
 * - `tools` 给 agent 注册工具；
 * - `systemPrompt` 注入一小段提示，让模型知道有这套数据可查（而不是每次都问用户
 *   「你的课表是什么」）。
 * 前两个是硬依赖：缺了它们插件只剩一个空页面，不如不激活。systemPrompt 用
 * ctx.get 软取 —— 某些 profile 不挂它，缺了只是少一段引导，功能不受影响。
 */

import { createStore } from './lib/store.js';
import { createActions, registerRoutes } from './lib/routes.js';
import { buildToolDefs } from './lib/tools.js';

/** 硬依赖：缺少任何一个都不激活。 */
export const inject = ['webServer', 'tools'];

/** 系统提示里那一段的名字，方便用户/别的插件覆盖它。 */
const PROMPT_SECTION = 'hita:workspace-guidance';

const GUIDANCE = `
[HITA 校园工作台 · 本机插件]
本机安装了 HITA 插件，用户真实课表、考试、成绩、今日计划、目标与哈工大资讯都在里面。凡涉及
「今天/这周有什么课」「什么时候考试」「我这学期考得怎么样」「我接下来的安排」
「哪间教室现在空着」「帮我把这件事排进去」「设个目标」「学校最近有什么通知」这类问题，先用工具取真实数据，
不要凭印象回答，也不要先反问用户课表是什么：

- hita_overview  今天与本周的课、今日计划完成度、目标进度、两周内的考试、成绩概况。做任何规划前先看它。
- hita_schedule  某一天或某一周的课表（含当天的考试）。
- hita_empty_rooms 某天某几节的空闲教室（只读；需要已登录教务会话，目前只支持本部本科）。
- hita_room_usage 按教室反查某一天各节的占用（占用 / 空闲 / 未知，能补课程名 / 教师 / 周次；只读；同样只支持本部本科）。
- hita_exams     考试与成绩的读与写；考试会同时进课表网格。
- hita_plans     计划的读与写（add / update / toggle / delete）。
- hita_goals     目标的读与写，支持关键结果清单。
- hita_courses   课表课程的读与写，以及拉起浏览器登录教务后联网导入课表/考试/成绩（本部本科/本部研究生/深圳/威海四个校区，import 时用 campus 指定）。
- hita_news      今日哈工大的公告公示、新闻快讯与新闻网各栏目。
- hita_curriculum 培养方案与学分进度（只读）：get 读上次成功结果，refresh 从教务刷新，
  gaps 只给还没修满的类别与课组（按剩余学分降序）。做选课建议前先取 gaps。
- hita_progress 本部学习进度（只读，实时）：必修汇总、学分类别、模块完成情况，带数据时间。
- hita_credit_requirements 本部毕业学分要求（只读，实时）：模块代码/名称/要求门数/要求学分/
  是否必修/课程类别。教务要先选版本号、院系、专业；先不带参数调用拿 options，再带上重试。
- hita_selection 本部学生选课（只读，实时）：已选课程 + 一个类别的备选课程，含学分/性质/教师/
  地点/时间；不提交选课。
- hita_advising 选课建议（只读，不提交选课）：candidates 列候选，suggest 按学分缺口、
  时间地点冲突、学分效率与余量排序，conflicts 只列与当前课表/已选冲突的候选。
- hita_update_check  只读查询插件是否有新版本（含兼容性与 Release 链接）。它不会安装、
  下载或重启；用户问「插件要不要更新」时用它，安装仍由用户通过 plugin_manager 完成。

给建议时按真实课表与考试日期留出空档，按真实计划判断负荷；用户同意的计划与目标要写进去
（hita_plans / hita_goals），写完回报具体条目，不要只说「已记录」。
成绩方面只报教务原值；等级制成绩折算成的分数要说明是估算。
`.trim();

/**
 * @param {object} ctx Cordis 上下文
 * @param {object} [config] 行配置（当前无字段，保留给以后）
 */
export function apply(ctx, config) {
  void config;
  const store = createStore();
  const actions = createActions({ store, news: null });

  ctx.effect(() => registerRoutes(ctx, { store, actions }), 'dsh-hita.routes');

  ctx.effect(() => {
    const disposers = buildToolDefs(actions, () => actions.readState())
      .map((definition) => ctx.tools.register(definition));
    return () => { for (const dispose of disposers) dispose(); };
  }, 'dsh-hita.tools');

  // 提示段是软依赖：拿不到 systemPrompt 不影响任何功能。
  const systemPrompt = ctx.get('systemPrompt');
  if (systemPrompt !== undefined) {
    ctx.effect(
      () => systemPrompt.section({ name: PROMPT_SECTION, order: 2600, text: GUIDANCE }),
      'dsh-hita.guidance',
    );
  }
}
