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
  ];
  const areas = q.get('areas') ? [' ( القاهرة ) مدينة نصر - الحي السابع', ' ( القاهرة ) المعادي', ' ( الجيزة ) فيصل', ' ( الجيزة ) الشيخ زايد', ' ( الإسكندرية ) سموحة'] : [];
  const ok = (data) => Promise.resolve({ ok: true, data });
  const noop = () => () => {};
  const settings = {
    storeDomain: 'example-store.myshopify.com', apiVersion: '2026-10', authMode: 'client', clientId: 'x', clientSecretSet: true,
    storeName: 'متجر تجريبي', storePhone: '01000000000', paymentInfo: 'إنستاباي example@instapay', depositPerPiece: Number(q.get('deposit') || 0),
    defaultShipping: 60, labelNotes: 'المعاينة قبل الدفع\nالاتصال بالعميل قبل الوصول', whatsappTemplate: '', sound: true,
    language: q.get('lang') || 'ar', theme: q.get('theme') || 'light', brandColor: q.get('brand') || '#2f5d7c', shippingRates: { 'القاهرة': 60, 'الجيزة': 65 },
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
  for (const k of ['testConnection', 'refreshOrders', 'markDeposit', 'markConfirmed', 'markShipped', 'setArea', 'openWhatsApp', 'printLabels',
    'exportCourierSheet', 'sendToCourier', 'createMessageOrder', 'pickLogo', 'clearLogo', 'pickCourierTemplate', 'saveCourierColumns',
    'clearCourierTemplate', 'testCourier', 'syncCourierAreas', 'setLoginItem'])
    window.desk[k] = () => Promise.resolve({ ok: false, error: 'mock' });
})();
