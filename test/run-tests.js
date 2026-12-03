/* Logic tests on sample data: node test/run-tests.js
 * Writes sample outputs to test/out/ (sample-courier.xlsx, sample-labels.html, sample-whatsapp.txt). */
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const assert = require('assert');
const { execFileSync } = require('child_process');
const JSZip = require('jszip');
const A = require('../src/shared/areas');
const O = require('../src/shared/orders');
const X = require('../src/main/xlsxTemplate');
const bosta = require('../src/main/couriers/bosta');
const { normalizeOrder } = require('../src/main/shopify');

const ROOT = path.join(__dirname, '..');
const OUT = path.join(__dirname, 'out');
fs.mkdirSync(OUT, { recursive: true });

let passed = 0;
let failed = 0;
let skipped = 0;
async function test(name, fn) {
  try {
    await fn();
    passed++;
    console.log('  ✓', name);
  } catch (e) {
    failed++;
    console.log('  ✗', name, '\n     ', e.message);
  }
}

function findSoffice() {
  const candidates = [
    process.env.SOFFICE,
    '/Applications/LibreOffice.app/Contents/MacOS/soffice',
    'C:\\Program Files\\LibreOffice\\program\\soffice.exe',
  ].filter(Boolean);
  for (const c of candidates) if (fs.existsSync(c)) return c;
  try {
    return execFileSync(process.platform === 'win32' ? 'where' : 'which', ['soffice'], { encoding: 'utf8' }).split(/\r?\n/)[0].trim() || null;
  } catch {
    return null;
  }
}

/** Let LibreOffice open the workbook and save it as CSV: proves the file is valid and shows what a spreadsheet app reads. */
function libreOfficeCsv(soffice, buf) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'desk-lo-'));
  const input = path.join(dir, 'in.xlsx');
  fs.writeFileSync(input, buf);
  const profile = 'file://' + (process.platform === 'win32' ? '/' : '') + path.join(dir, 'profile').replace(/\\/g, '/');
  execFileSync(soffice, ['--headless', '--norestore', `-env:UserInstallation=${profile}`, '--convert-to', 'csv', '--outdir', dir, input], { timeout: 180000, stdio: 'pipe' });
  const csv = fs.readFileSync(path.join(dir, 'in.csv'), 'utf8');
  fs.rmSync(dir, { recursive: true, force: true });
  return csv.trim().split(/\r?\n/).map((l) => l.split(','));
}

// A Shopify-shaped order, as the GraphQL API returns it.
const rawOrder = (over = {}) => ({
  id: 'gid://shopify/Order/1',
  legacyResourceId: '1',
  name: '#1023',
  createdAt: '2026-11-27T10:00:00Z',
  updatedAt: '2026-11-27T10:05:00Z',
  cancelledAt: null,
  displayFinancialStatus: 'PENDING',
  displayFulfillmentStatus: 'UNFULFILLED',
  tags: [],
  note: '',
  phone: null,
  email: '',
  sourceName: 'web',
  currentTotalPriceSet: { shopMoney: { amount: '760.0', currencyCode: 'EGP' } },
  totalShippingPriceSet: { shopMoney: { amount: '60.0' } },
  shippingAddress: { name: 'منى أحمد', phone: '+201001234567', address1: 'شارع عباس العقاد 5', address2: '', city: 'مدينة نصر', province: 'Cairo', provinceCode: 'C' },
  lineItems: { nodes: [{ title: 'تيشيرت', variantTitle: 'أسود / L', quantity: 2, currentQuantity: 2, sku: 'T1', originalUnitPriceSet: { shopMoney: { amount: '350.0' } } }] },
  courierArea: null,
  tracking: null,
  paymentTerms: null,
  ...over,
});

(async () => {
  console.log('Orders');
  const o = normalizeOrder(rawOrder());
  await test('normalizes a Shopify order', () => {
    assert.strictEqual(o.customerName, 'منى أحمد');
    assert.strictEqual(o.total, 760);
    assert.strictEqual(O.pieceCount(o), 2);
    assert.strictEqual(o.courierArea, '');
    assert.strictEqual(normalizeOrder(rawOrder({ tracking: { value: '123' } })).tracking, '123');
  });
  await test('status: new → confirmed (deposit tag, paid, or "confirmed" tag) → shipped; cancelled wins', () => {
    assert.strictEqual(O.orderStatus(o), 'awaiting');
    assert.strictEqual(O.orderStatus({ ...o, tags: ['deposit-200'] }), 'deposit');
    assert.strictEqual(O.orderStatus({ ...o, tags: ['confirmed'] }), 'deposit');
    assert.strictEqual(O.orderStatus({ ...o, financialStatus: 'PAID' }), 'deposit');
    assert.strictEqual(O.orderStatus({ ...o, tags: ['confirmed', 'shipped'] }), 'shipped');
    assert.strictEqual(O.orderStatus({ ...o, tags: ['shipped'], cancelledAt: 'x' }), 'cancelled');
  });
  await test('status labels follow the deposit setting', () => {
    assert.strictEqual(O.statusLabels({ depositPerPiece: 0 }).awaiting, 'جديد');
    assert.strictEqual(O.statusLabels({ depositPerPiece: 100 }).awaiting, 'بانتظار العربون');
  });
  await test('amount to collect = total − largest deposit tag; 0 when paid', () => {
    assert.strictEqual(O.codAmount({ ...o, tags: ['deposit-100', 'deposit-200'] }), 560);
    assert.strictEqual(O.codAmount({ ...o, financialStatus: 'PAID' }), 0);
    assert.strictEqual(O.depositSummary('٧٦٠', 2, '١٠٠', '١٠٠').codAfter, 560);
  });
  await test('Egyptian phone formats', () => {
    for (const p of ['+201001234567', '00201001234567', '01001234567', '1001234567', '+20 01001234567', '٠١٠٠١٢٣٤٥٦٧']) assert.strictEqual(O.localPhone(p), '01001234567', p);
    assert.strictEqual(O.intlPhone('01001234567'), '201001234567');
  });
  await test('WhatsApp message: default template, store name, no deposit → amount due on delivery', () => {
    const t = O.whatsappMessage(o, { storeName: 'متجر تجريبي' });
    assert.ok(t.startsWith('أهلاً منى'));
    assert.ok(t.includes('شكراً لاختيارك متجر تجريبي'));
    assert.ok(t.includes('• تيشيرت - أسود / L × 2'));
    assert.ok(t.includes('المطلوب عند الاستلام: 760 جنيه'));
    assert.ok(!/\{\w+\}/.test(t), 'no placeholder left');
  });
  await test('WhatsApp message: deposit block and payment info', () => {
    const s = { storeName: 'X', depositPerPiece: 100, paymentInfo: 'InstaPay me@x' };
    const t = O.whatsappMessage(o, s);
    assert.ok(t.includes('العربون 200 جنيه (100 × 2 قطع)'));
    assert.ok(t.includes('طريقة التحويل: InstaPay me@x'));
    assert.ok(t.includes('الباقي 560 جنيه'));
    const paid = O.whatsappMessage({ ...o, tags: ['deposit-200'] }, s);
    assert.ok(paid.includes('استلمنا العربون 200 جنيه'));
    fs.writeFileSync(path.join(OUT, 'sample-whatsapp.txt'), t);
  });
  await test('WhatsApp message: custom template, unknown placeholders kept', () => {
    const t = O.whatsappMessage(o, { storeName: 'S', whatsappTemplate: 'Hi {name}, order {order} = {total}. {cod} {unknown}' });
    assert.strictEqual(t, 'Hi منى, order #1023 = 760 جنيه. 760 جنيه {unknown}');
  });
  await test('label: logo or store name, sender phone, notes from settings, tracking number', () => {
    const html = O.labelsDocument([{ ...o, tracking: 'TRK9' }], { storeName: 'متجر <b>', storePhone: '01000000000', labelNotes: 'المعاينة قبل الدفع\nالاتصال قبل الوصول' }, '1 ديسمبر');
    assert.ok(html.includes('متجر &lt;b&gt;'));
    assert.ok(html.includes('01000000000'));
    assert.ok(html.includes('<li>المعاينة قبل الدفع</li><li>الاتصال قبل الوصول</li>'));
    assert.ok(html.includes('TRK9'));
    assert.ok(!O.labelsDocument([o], { storeName: 'S' }, 'x').includes('<footer>'), 'no notes → no instructions box');
    fs.writeFileSync(path.join(OUT, 'sample-labels.html'), html);
  });
  await test('export checks: area only required when the courier has an area list', () => {
    const orders = new Map([['a', o]]);
    assert.deepStrictEqual(O.exportProblems([{ id: 'a', name: '#1', area: '', value: 10 }], orders, null), []);
    assert.deepStrictEqual(O.exportProblems([{ id: 'a', name: '#1', area: '', value: 10 }], orders, new Set(['x']))[0].issues, ['المنطقة ناقصة']);
    assert.deepStrictEqual(O.exportProblems([{ id: 'a', name: '#1', area: 'y', value: 10 }], orders, new Set(['x']))[0].issues, ['المنطقة مش من قائمة شركة الشحن']);
    assert.deepStrictEqual(O.exportProblems([{ id: 'a', name: '#1', value: -1 }], new Map([['a', { phone: '' }]]), null)[0].issues, ['الموبايل ناقص', 'قيمة الشحنة غلط']);
  });

  console.log('\nCourier areas');
  const LIST = [' ( القاهرة ) مدينة نصر - الحي السابع', ' ( القاهرة ) المعادي', ' ( الجيزة ) الدقي', ' ( الجيزة ) فيصل', ' ( اطراف القاهرة و الجيزة ) الشيخ زايد', ' ( الإسكندرية ) سموحة'];
  const P = A.parseAreas(LIST);
  await test('guesses the area from city / address, inside the right governorate', () => {
    assert.strictEqual(A.guessArea(P, { provinceCode: 'C', city: 'Nasr City' }).area, LIST[0]);
    assert.strictEqual(A.guessArea(P, { provinceCode: 'GZ', city: 'الدقي' }).area, LIST[2]);
    assert.strictEqual(A.guessArea(P, { provinceCode: 'GZ', city: 'zayed' }).area, LIST[4]);
    assert.strictEqual(A.guessArea(P, { provinceCode: 'ALX', city: 'سموحه' }).area, LIST[5]);
    assert.strictEqual(A.guessArea(P, { provinceCode: 'C', city: 'مكان مش موجود' }).confident, false);
  });
  await test('plain area names (no governorate) also work', () => {
    const plain = A.parseAreas(['Nasr City', 'Maadi', 'الدقي']);
    assert.strictEqual(A.guessArea(plain, { provinceCode: 'GZ', city: 'الدقي' }).area, 'الدقي');
  });
  await test('shipping price: by area, then governorate, with or without a courier list', () => {
    assert.strictEqual(A.shippingFor([], { 'القاهرة': 60 }, { provinceCode: 'C' }).price, 60);
    assert.strictEqual(A.shippingFor([], { 'القاهرة': 60 }, { provinceCode: 'GZ' }).price, null);
    assert.strictEqual(A.shippingFor(P, { 'اطراف القاهرة و الجيزة': 85 }, { provinceCode: 'GZ', city: 'zayed' }).price, 85);
    assert.strictEqual(A.shippingFor(P, { 'الجيزة': 65, [A.areaKey(LIST[3])]: 70 }, { provinceCode: 'GZ', city: 'فيصل' }).price, 70);
  });
  await test('governorate list = Egypt + extras from the courier list', () => {
    const g = A.governorates(P);
    assert.deepStrictEqual(g.slice(0, 3), ['القاهرة', 'الجيزة', 'الإسكندرية']);
    assert.ok(g.includes('اطراف القاهرة و الجيزة'));
    assert.strictEqual(A.governorates([]).length, 27);
  });

  console.log('\nCourier Excel template');
  // A courier-style template: header row 2 under a title row, a styled sample row, an area dropdown that
  // points at a second sheet (whole column), and an inline-list dropdown.
  const areasSheet = [['Areas'], ...LIST.map((a) => [a])];
  const template = await X.buildWorkbook([
    {
      name: 'Upload',
      rows: [['شيت رفع الشحنات'], ['كود الطلب', 'اسم الراسل', 'اسم المستلم', 'موبايل المستلم', 'المحافظة', 'المنطقة', 'العنوان', 'محتوى الشحنة', 'الكمية', 'قيمة التحصيل', 'نوع الشحنة', 'ملاحظات'], ['مثال', '', '', '', '', '', '', '', '', '', '', '']],
      validations: [{ sqref: 'F3:F3', formula: "'Areas List'!$A:$A" }, { sqref: 'K3', formula: '"تسليم,استبدال"' }],
    },
    { name: 'Areas List', rows: areasSheet },
  ]);
  let info;
  await test('reads header row, columns and dropdown lists', async () => {
    info = await X.readTemplate(template);
    assert.strictEqual(info.headerRow, 2);
    assert.strictEqual(info.columns.length, 12);
    const area = info.columns.find((c) => c.col === 'F');
    assert.deepStrictEqual(area.list, LIST); // whole-column reference: title row skipped, exact text kept
    assert.deepStrictEqual(info.columns.find((c) => c.col === 'K').list, ['تسليم', 'استبدال']);
  });
  await test('guesses the mapping from Arabic and English headers', async () => {
    const m = Object.fromEntries(X.autoMap(info.columns).map((x) => [x.col, x.field + (x.fixed ? '=' + x.fixed : '')]));
    assert.deepStrictEqual(m, {
      A: 'orderNumber', B: 'storeName', C: 'customerName', D: 'phone', E: 'province', F: 'area', G: 'address',
      H: 'content', I: 'itemsCount', J: 'cod', K: 'fixed=تسليم', L: 'notes',
    });
    const en = X.autoMap(['Order Ref', 'Consignee Name', 'Mobile', 'City', 'Zone', 'Street Address', 'COD Amount', 'Qty', 'Description', 'Notes'].map((h, i) => ({ col: X.numToCol(i + 1), header: h })));
    assert.deepStrictEqual(en.map((x) => x.field), ['orderNumber', 'customerName', 'phone', 'city', 'area', 'address', 'cod', 'itemsCount', 'content', 'notes']);
  });
  await test('writes rows under the header; dropdowns cover them; other sheets untouched', async () => {
    const rows = [
      { A: 1023, B: 'متجر', C: 'منى', D: '01001234567', E: 'القاهرة', F: LIST[0], G: 'شارع & 5 <A>', H: 'تيشيرت × 2', I: 2, J: 760, K: 'تسليم', L: '' },
      { A: 1024, B: 'متجر', C: 'سارة', D: '01112223334', E: 'الجيزة', F: LIST[3], G: 'فيصل', H: 'شنطة', I: 1, J: 410, K: 'تسليم', L: 'اتصل قبلها' },
    ];
    const out = await X.writeTemplate(template, info, rows);
    fs.writeFileSync(path.join(OUT, 'sample-courier.xlsx'), out);
    const z = await JSZip.loadAsync(out);
    const sheet = await z.file('xl/worksheets/sheet1.xml').async('string');
    assert.ok(sheet.includes('شيت رفع الشحنات'), 'title row kept');
    assert.ok(!sheet.includes('مثال'), 'sample row replaced');
    assert.ok(sheet.includes('sqref="F3:F4"') && sheet.includes('sqref="K3:K4"'));
    assert.ok(sheet.includes('<c r="J3"><v>760</v></c>'), 'amounts stay numbers');
    assert.ok(sheet.includes('شارع &amp; 5 &lt;A&gt;'));
    assert.strictEqual(await z.file('xl/worksheets/sheet2.xml').async('string'), await (await JSZip.loadAsync(template)).file('xl/worksheets/sheet2.xml').async('string'));
    const back = await X.readTemplate(out);
    assert.strictEqual(back.headerRow, 2);
  });
  const soffice = findSoffice();
  if (soffice) {
    await test('LibreOffice opens the written sheet and reads the rows', async () => {
      const csv = libreOfficeCsv(soffice, fs.readFileSync(path.join(OUT, 'sample-courier.xlsx')));
      assert.strictEqual(csv[2][0], '1023');
      assert.strictEqual(csv[2][5], LIST[0]);
      assert.strictEqual(csv[3][9], '410');
    });
  } else {
    skipped++;
    console.log('  - LibreOffice not found: skipped opening the sheet in a spreadsheet app');
  }
  await test('a plain workbook (no template) is valid and right-to-left', async () => {
    const buf = await X.buildWorkbook([{ name: 'Orders', rows: [['رقم الأوردر', 'المبلغ'], [1023, 760]], rtl: true }]);
    const back = await X.readTemplate(buf);
    assert.deepStrictEqual(back.columns.map((c) => c.header), ['رقم الأوردر', 'المبلغ']);
    const z = await JSZip.loadAsync(buf);
    assert.ok((await z.file('xl/worksheets/sheet1.xml').async('string')).includes('rightToLeft="1"'));
  });
  await test('not an Excel file → clear error', async () => {
    await assert.rejects(() => X.readTemplate(Buffer.from('hello')), /Excel/);
  });

  console.log('\nBosta adapter (mocked fetch)');
  const bostaFetch = (handler) => {
    const calls = [];
    const fetchImpl = async (url, opts) => {
      calls.push({ url, method: opts.method, headers: opts.headers, body: opts.body ? JSON.parse(opts.body) : null });
      const [status, json] = handler(url, calls.length);
      return { ok: status < 300, status, json: async () => json };
    };
    return { calls, fetchImpl };
  };
  await test('areas: one call, "( city ) zone - district" labels with districtId and city', async () => {
    const { calls, fetchImpl } = bostaFetch(() => [200, { success: true, data: [
      { cityId: 'c1', cityName: 'Cairo', cityOtherName: 'القاهرة', dropOffAvailability: true, districts: [
        { districtId: 'd1', districtName: '7th District', districtOtherName: 'الحي السابع', zoneName: 'Nasr City', zoneOtherName: 'مدينة نصر', dropOffAvailability: true },
        { districtId: 'd2', districtName: 'Maadi', districtOtherName: 'المعادي', zoneName: 'Maadi', zoneOtherName: 'المعادي' },
        { districtId: 'd3', districtName: 'Closed', districtOtherName: 'مقفولة', zoneOtherName: 'x', dropOffAvailability: false },
      ] },
      { cityId: 'c2', cityName: 'Nowhere', cityOtherName: 'لا', dropOffAvailability: false, districts: [{ districtId: 'd9' }] },
    ] }]);
    const list = await bosta.areas({ apiKey: 'KEY' }, { fetchImpl });
    assert.strictEqual(calls[0].url, 'https://app.bosta.co/api/v2/cities/getAllDistricts?countryId=60e4482c7cb7d4bc4849c4d5');
    assert.strictEqual(calls[0].headers.Authorization, 'KEY');
    assert.deepStrictEqual(list, [
      { label: ' ( القاهرة ) مدينة نصر - الحي السابع', data: { districtId: 'd1', city: 'Cairo' } },
      { label: ' ( القاهرة ) المعادي', data: { districtId: 'd2', city: 'Cairo' } },
    ]);
    // the labels work with the area matcher
    assert.strictEqual(A.guessArea(A.parseAreas(list.map((a) => a.label)), { provinceCode: 'C', city: 'Maadi' }).area, ' ( القاهرة ) المعادي');
  });
  await test('create: POST /deliveries?apiVersion=1 with type 10, COD, district and receiver', async () => {
    const { calls, fetchImpl } = bostaFetch(() => [201, { success: true, data: { _id: 'X1', trackingNumber: 7465839201 } }]);
    const r = await bosta.createShipment({ apiKey: 'KEY', allowOpen: true }, {
      reference: '1023', receiverName: 'منى أحمد علي', phone: '01001234567', firstLine: 'شارع عباس العقاد 5', secondLine: 'مدينة نصر',
      area: { districtId: 'd1', city: 'Cairo' }, cod: 560, itemsCount: 2, description: 'تيشيرت × 2', notes: 'اتصل قبلها',
    }, { fetchImpl });
    assert.deepStrictEqual(r, { trackingNumber: '7465839201', id: 'X1' });
    assert.strictEqual(calls[0].method, 'POST');
    assert.strictEqual(calls[0].url, 'https://app.bosta.co/api/v2/deliveries?apiVersion=1');
    assert.deepStrictEqual(calls[0].body, {
      type: 10, cod: 560,
      specs: { packageDetails: { itemsCount: 2, description: 'تيشيرت × 2' } },
      dropOffAddress: { city: 'Cairo', districtId: 'd1', firstLine: 'شارع عباس العقاد 5', secondLine: 'مدينة نصر' },
      receiver: { firstName: 'منى', lastName: 'أحمد علي', phone: '01001234567' },
      businessReference: '1023', notes: 'اتصل قبلها', allowToOpenPackage: true,
    });
  });
  await test('create: checks before calling (district, COD limit, short address)', async () => {
    const { calls, fetchImpl } = bostaFetch(() => [500, {}]);
    const base = { reference: '1', receiverName: 'a', phone: '0100', firstLine: 'شارع طويل كفاية', area: { districtId: 'd', city: 'Cairo' }, cod: 10 };
    await assert.rejects(() => bosta.createShipment({ apiKey: 'K' }, { ...base, area: undefined }, { fetchImpl }), /منطقة/);
    await assert.rejects(() => bosta.createShipment({ apiKey: 'K' }, { ...base, cod: 30001 }, { fetchImpl }), /30000/);
    await assert.rejects(() => bosta.createShipment({ apiKey: 'K' }, { ...base, firstLine: '5', secondLine: '' }, { fetchImpl }), /قصير/);
    assert.strictEqual(calls.length, 0);
  });
  await test('errors: bad key, Bosta message, no answer (may already exist)', async () => {
    const shipment = { reference: '1', receiverName: 'a', phone: '0100', firstLine: 'شارع طويل كفاية', area: { districtId: 'd', city: 'Cairo' }, cod: 10 };
    let f = bostaFetch(() => [401, { success: false, errorCode: 1007, message: 'User is not authorized!' }]);
    await assert.rejects(() => bosta.test({ apiKey: 'K' }, { fetchImpl: f.fetchImpl }), /API key/);
    f = bostaFetch(() => [400, { success: false, errorCode: 777, message: 'District is required' }]);
    await assert.rejects(() => bosta.createShipment({ apiKey: 'K' }, shipment, { fetchImpl: f.fetchImpl }), /بوسطة: District is required/);
    const down = async () => { throw new Error('ECONNRESET'); };
    await assert.rejects(() => bosta.createShipment({ apiKey: 'K' }, shipment, { fetchImpl: down }), /راجع لوحة بوسطة/);
    await assert.rejects(() => bosta.test({ apiKey: '' }), /API key/);
  });

  console.log('\nLanguage');
  const I = require('../src/shared/i18n');
  const EN = require('../src/shared/strings-en');
  I.setDictionary(EN, EN.HTML);
  const codeKeys = () => {
    const keys = new Set();
    for (const f of ['main.js', 'renderer/app.js', 'src/main/shopify.js', 'src/main/settings.js', 'src/main/xlsxTemplate.js', 'src/main/couriers/bosta.js', 'src/main/couriers/index.js']) {
      const src = fs.readFileSync(path.join(ROOT, f), 'utf8');
      for (const m of src.matchAll(/\bt\(\s*'((?:[^'\\]|\\.)*)'/g)) keys.add(m[1]);
      for (const m of src.matchAll(/\bt\([^'()]*\? '([^']*)' : '([^']*)'/g)) { keys.add(m[1]); keys.add(m[2]); }
    }
    return [...keys].filter((k) => /[؀-ۿ]/.test(k));
  };
  await test('every t() string has an English entry', () => {
    const norm = new Set(Object.keys(EN).map(I.norm));
    const missing = codeKeys().filter((k) => !norm.has(I.norm(k)));
    assert.deepStrictEqual(missing, []);
  });
  await test('English entries keep the same {placeholders}', () => {
    const ph = (s) => [...String(s).matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort().join(',');
    const bad = Object.entries(EN).filter(([k, v]) => typeof v === 'string' && ph(k) !== ph(v)).map(([k]) => k);
    assert.deepStrictEqual(bad, []);
  });
  await test('t(): Arabic by default, English when switched, placeholders filled in both', () => {
    I.setLang('ar');
    assert.strictEqual(I.t('اتعمل الأوردر {name} ✓', { name: '#1' }), 'اتعمل الأوردر #1 ✓');
    I.setLang('en');
    assert.strictEqual(I.t('اتعمل الأوردر {name} ✓', { name: '#1' }), 'Order #1 created ✓');
    assert.strictEqual(I.t('نص مش مترجم'), 'نص مش مترجم', 'unknown text falls back to Arabic');
    assert.strictEqual(I.t('  الأوردرات \n'), 'Orders', 'whitespace does not matter');
  });
  await test('main-process errors come out in the chosen language', async () => {
    I.setLang('en');
    await assert.rejects(() => bosta.test({ apiKey: '' }), /Add your Bosta API key in Settings/);
    await assert.rejects(() => X.readTemplate(Buffer.from('x')), /not a valid Excel/);
    I.setLang('ar');
    await assert.rejects(() => bosta.test({ apiKey: '' }), /API key بتاع بوسطة/);
  });
  await test('customer-facing text stays Arabic in English mode', () => {
    I.setLang('en');
    assert.ok(O.whatsappMessage(o, { storeName: 'S' }).startsWith('أهلاً'));
    assert.ok(O.labelsDocument([o], { storeName: 'S' }, 'x').includes('بوليصة شحن'));
    I.setLang('ar');
  });

  await test('no store-specific data in the code', () => {
    const files = ['main.js', 'preload.js', 'renderer/app.js', 'renderer/index.html', 'src/main/settings.js', 'src/shared/orders.js'];
    const src = files.map((f) => fs.readFileSync(path.join(ROOT, f), 'utf8')).join('\n');
    assert.ok(!/\b01[0125]\d{8}\b/.test(src.replace(/01xxxxxxxxx|01000000000/g, '')), 'no real phone numbers');
    assert.ok(!/myshopify\.com'/.test(src.replace(/your-store\.myshopify\.com/g, '')), 'no store domain default');
  });

  console.log('\nOrder sync');
  const { OrderSync } = require('../src/main/sync');
  const tmp = fs.mkdtempSync(path.join(require('os').tmpdir(), 'desk-sync-'));
  const mkOrder = (id, createdMinAgo, updatedMinAgo) => ({
    id: 'gid://shopify/Order/' + id, name: '#' + id,
    createdAt: new Date(Date.now() - createdMinAgo * 60000).toISOString(),
    updatedAt: new Date(Date.now() - updatedMinAgo * 60000).toISOString(),
    tags: [], items: [], total: 100,
  });
  await test('an order edited from this device does not push the sync past unseen orders', async () => {
    const queries = [];
    let serverOrders = [mkOrder(1, 60, 60)];
    const client = { ordersByQuery: async (q) => { queries.push(q); return serverOrders; }, order: async () => mkOrder(2, 1000, 0) };
    const sync = new OrderSync(client, tmp, () => 'x.myshopify.com');
    await sync.pollOnce();
    const before = sync.lastSync;
    await sync.refresh('gid://shopify/Order/2'); // e.g. deposit recorded just now
    assert.strictEqual(sync.lastSync, before, 'refresh must not move lastSync');
    serverOrders = [];
    await sync.pollOnce();
    const since = /updated_at:>'([^']+)'/.exec(queries[queries.length - 1])[1];
    assert.ok(new Date(since) <= new Date(before), 'next poll still covers the time before the edit');
  });
  await test('notifies new orders, but not old orders that were only edited', async () => {
    const fresh = [];
    let serverOrders = [mkOrder(10, 120, 120)];
    const client = { ordersByQuery: async () => serverOrders, order: async () => null };
    const dir = fs.mkdtempSync(path.join(require('os').tmpdir(), 'desk-sync-'));
    const sync = new OrderSync(client, dir, () => 'x.myshopify.com');
    sync.on('new-orders', (list) => fresh.push(...list.map((o) => o.name)));
    await sync.pollOnce(); // first run: no notifications
    serverOrders = [mkOrder(11, 0, 0), mkOrder(12, 60 * 24 * 40, 0)]; // brand new + 40 days old just edited
    await sync.pollOnce();
    assert.deepStrictEqual(fresh, ['#11']);
  });
  await test('a cache file that cannot be written does not crash the app', async () => {
    const client = { ordersByQuery: async () => [mkOrder(20, 5, 5)], order: async () => null };
    const sync = new OrderSync(client, path.join(tmp, 'does', 'not', 'exist'), () => 'x.myshopify.com');
    const origError = console.error;
    console.error = () => {};
    try {
      await sync.pollOnce();
    } finally {
      console.error = origError;
    }
    assert.strictEqual(sync.orders.size, 1);
  });

  console.log('\nShopify client (mocked fetch)');
  const { ShopifyClient } = require('../src/main/shopify');
  const mockFetch = (handler) => {
    const calls = [];
    global.fetch = async (url, opts) => {
      const body = opts.body instanceof URLSearchParams ? Object.fromEntries(opts.body) : JSON.parse(opts.body);
      calls.push({ url, body, headers: opts.headers });
      const [status, json] = handler(url, body, calls.length);
      return { ok: status < 300, status, text: async () => JSON.stringify(json) };
    };
    return calls;
  };
  const cfg = { storeDomain: 'example-store', apiVersion: '2026-10', authMode: 'client', clientId: 'id', clientSecret: 'sec' };

  await test('client credentials token is fetched once, reused, and refreshed after a 401', async () => {
    let tokenN = 0;
    let fail401 = false;
    const calls = mockFetch((url) => {
      if (url.endsWith('/admin/oauth/access_token')) return [200, { access_token: 'tok' + ++tokenN, expires_in: 86399 }];
      if (fail401) { fail401 = false; return [401, { errors: 'expired' }]; }
      return [200, { data: { shop: { name: 'Example', currencyCode: 'EGP', myshopifyDomain: 'example-store.myshopify.com' } } }];
    });
    const c = new ShopifyClient(() => cfg);
    await c.shopInfo();
    await c.shopInfo();
    assert.strictEqual(tokenN, 1);
    assert.strictEqual(calls[0].url, 'https://example-store.myshopify.com/admin/oauth/access_token');
    assert.strictEqual(calls[0].body.grant_type, 'client_credentials');
    assert.ok(calls[1].url.endsWith('/admin/api/2026-10/graphql.json'));
    assert.strictEqual(calls[1].headers['X-Shopify-Access-Token'], 'tok1');
    fail401 = true;
    await c.shopInfo();
    assert.strictEqual(tokenN, 2);
    assert.strictEqual(calls[calls.length - 1].headers['X-Shopify-Access-Token'], 'tok2');
  });

  await test('message order: stops before draftOrderComplete when payment terms are missing', async () => {
    const ops = [];
    mockFetch((url, body) => {
      if (url.endsWith('access_token')) return [200, { access_token: 't', expires_in: 86399 }];
      const q = body.query;
      if (q.includes('paymentTermsTemplates')) { ops.push('templates'); return [200, { data: { paymentTermsTemplates: [{ id: 'gid://shopify/PaymentTermsTemplate/9', paymentTermsType: 'FULFILLMENT' }] } }]; }
      if (q.includes('draftOrderCreate')) {
        ops.push('create');
        assert.strictEqual(body.variables.input.paymentTerms.paymentTermsTemplateId, 'gid://shopify/PaymentTermsTemplate/9');
        return [200, { data: { draftOrderCreate: { draftOrder: { id: 'gid://shopify/DraftOrder/1', name: '#D1', paymentTerms: null }, userErrors: [] } } }];
      }
      if (q.includes('draftOrderComplete')) { ops.push('complete'); return [200, { data: {} }]; }
      return [500, {}];
    });
    const c = new ShopifyClient(() => cfg);
    await assert.rejects(() => c.createMessageOrder({ lineItems: [] }), /ما اتحطتش/);
    assert.deepStrictEqual(ops, ['templates', 'create']);
  });

  await test('message order: completes when "Due on fulfillment" is set; userErrors stop it', async () => {
    const ops = [];
    let createErrors = [];
    mockFetch((url, body) => {
      if (url.endsWith('access_token')) return [200, { access_token: 't', expires_in: 86399 }];
      const q = body.query;
      if (q.includes('paymentTermsTemplates')) return [200, { data: { paymentTermsTemplates: [{ id: 'T9', paymentTermsType: 'FULFILLMENT' }] } }];
      if (q.includes('draftOrderCreate')) { ops.push('create'); return [200, { data: { draftOrderCreate: { draftOrder: createErrors.length ? null : { id: 'D1', name: '#D1', paymentTerms: { id: 'P', paymentTermsType: 'FULFILLMENT' } }, userErrors: createErrors } } }]; }
      if (q.includes('draftOrderComplete')) {
        ops.push('complete');
        assert.ok(!q.includes('paymentPending'), 'must not pass paymentPending');
        return [200, { data: { draftOrderComplete: { draftOrder: { id: 'D1', order: { id: 'gid://shopify/Order/9', name: '#1040', displayFinancialStatus: 'PENDING' } }, userErrors: [] } } }];
      }
      return [500, {}];
    });
    const c = new ShopifyClient(() => cfg);
    const r = await c.createMessageOrder({ lineItems: [] });
    assert.strictEqual(r.orderName, '#1040');
    assert.deepStrictEqual(ops, ['create', 'complete']);
    createErrors = [{ field: ['paymentTerms'], message: 'Access denied' }];
    await assert.rejects(() => c.createMessageOrder({ lineItems: [] }), /Access denied/);
    assert.deepStrictEqual(ops, ['create', 'complete', 'create']);
  });

  await test('message order: a store without "Due on fulfillment" gets a clear error', async () => {
    mockFetch((url) => (url.endsWith('access_token') ? [200, { access_token: 't', expires_in: 86399 }] : [200, { data: { paymentTermsTemplates: [{ id: 'T1', paymentTermsType: 'NET' }] } }]));
    const c = new ShopifyClient(() => cfg);
    await assert.rejects(() => c.createMessageOrder({ lineItems: [] }), /Due on fulfillment/);
  });

  await test('tags are only added (tagsAdd), never removed', () => {
    const src = fs.readFileSync(path.join(ROOT, 'src/main/shopify.js'), 'utf8') + fs.readFileSync(path.join(ROOT, 'main.js'), 'utf8');
    assert.ok(src.includes('tagsAdd('));
    assert.ok(!/tagsRemove|orderUpdate/.test(src), 'no tagsRemove / orderUpdate (which would overwrite tags)');
  });

  console.log(`\n${passed} passed, ${failed} failed${skipped ? ', ' + skipped + ' SKIPPED' : ''}. Sample files in ${OUT}\n`);
  process.exit(failed ? 1 : 0);
})();
