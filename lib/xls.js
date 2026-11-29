/**
 * dsh-hita · 旧版 Excel（.xls）读取
 *
 * 学校导出的课表模板是 BIFF8（Excel 97-2003）的 .xls。这个格式不能当文本读：
 * 外面是一层 OLE2「复合文档」容器，真正的表格在名为 Workbook 的流里，
 * 单元格文字又集中在 SST（共享字符串表）里，靠索引引用。
 *
 * 为什么不引第三方库：插件目前零依赖，校验脚本也跑在离线环境里；而这里需要
 * 读的只有「一张表 + 字符串单元格」，自己解析 BIFF8 比背一个几 MB 的表格库
 * 更可控。只读不写、只支持 BIFF8（Excel 97 以后）；BIFF5 会明确报错让用户另存。
 *
 * 支持：OLE2 容器、常规流与迷你流、SST（含 CONTINUE 续段）、LABELSST /
 * LABEL / RSTRING / NUMBER / RK / MULRK / BOOLERR / FORMULA 的缓存值。
 * 不支持：公式重算（用 Excel 存的缓存值）、日期格式换算（课表不需要）。
 */

/** 复合文档里的「链结束」标记。 */
const END_OF_CHAIN = 0xfffffffe;
/** 空闲扇区标记。 */
const FREE_SECTOR = 0xffffffff;
/** 迷你流阈值：小于它的流存在根扇区的迷你流里。 */
const MINI_CUTOFF = 4096;

/**
 * 读一个 .xls 文件，返回所有工作表。
 *
 * @param {Buffer|Uint8Array} input
 * @returns {Array<{name: string, rows: string[][]}>}
 */
export function readXls(input) {
  const buffer = Buffer.isBuffer(input) ? input : Buffer.from(input);
  if (buffer.length < 512) throw new Error('这个 .xls 文件太小，不像是有效的 Excel 文件。');
  if (buffer.readUInt32LE(0) !== 0xe011cfd0 || buffer.readUInt32LE(4) !== 0xe11ab1a1) {
    throw new Error('不是有效的 .xls 文件。若文件来自教务或 Excel，请另存为 .xlsx 后再试。');
  }
  const container = readCompoundFile(buffer);
  const entry = container.find('Workbook') ?? container.find('Book');
  if (entry === null) throw new Error('这个 .xls 里没有工作簿数据。');
  const stream = container.read(entry);
  return readWorkbookStream(stream);
}

/* ------------------------------------------------------------ OLE2 容器 */

function sectorOffset(sector, sectorSize) {
  return (sector + 1) * sectorSize;
}

function readCompoundFile(buffer) {
  const sectorSize = 1 << buffer.readUInt16LE(30);
  const miniSectorSize = 1 << buffer.readUInt16LE(32);
  const dirStart = buffer.readUInt32LE(48);
  const miniFatStart = buffer.readUInt32LE(60);
  const miniFatCount = buffer.readUInt32LE(64);
  const difatStart = buffer.readUInt32LE(68);
  const difatCount = buffer.readUInt32LE(72);

  /* DIFAT：先取头部 109 项，再顺着 DIFAT 扇区链取完。 */
  const fatSectors = [];
  for (let i = 0; i < 109; i++) {
    const sector = buffer.readUInt32LE(76 + i * 4);
    if (sector !== FREE_SECTOR && sector !== END_OF_CHAIN) fatSectors.push(sector);
  }
  let difat = difatStart;
  const perSector = sectorSize / 4;
  for (let i = 0; i < difatCount && difat !== END_OF_CHAIN && difat !== FREE_SECTOR; i++) {
    const base = sectorOffset(difat, sectorSize);
    if (base + sectorSize > buffer.length) break;
    for (let j = 0; j < perSector - 1; j++) {
      const sector = buffer.readUInt32LE(base + j * 4);
      if (sector !== FREE_SECTOR && sector !== END_OF_CHAIN) fatSectors.push(sector);
    }
    difat = buffer.readUInt32LE(base + (perSector - 1) * 4);
  }

  /* FAT：每个表项是「下一个扇区号」。 */
  const fat = [];
  for (const sector of fatSectors) {
    const base = sectorOffset(sector, sectorSize);
    if (base + sectorSize > buffer.length) continue;
    for (let i = 0; i < perSector; i++) fat.push(buffer.readUInt32LE(base + i * 4));
  }

  const chain = (start) => {
    const out = [];
    const seen = new Set();
    let sector = start;
    while (sector !== END_OF_CHAIN && sector !== FREE_SECTOR && sector < fat.length && !seen.has(sector)) {
      seen.add(sector);
      out.push(sector);
      sector = fat[sector];
      if (out.length > 1_000_000) break;
    }
    return out;
  };

  const readNormal = (start, size = Infinity) => {
    const chunks = [];
    let remaining = size;
    for (const sector of chain(start)) {
      const base = sectorOffset(sector, sectorSize);
      const length = Math.max(0, Math.min(sectorSize, remaining, buffer.length - base));
      if (length > 0) chunks.push(buffer.subarray(base, base + length));
      remaining -= length;
      if (remaining <= 0) break;
    }
    return Buffer.concat(chunks);
  };

  /* 目录流：固定 128 字节一项。 */
  const dirBuffer = readNormal(dirStart);
  const entries = [];
  for (let offset = 0; offset + 128 <= dirBuffer.length; offset += 128) {
    const nameLength = dirBuffer.readUInt16LE(offset + 64);
    const type = dirBuffer[offset + 66];
    if (type === 0) continue;
    const name = nameLength >= 2
      ? dirBuffer.toString('utf16le', offset, offset + nameLength - 2)
      : '';
    const start = dirBuffer.readUInt32LE(offset + 116);
    /* v3 的 size 高 32 位为 0；用 low 32 位避免 BigInt 参与其余计算。 */
    const size = Number(dirBuffer.readBigUInt64LE(offset + 120) & 0xffffffffn);
    entries.push({ name, type, start, size });
  }
  if (entries.length === 0) throw new Error('这个 .xls 的目录是空的。');

  const root = entries.find((entry) => entry.type === 5);
  const miniStream = root === undefined ? Buffer.alloc(0) : readNormal(root.start, root.size);
  const miniFatBuffer = miniFatCount === 0 ? Buffer.alloc(0) : readNormal(miniFatStart, miniFatCount * sectorSize);

  const readMini = (start, size) => {
    const chunks = [];
    let remaining = size;
    let sector = start;
    const seen = new Set();
    while (sector !== END_OF_CHAIN && sector !== FREE_SECTOR && !seen.has(sector)) {
      seen.add(sector);
      const base = sector * miniSectorSize;
      if (base + miniSectorSize > miniStream.length) break;
      const length = Math.max(0, Math.min(miniSectorSize, remaining));
      chunks.push(miniStream.subarray(base, base + length));
      remaining -= length;
      if (remaining <= 0) break;
      const next = sector * 4 + 4 <= miniFatBuffer.length ? miniFatBuffer.readUInt32LE(sector * 4) : END_OF_CHAIN;
      sector = next;
    }
    return Buffer.concat(chunks);
  };

  return {
    /** 名字不区分大小写；找第一个同名流。 */
    find(name) {
      const lower = String(name).toLowerCase();
      return entries.find((entry) => entry.type === 2 && entry.name.toLowerCase() === lower) ?? null;
    },
    read(entry) {
      return entry.size < MINI_CUTOFF && miniStream.length > 0
        ? readMini(entry.start, entry.size)
        : readNormal(entry.start, entry.size);
    },
  };
}

/* -------------------------------------------------------------- BIFF8 */

/** 把 Workbook 流拆成 BIFF 记录。 */
function splitRecords(stream) {
  const records = [];
  let offset = 0;
  while (offset + 4 <= stream.length) {
    const type = stream.readUInt16LE(offset);
    const length = stream.readUInt16LE(offset + 2);
    if (offset + 4 + length > stream.length) break;
    records.push({ type, data: stream.subarray(offset + 4, offset + 4 + length) });
    offset += 4 + length;
  }
  return records;
}

/** BIFF8 的字符串：cch uint16 + grbit uint8 + 字符。 */
function readBiffString(data, offset, wide) {
  const cch = data.readUInt16LE(offset);
  const grbit = data[offset + 2];
  const start = offset + 3;
  const high = wide ?? (grbit & 0x01) !== 0;
  if (high) {
    const end = Math.min(data.length, start + cch * 2);
    return decodeUtf16(data, start, end);
  }
  return data.toString('latin1', start, Math.min(data.length, start + cch));
}

/** SST（0x00FC）可能带若干 CONTINUE（0x003C）续段。 */
function parseSharedStrings(parts) {
  const segments = parts.map((part) => ({ buffer: part, pos: 0 }));
  let index = 0;
  const atEnd = () => index >= segments.length
    || segments.slice(index).every((segment) => segment.pos >= segment.buffer.length);
  const advance = () => {
    while (index < segments.length && segments[index].pos >= segments[index].buffer.length) index++;
    return index < segments.length;
  };
  const readByte = () => {
    if (!advance()) throw new Error('共享字符串表被截断。');
    return segments[index].buffer[segments[index].pos++];
  };
  const readBytes = (count) => {
    const chunks = [];
    let remaining = count;
    while (remaining > 0) {
      if (!advance()) break;
      const segment = segments[index];
      const take = Math.min(remaining, segment.buffer.length - segment.pos);
      chunks.push(segment.buffer.subarray(segment.pos, segment.pos + take));
      segment.pos += take;
      remaining -= take;
    }
    return Buffer.concat(chunks);
  };
  const readUInt16 = () => readBytes(2).readUInt16LE(0);
  const readUInt32 = () => readBytes(4).readUInt32LE(0);

  const total = readUInt32();
  const unique = readUInt32();
  if (unique > 1_000_000) throw new Error('共享字符串表异常。');
  const strings = [];
  for (let i = 0; i < unique; i++) {
    if (atEnd()) break;
    const cch = readUInt16();
    let grbit = readByte();
    let high = (grbit & 0x01) !== 0;
    const richRuns = (grbit & 0x08) ? readUInt16() : 0;
    const extSize = (grbit & 0x04) ? readUInt32() : 0;

    const pieces = [];
    let remaining = cch;
    while (remaining > 0) {
      if (!advance()) break;
      const segment = segments[index];
      if (segment.pos >= segment.buffer.length) continue;
      /**
       * 续段规则：一段字符串的字符数据跨到下一个 CONTINUE 时，
       * 新段的第一字节是新的 grbit（只关心最高位 = 是否 UTF-16）。
       */
      if (segment.pos === 0) {
        grbit = readByte();
        high = (grbit & 0x01) !== 0;
      }
      const available = segment.buffer.length - segment.pos;
      if (high) {
        const take = Math.min(remaining, Math.floor(available / 2));
        if (take <= 0) break;
        pieces.push(decodeUtf16(segment.buffer, segment.pos, segment.pos + take * 2));
        segment.pos += take * 2;
        remaining -= take;
      } else {
        const take = Math.min(remaining, available);
        pieces.push(segment.buffer.toString('latin1', segment.pos, segment.pos + take));
        segment.pos += take;
        remaining -= take;
      }
    }
    if (richRuns > 0) readBytes(richRuns * 4);
    if (extSize > 0) readBytes(extSize);
    strings.push(pieces.join(''));
  }
  void total;
  return strings;
}

/**
 * 解析 Workbook 流：先读全局的 BOUNDSHEET / SST，再逐个工作表收单元格。
 * @param {Buffer} stream
 */
function readWorkbookStream(stream) {
  const records = splitRecords(stream);
  const sheets = [];
  const sheetNames = [];
  let shared = [];
  let current = null;

  for (let i = 0; i < records.length; i++) {
    const { type, data } = records[i];

    if (type === 0x0085) {
      /* BOUNDSHEET：名字在固定偏移，UTF-16LE。 */
      const cch = data.length > 6 ? data[6] : 0;
      const name = cch > 0 && 8 + cch * 2 <= data.length
        ? decodeUtf16(data, 8, 8 + cch * 2)
        : `Sheet${sheetNames.length + 1}`;
      sheetNames.push(name);
      continue;
    }

    if (type === 0x00fc) {
      const parts = [data];
      let j = i + 1;
      while (j < records.length && records[j].type === 0x003c) {
        parts.push(records[j].data);
        j++;
      }
      shared = parseSharedStrings(parts);
      i = j - 1;
      continue;
    }

    if (type === 0x0809) {
      /* BOF：dt=0x0010 工作表，dt=0x0005 工作簿全局。 */
      const dt = data.length >= 4 ? data.readUInt16LE(2) : 0;
      if (dt === 0x0010) {
        current = {
          name: sheetNames[sheets.length] ?? `Sheet${sheets.length + 1}`,
          cells: new Map(),
        };
        sheets.push(current);
      } else {
        current = null;
      }
      continue;
    }

    if (current === null) continue;

    if (type === 0x00fd) {
      /* LABELSST：row(2) col(2) xf(2) isst(4)。 */
      if (data.length < 10) continue;
      const row = data.readUInt16LE(0);
      const col = data.readUInt16LE(2);
      putCell(current.cells, row, col, shared[data.readUInt32LE(6)] ?? '');
    } else if (type === 0x0204) {
      /* LABEL：直接内联字符串。 */
      if (data.length < 9) continue;
      putCell(current.cells, data.readUInt16LE(0), data.readUInt16LE(2), readBiffString(data, 6));
    } else if (type === 0x00d6) {
      /* RSTRING：带格式的内联字符串。 */
      if (data.length < 9) continue;
      putCell(current.cells, data.readUInt16LE(0), data.readUInt16LE(2), readBiffString(data, 6));
    } else if (type === 0x0203) {
      /* NUMBER：IEEE double。 */
      if (data.length < 14) continue;
      putCell(current.cells, data.readUInt16LE(0), data.readUInt16LE(2), String(data.readDoubleLE(6)));
    } else if (type === 0x027e) {
      /* RK：压缩过的数字。 */
      if (data.length < 10) continue;
      putCell(current.cells, data.readUInt16LE(0), data.readUInt16LE(2), String(decodeRk(data.readUInt32LE(6))));
    } else if (type === 0x00bd) {
      /* MULRK：一行里连续多个 RK。 */
      if (data.length < 6) continue;
      const row = data.readUInt16LE(0);
      const first = data.readUInt16LE(2);
      const count = Math.floor((data.length - 6) / 6);
      for (let k = 0; k < count; k++) {
        putCell(current.cells, row, first + k, String(decodeRk(data.readUInt32LE(6 + k * 6 + 2))));
      }
    } else if (type === 0x0205) {
      /* BOOLERR。 */
      if (data.length < 8) continue;
      const value = data[6] !== 0 && data[7] === 0 ? 'TRUE' : '';
      putCell(current.cells, data.readUInt16LE(0), data.readUInt16LE(2), value);
    } else if (type === 0x0006) {
      /* FORMULA：用 Excel 缓存的数值结果，不重算。 */
      if (data.length < 14) continue;
      const value = data.readDoubleLE(6);
      if (Number.isFinite(value)) putCell(current.cells, data.readUInt16LE(0), data.readUInt16LE(2), String(value));
    }
  }

  return sheets.map((sheet) => ({ name: sheet.name, rows: sheetToRows(sheet.cells) }));
}

/** RK 值解码。bit0 = ÷100，bit1 = 29 位整数，否则是 double 的高 30 位。 */
export function decodeRk(rk) {
  let value;
  if ((rk & 0x02) !== 0) {
    const raw = rk | 0;
    value = raw >> 2;
  } else {
    const bytes = Buffer.alloc(8);
    bytes.writeUInt32LE(0, 0);
    bytes.writeUInt32LE(rk & 0xfffffffc, 4);
    value = bytes.readDoubleLE(0);
  }
  return (rk & 0x01) !== 0 ? value / 100 : value;
}

function putCell(cells, row, col, text) {
  if (!Number.isInteger(row) || !Number.isInteger(col) || row < 0 || col < 0) return;
  const value = String(text ?? '');
  if (value === '') return;
  cells.set(`${row},${col}`, value);
}

/** Map<"row,col"> → 补空位的二维数组，去掉尾部整行空白。 */
function sheetToRows(cells) {
  let maxRow = -1;
  let maxCol = -1;
  for (const key of cells.keys()) {
    const [row, col] = key.split(',').map(Number);
    if (row > maxRow) maxRow = row;
    if (col > maxCol) maxCol = col;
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

function decodeUtf16(buffer, start, end) {
  return buffer.toString('utf16le', Math.max(0, start), Math.max(start, end));
}
