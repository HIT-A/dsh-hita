/**
 * dsh-hita · 导入合并（第五版：不再读任何外部程序的数据）
 *
 * 这个文件现在只做一件事：把一份「课程/考试/成绩」合并进当前状态。
 * 数据从哪来由调用方决定 —— 联网抓的、日历文件读的，都走同一条合并规则。
 *
 * 合并规则（两个来源共用，避免「从教务导入」和「从日历导入」结果不一样）：
 * - 课程按「课名 + 星期 + 起始节」去重；手工加的课（source=manual）永远保留；
 * - 考试整体替换（教务一次给全量，合并会让过期考试越堆越多）；
 * - 成绩整体替换，但手工补录的（source=manual）保留。
 */

import { newId } from './store.js';

/**
 * 把导入片段合并进 state（原地修改）。
 *
 * 第三版起课程挂在课表下，所以合并**只影响目标课表**：别的课表里的课
 * 一门都不能动。这也顺便解决了「导入一次就把手工课冲掉」的老问题 ——
 * 手工课在自定义课表里，根本不在合并范围内。
 *
 * @param {object} state
 * @param {object} pack {courses, exams, scores, term, imported}
 * @param {{timetableId?: string}} [options] 目标课表；省略用当前课表
 * @returns {{added: number, updated: number, kept: number, timetableId: string}}
 */
export function mergeImport(state, pack, options = {}) {
  /**
   * 目标课表：
   * 1. 显式指定；
   * 2. 当前课表（如果它是导入类型的）；
   * 3. 找一份同学期的导入课表；
   * 4. 都没有就新建一份，按学期命名（用户要求「导入课表默认按读取学期命名」）。
   */
  if (!Array.isArray(state.timetables)) state.timetables = [];
  let timetableId = String(options.timetableId ?? '');

  if (timetableId === '' || !state.timetables.some((t) => t.id === timetableId)) {
    const active = state.timetables.find((t) => t.id === state.activeTimetableId);
    const term = String(pack.term?.code ?? state.term?.code ?? '');
    const sameTerm = state.timetables.find((t) => t.kind === 'imported' && t.term === term && term !== '');
    if (active !== undefined && active.kind === 'imported') {
      timetableId = active.id;
    } else if (sameTerm !== undefined) {
      timetableId = sameTerm.id;
    } else {
      const created = {
        id: newId('tt'),
        name: String(pack.term?.label ?? '') || term || state.term?.label || state.term?.code || '导入课表',
        kind: 'imported',
        term,
        createdAt: new Date().toISOString(),
        order: state.timetables.length,
      };
      state.timetables.push(created);
      timetableId = created.id;
    }
  }

  const key = (course) => `${course.name}|${course.dayOfWeek}|${course.beginSection}`;

  /**
   * 目标课表里已有的课（用于判断新增 / 更新）。
   *
   * 只拿**导入来源**的课做匹配基准：手工课不能参与，否则导入课程的 id
   * 会被贴到手工课身上，导致同一个 id 出现两条记录（一条导入、一条手工），
   * 页面上同一门课叠两遍、节数还不一样。
   */
  const existing = new Map(
    state.courses
      .filter((course) => course.timetableId === timetableId)
      .filter((course) => course.source !== 'manual')
      .map((course) => [key(course), course]),
  );

  let added = 0;
  let updated = 0;

  const nextForTable = [];
  const taken = new Set();
  for (const course of pack.courses ?? []) {
    const k = key(course);
    if (taken.has(k)) continue;
    taken.add(k);
    const prev = existing.get(k);
    if (prev === undefined) {
      added++;
    } else {
      /**
       * 保留原 id，否则引用这门课的计划会指向一个不存在的 id。
       *
       * 但**不能沿用 id 之后又让旧记录活下来** —— 下面「保留手工课」那一步
       * 会把旧的手工课留下，如果它恰好和这里复用了同一个 id，就会变成
       * 两条同 id 记录。所以这里记下被复用的 id，后面排除掉同 id 的残留。
       */
      course.id = prev.id;
      updated++;
    }
    course.timetableId = timetableId;
    nextForTable.push(course);
  }

  /** 已被新导入记录接管的 id，旧的同 id 记录一律丢弃。 */
  const reusedIds = new Set(nextForTable.map((course) => course.id));

  /**
   * 目标课表里的**手工课**要留下来（用户自己加的，导入不该冲掉）。
   * 其他导入来源的课则整体替换 —— 教务一次给全量，合并会让过期课程越堆越多。
   */
  const kept = [];
  for (const course of state.courses) {
    if (course.timetableId !== timetableId) continue;
    if (course.source !== 'manual') continue;
    // 同 id 的旧记录不能留：它和新导入的那条会叠在一起。
    if (reusedIds.has(course.id)) continue;
    kept.push(course);
    nextForTable.push(course);
  }

  // 其他课表的课原样保留。
  const others = state.courses.filter((course) => course.timetableId !== timetableId);
  state.courses = [...others, ...nextForTable];

  // 导入后把当前课表切到刚导入的那份 —— 用户就是要看它。
  state.activeTimetableId = timetableId;

  /**
   * 考试同样挂在课表下。
   *
   * 之前这里直接 `state.exams = pack.exams`，把**所有课表**的考试一起覆盖掉，
   * 而且写进去的考试没有 `timetableId` —— 于是切到自定义课表时课程换了、
   * 考试却纹丝不动。用户报的就是这个现象。
   *
   * 现在按课表分桶：先丢掉这份课表原有的考试（重新导入要能覆盖），
   * 保留别的课表的考试，再把新导入的挂到 `timetableId` 上。
   *
   * **还要按内容去重**：光按 `timetableId` 分桶不够 —— 如果用户连点两次导入、
   * 或者旧版本已经把同一批考试写了两遍，第二次导入只会覆盖「这份课表」的
   * 集合，但旧版本留下的孤儿（`timetableId` 为空、随后被迁移补上）仍在，
   * 结果就是 7 场变 14 场。判重键与 `fetchRegistrar` 内部一致：
   * 科目 + 日期 + 开始时间 + 考场 + 类型。
   */
  if (Array.isArray(pack.exams) && pack.exams.length > 0) {
    const examKey = (exam) => `${exam.name}|${exam.date}|${exam.start ?? ''}|${exam.room ?? ''}|${exam.type ?? ''}`;
    const seen = new Set();
    const otherExams = [];
    // 别的课表的考试：原样保留，但同一份里也不要重复。
    for (const exam of (state.exams ?? []).filter((row) => row.timetableId !== timetableId)) {
      const key = examKey(exam);
      if (seen.has(key)) continue;
      seen.add(key);
      otherExams.push(exam);
    }
    const incoming = [];
    for (const exam of pack.exams) {
      const key = examKey(exam);
      if (seen.has(key)) continue;
      seen.add(key);
      incoming.push({ ...exam, timetableId });
    }
    state.exams = [...otherExams, ...incoming];
  }
  if (Array.isArray(pack.scores) && pack.scores.length > 0) {
    const manualScores = (state.scores ?? []).filter((row) => row.source === 'manual');
    /**
     * 导入的成绩要补齐分项字段再入库。
     *
     * 写库路径是「内存对象 → persist」，不经过 `normalizeState`，
     * 所以这里必须自己兜底：漏一个 `components` 字段，界面上
     * `row.components.length` 就会抛错，整个成绩页白屏。
     */
    const incoming = pack.scores.map((row) => ({
      ...row,
      midterm: String(row.midterm ?? ''),
      final: String(row.final ?? ''),
      components: Array.isArray(row.components) ? row.components : [],
    }));
    state.scores = [...incoming, ...manualScores];
  }
  /**
   * 学分绩汇总：教务给的是权威值，直接覆盖。
   *
   * 只在**确实读到了**才写 —— `pack.scoreSummary` 为 undefined 表示这次
   * 没请求或页面没给，那就不该把已有数据抹成空。
   */
  if (pack.scoreSummary !== undefined && pack.scoreSummary !== null) {
    state.scoreSummary = { ...state.scoreSummary, ...pack.scoreSummary };
  }
  if (pack.term !== undefined && pack.term !== null) {
    state.term = { ...state.term, ...pack.term };
  }
  return { added, updated, kept: kept.length, timetableId };
}

export { newId };
