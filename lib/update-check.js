/**
 * dsh-hita · 版本更新检测（宿主侧，只读）
 *
 * 只做一件事：拿**本包版本**与 npm registry 上 `dist-tags.latest` 比一下，
 * 告诉页面与 agent 有没有新版本。它不下载 tarball、不写 state.json、不调用
 * plugin_manager、不重启进程 —— 安装永远由用户通过 plugin_manager 自己完成。
 *
 * 网络数据只取公开元数据：
 * - `dist-tags.latest`：最新版本号；
 * - `time[latest]`：发布时间；
 * - `versions[latest].engines.dsh`：新版本要求的 DSH 范围。
 *
 * 失败是常态（断网、registry 抽风），所以所有失败都归一成
 * `{ ok:false, reason, message }`，不向页面或工具抛异常。
 *
 * 缓存放在进程内：成功 6 小时、失败 10 分钟；`force` 绕过。
 * 页面与 agent 工具共用同一个 checker，因此也共用同一份缓存。
 */

import { readFileSync, realpathSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';
import { parseVersion, compareVersions, diffVersion, satisfiesRange } from './version.js';

/** 包名：本插件只检测自己，不做多包管理。 */
export const PACKAGE_NAME = 'dsh-hita';

/** npm registry 默认地址；`HITA_UPDATE_REGISTRY` 留给本地假 registry 验收。 */
export const DEFAULT_REGISTRY = 'https://registry.npmjs.org';

/** 请求超时上限（需求要求 ≤ 5 秒）。 */
export const REQUEST_TIMEOUT_MS = 5000;

/** 成功结果缓存 6 小时。 */
export const SUCCESS_TTL_MS = 6 * 60 * 60 * 1000;

/** 失败结果缓存 10 分钟，避免断网时反复打 registry。 */
export const FAILURE_TTL_MS = 10 * 60 * 1000;

/** 安装命令只是提示，插件不会执行它。 */
export const INSTALL_HINT = `plugin_manager install_bundle ${PACKAGE_NAME}`;

class UpdateCheckError extends Error {
  constructor(reason, message) {
    super(message);
    this.name = 'UpdateCheckError';
    this.reason = reason;
  }
}

/* --------------------------------------------------------- 本包与 DSH 版本 */

let manifestCache = null;

/** 读本包 package.json（安装后就是插件自己的版本）。 */
function readManifest() {
  if (manifestCache !== null) return manifestCache;
  try {
    manifestCache = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  } catch {
    manifestCache = {};
  }
  return manifestCache;
}

/** 从 repository 字段推出 GitHub 仓库（用于 Release 链接）。 */
function repositorySlug(manifest) {
  const url = typeof manifest?.repository === 'string'
    ? manifest.repository
    : (typeof manifest?.repository?.url === 'string' ? manifest.repository.url : '');
  const match = /github\.com[/:]([^/]+)\/([^/.]+?)(?:\.git)?$/.exec(url);
  return match === null ? '' : `${match[1]}/${match[2]}`;
}

function readJsonFile(path) {
  try {
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    return null;
  }
}

/**
 * 找出当前运行的 DSH 版本。
 *
 * DSH 没有把版本挂到 Cordis 服务上，但 `dsh-app-boot` 的 package.json 就是
 * 运行时版本（`unmetRequirements` 也从那里读）。这里按从近到远找候选：
 * 1. `HITA_DSH_VERSION`（验收/离线测试用）；
 * 2. 直接按 Node 解析 `@deepseek-ai/dsh-app-boot/package.json`；
 * 3. 从插件自己、`process.argv[1]`（含 realpath 后的真实入口）、cwd
 *    逐级向上找 node_modules。
 *
 * 找不到就返回 null；页面会显示「无法确认当前 DSH 版本」，而不是假装兼容。
 */
export function detectDshVersion() {
  const override = process.env.HITA_DSH_VERSION;
  if (typeof override === 'string' && parseVersion(override) !== null) return override.trim();

  const candidates = [];
  const seen = new Set();
  const push = (path) => {
    if (typeof path !== 'string' || path === '' || seen.has(path)) return;
    seen.add(path);
    candidates.push(path);
  };
  const addAncestors = (start) => {
    let dir = start;
    for (let depth = 0; depth < 12 && dir !== '' && dir !== undefined; depth += 1) {
      push(join(dir, 'package.json'));
      push(join(dir, 'node_modules', '@deepseek-ai', 'dsh-app-boot', 'package.json'));
      push(join(dir, 'node_modules', '@deepseek-ai', 'dsh', 'package.json'));
      push(join(dir, 'node_modules', '@deepseek-ai', 'dsh', 'node_modules', '@deepseek-ai', 'dsh-app-boot', 'package.json'));
      // 全局 npm 安装：可执行文件在 <prefix>/bin，包在 <prefix>/lib/node_modules。
      push(join(dir, 'lib', 'node_modules', '@deepseek-ai', 'dsh-app-boot', 'package.json'));
      push(join(dir, 'lib', 'node_modules', '@deepseek-ai', 'dsh', 'package.json'));
      const parent = dirname(dir);
      if (parent === dir) break;
      dir = parent;
    }
  };

  /** 安装包常常是符号链接（/usr/local/bin/dsh → lib/bin.js）；按真实路径再找一轮。 */
  const realpathOrSame = (path) => {
    try {
      return realpathSync(path);
    } catch {
      return path;
    }
  };
  const resolveFrom = (base) => {
    try {
      push(createRequire(base).resolve('@deepseek-ai/dsh-app-boot/package.json'));
    } catch { /* 这一处解析不到，继续下一处。 */ }
  };

  resolveFrom(import.meta.url);
  const argv = typeof process.argv[1] === 'string' ? process.argv[1] : '';
  if (argv !== '') {
    resolveFrom(pathToFileURL(argv).href);
    resolveFrom(pathToFileURL(realpathOrSame(argv)).href);
  }

  try {
    addAncestors(dirname(fileURLToPath(import.meta.url)));
  } catch { /* 非 file: URL 时忽略。 */ }
  if (argv !== '') {
    addAncestors(dirname(realpathOrSame(argv)));
    addAncestors(dirname(argv));
  }
  addAncestors(dirname(realpathOrSame(process.execPath)));
  addAncestors(process.cwd());

  for (const path of candidates) {
    const manifest = readJsonFile(path);
    if (manifest === null) continue;
    if (manifest.name !== '@deepseek-ai/dsh-app-boot' && manifest.name !== '@deepseek-ai/dsh') continue;
    if (typeof manifest.version === 'string' && parseVersion(manifest.version) !== null) return manifest.version;
  }
  return null;
}

/* ------------------------------------------------------------------ 请求 */

function normalizeRegistry(value) {
  const text = String(value ?? '').trim();
  if (text === '') return DEFAULT_REGISTRY;
  return text.replace(/\/+$/, '');
}

/**
 * 请求 registry 的包文档。
 * @param {{fetchImpl: Function, registry: string, timeoutMs: number, userAgent: string}} options
 * @returns {Promise<{latest: string, requiredDsh: string, publishedAt: string}>}
 */
async function fetchLatest(options) {
  const { fetchImpl, registry, timeoutMs, userAgent } = options;
  const url = `${registry}/${PACKAGE_NAME}`;
  const controller = new AbortController();
  // 超时要覆盖「连不上」与「响应头回来了、body 一直不回来」两种情况。
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const timedOut = () => {
    if (controller.signal.aborted) {
      return new UpdateCheckError('network-error', `请求 npm registry 超时（${timeoutMs} 毫秒）`);
    }
    return null;
  };
  try {
    let response;
    try {
      response = await fetchImpl(url, {
        method: 'GET',
        headers: { accept: 'application/json', 'user-agent': userAgent },
        signal: controller.signal,
      });
    } catch (error) {
      throw timedOut()
        ?? new UpdateCheckError('network-error', `无法连接 npm registry：${String(error?.message ?? error)}`);
    }

    if (response !== null && response !== undefined && (response.ok === false || (response.status ?? 200) >= 400)) {
      throw new UpdateCheckError('http-error', `npm registry 返回 HTTP ${response.status ?? '错误'}`);
    }

    let body;
    try {
      body = await response.json();
    } catch {
      throw timedOut() ?? new UpdateCheckError('bad-response', 'npm registry 返回的不是 JSON');
    }

    const latest = body?.['dist-tags']?.latest;
    if (typeof latest !== 'string' || parseVersion(latest) === null) {
      throw new UpdateCheckError('bad-response', 'npm registry 没有给出有效的 dist-tags.latest');
    }
    const info = body?.versions?.[latest];
    const requiredDsh = typeof info?.engines?.dsh === 'string' ? info.engines.dsh : '';
    const publishedAt = typeof body?.time?.[latest] === 'string' ? body.time[latest] : '';
    return { latest: latest.trim(), requiredDsh, publishedAt };
  } finally {
    clearTimeout(timer);
  }
}

/* ------------------------------------------------------------------ checker */

/**
 * 建一个更新检查器。页面接口与 agent 工具共用同一个实例，缓存也就共用。
 *
 * @param {{
 *   currentVersion?: string,
 *   dshVersion?: string|null,
 *   registryUrl?: string,
 *   fetchImpl?: Function,
 *   timeoutMs?: number,
 *   successTtlMs?: number,
 *   failureTtlMs?: number,
 *   now?: () => number,
 * }} [options]
 */
export function createUpdateChecker(options = {}) {
  const manifest = readManifest();
  const currentVersion = options.currentVersion ?? (typeof manifest.version === 'string' ? manifest.version : '0.0.0');
  const dshVersion = options.dshVersion !== undefined ? options.dshVersion : detectDshVersion();
  const registry = normalizeRegistry(options.registryUrl ?? process.env.HITA_UPDATE_REGISTRY ?? DEFAULT_REGISTRY);
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  const timeoutMs = Number.isFinite(options.timeoutMs) && options.timeoutMs > 0
    ? options.timeoutMs
    : REQUEST_TIMEOUT_MS;
  const successTtlMs = Number.isFinite(options.successTtlMs) ? options.successTtlMs : SUCCESS_TTL_MS;
  const failureTtlMs = Number.isFinite(options.failureTtlMs) ? options.failureTtlMs : FAILURE_TTL_MS;
  const now = typeof options.now === 'function' ? options.now : Date.now;
  const userAgent = `${PACKAGE_NAME}/${currentVersion}`;

  /** @type {{at: number, result: object}|null} */
  let cache = null;
  let inflight = null;
  let inflightForce = false;

  function releaseUrl(latest) {
    const repo = repositorySlug(manifest);
    return repo === ''
      ? `https://www.npmjs.com/package/${PACKAGE_NAME}/v/${encodeURIComponent(latest)}`
      : `https://github.com/${repo}/releases/tag/v${encodeURIComponent(latest)}`;
  }

  /**
   * 查询一次；默认走缓存，`force:true` 跳过。
   * @param {{force?: boolean, fetchImpl?: Function}} [checkOptions]
   */
  async function check(checkOptions = {}) {
    const force = checkOptions.force === true;
    const at = now();
    if (!force && cache !== null) {
      const ttl = cache.result.ok === true ? successTtlMs : failureTtlMs;
      if (at - cache.at <= ttl) return { ...cache.result, cached: true };
    }
    // 页面打开与 agent 同时问时只发一次请求；force 是用户明确要求，单独发。
    if (!force && inflight !== null) return inflight;
    if (force && inflight !== null && inflightForce) return inflight;

    const localFetch = checkOptions.fetchImpl ?? fetchImpl;
    const promise = runCheckWith(localFetch, at).then((result) => {
      cache = { at, result };
      return result;
    }).finally(() => {
      if (inflight === promise) {
        inflight = null;
        inflightForce = false;
      }
    });
    inflight = promise;
    inflightForce = force;
    return promise;
  }

  /** 实际执行，允许每次调用覆盖 fetch（验收时注入假 registry）。 */
  async function runCheckWith(localFetch, at) {
    try {
      if (typeof localFetch !== 'function') {
        throw new UpdateCheckError('network-error', '当前运行环境没有可用的 fetch');
      }
      if (parseVersion(currentVersion) === null) {
        throw new UpdateCheckError('bad-response', `本包版本号无法解析：${currentVersion}`);
      }
      const info = await fetchLatest({ fetchImpl: localFetch, registry, timeoutMs, userAgent });
      const hasUpdate = compareVersions(info.latest, currentVersion) > 0;
      const severity = hasUpdate ? diffVersion(currentVersion, info.latest) : 'none';
      let dshCompatible = null;
      if (info.requiredDsh === '') dshCompatible = true;
      else if (typeof dshVersion === 'string' && parseVersion(dshVersion) !== null) {
        dshCompatible = satisfiesRange(dshVersion, info.requiredDsh, { includePrerelease: true });
      }
      return {
        ok: true,
        current: currentVersion,
        latest: info.latest,
        hasUpdate,
        severity,
        dshCompatible,
        requiredDsh: info.requiredDsh,
        publishedAt: info.publishedAt,
        releaseUrl: releaseUrl(info.latest),
        installHint: INSTALL_HINT,
        checkedAt: new Date(at).toISOString(),
        cached: false,
        ...(typeof dshVersion === 'string' && dshVersion !== '' ? { dshVersion } : {}),
      };
    } catch (error) {
      const reason = error instanceof UpdateCheckError ? error.reason : 'network-error';
      const message = error instanceof UpdateCheckError
        ? error.message
        : `检查更新失败：${String(error?.message ?? error)}`;
      return {
        ok: false,
        current: currentVersion,
        reason,
        message,
        checkedAt: new Date(at).toISOString(),
        cached: false,
        ...(typeof dshVersion === 'string' && dshVersion !== '' ? { dshVersion } : {}),
      };
    }
  }

  return { check, currentVersion, dshVersion };
}
