/**
 * dsh-hita · 登录状态（第五版：独立）
 *
 * 第五版不再依赖 HITA 桌面版，所以「登录状态」的含义也变了：
 * 不是「HITA 的会话还在不在」，而是「**插件自己有没有一份还能用的会话**」。
 *
 * 会话存在插件自己的数据目录里（`session.json`），由浏览器登录流程写入。
 * 判定分两档：
 * - 本地：看有没有会话文件、存了多久（零成本，开页面时算）；
 * - 联网：真发一次请求问教务（点按钮才做）。
 *
 * 两者不一致时以联网为准 —— 文件还在不代表教务还认。
 */

import { readFile, stat } from 'node:fs/promises';
import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { campusHosts, filterCookies } from './browser-login.js';
import { campusLabel, normalizeCampus } from './campuses.js';

/** 会话文件多久没更新就提示「可能需要重新登录」。 */
const SESSION_STALE_HOURS = 24;

/** 会话文件名，落在插件数据目录里。 */
export const SESSION_FILE = 'session.json';

/** 数据目录名（与 store.js 的 DIR_NAME 保持一致）。 */
const DIR_NAME_FALLBACK = 'hita';

/**
 * 读插件自己的会话。
 *
 * 存盘时已按域筛过一遍，但旧版本存下来的文件可能混着整浏览器的 Cookie
 * （含 Microsoft 登录页的 elt / MUID 与重复的 JSESSIONID）。读的时候再按
 * 校区域名过一遍，并同名去重 —— 重复的同名 Cookie 会让教务认不出会话，
 * 表现就是「页面过期」。
 *
 * **会依次尝试多个目录。** 原因：宿主进程不一定带 `DSH_PROFILE`，
 * 于是 `resolveDataDir()` 会落到 `~/.dsh/hita`；但同一台机器上
 * `~/.dsh/profiles/<name>/hita` 里可能已经有一份有效会话。
 * 只认一个目录会出现「明明登录过却说没会话」——实测踩过。
 *
 * @param {string} dataDir 主目录（`resolveDataDir()` 给的）
 * @returns {Promise<{cookies: Array<object>, savedAt: string, campus: string, from?: string} | null>}
 */
export async function readSession(dataDir) {
  for (const dir of sessionDirs(dataDir)) {
    const found = await readSessionFrom(dir);
    if (found !== null) return { ...found, from: dir };
  }
  return null;
}

/**
 * 会话可能存放的目录，按优先级：
 * 1. 传入的主目录；
 * 2. `~/.dsh/profiles/*​/hita`（宿主没带 DSH_PROFILE 时的真实位置）；
 * 3. `~/.dsh/hita`（fallback）。
 *
 * 只保留真实存在的，且去重。
 *
 * @param {string} primary
 * @returns {string[]}
 */
function sessionDirs(primary) {
  const list = [primary];
  const home = homedir();
  list.push(join(home, '.dsh', DIR_NAME_FALLBACK));
  try {
    const profiles = readdirSync(join(home, '.dsh', 'profiles'), { withFileTypes: true });
    for (const entry of profiles) {
      if (entry.isDirectory()) list.push(join(home, '.dsh', 'profiles', entry.name, DIR_NAME_FALLBACK));
    }
  } catch { /* 没有 profiles 目录就算了 */ }
  return [...new Set(list)];
}

/** 从**一个**目录读会话。 */
async function readSessionFrom(dir) {
  try {
    const raw = JSON.parse(await readFile(join(dir, SESSION_FILE), 'utf8'));
    if (!Array.isArray(raw?.cookies) || raw.cookies.length === 0) return null;
    const campus = String(raw.campus ?? 'benbu');

    /**
     * 缺 domain 的条目按本校区补上，而不是交给 `filterCookies` 去丢。
     *
     * 老版本（以及 `Jar.export()` 的早期实现）存下来的条目只有 name/value，
     * 没有 domain。`filterCookies` 的规则是「domain 为空就放行」，但那依赖它
     * 自己的实现细节；这里显式补齐，让「存」与「读」对同一份数据得出同一结论。
     * 用教务域作为默认值 —— 只有教务域下的 Cookie 会被回存。
     */
    /**
     * 缺 domain 的条目补哪个域。
     *
     * **必须按校区取**：早先写死本部的教务域，于是深圳/威海的旧会话读回来时
     * 每条 Cookie 都被贴上 `jwts-hit-edu-cn.vpn.hit.edu.cn`，域校验一看就不属于
     * 本校区，整批丢弃 —— 表现是「刚登录成功，重启就说没有会话」。
     * 现在从校区注册表取第一个域（那是该校区教务自己的域）。
     */
    const defaultDomain = campusHosts(campus)[0] ?? '';
    const normalized = raw.cookies.map((cookie) => ({
      ...cookie,
      domain: String(cookie?.domain ?? '') || defaultDomain,
    }));

    // 复用 browser-login 的筛选规则：按域过滤、丢占位、同 name+path 去重。
    // 这样「浏览器里存下来的」与「从磁盘读回来的」用同一套标准，
    // 不会出现「刚登录能抓、重启就读不到」。
    const cookies = filterCookies(normalized, campus).map((c) => ({
      name: c.name,
      value: c.value,
      domain: c.domain,
      path: c.path,
    }));
    if (cookies.length === 0) return null;

    return {
      cookies,
      savedAt: String(raw.savedAt ?? ''),
      campus,
    };
  } catch {
    return null;
  }
}

/**
 * 会话存了多久（小时）。没有会话返回 null。
 *
 * 与 `readSession` 一样要扫多个目录：宿主进程可能落到 `~/.dsh/hita`，
 * 而会话实际存在 `~/.dsh/profiles/<name>/hita`。只看一个目录会把
 * 「13 小时前存的」误报成「未知」。
 */
async function sessionAgeHours(dataDir) {
  for (const dir of sessionDirs(dataDir)) {
    try {
      const info = await stat(join(dir, SESSION_FILE));
      if (info.isFile()) return (Date.now() - info.mtimeMs) / 3600000;
    } catch { /* 这个目录没有，看下一个 */ }
  }
  return null;
}

/** 小时数 → 人话。 */
export function humanHours(hours) {
  if (hours === null) return '未知';
  if (hours < 1) return '刚刚';
  if (hours < 24) return `${Math.round(hours)} 小时前`;
  return `${Math.floor(hours / 24)} 天前`;
}

/**
 * 本地判断登录状态（不联网）。
 * @param {string} dataDir 插件数据目录
 * @param {string} campus
 * @returns {Promise<object>}
 */
export async function detectLogin(dataDir, campus = 'benbu') {
  const session = await readSession(dataDir);
  const ageHours = await sessionAgeHours(dataDir);
  const checkedAt = new Date().toISOString();

  if (session === null) {
    return {
      state: 'unknown',
      campus,
      live: false,
      checkedAt,
      summary: '还没有登录会话 —— 点「导入」走一次浏览器登录',
      evidence: ['插件不再依赖任何外部程序；会话由插件自己的浏览器登录流程建立。'],
      cookieCount: 0,
      ageHours: null,
    };
  }

  const evidence = [
    `会话里有 ${session.cookies.length} 条 Cookie`,
    `保存于 ${humanHours(ageHours)}${session.savedAt ? `（${session.savedAt}）` : ''}`,
  ];
  if (session.campus !== campus) {
    evidence.push(`注意：这份会话属于 ${session.campus} 校区，当前是 ${campus}`);
  }

  // 超过一天没更新：会话很可能已被教务或网关丢弃。
  if (ageHours !== null && ageHours > SESSION_STALE_HOURS) {
    return {
      state: 'stale',
      campus,
      live: false,
      checkedAt,
      summary: `会话已 ${humanHours(ageHours)}没更新，可能已失效；建议点「联网确认」或重新登录`,
      evidence,
      cookieCount: session.cookies.length,
      ageHours,
    };
  }

  return {
    state: 'logged-in',
    campus,
    live: false,
    checkedAt,
    summary: `有本地会话（${humanHours(ageHours)}），尚未联网确认`,
    evidence,
    cookieCount: session.cookies.length,
    ageHours,
  };
}

/**
 * 联网探测：用插件自己的会话真发一次请求。
 * @param {{dataDir: string, campus: string}} options
 * @returns {Promise<object>}
 */
export async function probeLoginLive({ dataDir, campus = 'benbu' }) {
  const { fetchRegistrar } = await import('./registrar.js');
  const checkedAt = new Date().toISOString();
  const session = await readSession(dataDir);
  if (session === null) {
    return {
      state: 'unknown',
      campus,
      live: true,
      checkedAt,
      summary: '还没有登录会话，需要先登录一次',
      evidence: [],
      cookieCount: 0,
    };
  }
  try {
    const result = await fetchRegistrar({
      cookies: session.cookies,
      campus,
      want: { timetable: true, exams: false, scores: false },
    });
    if (result.ok) {
      return {
        state: 'logged-in',
        campus,
        live: true,
        checkedAt,
        summary: `联网确认：${campusLabel(campus)}教务可访问（学期 ${result.term || '未识别'}，读到 ${result.courses.length} 门课）`,
        evidence: [
          `${campusLabel(campus)}教务接口可访问，返回 ${result.courses.length} 门课程`,
          `Cookie ${result.cookies} 条`,
        ],
        cookieCount: session.cookies.length,
      };
    }
    /**
     * 失败原因 → 登录状态。三个校区共用这套词表。
     *
     * `network-error` 必须是 `stale` 而不是 `expired`：连不上不代表会话没了
     * （可能只是 VPN 掉了），标成「过期」会诱导用户去重登 —— 而重登也会因为
     * 网络不通而失败，白折腾一次。
     */
    const map = {
      'gateway-login': 'expired',
      'session-expired': 'expired',
      'no-cookie': 'unknown',
      'http-error': 'stale',
      'network-error': 'stale',
    };
    return {
      state: map[result.reason] ?? 'unknown',
      campus,
      live: true,
      checkedAt,
      summary: result.message,
      evidence: [`联网探测失败：${result.reason}`],
      cookieCount: session.cookies.length,
    };
  } catch (error) {
    return {
      state: 'unknown',
      campus,
      live: true,
      checkedAt,
      summary: `联网探测出错：${String(error?.message ?? error)}`,
      evidence: [],
      cookieCount: session.cookies.length,
    };
  }
}

export { SESSION_STALE_HOURS };
