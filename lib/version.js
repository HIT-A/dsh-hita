/**
 * dsh-hita · 语义化版本小工具（零第三方依赖）
 *
 * 为什么自己写：插件一直是零依赖，装了就能跑；为了比较两个版本号再拉一个
 * `semver` 进来，会把「所有插件依赖都装在 profile 里」这个简单模型变复杂。
 * 另一个原因是自检要在没有 `npm install` 的仓库里直接跑。
 *
 * 只实现本项目真正用到的部分，但按 semver 2.0.0：
 * - 版本解析与 precedence（`1.10.0 > 1.9.9`、`1.1.0-beta < 1.1.0`）；
 * - build metadata 不参与比较（`1.0.0` 与 `1.0.0+build` precedence 相同，
 *   但不是同一个字符串版本）；
 * - 常用范围：`^`、`~`、`>=`、`<=`、`>`、`<`、`=`、`x`、`*`、连字符范围与 `||`。
 *
 * 与 `dsh-app-boot` 的 `unmetRequirements` 保持同一套语义：范围比较时
 * **预发布版本参与匹配**（等价于 `semver.satisfies(..., { includePrerelease: true })`）。
 */

const IDENT = '[0-9A-Za-z-]+';
const SEMVER_RE = new RegExp(
  `^v?(0|[1-9]\\d*)\\.(0|[1-9]\\d*)\\.(0|[1-9]\\d*)`
  + `(?:-(${IDENT}(?:\\.${IDENT})*))?`
  + `(?:\\+(${IDENT}(?:\\.${IDENT})*))?$`,
);

/** 解析失败时返回 null，不抛错 —— 调用方大多是在处理外部数据。 */
export function parseVersion(value) {
  if (typeof value !== 'string') return null;
  const match = SEMVER_RE.exec(value.trim());
  if (match === null) return null;
  const prerelease = match[4] === undefined ? [] : match[4].split('.');
  // 数字标识符不允许前导零（semver 2.0.0 §9）。
  for (const id of prerelease) {
    if (/^\d+$/.test(id) && id.length > 1 && id.startsWith('0')) return null;
  }
  return {
    raw: value.trim(),
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
    prerelease,
    build: match[5] === undefined ? [] : match[5].split('.'),
  };
}

/** 等价于 semver.valid()：合法返回去空白后的版本，否则 null。 */
export function validVersion(value) {
  const parsed = parseVersion(value);
  return parsed === null ? null : parsed.raw;
}

function asParsed(value) {
  if (value !== null && typeof value === 'object' && Number.isInteger(value.major)) return value;
  return parseVersion(value);
}

/** 数字标识符按数值比，纯数字小于带字母的标识符。 */
function compareIdentifier(a, b) {
  const an = /^\d+$/.test(a);
  const bn = /^\d+$/.test(b);
  if (an && bn) {
    // 避免超大数字落到浮点精度：先比长度，再比字符串。
    if (a.length !== b.length) return a.length < b.length ? -1 : 1;
    return a === b ? 0 : (a < b ? -1 : 1);
  }
  if (an) return -1;
  if (bn) return 1;
  return a === b ? 0 : (a < b ? -1 : 1);
}

function comparePrerelease(a, b) {
  if (a.length === 0 && b.length === 0) return 0;
  if (a.length === 0) return 1;
  if (b.length === 0) return -1;
  const len = Math.max(a.length, b.length);
  for (let i = 0; i < len; i += 1) {
    if (a[i] === undefined) return -1;
    if (b[i] === undefined) return 1;
    const diff = compareIdentifier(a[i], b[i]);
    if (diff !== 0) return diff;
  }
  return 0;
}

/**
 * semver precedence：负数表示 a < b，0 表示 precedence 相同，正数表示 a > b。
 * build metadata 被忽略；无法解析的版本抛错（调用方通常会先 validVersion）。
 */
export function compareVersions(a, b) {
  const left = asParsed(a);
  const right = asParsed(b);
  if (left === null) throw new Error(`无效版本号：${String(a)}`);
  if (right === null) throw new Error(`无效版本号：${String(b)}`);
  if (left.major !== right.major) return left.major < right.major ? -1 : 1;
  if (left.minor !== right.minor) return left.minor < right.minor ? -1 : 1;
  if (left.patch !== right.patch) return left.patch < right.patch ? -1 : 1;
  return comparePrerelease(left.prerelease, right.prerelease);
}

/**
 * 两个版本字符串是否**同一个版本**。
 *
 * 注意与 precedence 的区别：`compareVersions('1.0.0', '1.0.0+build')` 是 0
 * （semver 规定 build metadata 不参与比较），但两个版本字符串并不相同；
 * 所以这里额外比较 build metadata。
 */
export function sameVersion(a, b) {
  const left = parseVersion(a);
  const right = parseVersion(b);
  if (left === null || right === null) return false;
  return left.major === right.major
    && left.minor === right.minor
    && left.patch === right.patch
    && comparePrerelease(left.prerelease, right.prerelease) === 0
    && left.build.length === right.build.length
    && left.build.every((part, index) => part === right.build[index]);
}

/**
 * 更新幅度。接口约定只有 major / minor / patch / none；
 * 同一 patch 内从预发布走到正式版（`1.1.0-beta` → `1.1.0`）按 patch 计。
 */
export function diffVersion(from, to) {
  const left = asParsed(from);
  const right = asParsed(to);
  if (left === null || right === null) throw new Error('无效版本号');
  const cmp = compareVersions(left, right);
  if (cmp === 0) return 'none';
  if (cmp > 0) return diffVersion(right, left);
  if (left.major !== right.major) return 'major';
  if (left.minor !== right.minor) return 'minor';
  return 'patch';
}

/* ------------------------------------------------------------- 版本范围 */

function makeVersion(major, minor, patch, prerelease = []) {
  return { major, minor, patch, prerelease, build: [] };
}

/**
 * 解析范围里的「部分版本」：允许缺项与 x/X/*。
 * `1.2.3-beta` 的 prerelease 保留；`1.2.x` 的 patch 为 null。
 */
function parsePartial(text) {
  let raw = String(text).trim();
  if (raw.startsWith('v') || raw.startsWith('=')) raw = raw.slice(1);
  if (raw === '') return null;
  // build metadata 对范围没有意义，直接丢掉。
  const plus = raw.indexOf('+');
  if (plus >= 0) raw = raw.slice(0, plus);
  let prerelease = [];
  const dash = raw.indexOf('-');
  if (dash >= 0) {
    const pre = raw.slice(dash + 1);
    raw = raw.slice(0, dash);
    if (pre === '') return null;
    prerelease = pre.split('.');
  }
  const parts = raw.split('.');
  if (parts.length > 3) return null;
  const numbers = [];
  let wildcardAt = -1;
  for (let i = 0; i < parts.length; i += 1) {
    const part = parts[i];
    if (part === 'x' || part === 'X' || part === '*') {
      if (wildcardAt < 0) wildcardAt = i;
      numbers.push(null);
      continue;
    }
    if (wildcardAt >= 0) return null;
    if (!/^(0|[1-9]\d*)$/.test(part)) return null;
    numbers.push(Number(part));
  }
  // 有 prerelease 时必须是完整三元组，否则 `^1.2-beta` 这种没有确定意义。
  if (prerelease.length > 0 && numbers.length !== 3) return null;
  return {
    major: numbers[0] ?? null,
    minor: numbers[1] === undefined ? null : numbers[1],
    patch: numbers[2] === undefined ? null : numbers[2],
    prerelease,
    specified: numbers.length,
  };
}

function filled(p) {
  return makeVersion(p.major ?? 0, p.minor ?? 0, p.patch ?? 0, p.prerelease ?? []);
}

/** 部分版本的上界：`1.2` → 1.3.0，`1` → 2.0.0，`1.2.3` → 1.2.4（仅用于 <= 与 ~）。 */
function nextPartial(p) {
  if (p.specified <= 1 || p.major === null) return makeVersion((p.major ?? 0) + 1, 0, 0);
  if (p.minor === null) return makeVersion(p.major, 0, 0);
  // `1.2.x` 的 patch 是通配，上界应当是 1.3.0 而不是 1.2.1。
  if (p.patch === null) return makeVersion(p.major, p.minor + 1, 0);
  return makeVersion(p.major, p.minor, p.patch + 1);
}

function pushComparator(list, op, version) {
  list.push({ op, version });
}

/** `^` 上界：0.x 与 0.0.x 要停在小版本上，否则会跨到不兼容的下一版。 */
function caretUpper(p) {
  const major = p.major ?? 0;
  const minor = p.minor ?? 0;
  const patch = p.patch ?? 0;
  if (major > 0) return makeVersion(major + 1, 0, 0);
  if (p.specified === 1) return makeVersion(1, 0, 0);
  if (minor > 0) return makeVersion(0, minor + 1, 0);
  if (p.specified >= 3 && p.patch !== null) return makeVersion(0, 0, patch + 1);
  return makeVersion(0, 1, 0);
}

function tildeUpper(p) {
  const major = p.major ?? 0;
  const minor = p.minor ?? 0;
  if (p.specified <= 1 || p.minor === null) return makeVersion(major + 1, 0, 0);
  return makeVersion(major, minor + 1, 0);
}

/**
 * 把单个 comparator 展开成若干 `{op, version}`。
 * invalid 时返回 null，让整个范围判为不满足（engines.dsh 写错时宁可不给装）。
 */
function addComparator(list, token) {
  const match = /^(\^|~|>=|<=|>|<|=)?(.*)$/.exec(token);
  if (match === null) return false;
  const op = match[1] ?? '';
  const rest = match[2];
  if (rest === '') return false;
  if (rest === '*' || rest === 'x' || rest === 'X') return true;

  const p = parsePartial(rest);
  if (p === null || p.major === null) return false;
  const exact = p.specified === 3 && p.patch !== null;
  const lower = filled(p);

  if (op === '^') {
    pushComparator(list, '>=', lower);
    pushComparator(list, '<', caretUpper(p));
    return true;
  }
  if (op === '~') {
    pushComparator(list, '>=', lower);
    pushComparator(list, '<', tildeUpper(p));
    return true;
  }
  if (op === '' || op === '=') {
    if (exact) {
      pushComparator(list, '=', lower);
      return true;
    }
    pushComparator(list, '>=', lower);
    pushComparator(list, '<', nextPartial(p));
    return true;
  }
  if (op === '>=') {
    pushComparator(list, '>=', lower);
    return true;
  }
  if (op === '>') {
    if (exact) pushComparator(list, '>', lower);
    else pushComparator(list, '>=', nextPartial(p));
    return true;
  }
  if (op === '<') {
    pushComparator(list, '<', lower);
    return true;
  }
  if (op === '<=') {
    if (exact) pushComparator(list, '<=', lower);
    else pushComparator(list, '<', nextPartial(p));
    return true;
  }
  return false;
}

/** 一个 comparator set：空白分隔的部分，外加连字符范围。 */
function parseComparatorSet(text) {
  const raw = text.trim();
  const comparators = [];
  if (raw === '' || raw === '*' || raw === 'x' || raw === 'X') return { comparators };

  const hyphen = /^(\S+)\s+-\s+(\S+)$/.exec(raw);
  if (hyphen !== null) {
    const from = parsePartial(hyphen[1]);
    const to = parsePartial(hyphen[2]);
    if (from === null || to === null || from.major === null) return null;
    pushComparator(comparators, '>=', filled(from));
    if (to.specified === 3 && to.patch !== null) pushComparator(comparators, '<=', filled(to));
    else pushComparator(comparators, '<', nextPartial(to));
    return { comparators };
  }

  for (const token of raw.split(/\s+/)) {
    if (!addComparator(comparators, token)) return null;
  }
  return { comparators };
}

function testComparator(version, comparator) {
  const cmp = compareVersions(version, comparator.version);
  switch (comparator.op) {
    case '>=': return cmp >= 0;
    case '>': return cmp > 0;
    case '<=': return cmp <= 0;
    case '<': return cmp < 0;
    case '=': return cmp === 0;
    default: return false;
  }
}

/**
 * 判断版本是否落在范围内。
 *
 * 默认 `includePrerelease: true`，与 DSH 校验插件 `engines.dsh` 的行为一致：
 * 例如 `0.2.2-rc.5` 满足 `^0.2.1-rc.1`。
 *
 * @param {string} version
 * @param {string} range
 * @param {{includePrerelease?: boolean}} [options]
 */
export function satisfiesRange(version, range, options = {}) {
  const parsed = parseVersion(version);
  if (parsed === null) return false;
  if (typeof range !== 'string' || range.trim() === '') return false;
  const includePrerelease = options.includePrerelease !== false;

  const alternatives = range.split(/\s*\|\|\s*/);
  for (const alternative of alternatives) {
    const set = parseComparatorSet(alternative);
    if (set === null) continue;
    if (!set.comparators.every((comparator) => testComparator(parsed, comparator))) continue;
    if (!includePrerelease && parsed.prerelease.length > 0) {
      // 标准 semver：预发布版本只有在某个 comparator 带同一 tuple 的预发布时才放行。
      const allowed = set.comparators.some((comparator) => comparator.version.prerelease.length > 0
        && comparator.version.major === parsed.major
        && comparator.version.minor === parsed.minor
        && comparator.version.patch === parsed.patch);
      if (!allowed) continue;
    }
    return true;
  }
  return false;
}

/**
 * 是否为「更高版本」——`1.2.0` 高于 `1.1.9`，`1.1.0-beta` 低于 `1.1.0`。
 * 供更新检测直接使用，避免调用方自己记住比较方向。
 */
export function isNewerVersion(latest, current) {
  try {
    return compareVersions(latest, current) > 0;
  } catch {
    return false;
  }
}
