/**
 * dsh-hita · 浏览器登录链路（第五版）
 *
 * 第五版把插件与 HITA 桌面版彻底切开：不再读它的 Cookie、不再依赖它装着。
 * 改为插件自己拉起一个浏览器，用户在**真实的官方登录页**里手动登录，
 * 插件通过 CDP 从浏览器里取回会话，然后自己去请求教务。
 *
 * 为什么是这个方案：
 * - CAS 有验证码、可能还有滑块，纯脚本登录既不可靠也不该把用户密码收进来；
 * - 让用户在浏览器里登录，密码只经过学校自己的页面，插件从头到尾碰不到；
 * - 拿的是**真会话**，不是某次登录留下的快照。
 *
 * 为什么用独立 profile：用用户日常的浏览器 profile 会碰到「浏览器已经在跑」
 * 的问题（同一个 user-data-dir 不能开两个实例），而且往用户的浏览器里塞会话
 * 也不礼貌。独立 profile 用完即弃，会话只活在这次导入里。
 */

import { spawn } from 'node:child_process';
import { readFile, rm, mkdtemp, mkdir, writeFile, readdir, stat } from 'node:fs/promises';
import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir, homedir } from 'node:os';
import { fetchRegistrar } from './registrar.js';
import {
  CAMPUS_PROFILES, normalizeCampus,
  SHENZHEN_PROXY_BASE, WEIHAI_VPN_LOGIN, WEIHAI_VPN_EAS_PREFIX,
} from './campuses.js';

/** 候选浏览器，按优先级。Edge 在 Windows 上一定有，Chrome 作为备选。 */
const BROWSER_CANDIDATES = [
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
  join(process.env.LOCALAPPDATA ?? '', 'Google/Chrome/Application/chrome.exe'),
];

/**
 * Linux / WSL 下的候选浏览器。
 *
 * 宿主在 Windows 上时用上面那组；插件同样会被装进 Linux（WSL、容器、服务器）里的
 * dsh，而那里一个 `C:/...` 都不存在 —— 之前的实现会直接报「没找到可用的浏览器」，
 * 让 Linux 用户连登录按钮都点不动。这里按发行版常见安装路径 + PATH 里的命令名补齐。
 *
 * Playwright 的 Chromium 也认：WSL 里往往只有它，且版本受控、启动参数少。
 */
const BROWSER_CANDIDATES_POSIX = [
  '/usr/bin/google-chrome',
  '/usr/bin/google-chrome-stable',
  '/usr/bin/chromium',
  '/usr/bin/chromium-browser',
  '/snap/bin/chromium',
  '/usr/bin/microsoft-edge',
  '/usr/bin/microsoft-edge-stable',
];

/**
 * 在 PATH 里找一个可执行的浏览器命令。
 * @param {string[]} names
 * @returns {string | null}
 */
function findInPath(names) {
  const dirs = String(process.env.PATH ?? '').split(':').filter((dir) => dir !== '');
  for (const name of names) {
    for (const dir of dirs) {
      const candidate = join(dir, name);
      try {
        // 只要可执行文件；accessSync 在这里不引 fs 的异步版本，findBrowser 是热路径。
        if (existsSync(candidate)) return candidate;
      } catch { /* 下一个 */ }
    }
  }
  return null;
}

/** Playwright 下载的 Chromium（`PLAYWRIGHT_BROWSERS_PATH` 或默认缓存目录）。 */
function findPlaywrightChromium() {
  const root = process.env.PLAYWRIGHT_BROWSERS_PATH ?? join(homedir(), '.cache', 'ms-playwright');
  try {
    const entries = readdirSync(root).filter((name) => name.startsWith('chromium-')).sort().reverse();
    for (const entry of entries) {
      for (const rel of ['chrome-linux/chrome', 'chrome-linux64/chrome']) {
        const candidate = join(root, entry, rel);
        if (existsSync(candidate)) return candidate;
      }
    }
  } catch { /* 没装 */ }
  return null;
}

/**
 * 各校区的关键 URL。
 *
 * 数值全部对齐 HIT-A/HITA_NEXT 的 `EasWebLoginConfig.ets`（EasCampusUrls），
 * 那是同校同学维护、已在校内跑通的本部登录配置，比猜要可靠。
 *
 * 本部本科的登录**起点是网关门户**，不是教务首页：
 *   BENBU_BASE     http://i-hit-edu-cn.vpn.hit.edu.cn:1080          网关门户
 *   BENBU_LOGIN    http://i-hit-edu-cn.vpn.hit.edu.cn:1080/portal/home/   门户首页
 *   JWTS_BASE      http://jwts-hit-edu-cn.vpn.hit.edu.cn:1080      教务
 *   BENBU_JWTS     http://jwts-hit-edu-cn.vpn.hit.edu.cn:1080/loginCAS   教务入口
 */
export const CAMPUS_URLS = {
  benbu: {
    portalBase: 'http://i-hit-edu-cn.vpn.hit.edu.cn:1080',
    portalHome: 'http://i-hit-edu-cn.vpn.hit.edu.cn:1080/portal/home/',
    jwtsBase: CAMPUS_PROFILES.benbu.base,
    jwtsLogin: `${CAMPUS_PROFILES.benbu.base}/loginCAS`,
  },
  'benbu-grad': {
    portalBase: 'http://i-hit-edu-cn.vpn.hit.edu.cn:1080',
    portalHome: 'http://i-hit-edu-cn.vpn.hit.edu.cn:1080/portal/home/',
    jwtsBase: CAMPUS_PROFILES['benbu-grad'].base,
    jwtsLogin: `${CAMPUS_PROFILES['benbu-grad'].base}/common/casLogin`,
  },
  weihai: {
    /** WebVPN 门户本身就是登录起点：它自己要先过一次 CAS。 */
    portalBase: WEIHAI_VPN_LOGIN.replace(/\/$/, ''),
    portalHome: WEIHAI_VPN_LOGIN,
    jwtsBase: WEIHAI_VPN_EAS_PREFIX,
    jwtsLogin: `${WEIHAI_VPN_EAS_PREFIX}/loginCAS`,
  },
  shenzhen: {
    portalBase: SHENZHEN_PROXY_BASE,
    portalHome: `${SHENZHEN_PROXY_BASE}/authentication/main`,
    jwtsBase: SHENZHEN_PROXY_BASE,
    jwtsLogin: `${SHENZHEN_PROXY_BASE}/authentication/main`,
  },
};

/** 登录页。本部从网关门户进，其余从教务进。 */
export const LOGIN_URLS = {
  benbu: CAMPUS_URLS.benbu.portalHome,
  'benbu-grad': CAMPUS_URLS['benbu-grad'].portalHome,
  weihai: WEIHAI_VPN_LOGIN,
  shenzhen: CAMPUS_URLS.shenzhen.jwtsLogin,
};

/**
 * 取 URL 的 host（小写，含端口）。
 *
 * 对齐 HIT-A/HITA_NEXT 的 `hostOf`：先去掉 query/fragment，再抠 host。
 * 不用 `new URL()` 是因为它对畸形输入会抛，而这里的数据来自浏览器，
 * 什么形状都可能有；手写正则失败时返回 '' 更好处理。
 *
 * @param {string} url
 * @returns {string}
 */
export function hostOf(url) {
  const cleaned = String(url ?? '').replace(/[?#][\s\S]*$/, '');
  const m = /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\/([^/:?#]+)(:\d+)?/.exec(cleaned);
  if (m === null) return '';
  return (m[1] + (m[2] ?? '')).toLowerCase();
}

/**
 * 取 URL 的 path（小写，含首 '/'，不含 query/fragment）；根路径返回 '/'。
 * @param {string} url
 * @returns {string}
 */
export function pathOf(url) {
  const cleaned = String(url ?? '').replace(/[?#][\s\S]*$/, '');
  const m = /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.exec(cleaned);
  if (m === null) return cleaned.toLowerCase();
  const rest = cleaned.slice(m[0].length);
  const slash = rest.indexOf('/');
  if (slash < 0) return '/';
  return rest.slice(slash).toLowerCase();
}

/**
 * 从浏览器 Cookie 列表里挑出教务要用的那几条。
 *
 * 这一步是整个登录链路最容易做错的地方，实测踩过两个坑：
 *
 * 1. **`sdp_user_token` 挂在父域 `.vpn.hit.edu.cn` 上**，不在教务域下。
 *    只按教务域过滤会把它丢掉，结果网关认不出会话 → 「页面过期」。
 *    实测：加上它，同一个 JSESSIONID 立刻能读到 44 KB 的课表 HTML。
 *
 * 2. **教务域下有十几个同名 `name=value` 占位 Cookie**，path 各不相同
 *    （`/kbcx`、`/css`、`/pubtzgg`…）。它们不是会话，但不能因为「同名」
 *    就把真正的 `JSESSIONID` 挤掉 —— 所以去重只在**同 name 同 path**
 *    时才算重复。
 *
 * 筛选顺序：域匹配 → 丢弃 `name=value` 占位 → 按 name+path 去重
 * （path 更长、domain 更具体的优先，与浏览器发送规则一致）。
 *
 * @param {Array<object>} all `Storage.getCookies` 的原始结果
 * @param {string} campus
 * @returns {Array<{name: string, value: string, domain: string, path: string}>}
 */
export function filterCookies(all, campus) {
  const hosts = campusHosts(campus);
  const now = Date.now() / 1000;

  const picked = [];
  for (const cookie of all) {
    const name = String(cookie.name ?? '');
    const value = String(cookie.value ?? '');
    if (name === '' || value === '') continue;
    // 占位 Cookie：教务首页每次请求都会下一堆，不是会话。
    if (name === 'name' && value === 'value') continue;
    // 已过期的不带。
    if (cookie.expires !== undefined && cookie.expires > 0 && cookie.expires < now) continue;

    const domain = String(cookie.domain ?? '').replace(/^\./, '').toLowerCase();
    // 老版本的 session.json 没记 domain。这类条目按「属于本校区」放行，
    // 由后面的 name+path 去重兜住；否则升级后老会话会被判成空，用户被迫重登。
    if (domain !== '') {
      const domainOk = hosts.some((host) => domain === host || domain.endsWith(`.${host}`));
      if (!domainOk) continue;
    }

    picked.push({
      name,
      value,
      domain: String(cookie.domain ?? ''),
      path: String(cookie.path ?? '/'),
    });
  }

  // 同 name 且同 path 才算重复；path/domain 更具体的优先。
  const best = new Map();
  for (const cookie of picked) {
    const key = `${cookie.name}\u0000${cookie.path}`;
    const current = best.get(key);
    if (current === undefined) { best.set(key, cookie); continue; }
    const score = (c) => String(c.domain ?? '').replace(/^\./, '').length;
    if (score(cookie) > score(current)) best.set(key, cookie);
  }

  return [...best.values()];
}

/**
 * 把 Cookie 列表拼成请求头。
 *
 * 浏览器按 path 匹配决定发哪些：这里给的是「针对某个路径」的头，
 * 所以带 path 的 Cookie 要按目标路径过滤 —— 否则会把 `/css` 的占位
 * 也发过去，服务端看到一堆同名键反而可能出问题。
 *
 * @param {Array<{name: string, value: string, path?: string}>} cookies
 * @param {string} [requestPath] 目标路径；省略则全带
 * @returns {string}
 */
export function cookieHeader(cookies, requestPath = undefined) {
  const match = (cookiePath, reqPath) => {
    const p = cookiePath || '/';
    if (p === '/') return true;
    if (reqPath === p) return true;
    const base = p.endsWith('/') ? p : `${p}/`;
    return reqPath.startsWith(base);
  };
  const list = requestPath === undefined
    ? cookies
    : cookies.filter((c) => match(c.path, requestPath));
  return list.map((c) => `${c.name}=${c.value}`).join('; ');
}

/**
 * 某个校区该收哪些域的 Cookie。
 *
 * 哈工大本部（benbu）的登录是**两段式**，域也分两层：
 *   1. `ids.hit.edu.cn`（统一身份认证）→ 发 CASTGC；
 *   2. `ivpn.hit.edu.cn`（iVPN 网关）→ 用 CAS 票据换网关会话（happyVoyage / sid）；
 *   3. `jwts-hit-edu-cn.vpn.hit.edu.cn`（教务）→ 网关放行后发教务自己的 JSESSIONID。
 *
 * 三层的 Cookie 缺一段都进不去，所以都要收。
 *
 * @param {string} campus
 * @returns {string[]} 小写域名，不带前导点
 */
export function campusHosts(campus) {
  // 域名清单的唯一来源是校区注册表（lib/campuses.js）。
  // 之前这里按 if 硬编码四份，注册表加一个校区就得记得改两处 ——
  // 漏改的表现是「登录成功但下一次读不到会话」（Cookie 被域过滤整批丢掉）。
  return CAMPUS_PROFILES[normalizeCampus(campus)].hosts;
}
/**
 * 判断某个校区「登录成功」需要哪些 Cookie。
 *
 * **这只是必要条件，不是充分条件。** 教务首页每次请求都会下发
 * `JSESSIONID` 与 `HIT`（`name=value` 那条也是它下的占位 Cookie），
 * 未登录时同样会下发。所以「Cookie 齐了」只说明**浏览器跟教务说过话**，
 * 不说明登录进去了。
 *
 * 真正确认必须看页面内容，见 `probeLoggedIn()`。
 *
 * @param {string} campus
 * @param {Array<{name: string, value: string}>} cookies
 * @returns {{ok: boolean, missing: string[]}}
 */
export function loginReady(rawCampus, cookies) {
  const campus = normalizeCampus(rawCampus);
  const get = (name) => {
    const hit = cookies.find((c) => c.name.toLowerCase() === name.toLowerCase());
    return hit === undefined ? '' : String(hit.value ?? '');
  };
  const hasPrefix = (prefix) => cookies.some(
    (c) => c.name.toLowerCase().startsWith(prefix.toLowerCase()) && String(c.value ?? '') !== '',
  );
  const need = [];

  if (campus === 'shenzhen') {
    // 深圳：直连会话要 JSESSIONID + route；代理会话可由非空 SESSION 单独成立。
    // 与上游 `EASToken.hasShenzhenWebSessionCookies` 逐条一致。
    const ok = (get('JSESSIONID') !== '' && get('route') !== '') || get('SESSION') !== '';
    if (!ok) need.push('SESSION 或 JSESSIONID+route');
  } else if (campus === 'weihai') {
    /**
     * 威海分两条入口（校园网直连 / 校外 WebVPN），凭据要求**不同**：
     * - 走 WebVPN：反代要 `wengine_vpn_ticket*`，教务还要自己的 JSESSIONID；
     * - 校园网直连：没有 WebVPN 票据这回事，只要教务的 JSESSIONID。
     *
     * 早先一律要求票据，导致校园网用户永远「缺 wengine_vpn_ticket」——
     * 明明已经登进去了却报未登录。
     */
    const viaVpn = cookies.some((c) => String(c.domain ?? '').toLowerCase().includes('webvpn.hitwh.edu.cn'));
    if (viaVpn && !hasPrefix('wengine_vpn_ticket')) need.push('wengine_vpn_ticket*');
    if (get('JSESSIONID') === '') need.push('JSESSIONID');
  } else if (campus === 'benbu-grad') {
    // 本部研究生：sdp_user_token 非空 且 JSESSIONID 非空
    if (get('sdp_user_token') === '') need.push('sdp_user_token');
    if (get('JSESSIONID') === '') need.push('JSESSIONID');
  } else {
    // 本部本科：JSESSIONID 非空 且存在 HIT（HIT 值空白也算，与 HIT-NEXT 一致）
    if (get('JSESSIONID') === '') need.push('JSESSIONID');
    if (!cookies.some((c) => c.name.toLowerCase() === 'hit')) need.push('HIT');
  }
  return { ok: need.length === 0, missing: need };
}

/** 各校区用来验证登录态的页面（未登录会回登录页）。 */
const PROBE_PATHS = {
  benbu: '/kbcx/queryGrkb',
  'benbu-grad': '/pyxx/pyfa/query',
  weihai: '/',
  shenzhen: '/',
};

/**
 * 判断网关会话是否真的建立了（第一段完成）。
 *
 * 不能用 Cookie 判断：iVPN 对**未登录**的访问者也会下发 `happyVoyage`，
 * 只是里面的应用点了会跳登录。实测未登录时 gatewayReady 一样是 true。
 *
 * 唯一可靠的信号是「访问受保护资源会不会被弹回统一身份认证」。
 * 所以这里不猜，直接看页面停在哪：停在 `authserver` 就是没完成。
 *
 * 保留本函数只为自检里做对照记录，判定逻辑已改由 probeLoggedIn 的 stage 承担。
 *
 * @param {Array<{name: string, value: string, domain?: string}>} cookies
 * @returns {boolean}
 */
export function gatewayReady(cookies) {
  const has = (name) => cookies.some((c) => c.name === name && String(c.value ?? '') !== '');
  return has('happyVoyage') || (has('sid') && has('online'));
}

/**
 * 第二段登录：用网关已建立的会话去换教务自己的会话。
 *
 * 哈工大本部是两段式：统一身份认证给的是**网关**身份（ivpn），
 * 教务还认不到。必须再走一次教务的 `/loginCAS`，让 CAS 发 ticket、
 * 教务校验后下发**它自己的** JSESSIONID，这时 `/kbcx/queryGrkb` 才认。
 *
 * 这一步在浏览器里就是「进入教务平台后还要点一下登录」——用户说的第二次登录。
 * 浏览器已经持有网关会话，所以这次可以直接导航过去，由网关自动放行，
 * 不需要用户再输任何东西。
 *
 * @param {BrowserSession} session
 * @returns {Promise<{ok: boolean, detail?: string}>}
 */
export async function enterRegistrar(session) {
  const campus = normalizeCampus(session.campus);
  const cfg = CAMPUS_URLS[campus] ?? CAMPUS_URLS.benbu;
  const jwtsHost = hostOf(cfg.jwtsBase);
  const target = cfg.jwtsLogin;

  /**
   * 深圳没有「第二段」：aTrust 放行后教务就在同一个域下，再导航一次
   * `/authentication/main` 只是重载页面，反而会打断正在建立的会话。
   * 所以这里直接拿会话去读数据 —— 读得到就是登录成功。
   */
  if (campus === 'shenzhen') {
    const cookies = await session.cookies().catch(() => []);
    const probe = await fetchRegistrar({
      cookies, campus, want: { timetable: true, exams: false, scores: false },
    }).catch(() => ({ ok: false, reason: 'fetch-failed' }));
    return probe.ok && (probe.courses?.length ?? 0) > 0
      ? { ok: true, detail: `深圳教务可读，读到 ${probe.courses.length} 门课`, cookies }
      : { ok: false, detail: probe.message ?? '深圳教务还读不到，等用户在浏览器里完成认证' };
  }

  const tabs = (await session.tabs()).filter((row) => !String(row.url).startsWith('devtools://'));
  const from = tabs[tabs.length - 1]?.url ?? 'about:blank';
  try {
    await session.navigate(from, target);
  } catch (error) {
    return { ok: false, detail: String(error?.message ?? error) };
  }

  // 等它跳完：网关 → CAS → 教务，通常 2–6 秒。
  //
  // 关键判据来自 HIT-NEXT 的 verifyBenbuCookies：**真抓一次课表接口**，
  // 能解析出学期才算成功。只看 URL 或页面标题都会被骗 ——
  // 教务首页对未登录用户也返回 200，标题还就叫「用户登录」。
  const started = Date.now();
  while (Date.now() - started < 20000) {
    await delay(1200);
    const now = (await session.tabs()).filter((row) => !String(row.url).startsWith('devtools://'));
    const current = now[now.length - 1];
    const url = String(current?.url ?? '');
    const host = hostOf(url);
    const path = pathOf(url);

    // 被弹回统一身份认证：第一段没完成。不要再重复导航，那会刷掉用户正在填的表单。
    if (path.includes('/authserver/login') || host.includes('ids-hit-edu-cn-s')) {
      return { ok: false, detail: '被弹回统一身份认证：第一段还没完成' };
    }
    // 还停在网关：继续等（CAS ticket 正在换）
    if (host !== jwtsHost) continue;
    // 威海的反代路径下 `/loginCAS` 本身就是入口：没带 ticket 说明还在等 CAS。
    if (campus === 'weihai' && path.includes('logincas') && !/[?&]ticket=/i.test(url)) continue;

    // 到教务域了：不看 URL 形状，直接真抓一次课表验证。
    const cookies = await session.cookies().catch(() => []);
    const probe = await fetchRegistrar({
      cookies,
      campus: session.campus,
      want: { timetable: true, exams: false, scores: false },
    }).catch(() => ({ ok: false, reason: 'fetch-failed' }));

    if (probe.ok && (probe.courses?.length ?? 0) > 0) {
      return { ok: true, detail: `已进教务，读到 ${probe.courses.length} 门课`, cookies };
    }
  }
  return { ok: false, detail: '进入教务超时' };
}

/**
 * 判断「现在走到哪一步了」。
 *
 * 哈工大本部的登录是两段式，页面会依次停在这几个地方：
 *
 *   1. `ids-hit-edu-cn-s.vpn.hit.edu.cn/authserver/login`  统一身份认证（要输密码）
 *   2. `ivpn.hit.edu.cn/portal/...`                        网关门户（第一段成功）
 *   3. `jwts-hit-edu-cn.vpn.hit.edu.cn/...`                教务（第二段成功，真到了）
 *
 * 只有第 3 种才算「能抓数据」。停在第 2 种时用户还要在网关里点一次进入教务，
 * 这正是「需要两次登录」的由来 —— 之前只认第 3 种又用 Cookie 猜，
 * 所以要么误判成功（抓数据报页面过期），要么一直等不到。
 *
 * @param {BrowserSession} session
 * @returns {Promise<{ok: boolean, reason: string, stage: number, detail?: string, url?: string}>}
 */
export async function probeLoggedIn(session) {
  const campus = normalizeCampus(session.campus);
  const cfg = CAMPUS_URLS[campus] ?? CAMPUS_URLS.benbu;
  const jwtsHost = hostOf(cfg.jwtsBase);
  const portalHost = hostOf(cfg.portalBase);

  const tabs = (await session.tabs()).filter((row) => !String(row.url).startsWith('devtools://'));
  if (tabs.length === 0) return { ok: false, reason: 'no-tab', stage: 0 };

  // 取最后打开的那个页面：登录流程会把用户带到最新页。
  const current = tabs[tabs.length - 1];
  const url = String(current.url ?? '');
  const title = String(current.title ?? '');
  const host = hostOf(url);
  const path = pathOf(url);

  const pack = (ok, reason, stage) => ({
    ok, reason, stage, url,
    detail: `${title || '(无标题)'} ${url.slice(0, 70)}`,
  });

  if (campus === 'shenzhen') return probeShenzhen(url, host, path, pack);
  if (campus === 'weihai') return probeWeihai(url, host, path, jwtsHost, pack);

  // 1) 统一身份认证 / MFA —— 一律不算登录完成
  if (path.includes('/authserver/login') || path.includes('/authserver/reauthcheck/')
    || host.includes('ids-hit-edu-cn-s') || host === 'ids.hit.edu.cn') {
    return pack(false, path.includes('/reauthcheck/') ? 'mfa' : 'login-page', 1);
  }

  // 2) 网关「请登录」页
  if (path.includes('/portal/shortcut') && url.includes('login')) {
    return pack(false, 'gateway-login', 1);
  }

  // 3) 已经到了教务域（**精确 host 相等**）
  //
  //    这里必须用相等而不是「包含」：教务域名 `jwts-hit-edu-cn.vpn.hit.edu.cn`
  //    含子串 `vpn.hit.edu.cn`，用包含判断会把教务页认成网关页，
  //    于是永远判不出登录成功。HIT-A/HITA_NEXT 的 isIvpnRedirectPage
  //    也是精确相等（host === 'vpn.hit.edu.cn' || 'ivpn.hit.edu.cn'）。
  if (host === jwtsHost) {
    // `loginCAS?ticket=ST-...` 是 CAS 回调，**带着 ticket 就说明 CAS 已经放行**。
    // 实测这时页面已经是「您好！某某同学 培养方案 个人选课 成绩管理…」的
    // 教务主页，数据也能正常抓（15 门课）。之前把这种 URL 一律当「登录中」，
    // 于是明明登录成功了却一直等、一直报失败。
    if (/[?&]ticket=/i.test(url)) {
      return pack(true, 'ok', 4);
    }
    // 教务自己的登录页（没有 ticket）才需要等。
    if (path.includes('logincas') || path.endsWith('/login')) {
      return pack(false, 'registrar-login', 3);
    }
    return pack(true, 'ok', 4);
  }

  // 4) 本部网关门户（i-hit-edu-cn…:1080/portal/home）—— 第一段完成，待进教务
  if (host === portalHost && (path === '/portal/home' || path === '/portal'
    || path.startsWith('/portal/'))) {
    return pack(false, 'gateway-portal', 2);
  }

  // 5) 网关的其他页面（含 ivpn/vpn 精确域名）也算第一段完成
  if (host === 'vpn.hit.edu.cn' || host === 'ivpn.hit.edu.cn' || host === portalHost) {
    return pack(false, 'gateway-portal', 2);
  }

  return pack(false, 'unclear', 0);
}

/**
 * 深圳的登录阶段。
 *
 * 与本部**结构完全不同**：没有「网关门户 → 教务」两段，而是
 *   aTrust 信任门户（`trust.hitsz.edu.cn`）→ 教务（`jw…hitsz.edu.cn`）。
 * aTrust 放行后教务就在**同一个域**下，不再有第二次 CAS。
 *
 * 所以判据也不同：
 * - 停在信任门户的 `shortcut.html` / `#/login` → 还没连上（stage 1）。
 *   把这里当成功会让流程陷入「门户 → 教务 → verify → 门户」的死循环。
 * - 到了教务域但落在 `/authentication/require`、`/session/invalid` → 会话没建立
 *   （stage 3），这时该做的是转 `/cas` 再走一次。
 * - 教务域上的其他业务页 → 成功（stage 4）。
 *
 * @param {string} url
 * @param {string} host
 * @param {string} path
 * @param {(ok: boolean, reason: string, stage: number) => object} pack
 */
function probeShenzhen(url, host, path, pack) {
  const isAcademicHost = host === 'jw.hitsz.edu.cn' || host === 'jw-hitsz-edu-cn.hitsz.edu.cn';

  // 统一身份认证 / MFA
  if (host === 'ids.hitsz.edu.cn' || host === 'ids.hit.edu.cn'
    || path.includes('/authserver/login') || path.includes('/authserver/reauthcheck/')) {
    return pack(false, path.includes('/reauthcheck/') ? 'mfa' : 'login-page', 1);
  }

  // aTrust 信任门户：`shortcut.html` 会探测本地客户端，`#/login` 是认证表单。
  if (host === 'trust.hitsz.edu.cn') {
    const fragment = String(url.split('#')[1] ?? '').toLowerCase().replace(/^!/, '');
    const authPage = path.startsWith('/portal/shortcut')
      || fragment.startsWith('/login')
      || fragment.startsWith('/down_client')
      || fragment.startsWith('/app_center/auth');
    return authPage ? pack(false, 'trust-login', 1) : pack(false, 'trust-portal', 2);
  }

  if (!isAcademicHost) return pack(false, 'unclear', 0);

  // 教务域上的「会话失活」页：需要转 /cas 重新走一次。
  if (path.includes('/authentication/require') || path.includes('/session/invalid')
    || path.includes('/authserver/')) {
    return pack(false, 'registrar-login', 3);
  }
  // 带 ticket 的 /cas 回调 = CAS 已放行，页面就是教务首页。
  if (/[?&]ticket=/i.test(url)) return pack(true, 'ok', 4);
  if (path.trimEnd('/') === '/cas') return pack(false, 'registrar-login', 3);
  return pack(true, 'ok', 4);
}

/**
 * 威海的登录阶段。
 *
 * 威海是「WebVPN 自己先过一次 CAS」：
 *   1. `webvpn.hitwh.edu.cn/login` → CAS 表单（要输密码）
 *   2. 回到 WebVPN 门户（票据已建立）
 *   3. 打开加密反代路径下的 `/loginCAS`（教务第二段）
 *   4. 反代路径下的业务页（真到了）
 *
 * 判据里**不能**只看 `wengine_vpn_ticket`：未登录的访问者也可能拿到一个
 * 空票据 Cookie，拿它判会「看起来成功、抓数据时报会话失效」。
 * 真正的判据是「页面停在反代路径下且不是登录页」。
 *
 * @param {string} url
 * @param {string} host
 * @param {string} path
 * @param {string} jwtsHost
 * @param {(ok: boolean, reason: string, stage: number) => object} pack
 */
function probeWeihai(url, host, path, jwtsHost, pack) {
  const onVpn = host === jwtsHost || host === 'webvpn.hitwh.edu.cn';

  // 统一身份认证（WebVPN 自己的那次 CAS）
  if (path.includes('/authserver/login') || path.includes('/authserver/reauthcheck/')
    || host === 'ids.hit.edu.cn' || host === 'ids.hitwh.edu.cn') {
    return pack(false, path.includes('/reauthcheck/') ? 'mfa' : 'login-page', 1);
  }

  if (host === 'webvpn.hitwh.edu.cn') {
    // 还没认证：WebVPN 会把所有加密路径 302 回 /login。
    if (path === '/login' || path.startsWith('/login')) {
      return pack(false, 'vpn-login', 1);
    }
    // 门户首页（票据已建立）—— 第一段完成，等进教务。
    // 其余 WebVPN 页面（含 `/m/portal`、`/portal/home`）也按同一档处理：
    // 它们在反代之外，说明 CAS 已经过了，只是还没进教务。
    return pack(false, 'gateway-portal', 2);
  }

  if (!onVpn) return pack(false, 'unclear', 0);

  // 反代路径下：`/loginCAS` 带 ticket 才算放行。
  if (/[?&]ticket=/i.test(url)) return pack(true, 'ok', 4);
  if (path.includes('logincas')) return pack(false, 'registrar-login', 3);
  if (path.endsWith('/login')) return pack(false, 'registrar-login', 3);
  return pack(true, 'ok', 4);
}
/**
 * 找一个能用的浏览器。
 *
 * 顺序：显式环境变量 → 平台候选表 → PATH 里的命令 → Playwright 缓存。
 * 显式变量（`HITA_BROWSER`）放最前，是因为容器/WSL 里路径常常不在上面任何一处，
 * 而用户已经知道该用哪个二进制。
 * @returns {Promise<string | null>}
 */
export async function findBrowser() {
  const explicit = String(process.env.HITA_BROWSER ?? '').trim();
  if (explicit !== '') {
    const ok = await readFile(explicit).then(() => true).catch(() => false);
    if (ok) return explicit;
  }
  for (const path of BROWSER_CANDIDATES) {
    if (path === '') continue;
    try {
      const info = await readFile(path).then(() => true).catch(() => false);
      if (info) return path;
    } catch { /* 下一个 */ }
  }
  if (process.platform !== 'win32') {
    for (const path of BROWSER_CANDIDATES_POSIX) {
      const ok = await readFile(path).then(() => true).catch(() => false);
      if (ok) return path;
    }
    const onPath = findInPath(['google-chrome', 'chromium', 'chromium-browser', 'microsoft-edge']);
    if (onPath !== null) return onPath;
    const playwright = findPlaywrightChromium();
    if (playwright !== null) return playwright;
  }
  return null;
}

/**
 * 一次 CDP 会话。
 *
 * 只用三件事：开页面、读 Cookie、关浏览器。
 * 不做 DOM 操作 —— 用户在页面里自己登录，插件不该替他点按钮。
 */
export class BrowserSession {
  /**
   * @param {object} options
   * @param {string} options.campus
   * @param {string} [options.browserPath]
   * @param {boolean} [options.headless] 无头模式（自检用；正常导入必须可见）
   */
  constructor(options) {
    this.campus = options.campus ?? 'benbu';
    this.browserPath = options.browserPath;
    this.headless = options.headless === true;
    /** @type {import('node:child_process').ChildProcess | null} */
    this.child = null;
    /** Linux 下浏览器是否跑在独立进程组里（关闭时要整组杀）。 */
    this.detached = false;
    this.profileDir = '';
    this.port = 0;
    /** @type {WebSocket | null} */
    this.socket = null;
    this.nextId = 1;
    this.pending = new Map();
    this.closed = false;
    /** 关闭时没能删掉的临时 profile（诊断用；正常应为空）。 */
    this.cleanupFailed = '';
  }

  /** 启动浏览器并连上 CDP。 */
  async start() {
    const browser = this.browserPath ?? await findBrowser();
    if (browser === null) {
      throw new Error('没找到可用的浏览器（试过 Edge、Chrome、Chromium 与 Playwright 缓存）。'
        + '请装其中一个，或设置环境变量 HITA_BROWSER 指向浏览器可执行文件，或改用「从日历文件导入」。');
    }
    this.browserPath = browser;
    // 顺手清掉上次被强杀留下的 profile，避免临时目录越积越多。
    await cleanStaleProfiles().catch(() => { });
    // 独立 profile：不碰用户日常浏览器的会话，也不会撞上「已在运行」。
    this.profileDir = await mkdtemp(join(tmpdir(), 'hita-login-'));
    const args = [
      '--remote-debugging-port=0',
      `--user-data-dir=${this.profileDir}`,
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-features=Translate,msEdgeTranslate',
      '--disable-sync',
      '--disable-background-networking',
    ];
    if (process.platform !== 'win32') {
      // Linux 下有两件事会让 Chromium 起不来，必须显式关掉：
      // 1. 以 root 跑（WSL / 容器里的默认身份）→ 没有 --no-sandbox 会直接退出；
      // 2. 容器/WSL 的 /dev/shm 往往只有 64 MB → 不加 --disable-dev-shm-usage 会崩在渲染进程。
      if (typeof process.getuid === 'function' && process.getuid() === 0) args.push('--no-sandbox');
      args.push('--disable-dev-shm-usage');
    }
    if (this.headless) args.push('--headless=new');
    args.push(LOGIN_URLS[this.campus] ?? LOGIN_URLS.benbu);

    // Linux 上把浏览器放进独立进程组：关闭时才能整组杀掉（见 close()）。
    this.detached = process.platform !== 'win32';
    this.child = spawn(browser, args, {
      stdio: 'ignore',
      windowsHide: this.headless,
      detached: this.detached,
    });
    this.child.on('error', () => { this.closed = true; });

    // 端口写在 profile 目录的 DevToolsActivePort 里：第一行端口，第二行路径。
    const portFile = join(this.profileDir, 'DevToolsActivePort');
    for (let attempt = 0; attempt < 80; attempt++) {
      if (this.closed) throw new Error('浏览器启动后立即退出，可能是被策略阻止了。');
      try {
        const text = await readFile(portFile, 'utf8');
        const port = Number(text.split('\n')[0].trim());
        if (Number.isInteger(port) && port > 0) {
          this.port = port;
          break;
        }
      } catch { /* 还没写出来 */ }
      await delay(250);
    }
    if (this.port === 0) throw new Error('浏览器没有开放调试端口（20 秒超时）。');

    const version = await this.fetchJson('/json/version');
    this.socket = new WebSocket(version.webSocketDebuggerUrl);
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('连不上浏览器的调试通道')), 10000);
      this.socket.onopen = () => { clearTimeout(timer); resolve(); };
      this.socket.onerror = () => { clearTimeout(timer); reject(new Error('连不上浏览器的调试通道')); };
    });
    this.socket.onmessage = (event) => {
      let message;
      try {
        message = JSON.parse(event.data);
      } catch { return; }
      const waiter = this.pending.get(message.id);
      if (waiter !== undefined) {
        this.pending.delete(message.id);
        if (message.error !== undefined) waiter.reject(new Error(message.error.message));
        else waiter.resolve(message.result);
      }
    };
    return { browser, port: this.port, profileDir: this.profileDir };
  }

  /**
   * 发一条 CDP 命令。
   * @param {string} method
   * @param {object} [params]
   * @param {string} [sessionId] flatten 模式下的页面会话 id
   */
  send(method, params = {}, sessionId = undefined) {
    if (this.socket === null) return Promise.reject(new Error('浏览器还没启动'));
    const id = this.nextId++;
    const payload = { id, method, params };
    if (sessionId !== undefined) payload.sessionId = sessionId;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.socket.send(JSON.stringify(payload));
      setTimeout(() => {
        if (this.pending.has(id)) {
          this.pending.delete(id);
          reject(new Error(`CDP 命令超时：${method}`));
        }
      }, 20000);
    });
  }

  /** 读一个路径的 JSON。 */
  async fetchJson(path) {
    const response = await fetch(`http://127.0.0.1:${this.port}${path}`);
    if (!response.ok) throw new Error(`CDP HTTP ${response.status}`);
    return response.json();
  }

  /**
   * 读浏览器里**属于教务域**的 Cookie。
   *
   * 不能直接用 `Storage.getCookies` 的全量结果：那是整个浏览器 profile 的
   * 所有域，包含 Microsoft 登录页的 `elt` / `MUID` / `_EDGE_S` 之类。
   * 更要命的是**同名不同域的 Cookie 会重复** —— 抓回来的 `JSESSIONID`
   * 可能有三条（网关一条、教务一条、登录页一条），拼进请求头后教务无法
   * 识别会话，于是回「页面过期」。登录明明成功却报失败，就是这么来的。
   *
   * 所以这里按域名筛：只留当前校区教务/网关域名下的，且同名只保留一条
   * （优先 path 更具体的、其次 domain 更具体的）。
   *
   * @returns {Promise<Array<{name: string, value: string, domain: string, path: string}>>}
   */
  async cookies() {
    const result = await this.send('Storage.getCookies', {});
    return filterCookies(result.cookies ?? [], this.campus);
  }

  /**
   * 在**某个页面的上下文里**执行一段 JS 并取回结果。
   *
   * 为什么不用 Node 的 fetch 代替：Cookie 是浏览器持有的，尤其网关那一层
   * 可能还有 HttpOnly 的会话标记。让浏览器自己发请求，带的就是它自己那套
   * Cookie 与 UA，跟用户在地址栏敲一样 —— 这是唯一可信的「教务认不认」。
   *
   * @param {string} expression 求值成 Promise 的表达式
   * @param {string} [preferHost] 优先挑这个域下的页面（跨域 fetch 会被 CORS 拒）
   * @returns {Promise<any>}
   */
  async evaluate(expression, preferHost = undefined) {
    if (this.socket === null) throw new Error('浏览器还没启动');
    const tabs = (await this.fetchJson('/json/list'))
      .filter((row) => row.type === 'page' && !String(row.url).startsWith('devtools://'));

    let page = tabs[0];
    if (preferHost !== undefined) {
      const hit = tabs.find((row) => {
        try { return new URL(row.url).host === preferHost; } catch { return false; }
      });
      if (hit !== undefined) page = hit;
    }
    if (page === undefined) throw new Error('浏览器里没有可用页面');

    // flatten 模式：attach 拿到 sessionId，后续命令都带上它。
    const attached = await this.send('Target.attachToTarget', { targetId: page.id, flatten: true });
    const sessionId = attached.sessionId;
    try {
      const result = await this.send('Runtime.evaluate', {
        expression,
        awaitPromise: true,
        returnByValue: true,
        userGesture: true,
      }, sessionId);
      if (result?.exceptionDetails !== undefined) {
        throw new Error(result.exceptionDetails.text ?? '页面内脚本出错');
      }
      return result?.result?.value;
    } finally {
      await this.send('Target.detachFromTarget', { sessionId }, undefined).catch(() => { });
    }
  }

  /**
   * 把某个页面导航到新地址。
   * @param {string} fromUrl 现有页面的地址（用来挑标签页）
   * @param {string} toUrl
   */
  async navigate(fromUrl, toUrl) {
    const tabs = await this.fetchJson('/json/list');
    const page = tabs.find((row) => row.type === 'page' && row.url === fromUrl)
      ?? tabs.find((row) => row.type === 'page' && !row.url.startsWith('devtools://'));
    if (page === undefined) throw new Error('浏览器里没有可用页面');
    const attached = await this.send('Target.attachToTarget', { targetId: page.id, flatten: true });
    try {
      await this.send('Page.enable', {}, attached.sessionId);
      await this.send('Page.navigate', { url: toUrl }, attached.sessionId);
    } finally {
      await this.send('Target.detachFromTarget', { sessionId: attached.sessionId }, undefined).catch(() => { });
    }
  }

  /**
   * 当前打开着哪些页面。给页面显示「登录进度」用。
   * @returns {Promise<Array<{url: string, title: string}>>}
   */
  async tabs() {
    try {
      const rows = await this.fetchJson('/json/list');
      return rows
        .filter((row) => row.type === 'page')
        .map((row) => ({ url: row.url, title: row.title }));
    } catch {
      return [];
    }
  }

  /** 关掉浏览器并删掉临时 profile。 */
  async close() {
    this.closed = true;
    try { this.socket?.close(); } catch { /* 已断 */ }
    this.socket = null;

    const child = this.child;
    if (child !== null && child.exitCode === null) {
      // Windows 上 Edge/Chrome 会派生十几个子进程（渲染、GPU、工具进程），
      // 只 kill 主进程它们会变成孤儿继续持有 profile 目录里的文件锁，
      // 于是 rm 永远删不掉、临时目录越积越多。必须整棵树一起杀。
      if (process.platform === 'win32') {
        await new Promise((resolve) => {
          const killer = spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], {
            stdio: 'ignore',
            windowsHide: true,
          });
          killer.on('exit', resolve);
          killer.on('error', resolve);
          setTimeout(resolve, 4000);
        });
      } else {
        // Linux 下 Chromium 同样会派生 zygote / 渲染 / GPU 子进程。只 SIGKILL 主进程时，
        // 它们会短暂变成孤儿继续占着临时 profile（进而让 rm 失败、目录越积越多），
        // 所以启动时把子进程放进独立进程组（detached），关闭时整组杀。
        try {
          if (this.detached === true) process.kill(-child.pid, 'SIGKILL');
          else child.kill('SIGKILL');
        } catch { /* 已退出 */ }
      }
      await delay(800);
    }
    this.child = null;

    if (this.profileDir !== '') {
      // 文件锁释放有延迟，多试几轮；仍失败就留一份记录，下次启动前会清。
      let removed = false;
      for (let attempt = 0; attempt < 8; attempt++) {
        try {
          await rm(this.profileDir, { recursive: true, force: true });
          removed = true;
          break;
        } catch {
          await delay(500);
        }
      }
      if (!removed) {
        // 不抛错：关不掉临时目录不该让导入失败，但要能被诊断到。
        this.cleanupFailed = this.profileDir;
      }
      this.profileDir = '';
    }
  }
}

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * 等用户在浏览器里登录完成。
 *
 * 判定标准是**浏览器最终停在教务业务页**，不是「出现了某个 Cookie」。
 * 教务首页对未登录用户也会下发 `JSESSIONID` 与 `HIT`，靠 Cookie 存在与否
 * 判断会立刻误判为成功 —— 然后在抓数据那一步报「页面过期」，
 * 用户看到的就是「登录失败」。
 *
 * 通过后还会再抓一次数据确认真的能读，读不到就继续等。
 *
 * @param {BrowserSession} session
 * @param {object} [options]
 * @param {number} [options.timeoutMs] 最多等多久（默认 5 分钟）
 * @param {number} [options.pollMs] 轮询间隔
 * @param {AbortSignal} [options.signal]
 * @param {(state: object) => void} [options.onProgress]
 * @param {() => Promise<{ok: boolean, reason?: string, message?: string}>} [options.verify]
 *        额外的终局校验（通常是真抓一次课表）；不通过就继续等。
 * @returns {Promise<{ok: boolean, reason?: string, cookies?: Array<object>, waitedMs?: number}>}
 */
export async function waitForLogin(session, options = {}) {
  const timeoutMs = options.timeoutMs ?? 5 * 60 * 1000;
  const pollMs = options.pollMs ?? 2000;
  const started = Date.now();
  let lastProbe = null;
  let lastVerify = null;
  /** 连续通过次数：页面可能正在跳转，一次通过不算数。 */
  let streak = 0;
  /**
   * 第二段（进教务）尝试过的次数与最近一次结果。
   *
   * 不能只做一次：第一次可能因为用户还没登录完而被弹回 CAS，
   * 等用户登录成功后还得再补一次。所以失败后要允许重试，
   * 只是限制次数与间隔，避免反复刷掉用户正在填的登录页。
   */
  let enterTries = 0;
  let lastEnterAt = 0;
  let lastEnter = null;
  let enterTriedThisRound = false;
  const MAX_ENTER_TRIES = 3;
  const ENTER_GAP_MS = 8000;

  while (Date.now() - started < timeoutMs) {
    if (options.signal?.aborted === true) {
      return { ok: false, reason: 'cancelled', waitedMs: Date.now() - started };
    }

    let cookies = [];
    try {
      cookies = await session.cookies();
    } catch (error) {
      return { ok: false, reason: 'browser-closed', waitedMs: Date.now() - started, message: String(error?.message ?? error) };
    }

    const probe = await probeLoggedIn(session).catch((error) => ({
      ok: false,
      reason: 'probe-failed',
      stage: 0,
      detail: String(error?.message ?? error),
    }));
    lastProbe = probe;

    // 第二段：把网关身份换成教务会话。
    //
    // 触发条件严格照 HIT-NEXT 的 autoOpenJwts：**只在「门户首页」推进一次**，
    // 其余情况一律不动。原因有两条：
    //   1. 未登录时网关也发 happyVoyage，用 Cookie 判断是假的；
    //   2. stage 2 包含网关的很多页面，在其中任何一个上导航都会打断用户
    //      正在走的 CAS 跳转链 —— 实测会把人从登录页弹走。
    //
    // 所以只在 stage 2 **且页面确实停在门户首页**时才推进；
    // 失败后要等一段间隔再试，次数上限 3（与 HIT-NEXT 的 portalOpenAttempts 一致）。
    const atPortalHome = probe.stage === 2 && probe.reason === 'gateway-portal'
      && /\/(portal\/home|portal)\/?$/.test(pathOf(probe.url ?? ''));
    const canEnter = atPortalHome
      && enterTries < MAX_ENTER_TRIES
      && Date.now() - lastEnterAt > ENTER_GAP_MS;
    if (canEnter) {
      enterTries += 1;
      lastEnterAt = Date.now();
      enterTriedThisRound = true;
      try {
        const entered = await enterRegistrar(session);
        lastEnter = entered;
        if (entered.ok) await delay(1200);
      } catch (error) {
        lastEnter = { ok: false, detail: String(error?.message ?? error) };
      }
    }

    if (probe.ok) {
      streak += 1;
      // 页面看起来对了，**必须**再真抓一次数据确认 —— 教务首页对未登录用户
      // 也返回 200，光看 URL 说明不了问题。没有 verify 就不算成功。
      if (streak >= 2 && options.verify !== undefined) {
        lastVerify = await options.verify().catch((error) => ({
          ok: false,
          reason: 'verify-failed',
          message: String(error?.message ?? error),
        }));
        if (lastVerify.ok) {
          /**
           * 成功后**重新抓一次** Cookie，不能用本轮开头那份。
           *
           * iVPN 网关在每次响应里都轮换 `sid` / `straceid`，而 verify() 内部
           * 自己又抓了一次 Cookie 并发了一串请求 —— 等它返回时，开头那份
           * 快照已经被浏览器换掉了。把旧快照存进 session.json，下一次导入
           * 必然被网关判成「页面异常」：登录看起来成功，一分钟后就用不了。
           *
           * 实测：不重新抓时，登录成功 0 秒内用保存的 Cookie 请求
           * `/kbcx/queryGrkb` 直接返回 230 字节的「页面异常」跳转脚本；
           * 重新抓之后同一份 Cookie 能稳定读到课表。
           */
          const fresh = await session.cookies().catch(() => cookies);
          return { ok: true, cookies: fresh, waitedMs: Date.now() - started, probe, verify: lastVerify };
        }
        // 数据抓不到：会话还没真建立，继续等用户登录。
        streak = 0;
      } else if (streak >= 2 && options.verify === undefined) {
        return { ok: true, cookies, waitedMs: Date.now() - started, probe };
      }
    } else {
      streak = 0;
    }

    options.onProgress?.({
      waitedMs: Date.now() - started,
      phase: probe.ok ? 'confirming' : 'waiting-login',
      probe,
      verify: lastVerify,
      // 只在**这一轮真的尝试过**时带上，否则页面会一直显示上一次的旧结果，
      // 让人以为还在反复重试。
      enter: enterTriedThisRound ? lastEnter : undefined,
      enterTries,
    });
    enterTriedThisRound = false;
    await delay(pollMs);
  }

  return {
    ok: false,
    reason: lastProbe?.reason === 'session-expired' ? 'session-expired' : 'timeout',
    waitedMs: Date.now() - started,
    message: lastProbe?.ok === true && lastVerify !== null
      ? `登录看起来完成了，但抓数据失败：${lastVerify.message ?? lastVerify.reason ?? '未知原因'}`
      : `等了 ${Math.round(timeoutMs / 60000)} 分钟还没检测到登录完成。请在浏览器里完成统一身份认证登录，并等页面跳回教务首页。`,
    probe: lastProbe,
    verify: lastVerify,
  };
}

/**
 * 一次性登录：拉起浏览器 → 等用户登录 → 返回 Cookie。
 * 调用方负责在 finally 里 close。
 * @param {object} options
 * @returns {Promise<{session: BrowserSession, result: object}>}
 */
export async function beginLogin(options) {
  const session = new BrowserSession(options);
  await session.start();
  return session;
}

/** 临时目录里有没有遗留的登录 profile（上次崩溃或强杀留下的）。 */
export async function listStaleProfiles() {
  const root = tmpdir();
  try {
    const names = await readdir(root);
    return names.filter((name) => name.startsWith('hita-login-')).map((name) => join(root, name));
  } catch {
    return [];
  }
}

/**
 * 清掉遗留的登录 profile。
 *
 * 登录时如果插件被强杀（宿主重启、用户关进程），`close()` 没机会跑，
 * 临时目录就会一直留着 —— 里面是完整的浏览器 profile，几百个文件。
 * 每次登录前顺手扫一遍，超过 1 小时的视为陈旧（正在用的那次不会有这么久）。
 *
 * @returns {Promise<number>} 清掉的个数
 */
export async function cleanStaleProfiles() {
  const dirs = await listStaleProfiles();
  let removed = 0;
  for (const dir of dirs) {
    try {
      const info = await stat(dir);
      if (Date.now() - info.mtimeMs < 60 * 60 * 1000) continue;
      await rm(dir, { recursive: true, force: true });
      removed += 1;
    } catch { /* 正在用或没权限，跳过 */ }
  }
  return removed;
}

export { delay };
