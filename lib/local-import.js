/**
 * dsh-hita · 本地课表文件导入（.xls / .xlsx / .csv / .txt）
 *
 * 教务登录那条路要联网，日历导入只认识 .ics。学校还经常直接发一张课表
 * 表格（模板见 assets/timetable-template.*）：横向是周一…周日，纵向是
 * 「第1,2节」，格内是「课程名\n教师[周次]周教室」。这里负责把这种表读进来。
 *
 * 分两层：
 * 1. 读文件 → 二维文本网格（xls 走 BIFF8、xlsx 走 ZIP+XML、csv/txt 走分隔符）；
 * 2. 网格 → 课程（网格布局，或「课程名称/星期/节次/周次」清单布局）。
 *
 * 解析器对两种布局都宽容：xls/xlsx 模板是网格，csv/txt 模板是清单；
 * 但把任何布局存成任何格式都能读。
 */

import { readFile } from 'node:fs/promises';
import { extname } from 'node:path';
import { readXls } from './xls.js';
import { readXlsx } from './xlsx.js';
import { coursesFromTimetableRows, parseWeeksFromLine } from './registrar.js';
import { sectionOfClock } from './schedule.js';
import { SECTION_TIMES, newId, PALETTE } from './store.js';
import { listCandidateFiles } from './file-scan.js';

/** 本地课表支持的扩展名（不带点）。 */
export const LOCAL_EXTENSIONS = ['xls', 'xlsx', 'csv', 'txt'];
/** 可以下载的模板格式。 */
export const TEMPLATE_FORMATS = ['xls', 'xlsx', 'csv', 'txt'];

/** CSV/TXT 模板的示例内容；与网格模板表达的是同一张课表的另一种写法。 */
const TEMPLATE_ROWS = [
  ['课程名称', '星期', '节次', '周次', '教师', '教室'],
  ['高等数学', '星期一', '1-2', '1-16', '张老师', '正心101'],
  ['大学物理', '星期三', '3-4', '1-9', '李老师', '致知201'],
  ['程序设计', '星期二', '5-6', '2-8', '王老师', '计算中心302'],
  ['信号与系统', '星期五', '7-8', '1，3-9', '赵老师', '正心524'],
];

const WEEKDAY_NAMES = { 一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6, 日: 7, 天: 7 };

/**
 * 猜文件类型：扩展名只是提示，真正决定解析器的是文件头。
 * （教务系统很爱把 HTML 表格存成 .xls。）
 * @param {Buffer} buffer
 * @param {string} filename
 */
function fileKind(buffer, filename) {
  const ext = extname(String(filename ?? '')).slice(1).toLowerCase();
  if (buffer.length >= 8 && buffer.readUInt32LE(0) === 0xe011cfd0) return 'xls';
  if (buffer.length >= 2 && buffer[0] === 0x50 && buffer[1] === 0x4b) return 'xlsx';
  const head = buffer.subarray(0, 4096).toString('utf8').trimStart().toLowerCase();
  if (head.startsWith('<') || head.includes('<table') || head.includes('<!doctype html')) return 'html';
  return ext;
}

/**
 * 读文件 → 一张或多张文本网格。
 * @param {Buffer} buffer
 * @param {string} filename
 * @returns {{sheets: Array<{name: string, rows: string[][]}>, format: string}}
 */
export function readTableGrid(buffer, filename) {
  const kind = fileKind(buffer, filename);
  if (kind === 'html') {
    const rows = gridFromHtml(buffer.toString('utf8'));
    if (rows.length === 0) throw new Error('这个文件是 HTML 表格，但里面没有可读的行。');
    return { sheets: [{ name: 'HTML 表格', rows }], format: 'html' };
  }
  if (kind === 'xls') return { sheets: readXls(buffer), format: 'xls' };
  if (kind === 'xlsx') return { sheets: readXlsx(buffer), format: 'xlsx' };
  if (kind === 'csv' || kind === 'txt') {
    const text = decodeText(buffer);
    return { sheets: [{ name: filename, rows: textToGrid(text, kind) }], format: kind };
  }
  throw new Error(`不支持的文件类型「.${kind}」，请用 .xls / .xlsx / .csv / .txt。`);
}

/**
 * 解析本地课表文件。
 *
 * @param {Buffer|Uint8Array} input
 * @param {string} filename 用于判断格式、显示在结果里
 * @param {object} [options]
 * @param {number} [options.defaultWeeks] 没写周次时默认多少周（按当前学期）
 * @param {string} [options.source] 写进课程的来源标记，默认 local
 * @returns {{courses: Array<object>, exams: Array<object>, skipped: number, total: number, title: string, termLabel: string, format: string, sheet: string}}
 */
export function importTimetableFile(input, filename, options = {}) {
  const buffer = Buffer.isBuffer(input) ? input : Buffer.from(input);
  if (buffer.length === 0) throw new Error('文件是空的。');

  const { sheets, format } = readTableGrid(buffer, filename);
  const defaultWeeks = Number.isInteger(options.defaultWeeks) && options.defaultWeeks > 0
    ? Math.min(30, options.defaultWeeks)
    : 20;
  const source = String(options.source ?? 'local');

  let chosen = null;
  let dayHeader = null;
  let flatHeader = null;
  for (const sheet of sheets) {
    const rows = normalizeRows(sheet.rows);
    if (rows.length === 0) continue;
    const day = findDayHeader(rows);
    const flat = findFlatHeader(rows);
    if (day !== null || flat !== null) {
      chosen = { ...sheet, rows };
      dayHeader = day;
      flatHeader = flat;
      break;
    }
    if (chosen === null && rows.some((row) => row.some((cell) => cell !== ''))) {
      chosen = { ...sheet, rows };
    }
  }
  if (chosen === null) throw new Error('文件里没有读到任何表格内容。');

  const rows = chosen.rows;
  const titleRow = dayHeader?.row ?? flatHeader?.row ?? 0;
  const title = titleOf(rows, titleRow);
  const termLabel = termLabelOf(title);

  if (flatHeader !== null) {
    const parsed = parseFlatRows(rows, flatHeader, { defaultWeeks, source });
    return {
      courses: parsed.courses,
      exams: [],
      skipped: parsed.skipped,
      total: parsed.total,
      title,
      termLabel,
      format,
      sheet: chosen.name,
    };
  }

  if (dayHeader === null) {
    throw new Error('没认出课表结构：既没有「星期一…星期日」表头，也没有「课程名称 / 星期 / 节次 / 周次」清单表头。请下载导入模板对照。');
  }

  const courses = coursesFromTimetableRows(rows, {
    dayColumns: dayHeader.columns,
    source,
    defaultWeeks,
  });
  if (courses.length === 0) {
    throw new Error('表格结构认出来了，但每一个格子里都没有读到课程。请确认格内是「课程名」换行「教师[周次]周教室」。');
  }
  return {
    courses,
    exams: [],
    skipped: 0,
    total: courses.length,
    title,
    termLabel,
    format,
    sheet: chosen.name,
  };
}

/** 可导入的本地课表候选。扫插件数据目录、下载、桌面、文档。 */
export async function listLocalCandidates(dataDir) {
  return listCandidateFiles(dataDir, LOCAL_EXTENSIONS.map((ext) => `.${ext}`));
}

/**
 * 生成导入模板。表格类直接发仓库里随包带的模板；文本类现场生成，
 * 保证和解析器认的列名完全一致。
 * @param {string} format xls | xlsx | csv | txt
 * @returns {Promise<Buffer>}
 */
export async function buildTemplate(format) {
  const ext = String(format ?? '').toLowerCase();
  if (!TEMPLATE_FORMATS.includes(ext)) throw new Error(`没有 .${ext} 模板`);
  if (ext === 'csv') {
    const lines = TEMPLATE_ROWS.map((row) => row.map(csvField).join(','));
    return Buffer.from(`\uFEFF${lines.join('\r\n')}\r\n`, 'utf8');
  }
  if (ext === 'txt') {
    const lines = TEMPLATE_ROWS.map((row) => row.join('\t'));
    return Buffer.from(`${lines.join('\n')}\n`, 'utf8');
  }
  return readFile(new URL(`../assets/timetable-template.${ext}`, import.meta.url));
}

/* ------------------------------------------------------------ 文本与 CSV */

function decodeText(buffer) {
  if (buffer.length >= 2 && buffer[0] === 0xff && buffer[1] === 0xfe) {
    return buffer.subarray(2).toString('utf16le');
  }
  if (buffer.length >= 2 && buffer[0] === 0xfe && buffer[1] === 0xff) {
    const swapped = Buffer.from(buffer.subarray(2));
    swapped.swap16();
    return swapped.toString('utf16le');
  }
  const body = buffer.length >= 3 && buffer[0] === 0xef && buffer[1] === 0xbb && buffer[2] === 0xbf
    ? buffer.subarray(3)
    : buffer;
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(body);
  } catch {
    /* Excel 在中文 Windows 上导出的 CSV 常是 GBK，退回 GB18030。 */
  }
  try {
    return new TextDecoder('gb18030', { fatal: true }).decode(body);
  } catch {
    return body.toString('utf8');
  }
}

function textToGrid(text, kind) {
  const source = String(text ?? '').replace(/^\uFEFF/, '');
  const delimiter = detectDelimiter(source, kind);
  if (delimiter === '') {
    return source.split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line !== '')
      .map((line) => line.split(/\s{2,}|\t+/).map((cell) => cell.trim()));
  }
  return parseDelimited(source, delimiter);
}

function detectDelimiter(text, kind) {
  const lines = String(text ?? '').split(/\r?\n/).filter((line) => line.trim() !== '').slice(0, 12);
  if (lines.length === 0) return '';
  const candidates = kind === 'txt' ? ['\t', ',', ';', '|'] : [',', '\t', ';', '|'];
  let best = '';
  let bestScore = 0;
  for (const delimiter of candidates) {
    let score = 0;
    for (const line of lines) score += countOutsideQuotes(line, delimiter);
    if (score > bestScore) {
      best = delimiter;
      bestScore = score;
    }
  }
  return bestScore > 0 ? best : '';
}

function countOutsideQuotes(line, delimiter) {
  let count = 0;
  let quoted = false;
  for (const char of line) {
    if (char === '"') quoted = !quoted;
    else if (char === delimiter && !quoted) count++;
  }
  return count;
}

/** RFC 4180：引号包裹、双引号转义、字段内可换行。 */
function parseDelimited(text, delimiter) {
  const rows = [];
  let row = [];
  let field = '';
  let quoted = false;
  const pushField = () => {
    row.push(field);
    field = '';
  };
  const pushRow = () => {
    pushField();
    if (row.some((cell) => String(cell).trim() !== '')) rows.push(row);
    row = [];
  };
  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    if (quoted) {
      if (char === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          quoted = false;
        }
      } else {
        field += char;
      }
      continue;
    }
    if (char === '"' && field === '') {
      quoted = true;
    } else if (char === delimiter) {
      pushField();
    } else if (char === '\n') {
      pushRow();
    } else if (char === '\r') {
      /* 交给 \n 处理；单独的 \r 视为行尾。 */
      if (text[i + 1] !== '\n') pushRow();
    } else {
      field += char;
    }
  }
  if (field !== '' || row.length > 0) pushRow();
  return rows;
}

/* -------------------------------------------------------------- HTML 表格 */

/** 把 HTML 表格转成网格；教务系统把 .xls 存成 HTML 时走这里。 */
function gridFromHtml(html) {
  const cleaned = String(html ?? '')
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1>/gi, '');
  const tables = [...cleaned.matchAll(/<table\b[^>]*>([\s\S]*?)<\/table>/gi)].map((match) => match[1]);
  let best = [];
  let bestScore = -1;
  for (const table of tables) {
    const rawRows = [...table.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)].map((rowMatch) => {
      return [...rowMatch[1].matchAll(/<t[dh]\b([^>]*)>([\s\S]*?)<\/t[dh]>/gi)].map((cell) => ({
        text: htmlCellText(cell[2]),
        rowspan: Number((cell[1].match(/\browspan\s*=\s*["']?(\d+)/i) ?? [])[1]) || 1,
        colspan: Number((cell[1].match(/\bcolspan\s*=\s*["']?(\d+)/i) ?? [])[1]) || 1,
      }));
    }).filter((row) => row.length > 0);
    if (rawRows.length === 0) continue;
    const rows = expandHtmlRows(rawRows);
    let score = 0;
    for (const row of rows) {
      for (const cell of row) {
        if (/^(?:星期|周)[一二三四五六日天]$/.test(cell.replace(/\s+/g, ''))) score++;
      }
    }
    // 没有星期表头时，退而取行数最多的表。
    score = score * 1000 + rows.length;
    if (score > bestScore) {
      bestScore = score;
      best = rows;
    }
  }
  return best;
}

/**
 * 把带 rowspan / colspan 的 HTML 单元格摊平成规整网格。
 *
 * 教务导出的 HTML 常把「上午」用 rowspan 合两行，删掉重复的 `<td>` 后
 * 后面的星期列会整体左移；按合并信息补齐空位，列映射才不会错一天。
 */
function expandHtmlRows(rawRows) {
  const placed = new Map();
  let maxRow = -1;
  let maxCol = -1;
  for (let rowIndex = 0; rowIndex < rawRows.length; rowIndex++) {
    let col = 0;
    for (const cell of rawRows[rowIndex]) {
      while (placed.has(`${rowIndex},${col}`)) col++;
      const rowspan = Math.max(1, Math.min(200, cell.rowspan));
      const colspan = Math.max(1, Math.min(50, cell.colspan));
      placed.set(`${rowIndex},${col}`, cell.text);
      for (let dr = 0; dr < rowspan; dr++) {
        for (let dc = 0; dc < colspan; dc++) {
          if (dr === 0 && dc === 0) continue;
          const key = `${rowIndex + dr},${col + dc}`;
          if (!placed.has(key)) placed.set(key, '');
          if (rowIndex + dr > maxRow) maxRow = rowIndex + dr;
          if (col + dc > maxCol) maxCol = col + dc;
        }
      }
      if (rowIndex > maxRow) maxRow = rowIndex;
      if (col > maxCol) maxCol = col;
      col += colspan;
    }
  }
  if (maxRow < 0 || maxCol < 0) return [];
  const rows = Array.from({ length: maxRow + 1 }, () => Array(maxCol + 1).fill(''));
  for (const [key, value] of placed) {
    const [row, col] = key.split(',').map(Number);
    if (row >= 0 && col >= 0 && row < rows.length && col < rows[0].length) rows[row][col] = value;
  }
  while (rows.length > 0 && rows[rows.length - 1].every((cell) => cell === '')) rows.pop();
  return rows;
}

function htmlCellText(html) {
  return String(html ?? '')
    .replace(/<\/?\s*br\s*\/?>/gi, '\n')
    .replace(/<\/(?:p|div|li)>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;?/gi, ' ')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/gi, '&')
    .split('\n')
    .map((line) => line.replace(/[ \t]+/g, ' ').trim())
    .filter((line) => line !== '')
    .join('\n');
}

/* ------------------------------------------------------------ 网格识别 */

function normalizeRows(rows) {
  const output = [];
  for (const row of rows ?? []) {
    const cells = (Array.isArray(row) ? row : []).map((cell) => String(cell ?? '').replace(/\u00a0/g, ' ').trim());
    if (cells.some((cell) => cell !== '')) output.push(cells);
  }
  return output;
}

function findDayHeader(rows) {
  for (let rowIndex = 0; rowIndex < rows.length; rowIndex++) {
    const columns = Array(7).fill(-1);
    let count = 0;
    for (let col = 0; col < rows[rowIndex].length; col++) {
      const text = rows[rowIndex][col].replace(/\s+/g, '');
      const match = text.match(/^(?:星期|周|礼拜)([一二三四五六日天])$/);
      if (match === null) continue;
      const day = WEEKDAY_NAMES[match[1]];
      if (day === undefined || columns[day - 1] !== -1) continue;
      columns[day - 1] = col;
      count++;
    }
    if (count >= 2) return { row: rowIndex, columns };
  }
  return null;
}

const FIELD_ALIASES = {
  name: ['课程名称', '课程名', '课程', '课名', '科目', '科目名称'],
  day: ['星期', '星期几', '周几', '上课星期', '上课日'],
  section: ['节次', '节', '上课节次', '节次时间', '时间'],
  weeks: ['周次', '周数', '上课周次', '教学周'],
  teacher: ['教师', '老师', '任课教师', '授课教师'],
  room: ['教室', '地点', '上课地点', '上课教室', '场地'],
};

function findFlatHeader(rows) {
  for (let rowIndex = 0; rowIndex < Math.min(rows.length, 12); rowIndex++) {
    const columns = {};
    for (let col = 0; col < rows[rowIndex].length; col++) {
      const text = normalizeHeader(rows[rowIndex][col]);
      for (const [field, aliases] of Object.entries(FIELD_ALIASES)) {
        if (columns[field] === undefined && aliases.includes(text)) columns[field] = col;
      }
    }
    if (columns.name !== undefined && columns.day !== undefined && columns.section !== undefined) {
      return { row: rowIndex, columns };
    }
  }
  return null;
}

function normalizeHeader(text) {
  return String(text ?? '')
    .replace(/[\s:：()（）]/g, '')
    .replace(/[\/／]/g, '')
    .trim();
}

function titleOf(rows, headerRow) {
  for (let i = 0; i < headerRow; i++) {
    const cell = rows[i].find((value) => value.trim() !== '');
    if (cell !== undefined) return cell.trim();
  }
  return '';
}

/** 「2026秋季学期」→ 给结果提示用的学期标签；认不出就空。 */
function termLabelOf(title) {
  const match = String(title ?? '').match(/(20\d{2})\s*[-—~至]?\s*(20\d{2})?\s*([春秋])\s*季?(?:学期)?/);
  if (match === null) return '';
  return `${match[1]}${match[2] ? `-${match[2]}` : ''}${match[3]}季`;
}

/* ------------------------------------------------------------ 清单布局 */

function parseFlatRows(rows, header, options) {
  const at = (row, field) => {
    const index = header.columns[field];
    return index === undefined ? '' : String(row[index] ?? '').trim();
  };
  const courses = [];
  const seen = new Set();
  let skipped = 0;
  let total = 0;

  for (let rowIndex = header.row + 1; rowIndex < rows.length; rowIndex++) {
    const row = rows[rowIndex];
    if (row.every((cell) => cell === '')) continue;
    total++;
    const name = at(row, 'name');
    if (name === '') { skipped++; continue; }
    const dayOfWeek = parseDay(at(row, 'day'));
    if (dayOfWeek === 0) { skipped++; continue; }
    const slot = parseSection(at(row, 'section'));
    if (slot === null) { skipped++; continue; }

    const weeksText = at(row, 'weeks');
    let weeks = weeksText === ''
      ? []
      : parseWeeksFromLine(/周/.test(weeksText) ? weeksText : `${weeksText}周`);
    if (weeks.length === 0) weeks = Array.from({ length: options.defaultWeeks }, (_, i) => i + 1);

    const key = `${name}|${dayOfWeek}|${slot.beginSection}`;
    if (seen.has(key)) continue;
    seen.add(key);
    courses.push({
      id: newId('c'),
      name,
      teacher: at(row, 'teacher'),
      classroom: at(row, 'room'),
      dayOfWeek,
      beginSection: slot.beginSection,
      sectionCount: slot.sectionCount,
      startTime: slot.startTime,
      endTime: slot.endTime,
      weeks,
      color: PALETTE[courses.length % PALETTE.length],
      note: '',
      source: options.source,
    });
  }
  return { courses, skipped, total };
}

function parseDay(text) {
  const value = String(text ?? '').replace(/\s+/g, '');
  if (value === '') return 0;
  const digit = value.match(/^([1-7])$/);
  if (digit !== null) return Number(digit[1]);
  const match = value.match(/(?:星期|周|礼拜)([一二三四五六日天])/);
  if (match !== null) return WEEKDAY_NAMES[match[1]] ?? 0;
  return 0;
}

/**
 * 「第1,2节」「1-2」「3」「08:00-09:45」→ 节次与时间。
 * @returns {{beginSection: number, sectionCount: number, startTime: string, endTime: string} | null}
 */
function parseSection(text) {
  const raw = String(text ?? '').replace(/\s+/g, '');
  if (raw === '') return null;

  const clock = raw.match(/(\d{1,2}):(\d{2})[-–~—至](\d{1,2}):(\d{2})/);
  if (clock !== null) {
    const startTime = `${clock[1].padStart(2, '0')}:${clock[2]}`;
    const endTime = `${clock[3].padStart(2, '0')}:${clock[4]}`;
    const beginSection = sectionOfClock(startTime);
    const lastSection = sectionOfClock(endTime);
    if (beginSection < 1) return null;
    const sectionCount = Math.max(1, Math.min(13 - beginSection, (lastSection >= beginSection ? lastSection - beginSection : 0) + 1));
    return { beginSection, sectionCount, startTime, endTime };
  }

  const range = raw.match(/^第?(\d+)[,，\-–~、](\d+)节?$/);
  const single = raw.match(/^第?(\d+)节?$/);
  let beginSection = 0;
  let endSection = 0;
  if (range !== null) {
    beginSection = Number(range[1]);
    endSection = Number(range[2]);
  } else if (single !== null) {
    beginSection = Number(single[1]);
    endSection = beginSection;
  } else {
    return null;
  }
  if (beginSection < 1) return null;
  beginSection = Math.min(12, beginSection);
  endSection = Math.max(beginSection, Math.min(12, endSection));
  const sectionCount = Math.min(13 - beginSection, endSection - beginSection + 1);
  return {
    beginSection,
    sectionCount,
    startTime: SECTION_TIMES[beginSection - 1]?.[0] ?? '',
    endTime: SECTION_TIMES[beginSection + sectionCount - 2]?.[1] ?? '',
  };
}

/* ------------------------------------------------------------ 模板文本 */

function csvField(value) {
  const text = String(value ?? '');
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}
