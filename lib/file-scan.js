/**
 * dsh-hita · 常见目录里的可导入文件
 *
 * 日历导入和本地课表导入都要「扫一遍常见目录，列出来让用户点」。
 * 只扫这几个已知位置，不做全盘遍历 —— 插件不该翻用户的磁盘。
 */

import { readdir, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { homedir } from 'node:os';

/**
 * @param {string} [dataDir] 插件自己的数据目录（用户可能把文件放这儿）
 * @param {string[]} extensions 小写扩展名，如 ['.ics', '.xls']
 * @returns {Promise<Array<{path: string, name: string, size: number, mtime: string, where: string, ext: string}>>}
 */
export async function listCandidateFiles(dataDir, extensions) {
  const wanted = new Set(extensions.map((ext) => String(ext).toLowerCase()));
  const roots = [];
  if (dataDir) roots.push({ dir: dataDir, where: '插件数据目录' });
  roots.push({ dir: join(homedir(), 'Downloads'), where: '下载' });
  roots.push({ dir: join(homedir(), 'Desktop'), where: '桌面' });
  roots.push({ dir: join(homedir(), 'Documents'), where: '文档' });

  const found = [];
  const seen = new Set();
  for (const root of roots) {
    let names;
    try {
      names = await readdir(root.dir);
    } catch { continue; }
    for (const name of names) {
      const dot = name.lastIndexOf('.');
      const ext = dot < 0 ? '' : name.slice(dot).toLowerCase();
      if (!wanted.has(ext)) continue;
      const path = join(root.dir, name);
      if (seen.has(path)) continue;
      seen.add(path);
      try {
        const info = await stat(path);
        if (!info.isFile()) continue;
        found.push({
          path,
          name,
          size: info.size,
          mtime: info.mtime.toISOString(),
          where: root.where,
          ext: ext.slice(1),
        });
      } catch { /* 单个文件读不到就跳过 */ }
    }
  }
  return found.sort((a, b) => b.mtime.localeCompare(a.mtime));
}
