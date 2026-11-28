/**
 * 把 lib/css.js 的 CSS 注入 client.js。
 *
 * 为什么要有这一步：浏览器里的插件模块是通过 `__ModuleLoader__` 加载的单文件
 * 脚本，`require()` 只能拿到平台 seed（react 等），`require('./lib/css.js')`
 * 解析不到本地文件。所以样式必须内联进 client.js；但把几百行 CSS 直接写进
 * 逻辑文件又没法读，于是留 lib/css.js 作为单一来源，这个脚本负责合并。
 *
 * 用法：node scripts/build-client.mjs
 */

import { readFile, writeFile } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..');

const cssSource = await readFile(join(root, 'lib', 'css.js'), 'utf8');
const match = cssSource.match(/export const CSS = `([\s\S]*?)`;\s*$/);
if (match === null) throw new Error('lib/css.js 里找不到 `export const CSS = \\`...\\`;`');
const css = match[1];

const clientPath = join(root, 'client.js');
let client = await readFile(clientPath, 'utf8');

const START = '    /* @@CSS-START@@ */';
const END = '    /* @@CSS-END@@ */';
if (!client.includes(START) || !client.includes(END)) {
  throw new Error('client.js 缺少 @@CSS-START@@ / @@CSS-END@@ 标记');
}

const before = client.slice(0, client.indexOf(START) + START.length);
const after = client.slice(client.indexOf(END));

// 反引号与 ${ 要在模板字符串里转义，否则 CSS 里的 content: "" 之类会截断。
const safe = css.replace(/\\/g, '\\\\').replace(/`/g, '\\`').replace(/\$\{/g, '\\${');
const block = `\n    const CSS = \`${safe}\`;\n`;

client = before + block + after;
await writeFile(clientPath, client, 'utf8');

const bytes = Buffer.byteLength(client, 'utf8');
console.log(`已注入 CSS ${css.length} 字符 → ${clientPath}（共 ${bytes} 字节）`);
