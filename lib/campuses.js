/**
 * dsh-hita · 校区注册表（第六版：三校区导入）
 *
 * 为什么要有这一层：
 *
 * 第五版只支持本部，导入链路上到处是「本部形状」的假设 —— 网关域名、
 * `JSESSIONID + HIT` 的会话判据、`/kbcx/queryGrkb` 的 HTML 表格、
 * 甚至课表节次表。深圳与威海的教务是**另一套接口**（深圳是 JSON + bearer/会话，
 * 威海是旧版 HTML 但入口不同），把这些假设散在各处改，会同时踩本部的回归。
 *
 * 所以先有一张表：每个校区「入口在哪、要哪些 Cookie、节次几点、有哪些能力」。
 * 上层（浏览器登录 / 会话判定 / 导入分派 / 页面文案）只读这张表，
 * 三个校区的差异集中在这里。
 *
 * 事实来源（2026-11 核对）：
 * - 入口与 Cookie 判据：`HIT-A/HITA_Android` 的 `WebLoginSuccessPolicy`、
 *   `WeihaiEasEntryPolicy`、`EASToken.hasShenzhenWebSessionCookies`；
 * - 节次表：`CampusDefaultSchedule`（三校区本科生作息**各不相同**）；
 * - 深圳接口：`ShenzhenAcademicWebSource` / `ShenzhenTimetableWebSource` /
 *   `ShenzhenWebAcademicParser`；
 * - 威海接口：`WeihaiEASWebSource` / `WeihaiUndergraduateLogin` / `WeihaiTermPolicy`。
 */

/**
 * @typedef {object} CampusProfile
 * @property {string} id       状态里存的校区键（`state.term.campus`）
 * @property {string} label    人可读名，页面直接显示
 * @property {string} kind     `legacy`（本部/威海：HTML 表单）| `json`（深圳：JSON 接口）
 * @property {string} base     数据请求的根地址
 * @property {string} login    浏览器登录的起点
 * @property {string[]} hosts  该校区该收哪些域的 Cookie
 * @property {string[][]} sections 12 节的起止时刻
 * @property {object} features 能力开关
 */

/**
 * 本部本科作息（12 小节）。第 5 节 13:45 起，与课表页「第5,6节 13:45~15:30」一致。
 * 与 `store.js` 的 `SECTION_TIMES` 同源，那边是历史默认值，这里给多校区用。
 */
const BENBU_SECTIONS = [
  ['08:00', '08:50'], ['08:55', '09:45'],
  ['10:00', '10:50'], ['10:55', '11:45'],
  ['13:45', '14:35'], ['14:40', '15:30'],
  ['15:45', '16:35'], ['16:40', '17:30'],
  ['18:30', '19:20'], ['19:25', '20:15'],
  ['20:30', '21:20'], ['21:25', '22:15'],
];

/**
 * 威海本科作息。10:05 / 11:00 与 16:05 / 17:00 与本部不同 ——
 * 照抄本部会让威海的课在网格上偏 5 分钟，看起来像「导入了但时间不对」。
 */
const WEIHAI_SECTIONS = [
  ['08:00', '08:50'], ['08:55', '09:45'],
  ['10:05', '10:55'], ['11:00', '11:50'],
  ['14:00', '14:50'], ['14:55', '15:45'],
  ['16:05', '16:55'], ['17:00', '17:50'],
  ['18:40', '19:30'], ['19:35', '20:25'],
  ['20:45', '21:35'], ['21:40', '22:30'],
];

/**
 * 深圳本科作息。第 1 节 08:30 起、第 5 节 14:00 起。
 * 上游明确标注：**不得**并入其它校区表（历史上被误覆盖过一次）。
 */
const SHENZHEN_SECTIONS = [
  ['08:30', '09:20'], ['09:25', '10:15'],
  ['10:30', '11:20'], ['11:25', '12:15'],
  ['14:00', '14:50'], ['14:55', '15:45'],
  ['16:00', '16:50'], ['16:55', '17:45'],
  ['18:45', '19:35'], ['19:40', '20:30'],
  ['20:45', '21:35'], ['21:40', '22:30'],
];

/** 深圳教务：校内直连与校外代理两个根地址。 */
export const SHENZHEN_DIRECT_BASE = 'https://jw.hitsz.edu.cn';
export const SHENZHEN_PROXY_BASE = 'https://jw-hitsz-edu-cn.hitsz.edu.cn';

/** 威海教务：校园网直连 与 WebVPN 反代。 */
export const WEIHAI_DIRECT_BASE = 'http://jwts.hitwh.edu.cn';
export const WEIHAI_VPN_EAS_PREFIX = 'https://webvpn.hitwh.edu.cn/http/77726476706e69737468656265737421fae0558f693861446900c7a99c406d3667';
export const WEIHAI_VPN_LOGIN = 'https://webvpn.hitwh.edu.cn/';

/**
 * @type {Record<string, CampusProfile>}
 */
export const CAMPUS_PROFILES = {
  benbu: {
    id: 'benbu',
    label: '本部（哈尔滨）',
    kind: 'legacy',
    base: 'http://jwts-hit-edu-cn.vpn.hit.edu.cn:1080',
    login: 'http://i-hit-edu-cn.vpn.hit.edu.cn:1080/portal/home/',
    hosts: [
      'jwts-hit-edu-cn.vpn.hit.edu.cn',
      'i-hit-edu-cn.vpn.hit.edu.cn',
      'vpn.hit.edu.cn',
      'ivpn.hit.edu.cn',
      'hit.edu.cn',
      'ids.hit.edu.cn',
    ],
    sections: BENBU_SECTIONS,
    features: {
      /** 本部有 sjjx / eelab 两套实验系统。 */
      experiments: true,
      /** 考试分「期末 / 期中 / 补考」三类型查询。 */
      examKinds: true,
      /** 学分绩页 `/xfj/queryListXfj` 给官方汇总。 */
      scoreSummary: true,
      /** 学分进度 / 毕业要求走旧版 EAS HTML：`/jdcx` + `/pyfa`。 */
      curriculum: 'benbu-eas',
      /** 选课查询走旧版 EAS HTML：`/kbcx` + `/xsxk`。 */
      advising: 'benbu-eas',
    },
  },
  'benbu-grad': {
    id: 'benbu-grad',
    label: '本部（研究生）',
    kind: 'legacy',
    base: 'http://yjsgl-hit-edu-cn.ivpn.hit.edu.cn:1080',
    login: 'http://i-hit-edu-cn.vpn.hit.edu.cn:1080/portal/home/',
    hosts: [
      'yjsgl-hit-edu-cn.ivpn.hit.edu.cn',
      'i-hit-edu-cn.vpn.hit.edu.cn',
      'ivpn.hit.edu.cn',
      'hit.edu.cn',
      'ids.hit.edu.cn',
    ],
    // 研究生教务的作息与本科不同（下午 14:00 起），但导入解析到的课程自带
    // 起止时间；这里先沿用本部本科表，作为「拿不到课程自带时间」时的兜底。
    sections: BENBU_SECTIONS,
    features: { experiments: false, examKinds: true, scoreSummary: true, curriculum: false, advising: false },
  },
  shenzhen: {
    id: 'shenzhen',
    label: '深圳校区',
    kind: 'json',
    /** 校内直连；校外走 aTrust 代理时由 `resolveShenzhenBase` 换掉。 */
    base: SHENZHEN_DIRECT_BASE,
    /** 校外访问的真实入口是代理域（aTrust 放行后同一条路径）。 */
    login: `${SHENZHEN_PROXY_BASE}/authentication/main`,
    hosts: [
      'jw-hitsz-edu-cn.hitsz.edu.cn',
      'jw.hitsz.edu.cn',
      'trust.hitsz.edu.cn',
      'hitsz.edu.cn',
      'sso.hitsz.edu.cn',
    ],
    sections: SHENZHEN_SECTIONS,
    features: {
      experiments: false,
      /** 深圳考试接口一次给全，没有类型参数。 */
      examKinds: false,
      /** 深圳的 GPA/排名来自 `/cjgl/grcjcx/getgpa`（按学期）。 */
      scoreSummary: true,
      /**
       * 深圳保留原有 `lib/curriculum.js` / `lib/selection.js` 的 JSON 链路；
       * 本部新写的 HTML 链路不从这里分派过去。
       */
      curriculum: 'shenzhen-json',
      advising: 'shenzhen-json',
    },
  },
  weihai: {
    id: 'weihai',
    label: '威海校区',
    kind: 'legacy',
    /** 校园网直连；校外由 `resolveWeihaiBase` 换成 WebVPN 反代。 */
    base: WEIHAI_DIRECT_BASE,
    login: WEIHAI_VPN_LOGIN,
    hosts: ['webvpn.hitwh.edu.cn', 'hitwh.edu.cn', 'ids.hitwh.edu.cn'],
    sections: WEIHAI_SECTIONS,
    features: {
      experiments: false,
      examKinds: false,
      /** 威海没有 `/xfj`，汇总走成绩页自己的统计，读不到就留空。 */
      scoreSummary: false,
      /** 学分进度与选课建议尚未适配威海。 */
      curriculum: false,
      advising: false,
    },
  },
};

/** 页面与工具里按这个顺序列校区。 */
export const CAMPUS_ORDER = ['benbu', 'benbu-grad', 'shenzhen', 'weihai'];

/** 未指定时的默认校区。 */
export const DEFAULT_CAMPUS = 'benbu';

/**
 * 归一化校区键。
 *
 * 用户/工具可能传 `'深圳'`、`'Shenzhen'`、`'jw.hitsz.edu.cn'` 这类写法。
 * 认不出来就回默认值 —— 不能抛错，那会让一次导入整体失败。
 *
 * @param {unknown} value
 * @returns {string}
 */
export function normalizeCampus(value) {
  const raw = String(value ?? '').trim();
  if (raw === '') return DEFAULT_CAMPUS;
  if (CAMPUS_PROFILES[raw] !== undefined) return raw;
  const lower = raw.toLowerCase();
  if (CAMPUS_PROFILES[lower] !== undefined) return lower;
  if (/shenzhen|深圳|hitsz/.test(lower)) return 'shenzhen';
  if (/weihai|威海|hitwh/.test(lower)) return 'weihai';
  if (/grad|研究生|yjsgl/.test(lower)) return 'benbu-grad';
  if (/benbu|本部|harbin|jwts|哈尔滨/.test(lower)) return 'benbu';
  return DEFAULT_CAMPUS;
}

/** 取校区档案；未知键回落默认校区，永不返回 undefined。 */
export function campusProfile(campus) {
  return CAMPUS_PROFILES[normalizeCampus(campus)];
}

/** 校区人可读名。 */
export function campusLabel(campus) {
  return campusProfile(campus).label;
}

/**
 * 校区的 12 节作息表。
 * @param {string} campus
 * @returns {string[][]}
 */
export function sectionTimes(campus) {
  return campusProfile(campus).sections;
}

/**
 * 校区能力开关。
 * @param {string} campus
 */
export function campusFeatures(campus) {
  return campusProfile(campus).features;
}

/**
 * 深圳的请求根地址。
 *
 * 校外走 aTrust 代理时，教务只在 `jw-hitsz-edu-cn.hitsz.edu.cn` 下响应；
 * 校内直连 `jw.hitsz.edu.cn` 更短。判据来自会话本身（Cookie 域），
 * 因为那是「这次登录实际走到哪个域」的唯一证据：
 * - 有 `jw.hitsz.edu.cn` 域的 Cookie → 直连；
 * - 否则用代理（校外默认）。
 *
 * `HITA_SHENZHEN_BASE` 可整体覆盖（自建反代 / 离线自检用），
 * 传了就以它为准 —— 这类部署的真实存在（校内镜像、抓包回放）比猜更有用。
 *
 * @param {Array<{name: string, domain?: string}>} cookies
 * @returns {string}
 */
export function resolveShenzhenBase(cookies) {
  const override = String(process.env.HITA_SHENZHEN_BASE ?? '').trim().replace(/\/$/, '');
  if (override !== '') return override;
  const domains = (cookies ?? []).map((c) => String(c?.domain ?? '').replace(/^\./, '').toLowerCase());
  if (domains.some((d) => d === 'jw.hitsz.edu.cn' || d.endsWith('.jw.hitsz.edu.cn'))) {
    return SHENZHEN_DIRECT_BASE;
  }
  return SHENZHEN_PROXY_BASE;
}

/**
 * 威海的请求根地址。
 *
 * 与上游 `WeihaiEasEntryPolicy.choose` 同一条规则：能直连就直连，
 * 其余一律回落 WebVPN。唯一的判据是 Cookie 域 —— 反代会话一定带
 * `webvpn.hitwh.edu.cn`，直连会话只在 `jwts.hitwh.edu.cn` 下。
 *
 * 这里**不做网络探测**：探测失败会把校园网用户挡在门外，而且导入本来就要
 * 真发一次请求，那一发就是最好的探测。
 *
 * `HITA_WEIHAI_BASE` 同样可覆盖（校内镜像 / 离线自检）。
 *
 * @param {Array<{name: string, domain?: string}>} cookies
 * @returns {string}
 */
export function resolveWeihaiBase(cookies) {
  const override = String(process.env.HITA_WEIHAI_BASE ?? '').trim().replace(/\/$/, '');
  if (override !== '') return override;
  const domains = (cookies ?? []).map((c) => String(c?.domain ?? '').replace(/^\./, '').toLowerCase());
  const vpn = domains.some((d) => d === 'webvpn.hitwh.edu.cn' || d.endsWith('.webvpn.hitwh.edu.cn'));
  if (vpn) return WEIHAI_VPN_EAS_PREFIX;
  return WEIHAI_DIRECT_BASE;
}

/**
 * 按校区把根地址定下来。
 * @param {string} campus
 * @param {Array<object>} cookies
 * @returns {string}
 */
export function resolveBase(campus, cookies) {
  const id = normalizeCampus(campus);
  if (id === 'shenzhen') return resolveShenzhenBase(cookies);
  if (id === 'weihai') return resolveWeihaiBase(cookies);
  /**
   * 本部没有代理/直连两条链路，但离线自检与自建反代需要一个覆盖点，
   * 与深圳 `HITA_SHENZHEN_BASE`、威海 `HITA_WEIHAI_BASE` 保持同一约定。
   * 只覆盖本科本部；研究生入口不同，不能跟着走同一个地址。
   */
  if (id === 'benbu') {
    const override = String(process.env.HITA_BENBU_BASE ?? '').trim().replace(/\/+$/, '');
    if (override !== '') return override;
  }
  return CAMPUS_PROFILES[id].base;
}

/* --------------------------------------------------------------- 时间换算 */

/** `08:30` → 510（分钟）。解析不出返回 null。 */
export function minutesOf(clock) {
  const m = /^(\d{1,2}):(\d{2})/.exec(String(clock ?? ''));
  if (m === null) return null;
  const hour = Number(m[1]);
  const minute = Number(m[2]);
  if (hour > 23 || minute > 59) return null;
  return hour * 60 + minute;
}

/**
 * 某个时刻落在第几节（1 起；0 = 在当天所有课之外）。
 *
 * 落在两节之间的课间时，算到**下一节** —— 教务把「10:50 下课、10:55 上课」
 * 之间的 5 分钟当同一个时段用，算到上一节会让下一门课的开考时间显示成上一节。
 *
 * @param {string[][]} times 校区的 12 节作息
 * @param {string} clock
 * @returns {number}
 */
export function sectionIndexAt(times, clock) {
  const minute = minutesOf(clock);
  if (minute === null) return 0;
  for (let i = 0; i < times.length; i++) {
    const start = minutesOf(times[i][0]);
    const end = minutesOf(times[i][1]);
    if (start === null || end === null) continue;
    if (minute >= start && minute <= end) return i + 1;
  }
  for (let i = 0; i < times.length; i++) {
    const start = minutesOf(times[i][0]);
    if (start !== null && minute < start) return i + 1;
  }
  return 0;
}

/**
 * 一段起止时刻占几节。
 *
 * 结束时刻**正好**是某一节的开始时不把那一节算进来（11:45 结束不是第 6 节）。
 *
 * @param {string[][]} times
 * @param {string} start
 * @param {string} end
 */
export function sectionSpanAt(times, start, end) {
  if (start === '' || end === '') return 1;
  const begin = sectionIndexAt(times, start);
  const last = sectionIndexAt(times, end);
  if (begin === 0 || last === 0) return 1;
  const exact = times.some((row) => row[0] === end);
  const stop = exact ? last - 1 : last;
  return Math.max(1, Math.min(13 - begin, stop - begin + 1));
}

/**
 * 把一批课程/考试的时间字段按校区作息**重算**一遍。
 *
 * 为什么要重算而不是在解析时直接算：解析器用的是本部的全局节次表
 * （`lib/registrar.js` 里的 `SECTION_TIMES`），而三校区作息各不相同。
 * 导入前统一过一遍，回填与会话校验就读到同一套数。
 *
 * @param {Array<object>} rows 课程或考试
 * @param {string} campus
 * @param {'course'|'exam'} kind
 */
export function retime(rows, campus, kind = 'course') {
  const times = sectionTimes(campus);
  for (const row of rows ?? []) {
    if (kind === 'course') {
      const begin = Number(row.beginSection ?? 0);
      if (begin < 1 || begin > 12) continue;
      const count = Math.max(1, Math.min(13 - begin, Number(row.sectionCount ?? 1)));
      row.sectionCount = count;
      row.startTime = times[begin - 1]?.[0] ?? row.startTime ?? '';
      row.endTime = times[begin + count - 2]?.[1] ?? row.endTime ?? '';
      continue;
    }
    const start = String(row.start ?? '');
    const end = String(row.end ?? '');
    if (start === '') {
      row.beginSection = 0;
      row.sectionCount = 0;
      continue;
    }
    row.beginSection = sectionIndexAt(times, start);
    row.sectionCount = sectionSpanAt(times, start, end);
  }
  return rows ?? [];
}
