/**
 * dsh-hita · 教务 HTTP 底座（第六版：多校区共用）
 *
 * 从 `registrar.js` 抽出来的一层：一个 Cookie 罐 + 一次带网关判定的请求。
 *
 * 抽出来的理由很实在：本部是「iVPN 网关 + HTML 表单」，深圳是「aTrust + JSON
 * 接口」，威海是「WebVPN 反代 + 旧版 HTML」。三条链路**共用同一个 Cookie 语义与
 * 同一套「连不上 ≠ 会话失效」的判定**，只有请求形状不同。把底座留在一处，
 * 三个校区就不会各写一份、各自踩同一个坑（同名 Cookie 挤掉真会话、302 被当成
 * 登录成功、网络错误被报成 HTTP 错误）。
 *
 * 这里只做三件事：存 Cookie、发请求、认网关。解析在各自的 registrar 里。
 */

/** 浏览器 UA。教务与网关都按 UA 分流，别用 Node 默认的。 */
export const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36';

/** 单次请求超时。 */
export const TIMEOUT_MS = 20000;

/** iVPN/aTrust 网关的验证端点（本部与深圳共用同一套 Sangfor 网关）。 */
export const GATEWAY_VERIFY = '/controller/v1/public/verify';

/* --------------------------------------------------------------- Cookie */

/**
 * 一个 Cookie 罐。教务会跨域跳转并在每一跳 Set-Cookie，要自己维护。
 *
 * 按 **name + path** 存，不是只按 name：浏览器里同一个名字可能有多条
 * （不同 path、不同域），教务域下就有十几个同名 `name=value` 占位。
 * 只按 name 去重会把真正的 `JSESSIONID` 挤掉。
 *
 * 发请求时按目标路径过滤 —— 与浏览器行为一致：path=/css 的 Cookie
 * 不该出现在 /kbcx/queryGrkb 的请求里。
 */
export class Jar {
  /**
   * @param {Array<object>} cookies 初始 Cookie
   * @param {string} [defaultDomain] 本轮请求的目标域；`absorb` 拿到的
   *   `Set-Cookie` 不带 Domain 属性时按它补上 —— 否则 `export()` 出来是一堆
   *   `domain: ''` 的条目，再进 `filterCookies` 时会被当成「跨域垃圾」整批丢掉，
   *   表现就是「登录成功，但下一次导入说没有会话」。
   */
  constructor(cookies = [], defaultDomain = '') {
    /** @type {Map<string, {name: string, value: string, path: string, domain: string}>} */
    this.map = new Map();
    this.defaultDomain = String(defaultDomain ?? '').toLowerCase();
    for (const cookie of cookies) {
      const name = String(cookie?.name ?? '').trim();
      if (name === '') continue;
      const value = String(cookie?.value ?? '');
      // 教务首页每次请求都下一堆 name=value 占位，它们不是会话。
      if (name === 'name' && value === 'value') continue;
      const path = String(cookie?.path ?? '/') || '/';
      const domain = String(cookie?.domain ?? '').toLowerCase();
      this.map.set(`${name}\u0000${path}`, { name, value, path, domain });
    }
    this.dirty = false;
  }

  /**
   * 拼成请求头。带 `requestPath` 时只发路径匹配的那些。
   * @param {string} [requestPath]
   */
  header(requestPath = undefined) {
    const list = [...this.map.values()];
    const picked = requestPath === undefined ? list : list.filter((c) => {
      const p = c.path || '/';
      if (p === '/') return true;
      if (requestPath === p) return true;
      return requestPath.startsWith(p.endsWith('/') ? p : `${p}/`);
    });
    return picked.map((c) => `${c.name}=${c.value}`).join('; ');
  }

  /** 某个名字的 Cookie 值（多条时取第一条非空）。 */
  get(name) {
    const key = String(name).toLowerCase();
    for (const cookie of this.map.values()) {
      if (cookie.name.toLowerCase() === key && String(cookie.value) !== '') return String(cookie.value);
    }
    return '';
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
      // 从属性里取 Path，缺省按请求路径的目录推（简化：默认 '/'）。
      const pathMatch = /;\s*path=([^;]+)/i.exec(line);
      const path = pathMatch === null ? '/' : pathMatch[1].trim();
      /**
       * Domain：Set-Cookie 没写 Domain 时，这条 Cookie 属于**当前请求的域**
       * （浏览器就是这么处理的）。这里必须补上 —— `export()` 的结果会被存进
       * session.json，而 `filterCookies` 读回来时用 domain 做域校验；空 domain
       * 的条目会被判成「不属于本校区」整批丢弃，于是「登录成功、下次却读不到」。
       */
      const domainMatch = /;\s*domain=([^;]+)/i.exec(line);
      const domain = domainMatch === null
        ? this.defaultDomain
        : domainMatch[1].trim().replace(/^\./, '').toLowerCase();
      const key = `${name}\u0000${path}`;
      const current = this.map.get(key);
      if (current === undefined || current.value !== value) {
        this.map.set(key, { name, value, path, domain });
        this.dirty = true;
      }
    }
  }

  /** 导出成可持久化的形状。 */
  export() {
    // 必须带 path 与 domain：
    // - path：回存后下一次要按路径过滤重发，只留 name/value 会让 `/authserver`
    //   下的 Cookie 被发到教务请求里（浏览器绝不会这么做）；
    // - domain：读回来时 `filterCookies` 用它做域校验，缺了会被整批丢弃。
    return [...this.map.values()].map((c) => ({
      name: c.name, value: c.value, path: c.path, domain: c.domain,
    }));
  }

  get size() {
    return this.map.size;
  }
}

/**
 * 一次教务请求，含网关验证与登录态判定。
 *
 * 与第五版相比多三个可选字段，用来服务深圳/威海：
 * - `json`：请求体是 JSON（深圳的成绩、GPA 接口）；
 * - `headers`：`X-Requested-With` / `RoleCode` / `Origin` / `Referer` —— 深圳
 *   新教务按这几个头分流，缺了会回登录页；
 * - `follow: false`：**不跟随 3xx**，把跳转交给调用方判断。深圳/威海要靠
 *   Location 认出「被弹到 CAS / 被网关拦下」，跟着跳只会拿到一个 HTML 登录页，
 *   再被判成「解析失败」—— 看起来像页面改版，其实是会话没了。
 *
 * @param {Jar} jar
 * @param {string} base
 * @param {string} path
 * @param {{method?: string, form?: string, json?: string, headers?: object,
 *          follow?: boolean, gatewayCheck?: boolean, timeoutMs?: number}} [options]
 * @returns {Promise<{status: number, body: string, gateway: string, location?: string}>}
 */
export async function request(jar, base, path, options = {}) {
  let url = base + path;
  let method = options.method ?? 'GET';
  let form = options.form;
  let json = options.json;
  const extraHeaders = options.headers ?? {};
  const follow = options.follow !== false;
  const gatewayCheck = options.gatewayCheck !== false;
  const timeoutMs = Number(options.timeoutMs) > 0 ? Number(options.timeoutMs) : TIMEOUT_MS;

  for (let hop = 0; hop < 8; hop++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    let response;
    // 按目标路径取 Cookie：与浏览器一致，path=/css 之类的不该出现在
    // /kbcx 的请求里。用当前这一跳的 path 而不是最初的 path，
    // 因为重定向会换路径。
    let hopPath = '/';
    try { hopPath = new URL(url).pathname || '/'; } catch { hopPath = '/'; }
    const cookieHeader = jar.header(hopPath);
    const body = json !== undefined ? json : form;
    try {
      response = await fetch(url, {
        method,
        signal: controller.signal,
        redirect: 'manual',
        headers: {
          'user-agent': UA,
          accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
          'accept-language': 'zh-CN,zh;q=0.9',
          ...extraHeaders,
          ...(cookieHeader === '' ? {} : { cookie: cookieHeader }),
          ...(body === undefined
            ? {}
            : {
              'content-type': json !== undefined
                ? 'application/json; charset=UTF-8'
                : 'application/x-www-form-urlencoded; charset=UTF-8',
            }),
        },
        ...(body === undefined ? {} : { body }),
      });
    } catch (error) {
      /**
       * fetch 抛异常 = **连不上**，不是教务返回了错误状态码。
       *
       * 两者要分开：连不上是「网络/VPN 层不通」，重登也没用；
       * 返回 4xx/5xx 才是服务端层面的问题。
       * 之前统一报 `http-error`，用户看到「教务返回 HTTP 500」会以为是教务挂了，
       * 实际是本地到网关的连接都没建立起来。
       */
      const cause = String(error?.cause?.code ?? error?.cause?.message ?? '');
      return {
        status: 0,
        body: '',
        gateway: 'network-error',
        detail: `${String(error?.message ?? error)}${cause === '' ? '' : ` (${cause})`}`,
      };
    } finally {
      clearTimeout(timer);
    }
    jar.absorb(response);

    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get('location') ?? '';
      if (!follow) {
        // 交给调用方判断：是被网关拦了、被弹回 CAS，还是正常的应用内跳转。
        return { status: response.status, body: '', gateway: 'redirect', location };
      }
      if (gatewayCheck && location.includes(GATEWAY_VERIFY)) {
        const verdict = await followGateway(jar, location);
        if (verdict === 'need-login') return { status: 401, body: '', gateway: 'need-login' };
        continue;
      }
      if (location === '') return { status: response.status, body: '', gateway: 'redirect', location };
      url = new URL(location, url).toString();
      if (response.status === 303 || ((response.status === 301 || response.status === 302) && method !== 'GET')) {
        method = 'GET';
        form = undefined;
        json = undefined;
      }
      continue;
    }

    const text = await response.text();

    // 网关验证页（200 + 一段跳转脚本）
    if (gatewayCheck && text.includes(GATEWAY_VERIFY) && text.includes('locationUrl')) {
      const match = text.match(/locationUrl\s*=\s*"([^"]+)"/);
      if (match !== null) {
        const verdict = await followGateway(jar, match[1].replace(/&amp;/g, '&'));
        if (verdict === 'need-login') return { status: 401, body: '', gateway: 'need-login' };
        continue;
      }
    }

    if (text.includes('页面过期')) return { status: 401, body: text, gateway: 'session-expired' };

    if (response.status < 200 || response.status >= 300) {
      return { status: response.status, body: text, gateway: 'http-error' };
    }
    return { status: response.status, body: text, gateway: 'ok' };
  }
  throw new Error('教务重定向次数过多（8 跳），可能是网关在循环要求验证。');
}

/**
 * 走一遍网关 verify。
 * @returns {Promise<'ok'|'need-login'>}
 */
export async function followGateway(jar, location) {
  const url = location.startsWith('http') ? location : `https://ivpn.hit.edu.cn:443${location}`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const response = await fetch(url, {
      signal: controller.signal,
      redirect: 'manual',
      headers: { 'user-agent': UA, cookie: jar.header(), accept: 'text/html' },
    });
    jar.absorb(response);
    const next = response.headers.get('location') ?? '';
    // dest 里带 login（%23%21%2Flogin = #!/login）就是网关判定未登录。
    if (/dest=%23%21%2Flogin/i.test(next) || /dest=#!\/login/i.test(next)) return 'need-login';
    const body = await response.text();
    if (body.includes('dest=%23%21%2Flogin') || body.includes('portal/shortcut.html')) return 'need-login';
    return 'ok';
  } catch {
    return 'need-login';
  } finally {
    clearTimeout(timer);
  }
}

/**
 * 目标 URL 是否被重定向到了「登录/认证」类地址。
 *
 * 深圳与威海都要靠它判断会话还在不在：两个校区的共同点是
 * **未登录时不会回「页面过期」，而是 302 到认证页**。跟着跳过去只会拿到
 * 一个登录页 HTML，再被下游解析成「没读到数据」—— 用户看到的是「导入为空」，
 * 而真实原因是会话没了。
 *
 * @param {string} location 重定向目标（可能是相对路径）
 * @param {string[]} markers 命中即视为需要登录
 */
export function isLoginRedirect(location, markers) {
  const raw = String(location ?? '');
  if (raw === '') return false;
  const lower = raw.toLowerCase();
  return markers.some((marker) => lower.includes(String(marker).toLowerCase()));
}
