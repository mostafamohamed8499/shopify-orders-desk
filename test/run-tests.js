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

  await test('delivery states: only shipped, tracked, still-open orders are checked, oldest first', () => {
    const LC = require('../src/shared/lifecycle');
    const o = (n, tags, over = {}) => ({ id: String(n), name: '#' + n, tags, tracking: 'T' + n, createdAt: `2026-11-${10 + n}T00:00:00Z`, ...over });
    const list = [o(5, ['shipped']), o(1, ['shipped']), o(2, ['shipped', 'delivered']), o(3, ['shipped', 'returned']), o(4, ['deposit-200']), o(6, ['shipped'], { tracking: '' }), o(7, ['shipped'], { cancelledAt: 'x' })];
    assert.deepStrictEqual(LC.trackable(list).map((x) => x.name), ['#1', '#5']);
    assert.deepStrictEqual(LC.trackable(list, 1).map((x) => x.name), ['#1']);
  });
  await test('delivery states: suggests delivered / returned only from final or return-leg states', () => {
    const st = (code, type = 'Send') => bosta.suggestFromState({ state: { code }, type: { code: 10, value: type } });
    assert.strictEqual(st(45), 'delivered');
    assert.strictEqual(st(46), 'returned');
    assert.strictEqual(st(45, 'RTO'), 'returned', 'a return delivered back to the business');
    assert.strictEqual(st(41, 'RTO'), 'returned', 'on its way back');
    assert.strictEqual(st(48, 'RTO'), null, 'terminated: nothing to suggest');
    for (const code of [10, 21, 24, 30, 41, 47, 48, 49, 100, 101]) assert.strictEqual(st(code), null, String(code));
    assert.strictEqual(bosta.suggestFromState({}), null);
  });
  await test('delivery states: one read-only GET per tracking number; errors stay per shipment', async () => {
    const { calls, fetchImpl } = bostaFetch((url) => {
      if (url.endsWith('/111')) return [200, { success: true, data: { trackingNumber: '111', state: { code: 45, value: 'Delivered' }, maskedState: 'Delivered', type: { code: 10, value: 'Send' } } }];
      if (url.endsWith('/222')) return [200, { success: true, data: { trackingNumber: '222', state: { code: 46, value: 'Returned to business' }, type: { value: 'RTO' } } }];
      if (url.endsWith('/333')) return [200, { success: true, data: { trackingNumber: '333', state: { code: 30, value: 'In transit' }, type: { value: 'Send' } } }];
      return [404, { success: false, message: 'Delivery not found' }];
    });
    const r = await bosta.trackStates({ apiKey: 'KEY' }, ['111', '222', '333', '444'], { fetchImpl });
    assert.deepStrictEqual(calls.map((c) => [c.method, c.url.replace('https://app.bosta.co/api/v2', '')]), [['GET', '/deliveries/business/111'], ['GET', '/deliveries/business/222'], ['GET', '/deliveries/business/333'], ['GET', '/deliveries/business/444']]);
    assert.strictEqual(calls[0].headers.Authorization, 'KEY');
    assert.deepStrictEqual(r.map((x) => x.suggest || null), ['delivered', 'returned', null, null]);
    assert.strictEqual(r[0].value, 'Delivered');
    assert.match(r[3].error, /Delivery not found/);
    assert.deepStrictEqual(await bosta.trackStates({ apiKey: 'KEY' }, [], { fetchImpl }), []);
  });

  console.log('\nLanguage');
  const I = require('../src/shared/i18n');
  const EN = require('../src/shared/strings-en');
  I.setDictionary(EN, EN.HTML);
  const codeKeys = () => {
    const keys = new Set();
    for (const f of ['main.js', 'renderer/app.js', 'src/main/shopify.js', 'src/main/settings.js', 'src/main/xlsxTemplate.js', 'src/main/couriers/bosta.js', 'src/main/couriers/index.js', 'renderer/returns.js', 'src/main/xlsx.js']) {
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
  await test('every Arabic text in lifecycle.js and the new screens has an English entry', () => {
    const norm = new Set(Object.keys(EN).map(I.norm));
    // lifecycle.js without the statement column-name synonyms (they match file headers, they are not interface text)
    const life = fs.readFileSync(path.join(ROOT, 'src/shared/lifecycle.js'), 'utf8');
    const lifeUi = life.slice(0, life.indexOf('const headerNorm')) + life.slice(life.indexOf('function detectColumns'));
    const src = lifeUi + fs.readFileSync(path.join(ROOT, 'renderer/returns.js'), 'utf8');
    // every quoted Arabic literal (labels, reasons, statuses, report headers)
    const lits = [...src.matchAll(/'([^'\n]*[؀-ۿ][^'\n]*)'/g)].map((m) => m[1]).filter((k) => !/^\s*(ج\.م|جم|جنيه)/.test(k));
    const exempt = new Set(['egp|le|l\\.e|ج\\.م|جم|جنيه']);
    const missing = [...new Set(lits)].filter((k) => !exempt.has(k) && !norm.has(I.norm(k)) && !/[|\\]/.test(k));
    assert.deepStrictEqual(missing, []);
    // plain Arabic text in index.html (translated by translateTree)
    const html = fs.readFileSync(path.join(ROOT, 'renderer/index.html'), 'utf8');
    for (const id of ['view-returns', 'view-settle']) {
      const block = html.slice(html.indexOf(`id="${id}"`), html.indexOf('</section>', html.indexOf(`id="${id}"`)));
      const texts = [...block.matchAll(/>([^<>]*[؀-ۿ][^<>]*)</g)].map((m) => I.norm(m[1])).filter(Boolean);
      assert.deepStrictEqual(texts.filter((k) => !norm.has(k)), [], id);
    }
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

  console.log('\nAfter shipping: delivered / returned / received / settled');
  const LC = require('../src/shared/lifecycle');
  const { writeWorkbook, readFirstSheet } = require('../src/main/xlsx');
  const base = (over = {}) => ({ id: 'gid://shopify/Order/' + (over.n || 1), name: '#' + (over.n || 1), tags: [], items: [{ title: 'خمار', quantity: 1, price: 400 }], total: 470, phone: '01001234567', createdAt: '2026-11-01T10:00:00Z', ...over });

  await test('states move only forward and in order; cancelled orders are blocked', () => {
    const unshipped = base({ tags: ['deposit-200'] });
    const shipped = base({ tags: ['deposit-200', 'shipped'] });
    const delivered = base({ tags: ['shipped', 'delivered'] });
    const returned = base({ tags: ['shipped', 'returned'] });
    assert.strictEqual(LC.blockReason(unshipped, 'delivered'), 'لسه ما اتشحنش');
    assert.strictEqual(LC.blockReason(unshipped, 'returned'), 'لسه ما اتشحنش');
    assert.strictEqual(LC.blockReason(shipped, 'delivered'), null);
    assert.strictEqual(LC.blockReason(shipped, 'returned'), null);
    assert.strictEqual(LC.blockReason(shipped, 'returnReceived'), 'مش متعلّم إنه مرتجع');
    assert.strictEqual(LC.blockReason(shipped, 'settled'), 'مش متعلّم إنه اتسلّم');
    assert.strictEqual(LC.blockReason(delivered, 'returned'), 'متعلّم إنه اتسلّم');
    assert.strictEqual(LC.blockReason(delivered, 'delivered'), 'متعلّم إنه اتسلّم قبل كده');
    assert.strictEqual(LC.blockReason(delivered, 'settled'), null);
    assert.strictEqual(LC.blockReason(returned, 'delivered'), 'متعلّم إنه مرتجع');
    assert.strictEqual(LC.blockReason(returned, 'returnReceived'), null);
    assert.strictEqual(LC.blockReason(base({ tags: ['shipped', 'returned', 'return-received'] }), 'returnReceived'), 'المرتجع اتستلم قبل كده');
    assert.strictEqual(LC.blockReason(base({ tags: ['shipped', 'delivered', 'cod-settled'] }), 'settled'), 'اتحصّل قبل كده');
    for (const a of LC.ACTIONS) assert.strictEqual(LC.blockReason(base({ tags: ['shipped', 'returned', 'delivered'], cancelledAt: '2026-11-02' }), a), 'الأوردر ملغي');
  });
  await test('order status: returned / delivered come after shipped in the pipeline', () => {
    assert.strictEqual(O.orderStatus(base({ tags: ['deposit-200', 'shipped', 'delivered'] })), 'delivered');
    assert.strictEqual(O.orderStatus(base({ tags: ['deposit-200', 'shipped', 'returned', 'return-received'] })), 'returned');
    assert.strictEqual(O.orderStatus(base({ tags: ['shipped', 'returned'], cancelledAt: 'x' })), 'cancelled');
  });
  await test('each action writes its tag and metafields; returned needs a reason, settled a valid date', () => {
    const now = new Date('2026-12-04T09:00:00Z');
    assert.deepStrictEqual(LC.planAction('delivered', {}, now), { tags: ['delivered'], metafields: { delivered_at: '2026-12-04T09:00:00.000Z' } });
    assert.throws(() => LC.planAction('returned', {}), /اختار سبب المرتجع/);
    assert.throws(() => LC.planAction('returned', { reason: 'hacked' }), /اختار سبب المرتجع/);
    assert.deepStrictEqual(LC.planAction('returned', { reason: 'refused' }, now).metafields, { return_reason: 'refused', returned_at: '2026-12-04T09:00:00.000Z' });
    assert.deepStrictEqual(LC.planAction('returnReceived', {}, now).tags, ['return-received']);
    const st = LC.planAction('settled', { date: '2026-12-03', ref: ' TR-55 ' }, now);
    assert.deepStrictEqual(st, { tags: ['cod-settled'], metafields: { settled_at: '2026-12-03T00:00:00.000Z', settlement_ref: 'TR-55' } });
    assert.throws(() => LC.planAction('settled', { date: 'not a date' }), /تاريخ التحصيل غلط/);
    for (const k of ['delivered_at', 'returned_at', 'return_received_at', 'settled_at']) assert.strictEqual(LC.METAFIELD_TYPES[k], 'date_time');
    assert.strictEqual(LC.METAFIELD_TYPES.restocked, 'boolean');
  });
  await test('returns lists: on the way back vs received, newest first', () => {
    const a = base({ n: 1, tags: ['shipped', 'returned'], returnedAt: '2026-11-20T00:00:00Z' });
    const b = base({ n: 2, tags: ['shipped', 'returned'], returnedAt: '2026-11-25T00:00:00Z' });
    const c = base({ n: 3, tags: ['shipped', 'returned', 'return-received'], returnedAt: '2026-11-10T00:00:00Z', returnReceivedAt: '2026-11-15T00:00:00Z' });
    const d = base({ n: 4, tags: ['shipped', 'delivered'] });
    const l = LC.returnsLists([a, b, c, d]);
    assert.deepStrictEqual(l.inTransit.map((o) => o.name), ['#2', '#1']);
    assert.deepStrictEqual(l.received.map((o) => o.name), ['#3']);
    assert.strictEqual(LC.daysSince('2026-11-20T00:00:00Z', new Date('2026-11-28T12:00:00Z').getTime()), 8);
  });
  await test('repeat refuser: a refused/unreachable return on the same phone warns open orders, any phone format', () => {
    const old = base({ n: 10, phone: '+201001234567', tags: ['shipped', 'returned'], returnReason: 'refused', createdAt: '2026-10-01T00:00:00Z' });
    const exch = base({ n: 11, phone: '01112223334', tags: ['shipped', 'returned'], returnReason: 'exchange', createdAt: '2026-10-01T00:00:00Z' });
    const idx = LC.refuserIndex([old, exch]);
    assert.deepStrictEqual(LC.warningFor(base({ n: 12, phone: '٠١٠٠١٢٣٤٥٦٧', createdAt: '2026-11-01T00:00:00Z' }), idx).map((r) => r.name), ['#10']);
    assert.deepStrictEqual(LC.warningFor(old, idx), [], 'not about itself');
    assert.deepStrictEqual(LC.warningFor(base({ n: 13, phone: '01112223334', createdAt: '2026-11-01T00:00:00Z' }), idx), [], 'exchange does not count');
    assert.deepStrictEqual(LC.warningFor(base({ n: 9, phone: '01001234567', tags: ['shipped', 'delivered'] }), idx), [], 'only orders still in progress');
    assert.deepStrictEqual(LC.warningFor(base({ n: 8, phone: '01001234567', createdAt: '2026-09-01T00:00:00Z', tags: ['shipped'] }), idx).map((r) => r.name), ['#10'], 'even if created before the refusal');
  });
  await test('return stats: rate, governorates (min 3 outcomes) and reasons in the window', () => {
    const now = new Date('2026-12-04T00:00:00Z').getTime();
    const mk = (n, gov, ret, reason, daysAgo) => base({ n, province: gov, tags: ['shipped', ret ? 'returned' : 'delivered'], returnReason: ret ? reason : '', [ret ? 'returnedAt' : 'deliveredAt']: new Date(now - daysAgo * 86400e3).toISOString() });
    const list = [mk(1, 'Cairo', true, 'refused', 3), mk(2, 'Cairo', false, '', 4), mk(3, 'Cairo', false, '', 5), mk(4, 'Cairo', true, 'unreachable', 6),
      mk(5, 'Giza', true, 'refused', 2), mk(6, 'Alexandria', false, '', 1), mk(7, 'Cairo', true, 'refused', 60)];
    const s30 = LC.returnStats(list, 30, now);
    assert.deepStrictEqual([s30.delivered, s30.returned, s30.rate], [3, 3, 50]);
    assert.deepStrictEqual(s30.byGov.map((g) => [g.gov, g.rate]), [['Cairo', 50]]);
    assert.deepStrictEqual(s30.reasons.map((r) => [r.key, r.count]), [['refused', 2], ['unreachable', 1]]);
    assert.strictEqual(LC.returnStats(list, 90, now).returned, 4);
    const mixed = [mk(20, 'Cairo', true, 'refused', 1), { ...mk(21, '', false, '', 1), courierArea: ' ( القاهرة ) مدينة نصر' }, { ...mk(22, 'C', false, '', 1), provinceCode: 'C' }];
    assert.deepStrictEqual(LC.returnStats(mixed, 30, now).byGov.map((g) => [g.gov, g.total]), [['القاهرة', 3]], 'Cairo / القاهرة / C are one governorate');
  });
  await test('settlement: delivered and not settled, total owed = amount to collect, oldest first', () => {
    const a = base({ n: 1, tags: ['shipped', 'delivered', 'deposit-200'], deliveredAt: '2026-11-20T00:00:00Z' });
    const b = base({ n: 2, tags: ['shipped', 'delivered'], deliveredAt: '2026-11-10T00:00:00Z', total: 300 });
    const c = base({ n: 3, tags: ['shipped', 'delivered', 'cod-settled'] });
    const g = LC.settlementSummary([a, b, c, base({ n: 4, tags: ['shipped'] })], 'بلاك هورس');
    assert.strictEqual(g.length, 1);
    assert.deepStrictEqual(g[0].orders.map((o) => o.name), ['#2', '#1']);
    assert.strictEqual(g[0].total, 570); // 300 + (470 − 200)
    assert.strictEqual(g[0].oldest, '2026-11-10T00:00:00Z');
    assert.deepStrictEqual(LC.settlementSummary([c], 'x'), []);
  });
  await test('courier statement: Arabic headers, Arabic digits, amounts with currency, blank/total lines', () => {
    const csv = '﻿كود التاجر;موبايل المستلم;المبلغ المحصل;رسوم الشحن\n1001;01001234567;٢٧٠ ج.م;65\n;;1,500.50;\n;01112223334;300;65\n1003;;abc;0\n';
    const table = LC.parseCsv(csv);
    assert.deepStrictEqual(table[0], ['كود التاجر', 'موبايل المستلم', 'المبلغ المحصل', 'رسوم الشحن']);
    const p = LC.parseStatement(table);
    assert.deepStrictEqual(p.missing, []);
    assert.deepStrictEqual(p.rows.map((r) => [r.order, r.phone, r.collected, r.shippingFee]), [['1001', '01001234567', 270, 65], ['', '01112223334', 300, 65]]);
    assert.deepStrictEqual(p.errors.map((e) => [e.line, e.field]), [[5, 'collected']]);
    assert.deepStrictEqual(LC.parseStatement([['الاسم', 'العنوان']]).missing, ['order', 'collected']);
    assert.strictEqual(LC.parseAmount('EGP 45'), 45);
    assert.strictEqual(LC.parseAmount('x'), null);
  });
  await test('statement matching: by number, by phone, amount differences, already settled, not shipped, unknown', () => {
    const orders = [
      base({ n: 1001, tags: ['shipped', 'deposit-200'], total: 470 }),              // expects 270, not yet delivered
      base({ n: 1002, tags: ['shipped', 'delivered'], total: 500, phone: '01112223334' }),
      base({ n: 1003, tags: ['shipped', 'delivered', 'cod-settled'], total: 300 }),
      base({ n: 1004, tags: ['deposit-200'], total: 470 }),
    ];
    const rows = [
      { line: 2, order: '1001', phone: '', collected: 270 },
      { line: 3, order: '', phone: '01112223334', collected: 450 },
      { line: 4, order: '1003', phone: '', collected: 300 },
      { line: 5, order: '1004', phone: '', collected: 270 },
      { line: 6, order: '9999', phone: '', collected: 100 },
      { line: 7, order: '1001', phone: '', collected: 270 },
    ];
    const m = LC.matchStatement(rows, orders);
    assert.deepStrictEqual(m.map((x) => x.status), ['matched', 'diff', 'settled', 'blocked', 'unmatched', 'unmatched']);
    assert.strictEqual(m[0].needsDelivered, true);
    assert.strictEqual(m[1].by, 'phone');
    assert.strictEqual(m[1].diff, -50);
    assert.strictEqual(m[3].why, 'لسه ما اتشحنش');
  });
  await test('returns / settlements reports: date range, columns, values', () => {
    const r = base({ n: 5, tags: ['shipped', 'returned', 'return-received', 'deposit-200'], returnReason: 'refused', returnedAt: '2026-11-20T10:00:00Z', returnReceivedAt: '2026-11-22T10:00:00Z', restocked: true, province: 'Cairo' });
    const s = base({ n: 6, tags: ['shipped', 'delivered', 'cod-settled'], deliveredAt: '2026-11-18T10:00:00Z', settledAt: '2026-11-25T00:00:00Z', settlementRef: 'TR-1' });
    const rr = LC.returnsReport([r, s], '2026-11-01', '2026-11-30');
    assert.strictEqual(rr.headers.length, rr.rows[0].length);
    assert.deepStrictEqual(rr.rows[0].slice(6), ['رفض الاستلام', '2026-11-20', '2026-11-22', 200, 1, 'نعم']);
    assert.strictEqual(LC.returnsReport([r], '2026-11-21', '2026-11-30').rows.length, 0);
    assert.deepStrictEqual(LC.settlementsReport([r, s], '2026-11-25', '2026-11-25').rows, [['#6', undefined, '01001234567', '2026-11-18', '2026-11-25', 'TR-1', 470, 0, 470]]);
  });
  await test('xlsx: a written workbook reads back the same (Arabic, numbers, empty cells)', async () => {
    const buf = await writeWorkbook([{ name: 'المرتجعات', headers: ['الأوردر', 'المبلغ', 'ملاحظة'], rows: [['#1', 470, ''], ['#2', 12.5, 'سطر "مهم" & <تمام>']], rtl: true }]);
    fs.writeFileSync(path.join(OUT, 'sample-report.xlsx'), buf);
    assert.deepStrictEqual(await readFirstSheet(buf), [['الأوردر', 'المبلغ', 'ملاحظة'], ['#1', '470', ''], ['#2', '12.5', 'سطر "مهم" & <تمام>']]);
    const other = await readFirstSheet(await X.buildWorkbook([{ name: 'Orders', rows: [['كود التاجر', 'المبلغ'], ['1001', 470]], rtl: true }]));
    assert.deepStrictEqual(other, [['كود التاجر', 'المبلغ'], ['1001', '470']], 'reads a sheet written by the courier-sheet writer too');
    const sofficeR = findSoffice();
    if (sofficeR) {
      // LibreOffice opens the report and sees the same cells (converted to CSV)
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'desk-rep-'));
      fs.writeFileSync(path.join(dir, 'r.xlsx'), buf);
      const profile = 'file://' + path.join(dir, 'profile');
      execFileSync(sofficeR, ['--headless', '--norestore', `-env:UserInstallation=${profile}`, '--convert-to', 'csv:Text - txt - csv (StarCalc):44,34,76', '--outdir', dir, path.join(dir, 'r.xlsx')], { timeout: 180000, stdio: 'pipe' });
      const csvOut = fs.readFileSync(path.join(dir, 'r.csv'), 'utf8').trim().split(/\r?\n/);
      assert.deepStrictEqual(csvOut, ['الأوردر,المبلغ,ملاحظة', '#1,470,', '#2,12.5,"سطر ""مهم"" & <تمام>"']);
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  console.log('\nShopify: lifecycle writes and restock');
  await test('a lifecycle step writes metafields first and the tag last (no tag if metafields fail)', async () => {
    const ops = [];
    let failMeta = false;
    mockFetch((url, body) => {
      if (url.endsWith('access_token')) return [200, { access_token: 't', expires_in: 86399 }];
      const q = body.query;
      if (q.includes('metafieldsSet')) { ops.push(['meta', body.variables.m.map((m) => `${m.namespace}.${m.key}:${m.type}=${m.value}`)]); return [200, { data: { metafieldsSet: { metafields: [], userErrors: failMeta ? [{ field: ['value'], message: 'bad' }] : [] } } }]; }
      if (q.includes('tagsAdd')) { ops.push(['tag', body.variables.tags]); return [200, { data: { tagsAdd: { node: { id: 'x' }, userErrors: [] } } }]; }
      return [500, {}];
    });
    const c = new ShopifyClient(() => cfg);
    await c.applyLifecycle('gid://shopify/Order/1', LC.planAction('returned', { reason: 'refused' }, new Date('2026-12-04T00:00:00Z')));
    assert.deepStrictEqual(ops, [['meta', ['orders_desk.return_reason:single_line_text_field=refused', 'orders_desk.returned_at:date_time=2026-12-04T00:00:00.000Z']], ['tag', ['returned']]]);
    failMeta = true;
    ops.length = 0;
    await assert.rejects(() => c.applyLifecycle('gid://shopify/Order/1', LC.planAction('delivered')), /bad/);
    assert.deepStrictEqual(ops.map((o) => o[0]), ['meta']);
  });
  await test('restock: tracked items only, primary location, same idempotency key on retry, then restocked=true', async () => {
    const sent = [];
    let restocked = null;
    mockFetch((url, body) => {
      if (url.endsWith('access_token')) return [200, { access_token: 't', expires_in: 86399 }];
      const q = body.query;
      if (q.includes('order(id')) return [200, { data: { order: { id: body.variables.id, name: '#7', restocked: restocked, lineItems: { nodes: [
        { currentQuantity: 2, variant: { inventoryItem: { id: 'gid://shopify/InventoryItem/1', tracked: true } } },
        { currentQuantity: 1, variant: { inventoryItem: { id: 'gid://shopify/InventoryItem/1', tracked: true } } },
        { currentQuantity: 1, variant: { inventoryItem: { id: 'gid://shopify/InventoryItem/2', tracked: false } } },
        { currentQuantity: 0, variant: { inventoryItem: { id: 'gid://shopify/InventoryItem/3', tracked: true } } },
      ] } } } }];
      if (q.includes('location {')) return [200, { data: { location: { id: 'gid://shopify/Location/9', name: 'Main' } } }];
      if (q.includes('inventoryAdjustQuantities')) {
        assert.ok(q.includes('@idempotent(key: $key)'));
        sent.push(body.variables);
        return [200, { data: { inventoryAdjustQuantities: { userErrors: [], inventoryAdjustmentGroup: { createdAt: 'x' } } } }];
      }
      if (q.includes('metafieldsSet')) { restocked = { value: 'true' }; return [200, { data: { metafieldsSet: { metafields: [], userErrors: [] } } }]; }
      return [500, {}];
    });
    const c = new ShopifyClient(() => cfg);
    const r1 = await c.restockOrder('gid://shopify/Order/7');
    assert.deepStrictEqual(r1, { pieces: 3, already: false });
    assert.deepStrictEqual(sent[0].input.changes, [{ inventoryItemId: 'gid://shopify/InventoryItem/1', locationId: 'gid://shopify/Location/9', delta: 3, changeFromQuantity: null }]);
    assert.strictEqual(sent[0].input.reason, 'restock');
    assert.deepStrictEqual(await c.restockOrder('gid://shopify/Order/7'), { pieces: 0, already: true }, 'second time: skipped');
    restocked = null; // e.g. the metafield write was lost: Shopify gets the same key again
    await c.restockOrder('gid://shopify/Order/7');
    assert.strictEqual(sent.length, 2);
    assert.strictEqual(sent[0].key, sent[1].key);
    assert.match(sent[0].key, /^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  });
  await test('older orders are looked up by number for the statement', async () => {
    const qs = [];
    mockFetch((url, body) => {
      if (url.endsWith('access_token')) return [200, { access_token: 't', expires_in: 86399 }];
      qs.push(body.variables.q);
      return [200, { data: { orders: { nodes: [], pageInfo: { hasNextPage: false } } } }];
    });
    await new ShopifyClient(() => cfg).ordersByNumbers(['#1001', '1002', '1001', 'abc']);
    assert.deepStrictEqual(qs, ['name:#1001 OR name:#1002']);
  });

  console.log(`\n${passed} passed, ${failed} failed${skipped ? ', ' + skipped + ' SKIPPED' : ''}. Sample files in ${OUT}\n`);
  process.exit(failed ? 1 : 0);
})();
