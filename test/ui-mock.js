/* Dev-only: fake window.desk bridge with sample data, used by test/out/ui-preview.html (never shipped).
   URL options: ?theme=dark  ?brand=%23aa3355  ?mode=api  ?areas=1  ?deposit=100  ?empty=1 */
(function () {
  const now = Date.now();
  const q = new URLSearchParams(location.search);
  const mk = (n, name, city, province, provinceCode, addr, tags, total, items, extra = {}) => ({
    id: 'gid://shopify/Order/' + n, name: '#' + n, createdAt: new Date(now - ((n * 3600e3) % 86400e3) * 3).toISOString(),
    updatedAt: new Date().toISOString(), cancelledAt: null, financialStatus: 'PENDING', tags, note: '', total,
    shipping: 60, customerName: name, phone: '+2010012345' + (n % 100), address1: addr, address2: '', city, province, provinceCode,
    items, courierArea: '', tracking: '', ...extra,
  });
  const tee = (q2, v = 'أسود / L') => ({ title: 'تيشيرت قطن', variantTitle: v, quantity: q2, price: 350 });
  const orders = q.get('empty') ? [] : [
    mk(1031, 'منى أحمد عبد الرحمن', 'مدينة نصر', 'Cairo', 'C', 'شارع عباس العقاد عمارة 5', [], 760, [tee(2)]),
    mk(1030, 'سارة محمود', 'فيصل', 'Giza', 'GZ', 'ش الملك فيصل', ['whatsapp-order'], 410, [tee(1, 'أبيض / M')]),
    mk(1029, 'آية حسن', 'المعادي', 'Cairo', 'C', 'المعادي شارع 9', ['confirmed'], 1110, [tee(2), { title: 'شنطة كانفاس', variantTitle: '', quantity: 1, price: 350 }]),
    mk(1028, 'نورا علي', 'الشيخ زايد', 'Giza', 'GZ', 'الحي 16', ['confirmed', 'courier-exported'], 410, [tee(1)], { tracking: '7465839201' }),
    mk(1027, 'هبة سمير', 'سموحة', 'Alexandria', 'ALX', 'ش فوزي معاذ', ['confirmed', 'shipped'], 410, [tee(1)]),
    mk(1026, 'رحاب عادل', 'المنصورة', 'Dakahlia', 'DK', 'ش الجمهورية', [], 410, [tee(1)], { cancelledAt: new Date().toISOString() }),
    // after shipping
    mk(1025, 'دينا فاروق', 'مدينة نصر', 'Cairo', 'C', 'مكرم عبيد', ['confirmed', 'courier-exported', 'courier-bosta', 'shipped'], 410, [tee(1)], { tracking: '7465839202' }),
    mk(1024, 'سهى نبيل', 'الهرم', 'Giza', 'GZ', 'ش الهرم', ['confirmed', 'courier-exported', 'courier-bosta', 'shipped'], 760, [tee(2)], { tracking: '7465839203' }),
    mk(1020, 'ياسمين خالد', 'المعادي', 'Cairo', 'C', 'شارع 9', ['confirmed', 'shipped', 'delivered'], 760, [tee(2)], { deliveredAt: new Date(now - 6 * 86400e3).toISOString() }),
    mk(1019, 'مريم فتحي', 'المنصورة', 'Dakahlia', 'DK', 'ش الجيش', ['confirmed', 'shipped', 'delivered'], 410, [tee(1)], { deliveredAt: new Date(now - 11 * 86400e3).toISOString() }),
    mk(1018, 'نهى سامي', 'الهرم', 'Giza', 'GZ', 'ش الهرم', ['confirmed', 'shipped', 'delivered', 'cod-settled'], 410, [tee(1)], { deliveredAt: new Date(now - 20 * 86400e3).toISOString(), settledAt: new Date(now - 12 * 86400e3).toISOString(), settlementRef: 'TR-1122' }),
    mk(1017, 'شيماء ربيع', 'طنطا', 'Gharbia', 'GH', 'ش البحر', ['confirmed', 'shipped', 'returned'], 410, [tee(1)], { returnReason: 'refused', returnedAt: new Date(now - 10 * 86400e3).toISOString(), phone: '+201001234530' }),
    mk(1016, 'إسراء محمد', 'الزقازيق', 'Sharqia', 'SHR', 'ش فاروق', ['confirmed', 'shipped', 'returned'], 760, [tee(2)], { returnReason: 'unreachable', returnedAt: new Date(now - 3 * 86400e3).toISOString() }),
    mk(1015, 'هدى عمر', 'سموحة', 'Alexandria', 'ALX', 'ش النصر', ['confirmed', 'shipped', 'returned', 'return-received'], 410, [tee(1)], { returnReason: 'exchange', returnedAt: new Date(now - 15 * 86400e3).toISOString(), returnReceivedAt: new Date(now - 9 * 86400e3).toISOString(), restocked: true }),
    mk(1014, 'رنا يوسف', 'مدينة نصر', 'Cairo', 'C', 'عباس العقاد', ['confirmed', 'shipped', 'delivered'], 410, [tee(1)], { deliveredAt: new Date(now - 2 * 86400e3).toISOString() }),
    mk(1013, 'سلمى عادل', 'مدينة نصر', 'Cairo', 'C', 'مكرم عبيد', ['confirmed', 'shipped', 'delivered'], 410, [tee(1)], { deliveredAt: new Date(now - 25 * 86400e3).toISOString() }),
    mk(1012, 'ندى حسن', 'مدينة نصر', 'Cairo', 'C', 'الطيران', ['confirmed', 'shipped', 'returned'], 410, [tee(1)], { returnReason: 'refused', returnedAt: new Date(now - 20 * 86400e3).toISOString() }),
  ];
  // the repeat-refuser case: #1030 shares a phone with #1017, which was refused
  if (orders.length) orders.find((o) => o.name === '#1030').phone = '01001234530';
  const areas = q.get('areas') ? [' ( القاهرة ) مدينة نصر - الحي السابع', ' ( القاهرة ) المعادي', ' ( الجيزة ) فيصل', ' ( الجيزة ) الشيخ زايد', ' ( الإسكندرية ) سموحة'] : [];
  const ok = (data) => Promise.resolve({ ok: true, data });
  const noop = () => () => {};
  const settings = {
    storeDomain: 'example-store.myshopify.com', apiVersion: '2026-10', authMode: 'client', clientId: 'x', clientSecretSet: true,
    storeName: 'متجر تجريبي', storePhone: '01000000000', paymentInfo: 'إنستاباي example@instapay', depositPerPiece: Number(q.get('deposit') || 0),
    defaultShipping: 60, labelNotes: 'المعاينة قبل الدفع\nالاتصال بالعميل قبل الوصول', whatsappTemplate: '', sound: true,
    language: q.get('lang') || 'ar', returnsChaseDays: 7, theme: q.get('theme') || 'light', brandColor: q.get('brand') || '#2f5d7c', shippingRates: { 'القاهرة': 60, 'الجيزة': 65 },
    courierName: q.get('mode') === 'api' ? 'بوسطة' : '', courierMode: q.get('mode') || 'manual', courierProvider: 'bosta', courierApiKeySet: q.get('mode') === 'api',
    courierAllowOpen: true, courierNotes: '', courierColumns: [], logoDataUrl: '',
    courier: { template: null, areasCount: areas.length, areasSource: areas.length ? (q.get('mode') === 'api' ? 'api' : 'template') : '', areasAt: now, providers: [{ id: 'bosta', name: 'Bosta', nameAr: 'بوسطة' }] },
  };
  window.desk = {
    reloadWindow: () => { location.reload(); return ok(true); },
    getSettings: () => ok(settings),
    saveSettings: (p) => { Object.assign(settings, p); return ok(settings); },
    listAreas: () => ok(areas),
    listOrders: () => ok(orders),
    courierTemplateColumns: () => ok([]),
    getLoginItem: () => ok({ supported: true, openAtLogin: false }),
    onOrdersUpdated: noop, onNewOrders: noop, onOpenOrder: noop,
    onSyncStatus: (cb) => setTimeout(() => cb({ ok: true, at: new Date().toISOString(), count: orders.length }), 50),
    listProducts: () => ok([{ id: 'p1', title: 'تيشيرت قطن', options: [{ name: 'اللون', values: ['أسود', 'أبيض'] }, { name: 'المقاس', values: ['M', 'L'] }],
      variants: [['أسود', 'M'], ['أسود', 'L'], ['أبيض', 'M'], ['أبيض', 'L']].map(([c, l], i) => ({ id: 'v' + i, title: c + ' / ' + l, price: 350, available: true, options: { 'اللون': c, 'المقاس': l } })) }]),
  };
  // after shipping: change the fake orders the way Shopify would, so the screens can be clicked through
  const TAG = { delivered: 'delivered', returned: 'returned', returnReceived: 'return-received', settled: 'cod-settled' };
  window.desk.applyLifecycle = (ids, action, payload = {}) => {
    const L = window.DeskLifecycle;
    const done = [];
    const skipped = [];
    for (const id of ids) {
      const o = orders.find((x) => x.id === id);
      const why = L.blockReason(o, action);
      if (why) { skipped.push({ name: o.name, reason: why }); continue; }
      o.tags = [...o.tags, TAG[action]];
      const at = new Date().toISOString();
      if (action === 'delivered') o.deliveredAt = at;
      if (action === 'returned') Object.assign(o, { returnReason: payload.reason, returnedAt: at });
      if (action === 'returnReceived') Object.assign(o, { returnReceivedAt: at, restocked: !!payload.restock });
      if (action === 'settled') Object.assign(o, { settledAt: new Date(payload.date).toISOString(), settlementRef: payload.ref });
      done.push(o.name);
    }
    setTimeout(() => window.upsertOrders(orders.filter((o) => ids.includes(o.id))), 0);
    return ok({ done, skipped, restockedPieces: payload.restock ? done.length : 0, restockErrors: [] });
  };
  window.desk.restockOrders = (ids) => ok({ pieces: ids.length, errors: [] });
  window.desk.ordersByNumbers = () => ok([]);
  window.desk.openStatement = () => ok({ fileName: 'Bosta statement Nov.xlsx', table: [
    ['Business Reference', 'Receiver Name', 'Receiver Phone', 'COD', 'Shipping Fees'],
    ['1020', 'ياسمين خالد', '', '760', '65'], ['1019', 'مريم فتحي', '', '350', '85'], ['1014', 'رنا يوسف', '', '410', '65'],
    ['1018', 'نهى سامي', '', '410', '65'], ['', 'سلمى', '01001234513', '410', '65'], ['9999', 'غير معروف', '', '300', '65'],
  ] });
  window.desk.settleFromStatement = (items, date, ref) => window.desk.applyLifecycle(items.map((i) => i.id), 'settled', { date, ref });
  window.desk.exportReport = () => ok({ file: '~/Downloads/Returns.xlsx', count: 3 });
  window.desk.trackCourierStates = () => ok({ checked: 3, errors: [], suggestions: [
    { id: 'gid://shopify/Order/1025', name: '#1025', tracking: '7465839202', suggest: 'delivered', state: 'Delivered', customerName: 'دينا فاروق' },
    { id: 'gid://shopify/Order/1024', name: '#1024', tracking: '7465839203', suggest: 'returned', state: 'Returned to business', customerName: 'سهى نبيل' },
  ] });
  for (const k of ['testConnection', 'refreshOrders', 'markDeposit', 'markConfirmed', 'markShipped', 'setArea', 'openWhatsApp', 'printLabels',
    'exportCourierSheet', 'sendToCourier', 'createMessageOrder', 'pickLogo', 'clearLogo', 'pickCourierTemplate', 'saveCourierColumns',
    'clearCourierTemplate', 'testCourier', 'syncCourierAreas', 'setLoginItem'])
    window.desk[k] = () => Promise.resolve({ ok: false, error: 'mock' });
})();
