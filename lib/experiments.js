/**
 * dsh-hita · 实验课程（本部 sjjx + eelab）
 *
 * 教务的「课表」接口 `/kbcx/queryGrkb` 只给**理论课**，实验课在另外两套系统里：
 *
 *   1. **实验教学管理系统（sjjx）**
 *      http://sjjx-hit-edu-cn.vpn.hit.edu.cn:1080
 *      不是直接登录，要先走教务的桥接：`/loginsysj/loginSygl`
 *      （教务会给 sjjx 签一张票，sjjx 用自己的 JSESSIONID 认人）。
 *      课表接口：`/xskb/queryXszkb`
 *
 *   2. **电子实验系统（eelab）**
 *      http://eelabinfo-hit-edu-cn.vpn.hit.edu.cn:1080
 *      先访问 `/api/cas/loginSuccess` 建立会话，再用
 *      `/api/cas/login?sf_request_type=ajax` 换 token，
 *      最后带 `VcTchToken` 头请求 `/api/stu/viewCKKB?sf_request_type=ajax`。
 *
 * 两套系统各有自己的 JSESSIONID，**绝不能覆盖教务的**：同名 Cookie 混用会让
 * 教务认不出会话（这正是之前「页面过期」的成因之一）。所以这里每个系统
 * 单独持有一份 cookie jar。
 *
 * 参考实现：HIT-A/HITA_NEXT 的 `BenbuExperimentService` 与
 * `BenbuExperimentParser`（ArkTS），以及其对齐的 HITA_Android（Kotlin）。
 */

import { newId, PALETTE, SECTION_TIMES } from './store.js';
import { sectionOfClock } from './schedule.js';
import { campusFeatures } from './campuses.js';

/** 各系统的基址。 */
export const EXPERIMENT_BASES = {
  sjjx: 'http://sjjx-hit-edu-cn.vpn.hit.edu.cn:1080',
  eelab: 'http://eelabinfo-hit-edu-cn.vpn.hit.edu.cn:1080',
};

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36';
const TIMEOUT_MS = 20000;

/**
 * 实验课归属哪一类。
 *
 * 为什么要分：sjjx 一张表里其实混了**三门不同课程**的实验安排 ——
 * 大学物理实验、光电信息科学与工程实验、3D 打印综合实践。它们在教务里
 * 是分开的课，只是排课界面把它们画在同一张格子表里。混在一起看会误以为
 * 「实验课有 25 门」，实际是 18 + 2 + 5。
 *
 * sjjx 页面**没有院系字段**，所以只能按课程名与教室判断。两条规则：
 *
 * 1. 教室在**土木科研楼** → 3D 打印综合实践（支旭东那 5 门：
 *    设计课-1/2、打印实操-1/2、理论课-1）。这条最可靠：
 *    物理实验都在明德楼负一层或 L7xx，光电实验也在明德楼。
 * 2. 课程名以**「光电」**开头 → 光电信息科学与工程实验
 *    （光电信号检测及应用实验、光电探测器特性及应用实验）。
 *
 * 剩下的一律算大学物理实验。规则的依据是实测数据，不是猜的：
 * 25 门里 5 门在土木科研楼、2 门名字带「光电」、其余 18 门正好是
 * 大学物理实验的排法（明德楼负一层 127-* 与 L71x）。
 *
 * @param {{name?: string, classroom?: string}} course
 * @returns {'physics'|'optoelectronics'|'practice3d'}
 */
export function classifyExperiment(course) {
  const classroom = String(course?.classroom ?? '');
  const name = String(course?.name ?? '');
  if (/土木/.test(classroom)) return 'practice3d';
  if (/^光电/.test(name)) return 'optoelectronics';
  return 'physics';
}

/** 分类的中文名，界面与自检共用一份，避免两处说法不一致。 */
export const EXPERIMENT_KINDS = {
  physics: '大学物理实验',
  optoelectronics: '光电实验',
  practice3d: '3D 打印实践',
};

/** 教务返回「未登录」的提示语。 */
const LOGIN_EXPIRED = /页面过期|请重新登录/;

/**
 * 一个极简 cookie 罐，按 name 存。
 *
 * 实验系统之间不共享 cookie，所以每个系统各持一份；
 * 同名覆盖是安全的 —— 因为它们**不会**和教务的 jar 混在一起。
 */
class MiniJar {
  constructor(initial = []) {
    this.map = new Map();
    for (const c of initial) {
      const name = String(c?.name ?? '').trim();
      if (name !== '') this.map.set(name, String(c?.value ?? ''));
    }
  }

  header() {
    return [...this.map.entries()].map(([n, v]) => `${n}=${v}`).join('; ');
  }

  absorb(response) {
    const list = typeof response.headers.getSetCookie === 'function' ? response.headers.getSetCookie() : [];
    for (const line of list) {
      const pair = line.split(';')[0];
      const eq = pair.indexOf('=');
      if (eq <= 0) continue;
      const name = pair.slice(0, eq).trim();
      const value = pair.slice(eq + 1).trim();
      if (name === 'name' && value === 'value') continue;
      this.map.set(name, value);
    }
  }

  get(name) {
    return this.map.get(name) ?? '';
  }
}

/**
 * 带 cookie 的 GET，自动跟随重定向并维护 cookie。
 *
 * 为什么手写而不是用 fetch 的 redirect: follow：实验系统的 SSO 是
 * 网关 + CAS 的多跳，每一跳都会 Set-Cookie，必须自己接住。
 *
 * @param {MiniJar} jar
 * @param {string} url
 * @param {object} [options]
 * @returns {Promise<{status: number, body: string, finalUrl: string}>}
 */
async function fetchWithJar(jar, url, options = {}) {
  const deadline = Date.now() + (options.timeoutMs ?? TIMEOUT_MS);
  let target = url;
  let method = options.method ?? 'GET';
  let body = options.body;

  for (let hop = 0; hop < 8; hop++) {
    const remaining = deadline - Date.now();
    if (remaining <= 0) break;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), Math.min(remaining, TIMEOUT_MS));
    let response;
    try {
      response = await fetch(target, {
        method,
        signal: controller.signal,
        redirect: 'manual',
        headers: {
          'user-agent': UA,
          accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
          'accept-language': 'zh-CN,zh-Hans;q=0.9',
          'upgrade-insecure-requests': '1',
          ...(jar.header() === '' ? {} : { cookie: jar.header() }),
          ...(options.headers ?? {}),
        },
        ...(body === undefined ? {} : { body }),
      });
    } finally {
      clearTimeout(timer);
    }
    jar.absorb(response);

    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get('location') ?? '';
      if (location === '') return { status: response.status, body: '', finalUrl: target };
      target = new URL(location, target).toString();
      if (response.status === 303 || ((response.status === 301 || response.status === 302) && method !== 'GET')) {
        method = 'GET';
        body = undefined;
      }
      continue;
    }
    return { status: response.status, body: await response.text(), finalUrl: target };
  }
  return { status: 0, body: '', finalUrl: target };
}

/* ------------------------------------------------------- sjjx 实验教学 */

/**
 * 读实验教学管理系统（sjjx）的课表。
 *
 * 必须先从教务桥接过去：`/loginsysj/loginSygl` 是教务给 sjjx 签票的入口。
 * 直接访问 sjjx 会因为「没有从教务来」而被拒。
 *
 * @param {{cookies: Array<object>, campus: string, jwtsBase: string}} options
 * @returns {Promise<{ok: boolean, courses: Array<object>, reason?: string, message?: string}>}
 */
export async function fetchSjjxCourses({ cookies, jwtsBase }) {
  // sjjx 用自己的会话：只带教务的 JSESSIONID 会让它认错人，所以从空的开始。
  const jar = new MiniJar();

  // 1) 走教务桥接。这一步由教务发起，所以要带教务的 cookie。
  const bridgeJar = new MiniJar(cookies);
  const bridge = await fetchWithJar(bridgeJar, `${jwtsBase}/loginsysj/loginSygl`, {
    timeoutMs: 12000,
  }).catch(() => null);

  if (bridge === null || bridge.status !== 200) {
    return {
      ok: false,
      courses: [],
      reason: 'bridge-failed',
      message: `教务桥接失败（status=${bridge?.status ?? '网络错误'}）`,
    };
  }
  // 桥接过程中 sjjx 会下发它自己的 JSESSIONID；把它接过来。
  for (const [name, value] of bridgeJar.map.entries()) {
    jar.map.set(name, value);
  }

  // 2) 用桥接得到的会话请求 sjjx 课表。
  const response = await fetchWithJar(jar, `${EXPERIMENT_BASES.sjjx}/xskb/queryXszkb`, {
    timeoutMs: 20000,
  }).catch(() => null);

  if (response === null || response.status !== 200) {
    return {
      ok: false,
      courses: [],
      reason: 'http-error',
      message: `实验系统请求失败（status=${response?.status ?? '网络错误'}）`,
    };
  }
  if (LOGIN_EXPIRED.test(response.body)) {
    return {
      ok: false,
      courses: [],
      reason: 'session-expired',
      message: '实验教学系统会话未建立（返回「页面过期」）。',
    };
  }
  if (!/\bdataTable\b/i.test(response.body)) {
    return {
      ok: false,
      courses: [],
      reason: 'no-table',
      message: '实验教学系统没有返回课表表格。',
    };
  }

  const courses = parseSjjxHtml(response.body);
  return { ok: true, courses };
}

/**
 * 解析 sjjx 的课表 HTML。
 *
 * 结构：`<table class="dataTable">`，行内单元格按「周一到周日」排列，
 * 与教务的 `addlist_01` 类似但不完全相同（没有「上午/下午」列）。
 * 这里复用一套宽松解析：先找表，再按行扫 7 个日期格。
 *
 * @param {string} html
 * @returns {Array<object>}
 */
/**
 * 解析 sjjx 的课表 HTML。
 *
 * **真实结构（2026-11-28 实测抓取）**：
 *
 *   <table class="dataTable">
 *   <tr><th>&nbsp;</th><th>星期一</th>…<th>星期日</th></tr>          ← 表头，8 格
 *   <tr><td>上午</td><td>第1,2节</td><td>…周一…</td>…<td>…周日…</td></tr>  ← 9 格
 *   <tr><td>上午</td><td>第3,4节</td>…
 *
 * 列结构：`[0]时段(上午/下午/晚上) [1]节次 [2..8]周一…周日`。
 * 早期版本把 `[1]节次` 当成课程名，于是解析出一堆「第1,2节」的假课。
 *
 * 单元格内容（一门课一段，用 `||` 分隔）：
 *
 *   高温超导实验|高波 [8周第1，2节] 上课形式[线下]明德楼负一层127-12，|8:00-11:45
 *   └─课程名──┘└教师┘└──周次节次──┘└───上课形式───┘└──教室──┘ └─时间─┘
 *
 * @param {string} html
 * @returns {Array<object>}
 */
export function parseSjjxHtml(html) {
  const source = String(html)
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1>/gi, '');

  const table = source.match(/<table\b[^>]*class\s*=\s*["'][^"']*\bdataTable\b[^"']*["'][^>]*>([\s\S]*?)<\/table>/i);
  if (table === null) return [];

  const rows = [...table[1].matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)].map((m) => m[1]);
  const courses = [];

  for (const row of rows) {
    // 表头行只有 `<th>`，跳过。
    if (!/<td\b/i.test(row)) continue;
    const cells = [...row.matchAll(/<(?:td|th)\b[^>]*>([\s\S]*?)<\/(?:td|th)>/gi)].map((m) => m[1]);
    if (cells.length < 8) continue;

    // 找节次列：内容形如「第1,2节」。找不到说明不是课表行。
    let slotIndex = -1;
    let rowBegin = 1;
    for (let i = 0; i < Math.min(3, cells.length); i++) {
      const t = plainText(cells[i]);
      const m = t.match(/第?\s*(\d+)\s*[,，]\s*(\d+)\s*节/);
      if (m !== null) {
        slotIndex = i;
        rowBegin = Number(m[1]);
        break;
      }
    }
    if (slotIndex < 0) continue;

    // 节次列右边连续 7 格是周一…周日。
    for (let day = 1; day <= 7; day++) {
      const cellIndex = slotIndex + day;
      if (cellIndex >= cells.length) break;
      const raw = cells[cellIndex];
      if (raw === undefined) continue;
      courses.push(...parseExperimentCell(raw, day, rowBegin));
    }
  }

  return dedupeExperiments(courses);
}

/**
 * 去掉重复的实验课。
 *
 * 真实数据里**同一门课会在多个节次行各出现一次** —— 例如「高温超导实验」
 * 在 `第1,2节` 行和 `第3,4节` 行都有，内容一样，只有标记里的节次不同。
 * 那不是两门课，是同一门课占了两段。
 *
 * 判据用「课程名 + 教师 + 周次 + 星期」：这四样相同就是同一门。
 * 节次取**最小**的那个作为起点，节数按出现次数累计（至少 2）。
 *
 * @param {Array<object>} courses
 * @returns {Array<object>}
 */
function dedupeExperiments(courses) {
  const byKey = new Map();
  for (const course of courses) {
    const key = `${course.name}|${course.teacher}|${course.dayOfWeek}|${(course.weeks ?? []).join(',')}`;
    const prev = byKey.get(key);
    if (prev === undefined) {
      byKey.set(key, course);
      continue;
    }
    // 同一门课：起点取小的，节数按两段跨度合并。
    const begin = Math.min(prev.beginSection, course.beginSection);
    const end = Math.max(prev.beginSection + prev.sectionCount, course.beginSection + course.sectionCount);
    prev.beginSection = begin;
    prev.sectionCount = Math.max(1, Math.min(12, end - begin));
  }
  return [...byKey.values()];
}

/** 去掉标签与实体，只留可读文本。 */
function plainText(html) {
  return String(html ?? '')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;?/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * 解析实验课的一个单元格。
 *
 * 典型内容：`大学物理实验<br>张三<br>1-8周<br>实验楼301`
 * 实验课通常不按节次排，而是给具体时间；拿不到节次就按 startTime 反推。
 *
 * @param {string} html
 * @param {number} day 1–7
 * @returns {Array<object>}
 */
/**
 * 解析实验课的一个单元格。
 *
 * **真实格式（实测）**：一个单元格里可能塞了**多门课**，每门课用
 * `[N周第M节]` 或 `[N周第M，K节]` 这样的标记分隔，课程名和教师挤在
 * 标记前面。例如：
 *
 *   张三 [3周第1，2节] 上课形式[理论] 正心603
 *   李四 [5周第3节] 上课形式[实验] 实验楼201
 *
 * 早期版本假设「一行一个课程名」，所以 18 门只解析出 3 门 ——
 * 因为它把整个单元格当成一门课，只认第一行的名字。
 *
 * 现在的做法照 HIT-A/HITA_NEXT 的 `BenbuExperimentParser.parseCell`：
 * 按 `[N周第M节]` 逐个匹配，每个匹配点往前取「课程名 + 教师」、
 * 往后取「上课形式 + 教室」。
 *
 * @param {string} html
 * @param {number} day 1–7
 * @param {number} [rowSection] 这一行的节次（没有具体时间时回退）
 * @returns {Array<object>}
 */
function parseExperimentCell(html, day, rowSection = 1) {
  /**
   * 真实单元格用 `||` 分隔多门课，每门课内部用 `|` 分隔字段：
   *
   *   |高温超导实验|高波 [8周第1，2节] 上课形式[线下]明德楼负一层127-12，|8:00-11:45||
   *   |全息干涉计量实验|乌大琨 [9周第1，2节] 上课形式[线下]L712，|8:00-11:45||
   *
   * 所以先把标签换成 `|`、实体清掉，再按 `||` 切段。
   * 空单元格是 `||`，切完得到空段，自然被过滤。
   */
  const normalized = String(html)
    .replace(/<[^>]+>/g, '|')
    .replace(/&nbsp;?/gi, ' ')
    .replace(/&amp;/gi, '&');

  const segments = normalized
    .split(/\|\s*\|/)
    .map((seg) => seg.replace(/\|/g, ' ').replace(/\s+/g, ' ').trim())
    .filter((seg) => seg !== '');

  if (segments.length === 0) return [];

  const courses = [];
  for (const segment of segments) {
    /**
     * 一段 = 一门课。形状：
     *   `课程名 教师 [N周第M，K节] 上课形式[线下]教室，时间`
     * 字段之间可能没有空格（`上课形式[线下]明德楼…`），所以按标记定位。
     */
    const mark = /\[\s*(\d+)\s*周\s*第\s*([\d，,\s]+?)\s*节\s*\]/.exec(segment);
    if (mark === null) continue;

    const weekNumber = Number(mark[1]);
    if (!Number.isInteger(weekNumber) || weekNumber < 1) continue;

    // 标记之前：`课程名 教师`。最后一个空格分开。
    const head = segment.slice(0, mark.index).trim();
    let name = head;
    let teacher = '';
    const split = head.lastIndexOf(' ');
    if (split > 0) {
      name = head.slice(0, split).trim();
      teacher = head.slice(split + 1).trim();
    }
    if (name === '') continue;

    // 标记之后：`上课形式[线下]教室，时间`
    const tail = segment.slice(mark.index + mark[0].length).trim();

    // 节次：`1，2` → begin=1, count=2
    const periods = mark[2].split(/[，,]/)
      .map((part) => Number(part.trim()))
      .filter((n) => Number.isInteger(n) && n > 0);
    const beginSection = periods.length > 0 ? Math.min(...periods) : Math.max(1, rowSection);
    const sectionCount = periods.length > 1
      ? Math.max(...periods) - beginSection + 1
      : 2;

    // 教室：`上课形式[线下]明德楼负一层127-12，8:00-11:45`
    // 取「上课形式[...]」之后、逗号之前那一段。
    let classroom = '';
    const locMatch = tail.match(/上课形式\s*\[[^\]]*\]\s*([^，,]+)/);
    if (locMatch !== null) {
      classroom = locMatch[1].trim();
    } else {
      const room = tail.match(/([\u4e00-\u9fa5A-Za-z0-9\-]{2,}(?:楼|室|馆|中心|实验室)[\u4e00-\u9fa5A-Za-z0-9\-]*)/);
      classroom = room === null ? '' : room[1];
    }

    // 时间：`8:00-11:45`
    const timeMatch = tail.match(/(\d{1,2}):(\d{2})\s*[-–~]\s*(\d{1,2}):(\d{2})/);
    const startTime = timeMatch === null ? '' : `${timeMatch[1].padStart(2, '0')}:${timeMatch[2]}`;
    const endTime = timeMatch === null ? '' : `${timeMatch[3].padStart(2, '0')}:${timeMatch[4]}`;

    courses.push({
      id: newId('c'),
      name,
      teacher,
      classroom,
      dayOfWeek: day,
      beginSection,
      sectionCount: Math.max(1, Math.min(12, sectionCount)),
      startTime: startTime === '' ? (SECTION_TIMES[beginSection - 1]?.[0] ?? '') : startTime,
      endTime: endTime === '' ? (SECTION_TIMES[beginSection - 1]?.[1] ?? '') : endTime,
      weeks: [weekNumber],
      color: PALETTE[(day + name.length) % PALETTE.length],
      note: '',
      source: 'sjjx',
    });
  }

  return courses;
}

/**
 * 老格式的兜底解析：`大学物理实验<br>张三<br>1-8周<br>实验楼301`。
 *
 * @param {string[]} lines 已清洗的文本行
 * @param {number} day
 * @param {number} rowSection
 * @returns {Array<object>}
 */
function parseExperimentCellLegacy(lines, day, rowSection) {
  const name = lines[0];
  if (name === '') return [];

  const rest = lines.slice(1);
  const isWeeksLine = (line) => /^[\[［]?[\d,\-–、\s]+[\]］]?\s*周/.test(line);
  const isTimeLine = (line) => /^\d{1,2}:\d{2}/.test(line);
  const isRoomLine = (line) => /(楼|室|馆|中心|实验室|校区)/.test(line);
  const teacher = rest.find((line) => !isWeeksLine(line) && !isTimeLine(line) && !isRoomLine(line)) ?? '';

  const detail = rest.join(' ');
  const weeks = parseWeeks(detail);
  const timeMatch = detail.match(/(\d{1,2}):(\d{2})\s*[-–~]\s*(\d{1,2}):(\d{2})/);
  const startTime = timeMatch === null ? '' : `${timeMatch[1].padStart(2, '0')}:${timeMatch[2]}`;
  const endTime = timeMatch === null ? '' : `${timeMatch[3].padStart(2, '0')}:${timeMatch[4]}`;
  const roomMatch = detail.match(/(?:周\s*)?([\u4e00-\u9fa5A-Za-z0-9\-]{2,}(?:楼|室|馆|中心|实验室)[\u4e00-\u9fa5A-Za-z0-9\-]*)/);
  const classroom = roomMatch === null ? '' : roomMatch[1];

  const beginSection = startTime === '' ? Math.max(1, rowSection) : sectionOfClock(startTime);

  return [{
    id: newId('c'),
    name,
    teacher,
    classroom,
    dayOfWeek: day,
    beginSection,
    sectionCount: 2,
    startTime: startTime === '' ? (SECTION_TIMES[beginSection - 1]?.[0] ?? '') : startTime,
    endTime: endTime === '' ? (SECTION_TIMES[beginSection - 1]?.[1] ?? '') : endTime,
    weeks: weeks.length > 0 ? weeks : Array.from({ length: 20 }, (_, i) => i + 1),
    color: PALETTE[(day + name.length) % PALETTE.length],
    note: '',
    source: 'sjjx',
  }];
}

/** 「1-8周」「[1-8]周」「1,3,5周」→ 数组。 */
function parseWeeks(text) {
  const match = String(text ?? '').match(/[\[［]?\s*([\d,\-–、]+)\s*[\]］]?\s*周/);
  if (match === null) return [];
  const odd = /单/.test(text);
  const even = /双/.test(text);
  const set = new Set();
  for (const part of match[1].split(/[,、]/)) {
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

/* ------------------------------------------------------ eelab 电子实验 */

/**
 * 读电子实验系统（eelab）的课表。
 *
 * 三步：
 *   1. `/api/cas/loginSuccess` 建立会话（拿 eelab 自己的 JSESSIONID）；
 *   2. `/api/cas/login?sf_request_type=ajax` 用 CAS 身份换 token；
 *   3. 带 `VcTchToken` 头请求 `/api/stu/viewCKKB?sf_request_type=ajax`。
 *
 * 第 2 步的 token 要够长（实测 ≥50 字符）才有效；太短说明没换成功。
 *
 * @param {{cookies: Array<object>}} options
 * @returns {Promise<{ok: boolean, courses: Array<object>, reason?: string, message?: string}>}
 */
export async function fetchEelabCourses({ cookies }) {
  const jar = new MiniJar();

  // 1) 建立 eelab 会话
  const bootstrap = await fetchWithJar(jar, `${EXPERIMENT_BASES.eelab}/api/cas/loginSuccess`, {
    timeoutMs: 12000,
  }).catch(() => null);
  if (bootstrap === null) {
    return { ok: false, courses: [], reason: 'http-error', message: '电子实验系统不可达。' };
  }
  if (jar.get('JSESSIONID') === '') {
    return {
      ok: false,
      courses: [],
      reason: 'no-session',
      message: '电子实验系统没有建立会话（未拿到 JSESSIONID）。',
    };
  }

  // 2) 换 token。这一步要把教务的 CAS 身份带过去。
  const casJar = new MiniJar(cookies);
  const tokenResponse = await fetchWithJar(
    casJar,
    `${EXPERIMENT_BASES.eelab}/api/cas/login?sf_request_type=ajax`,
    {
      method: 'POST',
      body: '',
      timeoutMs: 12000,
      headers: {
        accept: '*/*',
        'content-type': 'application/x-www-form-urlencoded',
        origin: EXPERIMENT_BASES.eelab,
        referer: `${EXPERIMENT_BASES.eelab}/login.html?t=suc`,
        'x-requested-with': 'XMLHttpRequest',
      },
    },
  ).catch(() => null);

  let token = '';
  if (tokenResponse !== null && tokenResponse.status === 200 && tokenResponse.body !== '') {
    try {
      const parsed = JSON.parse(tokenResponse.body);
      if (Number(parsed?.code) === 0 && typeof parsed?.data?.token === 'string') {
        token = parsed.data.token;
      }
    } catch { /* 不是 JSON 就当没拿到 */ }
  }
  if (token.length < 50) {
    return {
      ok: false,
      courses: [],
      reason: 'no-token',
      message: '电子实验系统没有换到 token，相关实验课可能缺失。',
    };
  }

  // 3) 取课表
  const response = await fetchWithJar(
    jar,
    `${EXPERIMENT_BASES.eelab}/api/stu/viewCKKB?sf_request_type=ajax`,
    {
      method: 'POST',
      body: '',
      timeoutMs: 15000,
      headers: {
        accept: '*/*',
        'content-type': 'application/x-www-form-urlencoded',
        origin: EXPERIMENT_BASES.eelab,
        referer: `${EXPERIMENT_BASES.eelab}/stu_ckkb.html`,
        'x-requested-with': 'XMLHttpRequest',
        VcTchType: 'stu',
        VcTchToken: token,
      },
    },
  ).catch(() => null);

  if (response === null || response.status !== 200) {
    return {
      ok: false,
      courses: [],
      reason: 'http-error',
      message: `电子实验系统请求失败（status=${response?.status ?? '网络错误'}）`,
    };
  }

  const courses = parseEelabJson(response.body);
  return { ok: true, courses };
}

/**
 * 解析 eelab 的 JSON 响应。
 *
 * 形状：`{ code: 0, data: [{ subjectName, classDate, startTime, endTime, teacher, address, labsName }] }`
 * 每条是一次**具体日期**的实验，需要换算成「星期 + 节次」才能进课表网格。
 *
 * @param {string} text
 * @returns {Array<object>}
 */
export function parseEelabJson(text) {
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    return [];
  }
  if (Number(parsed?.code) !== 0 || !Array.isArray(parsed?.data)) return [];

  const courses = [];
  for (const row of parsed.data) {
    const name = String(row?.subjectName ?? '').trim();
    const date = String(row?.classDate ?? '').trim();
    if (name === '' || !/^\d{4}-\d{2}-\d{2}$/.test(date)) continue;

    const day = new Date(`${date}T00:00:00`);
    if (Number.isNaN(day.getTime())) continue;
    // getDay(): 0=周日 → 我们的 7
    const dayOfWeek = day.getDay() === 0 ? 7 : day.getDay();

    const start = String(row?.startTime ?? '').trim();
    const end = String(row?.endTime ?? '').trim();
    if (!/^\d{1,2}:\d{2}/.test(start)) continue;
    const startTime = start.slice(0, 5).padStart(5, '0');
    const endTime = /^\d{1,2}:\d{2}/.test(end) ? end.slice(0, 5).padStart(5, '0') : startTime;

    const beginSection = sectionOfClock(startTime);
    let classroom = String(row?.address ?? '').trim();
    const labs = String(row?.labsName ?? '').trim();
    if (labs !== '') classroom = classroom === '' ? labs : `${classroom}(${labs})`;

    courses.push({
      id: newId('c'),
      name,
      teacher: String(row?.teacher ?? '').trim(),
      classroom,
      dayOfWeek,
      beginSection,
      sectionCount: 2,
      startTime,
      endTime,
      // eelab 给的是单次日期，没有周次概念；按「这一次所在的教学周」记。
      weeks: [],
      color: PALETTE[(dayOfWeek + name.length) % PALETTE.length],
      note: `电子实验 · ${date}`,
      source: 'eelab',
      date,
    });
  }
  return courses;
}

/**
 * 汇总两套实验系统。
 *
 * 任一失败都不该让整个导入失败 —— 实验课是加分项，理论课才是主体。
 * 失败原因收在 warnings 里给页面显示。
 *
 * @param {{cookies: Array<object>, campus: string, jwtsBase: string}} options
 * @returns {Promise<{courses: Array<object>, warnings: string[]}>}
 */
export async function fetchExperiments({ cookies, campus, jwtsBase }) {
  const warnings = [];
  const courses = [];

  /**
   * 实验课系统只有本部有（sjjx + eelab）。
   *
   * 判据来自校区注册表而不是写死 `campus !== 'benbu'`：深圳、威海都没有这两套
   * 系统，将来若某个校区也接了，改注册表一处即可，不必回来改这里。
   */
  if (campusFeatures(campus).experiments !== true) {
    return { courses, warnings };
  }

  const [sjjx, eelab] = await Promise.all([
    fetchSjjxCourses({ cookies, campus, jwtsBase }).catch((error) => ({
      ok: false, courses: [], message: String(error?.message ?? error),
    })),
    fetchEelabCourses({ cookies, campus }).catch((error) => ({
      ok: false, courses: [], message: String(error?.message ?? error),
    })),
  ]);

  if (sjjx.ok) courses.push(...sjjx.courses);
  else if (sjjx.message !== undefined) warnings.push(`实验教学课表：${sjjx.message}`);

  if (eelab.ok) courses.push(...eelab.courses);
  else if (eelab.message !== undefined) warnings.push(`电子实验课表：${eelab.message}`);

  /**
   * 按课程归一次类，让调用方能把「18 门物理 + 2 门光电 + 5 门 3D 实践」
   * 分开显示，而不是笼统地说「25 门实验」。
   */
  for (const course of courses) {
    if (course.source === 'sjjx') course.experimentKind = classifyExperiment(course);
    // eelab 是电子实验系统，本来就只服务光电类实验。
    else if (course.source === 'eelab') course.experimentKind = 'optoelectronics';
  }

  return { courses, warnings };
}

/**
 * 把实验课按课程分组计数。
 *
 * @param {Array<object>} courses
 * @returns {{physics: number, optoelectronics: number, practice3d: number, total: number}}
 */
export function countExperimentKinds(courses) {
  const out = { physics: 0, optoelectronics: 0, practice3d: 0, total: 0 };
  for (const course of courses ?? []) {
    const kind = course.experimentKind ?? classifyExperiment(course);
    if (out[kind] !== undefined) out[kind]++;
    out.total++;
  }
  return out;
}
