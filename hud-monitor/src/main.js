'use strict';
const { app, BrowserWindow, Tray, Menu, ipcMain, shell, dialog, nativeImage, screen, powerMonitor, net, Notification, nativeTheme } = require('electron');
const path = require('path');
const fs = require('fs');
const os = require('os');
const { execFile } = require('child_process');
const { pathToFileURL } = require('url');
const { parse } = require('./lhm');
const { EnergyMeter } = require('./energy');
const { NvidiaSmi, NetStats, BatteryStats, mergeGpu, mergeNet } = require('./fallbacks');
const { readWindowsEvents, buildIntervals, subtractGaps, eventCounts, summarize } = require('./history');
const { Net5 } = require('./net5');
const { PriceService, COUNTRIES, ZONES, COUNTRY_ZONE } = require('./price');
const { CURRENCIES, formatter: currencyFormatter } = require('../renderer/currency');
const i18n = require('../renderer/i18n');
i18n.register('fa', require('../renderer/lang-fa'));
let t = i18n.translator('en'); // replaced by applyLanguage() once settings are loaded
const health = require('./health');
const { ProcStats } = require('./procs');
const killer = require('./killer');
const crypto = require('crypto');

const BASE_W = 640;
const BASE_H = 420;
const SETTINGS_VERSION = 8;

// Wallpapers bundled with the app (renderer/wallpapers/<id>.jpg).
const WALLPAPERS = [
  { id: 'circuit', name: 'Circuit chip' },
  { id: 'worldmap', name: 'World time map' },
  { id: 'energy', name: 'Energy core' },
  { id: 'vortex', name: 'Blue vortex' }
];
// Colour themes: accents + the wallpaper they are made for.
const THEMES = {
  crimson: { name: 'Crimson HUD', accent: '#e5322d', accent2: '#1fb5a8', wallpaper: 'wp:worldmap' },
  arctic: { name: 'Arctic blue', accent: '#2f8cff', accent2: '#35e0ff', wallpaper: 'wp:circuit' },
  electric: { name: 'Electric teal', accent: '#19d3ff', accent2: '#ff8a3d', wallpaper: 'wp:energy' },
  abyss: { name: 'Abyss', accent: '#5a74ff', accent2: '#2ee6c5', wallpaper: 'wp:vortex' },
  violet: { name: 'Neon violet', accent: '#b45cff', accent2: '#ff4fa3', wallpaper: 'live' },
  matrix: { name: 'Matrix green', accent: '#2bdc6a', accent2: '#c9ff4f', wallpaper: 'hex' },
  amber: { name: 'Amber retro', accent: '#ffb238', accent2: '#ff6a3d', wallpaper: 'carbon' },
  mono: { name: 'Mono steel', accent: '#e8e8ee', accent2: '#9aa4b8', wallpaper: 'plain' }
};
const DESIGNS = [
  ['hud', 'HUD (angled panels)'],
  ['glass', 'Glass (frosted, rounded)'],
  ['neon', 'Neon (glowing edges)'],
  ['minimal', 'Minimal (no frames)']
];

const DEFAULTS = {
  settingsVersion: SETTINGS_VERSION,
  lhmUrl: 'http://127.0.0.1:8085/data.json',
  // Electricity price — see src/price.js. location = country average (Eurostat), dynamic = exchange price
  // + your fees, manual = your contract (optionally with a night rate).
  priceMode: 'location',
  priceCountry: '',            // ISO code; empty = from Windows region
  priceZone: '',               // day-ahead bidding zone for dynamic; empty = from country
  priceSurchargeCt: 18,        // dynamic: grid fees, levies and supplier margin per kWh (gross, ct)
  priceVatPct: 19,             // dynamic: VAT applied to the exchange price
  currency: 'EUR',             // see renderer/currency.js; country averages and exchange prices need EUR
  priceManualKind: 'flat',     // manual: 'flat' | 'daynight' | 'tiered'
  priceTiers: [{ upTo: null, price: 0.35 }], // manual tiered: price per kWh up to a monthly use, last = above
  priceTierHomeKWh: 0,         // manual tiered: the rest of the household's use per month (kWh)
  language: 'auto',            // 'auto' | 'en' | 'fa'
  pricePerKWh: 0.35,           // manual: price per kWh (day rate), in the chosen currency
  priceNightEnabled: false,
  priceNightPerKWh: 0.28,
  priceNightFrom: '22:00',
  priceNightTo: '06:00',
  // Health alerts (live limits); event-log and drive checks always run.
  ...health.ALERT_DEFAULTS,
  // Backgrounds: wallpapers (all built-in, changing) | wp:<id> (one built-in) | live | ink | nebula | hex |
  //              carbon | plain | image | slideshow | video
  background: 'wallpapers',
  theme: 'crimson',            // see THEMES, or 'custom' to use accent/accent2 below
  design: 'hud',               // hud | glass | neon | minimal
  imagePath: '',               // image or animated GIF/WebP for background = image
  slideshowDir: '',            // folder of images/GIFs for background = slideshow
  videoPath: '',
  slideshowSeconds: 120,       // how often the wallpapers / slideshow change picture
  accent: '#e5322d',
  accent2: '#1fb5a8',
  displayMode: 'fullscreen',   // fullscreen | window (full screen opens on the monitor the app is on)
  lastCenter: null,            // {x, y} centre of the app's last position, picks the monitor
  fontTheme: 'oxanium',        // oxanium | orbitron | rajdhani | chakra
  zoom: 1,
  alwaysOnTop: false,
  showInTaskbar: true,
  hardwareAcceleration: true,
  x: null,
  y: null,
  networkAdapter: '',          // part of the adapter name; empty = busiest adapter
  cpuFanName: '',              // part of the motherboard fan name for the CPU cooler
  psuEfficiency: 0.9,          // used when the PSU only reports output power
  idleBaseWatts: 45,           // rest of the system, used when no PSU telemetry exists
  diskLetter: 'C'
};

const IMAGE_EXT = new Set(['.gif', '.png', '.jpg', '.jpeg', '.webp', '.bmp', '.avif', '.apng']);

const dataDir = app.getPath('userData');
const settingsFile = path.join(dataDir, 'settings.json');
const logFile = path.join(dataDir, 'hud.log');

// ---------- log ----------
function log(...parts) {
  try {
    fs.mkdirSync(dataDir, { recursive: true });
    try { if (fs.statSync(logFile).size > 1024 * 1024) fs.renameSync(logFile, logFile + '.old'); } catch (_) { /* no log yet */ }
    const line = parts.map((p) => (p instanceof Error ? p.stack : typeof p === 'string' ? p : JSON.stringify(p))).join(' ');
    fs.appendFileSync(logFile, `${new Date().toISOString()} ${line}\n`);
  } catch (_) { /* logging must never crash the app */ }
}
process.on('uncaughtException', (e) => {
  log('uncaughtException', e);
  try { dialog.showErrorBox('HUD Monitor', `${e && e.message}\n\nDetails were written to:\n${logFile}`); } catch (_) { /* ignore */ }
});
process.on('unhandledRejection', (e) => log('unhandledRejection', e));

// Read the GPU switch before Electron starts its GPU process.
try {
  const early = JSON.parse(fs.readFileSync(settingsFile, 'utf8'));
  if (early.hardwareAcceleration === false) app.disableHardwareAcceleration();
} catch (_) { /* first run */ }

let settings = { ...DEFAULTS };
let win = null;
let tray = null;
let energy = null;
let diskNumber = 0;
let lastCpuTimes = null;
let lhmOk = false;
let pollTimer = null;
let paused = false;
let lastAdapters = [];
let procs = null;
let lastPower = { cpu: null, gpu: null };
let firstRun = false;
let smi = null;
let netStats = null;
let batteryStats = null;
let rawIntervals = null;       // Windows on-time intervals from the event log (null = not available)
let intervals = null;          // the same with the sleeps the app saw cut out
let lastPollAt = 0;            // the 1-second timer standing still means the PC slept
let suspendAt = 0;
const SLEEP_GAP_MS = 90 * 1000;
let historyReady = process.platform !== 'win32';
let historyRefreshing = false;
let startedAt = Date.now();
let askStartup = false;
const net5 = new Net5();
let lhmDownSince = Date.now();
let lastSensorKick = 0;
let sensorTaskMissing = false;
let price = null;
let healthEvents = null;       // eventReport() result
let healthRaw = null;          // the last event-log read, to re-describe it when the language changes
let healthDisks = null;        // DISKS_PS result
let healthSum = null;          // summary() of everything, refreshed every poll
let healthState = { ack: {}, notified: {} };
const liveAlerts = new health.LiveAlerts();
let settingsWin = null;
let notifyTimes = [];
const healthStateFile = path.join(dataDir, 'health-state.json');
const installedBySetup = (() => { try { return fs.existsSync(path.join(process.resourcesPath, 'installed-by-setup')); } catch (_) { return false; } })();
const sensorScript = () => path.join(process.resourcesPath, 'setup-sensors.ps1');

// ---------- settings ----------
function loadSettings() {
  try {
    const raw = JSON.parse(fs.readFileSync(settingsFile, 'utf8'));
    settings = { ...DEFAULTS, ...raw };
    if (!raw.settingsVersion || raw.settingsVersion < 2) {
      // 1.0/1.1 → 1.2: switch to the animated live background once.
      if (settings.background === 'ink' || settings.background === 'video') settings.background = 'live';
      settings.showInTaskbar = true;
    }
    if (!raw.settingsVersion || raw.settingsVersion < 3) {
      // 1.3: full-screen dashboard and the new fonts by default.
      settings.displayMode = 'fullscreen';
      settings.fontTheme = 'oxanium';
    }
    if (!raw.settingsVersion || raw.settingsVersion < 4) askStartup = true;
    if (!raw.settingsVersion || raw.settingsVersion < 6) {
      // 1.6: the bundled wallpapers replace "Microsoft wallpapers"; themes and designs.
      if (!raw.background || ['microsoft', 'live', 'ink'].includes(raw.background)) settings.background = 'wallpapers';
      if (!raw.slideshowSeconds || raw.slideshowSeconds === 60) settings.slideshowSeconds = 120;
      const custom = raw.accent && !Object.values(THEMES).some((th) => th.accent === raw.accent);
      settings.theme = custom ? 'custom' : 'crimson';
      settings.design = 'hud';
    }
    if (!raw.settingsVersion || raw.settingsVersion < 7) {
      // 1.7: price modes. A price someone set by hand stays as their contract price.
      settings.priceMode = Number(raw.pricePerKWh) && Number(raw.pricePerKWh) !== 0.35 ? 'manual' : 'location';
    }
    if (!raw.settingsVersion || raw.settingsVersion < 8) {
      // 1.9: no case screen; LibreHardwareMonitor only on 127.0.0.1; currencies, tiers, languages.
      for (const k of ['caseScreen', 'caseRotate', 'caseBackground', 'caseImagePath', 'caseSlideshowDir', 'caseVideoPath']) delete settings[k];
      if (!raw.lhmUrl || /^http:\/\/localhost:8085\//.test(raw.lhmUrl)) settings.lhmUrl = DEFAULTS.lhmUrl;
      if (!raw.priceManualKind) settings.priceManualKind = raw.priceNightEnabled ? 'daynight' : 'flat';
      if (!Array.isArray(raw.priceTiers)) settings.priceTiers = [{ upTo: null, price: Number(raw.pricePerKWh) || 0.35 }];
    }
    if (raw.settingsVersion !== SETTINGS_VERSION) {
      settings.settingsVersion = SETTINGS_VERSION;
      saveSettings();
    }
  } catch (_) {
    firstRun = !fs.existsSync(settingsFile);
    askStartup = true;
    settings = { ...DEFAULTS };
    saveSettings();
  }
}
let saveTimer = null;
let selfWrite = false;
function saveSettings() {
  try {
    fs.mkdirSync(dataDir, { recursive: true });
    selfWrite = true;
    fs.writeFileSync(settingsFile, JSON.stringify(settings, null, 2));
    setTimeout(() => { selfWrite = false; }, 500);
  } catch (e) { log('saveSettings', e); }
}
function saveSoon() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(saveSettings, 600);
}
function setSetting(key, value) {
  settings[key] = value;
  saveSettings();
  applySettings();
}

const fileUrl = (p) => {
  try { return p && fs.existsSync(p) ? pathToFileURL(p).href : ''; } catch (_) { return ''; }
};
function listImages(dir) {
  try {
    if (!dir || !fs.statSync(dir).isDirectory()) return [];
    const files = fs.readdirSync(dir)
      .filter((f) => IMAGE_EXT.has(path.extname(f).toLowerCase()))
      .slice(0, 2000)
      .map((f) => pathToFileURL(path.join(dir, f)).href);
    for (let i = files.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [files[i], files[j]] = [files[j], files[i]]; }
    return files;
  } catch (e) {
    log('listImages', e);
    return [];
  }
}
function bgSettings(prefix) {
  const k = (name) => (prefix ? prefix + name[0].toUpperCase() + name.slice(1) : name);
  const bg = settings[k('background')];
  const suffix = '.jpg';
  if (bg === 'wallpapers') {
    const urls = WALLPAPERS.map((w) => `wallpapers/${w.id}${suffix}`);
    for (let i = urls.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [urls[i], urls[j]] = [urls[j], urls[i]]; }
    return { background: 'slideshow', imageUrl: '', slideshow: urls, slideshowSeconds: Math.max(5, Number(settings.slideshowSeconds) || 120), videoUrl: '' };
  }
  if (typeof bg === 'string' && bg.startsWith('wp:') && WALLPAPERS.some((w) => w.id === bg.slice(3))) {
    return { background: 'image', imageUrl: `wallpapers/${bg.slice(3)}${suffix}`, slideshow: [], slideshowSeconds: 120, videoUrl: '' };
  }
  return {
    background: settings[k('background')],
    imageUrl: fileUrl(settings[k('imagePath')]),
    slideshow: settings[k('background')] === 'slideshow' ? listImages(settings[k('slideshowDir')]) : [],
    slideshowSeconds: Math.max(5, Number(settings.slideshowSeconds) || 60),
    videoUrl: fileUrl(settings[k('videoPath')])
  };
}
function rendererSettings() {
  return {
    ...bgSettings(''),
    accent: (THEMES[settings.theme] || {}).accent || settings.accent,
    accent2: (THEMES[settings.theme] || {}).accent2 || settings.accent2,
    theme: settings.theme,
    design: settings.design,
    currency: settings.currency,
    language: uiLanguage(),
    pricePerKWh: price ? price.priceAt().eur : Number(settings.pricePerKWh) || 0,
    fontTheme: settings.fontTheme,
    diskLetter: settings.diskLetter
  };
}
function applySettings() {
  try {
    if (win && !win.isDestroyed() && isFull()) {
      win.setAlwaysOnTop(!!settings.alwaysOnTop, 'floating');
      win.setSkipTaskbar(!settings.showInTaskbar);
      win.webContents.setZoomFactor(1);
      win.webContents.send('settings', rendererSettings());
    } else if (win && !win.isDestroyed()) {
      const z = Math.min(2, Math.max(0.5, Number(settings.zoom) || 1));
      win.setAlwaysOnTop(!!settings.alwaysOnTop, 'floating');
      win.setSkipTaskbar(!settings.showInTaskbar);
      win.setContentSize(Math.round(BASE_W * z), Math.round(BASE_H * z));
      win.webContents.setZoomFactor(z);
      win.webContents.send('settings', rendererSettings());
    }
  } catch (e) {
    log('applySettings', e);
  }
  buildTrayMenu();
}

// ---------- window ----------
function showWidget() {
  if (!win || win.isDestroyed()) { createWindow(); return; }
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
}
// Minimize to the taskbar; without a taskbar button, hide to the tray (click the tray icon to bring it back).
function minimizeWidget() {
  if (!win || win.isDestroyed()) return;
  if (settings.showInTaskbar) win.minimize(); else win.hide();
  buildTrayMenu();
}
const isFull = () => settings.displayMode !== 'window';
// The monitor the app is on: the current window, else where it was last, else where the mouse is.
function currentDisplay() {
  if (win && !win.isDestroyed()) return screen.getDisplayMatching(win.getBounds());
  const c = settings.lastCenter;
  if (c && Number.isFinite(c.x) && Number.isFinite(c.y)) return screen.getDisplayNearestPoint({ x: Math.round(c.x), y: Math.round(c.y) });
  return screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
}
function rememberDisplay() {
  if (!win || win.isDestroyed()) return;
  const b = win.getBounds();
  settings.lastCenter = { x: b.x + b.width / 2, y: b.y + b.height / 2 };
  saveSoon();
}
function setMode(mode) {
  if (settings.displayMode === mode && win && !win.isDestroyed()) return;
  const d = currentDisplay();
  settings.lastCenter = { x: d.bounds.x + d.bounds.width / 2, y: d.bounds.y + d.bounds.height / 2 };
  if (mode === 'window') {
    // Put the widget on the same monitor, keeping its old spot if that was there.
    const w = d.workArea;
    const inside = Number.isFinite(settings.x) && settings.x >= w.x && settings.x < w.x + w.width - 200 && settings.y >= w.y && settings.y < w.y + w.height - 100;
    if (!inside) { settings.x = Math.round(w.x + (w.width - BASE_W) / 2); settings.y = Math.round(w.y + (w.height - BASE_H) / 2); }
  }
  settings.displayMode = mode;
  saveSettings();
  if (win && !win.isDestroyed()) { win.removeAllListeners('closed'); win.destroy(); }
  win = null;
  createWindow();
  buildTrayMenu();
}
function createFullWindow() {
  const d = currentDisplay();
  win = new BrowserWindow({
    ...d.bounds,
    frame: false,
    resizable: false,
    show: false,
    fullscreenable: true,
    skipTaskbar: !settings.showInTaskbar,
    alwaysOnTop: !!settings.alwaysOnTop,
    backgroundColor: '#05050a',
    title: 'HUD Monitor',
    icon: path.join(__dirname, '..', 'assets', 'icon.png'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      sandbox: true,
      backgroundThrottling: false
    }
  });
  win.loadFile(path.join(__dirname, '..', 'renderer', 'full.html')).catch((e) => log('loadFile full', e));
  win.once('ready-to-show', () => { applySettings(); showWidget(); win.setFullScreen(true); rememberDisplay(); });
  win.on('moved', rememberDisplay); // e.g. Win+Shift+Arrow moves it to another monitor
  setTimeout(() => { if (win && !win.isDestroyed() && !win.isVisible()) { log('ready-to-show timeout (full), showing anyway'); showWidget(); win.setFullScreen(true); } }, 4000);
  win.webContents.on('did-finish-load', () => applySettings());
  win.webContents.on('did-fail-load', (_e, code, desc) => log('did-fail-load', code, desc));
  win.webContents.on('render-process-gone', (_e, det) => { log('renderer gone', det); if (det.reason !== 'clean-exit') setTimeout(() => win && !win.isDestroyed() && win.reload(), 1000); });
  win.webContents.on('console-message', (_e, level, message) => { if (level >= 2) log('renderer:', message); });
  win.on('closed', () => { win = null; });
  for (const ev of ['minimize', 'restore', 'show', 'hide']) win.on(ev, () => buildTrayMenu());
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (e) => e.preventDefault());
}
function createWindow() {
  if (isFull()) { createFullWindow(); return; }
  const z = Math.min(2, Math.max(0.5, Number(settings.zoom) || 1));
  const opts = {
    width: Math.round(BASE_W * z),
    height: Math.round(BASE_H * z),
    useContentSize: true,
    frame: false,
    resizable: false,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: !settings.showInTaskbar,
    show: false,
    alwaysOnTop: !!settings.alwaysOnTop,
    backgroundColor: '#07070b',
    title: 'HUD Monitor',
    icon: path.join(__dirname, '..', 'assets', 'icon.png'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      sandbox: true,
      backgroundThrottling: false
    }
  };
  // Restore the last position only if most of the window is on a connected screen.
  if (Number.isFinite(settings.x) && Number.isFinite(settings.y)) {
    const onScreen = screen.getAllDisplays().some((d) => {
      const b = d.workArea;
      return settings.x >= b.x - 50 && settings.y >= b.y - 50 && settings.x + 200 < b.x + b.width && settings.y + 100 < b.y + b.height;
    });
    if (onScreen) { opts.x = settings.x; opts.y = settings.y; }
  }
  win = new BrowserWindow(opts);
  win.loadFile(path.join(__dirname, '..', 'renderer', 'index.html')).catch((e) => log('loadFile', e));
  win.once('ready-to-show', () => { applySettings(); showWidget(); rememberDisplay(); });
  // Never stay invisible: show even if the page is slow or failed.
  setTimeout(() => { if (win && !win.isDestroyed() && !win.isVisible()) { log('ready-to-show timeout, showing anyway'); showWidget(); } }, 4000);
  win.webContents.on('did-finish-load', () => applySettings());
  win.webContents.on('did-fail-load', (_e, code, desc) => log('did-fail-load', code, desc));
  win.webContents.on('render-process-gone', (_e, d) => { log('renderer gone', d); if (d.reason !== 'clean-exit') setTimeout(() => win && !win.isDestroyed() && win.reload(), 1000); });
  win.webContents.on('console-message', (_e, level, message) => { if (level >= 2) log('renderer:', message); });
  win.on('moved', () => {
    const [x, y] = win.getPosition();
    settings.x = x; settings.y = y;
    rememberDisplay();
  });
  win.on('closed', () => { win = null; });
  for (const ev of ['minimize', 'restore', 'show', 'hide']) win.on(ev, () => buildTrayMenu());
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (e) => e.preventDefault());
}


// ---------- background pickers ----------
function keyFor(prefix, name) { return prefix ? prefix + name[0].toUpperCase() + name.slice(1) : name; }
async function chooseImage(prefix) {
  const r = await dialog.showOpenDialog({
    title: t('Choose a background image or GIF'),
    properties: ['openFile'],
    filters: [{ name: 'Images & GIFs', extensions: ['gif', 'png', 'jpg', 'jpeg', 'webp', 'bmp', 'avif', 'apng'] }]
  });
  if (!r.canceled && r.filePaths[0]) {
    settings[keyFor(prefix, 'imagePath')] = r.filePaths[0];
    setSetting(keyFor(prefix, 'background'), 'image');
  }
}
async function chooseSlideshow(prefix) {
  const r = await dialog.showOpenDialog({ title: t('Choose a folder of wallpapers (images and GIFs)'), properties: ['openDirectory'] });
  if (!r.canceled && r.filePaths[0]) {
    settings[keyFor(prefix, 'slideshowDir')] = r.filePaths[0];
    setSetting(keyFor(prefix, 'background'), 'slideshow');
  }
}
async function chooseVideo(prefix) {
  const r = await dialog.showOpenDialog({
    title: t('Choose a background video'),
    properties: ['openFile'],
    filters: [{ name: 'Video', extensions: ['mp4', 'webm', 'mov', 'm4v'] }]
  });
  if (!r.canceled && r.filePaths[0]) {
    settings[keyFor(prefix, 'videoPath')] = r.filePaths[0];
    setSetting(keyFor(prefix, 'background'), 'video');
  }
}
function backgroundMenu(prefix) {
  const bgKey = keyFor(prefix, 'background');
  const img = settings[keyFor(prefix, 'imagePath')];
  const dir = settings[keyFor(prefix, 'slideshowDir')];
  const vid = settings[keyFor(prefix, 'videoPath')];
  return [
    radio('All wallpapers (changing)', bgKey, 'wallpapers'),
    ...WALLPAPERS.map((w) => radio(w.name, bgKey, `wp:${w.id}`)),
    { type: 'separator' },
    radio('Live (animated)', bgKey, 'live'),
    radio('Ink & smoke', bgKey, 'ink'),
    radio('Nebula', bgKey, 'nebula'),
    radio('Hex grid', bgKey, 'hex'),
    radio('Carbon', bgKey, 'carbon'),
    radio('Plain', bgKey, 'plain'),
    { label: img ? `Image/GIF: ${path.basename(img)}` : 'Image/GIF (sample until you choose one)', type: 'radio', checked: settings[bgKey] === 'image', click: () => setSetting(bgKey, 'image') },
    { label: dir ? `Slideshow: ${path.basename(dir)}` : 'Slideshow (choose a folder first)', type: 'radio', enabled: !!dir, checked: settings[bgKey] === 'slideshow', click: () => setSetting(bgKey, 'slideshow') },
    { label: vid ? `Video: ${path.basename(vid)}` : 'Video (choose a file first)', type: 'radio', enabled: !!vid, checked: settings[bgKey] === 'video', click: () => setSetting(bgKey, 'video') },
    { type: 'separator' },
    { label: t('Choose image or GIF…'), click: () => chooseImage(prefix) },
    { label: t('Choose slideshow folder…'), click: () => chooseSlideshow(prefix) },
    { label: t('Change picture every'), submenu: [[10, '10 seconds'], [30, '30 seconds'], [60, '1 minute'], [120, '2 minutes'], [300, '5 minutes'], [900, '15 minutes'], [3600, '1 hour']].map(([s, l]) => radio(l, 'slideshowSeconds', s)) },
    { label: t('Choose video…'), click: () => chooseVideo(prefix) }
  ];
}

// ---------- tray ----------
function trayIcon() {
  const img = nativeImage.createFromPath(path.join(__dirname, '..', 'assets', 'icon.png'));
  return img.isEmpty() ? img : img.resize({ width: 16, height: 16 });
}
function radio(label, key, value) {
  return { label: t(label), type: 'radio', checked: settings[key] === value, click: () => setSetting(key, value) };
}
function menuTemplate() {
  return [
    { label: t('Settings…'), click: () => openSettings() },
    { label: healthMenuLabel(), click: () => openSettings('health') },
    { type: 'separator' },
    { label: win && !win.isDestroyed() && win.isVisible() && !win.isMinimized() ? t('Hide') : t('Show'), click: () => { if (win && !win.isDestroyed() && win.isVisible() && !win.isMinimized()) win.hide(); else showWidget(); buildTrayMenu(); } },
    { type: 'separator' },
    { label: t('Full screen (on this monitor)'), type: 'checkbox', checked: isFull(), click: (m) => setMode(m.checked ? 'fullscreen' : 'window') },
    { label: t('Start with Windows (startup apps)'), type: 'checkbox', checked: startupEnabled(), click: (m) => setStartup(m.checked) },
    { type: 'separator' },
    {
      label: t('Theme'), submenu: [
        ...Object.entries(THEMES).map(([id, th]) => ({
          label: t(th.name), type: 'radio', checked: settings.theme === id,
          click: () => { settings.theme = id; settings.background = th.wallpaper; saveSettings(); applySettings(); }
        })),
        { label: t('Custom colours (settings file)'), type: 'radio', checked: settings.theme === 'custom', click: () => { setSetting('theme', 'custom'); openSettingsFile(); } }
      ]
    },
    { label: t('Design'), submenu: DESIGNS.map(([id, name]) => radio(name, 'design', id)) },
    {
      label: t('Font'), submenu: [
        radio('Oxanium + Rajdhani', 'fontTheme', 'oxanium'),
        radio('Orbitron + Exo 2', 'fontTheme', 'orbitron'),
        radio('Rajdhani', 'fontTheme', 'rajdhani'),
        radio('Chakra Petch (classic)', 'fontTheme', 'chakra')
      ]
    },
    { label: t('Always on top'), type: 'checkbox', checked: !!settings.alwaysOnTop, click: (m) => setSetting('alwaysOnTop', m.checked) },
    { label: t('Show in taskbar'), type: 'checkbox', checked: !!settings.showInTaskbar, click: (m) => setSetting('showInTaskbar', m.checked) },
    { label: t('Background'), submenu: backgroundMenu('') },
    {
      label: t('Network adapter'), submenu: [
        radio('Auto (busiest)', 'networkAdapter', ''),
        ...lastAdapters.map((n) => radio(n, 'networkAdapter', n))
      ]
    },
    { label: t('Widget size'), submenu: [0.75, 1, 1.25, 1.5, 2].map((z) => radio(`${Math.round(z * 100)}%`, 'zoom', z)) },
    { label: priceMenuLabel(), click: () => openSettings('price') },
    { type: 'separator' },
    { label: t('Hardware acceleration (restart needed)'), type: 'checkbox', checked: settings.hardwareAcceleration !== false, click: (m) => setSetting('hardwareAcceleration', m.checked) },
    { label: t('Edit settings file…'), click: openSettingsFile },
    { label: t('Open log file'), click: () => shell.openPath(logFile) },
    { label: t('Reset energy counters'), click: resetEnergy },
    { label: lhmOk ? 'CPU sensors: connected' : 'CPU sensors: not running', enabled: false },
    { label: t('Set up CPU temperature sensors…'), enabled: process.platform === 'win32', click: runSensorSetup },
    { type: 'separator' },
    { label: t('Quit HUD Monitor'), click: () => app.quit() }
  ];
}
function startupEnabled() {
  try { return !!app.getLoginItemSettings().openAtLogin; } catch (_) { return false; }
}
function setStartup(on) {
  try {
    app.setLoginItemSettings({ openAtLogin: !!on, path: process.execPath });
    log('start with Windows', on);
  } catch (e) { log('setStartup', e); }
  buildTrayMenu();
}
async function askAboutStartup() {
  if (!askStartup || installedBySetup || process.platform !== 'win32' || startupEnabled() || process.env.HUD_SELFTEST) return;
  const r = await dialog.showMessageBox({
    type: 'question',
    buttons: [t('Yes, start with Windows'), t('Not now')],
    defaultId: 0,
    cancelId: 1,
    title: 'HUD Monitor',
    message: t('Start HUD Monitor automatically when Windows starts?'),
    detail: t('It is added to Windows "Startup apps"; you can change it later in Settings or the tray menu.')
  });
  if (r.response === 0) setStartup(true);
}
function buildTrayMenu() {
  if (!tray) return;
  try { tray.setContextMenu(Menu.buildFromTemplate(menuTemplate())); } catch (e) { log('buildTrayMenu', e); }
}
function createTray() {
  try {
    tray = new Tray(trayIcon());
    tray.setToolTip('HUD Monitor');
    tray.on('click', showWidget);
    buildTrayMenu();
    if (firstRun && process.platform === 'win32') {
      tray.displayBalloon({ title: t('HUD Monitor is running'), content: t('Right-click this tray icon (or the gear on the widget) for settings, backgrounds and themes.'), iconType: 'info' });
    }
  } catch (e) {
    log('createTray', e);
  }
}
function openSettingsFile() {
  saveSettings();
  shell.openPath(settingsFile);
}
async function resetEnergy() {
  const r = await dialog.showMessageBox({ type: 'question', buttons: [t('Reset'), t('Cancel')], defaultId: 1, message: t('Reset the energy and cost counters (session, today, month)?') });
  if (r.response === 0 && energy) energy.reset();
}

// ---------- data ----------
function detectDiskNumber() {
  if (process.platform !== 'win32') return;
  const letter = String(settings.diskLetter || 'C').replace(/[^A-Za-z]/g, '').slice(0, 1) || 'C';
  execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', `(Get-Partition -DriveLetter ${letter}).DiskNumber`],
    { windowsHide: true, timeout: 15000 }, (err, out) => {
      const n = parseInt(String(out).trim(), 10);
      if (!err && Number.isFinite(n)) diskNumber = n;
    });
}

function cpuLoadFallback() {
  const cpus = os.cpus();
  const t = cpus.reduce((a, c) => {
    const tot = Object.values(c.times).reduce((x, y) => x + y, 0);
    return { idle: a.idle + c.times.idle, total: a.total + tot };
  }, { idle: 0, total: 0 });
  let load = null;
  if (lastCpuTimes) {
    const dt = t.total - lastCpuTimes.total;
    if (dt > 0) load = 100 * (1 - (t.idle - lastCpuTimes.idle) / dt);
  }
  lastCpuTimes = t;
  return load;
}

async function driveSpace() {
  if (process.env.HUD_SELFTEST_DRIVE) { const d = JSON.parse(process.env.HUD_SELFTEST_DRIVE); return { ...d, usedPct: 100 * (1 - d.freeBytes / d.totalBytes) }; }
  try {
    const root = process.platform === 'win32' ? `${String(settings.diskLetter || 'C')[0]}:\\` : '/';
    const s = await fs.promises.statfs(root);
    const total = s.blocks * s.bsize;
    const free = s.bavail * s.bsize;
    return { totalBytes: total, freeBytes: free, usedPct: total > 0 ? 100 * (1 - free / total) : null };
  } catch (_) {
    return null;
  }
}

// The sensor setup protects LibreHardwareMonitor's web server with a random password and stores it in
// %ProgramData%\HUD Monitor\sensor-auth.json, readable only by administrators and this user.
const sensorAuthFile = path.join(process.env.ProgramData || 'C:\\ProgramData', 'HUD Monitor', 'sensor-auth.json');
let sensorAuth = { header: null, mtime: 0, checked: 0 };
function authHeader() {
  const now = Date.now();
  if (now - sensorAuth.checked < 10000) return sensorAuth.header;
  sensorAuth.checked = now;
  try {
    const st = fs.statSync(sensorAuthFile);
    if (st.mtimeMs !== sensorAuth.mtime) {
      const a = JSON.parse(fs.readFileSync(sensorAuthFile, 'utf8').replace(/^\uFEFF/, ''));
      sensorAuth.header = a.user && a.password ? 'Basic ' + Buffer.from(`${a.user}:${a.password}`, 'utf8').toString('base64') : null;
      sensorAuth.mtime = st.mtimeMs;
    }
  } catch (_) { sensorAuth.header = null; sensorAuth.mtime = 0; }
  return sensorAuth.header;
}
let lhm401Logged = false;
async function fetchLhm() {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), 900);
  try {
    const auth = authHeader();
    const r = await fetch(settings.lhmUrl, { signal: ctrl.signal, headers: auth ? { Authorization: auth } : {} });
    if (r.status === 401) {
      sensorAuth.checked = 0; // re-read the password file next time
      if (!lhm401Logged) { lhm401Logged = true; log('LibreHardwareMonitor wants a password: run "Set up sensors" again'); }
    }
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    lhm401Logged = false;
    return await r.json();
  } finally {
    clearTimeout(t);
  }
}

// watts: what the PC uses now; gridWatts: what it takes from the socket (used for energy and cost).
// Laptops: on battery the discharge rate is measured and nothing comes from the grid; on the charger the
// grid supplies the system plus what goes into the battery.
function wallPower(m) {
  const eff = Math.min(1, Math.max(0.5, Number(settings.psuEfficiency) || 0.9));
  const p = m.psu;
  if (p && p.inVolts > 50 && p.inAmps > 0) return { watts: p.inVolts * p.inAmps, source: 'wall' };
  if (p && p.outWatts > 0) return { watts: p.outWatts / eff, source: 'psu' };
  const bat = m.battery;
  const cpu = m.cpu && m.cpu.power;
  const gpu = m.gpu && m.gpu.power;
  const userBase = Number(settings.idleBaseWatts);
  // the desktop default (45 W) is far too high for a laptop's board, screen and drives
  const base = bat && userBase === DEFAULTS.idleBaseWatts ? 12 : Number.isFinite(userBase) ? userBase : 0;
  const est = Number.isFinite(cpu) || Number.isFinite(gpu) ? ((cpu || 0) + (gpu || 0) + base) / eff : null;
  if (bat && bat.state === 'discharging') {
    const w = Number.isFinite(bat.watts) && bat.watts > 0 ? bat.watts : est;
    return { watts: w, source: 'battery', gridWatts: 0 };
  }
  if (est === null) return { watts: null, source: 'none' };
  const charge = bat && bat.state === 'charging' && Number.isFinite(bat.watts) ? bat.watts / eff : 0;
  return { watts: est + charge, source: 'estimate', gridWatts: est + charge, chargingWatts: charge || undefined };
}

// ---------- sensors (LibreHardwareMonitor) ----------
// Asks whether to include the PawnIO kernel driver, then runs the setup elevated.
async function runSensorSetup() {
  if (process.platform !== 'win32') return;
  const script = sensorScript();
  if (!fs.existsSync(script)) { dialog.showErrorBox('HUD Monitor', `Setup script missing:\n${script}`); return; }
  const choice = await dialog.showMessageBox({
    type: 'question',
    title: t('HUD Monitor · Sensors'),
    message: t('Set up LibreHardwareMonitor for HUD Monitor?'),
    detail: [
      t('It is installed to Program Files (if missing) and started hidden at every logon. Its web server is limited to this PC and protected with a random password.'),
      '',
      t('CPU temperature and voltages also need the PawnIO kernel driver. A kernel driver runs with full system rights; PawnIO is signed and open source. You can remove both again when you uninstall HUD Monitor.')
    ].join('\n'),
    buttons: [t('Set up with driver'), t('Set up without driver'), t('Cancel')],
    defaultId: 0,
    cancelId: 2,
    noLink: true
  });
  if (choice.response === 2) return;
  const driver = choice.response === 0 ? ' -Driver' : '';
  // Opens a UAC prompt, then a PowerShell window that shows what it does.
  const inner = `-NoProfile -ExecutionPolicy Bypass -File "${script}" -Mode install${driver} -Pause`;
  execFile('powershell.exe', ['-NoProfile', '-Command', `Start-Process powershell.exe -Verb RunAs -ArgumentList '${inner.replace(/'/g, "''")}'`], { windowsHide: true }, (err) => {
    if (err) log('sensor setup could not start', String(err.message));
  });
  log('sensor setup started');
  lhmDownSince = Date.now();
}
function kickSensorTask() {
  if (process.platform !== 'win32' || Date.now() - lastSensorKick < 5 * 60 * 1000) return;
  lastSensorKick = Date.now();
  execFile('schtasks.exe', ['/Run', '/TN', 'HUD Monitor Sensors'], { windowsHide: true, timeout: 15000 }, (err) => {
    sensorTaskMissing = !!err;
    if (err) log('sensor task not available — use tray → "Set up CPU temperature sensors…"');
    else log('started LibreHardwareMonitor via scheduled task');
    buildTrayMenu();
  });
}
async function offerSensorSetup() {
  if (settings.sensorPromptShown || lhmOk || process.platform !== 'win32' || process.env.HUD_SELFTEST) return;
  settings.sensorPromptShown = true;
  saveSettings();
  const r = await dialog.showMessageBox({
    type: 'question',
    buttons: [t('Set up now'), t('Later')],
    defaultId: 0,
    cancelId: 1,
    title: 'HUD Monitor',
    message: t('CPU temperature, voltages and PSU power need LibreHardwareMonitor.'),
    detail: t('HUD Monitor can install and configure it for you (admin rights needed once). It then starts hidden in the background at every logon. The next window explains the optional driver.')
  });
  if (r.response === 0) runSensorSetup();
}

async function refreshHistory() {
  if (historyRefreshing || process.platform !== 'win32') return;
  historyRefreshing = true;
  try {
    const events = await readWindowsEvents(log);
    if (events) {
      const prevOpen = intervals && intervals.length && intervals[intervals.length - 1].open ? intervals[intervals.length - 1].start : null;
      rawIntervals = buildIntervals(events);
      applySleeps();
      const nowOpen = intervals.length && intervals[intervals.length - 1].open ? intervals[intervals.length - 1].start : null;
      if (prevOpen && nowOpen && prevOpen !== nowOpen && energy) energy.restartSession(); // woke up / new session
      const c = eventCounts(events);
      log(`event log: ${events.length} events (boot ${c.boot}, off/sleep ${c.off}, wake ${c.wake}, modern standby ${c.standby}), ${intervals.length} on-periods`);
    }
  } finally {
    historyReady = true;
    historyRefreshing = false;
  }
}
// On-time = Windows history minus the sleeps the app saw (covers PCs that log no sleep events).
function applySleeps() {
  intervals = rawIntervals ? subtractGaps(rawIntervals, energy ? energy.data.sleeps : []) : null;
}
function noteSleep(from, to) {
  if (!energy || !energy.markSleep(from, to)) return;
  energy.save();
  applySleeps();
  log(`asleep ${new Date(from).toISOString()} – ${new Date(to).toISOString()} (${Math.round((to - from) / 60000)} min), not counted`);
}
function sessionUptime(model) {
  const last = intervals && intervals.length ? intervals[intervals.length - 1] : null;
  if (last && last.open) return Math.max(0, (Date.now() - last.start) / 1000);
  const osUp = os.uptime(); // includes time asleep
  const psuUp = model.psu && model.psu.uptimeS;
  let up = psuUp > 0 && psuUp < osUp ? psuUp : osUp;
  const wake = energy ? energy.lastWake() : 0;
  if (wake && wake < Date.now()) up = Math.min(up, (Date.now() - wake) / 1000);
  return up;
}

let lhmErrorLogged = false;
async function poll() {
  const pt = Date.now();
  // The timer stood still for a while: the PC was asleep (also when Windows sent no suspend event).
  if (!paused && lastPollAt && pt - lastPollAt > SLEEP_GAP_MS) noteSleep(lastPollAt, pt);
  if (!paused) lastPollAt = pt;
  if (paused) return;
  let model;
  try {
    const json = await fetchLhm();
    model = parse(json, { diskNumber, networkAdapter: settings.networkAdapter, cpuFanName: settings.cpuFanName });
    if (!lhmOk) { lhmOk = true; lhmErrorLogged = false; log('LibreHardwareMonitor connected'); buildTrayMenu(); }
    lhmDownSince = Date.now();
  } catch (e) {
    model = { cpu: null, gpu: null, ram: null, disk: null, net: null, psu: null };
    if (!lhmErrorLogged) { lhmErrorLogged = true; log('LibreHardwareMonitor not reachable at', settings.lhmUrl, String(e && e.message)); }
    if (lhmOk) { lhmOk = false; lhmDownSince = Date.now(); buildTrayMenu(); }
    if (Date.now() - lhmDownSince > 15000) kickSensorTask();
    if (Date.now() - lhmDownSince > 45000 && sensorTaskMissing) offerSensorSetup();
  }

  // GPU and network never depend on LibreHardwareMonitor alone.
  if (smi) model.gpu = mergeGpu(model.gpu, smi.get());
  if (netStats) {
    model.net = mergeNet(model.net, netStats.get(settings.networkAdapter));
  if (!model.battery && batteryStats) model.battery = batteryStats.get();
  if (process.env.HUD_SELFTEST_BATTERY) model.battery = JSON.parse(process.env.HUD_SELFTEST_BATTERY);
    if (!model.adapters || !model.adapters.length) model.adapters = netStats.adapters().map((a) => a.name);
  }

  // Values the OS can give without LibreHardwareMonitor.
  const cpuFallback = cpuLoadFallback();
  if (!model.cpu) model.cpu = { name: os.cpus()[0]?.model?.trim() || 'CPU', load: cpuFallback };
  if (!model.ram) {
    const total = os.totalmem() / 1073741824;
    const free = os.freemem() / 1073741824;
    model.ram = { load: 100 * (1 - free / total), usedGB: total - free, availGB: free, totalGB: total };
  }
  const space = await driveSpace();
  model.drive = { letter: String(settings.diskLetter || 'C')[0].toUpperCase(), ...(space || {}), ...(model.disk || {}) };
  if (space) model.drive.usedPct = space.usedPct;

  const uptimeS = sessionUptime(model);

  const wall = wallPower(model);
  const pNow = price ? price.priceAt() : { eur: Number(settings.pricePerKWh) || 0, source: 'manual', label: '' };
  // Wait (max 15 s) for the Windows history so the session start is right before counting energy.
  const canCount = historyReady || Date.now() - startedAt > 15000;
  const gridW = Number.isFinite(wall.gridWatts) ? wall.gridWatts : wall.watts;
  if (gridW !== null && gridW !== undefined && energy && canCount) energy.tick(gridW, uptimeS);
  model.power = { ...wall, ...(energy ? energy.snapshot() : {}), priceNow: pNow.eur, priceSource: pNow.source, priceLabel: pNow.label, priceMode: settings.priceMode };
  const rateW = Number.isFinite(wall.gridWatts) ? wall.gridWatts : wall.watts;
  model.power.ratePerHourEur = Number.isFinite(rateW) ? (rateW / 1000) * pNow.eur : null;
  if (energy) {
    const h = summarize(intervals, energy.data.days, Date.now(), Number.isFinite(wall.watts) ? wall.watts : 150, pNow.eur);
    model.history = h;
    // Today / month include the estimate for hours the app was not running.
    model.power.todayKWh = h.today.totalKWh;
    model.power.monthKWh = h.month.totalKWh;
    model.power.todayEur = h.today.totalEur;
    model.power.monthEur = h.month.totalEur;
  }
  model.uptimeS = uptimeS;
  model.lhm = lhmOk;
  model.ts = Date.now();

  if (model.net) model.net5 = net5.tick(model.net.downBps, model.net.upBps, Date.now());
  lastPower = { cpu: model.cpu ? model.cpu.power : null, gpu: model.gpu ? model.gpu.power : null };
  if (procs) {
    const showing = (settings.displayMode === 'fullscreen' && win && !win.isDestroyed() && win.isVisible() && !win.isMinimized()) || !!(settingsWin && !settingsWin.isDestroyed());
    procs.setWanted(showing || !!process.env.HUD_SELFTEST);
    model.procs = procs.snapshot(lastPower.cpu, lastPower.gpu, 3);
  }
  try { updateHealth(model); } catch (e) { log('health', e); }
  model.health = healthSum ? { level: healthSum.level, count: healthSum.count, banner: healthSum.banner, shutdown: healthSum.shutdown ? healthSum.shutdown.status : null } : null;
  if (model.adapters && model.adapters.join('|') !== lastAdapters.join('|')) { lastAdapters = model.adapters; buildTrayMenu(); }
  if (win && !win.isDestroyed()) win.webContents.send('stats', model);
}

// ---------- electricity price ----------
function effectiveCountry() {
  const c = String(settings.priceCountry || '').toUpperCase();
  if (c) return c;
  let auto = '';
  try { auto = String(app.getLocaleCountryCode() || '').toUpperCase(); } catch (_) { /* older Electron */ }
  return auto;
}
function priceConfig() {
  return { ...settings, priceCountry: effectiveCountry() };
}
async function fetchJson(url) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 20000);
  try {
    const r = await net.fetch(url, { signal: ctrl.signal, headers: { Accept: 'application/json', 'User-Agent': `HUD-Monitor/${app.getVersion()}` } });
    if (!r.ok) throw new Error(`HTTP ${r.status} from ${new URL(url).host}`);
    return await r.json();
  } finally {
    clearTimeout(timer);
  }
}
function initPrice() {
  price = new PriceService({ file: path.join(dataDir, 'price.json'), fetchJson, log });
  price.configure(priceConfig());
  energy.priceAt = (ms) => price.priceAt(ms).eur;
  price.monthKWh = () => { try { return energy.snapshot().monthKWh || 0; } catch (_) { return 0; } };
  const run = (force) => price.refresh(force).then((changed) => { if (changed) { applySettings(); pushSettingsWindow(); } }).catch((e) => log('price refresh', e));
  run(false);
  setInterval(() => run(false), 10 * 60 * 1000);
  return run;
}
let refreshPrice = () => {};
function priceMenuLabel() {
  const p = price ? price.priceAt() : { eur: Number(settings.pricePerKWh) || 0 };
  const mode = { location: t('country average'), dynamic: t('dynamic'), manual: t('your price') }[settings.currency === 'EUR' ? settings.priceMode : 'manual'] || '';
  return t('Electricity: {price} ({mode})…', { price: money().perKWh(p.eur), mode });
}
// Sets the interface language everywhere in the main process (menus, dialogs, health texts, prices).
let appliedLang = null;
function applyLanguage() {
  const lang = uiLanguage();
  if (lang === appliedLang) return false;
  appliedLang = lang;
  t = i18n.translator(lang);
  const locale = lang === 'fa' ? 'fa-IR-u-ca-persian-nu-latn' : undefined;
  for (const m of [health, killer, require('./procs'), require('./price')]) m.setTranslator(t, locale);
  if (healthRaw) healthEvents = health.eventReport(healthRaw, { sessionStart: currentSessionStart() });
  return true;
}
function uiLanguage() {
  if (settings.language === 'en' || settings.language === 'fa') return settings.language;
  // Windows' display language. getLocale() alone can't be used: it falls back to en-US because the
  // installer only ships Chromium's English and German locale files.
  const langs = [];
  try { langs.push(...(app.getPreferredSystemLanguages() || [])); } catch (_) { /* older Electron */ }
  try { langs.push(app.getSystemLocale() || ''); } catch (_) { /* older Electron */ }
  try { langs.push(app.getLocale() || ''); } catch (_) { /* before ready */ }
  const first = langs.map(String).find(Boolean) || '';
  return /^fa(\b|-|_)/i.test(first) ? 'fa' : 'en';
}
function money() { return currencyFormatter(settings.currency, uiLanguage()); }
// The installer's price page writes resources/install-options.json; apply it once per install.
function importInstallerChoices() {
  try {
    const f = path.join(process.resourcesPath, 'install-options.json');
    if (!fs.existsSync(f)) return null;
    const raw = fs.readFileSync(f, 'utf8').replace(/^\uFEFF/, '');
    const hash = crypto.createHash('sha1').update(raw).digest('hex');
    if (settings.installOptionsHash === hash) return null;
    const o = JSON.parse(raw);
    if (['location', 'dynamic', 'manual'].includes(o.priceMode)) settings.priceMode = o.priceMode;
    if (o.currency && CURRENCIES[String(o.currency).toUpperCase()]) settings.currency = String(o.currency).toUpperCase();
    if (settings.currency !== 'EUR') settings.priceMode = 'manual';
    const p = Number(String(o.pricePerKWh || '').replace(',', '.'));
    if (settings.priceMode === 'manual' && p > 0 && p < 1e7) {
      settings.pricePerKWh = settings.currency === 'EUR' && p > 2 && p < 200 ? p / 100 : p; // "32" in euros means 32 ct
      settings.priceTiers = [{ upTo: null, price: settings.pricePerKWh }];
    }
    settings.installOptionsHash = hash;
    saveSettings();
    log('installer choices applied', o);
    return o;
  } catch (e) { log('install-options', e); return null; }
}

// ---------- system health ----------
function loadHealthState() {
  try { healthState = { ack: {}, notified: {}, ...JSON.parse(fs.readFileSync(healthStateFile, 'utf8')) }; } catch (_) { /* first run */ }
}
function saveHealthState() {
  try {
    const cut = Date.now() - 30 * 86400000;
    for (const m of [healthState.ack, healthState.notified]) for (const k of Object.keys(m)) if (m[k] < cut) delete m[k];
    fs.writeFileSync(healthStateFile, JSON.stringify(healthState));
  } catch (e) { log('health state', e); }
}
function currentSessionStart() {
  const last = intervals && intervals.length ? intervals[intervals.length - 1] : null;
  if (last && last.open) return last.start;
  const wake = energy ? energy.lastWake() : 0;
  return Math.max(Date.now() - os.uptime() * 1000, wake || 0);
}
let healthBusy = false;
async function refreshHealthEvents() {
  if (healthBusy || process.platform !== 'win32') return;
  healthBusy = true;
  try {
    const raw = await health.runPowerShell(health.EVENTS_PS, log, 90000);
    if (raw) {
      healthRaw = raw;
      healthEvents = health.eventReport(raw, { sessionStart: currentSessionStart() });
      log(`health: ${healthEvents.items.length} event groups, last shutdown ${healthEvents.shutdown.status}`);
    }
  } finally { healthBusy = false; }
}
async function refreshHealthDisks() {
  if (process.platform !== 'win32') return;
  const raw = await health.runPowerShell(health.DISKS_PS, log, 60000);
  if (raw) healthDisks = raw;
}
function fallbackVolumes(model) {
  const d = model.drive;
  if (!d || !Number.isFinite(d.totalBytes)) return [];
  return [{ letter: d.letter, label: '', sizeGB: d.totalBytes / 1e9, freeGB: d.freeBytes / 1e9, usedPct: d.usedPct }];
}
function updateHealth(model) {
  const now = Date.now();
  const drives = health.drivesReport(model.drives || [], healthDisks, settings, fallbackVolumes(model));
  const live = [...liveAlerts.check(model, settings, drives, now), ...(procs ? procs.hungItems(now) : [])];
  healthSum = health.summary({ events: healthEvents, live, drives, ack: healthState.ack, now });
  notifyHealth(healthSum, now);
}
function healthMenuLabel() {
  if (!healthSum) return t('System health: checking…');
  if (healthSum.level === 'ok') return t('System health: no problems');
  return t('System health: {n} to look at…', { n: healthSum.count });
}
let lastHealthMenu = '';
function notifyHealth(sum, now) {
  const label = healthMenuLabel();
  if (label !== lastHealthMenu) { lastHealthMenu = label; buildTrayMenu(); }
  if (settings.alertNotify === false || process.env.HUD_SELFTEST) return;
  let changed = false;
  for (const i of sum.items) {
    if (i.acked || i.level === 'info') continue;
    const prev = healthState.notified[i.key];
    let due = false;
    if (i.kind === 'live') due = !prev || prev < i.since;          // once per time it goes over the limit
    else if (i.kind === 'event') due = i.sinceBoot && (!prev || prev < i.last);
    else due = !prev;                                              // drive problems: once
    if (!due) continue;
    healthState.notified[i.key] = i.kind === 'live' ? i.since : i.last || now;
    changed = true;
    notifyTimes = notifyTimes.filter((x) => now - x < 60000);
    if (notifyTimes.length >= 3) continue;                          // never spam
    notifyTimes.push(now);
    const text = i.key === 'event:shutdown' || i.key === 'event:crash' ? (sum.banner && sum.banner.key === i.key ? sum.banner.text : i.title) : i.title;
    showNotification(text, [i.detail, i.hint].filter(Boolean).join('\n'), i.level);
  }
  if (changed) saveHealthState();
}
function showNotification(title, body, level) {
  try {
    if (Notification.isSupported()) {
      const n = new Notification({ title: `HUD Monitor · ${title}`, body: String(body || '').slice(0, 250), silent: level !== 'critical', icon: path.join(__dirname, '..', 'assets', 'icon.png'), urgency: level === 'critical' ? 'critical' : 'normal' });
      n.on('click', () => openSettings('health'));
      n.show();
      return;
    }
  } catch (e) { log('notification', e); }
  try { if (tray) tray.displayBalloon({ title: `HUD Monitor · ${title}`, content: String(body || '').slice(0, 200), iconType: level === 'critical' ? 'error' : 'warning' }); } catch (_) { /* no tray */ }
}
function ackHealth(key) {
  const now = Date.now();
  if (!healthSum) return;
  for (const i of healthSum.items) if (key === 'all' || key === i.key) healthState.ack[i.key] = Math.max(now, i.last || 0);
  saveHealthState();
}

// ---------- end task ----------
let endBusy = false;
function selfPids() {
  const s = new Set([process.pid]);
  try { for (const m of app.getAppMetrics()) s.add(m.pid); } catch (_) { /* old Electron */ }
  return [...s];
}
async function endTask(target, parent) {
  if (!procs || endBusy || !target || typeof target !== 'object') return { ok: false, busy: endBusy };
  const pid = Number(target.pid);
  const name = typeof target.name === 'string' ? target.name.slice(0, 120) : '';
  let pids = [];
  if (target.group && name) pids = procs.pidsOf(name);
  if (!pids.length && Number.isInteger(pid) && pid > 0) pids = [pid];
  if (!pids.length) return { ok: false };
  endBusy = true;
  try {
    const hung = Number.isInteger(pid) ? procs.hung.get(pid) : null;
    const auto = !!process.env.HUD_SELFTEST_AUTOCONFIRM;
    const owner = parent && !parent.isDestroyed() ? parent : undefined;
    const ui = {
      confirm: async (o) => {
        if (auto) { log('end task confirm', o.message); return true; }
        const r = await dialog.showMessageBox(owner, { type: o.type || 'warning', title: t('HUD Monitor · End task'), message: o.message, detail: o.detail || '', buttons: [o.ok || 'OK', t('Cancel')], defaultId: 1, cancelId: 1, noLink: true });
        return r.response === 0;
      },
      info: async (o) => {
        if (auto) { log('end task info', o.message, o.detail || ''); return; }
        await dialog.showMessageBox(owner, { type: o.type || 'info', title: t('HUD Monitor · End task'), message: o.message, detail: o.detail || '', buttons: [t('OK')], noLink: true });
      }
    };
    const r = await killer.endProcesses({ pids, label: name || `PID ${pid}`, selfPids: selfPids(), hungFor: hung ? Date.now() - hung.first + 5000 : 0, ui, log });
    if (r.ok) for (const p of pids) procs.hung.delete(p);
    return r;
  } catch (e) {
    log('end task', e);
    return { ok: false, error: String(e.message || e) };
  } finally {
    endBusy = false;
  }
}
function parseTarget(arg) {
  let t = arg;
  if (typeof t === 'string') { try { t = JSON.parse(t); } catch (_) { return null; } }
  if (!t || typeof t !== 'object') return null;
  return { pid: Number.isInteger(Number(t.pid)) ? Number(t.pid) : undefined, name: typeof t.name === 'string' ? t.name.slice(0, 120) : '', group: !!t.group };
}

// ---------- settings window ----------
const BG_FIXED = ['wallpapers', 'live', 'ink', 'nebula', 'hex', 'carbon', 'plain', 'image', 'slideshow', 'video'];
const SCHEMA = {
  displayMode: ['enum', ['fullscreen', 'window']],
  theme: ['enum', [...Object.keys(THEMES), 'custom']],
  design: ['enum', DESIGNS.map((d) => d[0])],
  fontTheme: ['enum', ['oxanium', 'orbitron', 'rajdhani', 'chakra']],
  background: ['bg'],
  slideshowSeconds: ['num', 5, 86400],
  accent: ['color'], accent2: ['color'],
  zoom: ['num', 0.5, 2],
  alwaysOnTop: ['bool'], showInTaskbar: ['bool'], hardwareAcceleration: ['bool'],
  networkAdapter: ['str', 120], diskLetter: ['re', /^[A-Za-z]$/],
  psuEfficiency: ['num', 0.5, 1], idleBaseWatts: ['num', 0, 600],
  lhmUrl: ['re', /^https?:\/\/[^\s]{3,200}$/],
  priceMode: ['enum', ['location', 'dynamic', 'manual']],
  priceCountry: ['re', /^([A-Z]{2})?$/], priceZone: ['enum', ['', ...ZONES.map((z) => z[0])]],
  priceSurchargeCt: ['num', -50, 200], priceVatPct: ['num', 0, 50],
  pricePerKWh: ['num', 0, 1e7], priceNightEnabled: ['bool'], priceNightPerKWh: ['num', 0, 1e7],
  currency: ['enum', Object.keys(CURRENCIES)], language: ['enum', ['auto', 'en', 'fa']],
  priceManualKind: ['enum', ['flat', 'daynight', 'tiered']], priceTiers: ['tiers'], priceTierHomeKWh: ['num', 0, 1e6],
  priceNightFrom: ['re', /^([01]?\d|2[0-3]):[0-5]\d$/], priceNightTo: ['re', /^([01]?\d|2[0-3]):[0-5]\d$/],
  alertsEnabled: ['bool'], alertNotify: ['bool'],
  alertCpuTemp: ['num', 50, 110], alertGpuTemp: ['num', 50, 110], alertRamPct: ['num', 50, 100],
  alertDiskPct: ['num', 50, 100], alertDriveTemp: ['num', 40, 100], alertWearPct: ['num', 10, 100]
};
function validSetting(key, v) {
  const s = SCHEMA[key];
  if (!s) return { ok: false };
  const [type, a, b] = s;
  if (type === 'bool') return { ok: typeof v === 'boolean', v };
  if (type === 'num') { const n = Number(typeof v === 'string' ? v.replace(',', '.') : v); return { ok: Number.isFinite(n) && n >= a && n <= b, v: n }; }
  if (type === 'enum') return { ok: a.includes(v), v };
  if (type === 'str') return { ok: typeof v === 'string' && v.length <= a, v };
  if (type === 're') return { ok: typeof v === 'string' && a.test(v), v: key === 'diskLetter' ? v.toUpperCase() : v };
  if (type === 'color') return { ok: typeof v === 'string' && /^#[0-9a-fA-F]{6}$/.test(v), v };
  if (type === 'tiers') {
    if (!Array.isArray(v) || v.length < 1 || v.length > 10) return { ok: false };
    const out = [];
    let last = 0;
    for (let i = 0; i < v.length; i++) {
      const x = v[i] || {};
      const price = Number(String(x.price).replace(',', '.'));
      const isLast = i === v.length - 1;
      const upTo = isLast ? null : Number(String(x.upTo).replace(',', '.'));
      if (!Number.isFinite(price) || price < 0 || price > 1e7) return { ok: false };
      if (!isLast && (!Number.isFinite(upTo) || upTo <= last)) return { ok: false };
      out.push({ upTo, price });
      if (!isLast) last = upTo;
    }
    return { ok: true, v: out };
  }
  if (type === 'bg') return { ok: typeof v === 'string' && (BG_FIXED.includes(v) || (v.startsWith('wp:') && WALLPAPERS.some((w) => w.id === v.slice(3)))), v };
  return { ok: false };
}
function applyPatch(patch) {
  const errors = {};
  const changed = [];
  for (const [k, raw] of Object.entries(patch || {})) {
    const r = validSetting(k, raw);
    if (!r.ok) { errors[k] = 'Invalid value'; continue; }
    if (JSON.stringify(settings[k]) !== JSON.stringify(r.v)) { settings[k] = r.v; changed.push(k); }
  }
  // Picking a theme also picks the wallpaper made for it (as in the tray menu), unless a background came with it.
  if (changed.includes('theme') && THEMES[settings.theme] && !('background' in (patch || {}))) {
    settings.background = THEMES[settings.theme].wallpaper;
  }
  if (changed.length) {
    saveSettings();
    if (changed.includes('displayMode')) { const m = settings.displayMode; settings.displayMode = m === 'window' ? 'fullscreen' : 'window'; setMode(m); }
    if (changed.includes('diskLetter')) detectDiskNumber();
    if (changed.some((k) => k.startsWith('price') || k === 'currency')) { price.configure(priceConfig()); refreshPrice(false); }
    if (changed.includes('language')) { applyLanguage(); if (settingsWin && !settingsWin.isDestroyed()) settingsWin.setTitle(t('HUD Monitor — Settings')); }
    if (changed.includes('language') || changed.includes('currency')) buildTrayMenu();
    applySettings();
  }
  return { errors, changed };
}
function publicSettings() {
  const { x, y, lastCenter, installOptionsHash, ...rest } = settings;
  return { ...rest, priceCountryEffective: effectiveCountry() };
}
function settingsPayload() {
  return {
    settings: publicSettings(),
    meta: {
      version: app.getVersion(),
      platform: process.platform,
      themes: Object.entries(THEMES).map(([id, th]) => ({ id, name: th.name, accent: th.accent, accent2: th.accent2, wallpaper: th.wallpaper })),
      designs: DESIGNS.map(([id, name]) => ({ id, name })),
      wallpapers: WALLPAPERS,
      currencies: Object.entries(CURRENCIES).map(([code, c]) => ({ code, name: c.name, sym: c.sym, symFa: c.symFa || c.sym })),
      language: uiLanguage(),
      countries: Object.entries(COUNTRIES).map(([code, name]) => ({ code, name })).sort((a, b) => a.name.localeCompare(b.name)),
      zones: ZONES.map(([id, name]) => ({ id, name })),
      countryZone: COUNTRY_ZONE,
      adapters: lastAdapters,
      startup: startupEnabled(),
      lhmOk,
      installedBySetup,
      files: { settings: settingsFile, log: logFile, image: settings.imagePath, slideshow: settings.slideshowDir, video: settings.videoPath }
    },
    price: price ? price.status() : null,
    health: healthSum ? { ...healthSum, items: healthSum.items.map((i) => ({ ...i })) } : null,
    energy: energy ? energy.snapshot() : null,
    procs: procs ? { ...(procs.snapshot(lastPower.cpu, lastPower.gpu, 3, 40) || {}), hung: procs.hungItems(Date.now(), 0), platform: process.platform } : null
  };
}
function pushSettingsWindow() {
  if (settingsWin && !settingsWin.isDestroyed()) settingsWin.webContents.send('cfg:update', settingsPayload());
}
function openSettings(tab) {
  if (settingsWin && !settingsWin.isDestroyed()) {
    if (tab) settingsWin.webContents.send('cfg:tab', tab);
    if (settingsWin.isMinimized()) settingsWin.restore();
    settingsWin.show(); settingsWin.focus();
    return;
  }
  nativeTheme.themeSource = 'dark';
  const d = currentDisplay().workArea;
  const w = Math.min(1060, d.width - 40), h = Math.min(760, d.height - 40);
  settingsWin = new BrowserWindow({
    width: w, height: h, x: Math.round(d.x + (d.width - w) / 2), y: Math.round(d.y + (d.height - h) / 2),
    minWidth: 760, minHeight: 520, show: false, backgroundColor: '#0d0e14', title: t('HUD Monitor — Settings'),
    autoHideMenuBar: true, icon: path.join(__dirname, '..', 'assets', 'icon.png'),
    webPreferences: { preload: path.join(__dirname, 'settings-preload.js'), contextIsolation: true, sandbox: true }
  });
  settingsWin.removeMenu();
  settingsWin.loadFile(path.join(__dirname, '..', 'renderer', 'settings.html'), { hash: tab || '' }).catch((e) => log('settings load', e));
  settingsWin.once('ready-to-show', () => settingsWin.show());
  settingsWin.webContents.on('console-message', (_e, level, message) => { if (level >= 2) log('settings:', message); });
  settingsWin.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  settingsWin.webContents.on('will-navigate', (e) => e.preventDefault());
  settingsWin.on('closed', () => { settingsWin = null; });
}
async function settingsAction(name, arg) {
  const prefix = '';
  switch (name) {
    case 'chooseImage': await chooseImage(prefix); break;
    case 'chooseSlideshow': await chooseSlideshow(prefix); break;
    case 'chooseVideo': await chooseVideo(prefix); break;
    case 'setStartup': setStartup(!!arg); break;
    case 'setupSensors': runSensorSetup(); break;
    case 'openLog': shell.openPath(logFile); break;
    case 'openSettingsFile': openSettingsFile(); break;
    case 'resetEnergy': await resetEnergy(); break;
    case 'refreshPrice': await refreshPrice(true); break;
    case 'refreshHealth': await Promise.all([refreshHealthEvents(), refreshHealthDisks()]); break;
    case 'ack': ackHealth(String(arg || 'all')); break;
    case 'eventViewer': if (process.platform === 'win32') execFile('eventvwr.exe', ['/c:System'], { windowsHide: false }, () => {}); break;
    case 'kill': { const tgt = parseTarget(arg); if (tgt) { const r = await endTask(tgt, settingsWin); return { ...settingsPayload(), endResult: r }; } break; }
    case 'storageSettings': shell.openExternal('ms-settings:storagesense').catch(() => {}); break;
    default: return { error: 'unknown action' };
  }
  if (energy && healthSum) { /* fresh numbers for the reply */ }
  return settingsPayload();
}

// ---------- app ----------
function start() {
  log(`start v${app.getVersion()} electron ${process.versions.electron} ${process.platform} ${os.release()}${installedBySetup ? ' (installed)' : ' (portable)'}`);
  if (process.platform === 'win32') app.setAppUserModelId('local.hud-monitor');
  loadSettings();
  applyLanguage();
  const installChoice = importInstallerChoices();
  loadHealthState();
  procs = new ProcStats({ log });
  procs.startHung();
  energy = new EnergyMeter(path.join(dataDir, 'energy.json'));
  refreshPrice = initPrice();
  if (installChoice && installChoice.priceMode === 'dynamic') setTimeout(() => openSettings('price'), 2500);
  setTimeout(refreshHealthEvents, 20000);
  setTimeout(refreshHealthDisks, 30000);
  setInterval(refreshHealthEvents, 10 * 60 * 1000);
  setInterval(refreshHealthDisks, 30 * 60 * 1000);
  smi = new NvidiaSmi(log); smi.start();
  startedAt = Date.now();
  refreshHistory();
  setInterval(refreshHistory, 15 * 60 * 1000);
  netStats = new NetStats(log); if (!process.env.HUD_SELFTEST_PROCS) netStats.start(); // screenshot runs use recorded data only
  batteryStats = new BatteryStats(log); if (!process.env.HUD_SELFTEST_PROCS) batteryStats.start();
  detectDiskNumber();
  createWindow();
  createTray();

  fs.watchFile(settingsFile, { interval: 1500 }, () => {
    if (selfWrite) return;
    const before = JSON.stringify(settings);
    loadSettings();
    if (JSON.stringify(settings) !== before) { if (applyLanguage()) buildTrayMenu(); detectDiskNumber(); if (price) { price.configure(priceConfig()); refreshPrice(false); } applySettings(); pushSettingsWindow(); }
  });

  for (const ev of ['display-added', 'display-removed', 'display-metrics-changed']) {
    screen.on(ev, () => buildTrayMenu());
  }

  // Stop sampling while the PC sleeps.
  powerMonitor.on('suspend', () => { paused = true; suspendAt = Date.now(); if (energy) { energy.pause(); energy.save(); } });
  powerMonitor.on('resume', () => {
    paused = false;
    const now = Date.now();
    // Asleep from the suspend (or the last sample before it) until now.
    const from = suspendAt && lastPollAt ? Math.min(suspendAt, lastPollAt) : suspendAt || lastPollAt;
    if (from) noteSleep(from, now);
    suspendAt = 0;
    lastPollAt = now;
    detectDiskNumber();
    // New power-on session after waking: re-read the event log before counting again.
    if (process.platform === 'win32') { historyReady = false; startedAt = Date.now(); setTimeout(refreshHistory, 5000); setTimeout(refreshHealthEvents, 60000); }
    refreshPrice(false);
    if (energy) energy.restartSession();
  });

  // A slideshow folder may get new pictures: re-read it now and then.
  setInterval(() => {
    if (settings.background === 'slideshow') applySettings();
  }, 10 * 60 * 1000);

  ipcMain.on('set-mode', (_e, mode) => setMode(mode === 'window' ? 'window' : 'fullscreen'));
  ipcMain.on('minimize', () => minimizeWidget());
  ipcMain.on('open-menu', () => {
    if (win && !win.isDestroyed()) Menu.buildFromTemplate(menuTemplate()).popup({ window: win });
  });
  ipcMain.on('open-settings', (_e, tab) => openSettings(typeof tab === 'string' ? tab.slice(0, 20) : undefined));
  ipcMain.on('health-ack', (_e, key) => { ackHealth(typeof key === 'string' ? key.slice(0, 200) : 'all'); pushSettingsWindow(); });
  const trusted = (e) => [win, settingsWin].some((w) => w && !w.isDestroyed() && e.sender === w.webContents);
  ipcMain.handle('proc-kill', (e, target) => {
    if (!trusted(e)) return null;
    const tgt = parseTarget(target);
    return tgt ? endTask(tgt, BrowserWindow.fromWebContents(e.sender)) : null;
  });
  const fromSettings = (e) => settingsWin && !settingsWin.isDestroyed() && e.sender === settingsWin.webContents;
  ipcMain.handle('cfg:get', (e) => (fromSettings(e) ? settingsPayload() : null));
  ipcMain.handle('cfg:set', (e, patch) => {
    if (!fromSettings(e) || !patch || typeof patch !== 'object') return null;
    const r = applyPatch(patch);
    return { ...settingsPayload(), errors: r.errors };
  });
  ipcMain.handle('cfg:action', (e, name, arg) => (fromSettings(e) ? settingsAction(String(name), arg) : null));
  setInterval(pushSettingsWindow, 3000);

  poll();
  pollTimer = setInterval(poll, 1000);
  setTimeout(askAboutStartup, 3000);

  // The installer writes the Run entry itself; re-save it through Electron so the tray checkbox matches.
  if (process.platform === 'win32' && installedBySetup) {
    execFile('reg.exe', ['query', 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run', '/v', 'local.hud-monitor'], { windowsHide: true }, (err) => {
      if (!err) { try { app.setLoginItemSettings({ openAtLogin: true, path: process.execPath }); } catch (_) { /* ignore */ } buildTrayMenu(); }
    });
  }
  setInterval(() => energy && energy.save(), 30000);

  // Developer self-test: HUD_SELFTEST=out.png captures the window(s) after a few polls.
  if (process.env.HUD_SELFTEST_SETTINGS) setTimeout(() => openSettings('general'), 1500);
  if (process.env.HUD_SELFTEST_PROCS && procs) {
    // recorded process sample instead of the live sampler
    const sample = JSON.parse(fs.readFileSync(process.env.HUD_SELFTEST_PROCS, 'utf8'));
    procs.platform = 'fixture';
    procs.stopStats();
    const feed = () => procs.ingest({ ...sample, t: Date.now(), p: sample.p.map((r) => [r[0], r[1], r[2] * (0.85 + Math.random() * 0.3), r[3]]) });
    feed();
    setInterval(feed, 2500);
  }
  if (process.env.HUD_SELFTEST_ONTIME) {
    rawIntervals = buildIntervals(JSON.parse(fs.readFileSync(process.env.HUD_SELFTEST_ONTIME, 'utf8')));
    applySleeps();
    historyReady = true;
  }
  if (process.env.HUD_SELFTEST_HUNG && procs) procs.ingestHung(JSON.parse(process.env.HUD_SELFTEST_HUNG), Date.now() - 40000);
  if (process.env.HUD_SELFTEST_EVENTS) {
    // feed a recorded event-log JSON instead of PowerShell
    try { healthRaw = JSON.parse(fs.readFileSync(process.env.HUD_SELFTEST_EVENTS, 'utf8')); healthEvents = health.eventReport(healthRaw, { sessionStart: Date.now() - 3600000 }); } catch (e) { log('selftest events', e); }
  }
  if (process.env.HUD_SELFTEST) {
    setTimeout(async () => {
      try {
        const img = await win.webContents.capturePage();
        fs.writeFileSync(process.env.HUD_SELFTEST, img.toPNG());
        if (process.env.HUD_SELFTEST_KILL) {
          const victim = Number(process.env.HUD_SELFTEST_KILL);
          const a = await endTask({ name: 'sleep', pid: victim, group: true }, win);
          const b = await endTask({ pid: process.pid }, win);
          log('selftest kill', JSON.stringify({ victim: a, self: b, victimAlive: killer.alive(victim) }));
        }
        if (process.env.HUD_SELFTEST_IPC && settingsWin) {
          const r = await settingsWin.webContents.executeJavaScript(`Promise.all([window.cfg.set({ alertCpuTemp: 500, lhmUrl: 'javascript:alert(1)', theme: 'nope' }), window.cfg.set({ priceMode: 'manual', pricePerKWh: '0,29', priceNightEnabled: true, priceNightFrom: '23:00', priceNightTo: '07:00' }), window.cfg.set({ theme: 'abyss' })]).then((r) => JSON.stringify({ errors: r[0].errors, mode: r[1].settings.priceMode, kwh: r[1].settings.pricePerKWh, now: r[1].price.eurPerKWh, bg: r[2].settings.background, cpu: r[2].settings.alertCpuTemp }))`);
          log('selftest ipc', r);
        }
        if (process.env.HUD_SELFTEST_SETTINGS && settingsWin) {
          for (const tab of String(process.env.HUD_SELFTEST_SETTINGS_TABS || 'general').split(',')) {
            settingsWin.webContents.send('cfg:tab', tab);
            await new Promise((r) => setTimeout(r, 700));
            const scroll = Number(process.env[`HUD_SELFTEST_SCROLL_${tab}`]);
            if (scroll) { await settingsWin.webContents.executeJavaScript(`document.getElementById('main').scrollTop = ${scroll}`); await new Promise((r) => setTimeout(r, 300)); }
            const s = await settingsWin.webContents.capturePage();
            fs.writeFileSync(process.env.HUD_SELFTEST_SETTINGS.replace('%s', tab), s.toPNG());
          }
        }
      } catch (e) { log('selftest', e); }
      app.quit();
    }, Number(process.env.HUD_SELFTEST_MS) || 9000);
  }
}

// Installer helper: give the Start-menu shortcut our AppUserModelID so Windows shows notifications.
const aumidArg = process.argv.indexOf('--set-shortcut-aumid');
if (aumidArg > 0 && process.argv[aumidArg + 1]) {
  app.whenReady().then(() => {
    try {
      const lnk = process.argv[aumidArg + 1];
      const ok = shell.writeShortcutLink(lnk, fs.existsSync(lnk) ? 'update' : 'create', { target: process.execPath, appUserModelId: 'local.hud-monitor', description: 'HUD Monitor' });
      log('shortcut AUMID', lnk, ok);
    } catch (e) { log('shortcut AUMID', e); }
    app.exit(0);
  });
} else if (!app.requestSingleInstanceLock()) {
  // Another copy is already running: it will bring its widget to the front.
  app.quit();
} else {
  // Recreate the widget if it was closed, then bring it forward.
  app.on('second-instance', () => showWidget());
  app.whenReady().then(start).catch((e) => {
    log('start failed', e);
    dialog.showErrorBox('HUD Monitor could not start', `${e && e.message}\n\nDetails: ${logFile}`);
  });
  app.on('window-all-closed', (e) => e.preventDefault && e.preventDefault()); // keep running in the tray
  app.on('child-process-gone', (_e, d) => log('child process gone', d));
  app.on('before-quit', () => {
    if (procs) procs.stop();
    if (batteryStats) batteryStats.stop();
    clearInterval(pollTimer);
    if (smi) smi.stop();
    if (netStats) netStats.stop();
    if (energy) energy.save();
    saveSettings();
    log('quit');
  });
}
