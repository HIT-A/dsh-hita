/**
 * dsh-hita · 教务客户端（第六版：三校区）
 *
 * 与 HITA 桌面版彻底解耦：Cookie 由插件自己的浏览器登录流程提供
 * （见 lib/browser-login.js），不再读任何外部程序的文件、不依赖 DPAPI、
 * 不需要外部进程。
 *
 * 会话从哪来：用户在插件拉起的浏览器里手动登录官方登录页 →
 * 插件通过 CDP 取回 Cookie → 带着这份 Cookie 请求教务。
 * 密码只经过学校自己的页面，插件从头到尾碰不到。
 *
 * **这个文件现在只负责本部（本科 + 研究生）那条旧版 HTML 链路**，
 * 并且把三个校区的公共形状（`fetchRegistrar` 的返回契约、学期/课表/考试/成绩
 * 的解析规则）留在明面上：深圳与威海都**复用**这里的解析器，不另写一份。
 *
 *   本部   → 本文件（iVPN + `/kbcx/queryGrkb` 的 HTML 表格）
 *   深圳   → lib/registrar-shenzhen.js（aTrust + JSON 接口）
 *   威海   → lib/registrar-weihai.js（直连/WebVPN + 旧版 HTML，解析复用本文件）
 *
 * 三件难事（本部）：
 * 1. **iVPN 网关**：校外访问要过 aTrust。会话有效时放行；失效时 302 到
 *    `/controller/v1/public/verify`，再跳 `dest=...login` —— 看到 login 就是
 *    网关层已登出。
 * 2. **登录态不能看状态码**：教务未登录也返回 200，body 是 124 字节的
 *    `alert("页面过期，请重新登录")`。判定必须看正文。
 * 3. **学期代码要动态取**：从 `<select name="xnxq">` 读，硬编码会在换学期后失效。
 */

import { newId, PALETTE, SECTION_TIMES } from './store.js';
import { sectionOfClock } from './schedule.js';
import { fetchExperiments, countExperimentKinds } from './experiments.js';
import { Jar, request, UA, TIMEOUT_MS, GATEWAY_VERIFY } from './http.js';
import {
  CAMPUS_PROFILES, normalizeCampus, resolveBase, retime, campusFeatures,
} from './campuses.js';
import { fetchShenzhen } from './registrar-shenzhen.js';
import { fetchWeihai, setScoreParser } from './registrar-weihai.js';

/**
 * 各校区的教务入口 —— **保留这个名字**（`CAMPUS_BASES`），
 * 因为自检脚本与页面都在读它；值改为从校区注册表取，
 * 让「入口」只有一个来源。
 *
 * @type {Record<string, string>}
 */
export const CAMPUS_BASES = Object.fromEntries(
  Object.entries(CAMPUS_PROFILES).map(([id, profile]) => [id, profile.base]),
);

export { Jar, request, UA, TIMEOUT_MS, GATEWAY_VERIFY };

/* --------------------------------------------------------------- 解析 */

/** 去掉标签、还原实体、压空白。 */
function text(html) {
  return String(html ?? '')
    // 教务页面用的是非标准写法 `</br>`（闭合标签当换行用），
    // 只匹配 `<br>` / `<br/>` 会把整格粘成一行，课程名与教师名连在一起。
    .replace(/<\/?\s*br\s*\/?>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;?/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/[ \t]+/g, ' ')
    .trim();
}

/**
 * 从课表页取学期列表。
 * @param {string} html
 * @returns {Array<{code: string, label: string, current: boolean}>}
 */
export function parseTerms(html) {
  const select = String(html).match(/<select[^>]*name=["']xnxq["'][^>]*>([\s\S]*?)<\/select>/i);
  if (select === null) return [];
  const rows = [];
  for (const option of select[1].matchAll(/<option[^>]*value=["']([^"']*)["']([^>]*)>([\s\S]*?)<\/option>/gi)) {
    const code = option[1].trim();
    if (code === '') continue;
    rows.push({ code, label: text(option[3]), current: /selected/i.test(option[2]) });
  }
  return rows;
}

/**
 * 解析课表 HTML。
 *
 * `table.addlist_01` 第一行是表头，之后每行一个节次；第 2..8 格对应周一..周日；
 * 格内以 <br> 分行：课程名 → 教师/地点 → 周次。
 * 相邻行同一门课要合并节数，否则一门连堂课会变成两门。
 * @param {string} html
 * @returns {Array<object>}
 */
export function parseTimetable(html) {
  const table = String(html).match(/<table[^>]*class="[^"]*addlist_01[^"]*"[^>]*>([\s\S]*?)<\/table>/i);
  if (table === null) return [];
  const rows = [...table[1].matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/gi)].map((m) => m[1]);
  if (rows.length === 0) return [];
  /**
   * 真实表格的列结构（实测 2026-11-27 抓取的教务页面）：
   *
   *   <td>上午</td>            ← 时段名（上午/下午/晚上），第 0 列
   *   <td>第1,2节</td>         ← 节次，第 1 列
   *   <td>…</td> × 7           ← 周一…周日，第 2–8 列
   *
   * 早期版本假设「第 0 列是节次、第 1–7 列是星期」，结果课程名读成了
   * 「第1,2节」，星期也整体错位一天。所以这里先认列，不靠下标硬编码。
   */
  const tableRows = rows.map((row) => [...row.matchAll(/<td[^>]*>([\s\S]*?)<\/td>/gi)].map((m) => text(m[1])));
  return coursesFromTimetableRows(tableRows);
}

/**
 * 把「二维文本网格」解析成课程。
 *
 * 教务 HTML 与本地 Excel/CSV 模板是同一种结构：每行一个节次，前两列是
 * 时段与「第x,y节」，后面七列是周一…周日；格内用换行分课程名与
 * 「教师[周次]周教室」。把这段逻辑抽出来，两种来源共用一份，避免
 * 「从教务导入」与「从本地文件导入」读同一张表却得出不同结果。
 *
 * @param {string[][]} rows 单元格文本；格内换行用 `\n`
 * @param {object} [options]
 * @param {number[]} [options.dayColumns] 周一…周日对应的列下标；省略则接在节次列后面
 * @param {string} [options.source] 写进课程的来源标记
 * @param {number} [options.defaultWeeks] 没写周次时的默认周数
 * @returns {Array<object>}
 */
export function coursesFromTimetableRows(rows, options = {}) {
  const source = String(options.source ?? 'jwts');
  const defaultWeeks = Number.isInteger(options.defaultWeeks) && options.defaultWeeks > 0
    ? Math.min(30, options.defaultWeeks)
    : 30;
  const dayColumns = Array.isArray(options.dayColumns) ? options.dayColumns : null;
  const courses = [];
  const seen = new Set();

  for (let rowIndex = 0; rowIndex < rows.length; rowIndex++) {
    const row = Array.isArray(rows[rowIndex]) ? rows[rowIndex] : [];
    if (row.length < 2) continue;
    // 教务 HTML 的一行固定是「时段 + 节次 + 7 天」；少于 8 格说明不是数据行。
    // 本地模板可以由列映射指定更少的列，所以只在没有映射时要求完整一行。
    if (dayColumns === null && row.length < 8) continue;

    /**
     * 找节次列：内容形如「第1,2节」「1-2节」「第3节」「1」。
     *
     * **必须同时取起始节和结束节**。教务把一节连堂课写在同一行里，
     * 节次列直接写「第3,4节」—— 它不会在相邻行重复出现一次。
     * 早期版本只取 `m[1]`（起始节）、把 `sectionCount` 写死为 1，
     * 于是所有两节连上的课都只占一格：量子力学周四 3-4 节
     * （10:00-11:45）在页面上显示成第 3 节 10:00-10:50。
     */
    let slotIndex = -1;
    let beginSection = 0;
    let endSection = 0;
    for (let i = 0; i < Math.min(3, row.length); i++) {
      const t = String(row[i] ?? '').replace(/\s+/g, '');
      const range = t.match(/第?\s*(\d+)\s*[,，\-–~、]\s*(\d+)\s*节/);
      if (range !== null) {
        slotIndex = i;
        beginSection = Number(range[1]);
        endSection = Number(range[2]);
        break;
      }
      const single = t.match(/第?\s*(\d+)\s*节/);
      if (single !== null) {
        slotIndex = i;
        beginSection = Number(single[1]);
        endSection = Number(single[1]);
        break;
      }
    }
    // 没有可识别的节次列（表头行、跨行说明）就跳过。
    if (slotIndex < 0 || beginSection < 1) continue;
    // 结束节小于起始节说明写反了（「4,3」），按实际跨度取。
    const spanFromSlot = endSection >= beginSection ? endSection - beginSection + 1 : 1;
    const count = Math.max(1, Math.min(12 - beginSection + 1, spanFromSlot));
    const lastSection = beginSection + count - 1;

    // 节次列右边连续 7 个单元格是周一…周日；给了列映射就按映射取。
    for (let dayIndex = 1; dayIndex <= 7; dayIndex++) {
      const cellIndex = dayColumns === null ? slotIndex + dayIndex : Number(dayColumns[dayIndex - 1]);
      if (!Number.isInteger(cellIndex) || cellIndex < 0 || cellIndex >= row.length) continue;
      const raw = row[cellIndex];
      if (String(raw ?? '').trim() === '') continue;

      for (const block of splitCourseBlocks(raw)) {
        const parsed = parseCourseBlock(block);
        if (parsed === null) continue;
        const { name, teacher, classroom, weeks } = parsed;

        const key = `${name}|${dayIndex}|${beginSection}`;
        if (seen.has(key)) continue;
        seen.add(key);
        courses.push({
          id: newId('c'),
          name,
          teacher,
          classroom,
          dayOfWeek: dayIndex,
          beginSection,
          sectionCount: count,
          startTime: SECTION_TIMES[Math.min(11, beginSection - 1)]?.[0] ?? '',
          endTime: SECTION_TIMES[Math.min(11, lastSection - 1)]?.[1] ?? '',
          weeks: weeks.length > 0 ? weeks : Array.from({ length: defaultWeeks }, (_, i) => i + 1),
          color: PALETTE[courses.length % PALETTE.length],
          note: '',
          source,
        });
      }
    }
  }

  /**
   * 兜底：同一门课**确实**在相邻行各出现一次时，把节数并起来。
   *
   * 正常教务页面不会这样 —— 它把连堂课写在节次列里（「第3,4节」），
   * 上面已经算好跨度了。但某些学期/校区会把同一门课拆成两行写，
   * 那时这一遍能救回来。判据加严到「紧邻的下一节」，避免把
   * 上午的课和晚上的课误并成一门。
   */
  for (const course of courses) {
    let span = course.sectionCount ?? 1;
    let next = course.beginSection + span;
    for (const other of courses) {
      if (other === course) continue;
      if (other.name !== course.name || other.dayOfWeek !== course.dayOfWeek) continue;
      if (other.beginSection !== next) continue;
      span += other.sectionCount ?? 1;
      next = course.beginSection + span;
    }
    const merged = Math.max(course.sectionCount ?? 1, Math.min(12 - course.beginSection + 1, span));
    if (merged > (course.sectionCount ?? 1)) {
      course.sectionCount = merged;
      course.endTime = SECTION_TIMES[Math.min(11, course.beginSection + merged - 2)]?.[1] ?? course.endTime;
    }
  }
  return courses.filter((course) => !courses.some((other) => other !== course
    && other.name === course.name
    && other.dayOfWeek === course.dayOfWeek
    && course.beginSection > other.beginSection
    && course.beginSection < other.beginSection + other.sectionCount));
}

/**
 * 一个单元格里可能叠着多门课。优先按空行分块；没有空行时，
 * 「上一行是 教师[周次]周教室、下一行又是课名」处切开。
 * @param {string} raw
 * @returns {string[][]}
 */
function splitCourseBlocks(raw) {
  const groups = [];
  let current = [];
  const isDetail = (line) => /\]\s*周|周\s*\]|[\d,，\-–、]+\s*周/.test(line);
  for (const value of String(raw ?? '').replace(/\r\n?/g, '\n').split('\n')) {
    const line = value.replace(/\u00a0/g, ' ').replace(/&nbsp;?/gi, ' ').trim();
    if (line === '' || line === '/' || line === '—') {
      if (current.length > 0) {
        groups.push(current);
        current = [];
      }
      continue;
    }
    if (current.length > 0 && isDetail(current[current.length - 1]) && !isDetail(line)) {
      groups.push(current);
      current = [];
    }
    current.push(line);
  }
  if (current.length > 0) groups.push(current);

  /**
   * 末块只有一行、且上一块以「周次」结尾 → 那一行是教室，不是另一门课。
   *
   * 单元格三行写法（课程名 / 教师[周次]周 / 教室）在真实课表里很常见，
   * 上面的规则会在第三行开新块，把教室号当成课名（issue #10：多出一门
   * 叫「D404」的课，还和真课同天同节，去重键不同所以合并不掉）。
   *
   * 只并**最后一块**：真正的「一格两门课」是 课A / 教师…周 / 课B / 教师…周，
   * 末尾一块仍是「课名 + 教师」两行，不会被误并。
   */
  while (groups.length >= 2) {
    const last = groups[groups.length - 1];
    const prev = groups[groups.length - 2];
    if (last.length !== 1 || !isDetail(prev[prev.length - 1]) || isDetail(last[0])) break;
    prev.push(last[0]);
    groups.pop();
  }

  return groups;
}

/**
 * 把分好块的行解析成「课名 / 教师 / 教室 / 周次」。
 * 单行写法「课程名 教师[1-9]周教室」也认。
 * @param {string[]} lines
 * @returns {{name: string, teacher: string, classroom: string, weeks: number[]} | null}
 */
function parseCourseBlock(lines) {
  if (lines.length === 0) return null;
  let name = lines[0];
  let detail = lines.slice(1).join(' ').replace(/\u00a0/g, ' ').trim();

  if (lines.length === 1) {
    /**
     * 单行格：课名与教师/周次挤在同一行。在 `教师[…]` 前最后一个空格处切开。
     * 只在确实出现 `[周次]周` 时这么做，避免把带空格的课名拆坏。
     */
    const at = name.search(/\[[^\]]*\]\s*周|\[[^\]]*周\]/);
    const space = at > 0 ? Math.max(name.lastIndexOf(' ', at), name.lastIndexOf('\t', at)) : -1;
    if (space > 0) {
      detail = `${name.slice(space + 1)} ${detail}`.trim();
      name = name.slice(0, space);
    }
  }

  name = name.replace(/&nbsp;?/gi, '').trim();
  if (name === '') return null;

  const weeks = parseWeeksFromLine(detail);
  // 教师：`[` 之前的部分。
  const teacherMatch = detail.match(/^([^\[]*)\[/);
  const teacher = teacherMatch === null ? '' : teacherMatch[1].trim();
  // 教室：`[周次]周` 之后到行尾。没有方括号时退化为「去掉周次片段后的剩余」。
  let classroom = '';
  const afterWeeks = detail.match(/\[[^\]]*\]\s*周\s*(.+)$/);
  if (afterWeeks !== null) {
    classroom = afterWeeks[1];
  } else {
    classroom = detail.replace(/\[[^\]]*\]/g, ' ').replace(/[\d,，\-–、]+\s*周/g, ' ');
    if (teacher !== '') classroom = classroom.replace(teacher, ' ');
  }
  classroom = classroom.replace(/&nbsp/gi, ' ').replace(/\s+/g, ' ').trim();
  return { name, teacher, classroom, weeks };
}

/** 「1-16周」「1-16周(单)」这类周次行 → 数组。 */
export function parseWeeksFromLine(line) {
  const raw = String(line ?? '');
  // 真实格式有两种：`[1-9]周`（方括号包住周次）与 `1-16周`（裸周次）。
  // 前者在括号和「周」之间多一个 `]`，所以数字类后面要允许 `]`。
  const match = raw.match(/[\[［]?\s*([\d,，\-–、]+)\s*[\]］]?\s*周/);
  if (match === null) return [];
  const odd = /单/.test(raw);
  const even = /双/.test(raw);
  const set = new Set();
  for (const part of match[1].split(/[,，、]/)) {
    const range = part.match(/^(\d+)\s*[-–]\s*(\d+)$/);
    if (range !== null) {
      for (let w = Math.min(+range[1], +range[2]); w <= Math.max(+range[1], +range[2]); w++) set.add(w);
      continue;
    }
    const single = Number(part);
    if (Number.isInteger(single) && single > 0) set.add(single);
  }
  const weeks = [...set].sort((a, b) => a - b);
  if (odd) return weeks.filter((w) => w % 2 === 1);
  if (even) return weeks.filter((w) => w % 2 === 0);
  return weeks;
}

/**
 * 解析考试。**照 HITA Android / Aura 的 `LegacyWebExams` 算法实现**。
 *
 * 关键差异（之前自己写的版本全踩了）：
 *
 * 1. **先剥注释与 script/style**。教务页面里有大量 `<!-- -->` 包住的模板行，
 *    里面的 `<td>` 被当成单元格会让整行列序错位。
 * 2. **按表头文字定位列，不靠内容猜**。之前的版本「找含年份的格当时间、
 *    找含「楼」的格当地点」—— 一旦教务加一列（比如「考试校区」）就会读错，
 *    而且读不出来时表现为「0 场考试」，看不出是解析坏了。
 *    Android 认六种课程名写法、五种地点写法、四种时间写法。
 * 3. **区分「真的没考试」与「读不懂」**：
 *    - 认出表头但没有数据行 → 权威的空结果（确实没考试）；
 *    - 表头认不出 → 返回 `null`，让上层报「页面无法识别」而不是「你没考试」；
 *    - 出现「暂无考试安排」却又同时有数据行 → 说明页面结构变了，也报错。
 *
 * @param {string} html
 * @param {string} [requestedType] 本次查询对应的类型（`kssjd` 的标签：期末 / 期中 / 补考）。
 *   传了就以它为准 —— 教务的「考试时间段」列不可靠：期中场次也可能被写成「期末」，
 *   行内文字若优先，期中考就会被统一标成期末（issue #5）。HITA_NEXT 的
 *   `LegacyWebExams` 同样直接采用查询类型。不传时保留行内类型，供直接解析页面时使用。
 * @returns {Array<object>|null} 解析不出结构时返回 null
 */
export function parseExams(html, requestedType = undefined) {
  // 1. 剥掉注释与脚本：注释里的 td 会造成列错位。
  const clean = String(html)
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1>/gi, '');

  /**
   * 2. **收集所有能认出表头的表**，而不是遇到第一个就返回。
   *
   * Android 的 `parse` 用 `layouts.flatMap` 把所有布局都解析出来合并 ——
   * 因为教务一个响应里可能有两张考试表（比如上面一张汇总、下面一张明细），
   * 只取第一张会漏掉后面那些。
   *
   * 3. 一张都认不出时，才看整页是不是「暂无数据」：
   *    - 是 → 权威的空数组（确实没考试）；
   *    - 否 → null（读不懂，上层报「页面无法识别」而不是「你没考试」）。
   */
  const tables = [...clean.matchAll(/<table\b[^>]*>([\s\S]*?)<\/table>/gi)].map((m) => m[1]);
  const collected = [];
  let recognized = 0;

  for (const table of tables) {
    const parsed = parseExamTable(table);
    if (parsed === null) continue;
    /**
     * 「表认出来了，但『暂无考试』与数据行自相矛盾」→ 整页不可信。
     *
     * 这是唯一一种必须整体失败的情况：说明页面模板变了，
     * 继续把解析结果交给用户会让「有没有考试」变成掷骰子。
     */
    if (parsed.conflict === true) return null;
    recognized++;
    collected.push(...parsed);
  }

  if (recognized === 0) {
    // 整页没有任何考试表：用整页文本判断是「确实没考试」还是「结构变了」。
    const plain = text(clean);
    return isEmptyExamLabel(plain) ? [] : null;
  }

  /**
   * 类型以**本次查询的类型**为准。
   *
   * 教务的「考试时间段」列不可靠：期中场次也可能被写成「期末」，按行内文字优先
   * 会把期中考统一标成期末（issue #5）。查询参数 `kssjd` 本来就是按类型过滤的，
   * 所以它才是权威来源；HITA_NEXT 的 `LegacyWebExams` 也是直接采用查询类型。
   *
   * 不传 `requestedType`（比如直接解析一段页面做诊断）时保留行内类型。
   */
  const type = String(requestedType ?? '').trim();
  if (type !== '') {
    for (const row of collected) row.type = type;
  }

  return collected;
}

/**
 * 表头列名 → 下标。**照 HITA_Android 的 `BenbuExamParser.columns`**。
 *
 * 与 Android 官方实现逐条对齐（这些差异都真实影响能否读到考试）：
 *
 * 1. **地点列可以没有**。Android 的 `Columns.location` 是可空的 ——
 *    有些学期的考试表只给「课程 / 时间」，没有地点列。我早期把地点
 *    当必需列，这类页面会直接判成「认不出」，然后报 0 场考试。
 * 2. **时间列可能拆成「考试日期」+「考试时间」两列**。Android 的
 *    `Columns.date` 独立存在，解析时把两列拼起来。只认单列会漏掉这种布局。
 * 3. **「考试时间段」不是时间列，是类型列**。Android 明确排除
 *    `it.contains("时间段")`，并把它当 `type`。我早期把它当时间，
 *    结果读到的是「期末」这种字，时间全空。
 * 4. 课程名只有三种写法（课程名称 / 课程名 / 考试科目），
 *    不是六种 —— 我加的那几个（科目名称 / 科目 / 课程）是猜的，
 *    会误伤「课程性质」这类列。
 *
 * @param {string[]} cells
 * @returns {{course:number, time:number, location:number, date:number, type:number}|null}
 */
function examColumns(cells) {
  const labels = cells.map((cell) => cell.replace(/[\s\u00a0\u3000]+/g, ''));

  const course = labels.findIndex((t) => ['课程名称', '课程名', '考试科目'].includes(t));

  const time = labels.findIndex((t) => t.includes('考试具体时间')
    || t.includes('考试日期时间')
    || (t.includes('考试时间') && !t.includes('时间段')));

  const date = labels.findIndex((t) => t.includes('考试日期') && !t.includes('时间'));

  if (course < 0 || (time < 0 && date < 0)) return null;

  const location = labels.findIndex((t) => t.includes('考试地点')
    || t.includes('考试教室')
    || t === '考场');

  const type = labels.findIndex((t) => ['考试时间段', '考试类型', '考试类别'].includes(t));

  return {
    course,
    // 没有「时间」列时退回「日期」列 —— 只有日期没有时刻也是有效信息。
    time: time >= 0 ? time : date,
    // 两列都有时才单独记日期列，解析时拼起来。
    date: (date >= 0 && date !== time && time >= 0) ? date : -1,
    location,
    type,
  };
}

/**
 * 「暂无考试」这类整行提示。
 *
 * 照 Android 的 `isEmptyMessage`：用 contains 而不是整串精确匹配，
 * 因为教务常写成「暂无数据」「共0条」这种短句，也可能夹在别的文字里。
 */
function isEmptyExamLabel(text) {
  const compact = String(text ?? '').replace(/[\s\u00a0\u3000]+/g, '');
  return ['暂无数据', '无数据', '暂无考试', '无考试安排', '未查询到',
    '没有查询到', '没有相关数据', '共0条'].some((hint) => compact.includes(hint));
}

/**
 * 解析一张表。
 * @returns {Array<object>|null} null = 这张表不是考试表
 */
function parseExamTable(tableHtml) {
  const rawRows = [...tableHtml.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)].map((m) => m[1]);

  /**
   * 先展开 rowspan。
   *
   * 教务会把「课程名」或「考试日期」用 rowspan 合并多行（同一门课有多场考试、
   * 同一时段有多门课）。不展开的话，第 2 行起单元格整体左移，
   * 课程名会读成日期、日期读成地点 —— 每个值都错位。
   *
   * 照 Android `BenbuExamParser.expandRowSpans` 的算法：
   * 逐列维护「还要向下补几行」，遇到新单元格就推进列号。
   */
  const rows = expandRowSpans(rawRows);

  let columns = null;
  let explicitEmpty = false;
  const items = [];

  for (const row of rows) {
    const cells = row.cells;
    const header = examColumns(cells);
    if (header !== null) {
      columns = header;
      continue;
    }
    if (columns === null || cells.length === 0) continue;

    // 整行只有一个单元格且是「暂无考试」类提示 → 记下来，后面判冲突。
    if (cells.length === 1 && isEmptyExamLabel(cells[0])) {
      explicitEmpty = true;
      continue;
    }
    // 表头又出现（跨表拼接）、或整行是 colspan 说明 → 跳过。
    if (columns !== null && examColumns(cells) !== null) continue;
    if (cells.length === 1) continue;
    if (row.text.trim() === '') continue;

    /**
     * 只要求「课程列 + 时间列」在界内 —— **不要求地点列**。
     *
     * Android 的 `require(values.size > maxOf(layout.course, layout.time))`
     * 就是这样：地点是可选的。我早期把地点算进必需列，没有地点的考试表
     * 会整张被判成「认不出」。
     */
    if (cells.length <= Math.max(columns.course, columns.time)) {
      // 这一行字段不全：跳过而不是让整张表失败（Android 在这里 require 失败会抛，
      // 但那会让一场残缺的考试拖垮整页；我们降级成跳过并继续）。
      continue;
    }

    const courseName = cells[columns.course].trim();
    if (courseName === '') continue;

    /**
     * 日期与时间可能是**两列**：拼起来再解析。
     *
     * 有的学期是「考试日期」+「考试时间」两列，有的是单列
     * 「考试具体时间」。Android 把两列 joinToString(" ") 后统一解析。
     */
    const rawTime = [
      columns.date >= 0 && cells[columns.date] !== undefined ? cells[columns.date] : null,
      cells[columns.time],
    ].filter((part) => part !== null && part !== '').join(' ');

    const when = parseExamWhen(rawTime);

    /**
     * 行内「考试时间段」只作为**没有查询类型时的兜底**。
     *
     * 教务这一列并不可靠（期中场次也可能写成「期末」），所以 `parseExams` 在
     * 拿到 `requestedType` 时会用它覆盖掉这里的值。Android 的
     * `rowType.takeIf { 含期中/期末/补考 } ?: requestedType` 正是「行内优先」，
     * 也正因如此会把期中标成期末；这里不再照抄那一条。
     */
    const rowType = columns.type >= 0 && cells[columns.type] !== undefined
      ? cells[columns.type].trim()
      : '';

    items.push({
      id: newId('e'),
      name: courseName,
      type: ['期中', '期末', '补考'].some((kind) => rowType.includes(kind)) ? rowType : '',
      time: rawTime,
      date: when.date,
      start: when.start,
      end: when.end,
      beginSection: when.start === '' ? 0 : sectionOfClock(when.start),
      sectionCount: when.start === '' ? 0 : spanFor(sectionOfClock(when.start), when.start, when.end),
      room: columns.location >= 0 && cells[columns.location] !== undefined
        ? cells[columns.location].trim()
        : '',
      seat: '',
    });
  }

  if (columns === null) return null;
  /**
   * 「暂无考试」提示与数据行同时出现 = 页面结构变了，**整页不可信**。
   *
   * 用一个特殊标记而不是 `null`：`null` 在 `parseExams` 里表示
   * 「这张表不是考试表，继续看下一张」，而这里是「表认出来了但内容自相矛盾」，
   * 必须让整次解析失败 —— 否则会被外层当成「认不出」而悄悄跳过。
   */
  if (explicitEmpty && items.length > 0) return { conflict: true };
  return items;
}

/**
 * 展开 rowspan，让每一行的单元格数对齐表头。
 *
 * @param {string[]} rawRows 每行的 HTML
 * @returns {Array<{cells: string[], text: string}>}
 */
function expandRowSpans(rawRows) {
  /** 列号 → {html, remaining}：这一列还要被上面某个 rowspan 占几行。 */
  let carry = new Map();
  const out = [];

  for (const rowHtml of rawRows) {
    const rawCells = [...rowHtml.matchAll(/<(td|th)\b([^>]*)>([\s\S]*?)<\/\1>/gi)]
      .map((m) => ({ html: m[3], attrs: m[2] }));
    const expanded = [];
    const next = new Map();
    let column = 0;

    /** 把上一行遗留的 rowspan 单元格补进当前列。 */
    const fillCarry = () => {
      while (carry.has(column)) {
        const held = carry.get(column);
        expanded.push(held.html);
        if (held.remaining > 1) next.set(column, { html: held.html, remaining: held.remaining - 1 });
        column++;
      }
    };

    for (const cell of rawCells) {
      fillCarry();
      expanded.push(cell.html);
      const spanMatch = cell.attrs.match(/rowspan\s*=\s*["']?(\d+)/i);
      const span = spanMatch === null ? 1 : Math.min(Number(spanMatch[1]), rawRows.length);
      if (span > 1) next.set(column, { html: cell.html, remaining: span - 1 });
      column++;
    }
    fillCarry();

    carry = next;
    const cells = expanded.map((html) => text(html));
    out.push({ cells, text: cells.join(' ') });
  }

  return out;
}

/**
 * 从时间单元格里取日期与起止时刻。
 *
 * 正则**照 HITA_Android 的 `BenbuExamParser.parseDateTime`**，它比宽松匹配更可靠：
 *
 * - 日期用 `(?<!\d)` / `(?!\d)` 卡住边界，避免把「20261127」这种学号/编号
 *   里的片段当日期；
 * - 时刻要求 `to > from`，把「11:30-10:00」这种倒着的当无效（而不是算成负数）；
 * - 允许秒 `:00` 尾巴；
 * - 全角冒号 `：` 先归一成半角。
 *
 * 取不到就留空 —— **不编造时间**，界面上仍能看到这场考试，
 * 但不会往课表里塞一个假时段。
 *
 * @param {string} raw
 * @returns {{date: string, start: string, end: string}}
 */
export function parseExamWhen(raw) {
  const pad = (n) => String(n).padStart(2, '0');
  const text_ = String(raw ?? '')
    .replace(/：/g, ':')
    .replace(/\u00a0/g, ' ')
    .replace(/\u3000/g, ' ');

  // 日期：2026年11月27日 / 2026-11-27 / 2026.11.27 / 2026/11/27
  // 前后不允许紧邻数字，避免从长串编号里截出假日期。
  const dateMatch = text_.match(/(?<!\d)(\d{4})\s*(?:年|[-/.])\s*(\d{1,2})\s*(?:月|[-/.])\s*(\d{1,2})(?!\d)日?/);
  let date = '';
  if (dateMatch !== null) {
    const year = Number(dateMatch[1]);
    const month = Number(dateMatch[2]);
    const day = Number(dateMatch[3]);
    // 校验真实存在的日期：2026-13-45 这种要丢掉，不能原样带出去。
    const probe = new Date(year, month - 1, day);
    if (probe.getFullYear() === year && probe.getMonth() === month - 1 && probe.getDate() === day) {
      date = `${year}-${pad(month)}-${pad(day)}`;
    }
  }

  // 起止：10:00-11:30，连接符 - － — – ~ ～ 至 到，允许秒 :00
  const clockMatch = text_.match(
    /(?<![\d:])(\d{1,2})\s*:\s*(\d{2})(?:\s*:\s*00)?\s*(?:-|－|—|–|~|～|至|到)\s*(\d{1,2})\s*:\s*(\d{2})(?:\s*:\s*00)?(?![\d:]|\s*:)/,
  );
  if (clockMatch !== null) {
    const h1 = Number(clockMatch[1]);
    const m1 = Number(clockMatch[2]);
    const h2 = Number(clockMatch[3]);
    const m2 = Number(clockMatch[4]);
    const from = h1 * 60 + m1;
    const to = h2 * 60 + m2;
    // 结束必须晚于开始，否则当作无效（Android 的 require(to.isAfter(from))）。
    if (h1 <= 23 && h2 <= 23 && m1 <= 59 && m2 <= 59 && to > from) {
      return { date, start: `${pad(h1)}:${pad(m1)}`, end: `${pad(h2)}:${pad(m2)}` };
    }
  }

  /**
   * 只有一个时刻（比如只写了开考时间 10:00）：
   * 保留它，结束留空 —— 用户看得见「几点开考」，但我们不猜考多久。
   */
  const single = text_.match(/(?<![\d:])(\d{1,2})\s*:\s*(\d{2})(?![\d:])/);
  return {
    date,
    start: single === null ? '' : `${pad(single[1])}:${single[2]}`,
    end: '',
  };
}

/** 与 examSpan 同规则：结束时刻卡在节边界时不把下一节算进来。 */
function spanFor(begin, start, end) {
  if (end === '') return 1;
  const last = sectionOfClock(end);
  const exact = SECTION_TIMES.some((row) => row[0] === end);
  return Math.max(1, Math.min(13 - begin, (exact ? last - 1 : last) - begin + 1));
}

/**
 * 解析成绩。按表头定位列而不是写死下标 —— 教务改一次列顺序，
 * 写死就会把学分读成成绩。
 * @param {string} html
 * @returns {Array<object>}
 */
export function parseScores(html) {
  /**
   * 先去掉 HTML 注释。
   *
   * 教务把不要的列**注释掉而不是删掉**，例如：
   *
   *   <!--  <th>总成绩</th> -->
   *   <!-- <td>74.5</td> -->
   *
   * 注释里的 `<td>` 如果被当成单元格，整行的列就会整体错位一格 ——
   * 成绩读成备注、学分读成成绩，看起来「读到了」但每个值都是错的。
   * 所以解析前必须先把注释剥掉，表头与数据行才对得上。
   */
  const text_ = String(html).replace(/<!--[\s\S]*?-->/g, '');

  /**
   * 成绩表可能出现在页面里多个 table 中，也可能没有 `<th>` 表头。
   *
   * 真实情况（教务 /cjcx/queryQmcj）：
   *   - 数据表通常有表头，但表头单元格可能是 `<td>` 而不是 `<th>`；
   *   - 页面外面还有布局用的 table，直接取第一个会拿到空的。
   *
   * 所以这里遍历所有 table，挑出**能识别出课程名与成绩列**的那个。
   */
  const tables = [...text_.matchAll(/<table[^>]*>([\s\S]*?)<\/table>/gi)].map((m) => m[1]);
  if (tables.length === 0) return [];

  /** 表头关键字 → 我们要的字段。顺序即优先级。 */
  const COLUMNS = {
    name: ['课程名称', '课程名', '科目名称', '科目'],
    score: ['最终成绩', '总成绩', '成绩', '分数'],
    credit: ['学分'],
    term: ['学年学期', '学期'],
    inGpa: ['参与学分绩', '是否参与学分绩'],
    nature: ['课程性质'],
    category: ['课程类别'],
    retake: ['补考重修标记', '重修标记'],
    note: ['成绩备注', '备注'],
    // 分项成绩：不同页面/学期给不给不一定，有就取。
    midterm: ['期中成绩', '期中'],
    final: ['期末成绩', '期末'],
    // 学分绩页（/xfj/queryListXfj）独有的列。
    gradePoint: ['学分绩'],
    examOnly: ['是否考试课'],
  };

  const scores = [];

  for (const tableHtml of tables) {
    const rows = [...tableHtml.matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/gi)].map((m) => m[1]);
    if (rows.length < 2) continue;

    // 找表头行：前 3 行里，含「课程名」且含「成绩」的那一行。
    // 表头单元格可能是 th 也可能是 td，两种都收。
    let headerIndex = -1;
    let headerCells = [];
    for (let i = 0; i < Math.min(3, rows.length); i++) {
      const cells = [...rows[i].matchAll(/<(?:th|td)\b[^>]*>([\s\S]*?)<\/(?:th|td)>/gi)].map((m) => text(m[1]));
      const joined = cells.join('|');
      if (/课程名|科目/.test(joined) && /成绩|分数/.test(joined)) {
        headerIndex = i;
        headerCells = cells;
        break;
      }
    }
    if (headerIndex < 0) continue;

    // 列名 → 下标
    const index = {};
    for (const [field, names] of Object.entries(COLUMNS)) {
      for (const name of names) {
        const at = headerCells.findIndex((cell) => cell === name || cell.includes(name));
        if (at >= 0) { index[field] = at; break; }
      }
    }
    if (index.name === undefined || index.score === undefined) continue;

    const pick = (cells, field) => {
      const at = index[field];
      return at === undefined || cells[at] === undefined ? '' : cells[at];
    };

    for (const row of rows.slice(headerIndex + 1)) {
      const cells = [...row.matchAll(/<(?:td|th)\b[^>]*>([\s\S]*?)<\/(?:td|th)>/gi)].map((m) => text(m[1]));
      if (cells.length < 3) continue;
      const name = pick(cells, 'name');
      if (name === '') continue;
      const score = pick(cells, 'score');
      if (score === '' || score === '未录入') continue;

      const inGpaCell = pick(cells, 'inGpa');
      scores.push({
        id: newId('s'),
        name,
        score,
        credit: pick(cells, 'credit'),
        term: pick(cells, 'term'),
        termLabel: pick(cells, 'term'),
        nature: pick(cells, 'nature'),
        category: pick(cells, 'category'),
        // 「否」或「不参与」才排除；空单元格按参与处理（与教务默认一致）。
        inGpa: !/否|不参与|不/.test(inGpaCell),
        retake: pick(cells, 'retake'),
        note: pick(cells, 'note'),
        /**
         * 期中 / 期末分项成绩。
         *
         * 教务不同页面给的东西不一样：
         * - `/cjcx/queryQmcj`（期末成绩查询）只有「总成绩 / 最终成绩」；
         * - 有些学期/课程会额外给「期中成绩」「期末成绩」两列。
         *
         * 所以这两个字段是**有则取、无则空**，不编造。
         */
        midterm: pick(cells, 'midterm'),
        final: pick(cells, 'final'),
        /** 完整分项清单；列表页没有，由明细弹窗补，这里先给空数组。 */
        components: [],
        source: 'jwts',
      });
    }

    // 已经从一个表里读到成绩就不用再看后面的布局表。
    if (scores.length > 0) break;
  }

  return scores;
}

/**
 * 从学分绩页（`/xfj/queryListXfj`）读汇总。
 *
 * 页面上的文字形如：
 *
 *   您的平均学分绩为：87.6，专业排名为：12/156，
 *   ∑考试课学分绩：…，∑考试课学分数：…，考查课不及格学分数：…，
 *   计算学期数：1，算术平均分：74.5，加权平均分：74.5，
 *   GPA(全部)：2.3，GPA(考试课)：…
 *
 * **值可能是空的**（数据不足时教务就留空，例如只有一门课时「平均学分绩」
 * 和「专业排名」都不给）。空就是空，不填 0 也不猜 —— 页面上显示「—」，
 * 用户知道是教务没算，而不是插件没读到。
 *
 * @param {string} html
 * @returns {object|null}
 */
export function parseScoreSummary(html) {
  const plain = String(html)
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;?/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/\s+/g, ' ');

  if (!/平均学分绩|专业排名|加权平均分/.test(plain)) return null;

  /**
   * 抓「标签：值」里的值。
   *
   * 页面把多个字段用空格（不是逗号）连成一行，所以不能靠「到下一个逗号」
   * 截断 —— 那样会把后面所有字段都吞进来。
   *
   * 正确做法：值只允许是「数字/斜杠/小数点」，遇到第一个非值字符就停。
   * 空值时（教务没算）自然返回 ''。
   *
   * 标签与冒号之间可能还有一个「为」字 —— 页面上写的是
   * 「您的平均学分绩**为**： 71.738」「专业排名**为**： 4/5」，
   * 只匹配「标签：」会全部落空（早期版本就是因为这个，总学分绩
   * 一直被读成空字符串，看起来像「教务没算」）。
   */
  const grab = (label) => {
    const re = new RegExp(`${label}\\s*[为是]?\\s*[：:]\\s*([\\d./]+)?`);
    const m = plain.match(re);
    return m === null || m[1] === undefined ? '' : m[1].trim();
  };

  // 排名是「12/156」这种形式，单独处理以便拆成两个数。
  const rankText = grab('专业排名');
  const rankMatch = rankText.match(/(\d+)\s*\/\s*(\d+)/);

  return {
    /** 平均学分绩（教务原值，可能为空）。 */
    weightedAverage: grab('平均学分绩'),
    /** 排名原文，如「12/156」。 */
    rank: rankText,
    /** 拆开的两个数，便于排序/显示。 */
    rankPosition: rankMatch === null ? '' : rankMatch[1],
    rankTotal: rankMatch === null ? '' : rankMatch[2],
    /** 算术 / 加权平均分。 */
    average: grab('算术平均分'),
    weightedMean: grab('加权平均分'),
    /** GPA。 */
    gpaAll: grab('GPA\\(全部\\)'),
    gpaExam: grab('GPA\\(考试课\\)'),
    /** 学分统计。 */
    examCredit: grab('∑考试课学分绩'),
    examCreditTotal: grab('∑考试课学分数'),
    failedCredit: grab('考查课不及格学分数'),
    termCount: grab('计算学期数'),
    source: 'xfj',
    updatedAt: new Date().toISOString(),
    message: '',
  };
}

/* --------------------------------------------------------------- 成绩分项 */

/**
 * 从成绩列表页解析出「明细弹窗」的调用参数。
 *
 * 列表每行的操作列是一个 div，onclick 里带着三个 id：
 *   queryCjView('10611296','2026-2027-1-22PH32027-001','1000396636')
 * 分别对应 `id` / `rwh`（任务号）/ `jhh`。
 *
 * 这三个参数**只能从页面上拿**，没有别的地方能算出来，所以必须解析 onclick。
 * 同一门课在不同学期是不同任务号，所以键用「课程名 + 学年学期」。
 *
 * @param {string} html
 * @returns {Map<string, {id: string, rwh: string, jhh: string}>}
 */
export function parseScoreDetailLinks(html) {
  const map = new Map();
  const plain = String(html).replace(/<!--[\s\S]*?-->/g, '');
  const rows = [...plain.matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/gi)].map((m) => m[1]);

  for (const row of rows) {
    const call = row.match(/queryCjView\(\s*'([^']*)'\s*,\s*'([^']*)'\s*,\s*'([^']*)'\s*\)/i);
    if (call === null) continue;
    const cells = [...row.matchAll(/<(?:td|th)\b[^>]*>([\s\S]*?)<\/(?:td|th)>/gi)].map((m) => text(m[1]));
    // 列顺序：序号 / 学年学期 / 开课院系 / 课程代码 / 课程名称 …
    const term = cells[1] ?? '';
    const name = cells[4] ?? '';
    if (name === '' || term === '') continue;
    map.set(`${name}|${term}`, { id: call[1], rwh: call[2], jhh: call[3] });
  }
  return map;
}

/**
 * 解析一门课的明细弹窗，抽出各分项得分。
 *
 * 页面结构是两列一对的表格：
 *   <th>平时作业：</th><td>权重…[10.0%]，满分[10.0]</td>
 *   <th>本项得分：</th><td>10（折算分数：10.0）</td>
 *
 * 所以按「表头 → 值」成对读，遇到「本项得分」就归给上一个项目名。
 *
 * 返回 `{midterm, final, components}`：
 * - `midterm` / `final` 是**识别出来的**期中、期末成绩（原始分数，不是折算分）；
 * - `components` 是完整分项清单，页面能展开看每一项。
 *
 * @param {string} html
 * @returns {{midterm: string, final: string, components: Array<{name: string, weight: string, score: string, weighted: string}>}}
 */
export function parseScoreDetail(html) {
  const plain = String(html).replace(/<!--[\s\S]*?-->/g, '');
  const pairs = [...plain.matchAll(/<th\b[^>]*>([\s\S]*?)<\/th>\s*<td\b[^>]*>([\s\S]*?)<\/td>/gi)]
    .map((m) => ({ key: text(m[1]).replace(/[：:]\s*$/, '').trim(), value: text(m[2]) }));

  const components = [];
  let pending = null;
  for (const pair of pairs) {
    if (pair.key === '本项得分') {
      if (pending !== null) {
        const score = pair.value.match(/^\s*([\d.]+)/);
        const weighted = pair.value.match(/折算分数[：:]\s*([\d.]+)/);
        components.push({
          name: pending.name,
          weight: pending.weight,
          score: score === null ? '' : score[1],
          weighted: weighted === null ? '' : weighted[1],
        });
        pending = null;
      }
      continue;
    }
    const weight = pair.value.match(/\[([\d.]+)%\]/);
    if (weight !== null) {
      pending = { name: pair.key, weight: weight[1] };
    }
  }

  /** 项目名里含「期末」的就是期末成绩，含「期中」的是期中成绩。 */
  const find = (keyword) => {
    const hit = components.find((c) => c.name.includes(keyword));
    return hit === undefined ? '' : hit.score;
  };

  return {
    midterm: find('期中'),
    final: find('期末'),
    components,
  };
}

/**
 * 并发抓取全部分项成绩。
 *
 * 54 门课串行要 5 秒以上，并发 8 路实测 150ms —— 导入本来就慢，
 * 这点不能省。上限压在 8 是为了不给教务添麻烦（再多也快不了）。
 *
 * @param {object} jar
 * @param {string} base
 * @param {string} listHtml 成绩列表页（含 onclick 参数）
 * @returns {Promise<Map<string, object>>}
 */
async function fetchScoreDetails(jar, base, listHtml) {
  const links = parseScoreDetailLinks(listHtml);
  const out = new Map();
  if (links.size === 0) return out;

  const entries = [...links.entries()];
  const CONCURRENCY = 8;
  let cursor = 0;

  async function worker() {
    while (cursor < entries.length) {
      const [key, args] = entries[cursor++];
      const path = `/cjcx/queryCjxxView?id=${encodeURIComponent(args.id)}`
        + `&rwh=${encodeURIComponent(args.rwh)}`
        + `&jhh=${encodeURIComponent(args.jhh)}`;
      try {
        const response = await request(jar, base, path);
        if (response.status !== 200) continue;
        const parts = parseScoreDetail(response.body);
        // 一个分项都没有的课（纯考查课）不写，避免给每条都塞空字段。
        if (parts.components.length === 0) continue;
        out.set(key, parts);
      } catch {
        // 单门课明细失败不影响整体：列表里的总分仍然是对的。
      }
    }
  }

  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, entries.length) }, worker));
  return out;
}

/**
 * 读学分绩汇总：全部学期 + 每个学期各一份。
 *
 * 为什么要查两次：
 * - 用户要「直接显示总学分绩和排名」→ 需要全部学期的汇总；
 * - 用户要「切换学期看不同学期的成绩」→ 需要每个学期自己的学分绩与排名。
 *
 * 学期代码取自学分绩页自己的下拉框（`pageXnxqks`），而不是课表页的 xnxq ——
 * 两者格式一样，但下拉框里才包含寒假/暑假这种课表页没有的学期。
 *
 * **只查真的有成绩的学期**：下拉框里有 81 个学期（含 2001 年的），
 * 全查一遍是 81 次串行请求，十几秒白等。调用方把成绩里出现过的
 * 学期名传进来，只对这些学期查询即可 —— 没成绩的学期本来也不会有汇总。
 *
 * @param {object} jar
 * @param {string} base
 * @param {string[]} wantedTerms 有成绩的学期名，如 ['2026秋季', '2024秋季']
 * @returns {Promise<object|null>}
 */
async function fetchScoreSummary(jar, base, wantedTerms = []) {
  const post = (form) => request(jar, base, '/xfj/queryListXfj', { method: 'POST', form });

  /** 区间留空 = 全部学期。 */
  const overall = await post('pageXnxqks=&pageXnxqjs=&pageKcmc=').catch(() => null);
  if (overall === null || overall.status !== 200) return null;

  const summary = parseScoreSummary(overall.body);
  if (summary === null) return null;

  /**
   * 下拉框的 value 是查询参数（2026-20271），label 是可读名（2026秋季）。
   * 页面上有**两个**下拉框（起、止），每个 option 会出现两次，按 code 去重。
   */
  const byLabel = new Map();
  for (const m of overall.body.matchAll(
    /<option[^>]*value=["']([\d-]+)["'][^>]*>([^<]*)<\/option>/gi,
  )) {
    const code = m[1].trim();
    const label = m[2].trim();
    if (code === '' || label === '' || byLabel.has(label)) continue;
    byLabel.set(label, code);
  }

  const wanted = new Set(wantedTerms);
  const todo = [...byLabel.entries()]
    .filter(([label]) => wanted.size === 0 || wanted.has(label))
    .map(([label, code]) => ({ code, label }));

  /** 并发 6 路：14 个学期串行要 1.5 秒，并发后基本无感。 */
  const terms = [];
  let cursor = 0;
  async function worker() {
    while (cursor < todo.length) {
      const row = todo[cursor++];
      const response = await post(
        `pageXnxqks=${encodeURIComponent(row.code)}&pageXnxqjs=${encodeURIComponent(row.code)}&pageKcmc=`,
      ).catch(() => null);
      if (response === null || response.status !== 200) continue;
      const one = parseScoreSummary(response.body);
      // 计算学期数 0 = 这学期没有可统计的成绩，跳过。
      if (one === null || one.termCount === '0') continue;
      terms.push({
        code: row.code,
        label: row.label,
        weightedAverage: one.weightedAverage,
        rank: one.rank,
        rankPosition: one.rankPosition,
        rankTotal: one.rankTotal,
        average: one.average,
        weightedMean: one.weightedMean,
        gpaAll: one.gpaAll,
        gpaExam: one.gpaExam,
        examCredit: one.examCredit,
        examCreditTotal: one.examCreditTotal,
        failedCredit: one.failedCredit,
      });
    }
  }
  await Promise.all(Array.from({ length: Math.min(6, todo.length) }, worker));

  /** 学期按代码倒序（新的在前），和成绩表的排序保持一致。 */
  terms.sort((a, b) => b.code.localeCompare(a.code));

  return { ...summary, terms };
}

/* --------------------------------------------------------------- 抓取 */

/**
 * 用给定的 Cookie 抓一次教务数据。
 *
 * 失败不抛异常，回 `{ ok: false, reason, message }` —— 会话过期是要用户
 * 重新登录的状态，不是程序错误。
 *
 * **按校区分派**：深圳与威海各有自己的接口与判据（见
 * `registrar-shenzhen.js` / `registrar-weihai.js`），但它们与本部共用同一份
 * 返回契约，所以上层的「要不要拉浏览器」「怎么合并」「怎么预览」都不用分叉。
 *
 * 三个校区的共同保证（这里的返回值一律满足）：
 * - `reason` 只出现在固定词表里：`no-cookie` / `gateway-login` /
 *   `session-expired` / `network-error` / `http-error`；
 * - 课程 / 考试的时间字段已按**该校区自己的作息**重算过；
 * - `jar` 是这一串请求结束后的最终 Cookie（网关会轮换，回存它才有用）。
 *
 * @param {{cookies: Array<object>, campus: string, term?: string, want?: object}} options
 * @returns {Promise<object>}
 */
export async function fetchRegistrar(options) {
  const campus = normalizeCampus(options.campus ?? 'benbu');
  const result = await fetchByCampus(campus, options);
  return normalizeResult(result, campus, options);
}

/**
 * 分派到具体校区。
 * @param {string} campus
 * @param {object} options
 */
async function fetchByCampus(campus, options) {
  if (campus === 'shenzhen') {
    return fetchShenzhen({ ...options, campus });
  }
  if (campus === 'weihai') {
    /**
     * 威海的课表解析直接复用本文件那份 —— 两校区旧版教务是同一张表。
     * 传函数而不是复制代码：改一处两边都对，不会只修好一半。
     */
    return fetchWeihai({ ...options, campus }, parseTimetable);
  }
  return fetchBenbu(campus, options);
}

/**
 * 校区无关的收尾：时间按校区作息重算 + 学期标签补齐。
 *
 * 为什么不放在各校区里各算一遍：深圳的课表解析器拿到的 `KSJC/JSJC` 是两个数，
 * 威海的 HTML 解析器拿到的也是节次 —— 两边的「几点到几点」都该由
 * **同一个节次表**给出。集中在这里算，就没有「深圳用本部作息」这种错法。
 *
 * @param {object} result
 * @param {string} campus
 * @param {object} options
 */
function normalizeResult(result, campus, options) {
  if (result === null || typeof result !== 'object') return result;
  if (result.ok !== true) return result;

  const wanted = String(options.term ?? '');
  const terms = Array.isArray(result.terms) ? result.terms : [];
  // 指定学期但校区没给这一项（比如深圳的学期代码格式不同）：如实说明，不硬套。
  if (wanted !== '' && terms.length > 0 && result.term !== wanted) {
    result.warnings = [...(result.warnings ?? []),
      `请求的学期 ${wanted} 在该校区的学期列表里不存在，已改用 ${result.term}。`];
  }

  retime(result.courses, campus, 'course');
  retime(result.exams, campus, 'exam');

  result.campus = campus;
  result.campusLabel = CAMPUS_PROFILES[campus]?.label ?? campus;
  return result;
}

/**
 * 本部（本科 + 研究生）：旧版 HTML 教务。
 *
 * @param {string} campus
 * @param {object} options
 */
async function fetchBenbu(campus, options) {
  const base = resolveBase(campus, options.cookies);
  const want = { timetable: true, exams: true, scores: true, ...(options.want ?? {}) };

  if (!Array.isArray(options.cookies) || options.cookies.length === 0) {
    return { ok: false, reason: 'no-cookie', message: '没有会话 Cookie，请先登录。' };
  }

  // 第二个参数是「本轮请求的目标域」：网关下发的 Set-Cookie 常常不带 Domain，
  // 按它补上才能让回存的会话在下次读取时通过域校验（见 Jar 构造函数）。
  const jar = new Jar(options.cookies, new URL(base).hostname);

  const probe = await request(jar, base, '/kbcx/queryGrkb', {
    method: 'POST',
    form: `fhlj=${encodeURIComponent('kbcx/queryGrkb')}`,
  });

  /**
   * 连不上 ≠ 会话失效。
   *
   * 这是纯**网站直连探测**：不查网卡、不看进程、不问 VPN 客户端，
   * 只发一个 HTTP 请求看能不能通。通不了就如实说「连不上」，
   * 让用户去查网络/VPN，而不是被误导成「重新登录」。
   */
  if (probe.gateway === 'network-error') {
    return {
      ok: false,
      reason: 'network-error',
      message: `连不上教务（${probe.detail ?? '网络不可达'}）。请检查网络或 VPN 是否已连接。`,
      detail: probe.detail ?? '',
      cookies: jar.size,
    };
  }
  if (probe.gateway === 'need-login') {
    return { ok: false, reason: 'gateway-login', message: 'iVPN/aTrust 网关判定未登录，请重新登录一次。', cookies: jar.size };
  }
  if (probe.gateway === 'session-expired') {
    return { ok: false, reason: 'session-expired', message: '教务会话已失效（返回「页面过期」），请重新登录。', cookies: jar.size };
  }
  if (probe.status !== 200) {
    return { ok: false, reason: 'http-error', message: `教务返回 HTTP ${probe.status}。可能是网关或网络问题。`, cookies: jar.size };
  }

  const terms = parseTerms(probe.body);
  const term = options.term && options.term !== ''
    ? options.term
    : (terms.find((row) => row.current)?.code ?? terms[0]?.code ?? '');

  const courses = want.timetable ? parseTimetable(probe.body) : [];
  const result = {
    ok: true,
    reason: 'ok',
    message: '联网导入成功',
    campus,
    base,
    term,
    terms,
    courses,
    exams: [],
    scores: [],
    cookies: jar.size,
    /** 抓的过程中教务下发了新 Cookie，调用方可以回存。 */
    jar: jar.export(),
  };

  /**
   * 考试：**照 HITA Android / Aura 的方式查三种类型**。
   *
   * `kssjd` 是「考试时间段」：01 期末 / 02 期中 / 03 补考。
   * 三次独立请求，各自可能成功或失败 —— 不能因为「期中」没发布就把
   * 「期末」一起丢掉，也不能把解析失败当成「你没有考试」。
   *
   * 请求方法：本部用 GET；若返回 405（明确的方法拒绝）再降级成 POST。
   * 这是 HITA_NEXT 实测出来的：Android 用 GET，Aura 用 POST，两种都得支持。
   */
  if (want.exams) {
    const KINDS = [['01', '期末'], ['02', '期中'], ['03', '补考']];
    const seenExam = new Set();
    const failedTypes = [];
    let lastError = null;
    let recognized = 0;

    for (const [code, label] of KINDS) {
      const query = `/kscx/queryKcForXs1?xnxq=${encodeURIComponent(term)}&kssjd=${code}`;
      try {
        let response = await request(jar, base, query);
        if (response.status === 405) {
          // 只对「方法不允许」这一种明确拒绝重试 POST，别的错误重试没意义。
          response = await request(jar, base, '/kscx/queryKcForXs1', {
            method: 'POST',
            form: `xnxq=${encodeURIComponent(term)}&kssjd=${code}`,
          });
        }

        /**
         * 会话/网关层面的失败要立刻中止。
         *
         * 三种类型查三次，如果会话没了，后面两次也一定失败 ——
         * 继续跑只会把「需要重新登录」淹没成「你没考试」。
         */
        if (response.gateway === 'need-login' || response.gateway === 'session-expired') {
          return {
            ok: false,
            reason: response.gateway === 'need-login' ? 'gateway-login' : 'session-expired',
            message: response.gateway === 'need-login'
              ? 'iVPN/aTrust 网关判定未登录，请重新登录一次。'
              : '教务会话已失效（返回「页面过期」），请重新登录。',
            cookies: jar.size,
          };
        }
        if (response.gateway === 'network-error') {
          return {
            ok: false,
            reason: 'network-error',
            message: `连不上教务（${response.detail ?? '网络不可达'}）。请检查网络或 VPN 是否已连接。`,
            detail: response.detail ?? '',
            cookies: jar.size,
          };
        }
        if (response.status !== 200) {
          failedTypes.push(label);
          lastError = `HTTP ${response.status}`;
          continue;
        }

        const rows = parseExams(response.body, label);
        /**
         * `null` = 页面结构认不出，**不是**「没有考试」。
         *
         * 这种情况必须记进 failedTypes，让用户看到「期末查询失败」，
         * 而不是悄悄显示 0 场 —— 那会让人以为教务没发布考试安排。
         */
        if (rows === null) {
          failedTypes.push(label);
          lastError = '页面结构无法识别';
          continue;
        }

        recognized++;
        for (const row of rows) {
          /**
           * 类型由**查询的 `kssjd`** 决定，不看行内「考试时间段」。
           *
           * 教务这一列不可靠：期中场次也可能写成「期末」，行内优先会把期中考
           * 统一标成期末（issue #5）。`parseExams` 已经按 `label` 覆盖过，
           * 这里只用类型做去重键的一部分。
           */
          const key = `${row.name}|${row.date}|${row.start}|${row.room}|${row.type}`;
          if (seenExam.has(key)) continue;
          seenExam.add(key);
          result.exams.push(row);
        }
      } catch (error) {
        failedTypes.push(label);
        lastError = String(error?.message ?? error);
      }
    }

    /**
     * 三种全失败才抛错；部分失败只记 warning。
     *
     * 但「全部认不出」和「全部为空」要区分：
     * recognized === 0 说明一次都没解析成功，这是解析问题，不是没考试。
     */
    if (recognized === 0 && failedTypes.length === KINDS.length) {
      result.warnings = [...(result.warnings ?? []),
        `考试查询失败（${failedTypes.join('、')}）：${lastError ?? '未知原因'}。这不代表你没有考试。`];
    } else if (failedTypes.length > 0) {
      result.warnings = [...(result.warnings ?? []),
        `考试查询部分失败：${failedTypes.join('、')}。列出的考试可能不完整。`];
    }

    // 按时间排序，解析不出时间的排最后 —— 但保留可见。
    result.exams.sort((a, b) => {
      const left = `${a.date}${a.start}`;
      const right = `${b.date}${b.start}`;
      if (a.date === '' && b.date !== '') return 1;
      if (b.date === '' && a.date !== '') return -1;
      return left.localeCompare(right);
    });
  }

  if (want.scores) {
    /**
     * 成绩：**一次抓全部学期**，页面再按学期切换。
     *
     * 三条关键事实（都是实测出来的，写错一条就白读）：
     *
     * 1. 必须 POST 且参数齐：
     *      pageXnxq   学期代码，**留空 = 全部学期**
     *      pageBkcxbj 课程类别：本科 0 / 重修 2
     *      pageSfjg   是否合格筛选，空 = 全部
     *      pageKcmc   课程名筛选，空 = 全部
     *    少一个参数就回空表 —— 早期版本就是漏了后三个，成绩一直是 0 条。
     *
     * 2. 结果是**分页的**，默认 pageSize=20。不翻页只会拿到最近 20 门，
     *    而「总学分绩」这种汇总必须基于全部课程，所以必须翻到底。
     *
     * 3. 每门课的「期中 / 期末」分项不在列表里，在明细弹窗
     *    `/cjcx/queryCjxxView?id=&rwh=&jhh=`。参数只能从列表行的
     *    `queryCjView(...)` onclick 里拿，所以要先解析列表再并发抓明细。
     */
    const allScores = [];
    const seenScore = new Set();

    const collect = (body) => {
      for (const row of parseScores(body)) {
        const key = `${row.name}|${row.term ?? ''}|${row.score ?? ''}`;
        if (seenScore.has(key)) continue;
        seenScore.add(key);
        allScores.push(row);
      }
    };

    /** 先问一页，从分页表单里读 pageCount，再按它翻。 */
    const scoreParams = (page) => [
      'pageXnxq=',
      'pageBkcxbj=0',
      'pageSfjg=',
      'pageKcmc=',
      `pageNo=${page}`,
      'pageSize=200',
      'pageCount=1',
    ].join('&');

    const first = await request(jar, base, '/cjcx/queryQmcj', {
      method: 'POST',
      form: scoreParams(1),
    });
    if (first.status === 200) {
      collect(first.body);
      /**
       * pageSize 直接给 200 时教务多半会忽略、仍按 20 条一页返回，
       * 所以仍然要读 pageCount 把剩下的页翻完（实测 54 门 / 3 页）。
       */
      const pageCount = Number((first.body.match(/name=["']pageCount["'][^>]*value=["'](\d+)["']/i) ?? [])[1] ?? 0);
      const pages = Number.isFinite(pageCount) ? Math.min(pageCount, 30) : 1;
      for (let page = 2; page <= pages; page++) {
        const next = await request(jar, base, '/cjcx/queryQmcj', {
          method: 'POST',
          form: scoreParams(page),
        });
        if (next.status !== 200) break;
        collect(next.body);
      }
    }
    result.scores = allScores;

    /**
     * 分项成绩（期中 / 期末 / 平时…）：逐门抓明细。
     *
     * 明细页给的是一张「项目 → 权重 → 本项得分」的表，例如：
     *   平时作业：权重[10%]，满分[10]   本项得分：10（折算 10.0）
     *   期末考试：权重[70%]，满分[80]   本项得分：52（折算 45.5）
     *
     * 只有 34/54 门有分项（其余是考查课/实践课，直接给总评），
     * 没有就是没有 —— 不补 0，页面上显示「—」。
     *
     * **每条都要补齐三个字段**（哪怕是空数组 / 空串）：写库走的是内存对象，
     * 不经过 normalizeScore，漏字段会让界面上 `row.components.length` 直接抛错。
     */
    const details = await fetchScoreDetails(jar, base, first.status === 200 ? first.body : '');
    result.scores = result.scores.map((row) => {
      const parts = details.get(`${row.name}|${row.term ?? ''}`);
      return {
        ...row,
        midterm: parts?.midterm ?? '',
        final: parts?.final ?? '',
        components: parts?.components ?? [],
      };
    });

    /**
     * 学分绩页：**这是唯一给「平均学分绩 + 专业排名」的地方**。
     *
     * 两个层次都要：
     * - 区间留空 = 全部学期 → 总学分绩、总排名（用户要「直接读取显示总学分绩和排名」）；
     * - 每个学期单独查一次 → 切到某学期时能看到那学期的学分绩与排名。
     *
     * 学期代码不能直接拿 `parseTerms` 的（那是课表页的 xnxq），
     * 学分绩页自己的下拉框才是对的；但两边格式一致（如 2026-20271），
     * 所以直接用成绩列表里出现的学期去反查。
     */
    const summary = await fetchScoreSummary(
      jar, base, [...new Set(result.scores.map((row) => row.term ?? '').filter((t) => t !== ''))],
    );
    if (summary !== null) result.scoreSummary = summary;
  }

  /**
   * 实验课（仅本部）：在 sjjx 与 eelab 两套系统里，不在 /kbcx/queryGrkb 里。
   *
   * 这是加分项：任一套拿不到都只是少几门课，不该让整个导入失败 ——
   * 所以失败只收进 `warnings`，`ok` 仍是 true。
   *
   * 深圳与威海没有这两套系统（`campusFeatures().experiments === false`），
   * 直接跳过而不是去请求一个必然 404 的地址 —— 那会在预览里挂一条
   * 「实验课读取异常」的无用警告，让用户以为导入有问题。
   */
  if (want.experiments !== false && campusFeatures(campus).experiments) {
    const experiment = await fetchExperiments({
      cookies: options.cookies,
      campus,
      jwtsBase: base,
    }).catch((error) => ({ courses: [], warnings: [`实验课读取异常：${String(error?.message ?? error)}`] }));

    if (experiment.courses.length > 0) {
      // 实验课与理论课合并去重：同名同星期同节次视为同一门。
      const seen = new Set(result.courses.map((c) => `${c.name}|${c.dayOfWeek}|${c.beginSection}`));
      for (const course of experiment.courses) {
        const key = `${course.name}|${course.dayOfWeek}|${course.beginSection}`;
        if (seen.has(key)) continue;
        seen.add(key);
        result.courses.push(course);
      }
    }
    result.experimentCourses = experiment.courses.length;
    /**
     * 实验课按课程分类计数。
     *
     * sjjx 一张表里混了三门课：大学物理实验、光电实验、3D 打印综合实践。
     * 只说「25 门实验」会让人以为物理实验有 25 门 —— 实际是 18 + 2 + 5。
     * 分类依据见 `classifyExperiment`。
     */
    result.experimentKinds = countExperimentKinds(experiment.courses);
    result.warnings = experiment.warnings;
  }

  return result;
}

/**
 * 威海的成绩解析复用本文件那份。
 *
 * 两校区是同一个 `/cjcx/queryQmcj` 页面结构，所以不复制代码：
 * `registrar-weihai.js` 通过这个注入点拿到 `parseScores`。
 * 在模块加载时注册一次，之后两边永远是同一份实现。
 */
setScoreParser(parseScores);

/** 导出课程/考试解析器，供深圳与威海复用（它们各自只补自己的形状差异）。 */
export { parseTimetable as parseTimetableHtml };

