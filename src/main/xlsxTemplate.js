/*
 * Courier Excel templates.
 *
 * readTemplate()  finds the header row of the courier's upload sheet, its columns, and any dropdown
 *                 (list data validation) on a column — e.g. the courier's area list.
 * autoMap()       guesses which order field goes in each column from the header text.
 * writeTemplate() writes order rows under the header and keeps everything else in the workbook as is
 *                 (styles, other sheets, dropdowns, tables). Rows are written as inline strings.
 * buildWorkbook() makes a plain workbook from scratch (used when there is no template, and in tests).
 *
 * Works on the XML inside the .xlsx with JSZip; no spreadsheet library needed.
 */
'use strict';
const JSZip = require('jszip');
const { normalizeArabic } = require('../shared/areas');
const { t } = require('../shared/i18n');

const MAX_LIST = 20000;

// ---------------- small XML helpers ----------------
function xmlEscape(value) {
  return String(value == null ? '' : value)
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F￾￿]/g, '') // illegal in XML 1.0
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function xmlUnescape(s) {
  return String(s)
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)))
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');
}

function attrs(s) {
  const out = {};
  for (const m of String(s).matchAll(/([\w:]+)\s*=\s*"([^"]*)"/g)) out[m[1]] = xmlUnescape(m[2]);
  return out;
}

const colToNum = (col) => [...col].reduce((n, ch) => n * 26 + (ch.charCodeAt(0) - 64), 0);
function numToCol(n) {
  let s = '';
  while (n > 0) {
    const m = (n - 1) % 26;
    s = String.fromCharCode(65 + m) + s;
    n = Math.floor((n - 1) / 26);
  }
  return s;
}
const splitRef = (ref) => {
  const m = /^\$?([A-Z]{1,3})\$?(\d+)$/.exec(String(ref).trim());
  return m ? { col: m[1], row: Number(m[2]) } : null;
};

/** Text of an <si> / <is> element: every <t> run joined, phonetic runs ignored. */
function richText(xml) {
  return [...String(xml).replace(/<rPh\b[\s\S]*?<\/rPh>/g, '').matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g)]
    .map((m) => xmlUnescape(m[1]))
    .join('');
}

function resolveTarget(base, target) {
  if (target.startsWith('/')) return target.slice(1);
  const parts = base.split('/').slice(0, -1);
  for (const p of target.split('/')) {
    if (p === '..') parts.pop();
    else if (p !== '.') parts.push(p);
  }
  return parts.join('/');
}

async function readRels(zip, partPath) {
  const relsPath = partPath.replace(/([^/]+)$/, '_rels/$1.rels');
  const f = zip.file(relsPath);
  if (!f) return [];
  const xml = await f.async('string');
  return [...xml.matchAll(/<Relationship\b([^>]*)\/?>/g)].map((m) => {
    const a = attrs(m[1]);
    return { id: a.Id, type: a.Type || '', target: a.TargetMode === 'External' ? null : resolveTarget(partPath, a.Target || '') };
  });
}

// ---------------- reading ----------------
async function openWorkbook(buffer) {
  let zip;
  try {
    zip = await JSZip.loadAsync(buffer);
  } catch {
    throw new Error(t('الملف مش شيت Excel (.xlsx) سليم'));
  }
  const wbFile = zip.file('xl/workbook.xml');
  if (!wbFile) throw new Error(t('الملف مش شيت Excel (.xlsx) سليم'));
  const workbookXml = await wbFile.async('string');
  const rels = await readRels(zip, 'xl/workbook.xml');
  const sheets = [...workbookXml.matchAll(/<sheet\b([^>]*)\/?>/g)].map((m) => {
    const a = attrs(m[1]);
    const rel = rels.find((r) => r.id === a['r:id']);
    return { name: a.name, state: a.state || 'visible', path: rel && rel.target };
  }).filter((s) => s.path && zip.file(s.path));
  const definedNames = {};
  for (const m of workbookXml.matchAll(/<definedName\b([^>]*)>([\s\S]*?)<\/definedName>/g)) definedNames[attrs(m[1]).name] = xmlUnescape(m[2]);
  let shared = [];
  const ssRel = rels.find((r) => /sharedStrings$/.test(r.type));
  const ssFile = zip.file((ssRel && ssRel.target) || 'xl/sharedStrings.xml');
  if (ssFile) shared = [...(await ssFile.async('string')).matchAll(/<si>([\s\S]*?)<\/si>/g)].map((m) => richText(m[1]));
  return { zip, sheets, definedNames, shared, cellCache: new Map() };
}

/** All cell values of a sheet: Map "A1" → value (string or number). */
async function sheetCells(wb, sheetPath) {
  if (wb.cellCache.has(sheetPath)) return wb.cellCache.get(sheetPath);
  const xml = await wb.zip.file(sheetPath).async('string');
  const cells = new Map();
  for (const m of xml.matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
    const a = attrs(m[1]);
    const inner = m[2] || '';
    let v;
    if (a.t === 's') {
      const vm = /<v>([\s\S]*?)<\/v>/.exec(inner);
      v = vm ? wb.shared[Number(vm[1])] : '';
    } else if (a.t === 'inlineStr') {
      const im = /<is>([\s\S]*?)<\/is>/.exec(inner);
      v = im ? richText(im[1]) : '';
    } else {
      const vm = /<v>([\s\S]*?)<\/v>/.exec(inner);
      if (!vm) continue;
      v = a.t === 'str' || a.t === 'e' ? xmlUnescape(vm[1]) : a.t === 'b' ? vm[1] === '1' : Number(vm[1]);
    }
    if (v === '' || v == null) continue;
    cells.set(a.r, v);
  }
  wb.cellCache.set(sheetPath, cells);
  return cells;
}

/** Values of a list validation formula: "a,b,c", Sheet!$A$2:$A$99, or a defined name. */
async function listValues(wb, formula, depth = 0) {
  const f = xmlUnescape(String(formula || '')).trim().replace(/^=/, '');
  if (!f || depth > 3) return [];
  if (f.startsWith('"')) return f.replace(/^"|"$/g, '').split(',').map((s) => s.trim()).filter(Boolean);
  // Sheet!$A$2:$A$99, Sheet!A2, or a whole column: Sheet!$A:$A
  const m = /^(?:'((?:[^']|'')+)'|([^!]+))!\$?([A-Z]{1,3})\$?(\d*)(?::\$?([A-Z]{1,3})\$?(\d*))?$/.exec(f);
  if (!m) {
    if (wb.definedNames[f]) return listValues(wb, wb.definedNames[f], depth + 1);
    return []; // INDIRECT / OFFSET and other formulas are not followed
  }
  const name = m[1] ? m[1].replace(/''/g, "'") : m[2];
  const sheet = wb.sheets.find((s) => s.name === name);
  if (!sheet) return [];
  const cells = await sheetCells(wb, sheet.path);
  const c1 = colToNum(m[3]);
  const c2 = m[5] ? colToNum(m[5]) : c1;
  let maxRow = 0;
  if (!m[4] || (m[5] && !m[6])) for (const ref of cells.keys()) maxRow = Math.max(maxRow, (splitRef(ref) || { row: 0 }).row);
  // A whole column usually starts with the list's own title: skip row 1 there.
  const r1 = m[4] ? Number(m[4]) : 2;
  const r2 = Math.min(m[6] ? Number(m[6]) : m[5] || !m[4] ? maxRow : r1, r1 + MAX_LIST);
  const out = [];
  const seen = new Set();
  for (let r = r1; r <= r2; r++) {
    for (let c = c1; c <= c2; c++) {
      const v = cells.get(numToCol(c) + r);
      if (v == null || String(v).trim() === '') continue;
      const s = String(v); // exact text: the dropdown only accepts it as written (spaces included)
      if (!seen.has(s)) { seen.add(s); out.push(s); }
    }
  }
  return out;
}

/** Columns covered by a sqref ("F2:F1000 H2") → [{ col, startRow, endRow }]. */
function sqrefRanges(sqref) {
  const out = [];
  for (const part of String(sqref || '').trim().split(/\s+/)) {
    const [a, b] = part.split(':');
    const s = splitRef(a);
    const e = b ? splitRef(b) : s;
    if (!s || !e) continue;
    for (let c = colToNum(s.col); c <= colToNum(e.col); c++) out.push({ col: numToCol(c), startRow: s.row, endRow: e.row });
  }
  return out;
}

/**
 * Reads a courier template.
 * Returns { sheetName, sheetPath, headerRow, columns: [{ col, header, list? }], styles: { col: s } }.
 */
async function readTemplate(buffer) {
  const wb = await openWorkbook(buffer);
  const sheet = wb.sheets.find((s) => s.state === 'visible') || wb.sheets[0];
  if (!sheet) throw new Error(t('الشيت فاضي'));
  const cells = await sheetCells(wb, sheet.path);

  // Header row: the first row (of the first 15) with at least two text cells.
  let headerRow = 0;
  for (let r = 1; r <= 15 && !headerRow; r++) {
    let text = 0;
    for (const [ref, v] of cells) {
      const p = splitRef(ref);
      if (p && p.row === r && typeof v === 'string' && v.trim()) text++;
    }
    if (text >= 2) headerRow = r;
  }
  if (!headerRow) throw new Error(t('مش لاقي صف العناوين في الشيت (لازم يكون فيه عنوانين على الأقل في صف واحد من أول 15 صف)'));

  const columns = [];
  for (const [ref, v] of cells) {
    const p = splitRef(ref);
    if (p && p.row === headerRow && String(v).trim()) columns.push({ col: p.col, header: String(v).trim() });
  }
  columns.sort((a, b) => colToNum(a.col) - colToNum(b.col));

  // Dropdowns on the data rows (regular and Excel 2010 "x14" validations).
  const xml = await wb.zip.file(sheet.path).async('string');
  const validations = [];
  for (const m of xml.matchAll(/<dataValidation\b([^>]*)>([\s\S]*?)<\/dataValidation>/g)) {
    const a = attrs(m[1]);
    const f = /<formula1>([\s\S]*?)<\/formula1>/.exec(m[2]);
    if (a.type === 'list' && f) validations.push({ sqref: a.sqref, formula: f[1] });
  }
  for (const m of xml.matchAll(/<x14:dataValidation\b([^>]*)>([\s\S]*?)<\/x14:dataValidation>/g)) {
    const a = attrs(m[1]);
    const f = /<xm:f>([\s\S]*?)<\/xm:f>/.exec(m[2]);
    const sq = /<xm:sqref>([\s\S]*?)<\/xm:sqref>/.exec(m[2]);
    if (a.type === 'list' && f && sq) validations.push({ sqref: sq[1], formula: f[1] });
  }
  for (const v of validations) {
    const values = await listValues(wb, v.formula);
    if (!values.length) continue;
    for (const r of sqrefRanges(v.sqref)) {
      if (r.endRow <= headerRow) continue;
      const col = columns.find((c) => c.col === r.col);
      if (col && !col.list) col.list = values;
    }
  }

  // Cell styles of the first row under the header, reused for the rows we write.
  const styles = {};
  const rowRe = new RegExp(`<row\\b[^>]*\\br="${headerRow + 1}"[^>]*>([\\s\\S]*?)<\\/row>`);
  const dataRow = rowRe.exec(xml);
  if (dataRow) {
    for (const m of dataRow[1].matchAll(/<c\b([^>]*?)(?:\/>|>)/g)) {
      const a = attrs(m[1]);
      const p = splitRef(a.r || '');
      if (p && a.s) styles[p.col] = a.s;
    }
  }
  return { sheetName: sheet.name, sheetPath: sheet.path, headerRow, columns, styles };
}

// ---------------- guessing the mapping ----------------
// Checked in order; the first rule whose words appear in the header wins. Each field is used once.
const RULES = [
  ['storeName', ['اسم الراسل', 'الراسل', 'اسم التاجر', 'اسم المتجر', 'sender', 'shipper', 'merchant']],
  ['orderNumber', ['كود التاجر', 'رقم الاوردر', 'رقم الطلب', 'رقم الطلبيه', 'كود الطلب', 'مرجع', 'order', 'reference', 'ref']],
  ['phone', ['موبايل', 'تليفون', 'هاتف', 'رقم التليفون', 'رقم الموبايل', 'phone', 'mobile', 'tel']],
  ['customerName', ['اسم المستلم', 'المستلم', 'اسم العميل', 'العميل', 'receiver', 'consignee', 'customer', 'recipient', 'الاسم', 'name']],
  ['area', ['المنطقه', 'منطقه', 'الحي', 'area', 'zone', 'district']],
  ['city', ['المدينه', 'مدينه', 'city']],
  ['province', ['المحافظه', 'محافظه', 'governorate', 'province', 'state']],
  ['address', ['العنوان', 'عنوان', 'address', 'street']],
  ['cod', ['قيمه الشحنه', 'مبلغ التحصيل', 'التحصيل', 'المبلغ', 'قيمه', 'cod', 'cash', 'collect', 'amount']],
  ['itemsCount', ['الكميه', 'كميه', 'عدد القطع', 'العدد', 'quantity', 'qty', 'pieces', 'items count', 'count']],
  ['content', ['محتوي الشحنه', 'المحتوي', 'محتوي', 'الوصف', 'وصف', 'description', 'content', 'contents', 'items']],
  ['notes', ['ملاحظات', 'ملاحظه', 'notes', 'note', 'comment', 'remarks']],
];

function guessField(header) {
  const h = ' ' + normalizeArabic(header) + ' ';
  for (const [field, words] of RULES) {
    if (words.some((w) => h.includes(' ' + normalizeArabic(w) + ' ') || (w.length > 4 && h.includes(normalizeArabic(w))))) return field;
  }
  return '';
}

/** Mapping for a freshly read template: [{ col, header, field, fixed }]. */
function autoMap(columns) {
  const used = new Set();
  const out = columns.map((c) => {
    let field = guessField(c.header);
    if (field && used.has(field)) field = '';
    if (field) used.add(field);
    return { col: c.col, header: c.header, field, fixed: '' };
  });
  // A column with the courier's dropdown is the area column if nothing else is.
  if (!used.has('area')) {
    const listCol = out.find((m, i) => columns[i].list && (!m.field || ['city', 'province'].includes(m.field)));
    if (listCol) listCol.field = 'area';
  }
  // Other dropdown columns (e.g. shipment type) get the first allowed value as a fixed value.
  out.forEach((m, i) => {
    if (!m.field && columns[i].list) { m.field = 'fixed'; m.fixed = columns[i].list[0]; }
  });
  return out;
}

// ---------------- writing ----------------
function cellXml(col, row, value, style) {
  const ref = `${col}${row}`;
  const s = style != null ? ` s="${style}"` : '';
  if (typeof value === 'number' && Number.isFinite(value)) return `<c r="${ref}"${s}><v>${value}</v></c>`;
  if (value === '' || value == null) return `<c r="${ref}"${s}/>`;
  return `<c r="${ref}"${s} t="inlineStr"><is><t xml:space="preserve">${xmlEscape(value)}</t></is></c>`;
}

/**
 * rows: [{ A: value, B: value, ... }] (numbers stay numbers). Returns the new .xlsx as a Buffer.
 * Everything below the header row in the template is replaced.
 */
async function writeTemplate(buffer, info, rows) {
  if (!rows.length) throw new Error(t('مفيش أوردرات للتصدير'));
  const zip = await JSZip.loadAsync(buffer);
  let xml = await zip.file(info.sheetPath).async('string');
  const first = info.headerRow + 1;
  const lastRow = info.headerRow + rows.length;
  const cols = [...new Set(rows.flatMap((r) => Object.keys(r)))].sort((a, b) => colToNum(a) - colToNum(b));

  const keep = [];
  for (const m of xml.matchAll(/<row\b([^>]*?)(?:\/>|>[\s\S]*?<\/row>)/g)) {
    if (Number(attrs(m[1]).r) <= info.headerRow) keep.push(m[0]);
  }
  const rowsXml = rows
    .map((r, i) => `<row r="${first + i}">${cols.map((c) => cellXml(c, first + i, r[c], info.styles && info.styles[c])).join('')}</row>`)
    .join('');
  if (/<sheetData\s*\/>/.test(xml)) xml = xml.replace(/<sheetData\s*\/>/, `<sheetData>${keep.join('')}${rowsXml}</sheetData>`);
  else xml = xml.replace(/<sheetData>[\s\S]*<\/sheetData>/, `<sheetData>${keep.join('')}${rowsXml}</sheetData>`);

  // Used range.
  xml = xml.replace(/<dimension ref="([^"]*)"\s*\/>/, (m, ref) => {
    const [a, b] = ref.split(':');
    const s = splitRef(a) || { col: 'A' };
    const e = splitRef(b || a) || { col: cols[cols.length - 1] };
    const endCol = numToCol(Math.max(colToNum(e.col), colToNum(cols[cols.length - 1])));
    return `<dimension ref="${s.col}1:${endCol}${lastRow}"/>`;
  });

  // Dropdowns that start on the first data row cover every row we wrote.
  const grow = (sqref) =>
    String(sqref).trim().split(/\s+/).map((part) => {
      const [a, b] = part.split(':');
      const s = splitRef(a);
      const e = splitRef(b || a);
      if (!s || !e || s.row !== first) return part;
      return `${s.col}${s.row}:${e.col}${Math.max(e.row, lastRow)}`;
    }).join(' ');
  xml = xml.replace(/(<dataValidation\b[^>]*\bsqref=")([^"]*)(")/g, (m, a, sq, b) => a + grow(sq) + b);
  xml = xml.replace(/<xm:sqref>([^<]*)<\/xm:sqref>/g, (m, sq) => `<xm:sqref>${grow(sq)}</xm:sqref>`);
  // Start at the first data row when the file opens.
  xml = xml.replace(/<selection\b[^>]*\/>/, `<selection activeCell="A${first}" sqref="A${first}"/>`);
  zip.file(info.sheetPath, xml);

  // Excel tables on the sheet that start at the header row.
  for (const rel of await readRels(zip, info.sheetPath)) {
    if (!/\/table$/.test(rel.type) || !rel.target || !zip.file(rel.target)) continue;
    let tableXml = await zip.file(rel.target).async('string');
    const fix = (ref) => {
      const [a, b] = ref.split(':');
      const s = splitRef(a);
      const e = splitRef(b || a);
      return s && e && s.row === info.headerRow ? `${s.col}${s.row}:${e.col}${lastRow}` : ref;
    };
    tableXml = tableXml.replace(/(<table\b[^>]*\bref=")([^"]*)(")/, (m, a, ref, b) => a + fix(ref) + b);
    tableXml = tableXml.replace(/(<autoFilter\b[^>]*\bref=")([^"]*)(")/, (m, a, ref, b) => a + fix(ref) + b);
    zip.file(rel.target, tableXml);
  }

  // Rows we removed may have had formulas: drop the calculation chain, Excel rebuilds it.
  if (zip.file('xl/calcChain.xml')) {
    zip.remove('xl/calcChain.xml');
    const ct = await zip.file('[Content_Types].xml').async('string');
    zip.file('[Content_Types].xml', ct.replace(/<Override\b[^>]*PartName="\/xl\/calcChain\.xml"[^>]*\/>/, ''));
    const rp = 'xl/_rels/workbook.xml.rels';
    if (zip.file(rp)) zip.file(rp, (await zip.file(rp).async('string')).replace(/<Relationship\b[^>]*Target="[^"]*calcChain\.xml"[^>]*\/>/, ''));
  }
  return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE', compressionOptions: { level: 6 } });
}

/**
 * A plain workbook. sheets: [{ name, rows: [[...]], rtl?, validations?: [{ sqref, formula }] }]
 * Row 1 of the first sheet is bold (header).
 */
async function buildWorkbook(sheets) {
  const zip = new JSZip();
  const n = sheets.length;
  zip.file('[Content_Types].xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>${sheets.map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join('')}</Types>`);
  zip.file('_rels/.rels', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`);
  zip.file('xl/workbook.xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>${sheets.map((s, i) => `<sheet name="${xmlEscape(s.name)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('')}</sheets></workbook>`);
  zip.file('xl/_rels/workbook.xml.rels', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${sheets.map((_, i) => `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join('')}<Relationship Id="rId${n + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>`);
  zip.file('xl/styles.xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border/></borders><cellStyleXfs count="1"><xf/></cellStyleXfs><cellXfs count="2"><xf fontId="0"/><xf fontId="1" applyFont="1"/></cellXfs></styleSheet>`);
  sheets.forEach((s, i) => {
    const width = Math.max(1, ...s.rows.map((r) => r.length));
    const rows = s.rows
      .map((r, ri) => `<row r="${ri + 1}">${r.map((v, ci) => cellXml(numToCol(ci + 1), ri + 1, v, i === 0 && ri === 0 ? 1 : null)).join('')}</row>`)
      .join('');
    const dv = (s.validations || []).length
      ? `<dataValidations count="${s.validations.length}">${s.validations.map((v) => `<dataValidation type="list" allowBlank="1" showErrorMessage="1" sqref="${v.sqref}"><formula1>${xmlEscape(v.formula)}</formula1></dataValidation>`).join('')}</dataValidations>`
      : '';
    zip.file(`xl/worksheets/sheet${i + 1}.xml`, `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><dimension ref="A1:${numToCol(width)}${Math.max(1, s.rows.length)}"/><sheetViews><sheetView workbookViewId="0"${s.rtl ? ' rightToLeft="1"' : ''}/></sheetViews><cols><col min="1" max="${width}" width="22" customWidth="1"/></cols><sheetData>${rows}</sheetData>${dv}</worksheet>`);
  });
  return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
}

module.exports = { readTemplate, writeTemplate, autoMap, guessField, buildWorkbook, xmlEscape, colToNum, numToCol };
