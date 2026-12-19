/**
 * 自检：版本比较 + 更新检查（假 registry，不联网）。
 *
 * 覆盖验收清单里能离线钉住的部分：
 * - semver 优先级与版本范围（含 DSH 的 `includePrerelease` 语义）；
 * - registry 返回同版本 / 新版本 / 不兼容版本 / 5xx / 断网；
 * - 缓存命中不重复请求，`force` 绕过；失败缓存 10 分钟；
 * - 请求超时不会把工具或页面拖死。
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  parseVersion, validVersion, compareVersions, sameVersion, diffVersion, satisfiesRange,
} from '../lib/version.js';
import {
  createUpdateChecker, INSTALL_HINT, SUCCESS_TTL_MS, FAILURE_TTL_MS,
} from '../lib/update-check.js';

let pass = 0;
function ok(label, detail = '') {
  pass += 1;
  console.log(`  ✓ ${label}${detail ? `  ${detail}` : ''}`);
}

/* ---------------------------------------------------------- semver 纯函数 */

assert.equal(validVersion('1.2.3'), '1.2.3', '合法版本');
assert.equal(validVersion('1.2'), null, '缺 patch 不是完整版本');
assert.equal(validVersion('1.2.3.4'), null, '四段不是 semver');
assert.equal(validVersion('01.2.3'), null, '前导零不是 semver');
assert.equal(parseVersion('1.2.3-beta.1+build.9').prerelease.join('.'), 'beta.1', '解析预发布');
assert.equal(parseVersion('1.2.3-beta.1+build.9').build.join('.'), 'build.9', '解析 build');
ok('版本解析', '合法 / 非法 / 预发布 / build');

assert.equal(compareVersions('1.10.0', '1.9.9'), 1, '1.10.0 > 1.9.9（不是字符串比较）');
assert.equal(compareVersions('1.1.0-beta', '1.1.0'), -1, '预发布小于正式版');
assert.equal(compareVersions('1.0.0-alpha', '1.0.0-alpha.1'), -1, '标识符更少时更小');
assert.equal(compareVersions('1.0.0-alpha.1', '1.0.0-alpha.beta'), -1, '数字标识符小于字母');
assert.equal(compareVersions('1.0.0', '1.0.0+build'), 0, 'build metadata 不参与优先级');
assert.equal(sameVersion('1.0.0', '1.0.0+build'), false, 'build 不同 → 不是同一个版本');
assert.notEqual('1.0.0', '1.0.0+build', '版本字符串本身仍然不同');
assert.equal(compareVersions('1.0.0+build.1', '1.0.0+build.2'), 0, '两个 build 之间不比较');
ok('版本比较', '1.10.0 > 1.9.9 · beta < 正式 · build 忽略');

assert.equal(diffVersion('1.1.0', '2.0.0'), 'major');
assert.equal(diffVersion('1.1.0', '1.2.0'), 'minor');
assert.equal(diffVersion('1.1.0', '1.1.1'), 'patch');
assert.equal(diffVersion('1.1.0', '1.1.0'), 'none');
assert.equal(diffVersion('1.1.0-beta', '1.1.0'), 'patch', '同一 patch 内预发布转正式算 patch');
ok('更新幅度', 'major / minor / patch / none');

assert.equal(satisfiesRange('0.2.1-rc.3', '^0.2.1-rc.1'), true, 'DSH 预发布区间内');
assert.equal(satisfiesRange('0.2.2-rc.5', '^0.2.1-rc.1'), true, '区间内更高的预发布');
assert.equal(satisfiesRange('0.3.0', '^0.2.1-rc.1'), false, '越过 caret 上界');
assert.equal(satisfiesRange('0.2.0', '^0.2.1-rc.1'), false, '低于 caret 下界');
assert.equal(satisfiesRange('0.2.1-alpha', '^0.2.1-rc.1'), false, '低于预发布下界');

// 现用范围：跨 0.2 → 0.3，上界用 <0.4.0-0 排除 0.4 的预发布
const DSH_RANGE = '>=0.2.1-rc.1 <0.4.0-0';
assert.equal(satisfiesRange('0.2.1-rc.3', DSH_RANGE), true, '现用范围含 0.2.1-rc.3');
assert.equal(satisfiesRange('0.2.2-rc.5', DSH_RANGE), true, '现用范围含 0.2.2-rc.5');
assert.equal(satisfiesRange('0.3.0-rc.1', DSH_RANGE), true, '现用范围含 0.3.0-rc.1');
assert.equal(satisfiesRange('0.3.0-rc.4', DSH_RANGE), true, '现用范围含 0.3.0-rc.4（当前实测版本）');
assert.equal(satisfiesRange('0.4.0-rc.1', DSH_RANGE), false, '<0.4.0-0 必须挡住 0.4 的预发布');
assert.equal(satisfiesRange('0.4.0', DSH_RANGE), false, '现用范围不含 0.4.0');
assert.equal(satisfiesRange('0.2.0', DSH_RANGE), false, '现用范围下界仍是 0.2.1-rc.1');
assert.equal(satisfiesRange('0.4.0-rc.1', '>=0.2.1-rc.1 <0.4.0'), true,
  '反例：上界写 <0.4.0 会误放行 0.4.0-rc.1（这是用 <0.4.0-0 的原因）');

// package.json 里的实际约束必须与断言用的一致
{
  const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  assert.equal(pkg.engines.dsh, DSH_RANGE, 'package.json 的 engines.dsh 与用例范围一致');
  ok('engines.dsh 范围', DSH_RANGE);
}
assert.equal(satisfiesRange('1.2.3', '~1.2.3'), true);
assert.equal(satisfiesRange('1.3.0', '~1.2.3'), false, '~ 只到下一个次版本');
assert.equal(satisfiesRange('1.9.9', '^1.2.3'), true);
assert.equal(satisfiesRange('2.0.0', '^1.2.3'), false);
assert.equal(satisfiesRange('1.2.3', '1.2.x'), true);
assert.equal(satisfiesRange('1.3.0', '1.2.x'), false);
assert.equal(satisfiesRange('1.5.0', '1.2 - 2.0'), true, '连字符范围');
assert.equal(satisfiesRange('2.1.0', '1.2 - 2.0'), false, '连字符上界按 2.0.x 处理');
assert.equal(satisfiesRange('1.2.3', '>=1.2.0 <2.0.0'), true);
assert.equal(satisfiesRange('1.2.3', '1.0.0 || 1.2.3'), true, '|| 任一满足');
assert.equal(satisfiesRange('1.0.0', '*'), true);
assert.equal(satisfiesRange('1.0.0', 'workspace:^'), false, '看不懂的范围一律不满足');
ok('版本范围', 'caret / tilde / x / 连字符 / ||（预发布参与匹配）');

/* ------------------------------------------------------------ 假 registry */

function registryBody({ latest, engines, publishedAt = '2026-12-01T02:00:00.000Z' }) {
  const info = { name: 'dsh-hita', version: latest };
  if (engines !== undefined) info.engines = { dsh: engines };
  return {
    'dist-tags': { latest },
    versions: { [latest]: info },
    time: { [latest]: publishedAt },
  };
}

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function fakeRegistry(body) {
  const calls = [];
  return {
    calls,
    fetchImpl: async (url, options) => {
      calls.push({ url, options });
      return jsonResponse(body);
    },
  };
}

function makeChecker(registry, extra = {}) {
  return createUpdateChecker({
    currentVersion: '1.1.0',
    dshVersion: '0.2.1-rc.3',
    registryUrl: 'http://registry.test',
    fetchImpl: registry.fetchImpl,
    ...extra,
  });
}

/* -------------------------------------------------------- 同版本 / 新版本 */

{
  const registry = fakeRegistry(registryBody({ latest: '1.1.0', engines: '^0.2.1-rc.1' }));
  const checker = makeChecker(registry);
  const result = await checker.check();
  assert.equal(result.ok, true);
  assert.equal(result.current, '1.1.0');
  assert.equal(result.latest, '1.1.0');
  assert.equal(result.hasUpdate, false, '本地 1.1.0 + registry 1.1.0 → 无更新');
  assert.equal(result.severity, 'none');
  assert.equal(result.dshCompatible, true);
  assert.equal(result.requiredDsh, '^0.2.1-rc.1');
  assert.equal(result.publishedAt, '2026-12-01T02:00:00.000Z');
  assert.equal(result.installHint, INSTALL_HINT);
  assert.equal(result.cached, false);
  assert.equal(registry.calls.length, 1, '第一次应发一次请求');
  ok('同版本', 'hasUpdate:false / 无提示依据');
}
{
  const registry = fakeRegistry(registryBody({ latest: '1.2.0', engines: '^0.2.1-rc.1' }));
  const result = await makeChecker(registry).check();
  assert.equal(result.ok, true);
  assert.equal(result.hasUpdate, true);
  assert.equal(result.severity, 'minor');
  assert.equal(result.dshCompatible, true);
  assert.equal(result.releaseUrl, 'https://github.com/HIT-A/dsh-hita/releases/tag/v1.2.0');
  assert.equal(result.installHint, 'plugin_manager install_bundle dsh-hita');
  ok('新版本', '1.2.0 → minor · 链接与安装命令正确');
}
{
  const registry = fakeRegistry(registryBody({ latest: '2.0.0', engines: '^0.2.1-rc.1' }));
  const result = await makeChecker(registry).check();
  assert.equal(result.severity, 'major');
  assert.equal(result.releaseUrl, 'https://github.com/HIT-A/dsh-hita/releases/tag/v2.0.0');
  ok('主版本更新', '2.0.0 → major');
}
{
  const registry = fakeRegistry(registryBody({ latest: '1.2.0', engines: '^9.0.0' }));
  const result = await makeChecker(registry).check();
  assert.equal(result.ok, true);
  assert.equal(result.hasUpdate, true);
  assert.equal(result.dshCompatible, false, '新版本要求 DSH ^9.0.0 时当前 DSH 不满足');
  assert.equal(result.requiredDsh, '^9.0.0');
  ok('兼容性前置', 'dshCompatible:false + requiredDsh');
}
{
  const registry = fakeRegistry(registryBody({ latest: '1.2.0', engines: '^0.2.1-rc.1' }));
  const result = await makeChecker(registry, { dshVersion: null }).check();
  assert.equal(result.dshCompatible, null, '无法确认 DSH 版本时不假装兼容');
  ok('DSH 版本未知', 'dshCompatible:null');
}

/* ------------------------------------------------------------- 失败表现 */

{
  const result = await makeChecker({
    fetchImpl: async () => { throw new TypeError('fetch failed'); },
  }).check();
  assert.equal(result.ok, false);
  assert.equal(result.reason, 'network-error');
  assert.equal(result.current, '1.1.0');
  assert.ok(result.message.includes('npm registry'), '失败说明应可读');
  assert.ok(result.checkedAt.length > 0);
  ok('断网', 'ok:false / reason:network-error / 不抛异常');
}
{
  const result = await makeChecker({
    fetchImpl: async () => jsonResponse({ error: 'boom' }, 503),
  }).check();
  assert.equal(result.ok, false);
  assert.equal(result.reason, 'http-error');
  assert.ok(result.message.includes('503'));
  ok('registry 5xx', 'ok:false / reason:http-error');
}
{
  const result = await makeChecker({
    fetchImpl: async () => new Response('<html>not json</html>', { status: 200 }),
  }).check();
  assert.equal(result.ok, false);
  assert.equal(result.reason, 'bad-response');
  ok('坏响应', 'ok:false / reason:bad-response');
}
{
  const started = Date.now();
  const result = await makeChecker({
    fetchImpl: (url, options) => new Promise((resolve, reject) => {
      options.signal.addEventListener('abort', () => {
        const error = new Error('aborted');
        error.name = 'AbortError';
        reject(error);
      });
    }),
  }, { timeoutMs: 40 }).check();
  const elapsed = Date.now() - started;
  assert.equal(result.ok, false);
  assert.equal(result.reason, 'network-error');
  assert.ok(elapsed < 2000, `超时应很快返回，实际 ${elapsed}ms`);
  ok('请求超时', `${elapsed}ms 内返回 ok:false`);
}

/* ---------------------------------------------------------------- 缓存 */

{
  const registry = fakeRegistry(registryBody({ latest: '1.2.0', engines: '^0.2.1-rc.1' }));
  let clock = 0;
  const checker = makeChecker(registry, { now: () => clock });
  const first = await checker.check();
  clock = SUCCESS_TTL_MS;
  const second = await checker.check();
  assert.equal(first.cached, false);
  assert.equal(second.cached, true, '6 小时内命中缓存');
  assert.equal(registry.calls.length, 1, '缓存命中时不应再请求 registry');
  clock = SUCCESS_TTL_MS + 1;
  const third = await checker.check();
  assert.equal(third.cached, false);
  assert.equal(registry.calls.length, 2, '超过 TTL 应重新请求');
  const forced = await checker.check({ force: true });
  assert.equal(forced.cached, false);
  assert.equal(registry.calls.length, 3, 'force 应跳过缓存');
  ok('成功缓存', '命中不发请求 · TTL 过期重查 · force 绕过');
}
{
  const calls = [];
  const fetchImpl = async () => {
    calls.push(1);
    throw new TypeError('offline');
  };
  let clock = 0;
  const checker = makeChecker({ fetchImpl }, { now: () => clock });
  const first = await checker.check();
  clock = FAILURE_TTL_MS;
  const second = await checker.check();
  assert.equal(first.ok, false);
  assert.equal(second.cached, true, '失败结果 10 分钟内也缓存');
  assert.equal(calls.length, 1, '断网时不应反复打 registry');
  clock = FAILURE_TTL_MS + 1;
  await checker.check();
  assert.equal(calls.length, 2);
  ok('失败缓存', '10 分钟内不重复请求');
}

/* ------------------------------------------------------------------ 工具 */

{
  const { createActions } = await import('../lib/routes.js');
  const { buildToolDefs, TOOL_NAMES } = await import('../lib/tools.js');
  const registry = fakeRegistry(registryBody({ latest: '1.2.0', engines: '^0.2.1-rc.1' }));
  const checker = makeChecker(registry);
  const store = { info: () => ({ dir: '/tmp', file: '/tmp/state.json', rule: 'test' }), read: async () => ({}) };
  const actions = createActions({ store, news: null, updateChecker: checker });
  assert.equal(typeof actions.checkUpdate, 'function', 'actions 应暴露 checkUpdate');
  const result = await actions.checkUpdate();
  assert.equal(result.hasUpdate, true);

  const defs = buildToolDefs(actions, () => actions.readState());
  const byName = Object.fromEntries(defs.map((definition) => [definition.name, definition]));
  assert.ok(byName.hita_update_check, '工具目录里应有 hita_update_check');
  assert.ok(TOOL_NAMES.includes('hita_update_check'), 'TOOL_NAMES 应包含 hita_update_check');
  const output = await byName.hita_update_check.execute({}, {});
  assert.equal(output.data.ok, true);
  assert.ok(output.text.includes('1.2.0'), '工具文本应写最新版本');
  assert.ok(output.text.includes('plugin_manager install_bundle dsh-hita'), '工具文本应给安装命令');
  assert.ok(output.text.includes('只读'), '工具文本应写明只读');
  ok('工具 hita_update_check', '共用 checker · 文本含版本/兼容性/安装提示');

  // 不兼容时不要给出安装命令，只提示先升级 DSH。
  const badChecker = makeChecker(fakeRegistry(registryBody({ latest: '1.2.0', engines: '^9.0.0' })));
  const badActions = createActions({ store, news: null, updateChecker: badChecker });
  const badDefs = buildToolDefs(badActions, () => badActions.readState());
  const badOutput = await badDefs.find((definition) => definition.name === 'hita_update_check').execute({}, {});
  assert.ok(badOutput.text.includes('暂不可更新'), '不兼容时工具应说明暂不可更新');
  assert.ok(!badOutput.text.includes('安装（由用户执行）'), '不兼容时不应给出安装命令');
  ok('工具不兼容提示', '不把不兼容版本当成可安装');
}

console.log(`\n✔ 版本更新自检通过（${pass} 项）`);
