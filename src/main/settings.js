/* Settings persisted in userData/settings.json; secrets encrypted with Electron safeStorage. */
'use strict';
const fs = require('fs');
const path = require('path');
const { app, safeStorage } = require('electron');

const { toLatinDigits, DEFAULT_WHATSAPP_TEMPLATE } = require('../shared/orders');
const { t } = require('../shared/i18n');

const SECRET_KEYS = ['clientSecret', 'adminToken', 'courierApiKey'];
const THEMES = ['system', 'light', 'dark'];
const LANGUAGES = ['ar', 'en'];
const COURIER_MODES = ['manual', 'api'];
const COURIER_FIELDS = [
  '', 'fixed', 'orderNumber', 'storeName', 'customerName', 'phone', 'address', 'city', 'province',
  'area', 'cod', 'total', 'itemsCount', 'content', 'notes',
];

const DEFAULTS = {
  // Shopify
  storeDomain: '',
  apiVersion: '2026-10',
  authMode: 'client', // 'client' = client credentials grant, 'token' = shpat_ token
  clientId: '',
  clientSecret: '',
  adminToken: '',
  // Store
  storeName: '',
  storePhone: '', // printed on the label as the sender
  paymentInfo: '', // how customers pay the deposit, e.g. "InstaPay 01xxxxxxxxx"
  depositPerPiece: 0, // 0 = no deposit step
  defaultShipping: 0,
  labelNotes: '', // courier instructions on the label, one per line
  whatsappTemplate: DEFAULT_WHATSAPP_TEMPLATE,
  sound: true,
  // Look
  theme: 'system', // 'system' | 'light' | 'dark'
  language: 'ar', // interface language: 'ar' | 'en'
  brandColor: '#2f5d7c',
  // Shipping prices: governorate → price, or "( governorate ) area" → price
  shippingRates: {},
  // Courier
  courierName: '',
  returnsChaseDays: 7, // returns on the way back longer than this are shown in red
  courierMode: 'manual', // 'manual' = Excel sheet, 'api' = send through the courier's API
  courierProvider: 'bosta',
  courierApiKey: '',
  courierAllowOpen: true, // customer may open the package before paying (API couriers that support it)
  courierNotes: '', // default note on every courier row
  courierColumns: [], // manual mode: [{ col, header, field, fixed }]
  courierTemplateName: '', // file name of the uploaded template, for display
};

/** Keep only governorate → non-negative number; blank removes the price. */
function cleanRates(v) {
  const out = {};
  if (!v || typeof v !== 'object') return out;
  for (const [gov, price] of Object.entries(v)) {
    const key = String(gov).trim();
    if (!key || key.length > 120) continue;
    if (price === '' || price == null) continue;
    const n = Number(toLatinDigits(price));
    if (Number.isFinite(n) && n >= 0) out[key] = Math.round(n * 100) / 100;
  }
  return out;
}

/** Column mapping for the courier's Excel template. */
function cleanColumns(v) {
  if (!Array.isArray(v)) return [];
  return v
    .filter((c) => c && /^[A-Z]{1,3}$/.test(String(c.col)))
    .slice(0, 60)
    .map((c) => ({
      col: String(c.col),
      header: String(c.header || '').slice(0, 120),
      field: COURIER_FIELDS.includes(c.field) ? c.field : '',
      fixed: String(c.fixed == null ? '' : c.fixed).slice(0, 300),
    }));
}

const file = () => path.join(app.getPath('userData'), 'settings.json');
let cache = null;

function encrypt(value) {
  if (!value) return '';
  if (!safeStorage.isEncryptionAvailable()) throw new Error(t('التشفير (safeStorage) مش متاح على الجهاز ده'));
  return 'enc:' + safeStorage.encryptString(value).toString('base64');
}

function decrypt(value) {
  if (!value) return '';
  if (!String(value).startsWith('enc:')) return '';
  try {
    return safeStorage.decryptString(Buffer.from(value.slice(4), 'base64'));
  } catch {
    return '';
  }
}

function load() {
  if (cache) return cache;
  let raw = {};
  try {
    raw = JSON.parse(fs.readFileSync(file(), 'utf8'));
  } catch {
    raw = {};
  }
  const s = { ...DEFAULTS, ...raw };
  s.shippingRates = cleanRates(raw.shippingRates);
  s.courierColumns = cleanColumns(raw.courierColumns);
  for (const k of SECRET_KEYS) s[k] = decrypt(raw[k]);
  cache = s;
  return s;
}

function save(partial) {
  const current = load();
  const next = { ...current };
  for (const [k, v] of Object.entries(partial || {})) {
    if (!(k in DEFAULTS)) continue;
    // Empty secret field from the UI means "keep the saved one".
    if (SECRET_KEYS.includes(k) && (v === '' || v == null)) continue;
    if (k === 'shippingRates') { next[k] = cleanRates(v); continue; }
    if (k === 'courierColumns') { next[k] = cleanColumns(v); continue; }
    if (k === 'theme') { if (THEMES.includes(v)) next.theme = v; continue; }
    if (k === 'language') { if (LANGUAGES.includes(v)) next.language = v; continue; }
    if (k === 'courierMode') { if (COURIER_MODES.includes(v)) next.courierMode = v; continue; }
    if (k === 'brandColor') { if (/^#[0-9a-f]{6}$/i.test(String(v))) next.brandColor = String(v).toLowerCase(); continue; }
    if (k === 'whatsappTemplate' || k === 'labelNotes') { next[k] = String(v == null ? '' : v).slice(0, 4000); continue; }
    next[k] = typeof DEFAULTS[k] === 'number' ? Number(toLatinDigits(v)) || 0 : typeof DEFAULTS[k] === 'boolean' ? !!v : toLatinDigits(String(v).trim());
  }
  const onDisk = { ...next };
  for (const k of SECRET_KEYS) onDisk[k] = encrypt(next[k]);
  fs.mkdirSync(path.dirname(file()), { recursive: true });
  fs.writeFileSync(file(), JSON.stringify(onDisk, null, 2), { mode: 0o600 });
  cache = next;
  return next;
}

/** What the renderer may see: secrets are never sent, only whether they are set. */
function publicView(extra = {}) {
  const s = load();
  const out = { ...s, ...extra };
  for (const k of SECRET_KEYS) {
    out[k] = '';
    out[k + 'Set'] = !!s[k];
  }
  return out;
}

const isConfigured = () => {
  const s = load();
  return !!s.storeDomain && (s.authMode === 'token' ? !!s.adminToken : !!(s.clientId && s.clientSecret));
};

module.exports = { load, save, publicView, isConfigured, cleanColumns, DEFAULTS, THEMES, COURIER_FIELDS };
