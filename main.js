'use strict';
const { app, BrowserWindow, ipcMain, Notification, dialog, shell, Tray, Menu, nativeImage, clipboard, nativeTheme } = require('electron');
const fs = require('fs');
const path = require('path');

const IS_MAC = process.platform === 'darwin';
const IS_WIN = process.platform === 'win32';
const APP_ID = 'io.github.mostafamohamed8499.ordersdesk';
const APP_NAME = 'Orders Desk';

// Windows: notifications only show (and route clicks back) when the AppUserModelID matches the installer's.
if (IS_WIN) app.setAppUserModelId(APP_ID);

// One running copy only: a second launch just brings the existing window forward
// (otherwise two copies would both sync and both notify).
if (!app.requestSingleInstanceLock()) {
  app.quit();
  process.exit(0);
}

const settings = require('./src/main/settings');
const { ShopifyClient } = require('./src/main/shopify');
const { OrderSync } = require('./src/main/sync');
const X = require('./src/main/xlsxTemplate');
const couriers = require('./src/main/couriers');
const O = require('./src/shared/orders');
const A = require('./src/shared/areas');
const L = require('./src/shared/lifecycle');
const { readFirstSheet, writeWorkbook } = require('./src/main/xlsx');
const I = require('./src/shared/i18n');
const { t } = I;
I.setDictionary(require('./src/shared/strings-en'), require('./src/shared/strings-en').HTML);

const ASSETS = path.join(__dirname, 'assets');
const userFile = (name) => path.join(app.getPath('userData'), name);

let win = null;
let tray = null;
let client = null;
let sync = null;
let quitting = false; // true only when the user really quits (tray / Cmd+Q / installer)
let lastStatus = null;
const liveNotifications = new Set(); // keep references so click handlers aren't garbage-collected
// Windows toasts read the icon with the OS, which can't look inside app.asar → use the unpacked copy.
const ICON_PNG = path.join(ASSETS, 'icon.png').replace(`app.asar${path.sep}`, `app.asar.unpacked${path.sep}`);

function send(channel, payload) {
  if (win && !win.isDestroyed()) win.webContents.send(channel, payload);
}

// Light / dark / follow the system, from Settings. Also makes native menus and dialogs match.
function applyTheme() {
  const theme = settings.load().theme;
  nativeTheme.themeSource = settings.THEMES.includes(theme) ? theme : 'system';
  if (win && !win.isDestroyed()) win.setBackgroundColor(windowBackground());
}
const windowBackground = () => (nativeTheme.shouldUseDarkColors ? '#14171a' : '#f4f5f7');

function createWindow({ show = true } = {}) {
  win = new BrowserWindow({
    width: 1360,
    height: 860,
    minWidth: 1024,
    minHeight: 640,
    title: APP_NAME,
    show,
    autoHideMenuBar: !IS_MAC, // Windows: hide the default English File/Edit/View bar
    icon: IS_MAC ? undefined : path.join(ASSETS, IS_WIN ? 'icon.ico' : 'icon.png'),
    backgroundColor: windowBackground(),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      backgroundThrottling: false, // keep the 15 s sync + chime working while hidden
    },
  });
  win.loadFile(path.join(__dirname, 'renderer', 'index.html'));
  // Never let the app window navigate away or open arbitrary windows.
  win.webContents.on('will-navigate', (e) => e.preventDefault());
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  // Closing the window only hides it; the app keeps syncing in the background.
  win.on('close', (e) => {
    if (quitting) return;
    e.preventDefault();
    win.hide();
    if (IS_MAC && app.dock) app.dock.hide();
  });
}

/** Bring the window back (from tray, dock, notification or a second launch). */
function showWindow() {
  if (!win || win.isDestroyed()) createWindow();
  if (IS_MAC && app.dock) app.dock.show();
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
  if (IS_MAC) app.focus({ steal: true });
}

function quitApp() {
  quitting = true;
  app.quit();
}

// ---------------- tray / menu bar ----------------
function trayImage() {
  if (IS_MAC) {
    // Template image: macOS tints it for light/dark menu bars (uses @2x automatically).
    const img = nativeImage.createFromPath(path.join(ASSETS, 'trayTemplate.png'));
    img.setTemplateImage(true);
    return img;
  }
  return nativeImage.createFromPath(path.join(ASSETS, IS_WIN ? 'icon.ico' : 'tray.png'));
}

function syncLabel() {
  if (!settings.isConfigured()) return t('مش متصل — كمّل الإعدادات');
  if (!lastStatus) return t('جاري المزامنة…');
  const time = new Date(lastStatus.at).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
  return lastStatus.ok ? t('آخر مزامنة {time} · {count} أوردر', { time, count: lastStatus.count }) : t('خطأ في المزامنة ({time})', { time });
}

function updateTrayMenu() {
  if (!tray) return;
  tray.setToolTip(`${APP_NAME} — ${syncLabel()}`);
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: syncLabel(), enabled: false },
      { type: 'separator' },
      { label: t('فتح البرنامج'), click: showWindow },
      {
        label: t('مزامنة الآن'),
        enabled: settings.isConfigured(),
        click: async () => {
          if (sync) await sync.pollOnce();
        },
      },
      { type: 'separator' },
      { label: t('خروج من {app}', { app: APP_NAME }), click: quitApp },
    ])
  );
}

function createTray() {
  tray = new Tray(trayImage());
  updateTrayMenu();
  // Windows: left-click opens the window; right-click shows the menu (set via setContextMenu).
  if (!IS_MAC) tray.on('click', showWindow);
  tray.on('double-click', showWindow);
}

function notifyNewOrder(o) {
  if (!Notification.isSupported()) return;
  const n = new Notification({
    title: t('أوردر جديد {name}', { name: o.name }),
    body: `${o.customerName || ''} — ${O.money(o.total)}${o.city ? ' — ' + o.city : ''}`,
    silent: false,
    icon: IS_MAC ? undefined : ICON_PNG,
  });
  liveNotifications.add(n);
  const forget = () => liveNotifications.delete(n);
  n.on('click', () => {
    forget();
    showWindow();
    // the renderer may still be loading if the window was just re-created
    if (win.webContents.isLoading()) win.webContents.once('did-finish-load', () => send('orders:open', o.id));
    else send('orders:open', o.id);
  });
  n.on('close', forget);
  n.on('failed', forget);
  n.show();
}

function startSync() {
  if (sync) sync.stop();
  client = new ShopifyClient(() => settings.load());
  let domain = '';
  try { domain = client.domain(); } catch { domain = ''; }
  sync = new OrderSync(client, app.getPath('userData'), () => domain);
  sync.on('updated', (orders) => send('orders:updated', orders));
  sync.on('status', (s) => {
    lastStatus = s;
    send('sync:status', s);
    updateTrayMenu();
  });
  sync.on('new-orders', (orders) => {
    orders.forEach(notifyNewOrder);
    send('orders:new', orders.map((o) => o.id));
  });
  lastStatus = null;
  updateTrayMenu();
  if (settings.isConfigured()) sync.start();
}

/** Wraps IPC handlers so errors come back as { ok:false, error } instead of rejecting. */
function handle(channel, fn) {
  ipcMain.handle(channel, async (_e, ...args) => {
    try {
      return { ok: true, data: await fn(...args) };
    } catch (err) {
      console.error(channel, err);
      return { ok: false, error: err.message || String(err) };
    }
  });
}

const requireId = (id) => {
  if (typeof id !== 'string' || !id.startsWith('gid://shopify/Order/')) throw new Error(t('رقم أوردر غير صالح'));
  return id;
};

// ---------------- store logo ----------------
const LOGO_TYPES = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.svg': 'image/svg+xml', '.webp': 'image/webp' };
let logoCache = null;
function logoFile() {
  for (const ext of Object.keys(LOGO_TYPES)) if (fs.existsSync(userFile('logo' + ext))) return userFile('logo' + ext);
  return null;
}
function logoDataUrl() {
  if (logoCache === null) {
    const f = logoFile();
    logoCache = f ? `data:${LOGO_TYPES[path.extname(f)]};base64,${fs.readFileSync(f).toString('base64')}` : '';
  }
  return logoCache;
}
function removeLogo() {
  for (const ext of Object.keys(LOGO_TYPES)) fs.rmSync(userFile('logo' + ext), { force: true });
  logoCache = null;
}

// ---------------- courier area list ----------------
// userData/courier-areas.json: { source: 'template' | 'api', provider?, labels: [...], data?: { label: {...} } }
let areasCache = null;
function courierAreas() {
  if (!areasCache) {
    try { areasCache = JSON.parse(fs.readFileSync(userFile('courier-areas.json'), 'utf8')); } catch { areasCache = { labels: [] }; }
  }
  return areasCache;
}
function saveCourierAreas(v) {
  areasCache = v;
  fs.writeFileSync(userFile('courier-areas.json'), JSON.stringify(v));
}
/** The area list that applies to the current courier mode (empty = this courier has no area list). */
function activeAreas() {
  const s = settings.load();
  const a = courierAreas();
  if (s.courierMode === 'api') return a.source === 'api' && a.provider === s.courierProvider ? a.labels : [];
  return a.source === 'template' ? a.labels : [];
}
const activeAreaSet = () => new Set(activeAreas());

function courierInfo() {
  const s = settings.load();
  const a = courierAreas();
  let template = null;
  try {
    const st = fs.statSync(userFile('courier-template.xlsx'));
    template = { name: s.courierTemplateName || 'template.xlsx', size: st.size, at: st.mtimeMs };
  } catch { template = null; }
  return {
    template,
    areasCount: activeAreas().length,
    areasSource: a.source || '',
    areasAt: a.at || null,
    providers: couriers.list(),
  };
}

const view = () => settings.publicView({ logoDataUrl: logoDataUrl(), courier: courierInfo() });

// ---------------- settings ----------------
handle('settings:get', () => view());
handle('settings:save', async (partial) => {
  const before = settings.load();
  const domainChanged = partial.storeDomain && partial.storeDomain !== before.storeDomain;
  settings.save(partial);
  if ('theme' in partial) applyTheme();
  if ('language' in partial) { I.setLang(settings.load().language); updateTrayMenu(); }
  if (domainChanged && sync) sync.reset();
  if (['storeDomain', 'apiVersion', 'authMode', 'clientId', 'clientSecret', 'adminToken'].some((k) => k in partial)) startSync();
  return view();
});
handle('settings:test', async () => {
  const c = new ShopifyClient(() => settings.load());
  return c.shopInfo();
});
handle('settings:pickLogo', async () => {
  const { canceled, filePaths } = await dialog.showOpenDialog(win, {
    title: t('اختار لوجو المتجر'),
    properties: ['openFile'],
    filters: [{ name: t('صور'), extensions: ['png', 'jpg', 'jpeg', 'svg', 'webp'] }],
  });
  if (canceled || !filePaths[0]) return null;
  const src = filePaths[0];
  const ext = path.extname(src).toLowerCase();
  if (!LOGO_TYPES[ext]) throw new Error(t('اللوجو لازم يكون PNG أو JPG أو SVG أو WEBP'));
  if (fs.statSync(src).size > 2 * 1024 * 1024) throw new Error(t('اللوجو أكبر من 2 ميجا — صغّره وجرب تاني'));
  removeLogo();
  fs.copyFileSync(src, userFile('logo' + ext));
  return view();
});
handle('settings:clearLogo', () => {
  removeLogo();
  return view();
});

// ---------------- courier settings ----------------
handle('courier:pickTemplate', async () => {
  const { canceled, filePaths } = await dialog.showOpenDialog(win, {
    title: t('اختار شيت الرفع بتاع شركة الشحن'),
    properties: ['openFile'],
    filters: [{ name: 'Excel', extensions: ['xlsx'] }],
  });
  if (canceled || !filePaths[0]) return null;
  const buf = fs.readFileSync(filePaths[0]);
  if (buf.length > 20 * 1024 * 1024) throw new Error(t('الشيت أكبر من 20 ميجا'));
  const info = await X.readTemplate(buf);
  fs.writeFileSync(userFile('courier-template.xlsx'), buf);
  const listCol = info.columns.find((c) => c.list);
  const columns = X.autoMap(info.columns);
  const areaCol = columns.find((m) => m.field === 'area');
  const areaList = areaCol ? (info.columns.find((c) => c.col === areaCol.col).list || []) : [];
  saveCourierAreas({ source: 'template', labels: areaList, at: Date.now() });
  settings.save({ courierColumns: columns, courierTemplateName: path.basename(filePaths[0]) });
  return { ...view(), templateColumns: info.columns.map((c) => ({ col: c.col, header: c.header, list: c.list ? c.list.slice(0, 200) : null, listSize: c.list ? c.list.length : 0 })), hasList: !!listCol };
});
handle('courier:templateColumns', async () => {
  let buf;
  try { buf = fs.readFileSync(userFile('courier-template.xlsx')); } catch { return []; }
  const info = await X.readTemplate(buf);
  return info.columns.map((c) => ({ col: c.col, header: c.header, list: c.list ? c.list.slice(0, 200) : null, listSize: c.list ? c.list.length : 0 }));
});
handle('courier:saveColumns', async (columns) => {
  const clean = settings.cleanColumns(columns);
  // The area list follows whichever column is mapped to "area".
  let labels = [];
  const areaCol = clean.find((m) => m.field === 'area');
  if (areaCol) {
    try {
      const info = await X.readTemplate(fs.readFileSync(userFile('courier-template.xlsx')));
      labels = (info.columns.find((c) => c.col === areaCol.col) || {}).list || [];
    } catch { labels = []; }
  }
  saveCourierAreas({ source: 'template', labels, at: Date.now() });
  settings.save({ courierColumns: clean });
  return view();
});
handle('courier:clearTemplate', () => {
  fs.rmSync(userFile('courier-template.xlsx'), { force: true });
  if (courierAreas().source === 'template') saveCourierAreas({ labels: [] });
  settings.save({ courierColumns: [], courierTemplateName: '' });
  return view();
});
const apiCfg = () => {
  const s = settings.load();
  return { apiKey: s.courierApiKey, allowOpen: s.courierAllowOpen };
};
handle('courier:test', async () => couriers.get(settings.load().courierProvider).test(apiCfg()));
handle('courier:syncAreas', async () => {
  const s = settings.load();
  const list = await couriers.get(s.courierProvider).areas(apiCfg());
  if (!list.length) throw new Error(t('شركة الشحن رجّعت قائمة مناطق فاضية'));
  saveCourierAreas({
    source: 'api',
    provider: s.courierProvider,
    labels: list.map((a) => a.label),
    data: Object.fromEntries(list.map((a) => [a.label, a.data])),
    at: Date.now(),
  });
  return view();
});

// ---------------- orders ----------------
handle('orders:list', () => sync.list());
handle('orders:refresh', async () => { await sync.pollOnce(); return sync.list(); });
handle('areas:list', () => activeAreas());

// Every change goes to Shopify first; the UI gets the order only after Shopify confirms (re-read).
handle('orders:markDeposit', async (id, amount) => {
  requireId(id);
  const n = Number(O.toLatinDigits(amount));
  if (!Number.isFinite(n) || n <= 0) throw new Error(t('مبلغ العربون غير صالح'));
  const clean = Number.isInteger(n) ? String(n) : n.toFixed(2);
  await client.addTags(id, [`deposit-${clean}`]);
  return sync.refresh(id);
});
handle('orders:markShipped', async (id) => {
  requireId(id);
  await client.addTags(id, ['shipped']);
  return sync.refresh(id);
});
handle('orders:markConfirmed', async (id) => {
  requireId(id);
  await client.addTags(id, ['confirmed']);
  return sync.refresh(id);
});
// ---------------- after shipping: delivered / returned / return received / settled ----------------
/** Shopify-first, like every other write: re-read the orders, check each one may move, write, re-read. */
async function applyLifecycle(ids, action, payload = {}) {
  if (!Array.isArray(ids) || !ids.length) throw new Error(t('اختار أوردر واحد على الأقل'));
  ids.forEach(requireId);
  if (!L.ACTIONS.includes(action)) throw new Error(t('إجراء مش معروف'));
  let plan;
  try {
    plan = L.planAction(action, payload);
  } catch (e) {
    throw new Error(t(e.message));
  }
  const fresh = await client.ordersByIds(ids);
  sync.upsert(fresh);
  const byId = new Map(fresh.map((o) => [o.id, o]));
  const done = [];
  const skipped = [];
  const restockErrors = [];
  let restockedPieces = 0;
  for (const id of ids) {
    const o = byId.get(id);
    if (!o) { skipped.push({ name: id.split('/').pop(), reason: t('مش موجود') }); continue; }
    const why = L.blockReason(o, action);
    if (why) { skipped.push({ name: o.name, reason: t(why) }); continue; }
    try {
      await client.applyLifecycle(id, plan);
      done.push(o);
    } catch (e) {
      skipped.push({ name: o.name, reason: e.message });
      continue;
    }
    if (action === 'returnReceived' && payload.restock) {
      try {
        restockedPieces += (await client.restockOrder(id)).pieces;
      } catch (e) {
        restockErrors.push({ name: o.name, reason: e.message });
      }
    }
  }
  if (done.length) sync.upsert(await client.ordersByIds(done.map((o) => o.id)));
  return { done: done.map((o) => o.name), skipped, restockedPieces, restockErrors };
}

handle('lifecycle:apply', (ids, action, payload) => applyLifecycle(ids, action, payload));

// Older orders (outside the synced window) asked for by number, e.g. from a courier statement.
handle('orders:byNumbers', async (numbers) => {
  if (!Array.isArray(numbers) || !numbers.length) return [];
  const found = await client.ordersByNumbers(numbers.slice(0, 500));
  sync.upsert(found);
  return found;
});

// Put returned pieces back in stock for orders already received back (retry after a failure).
handle('lifecycle:restock', async (ids) => {
  if (!Array.isArray(ids) || !ids.length) throw new Error(t('اختار أوردر واحد على الأقل'));
  ids.forEach(requireId);
  const fresh = await client.ordersByIds(ids);
  let pieces = 0;
  const errors = [];
  for (const o of fresh) {
    if (!L.stateOf(o).returnReceived) { errors.push({ name: o.name, reason: t('المرتجع لسه ما اتستلمش') }); continue; }
    try {
      pieces += (await client.restockOrder(o.id)).pieces;
    } catch (e) {
      errors.push({ name: o.name, reason: e.message });
    }
  }
  sync.upsert(await client.ordersByIds(ids));
  return { pieces, errors };
});

// Courier statement: pick the file here, parse and match in the renderer (shared lifecycle.js).
handle('statement:open', async () => {
  const { canceled, filePaths } = await dialog.showOpenDialog(win, {
    title: t('كشف حساب شركة الشحن'),
    properties: ['openFile'],
    filters: [{ name: 'Excel / CSV', extensions: ['xlsx', 'csv'] }],
  });
  if (canceled || !filePaths || !filePaths[0]) return null;
  const file = filePaths[0];
  const buf = fs.readFileSync(file);
  let table;
  if (/\.csv$/i.test(file)) table = L.parseCsv(buf.toString('utf8'));
  else if (/\.xlsx$/i.test(file)) table = await readFirstSheet(buf);
  else throw new Error(t('الملف لازم يكون xlsx أو csv'));
  return { fileName: path.basename(file), table };
});

// Settle the orders confirmed from a statement; orders only marked shipped are marked delivered first.
handle('statement:settle', async (items, date, ref) => {
  if (!Array.isArray(items) || !items.length) throw new Error(t('مفيش أوردرات متطابقة للتحصيل'));
  const toDeliver = items.filter((i) => i.needsDelivered).map((i) => i.id);
  const skipped = [];
  if (toDeliver.length) skipped.push(...(await applyLifecycle(toDeliver, 'delivered')).skipped);
  const res = await applyLifecycle(items.map((i) => i.id), 'settled', { date, ref });
  return { done: res.done, skipped: [...skipped, ...res.skipped] };
});

// Excel reports of returns / settlements for a date range (rows built by lifecycle.js).
handle('reports:export', async (kind, from, to) => {
  const orders = sync.list();
  const report = kind === 'settlements' ? L.settlementsReport(orders, from, to) : L.returnsReport(orders, from, to);
  if (!report.rows.length) throw new Error(t('مفيش بيانات في الفترة دي'));
  const title = kind === 'settlements' ? t('التحصيل') : t('المرتجعات');
  const tr = (v) => (typeof v === 'string' ? t(v) : v);
  const headers = report.headers.map((h) => t(h));
  const rows = report.rows.map((r) => r.map((v, i) => (report.headers[i] === 'السبب' || report.headers[i] === 'رجع للمخزون' ? tr(v) : v)));
  const span = [from || '…', to || '…'].join('_');
  const { canceled, filePath } = await dialog.showSaveDialog(win, {
    title,
    defaultPath: path.join(app.getPath('downloads'), `${kind === 'settlements' ? 'Settlements' : 'Returns'}-${span}.xlsx`),
    filters: [{ name: 'Excel', extensions: ['xlsx'] }],
  });
  if (canceled || !filePath) return null;
  const outPath = /\.xlsx$/i.test(filePath) ? filePath : filePath + '.xlsx';
  try {
    fs.writeFileSync(outPath, await writeWorkbook([{ name: title, headers, rows, rtl: !I.isEn() }]));
  } catch (e) {
    if (['EBUSY', 'EPERM', 'EACCES'].includes(e.code)) throw new Error(t('مش قادر أحفظ الملف — غالباً مفتوح في Excel. اقفله أو اختار اسم تاني وجرب تاني.'));
    throw e;
  }
  shell.showItemInFolder(outPath);
  return { file: outPath, count: rows.length };
});

handle('orders:setArea', async (id, area) => {
  requireId(id);
  if (!activeAreaSet().has(area)) throw new Error(t('المنطقة لازم تكون من قائمة شركة الشحن بالظبط'));
  await client.setCourierArea(id, area);
  return sync.refresh(id);
});

// ---------------- WhatsApp ----------------
handle('whatsapp:open', async (id) => {
  requireId(id);
  const o = sync.orders.get(id) || (await sync.refresh(id));
  const phone = O.intlPhone(o.phone);
  if (!/^\d{10,15}$/.test(phone)) throw new Error(t('رقم موبايل العميل مش صالح'));
  const s = settings.load();
  const text = O.whatsappMessage(o, s);
  // Always copy the message too, so it can be pasted if WhatsApp opens without it.
  clipboard.writeText(text);
  let url = O.whatsappUrl(o, s);
  // Windows hands URLs to the shell (ShellExecute), which can't take very long ones; the encoded
  // Arabic message is several thousand characters. Open the chat only and rely on the clipboard.
  const tooLong = IS_WIN && url.length > 2000;
  if (tooLong) url = `https://wa.me/${phone}`;
  await shell.openExternal(url);
  return { copied: true, textInLink: !tooLong };
});

// ---------------- labels ----------------
handle('labels:print', async (ids) => {
  if (!Array.isArray(ids) || !ids.length) throw new Error(t('اختار أوردر واحد على الأقل'));
  ids.forEach(requireId);
  const fresh = await client.ordersByIds(ids);
  sync.upsert(fresh);
  const date = new Date().toLocaleDateString('ar-EG', { year: 'numeric', month: 'long', day: 'numeric' });
  const html = O.labelsDocument(fresh, { ...settings.load(), logoDataUrl: logoDataUrl() }, date);
  const file = path.join(app.getPath('temp'), `orders-desk-labels-${Date.now()}.html`);
  fs.writeFileSync(file, html, 'utf8');
  const w = new BrowserWindow({
    width: 1200,
    height: 850,
    title: 'بوالص الشحن',
    icon: IS_MAC ? undefined : path.join(ASSETS, IS_WIN ? 'icon.ico' : 'icon.png'),
    autoHideMenuBar: true, // Windows: no File/Edit/View bar over the labels
    webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true },
  });
  w.webContents.on('will-navigate', (e) => e.preventDefault());
  w.on('closed', () => fs.unlink(file, () => {}));
  await w.loadFile(file);
  return fresh.length;
});

// ---------------- courier: shared checks ----------------
const EXPORTED_TAG = 'courier-exported';

/** Re-reads the orders from Shopify and keeps only those that can still go to the courier. */
async function freshCandidates(rows) {
  if (!Array.isArray(rows) || !rows.length) throw new Error(t('اختار أوردرات الأول'));
  rows.forEach((r) => requireId(r.id));
  const fresh = await client.ordersByIds(rows.map((r) => r.id));
  sync.upsert(fresh);
  const byId = new Map(fresh.map((o) => [o.id, o]));
  const skipped = [];
  const ready = rows.filter((r) => {
    const o = byId.get(r.id);
    if (!o) { skipped.push(t('{name} (مش موجود)', { name: r.name })); return false; }
    if (o.tags.some((t) => t.toLowerCase() === EXPORTED_TAG)) { skipped.push(t('{name} (اتبعت لشركة الشحن قبل كده)', { name: o.name })); return false; }
    if (o.cancelledAt) { skipped.push(t('{name} (ملغي)', { name: o.name })); return false; }
    return true;
  });
  const areaSet = activeAreaSet();
  const problems = O.exportProblems(ready, byId, areaSet.size ? areaSet : null);
  if (problems.length) throw new Error(t('صلّح الأوردرات دي الأول:') + '\n' + problems.map((p) => `${p.name}: ${p.issues.map((x) => t(x)).join(I.isEn() ? ', ' : '، ')}`).join('\n'));
  return { byId, ready, skipped };
}

const num = (v) => Number(O.toLatinDigits(v));
const provinceAr = (o) => {
  const code = String(o.provinceCode || '').toUpperCase();
  const hit = A.PROVINCE_LIST.find(([c]) => c === code);
  return hit ? hit[1] : o.province;
};

/** Value of one mapped column for one order. */
function columnValue(field, m, o, r, s) {
  switch (field) {
    case 'orderNumber': return Number(O.orderNumber(o)) || O.orderNumber(o);
    case 'storeName': return s.storeName;
    case 'customerName': return r.recipient || o.customerName;
    case 'phone': return O.localPhone(r.phone || o.phone);
    case 'address': return r.address || [O.fullAddress(o), o.city].filter(Boolean).join('، ');
    case 'city': return o.city;
    case 'province': return provinceAr(o);
    case 'area': return r.area || '';
    case 'cod': return num(r.value);
    case 'total': return o.total;
    case 'itemsCount': return num(r.qty) || O.pieceCount(o);
    case 'content': return r.content || O.itemsSummary(o);
    case 'notes': return r.notes || '';
    case 'fixed': return /^-?\d+(\.\d+)?$/.test(String(m.fixed).trim()) ? Number(m.fixed) : m.fixed;
    default: return '';
  }
}

// Columns used when no template was uploaded.
const DEFAULT_COLUMNS = [
  ['orderNumber', 'رقم الأوردر'], ['storeName', 'الراسل'], ['customerName', 'اسم المستلم'], ['phone', 'الموبايل'],
  ['province', 'المحافظة'], ['city', 'المدينة'], ['address', 'العنوان'], ['content', 'المحتوى'],
  ['itemsCount', 'عدد القطع'], ['cod', 'المبلغ المطلوب تحصيله'], ['notes', 'ملاحظات'], // headers follow the app language
];

// ---------------- courier: Excel sheet (manual mode) ----------------
handle('courier:export', async (rows) => {
  const { byId, ready: candidates, skipped } = await freshCandidates(rows);
  let ready = candidates;
  if (!ready.length) return { file: null, exported: [], skipped };
  const s = settings.load();

  // Ask where to save before touching Shopify, so "cancel" changes nothing.
  const stamp = new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-');
  const base = (s.courierName || 'Courier').replace(/[\\/:*?"<>|]+/g, '').trim() || 'Courier';
  const { canceled, filePath } = await dialog.showSaveDialog(win, {
    title: t('حفظ شيت شركة الشحن'),
    defaultPath: path.join(app.getPath('downloads'), `${base}-${stamp}.xlsx`),
    filters: [{ name: 'Excel', extensions: ['xlsx'] }],
  });
  if (canceled || !filePath) return { file: null, exported: [], skipped, canceled: true };
  const outPath = /\.xlsx$/i.test(filePath) ? filePath : filePath + '.xlsx';

  let template = null;
  try { template = fs.readFileSync(userFile('courier-template.xlsx')); } catch { template = null; }
  const mapping = s.courierColumns.filter((m) => m.field);
  const build = async (list) => {
    if (template && mapping.length) {
      const info = await X.readTemplate(template);
      const sheetRows = list.map((r) => Object.fromEntries(mapping.map((m) => [m.col, columnValue(m.field, m, byId.get(r.id), r, s)])));
      return X.writeTemplate(template, info, sheetRows);
    }
    const head = DEFAULT_COLUMNS.map(([, h]) => t(h));
    const body = list.map((r) => DEFAULT_COLUMNS.map(([f]) => columnValue(f, {}, byId.get(r.id), r, s)));
    return X.buildWorkbook([{ name: 'Orders', rows: [head, ...body], rtl: true }]);
  };
  const writeSheet = async (list) => {
    try {
      fs.writeFileSync(outPath, await build(list));
    } catch (e) {
      // Windows: EBUSY/EPERM when a file with that name is open in Excel.
      if (['EBUSY', 'EPERM', 'EACCES'].includes(e.code)) throw new Error(t('مش قادر أحفظ الملف — غالباً مفتوح في Excel. اقفله أو اختار اسم تاني وجرب تاني.'));
      throw e;
    }
  };

  // Write the file first: if the disk/Excel refuses, nothing has been tagged yet.
  await writeSheet(ready);

  // Save the chosen area on each order when it changed, then tag; only confirmed orders stay in the sheet.
  const tagged = [];
  for (const r of ready) {
    try {
      const o = byId.get(r.id);
      if (r.area && o.courierArea !== r.area) await client.setCourierArea(r.id, r.area);
      await client.addTags(r.id, [EXPORTED_TAG]);
      tagged.push(r);
    } catch (e) {
      skipped.push(`${r.name} (${e.message})`);
    }
  }
  if (tagged.length !== ready.length) {
    if (tagged.length) await writeSheet(tagged);
    else fs.rmSync(outPath, { force: true });
  }
  ready = tagged;
  if (!ready.length) return { file: null, exported: [], skipped };
  sync.upsert(await client.ordersByIds(ready.map((r) => r.id)));
  shell.showItemInFolder(outPath);
  return { file: outPath, exported: ready.map((r) => r.name), skipped };
});

// ---------------- courier: API (one shipment per order) ----------------
handle('courier:send', async (rows) => {
  const s = settings.load();
  const adapter = couriers.get(s.courierProvider);
  const areaData = courierAreas().data || {};
  if (adapter.needsArea && !activeAreas().length) throw new Error(t('حمّل قائمة المناطق من الإعدادات الأول (شركة الشحن ← تحديث المناطق)'));
  const { byId, ready, skipped } = await freshCandidates(rows);
  const sent = [];
  const failed = [];
  for (const r of ready) {
    const o = byId.get(r.id);
    try {
      const res = await adapter.createShipment(apiCfg(), {
        reference: O.orderNumber(o),
        receiverName: r.recipient || o.customerName,
        phone: O.localPhone(r.phone || o.phone),
        firstLine: o.address1,
        secondLine: [o.address2, o.city].filter(Boolean).join(' - '),
        area: areaData[r.area],
        cod: num(r.value),
        itemsCount: O.pieceCount(o),
        description: O.itemsSummary(o),
        notes: r.notes || '',
      });
      // The shipment exists now: record it on the order even if one of these calls fails.
      try {
        await client.setOrderFields(r.id, { courier_area: r.area, tracking_number: res.trackingNumber });
        await client.addTags(r.id, [EXPORTED_TAG, `courier-${adapter.id}`]);
      } catch (e) {
        failed.push({ name: o.name, error: t('اتعملت شحنة {tracking} بس ماتسجلتش على Shopify: {error}', { tracking: res.trackingNumber, error: e.message }) });
        continue;
      }
      sent.push({ name: o.name, tracking: res.trackingNumber });
    } catch (e) {
      failed.push({ name: o.name, error: e.message });
    }
  }
  if (sent.length || failed.length) sync.upsert(await client.ordersByIds(ready.map((r) => r.id)));
  return { sent, failed, skipped };
});

// ---------------- courier: read delivery states (API mode) ----------------
// Read-only: asks the courier where each shipment sent through its API is now, and returns
// suggestions (delivered / returned). Nothing is written until the user confirms in the app.
const TRACK_LIMIT = 200;
handle('courier:trackStates', async () => {
  const s = settings.load();
  if (s.courierMode !== 'api') throw new Error(t('تحديث الحالات بيشتغل لما شركة الشحن تكون متوصلة بالـ API'));
  const adapter = couriers.get(s.courierProvider);
  if (typeof adapter.trackStates !== 'function') throw new Error(t('شركة الشحن دي مش بتدّي حالة الشحنات'));
  const open = L.trackable(sync.list(), TRACK_LIMIT);
  if (!open.length) return { checked: 0, suggestions: [], errors: [] };
  const states = await adapter.trackStates(apiCfg(), open.map((o) => o.tracking));
  const suggestions = [];
  const errors = [];
  states.forEach((r, i) => {
    const o = open[i];
    if (r.error) errors.push({ name: o.name, reason: r.error });
    else if (r.suggest) suggestions.push({ id: o.id, name: o.name, tracking: o.tracking, suggest: r.suggest, state: r.value, customerName: o.customerName });
  });
  return { checked: open.length, suggestions, errors };
});

// ---------------- message orders (Phase 2) ----------------
handle('products:list', () => client.products());

handle('orders:createMessageOrder', async (form) => {
  const qty = (v) => Math.floor(Number(O.toLatinDigits(v)));
  const lines = (form.lines || []).filter((l) => l.variantId && qty(l.quantity) > 0);
  if (!lines.length) throw new Error(t('ضيف منتج واحد على الأقل'));
  for (const k of ['name', 'phone', 'address', 'city', 'provinceCode']) {
    if (!String(form[k] || '').trim()) throw new Error(t('كمّل بيانات العميل (الاسم، الموبايل، العنوان، المدينة، المحافظة)'));
  }
  const phoneLocal = O.localPhone(form.phone);
  if (!/^01\d{9}$/.test(phoneLocal)) throw new Error(t('رقم الموبايل لازم يكون 11 رقم ويبدأ بـ 01'));
  const depositRaw = O.toLatinDigits(form.deposit).trim();
  const deposit = depositRaw === '' ? 0 : Number(depositRaw);
  if (!Number.isFinite(deposit) || deposit < 0) throw new Error(t('مبلغ العربون المدفوع غلط'));
  const shippingRaw = O.toLatinDigits(form.shipping).trim();
  const shipping = shippingRaw === '' ? 0 : Number(shippingRaw);
  if (!Number.isFinite(shipping) || shipping < 0) throw new Error(t('سعر الشحن غلط'));
  const [firstName, ...rest] = String(form.name).trim().split(/\s+/);
  const address = {
    firstName,
    lastName: rest.join(' ') || '-',
    address1: O.toLatinDigits(String(form.address).trim()),
    city: O.toLatinDigits(String(form.city).trim()),
    provinceCode: String(form.provinceCode).trim(),
    countryCode: 'EG',
    phone: '+2' + phoneLocal,
  };
  const tags = ['whatsapp-order'];
  if (deposit > 0) tags.push(`deposit-${Number.isInteger(deposit) ? deposit : deposit.toFixed(2)}`);
  const input = {
    lineItems: lines.map((l) => ({ variantId: l.variantId, quantity: qty(l.quantity) })),
    shippingAddress: address,
    billingAddress: address,
    tags,
    note: O.toLatinDigits(String(form.note || '').trim()) || undefined,
    shippingLine: { title: t('شحن'), price: shipping },
  };
  const result = await client.createMessageOrder(input);
  sync.suppressNotify.add(result.orderId);
  const o = await sync.refresh(result.orderId);
  return { ...result, order: o };
});

// Language switch: reload the window (navigation from the page itself is blocked on purpose).
handle('app:reload', () => {
  setImmediate(() => { if (win && !win.isDestroyed()) win.webContents.reload(); });
  return true;
});

// ---------------- open at login ----------------
// Windows: launched with --hidden at login so it starts straight into the tray.
const LOGIN_ARGS = ['--hidden'];
const loginItemQuery = () => (IS_WIN ? { args: LOGIN_ARGS } : {});

handle('app:getLoginItem', () => ({
  supported: app.isPackaged && (IS_MAC || IS_WIN),
  openAtLogin: !!app.getLoginItemSettings(loginItemQuery()).openAtLogin,
}));
handle('app:setLoginItem', (enabled) => {
  if (!app.isPackaged) throw new Error(t('الخيار ده بيشتغل من النسخة المتسطّبة بس، مش من npm start'));
  app.setLoginItemSettings({ openAtLogin: !!enabled, ...(IS_WIN ? { args: LOGIN_ARGS } : {}) });
  return { supported: true, openAtLogin: !!app.getLoginItemSettings(loginItemQuery()).openAtLogin };
});

// ---------------- app lifecycle ----------------
function startedHidden() {
  if (process.argv.includes('--hidden')) return true;
  try {
    return IS_MAC && !!app.getLoginItemSettings().wasOpenedAtLogin; // macOS < 13 only; harmless elsewhere
  } catch {
    return false;
  }
}

app.on('second-instance', showWindow);
app.on('before-quit', () => { quitting = true; }); // Cmd+Q, Dock → Quit, AppleScript quit, installer
app.on('activate', () => { if (win) showWindow(); }); // macOS: Dock icon clicked

app.whenReady().then(() => {
  const hidden = startedHidden();
  if (hidden && IS_MAC && app.dock) app.dock.hide();
  I.setLang(settings.load().language);
  applyTheme();
  nativeTheme.on('updated', () => { if (win && !win.isDestroyed()) win.setBackgroundColor(windowBackground()); });
  createWindow({ show: !hidden });
  if (IS_WIN) {
    // Windows logs off / shuts down: let the window really close.
    win.on('session-end', () => { quitting = true; });
  }
  createTray();
  startSync();
});

// The window is hidden, never destroyed, on close — so this only fires on a real quit.
app.on('window-all-closed', () => {
  if (quitting) app.quit();
});
