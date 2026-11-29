/**
 * dsh-hita · 新版 Excel（.xlsx）读取
 *
 * .xlsx 本质是一个 ZIP：工作表在 `xl/worksheets/sheetN.xml`，文字在
 * `xl/sharedStrings.xml`。这里只做只读的最小实现 —— 解 ZIP、读共享字符串、
 * 读单元格，不引第三方库（与 xls.js 的理由相同：插件保持零依赖）。
 *
 * 支持：共享字符串、内联字符串、布尔、数字、日期文本（按原值）、多工作表。
 * 不支持：ZIP64（课表不会到 4 GB）、公式重算（用缓存值）、样式与合并单元格
 * （合并只影响空位，不影响文字）。
 */

import { inflateRawSync } from 'node:zlib';

/**
 * 读一个 .xlsx，返回所有工作表。
 * @param {Buffer|Uint8Array} input
 * @returns {Array<{name: string, rows: string[][]}>}
 */
export function readXlsx(input) {
  const buffer = Buffer.isBuffer(input) ? input : Buffer.from(input);
  const zip = unzip(buffer);
  const read = (name) => {
    const entry = zip.get(name);
    return entry === undefined ? null : entry;
  };

  const sharedXml = read('xl/sharedStrings.xml');
  const shared = sharedXml === null ? [] : parseSharedStrings(sharedXml.toString('utf8'));

  const workbook = read('xl/workbook.xml');
  const rels = read('xl/_rels/workbook.xml.rels');
  const sheets = workbook === null
    ? []
    : parseWorkbook(workbook.toString('utf8'), rels === null ? '' : rels.toString('utf8'));

  const fallback = [...zip.keys()]
    .filter((name) => /^xl\/worksheets\/[^/]+\.xml$/.test(name))
    .sort(naturalCompare);
  const targets = sheets.length > 0
    ? sheets.map((sheet) => ({ name: sheet.name, path: sheet.path }))
    : fallback.map((path) => ({ name: path.split('/').pop().replace(/\.xml$/i, ''), path }));

  const output = [];
  for (const target of targets) {
    const xml = read(target.path);
    if (xml === null) continue;
    output.push({ name: target.name, rows: parseWorksheet(xml.toString('utf8'), shared) });
  }
  if (output.length === 0) throw new Error('这个 .xlsx 里没有工作表数据。');
  return output;
}

/* ------------------------------------------------------------------ ZIP */

function unzip(buffer) {
  const eocd = findEndOfCentralDirectory(buffer);
  if (eocd < 0) throw new Error('不是有效的 .xlsx 文件（ZIP 结构不完整）。');
  const count = buffer.readUInt16LE(eocd + 10);
  const centralOffset = buffer.readUInt32LE(eocd + 16);
  const files = new Map();
  let offset = centralOffset;
  for (let i = 0; i < count; i++) {
    if (offset + 46 > buffer.length || buffer.readUInt32LE(offset) !== 0x02014b50) break;
    const method = buffer.readUInt16LE(offset + 10);
    const compressedSize = buffer.readUInt32LE(offset + 20);
    const nameLength = buffer.readUInt16LE(offset + 28);
    const extraLength = buffer.readUInt16LE(offset + 30);
    const commentLength = buffer.readUInt16LE(offset + 32);
    const localOffset = buffer.readUInt32LE(offset + 42);
    const name = buffer.toString('utf8', offset + 46, offset + 46 + nameLength);
    offset += 46 + nameLength + extraLength + commentLength;

    if (name.endsWith('/')) continue;
    if (localOffset + 30 > buffer.length || buffer.readUInt32LE(localOffset) !== 0x04034b50) continue;
    const localNameLength = buffer.readUInt16LE(localOffset + 26);
    const localExtraLength = buffer.readUInt16LE(localOffset + 28);
    const dataStart = localOffset + 30 + localNameLength + localExtraLength;
    if (dataStart + compressedSize > buffer.length) continue;
    const raw = buffer.subarray(dataStart, dataStart + compressedSize);
    try {
      files.set(name, method === 0 ? Buffer.from(raw) : inflateRawSync(raw));
    } catch {
      throw new Error('这个 .xlsx 的压缩数据损坏了。');
    }
  }
  if (files.size === 0) throw new Error('这个 .xlsx 里没有可读文件。');
  return files;
}

function findEndOfCentralDirectory(buffer) {
  const min = Math.max(0, buffer.length - 22 - 0xffff);
  for (let i = buffer.length - 22; i >= min; i--) {
    if (buffer.readUInt32LE(i) === 0x06054b50) return i;
  }
  return -1;
}

function naturalCompare(left, right) {
  return left.localeCompare(right, 'en', { numeric: true });
}

/* ------------------------------------------------------------ 工作簿结构 */

function parseWorkbook(xml, relsXml) {
  const rels = new Map();
  for (const match of relsXml.matchAll(/<Relationship\b([^>]*)\/?>/g)) {
    const attrs = parseAttributes(match[1]);
    const id = attrs.Id;
    const target = attrs.Target;
    if (id && target) rels.set(id, resolveTarget(target));
  }
  const sheets = [];
  for (const match of xml.matchAll(/<sheet\b([^>]*)\/?>/g)) {
    const attrs = parseAttributes(match[1]);
    const name = decodeXml(attrs.name ?? '');
    const rid = attrs['r:id'] ?? attrs['relationshipId'] ?? '';
    const path = rels.get(rid) ?? `xl/worksheets/sheet${sheets.length + 1}.xml`;
    sheets.push({ name: name || `Sheet${sheets.length + 1}`, path });
  }
  return sheets;
}

function resolveTarget(target) {
  const value = String(target ?? '').replace(/\\/g, '/');
  if (value.startsWith('/')) return value.slice(1);
  const parts = `xl/${value}`.split('/');
  const out = [];
  for (const part of parts) {
    if (part === '' || part === '.') continue;
    if (part === '..') out.pop();
    else out.push(part);
  }
  return out.join('/');
}

function parseAttributes(text) {
  const attrs = {};
  for (const match of String(text ?? '').matchAll(/([\w:.-]+)\s*=\s*"([^"]*)"/g)) {
    attrs[match[1]] = decodeXml(match[2]);
  }
  return attrs;
}

/* ------------------------------------------------------------ 字符串表 */

function parseSharedStrings(xml) {
  const strings = [];
  for (const match of xml.matchAll(/<si\b[^>]*>([\s\S]*?)<\/si>/g)) {
    strings.push(textOf(match[1]));
  }
  return strings;
}

/** 一段 XML 里所有 `<t>` 拼起来；富文本的 `<r>` 分段也算了。 */
function textOf(xml) {
  let value = '';
  for (const match of xml.matchAll(/<t\b[^>]*?(?:\/>|>([\s\S]*?)<\/t>)/g)) {
    value += match[1] ?? '';
  }
  return decodeXml(value);
}

/* -------------------------------------------------------------- 工作表 */

function parseWorksheet(xml, shared) {
  const cells = new Map();
  let maxRow = -1;
  let maxCol = -1;
  let fallbackRow = -1;

  for (const rowMatch of xml.matchAll(/<row\b([^>]*?)(?:\/>|>([\s\S]*?)<\/row>)/g)) {
    const rowAttrs = parseAttributes(rowMatch[1]);
    const row = rowAttrs.r !== undefined ? Number(rowAttrs.r) - 1 : fallbackRow + 1;
    if (!Number.isInteger(row) || row < 0) continue;
    fallbackRow = row;
    const body = rowMatch[2] ?? '';
    let fallbackCol = -1;
    for (const cellMatch of body.matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
      const attrs = parseAttributes(cellMatch[1]);
      const ref = String(attrs.r ?? '');
      const refMatch = ref.match(/^([A-Z]+)(\d+)$/);
      const col = refMatch === null ? fallbackCol + 1 : columnIndex(refMatch[1]);
      fallbackCol = col;
      if (!Number.isInteger(col) || col < 0) continue;
      const value = cellValue(attrs, cellMatch[2] ?? '', shared);
      if (value === '') continue;
      cells.set(`${row},${col}`, value);
      if (row > maxRow) maxRow = row;
      if (col > maxCol) maxCol = col;
    }
  }

  if (maxRow < 0 || maxCol < 0) return [];
  const rows = Array.from({ length: maxRow + 1 }, () => Array(maxCol + 1).fill(''));
  for (const [key, value] of cells) {
    const [row, col] = key.split(',').map(Number);
    rows[row][col] = value;
  }
  while (rows.length > 0 && rows[rows.length - 1].every((cell) => cell === '')) rows.pop();
  return rows;
}

function cellValue(attrs, body, shared) {
  const type = attrs.t ?? '';
  if (type === 'inlineStr') {
    const inline = body.match(/<is\b[^>]*>([\s\S]*?)<\/is>/);
    return inline === null ? '' : textOf(inline[1]);
  }
  const valueMatch = body.match(/<v\b[^>]*>([\s\S]*?)<\/v>/);
  const raw = valueMatch === null ? '' : decodeXml(valueMatch[1]);
  if (raw === '') return '';
  if (type === 's') {
    const index = Number(raw);
    return Number.isInteger(index) ? (shared[index] ?? '') : '';
  }
  if (type === 'b') return raw === '1' ? 'TRUE' : 'FALSE';
  if (type === 'e') return '';
  return raw;
}

function columnIndex(letters) {
  let value = 0;
  for (const char of letters) value = value * 26 + (char.charCodeAt(0) - 64);
  return value - 1;
}

function decodeXml(text) {
  return String(text ?? '').replace(/&(#x?[0-9a-f]+|amp|lt|gt|quot|apos);/gi, (whole, body) => {
    const lower = body.toLowerCase();
    if (lower === 'amp') return '&';
    if (lower === 'lt') return '<';
    if (lower === 'gt') return '>';
    if (lower === 'quot') return '"';
    if (lower === 'apos') return "'";
    const code = lower.startsWith('#x') ? Number.parseInt(lower.slice(2), 16) : Number.parseInt(lower.slice(1), 10);
    return Number.isFinite(code) ? String.fromCodePoint(code) : whole;
  });
}
