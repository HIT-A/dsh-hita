/**
 * dsh-hita · 旧版教务 HTML 表格 / 表单解析（本部 `/jdcx`、`/pyfa`、`/xsxk`）
 *
 * 为什么单独一层：
 * 本部教务不是 JSON 接口，而是一堆服务端渲染的 `<table>` 和 `<form>`。
 * 页面样式（class、列宽、合并单元格）随页面不同，**不能按固定下标读列** ——
 * 之前的课表解析就因为「第 0 列是节次」这个假设把星期整体错位过一天。
 * 这里统一按**表头文字**认列，按**表单自己的 action / method / 字段**提交，
 * 页面改版时只要表头还在，解析就不至于静默读错。
 *
 * 解析器全部是纯函数，可以用固定的 HTML 片段离线自检，不发请求。
 */

/** 去掉标签、还原常见实体、把 `<br>` 当换行、压空白。 */
export function text(html) {
  return String(html ?? '')
    .replace(/<!--[\s\S]*?-->/g, '')
    // 教务页面把 `</br>` 当换行用，只匹配 `<br>` 会把整格粘成一行。
    .replace(/<\/?\s*br\s*\/?>/gi, '\n')
    .replace(/<\/(?:p|li|div|tr|td|th|h[1-6])\s*>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;?/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => String.fromCodePoint(Number.parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec) => String.fromCodePoint(Number(dec)))
    .replace(/\r/g, '')
    // 保留换行（多行单元格有意义），但把每行内部空白压掉。
    .split('\n')
    .map((line) => line.replace(/[ \t\u00a0\u3000]+/g, ' ').trim())
    .filter((line) => line !== '')
    .join('\n')
    .trim();
}

/** 表头比较用：去掉空白、全角/半角标点与星号。 */
export function compact(value) {
  return text(value)
    .replace(/[\s\u00a0\u3000*:：()（）[\]]+/g, '')
    .trim();
}

/** 取标签属性；`<form action="/a" method="post">` → `{action:'/a', method:'post'}`。 */
function attributes(source) {
  const result = {};
  for (const match of String(source ?? '').matchAll(/([a-zA-Z_:][-a-zA-Z0-9_:.]*)\s*=\s*("([^"]*)"|'([^']*)'|([^\s"'>]+))/g)) {
    result[match[1].toLowerCase()] = match[3] ?? match[4] ?? match[5] ?? '';
  }
  return result;
}

/**
 * 收集页面里的表格，按嵌套深度返回**最内层**表格。
 *
 * 教务页面大量用外层布局表格包内层数据表格；用正则逐个 `<table>` 非贪婪匹配
 * 会在第一个 `</table>` 处截断，拿到半张表。这里扫描标签栈，只把不包含子表格
 * 的块当数据表。外层布局表被跳过，数据表不会因为外层行而多出一堆空行。
 *
 * @param {string} html
 * @returns {Array<{html: string, rows: Array<{cells: string[], rawCells: string[], text: string, html: string}>}>}
 */
export function tables(html) {
  const source = String(html ?? '');
  const blocks = [];
  const stack = [];
  for (const match of source.matchAll(/<(\/?)table\b[^>]*>/gi)) {
    if (match[1] === '') {
      stack.push({ start: match.index, innerStart: match.index + match[0].length });
      continue;
    }
    const open = stack.pop();
    if (open === undefined) continue;
    blocks.push({
      html: source.slice(open.innerStart, match.index),
      depth: stack.length,
    });
  }
  return blocks
    .filter((block) => !/<table\b/i.test(block.html))
    .map((block) => ({ html: block.html, rows: parseRows(block.html) }));
}

/**
 * 解析一张表里的行，展开 rowspan，让每行的列和表头对齐。
 *
 * @param {string} innerHtml 表格内部 HTML
 * @returns {Array<{cells: string[], rawCells: string[], text: string, html: string}>}
 */
export function parseRows(innerHtml) {
  const rawRows = [];
  for (const match of String(innerHtml ?? '').matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)) {
    rawRows.push(match[1]);
  }
  if (rawRows.length === 0) return [];
  /** 列号 → {html, remaining}：上方 rowspan 还要占几行。 */
  let carry = new Map();
  const result = [];
  for (const rowHtml of rawRows) {
    const rawCells = [...rowHtml.matchAll(/<(td|th)\b([^>]*)>([\s\S]*?)<\/\1>/gi)]
      .map((match) => ({ html: match[3], attrs: match[2] }));
    if (rawCells.length === 0) continue;
    const expanded = [];
    const next = new Map();
    let column = 0;
    const fillCarry = () => {
      while (carry.has(column)) {
        const held = carry.get(column);
        expanded.push(held);
        if (held.remaining > 1) next.set(column, { html: held.html, remaining: held.remaining - 1 });
        column += 1;
      }
    };
    for (const cell of rawCells) {
      fillCarry();
      expanded.push({ html: cell.html, remaining: 1 });
      const spanMatch = cell.attrs.match(/rowspan\s*=\s*["']?(\d+)/i);
      const span = spanMatch === null ? 1 : Math.min(Number(spanMatch[1]), rawRows.length);
      if (span > 1) next.set(column, { html: cell.html, remaining: span - 1 });
      column += 1;
    }
    fillCarry();
    carry = next;
    const cells = expanded.map((cell) => text(cell.html));
    const rawCellsText = expanded.map((cell) => String(cell.html ?? ''));
    // 完全空行（只有 &nbsp;）不参与数据解析。
    if (cells.every((cell) => cell === '')) continue;
    result.push({ cells, rawCells: rawCellsText, text: cells.join(' '), html: rowHtml });
  }
  return result;
}

/**
 * 按表头文字找列。先精确匹配，再允许「表头单元格包含别名」（如 `已完成学分` vs `学分`）；
 * 已经占用的列不会被另一个字段重复认领，避免「要求学分」被 `学分` 抢走。
 *
 * @param {string[]} headerCells
 * @param {Record<string, string[]>} spec 字段 → 可能的表头文字
 * @returns {Record<string, number>}
 */
export function columnsOf(headerCells, spec) {
  const normalized = headerCells.map((cell) => compact(cell));
  const columns = {};
  const used = new Set();
  const assign = (field, index) => {
    if (columns[field] === undefined && !used.has(index)) {
      columns[field] = index;
      used.add(index);
    }
  };
  // 第一轮：精确相等。
  for (const [field, aliases] of Object.entries(spec)) {
    for (const alias of aliases) {
      const wanted = compact(alias);
      const index = normalized.findIndex((cell, at) => cell === wanted && !used.has(at));
      if (index >= 0) { assign(field, index); break; }
    }
  }
  // 第二轮：包含（至少两个汉字，避免「分」这种单字乱命中）。
  for (const [field, aliases] of Object.entries(spec)) {
    if (columns[field] !== undefined) continue;
    for (const alias of aliases) {
      const wanted = compact(alias);
      if (wanted.length < 2) continue;
      const index = normalized.findIndex((cell, at) => cell.includes(wanted) && !used.has(at));
      if (index >= 0) { assign(field, index); break; }
    }
  }
  return columns;
}

/**
 * 在一组表格里找表头符合 spec 的那张表。
 *
 * @param {Array<{html: string, rows: Array<{cells: string[]}>}>} candidates
 * @param {Record<string, string[]>} spec
 * @param {{minColumns?: number, headerRows?: number}} [options]
 * @returns {{table: object, headerIndex: number, columns: Record<string, number>}|null}
 */
export function findTable(candidates, spec, options = {}) {
  const minColumns = Math.max(1, Number(options.minColumns) || 2);
  const headerRows = Math.max(1, Math.min(4, Number(options.headerRows) || 3));
  let best = null;
  for (const table of candidates ?? []) {
    const rows = table.rows ?? [];
    for (let index = 0; index < Math.min(headerRows, rows.length); index += 1) {
      const columns = columnsOf(rows[index].cells, spec);
      const count = Object.keys(columns).length;
      if (count < minColumns) continue;
      const score = count * 10 - index;
      if (best === null || score > best.score) best = { table, headerIndex: index, columns, score };
    }
  }
  return best === null ? null : { table: best.table, headerIndex: best.headerIndex, columns: best.columns };
}

/**
 * 解析页面里的 `<select>`。
 * @param {string} html
 * @param {string} name select 的 name
 * @returns {Array<{value: string, label: string, selected: boolean}>}
 */
export function selectOptions(html, name) {
  const wanted = String(name ?? '');
  if (wanted === '') return [];
  for (const match of String(html ?? '').matchAll(/<select\b([^>]*)>([\s\S]*?)<\/select>/gi)) {
    const attrs = attributes(match[1]);
    if (String(attrs.name ?? '') !== wanted) continue;
    const options = [];
    for (const option of match[2].matchAll(/<option\b([^>]*)>([\s\S]*?)<\/option>/gi)) {
      const optionAttrs = attributes(option[1]);
      const label = text(option[2]);
      const value = optionAttrs.value !== undefined ? String(optionAttrs.value) : label;
      options.push({ value, label, selected: /\bselected\b/i.test(option[1]) });
    }
    return options;
  }
  return [];
}

/** 整个页面里所有 `<select>` 的 name。 */
export function selectNames(html) {
  const names = [];
  for (const match of String(html ?? '').matchAll(/<select\b([^>]*)>/gi)) {
    const attrs = attributes(match[1]);
    const name = String(attrs.name ?? '');
    if (name !== '') names.push(name);
  }
  return names;
}

/** 页面里所有带 name 的 input / select / textarea，按出现顺序。 */
export function formFields(html) {
  const fields = [];
  for (const match of String(html ?? '').matchAll(/<input\b([^>]*?)\/?>/gi)) {
    const attrs = attributes(match[1]);
    const name = String(attrs.name ?? '').trim();
    if (name === '') continue;
    const type = String(attrs.type ?? 'text').trim().toLowerCase();
    if (['submit', 'button', 'reset', 'image', 'file'].includes(type)) continue;
    if ((type === 'checkbox' || type === 'radio') && !/\bchecked\b/i.test(match[1])) continue;
    fields.push({ name, value: String(attrs.value ?? ''), type, tag: 'input' });
  }
  for (const match of String(html ?? '').matchAll(/<select\b([^>]*)>([\s\S]*?)<\/select>/gi)) {
    const attrs = attributes(match[1]);
    const name = String(attrs.name ?? '').trim();
    if (name === '') continue;
    const options = selectOptions(match[0], name);
    // 浏览器行为：没有 selected 属性时选第一个 option（通常是「请选择 / 全部」）。
    const chosen = options.find((option) => option.selected) ?? options[0];
    fields.push({ name, value: String(chosen?.value ?? ''), type: 'select', tag: 'select', options });
  }
  for (const match of String(html ?? '').matchAll(/<textarea\b([^>]*)>([\s\S]*?)<\/textarea>/gi)) {
    const attrs = attributes(match[1]);
    const name = String(attrs.name ?? '').trim();
    if (name === '') continue;
    fields.push({ name, value: text(match[2]), type: 'textarea', tag: 'textarea' });
  }
  return fields;
}

/**
 * 解析页面里的表单。返回 action / method / 字段，调用方按表单自己的方式提交，
 * 不猜 `/xxxList` 是 GET 还是 POST。
 *
 * @param {string} html
 * @param {(form: object) => boolean} [predicate]
 * @returns {{action: string, method: string, fields: Array<object>, html: string}|null}
 */
export function findForm(html, predicate = undefined) {
  for (const match of String(html ?? '').matchAll(/<form\b([^>]*)>([\s\S]*?)<\/form>/gi)) {
    const attrs = attributes(match[1]);
    const fields = formFields(match[2]);
    const form = {
      action: String(attrs.action ?? '').trim(),
      method: String(attrs.method ?? 'get').trim().toLowerCase() === 'post' ? 'post' : 'get',
      fields,
      html: match[0],
    };
    if (typeof predicate === 'function' && predicate(form) !== true) continue;
    return form;
  }
  return null;
}

/**
 * 一组字段 → 提交用 map（同名保留最后一个，与浏览器表单序列化接近）。
 * @param {Array<{name: string, value: string}>} fields
 * @returns {Record<string, string>}
 */
export function fieldMap(fields) {
  const map = {};
  for (const field of fields ?? []) {
    if (field?.name) map[field.name] = String(field.value ?? '');
  }
  return map;
}
