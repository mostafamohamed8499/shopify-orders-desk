/*
 * Bosta (Egypt) — https://bosta.co
 * Endpoints and fields follow Bosta's API v2 docs (https://docs.bosta.co) and its official
 * WooCommerce plugin:
 *   auth          header  Authorization: <API key>   (no "Bearer")
 *   test          GET  /pickup-locations
 *   areas         GET  /cities/getAllDistricts?countryId=<Egypt>
 *   create        POST /deliveries?apiVersion=1   type 10 = Deliver; dropOffAddress needs city + districtId
 * Responses are { success, message, errorCode?, data }.
 */
'use strict';
const { t } = require('../../shared/i18n');

const BASE_URL = 'https://app.bosta.co/api/v2';
const EGYPT_COUNTRY_ID = '60e4482c7cb7d4bc4849c4d5';
const DELIVER = 10;
const MAX_COD = 30000;

async function call(apiKey, method, path, body, { timeoutMs = 30000, fetchImpl = fetch } = {}) {
  if (!apiKey) throw new Error(t('حط الـ API key بتاع بوسطة في الإعدادات'));
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  let res;
  try {
    res = await fetchImpl(BASE_URL + path, {
      method,
      headers: { Authorization: apiKey, 'Content-Type': 'application/json', Accept: 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
      signal: ctrl.signal,
    });
  } catch (e) {
    const err = new Error(t('بوسطة مش بترد ({reason})', { reason: e.name === 'AbortError' ? t('انتهى الوقت') : e.message }));
    err.noResponse = true;
    throw err;
  } finally {
    clearTimeout(timer);
  }
  let json = null;
  try { json = await res.json(); } catch { json = null; }
  if (res.status === 401 || (json && Number(json.errorCode) === 1007)) throw new Error(t('بوسطة رفضت الـ API key — اتأكد منه'));
  if (res.status === 403 || (json && Number(json.errorCode) === 1008)) throw new Error(t('الـ API key ده مالوش صلاحية للعملية دي في بوسطة (محتاج Read/Write)'));
  if (!res.ok || !json || json.success === false) {
    throw new Error(t('بوسطة: {msg}', { msg: (json && json.message) || 'HTTP ' + res.status }));
  }
  return json.data;
}

function splitName(full) {
  const parts = String(full || '').trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return { firstName: 'Customer' };
  return parts.length === 1 ? { firstName: parts[0] } : { firstName: parts[0], lastName: parts.slice(1).join(' ') };
}

module.exports = {
  id: 'bosta',
  name: 'Bosta',
  nameAr: 'بوسطة',
  needsArea: true, // every delivery needs a Bosta district

  async test({ apiKey }, opts) {
    const data = await call(apiKey, 'GET', '/pickup-locations', null, opts);
    const list = (data && data.list) || [];
    return { message: t('متصل ببوسطة ✓ — {n} عنوان استلام', { n: list.length }) };
  },

  /** Bosta's districts as "( city ) zone - district", each with what a delivery needs. */
  async areas({ apiKey }, opts) {
    const data = await call(apiKey, 'GET', `/cities/getAllDistricts?countryId=${EGYPT_COUNTRY_ID}`, null, opts);
    const out = [];
    for (const city of Array.isArray(data) ? data : []) {
      if (!city || !city.cityId || city.dropOffAvailability === false) continue;
      const cityAr = city.cityOtherName || city.cityName;
      for (const d of city.districts || []) {
        if (!d || !d.districtId || d.dropOffAvailability === false) continue;
        const zone = d.zoneOtherName || d.zoneName || '';
        const district = d.districtOtherName || d.districtName || '';
        const name = !zone || zone === district ? district : `${zone} - ${district}`;
        out.push({ label: ` ( ${cityAr} ) ${name}`, data: { districtId: d.districtId, city: city.cityName || cityAr } });
      }
    }
    return out;
  },

  /**
   * s: { reference, receiverName, phone, firstLine, secondLine, area: { districtId, city }, cod,
   *      itemsCount, description, notes }, cfg: { apiKey, allowOpen }
   * Never retried: if Bosta doesn't answer, the delivery may still exist on their side.
   */
  async createShipment(cfg, s, opts) {
    if (!s.area || !s.area.districtId) throw new Error(t('اختار منطقة بوسطة للأوردر'));
    if (!(s.cod >= 0) || s.cod > MAX_COD) throw new Error(t('بوسطة بتحصّل لحد {max} جنيه بس', { max: MAX_COD }));
    let firstLine = String(s.firstLine || '').trim();
    if (firstLine.length <= 5) firstLine = [firstLine, s.secondLine].filter(Boolean).join(' - ');
    if (firstLine.length <= 5) throw new Error(t('العنوان قصير — بوسطة محتاجة عنوان أطول من 5 حروف'));
    const body = {
      type: DELIVER,
      cod: Math.round(s.cod * 100) / 100,
      specs: { packageDetails: { itemsCount: Math.max(1, s.itemsCount || 1), description: String(s.description || '').slice(0, 250) } },
      dropOffAddress: {
        city: s.area.city,
        districtId: s.area.districtId,
        firstLine,
        ...(s.secondLine && firstLine !== s.secondLine ? { secondLine: s.secondLine } : {}),
      },
      receiver: { ...splitName(s.receiverName), phone: s.phone },
      businessReference: s.reference,
      ...(s.notes ? { notes: String(s.notes).slice(0, 500) } : {}),
      ...(cfg.allowOpen ? { allowToOpenPackage: true } : {}),
    };
    let data;
    try {
      data = await call(cfg.apiKey, 'POST', '/deliveries?apiVersion=1', body, { timeoutMs: 45000, ...opts });
    } catch (e) {
      if (e.noResponse) e.message += t(' — ممكن تكون الشحنة اتعملت؛ راجع لوحة بوسطة قبل ما تبعت الأوردر تاني');
      throw e;
    }
    if (!data || data.trackingNumber == null) throw new Error(t('بوسطة قبلت الشحنة بس مارجعتش رقم تتبع — راجع لوحة بوسطة'));
    return { trackingNumber: String(data.trackingNumber), id: data._id || '' };
  },
};
