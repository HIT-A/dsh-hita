/**
 * dsh-hita · 导入快照与回退
 *
 * 「回退到上一版」听起来像版本控制，其实只需要一件事：**每次导入前把当时的
 * 课程/考试/成绩原样存一份**，回退就是把那份贴回去。不做增量 diff —— 导入
 * 本来就可能整体替换，diff 反而会在「教务那边删了一门课」时算错。
 *
 * 保留最近 N 份（默认 8）：导入是低频操作，8 份足够覆盖「导错了、又导错一次」
 * 这种真实场景，又不会让数据目录里堆几十个文件。
 *
 * 快照文件独立于 state.json：回退不能把用户导入之后新写的计划/目标一起抹掉，
 * 所以快照只含 courses / exams / scores / term，回退也只贴回这四样。
 */

import { readdir, readFile, writeFile, mkdir, unlink } from 'node:fs/promises';
import { join } from 'node:path';

/** 快照目录名，落在 state.json 旁边。 */
const SNAPSHOT_DIR = 'snapshots';

/** 保留多少份。 */
const KEEP = 8;

/** 只备份这几样 —— 计划与目标不该被导入回退连坐。 */
const BACKUP_KEYS = ['term', 'courses', 'exams', 'scores', 'scoreSummary'];

/**
 * 取一份「导入前」的快照。
 * @param {object} state
 * @returns {object}
 */
export function pickBackup(state) {
  const out = {};
  for (const key of BACKUP_KEYS) out[key] = structuredClone(state[key]);
  return out;
}

/**
 * 建快照仓库。
 * @param {{dir: string}} info store.info() 的返回值
 */
export function createSnapshots(info) {
  const dir = join(info.dir, SNAPSHOT_DIR);

  /**
   * 列出现有快照，最新的在前。
   * 文件名带毫秒时间戳，排序即时间序。
   * @returns {Promise<Array<{name: string, at: string, kind: string, counts: object}>>}
   */
  async function list() {
    let names;
    try {
      names = await readdir(dir);
    } catch {
      return [];
    }
    const rows = [];
    for (const name of names) {
      if (!name.endsWith('.json')) continue;
      try {
        const raw = JSON.parse(await readFile(join(dir, name), 'utf8'));
        rows.push({
          name,
          at: String(raw.at ?? ''),
          kind: String(raw.kind ?? 'import'),
          label: String(raw.label ?? ''),
          counts: raw.counts ?? {},
        });
      } catch { /* 坏文件跳过，不影响其它快照 */ }
    }
    return rows.sort((a, b) => b.at.localeCompare(a.at));
  }

  /**
   * 存一份快照。
   * @param {object} state 当前状态
   * @param {{kind: string, label: string}} meta
   * @returns {Promise<object>} 刚存的那份的元信息
   */
  async function save(state, meta) {
    await mkdir(dir, { recursive: true });
    const at = new Date().toISOString();
    const name = `${at.replace(/[:.]/g, '-')}-${meta.kind}.json`;
    const payload = {
      at,
      kind: meta.kind,
      label: meta.label,
      counts: {
        courses: (state.courses ?? []).length,
        exams: (state.exams ?? []).length,
        scores: (state.scores ?? []).length,
      },
      data: pickBackup(state),
    };
    await writeFile(join(dir, name), JSON.stringify(payload, null, 2), 'utf8');
    await prune();
    return { name, at, kind: meta.kind, label: meta.label, counts: payload.counts };
  }

  /** 只留最近 KEEP 份。 */
  async function prune() {
    const rows = await list();
    for (const row of rows.slice(KEEP)) {
      await unlink(join(dir, row.name)).catch(() => { });
    }
  }

  /**
   * 读一份快照的内容。
   * @param {string} name
   */
  async function read(name) {
    // 文件名来自我们自己的 list()，但仍然挡一下路径穿越。
    if (!/^[\w.-]+\.json$/.test(name)) throw new Error('快照名不合法');
    const raw = JSON.parse(await readFile(join(dir, name), 'utf8'));
    return raw;
  }

  return { list, save, read, dir };
}
