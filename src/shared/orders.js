/* Order helpers shared by main, renderer and tests: status, money, WhatsApp text, labels. */
(function (root) {
  'use strict';

  // Labels when the store takes a deposit before shipping, and when it doesn't (deposit per piece = 0).
  const STATUS = {
    awaiting: 'بانتظار العربون',
    deposit: 'تم دفع العربون',
    shipped: 'تم الشحن',
    delivered: 'اتسلّم',
    returned: 'مرتجع',
    cancelled: 'ملغي',
  };
  const STATUS_NO_DEPOSIT = {
    awaiting: 'جديد',
    deposit: 'مؤكد',
    shipped: 'تم الشحن',
    delivered: 'اتسلّم',
    returned: 'مرتجع',
    cancelled: 'ملغي',
  };
  const statusLabels = (settings) => (num(settings && settings.depositPerPiece) > 0 ? STATUS : STATUS_NO_DEPOSIT);

  /** ٠١٢٣ (Arabic) and ۰۱۲۳ (Persian) → 0123; Arabic decimal comma → "." */
  function toLatinDigits(v) {
    return String(v == null ? '' : v)
      .replace(/[٠-٩]/g, (c) => String(c.charCodeAt(0) - 0x0660))
      .replace(/[۰-۹]/g, (c) => String(c.charCodeAt(0) - 0x06f0))
      .replace(/٫/g, '.')
      .replace(/٬/g, '');
  }

  const num = (v) => {
    const n = parseFloat(toLatinDigits(v));
    return Number.isFinite(n) ? n : 0;
  };
  const round2 = (n) => Math.round(n * 100) / 100;
  const hasTag = (o, t) => (o.tags || []).some((x) => x.toLowerCase() === t);

  /** deposit-<amount> tags; tags are only ever added, so if there are several the largest wins. */
  function depositAmount(o) {
    let max = 0;
    for (const t of o.tags || []) {
      const m = /^deposit-(\d+(?:\.\d+)?)$/i.exec(String(t).trim());
      if (m) max = Math.max(max, parseFloat(m[1]));
    }
    return max;
  }

  const isFullyPaid = (o) => o.financialStatus === 'PAID';

  function orderStatus(o) {
    if (o.cancelledAt) return 'cancelled';
    // after shipping: returned / delivered (see lifecycle.js; tags are only ever added)
    if (hasTag(o, 'returned')) return 'returned';
    if (hasTag(o, 'delivered')) return 'delivered';
    if (hasTag(o, 'shipped')) return 'shipped';
    if (depositAmount(o) > 0 || isFullyPaid(o) || hasTag(o, 'confirmed')) return 'deposit';
    return 'awaiting';
  }

  const pieceCount = (o) => (o.items || []).reduce((s, i) => s + num(i.quantity), 0);
  const expectedDeposit = (o, perPiece) => num(perPiece) * pieceCount(o);

  /** Amount the courier collects: total minus deposit (0 if the order was paid in full online). */
  function codAmount(o) {
    if (isFullyPaid(o)) return 0;
    return Math.max(0, round2(num(o.total) - depositAmount(o)));
  }

  /**
   * Deposit math used by the message-order form and the WhatsApp text.
   * required = perPiece × pieces; cod = what the courier collects now (total − paid);
   * codAfter = what it will collect once the rest of the deposit is paid.
   */
  function depositSummary(total, pieces, perPiece, paid) {
    const t = Math.max(0, num(total));
    const required = num(perPiece) * num(pieces);
    const p = Math.max(0, num(paid));
    const remaining = Math.max(0, round2(required - p));
    return {
      required,
      paid: p,
      remaining,
      cod: Math.max(0, round2(t - p)),
      codAfter: Math.max(0, round2(t - Math.max(p, required))),
    };
  }

  const itemLine = (i) => `${i.title}${i.variantTitle ? ' - ' + i.variantTitle : ''}`;
  const itemsSummary = (o) =>
    (o.items || []).map((i) => `${itemLine(i)}${num(i.quantity) > 1 ? ' × ' + i.quantity : ''}`).join(' + ');

  const orderNumber = (o) => String(o.name || '').replace(/^#/, '').trim();

  function fullAddress(o) {
    return [o.address1, o.address2].filter(Boolean).join('، ');
  }

  /** 01xxxxxxxxx (Egyptian local format, what couriers and the label expect). */
  function localPhone(phone) {
    let d = toLatinDigits(phone).replace(/\D/g, '');
    if (d.startsWith('0020')) d = d.slice(4);
    // +20 1xxxxxxxxx (12 digits) and +20 01xxxxxxxxx (13 digits: customer kept the leading 0)
    else if (d.startsWith('20') && (d.length === 12 || (d.length === 13 && d[2] === '0'))) d = d.slice(2);
    if (d.length === 10 && d.startsWith('1')) d = '0' + d;
    return d;
  }

  /** 201xxxxxxxxx for wa.me links. */
  function intlPhone(phone) {
    const l = localPhone(phone);
    if (/^01\d{9}$/.test(l)) return '2' + l;
    return l.replace(/^0+/, '');
  }

  const money = (n) => {
    const v = round2(num(n));
    return (Number.isInteger(v) ? String(v) : v.toFixed(2)) + ' جنيه';
  };

  // Placeholders: {name} {fullName} {store} {order} {items} {total} {shipping} {address} {phone}
  // {deposit} (the payment block, worked out from the deposit settings) {cod} {payment}
  const DEFAULT_WHATSAPP_TEMPLATE = [
    'أهلاً {name} 🌸',
    'شكراً لاختيارك {store} 🤍',
    'تم تسجيل طلبك رقم {order}',
    '',
    '🛍️ تفاصيل الطلب:',
    '{items}',
    '',
    '💰 الإجمالي: {total}',
    '📍 العنوان: {address}',
    '',
    '{deposit}',
  ].join('\n');

  /** The payment part of the message: deposit request / thanks, or just the amount due on delivery. */
  function depositBlock(o, settings) {
    const pieces = pieceCount(o);
    const perPiece = num(settings.depositPerPiece);
    const payLine = settings.paymentInfo ? `طريقة التحويل: ${settings.paymentInfo}` : '';
    if (perPiece <= 0) {
      const cod = codAmount(o);
      return cod > 0 ? `المطلوب عند الاستلام: ${money(cod)}` : '✅ الطلب مدفوع بالكامل.';
    }
    const d = depositSummary(o.total, pieces, perPiece, isFullyPaid(o) ? o.total : depositAmount(o));
    const per = `(${perPiece} × ${pieces} ${pieces === 1 ? 'قطعة' : 'قطع'})`;
    let lines;
    if (d.paid > 0 && d.remaining === 0) {
      lines = [`✅ استلمنا العربون ${money(d.paid)}، شكراً لك 🤍`, `الباقي ${money(d.cod)} يُدفع عند الاستلام.`];
    } else if (d.paid > 0) {
      lines = [
        `✅ استلمنا ${money(d.paid)} من العربون، والعربون المطلوب ${money(d.required)} ${per}`,
        `برجاء تحويل باقي العربون ${money(d.remaining)} خلال 24 ساعة`,
        payLine,
        'وبرجاء إرسال صورة التحويل هنا 📸',
        `الباقي ${money(d.codAfter)} يُدفع عند الاستلام.`,
      ];
    } else {
      lines = [
        `✅ لتأكيد الطلب برجاء تحويل العربون ${money(d.required)} ${per} خلال 24 ساعة`,
        payLine,
        'وبرجاء إرسال صورة التحويل هنا 📸',
        `الباقي ${money(d.codAfter)} يُدفع عند الاستلام.`,
      ];
    }
    return lines.filter(Boolean).join('\n');
  }

  function whatsappMessage(o, settings = {}) {
    const vars = {
      name: (o.customerName || '').trim().split(/\s+/)[0] || '',
      fullName: o.customerName || '',
      store: settings.storeName || '',
      order: o.name || '',
      items: (o.items || []).map((i) => `• ${itemLine(i)} × ${i.quantity}`).join('\n'),
      total: money(o.total),
      shipping: money(o.shipping),
      address: [fullAddress(o), o.city, o.province].filter(Boolean).join('، '),
      phone: localPhone(o.phone),
      deposit: depositBlock(o, settings),
      cod: money(codAmount(o)),
      payment: settings.paymentInfo || '',
    };
    const template = String(settings.whatsappTemplate || '').trim() ? settings.whatsappTemplate : DEFAULT_WHATSAPP_TEMPLATE;
    return String(template)
      .replace(/\{(\w+)\}/g, (m, k) => (Object.prototype.hasOwnProperty.call(vars, k) ? vars[k] : m))
      .replace(/\n{3,}/g, '\n\n')
      .trim();
  }

  function whatsappUrl(o, settings) {
    return `https://wa.me/${intlPhone(o.phone)}?text=${encodeURIComponent(whatsappMessage(o, settings))}`;
  }

  // ---- Code 39 (n = narrow, w = wide; bar, space, bar, ... 9 elements) ----
  const CODE39 = {
    0: 'nnnwwnwnn', 1: 'wnnwnnnnw', 2: 'nnwwnnnnw', 3: 'wnwwnnnnn', 4: 'nnnwwnnnw',
    5: 'wnnwwnnnn', 6: 'nnwwwnnnn', 7: 'nnnwnnwnw', 8: 'wnnwnnwnn', 9: 'nnwwnnwnn',
    A: 'wnnnnwnnw', B: 'nnwnnwnnw', C: 'wnwnnwnnn', D: 'nnnnwwnnw', E: 'wnnnwwnnn',
    F: 'nnwnwwnnn', G: 'nnnnnwwnw', H: 'wnnnnwwnn', I: 'nnwnnwwnn', J: 'nnnnwwwnn',
    K: 'wnnnnnnww', L: 'nnwnnnnww', M: 'wnwnnnnwn', N: 'nnnnwnnww', O: 'wnnnwnnwn',
    P: 'nnwnwnnwn', Q: 'nnnnnnwww', R: 'wnnnnnwwn', S: 'nnwnnnwwn', T: 'nnnnwnwwn',
    U: 'wwnnnnnnw', V: 'nwwnnnnnw', W: 'wwwnnnnnn', X: 'nwnnwnnnw', Y: 'wwnnwnnnn',
    Z: 'nwwnwnnnn', '-': 'nwnnnnwnw', '.': 'wwnnnnwnn', ' ': 'nwwnnnwnn', '$': 'nwnwnwnnn',
    '/': 'nwnwnnnwn', '+': 'nwnnnwnwn', '%': 'nnnwnwnwn', '*': 'nwnnwnwnn',
  };

  /** Returns module string ("1" = bar, "0" = space) for *TEXT*, wide = 3 modules. */
  function code39Modules(text) {
    const data = '*' + String(text).toUpperCase().replace(/[^0-9A-Z\-. $/+%]/g, '') + '*';
    let out = '';
    for (let c = 0; c < data.length; c++) {
      const p = CODE39[data[c]];
      for (let i = 0; i < 9; i++) out += (i % 2 === 0 ? '1' : '0').repeat(p[i] === 'w' ? 3 : 1);
      if (c < data.length - 1) out += '0'; // inter-character gap
    }
    return out;
  }

  /** Barcode as HTML (flex row of divs) — prints crisp because colors are forced exact. */
  function code39Html(text, { module = 2, height = 60 } = {}) {
    const mods = code39Modules(text);
    let html = '';
    let i = 0;
    while (i < mods.length) {
      let j = i;
      while (j < mods.length && mods[j] === mods[i]) j++;
      const w = (j - i) * module;
      html += `<div style="width:${w}px;height:${height}px;background:${mods[i] === '1' ? '#000' : '#fff'}"></div>`;
      i = j;
    }
    return `<div class="barcode" dir="ltr" style="display:flex;padding:0 ${module * 10}px;background:#fff">${html}</div>`;
  }

  const esc = (s) =>
    String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

  /** Courier instructions from Settings: one per line, or separated by " - ". */
  const labelNotes = (settings) =>
    String(settings.labelNotes || '').split(/\n| - /).map((s) => s.trim()).filter(Boolean).slice(0, 6);

  function labelPage(o, settings, dateStr) {
    const cod = o.codOverride != null ? num(o.codOverride) : codAmount(o);
    const notes = labelNotes(settings);
    return `
<section class="label">
  <header>
    ${settings.logoDataUrl
      ? `<div class="brand"><img class="brandlogo" src="${esc(settings.logoDataUrl)}" alt="${esc(settings.storeName || '')}"></div>`
      : `<div class="brand"><div class="ar">${esc(settings.storeName || '')}</div></div>`}
    <div class="title">بوليصة شحن</div>
    <div class="ordno"><div class="n">${esc(o.name)}</div>${code39Html(orderNumber(o))}<div class="bn" dir="ltr">${esc(orderNumber(o))}</div></div>
  </header>
  <div class="cols">
    <div class="box recipient">
      <h3>المستلم</h3>
      <div class="row"><b>الاسم:</b> ${esc(o.customerName)}</div>
      <div class="row"><b>الموبايل:</b> <span dir="ltr">${esc(localPhone(o.phone))}</span></div>
      <div class="row"><b>العنوان:</b> ${esc(fullAddress(o))}</div>
      <div class="row"><b>المدينة:</b> ${esc([o.city, o.province].filter(Boolean).join(' - '))}</div>
      <div class="cod"><span>المبلغ المطلوب تحصيله</span><strong>${esc(money(cod))}</strong></div>
    </div>
    <div class="box sender">
      <h3>الراسل</h3>
      <div class="row"><b>${esc(settings.storeName || '')}</b>${settings.storePhone ? ` · <span dir="ltr">${esc(settings.storePhone)}</span>` : ''}</div>
      <div class="row"><b>المحتوى:</b> ${esc(itemsSummary(o))}</div>
      <div class="row"><b>عدد القطع:</b> ${pieceCount(o)}</div>
      <div class="row"><b>التاريخ:</b> ${esc(dateStr)}</div>
      ${o.tracking ? `<div class="row"><b>رقم التتبع:</b> <span dir="ltr">${esc(o.tracking)}</span></div>` : ''}
    </div>
  </div>
  ${notes.length ? `<footer>
    <h3>تعليمات للمندوب</h3>
    <ul>${notes.map((n) => `<li>${esc(n)}</li>`).join('')}</ul>
  </footer>` : ''}
</section>`;
  }

  const LABEL_CSS = `
@page { size: A4 landscape; margin: 10mm; }
* { box-sizing: border-box; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
body { margin: 0; font-family: "Segoe UI", Tahoma, "Geeza Pro", Arial, sans-serif; color: #000; background: #eee; }
.toolbar { position: sticky; top: 0; background: #222; color: #fff; padding: 10px 16px; display: flex; gap: 12px; align-items: center; z-index: 5; }
.toolbar button { font-size: 16px; padding: 6px 18px; cursor: pointer; }
.label { width: 277mm; height: 190mm; margin: 10px auto; background: #fff; padding: 8mm; border: 2px solid #000; display: flex; flex-direction: column; gap: 6mm; page-break-after: always; break-after: page; overflow: hidden; }
.label:last-child { page-break-after: auto; break-after: auto; }
header { display: flex; align-items: center; justify-content: space-between; border-bottom: 3px solid #000; padding-bottom: 4mm; }
.brand .ar { font-size: 36px; font-weight: 800; line-height: 1.1; max-width: 90mm; overflow-wrap: anywhere; }
.brand .en { font-size: 16px; letter-spacing: 6px; font-weight: 700; }
.brandlogo { display: block; max-height: 30mm; max-width: 80mm; width: auto; height: auto; object-fit: contain; filter: grayscale(1) contrast(1.15); }
.title { font-size: 34px; font-weight: 800; }
.ordno { text-align: center; }
.ordno .n { font-size: 26px; font-weight: 800; margin-bottom: 2mm; }
.ordno .bn { font-family: monospace; font-size: 14px; letter-spacing: 4px; }
.cols { display: flex; gap: 6mm; flex: 1; }
.box { border: 2px solid #000; padding: 5mm; flex: 1; font-size: 19px; }
.box.recipient { flex: 1.5; }
.box h3, footer h3 { margin: 0 0 3mm; font-size: 20px; border-bottom: 1px solid #000; padding-bottom: 2mm; }
.row { margin: 2.5mm 0; line-height: 1.5; }
.cod { margin-top: 5mm; background: #000; color: #fff; padding: 4mm 6mm; display: flex; justify-content: space-between; align-items: center; font-size: 22px; }
.cod strong { font-size: 34px; }
footer { border: 2px dashed #000; padding: 3mm 5mm; }
footer ul { margin: 0; padding: 0; list-style: none; display: flex; flex-wrap: wrap; gap: 3mm 10mm; font-size: 20px; font-weight: 700; }
footer li::before { content: "◆ "; }
@media print { body { background: #fff; } .toolbar { display: none; } .label { margin: 0; border-width: 2px; } }`;

  function labelsDocument(orders, settings, dateStr) {
    return `<!doctype html><html lang="ar" dir="rtl"><head><meta charset="utf-8"><title>بوالص الشحن</title>
<style>${LABEL_CSS}</style></head><body>
<div class="toolbar"><button id="print">🖨️ طباعة</button><span>${orders.length} بوليصة — A4 بالعرض</span></div>
${orders.map((o) => labelPage(o, settings, dateStr)).join('\n')}
<script>document.getElementById('print').onclick = () => window.print();</script>
</body></html>`;
  }

  /**
   * Rows the courier export must not include as they are.
   * rows: [{ id, name, area, phone?, value }], orders: Map id → order,
   * areaSet: Set of the courier's exact area names, or null when the courier has no area list.
   * Returns [{ id, name, issues: [..] }] — empty when everything is fine.
   */
  function exportProblems(rows, orders, areaSet) {
    const out = [];
    for (const r of rows) {
      const o = orders.get(r.id) || {};
      const issues = [];
      if (areaSet && areaSet.size) {
        if (!r.area || !String(r.area).trim()) issues.push('المنطقة ناقصة');
        else if (!areaSet.has(r.area)) issues.push('المنطقة مش من قائمة شركة الشحن');
      }
      if (!localPhone(r.phone || o.phone)) issues.push('الموبايل ناقص');
      const v = Number(toLatinDigits(r.value));
      if (r.value === '' || r.value == null || !Number.isFinite(v) || v < 0) issues.push('قيمة الشحنة غلط');
      if (issues.length) out.push({ id: r.id, name: r.name || o.name || r.id, issues });
    }
    return out;
  }

  const api = {
    STATUS, STATUS_NO_DEPOSIT, statusLabels, DEFAULT_WHATSAPP_TEMPLATE, depositBlock, labelNotes, exportProblems, depositSummary, toLatinDigits, depositAmount, orderStatus, pieceCount, expectedDeposit, codAmount, itemsSummary, itemLine,
    orderNumber, fullAddress, localPhone, intlPhone, money, whatsappMessage, whatsappUrl,
    code39Modules, code39Html, labelsDocument, isFullyPaid, CODE39,
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.DeskOrders = api;
})(typeof window !== 'undefined' ? window : globalThis);
