'use strict';
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { parse } = require('../src/lhm');
const { EnergyMeter } = require('../src/energy');
const fixture = JSON.parse(JSON.stringify(require('./fixture')));

const m = parse(fixture, { diskNumber: 0 });
console.log(JSON.stringify(m, null, 1));

assert.strictEqual(m.cpu.temp, 48.25);
assert.strictEqual(m.cpu.load, 3.4);
assert.strictEqual(m.cpu.clock, 4434.1);
assert.strictEqual(m.cpu.power, 74.2);
assert.strictEqual(m.cpu.volt, 1.331);
assert.strictEqual(m.cpu.fan, 2350, 'pump header preferred for the CPU cooler');
assert.strictEqual(m.cpu.pump, 2350);
assert.deepStrictEqual(m.cpu.fans.map((f) => f.name), ['CPU Fan', 'Fan #3', 'W_PUMP+']);
assert.strictEqual(m.gpu.hotspot, 37);
assert.strictEqual(m.gpu.memLoad, 9);
assert.strictEqual(m.gpu.volt, 0.8);
assert.strictEqual(m.disk.activity, 4);
assert.deepStrictEqual(m.adapters, ['vEthernet (Default Switch)', 'Ethernet']);
assert.strictEqual(parse(fixture, { cpuFanName: 'CPU Fan' }).cpu.fan, 539, 'cpuFanName override');
assert.strictEqual(m.gpu.temp, 29);
assert.strictEqual(m.gpu.load, 0);
assert.strictEqual(m.gpu.power, 12.4);
assert.strictEqual(m.gpu.vramTotal, 11.99);
assert.strictEqual(m.gpu.fan, 0);
assert.strictEqual(m.ram.load, 19);
assert.ok(Math.abs(m.ram.totalGB - 32) < 0.01);
assert.strictEqual(m.disk.name, 'Samsung SSD 980 PRO 1TB');
assert.strictEqual(m.disk.temp, 38);
assert.strictEqual(m.disk.writeBps, 6300000);
assert.strictEqual(m.net.name, 'Ethernet', 'busiest adapter wins over virtual switch');
assert.strictEqual(m.net.downBps, 1240000);
assert.strictEqual(m.psu.outWatts, 128);
assert.strictEqual(m.psu.inVolts, null, 'NaN becomes null');
assert.strictEqual(m.psu.uptimeS, 11524);

// disk number selection + adapter override
assert.strictEqual(parse(fixture, { diskNumber: 1 }).disk.name, 'Crucial P3 Plus 2TB');
assert.strictEqual(parse(fixture, { networkAdapter: 'vEthernet' }).net.name, 'vEthernet (Default Switch)');
// German-locale fallback when RawValue is missing
const old = { Text: 'Sensor', Children: [{ Text: 'CPU', HardwareId: '/amdcpu/0', Children: [{ Text: 'CPU Total', Type: 'Load', SensorId: '/amdcpu/0/load/0', Value: '12,5 %' }] }] };
assert.strictEqual(parse(old).cpu.load, 12.5);

// energy: 100 W for one hour of 1 s ticks = 100 Wh (+ backfill)
const file = path.join(os.tmpdir(), `energy-${Date.now()}.json`);
const e = new EnergyMeter(file);
let t = 1_800_000_000_000;
e.tick(100, 3600, t); // one hour before widget start → 100 Wh estimated
for (let i = 0; i < 3600; i++) { t += 1000; e.tick(100, 3600 + i + 1, t); }
let s = e.snapshot();
assert.ok(Math.abs(s.sessionKWh - 0.2) < 1e-6, 'session kWh ' + s.sessionKWh);
assert.ok(Math.abs(s.sessionEstimatedKWh - 0.1) < 1e-6);
// a 10-minute gap (sleep) counts at most 5 s
t += 600000; e.tick(100, 7800, t);
assert.ok(e.snapshot().sessionKWh - 0.2 < 0.0002);
e.data.lastSave = t; e.dirty = true; fs.writeFileSync(file, JSON.stringify(e.data));
// restart in the same power-on session: resumes, fills a 60 s gap
const e2 = new EnergyMeter(file);
t += 60000;
e2.tick(120, 7860, t);
s = e2.snapshot();
assert.ok(s.sessionKWh > 0.2 && s.sessionKWh < 0.205, 'resumed ' + s.sessionKWh);
fs.unlinkSync(file);
console.log('\nALL TESTS PASSED');

// ---- legacy data.json (no HardwareId / SensorId / RawValue, German decimals) ----
const { valueWithUnit } = require('../src/lhm');
assert.strictEqual(valueWithUnit('1,330 V', 'Voltage'), 1.33);
assert.strictEqual(valueWithUnit('4434,1 MHz', 'Clock'), 4434.1);
assert.strictEqual(valueWithUnit('1,2 MB/s', 'Throughput'), 1.2 * 1048576);
assert.strictEqual(valueWithUnit('1432 MB', 'Data'), 1432 / 1024);
const L = (Text, Value) => ({ Text, Value, Min: '', Max: '', Children: [] });
const legacy = { Text: 'Sensor', Children: [{ Text: 'PC', ImageURL: 'images_icon/computer.png', Children: [
  { Text: 'AMD Ryzen 7 7700X', ImageURL: 'images_icon/cpu.png', Children: [
    { Text: 'Temperatures', ImageURL: 'images_icon/temperature.png', Children: [L('Core (Tctl/Tdie)', '48,3 °C')] },
    { Text: 'Load', ImageURL: 'images_icon/load.png', Children: [L('CPU Total', '3,4 %')] }] },
  { Text: 'NVIDIA GeForce RTX 4070 SUPER', ImageURL: 'images_icon/nvidia.png', Children: [
    { Text: 'Temperatures', Children: [L('GPU Core', '29,0 °C')] },
    { Text: 'Load', Children: [L('GPU Core', '0,0 %')] },
    { Text: 'Powers', Children: [L('GPU Package', '12,4 W')] }] },
  { Text: 'Ethernet', ImageURL: 'images_icon/nic.png', Children: [
    { Text: 'Throughput', Children: [L('Upload Speed', '82,0 KB/s'), L('Download Speed', '1,2 MB/s')] },
    { Text: 'Data', Children: [L('Data Uploaded', '0,6 GB'), L('Data Downloaded', '4,8 GB')] }] }
] }] };
const lm = parse(legacy);
assert.strictEqual(lm.cpu.temp, 48.3);
assert.strictEqual(lm.cpu.load, 3.4);
assert.strictEqual(lm.gpu.temp, 29);
assert.strictEqual(lm.gpu.power, 12.4);
assert.strictEqual(lm.net.name, 'Ethernet');
assert.ok(Math.abs(lm.net.downBps - 1.2 * 1048576) < 1);
assert.strictEqual(lm.net.downGB, 4.8);
console.log('LEGACY FORMAT TESTS PASSED');

// ---- GPU / network fallbacks ----
const { mergeGpu, mergeNet, NetStats } = require('../src/fallbacks');
const smiG = { name: 'NVIDIA GeForce RTX 4070 SUPER', load: 37, temp: 41, clock: 2617, power: 186, vramUsed: 5.2, vramTotal: 11.9, fanPct: 30, memLoad: 12 };
assert.strictEqual(mergeGpu(null, smiG).load, 37, 'smi used when LHM has no GPU');
assert.strictEqual(mergeGpu({ name: 'x', load: null, temp: null }, smiG).source, 'nvidia-smi');
const mg = mergeGpu({ name: 'LHM GPU', load: 50, temp: 60, fan: null }, smiG);
assert.strictEqual(mg.load, 50, 'LHM wins when present');
assert.strictEqual(mg.fanPct, 30, 'missing fan filled from smi');
const ns = new NetStats(() => {});
ns.update([{ name: 'vEthernet (WSL)', desc: 'Hyper-V Virtual Ethernet Adapter', r: 9e9, s: 9e9 }, { name: 'Ethernet', desc: 'Realtek', r: 1e9, s: 1e8 }], 1000);
ns.update([{ name: 'vEthernet (WSL)', desc: 'Hyper-V Virtual Ethernet Adapter', r: 9e9, s: 9e9 }, { name: 'Ethernet', desc: 'Realtek', r: 1e9 + 2e6, s: 1e8 + 1e5 }], 3000);
ns.rates.forEach((r) => { r.ts = Date.now(); });
assert.strictEqual(ns.get('').name, 'Ethernet', 'virtual adapters skipped');
assert.strictEqual(ns.get('').downBps, 1e6);
assert.strictEqual(ns.get('wsl').name, 'vEthernet (WSL)', 'explicit choice wins');
assert.strictEqual(mergeNet(null, ns.get('')).source, 'os');
assert.strictEqual(mergeNet({ name: 'LHM', downBps: 5 }, ns.get('')).name, 'LHM');
console.log('FALLBACK TESTS PASSED');

// ---- Windows on-time history ----
const { buildIntervals, summarize } = require('../src/history');
const T = (s) => new Date(s).toISOString();
const ev = [
  { p: 'Microsoft-Windows-Kernel-General', id: 12, t: T('2026-11-09T08:00:00') },          // Mon boot
  { p: 'Microsoft-Windows-Kernel-Power', id: 42, t: T('2026-11-09T12:00:00') },            // sleep
  { p: 'Microsoft-Windows-Kernel-Power', id: 107, t: T('2026-11-09T13:00:00') },           // wake
  { p: 'Microsoft-Windows-Power-Troubleshooter', id: 1, t: T('2026-11-09T13:00:05'), x: T('2026-11-09T12:00:00') }, // same wake
  { p: 'Microsoft-Windows-Kernel-General', id: 13, t: T('2026-11-09T18:00:00') },          // shutdown
  { p: 'Microsoft-Windows-Kernel-General', id: 12, t: T('2026-11-10T09:00:00') },          // Tue boot
  { p: 'Microsoft-Windows-Kernel-General', id: 12, t: T('2026-11-10T20:00:00') },          // boot after crash
  { p: 'EventLog', id: 6008, t: T('2026-11-10T20:00:30'), x: T('2026-11-10T11:00:00') },  // crash happened 11:00
  { p: 'Microsoft-Windows-Kernel-Power', id: 42, t: T('2026-11-10T23:00:00') },
  { p: 'Microsoft-Windows-Kernel-General', id: 12, t: T('2026-11-13T22:00:00') }           // Fri evening, still on
];
const nowT = new Date('2026-11-14T02:00:00').getTime(); // Sat 02:00, session crosses midnight
const iv = buildIntervals(ev, nowT);
const hrs = iv.map((x) => (x.end - x.start) / 3600000);
assert.deepStrictEqual(hrs, [4, 5, 2, 3, 4], 'intervals ' + JSON.stringify(hrs));
assert.ok(iv[2].crash && iv[4].open);
const daysMap = { '2026-11-13': { wh: 400, s: 7200 }, '2026-11-14': { wh: 400, s: 7200 } }; // app measured 2 h + 2 h at 200 W
const sum = summarize(iv, daysMap, nowT, 150);
assert.ok(Math.abs(sum.avgW - 200) < 1e-9, 'avg from measurements');
assert.ok(Math.abs(sum.week.onH - 18) < 1e-9, 'week on-hours ' + sum.week.onH);   // 4+5+2+3+4
assert.ok(Math.abs(sum.today.onH - 2) < 1e-9);
assert.ok(Math.abs(sum.week.measuredKWh - 0.8) < 1e-9);
assert.ok(Math.abs(sum.week.estimatedKWh - (18 - 4) * 0.2) < 1e-9, 'untracked 14 h at 200 W');
assert.strictEqual(sum.days7.length, 7);
assert.strictEqual(sum.days7[6].label, 'Sa');
assert.strictEqual(sum.sessionStart, new Date('2026-11-13T22:00:00').getTime());
const noWin = summarize(null, daysMap, nowT, 150);
assert.strictEqual(noWin.week.estimatedKWh, 0, 'no estimate without Windows history');

// energy meter: spans split at midnight
const f2 = path.join(os.tmpdir(), `energy2-${Date.now()}.json`);
const em = new EnergyMeter(f2);
const t0 = new Date('2026-11-13T23:00:00').getTime();
em.tick(100, 3600, t0 + 3600000 * 2); // started 01:00 next day? uptime 1h → from 00:00 to 01:00
em.addSpan(new Date('2026-11-13T23:30:00').getTime(), new Date('2026-11-14T00:30:00').getTime(), 120);
assert.ok(Math.abs(em.data.days['2026-11-13'].wh - 60) < 1e-6, 'half hour before midnight');
assert.ok(Math.abs(em.data.days['2026-11-14'].s - (3600 + 1800)) < 1e-6);
console.log('HISTORY TESTS PASSED');

// ---- 5-minute internet windows ----
const { Net5 } = require('../src/net5');
const n5 = new Net5();
let tt = new Date('2026-11-17T10:03:00').getTime();
let snap;
for (let i = 0; i <= 600; i++) { snap = n5.tick(2e6, 1e5, tt); tt += 1000; } // 10:03:00 → 10:13:00 at 2 MB/s down
assert.strictEqual(snap.history.length, 2, 'two finished windows (10:00-10:05 partial, 10:05-10:10)');
assert.ok(snap.history[0].partial && !snap.history[1].partial);
assert.ok(Math.abs(snap.last.downMBps - 2) < 1e-9 && Math.abs(snap.last.upMBps - 0.1) < 1e-9);
assert.ok(Math.abs(snap.last.downMB - 600) < 1e-6, '300 s × 2 MB/s');
assert.strictEqual(new Date(snap.last.start).getMinutes(), 5);
assert.ok(snap.current && Math.abs(snap.current.downMBps - 2) < 1e-9);

// ---- bundled wallpapers ----
const fs2 = require('fs'), path2 = require('path');
for (const id of ['circuit', 'worldmap', 'energy', 'vortex']) {
  for (const suf of ['.jpg']) {
    const f = path2.join(__dirname, '../renderer/wallpapers', id + suf);
    assert.ok(fs2.statSync(f).size > 50000, f);
  }
}
const mainSrc = fs2.readFileSync(path2.join(__dirname, '../src/main.js'), 'utf8');
assert.ok(!/mswall/.test(mainSrc), 'Microsoft wallpapers removed');
for (const d of ['hud', 'glass', 'neon', 'minimal']) assert.ok(mainSrc.includes(`['${d}',`), d);
console.log('NET5 + WALLPAPER TESTS PASSED');

// =====================================================================
// 1.7: price engine
// =====================================================================
const os2 = require('os');
const { PriceService, parseEurostat, parseSpot, eurostatUrl } = require('../src/price');
{
  // JSON-stat 2.0 shaped like Eurostat nrg_pc_204 with one geo and four periods (newest has no value yet)
  const js = {
    version: '2.0', class: 'dataset', updated: '2026-10-30T23:00:00+0100',
    id: ['freq', 'product', 'nrg_cons', 'unit', 'tax', 'currency', 'geo', 'time'],
    size: [1, 1, 1, 1, 1, 1, 1, 4],
    dimension: { time: { category: { index: { '2024-S2': 0, '2025-S1': 1, '2025-S2': 2, '2026-S1': 3 } } } },
    value: { 0: 0.3943, 1: 0.3812, 2: 0.3790 }
  };
  const r = parseEurostat(js);
  assert.strictEqual(r.period, '2025-S2');
  assert.strictEqual(r.value, 0.379);
  assert.ok(eurostatUrl('GR').includes('geo=EL'), 'Greece is EL at Eurostat');
  assert.throws(() => parseEurostat({ id: ['time'], size: [1], dimension: { time: { category: { index: { a: 0 } } } }, value: {} }));

  // Energy-Charts v1
  const t0 = Date.UTC(2026, 10, 20, 0, 0) / 1000;
  const v1 = parseSpot({ unix_seconds: [t0, t0 + 900, t0 + 1800], price: [100, 80, null], unit: 'EUR / MWh', license_info: 'CC BY 4.0 Bundesnetzagentur | SMARD.de' });
  assert.strictEqual(v1.points.length, 2);
  assert.strictEqual(v1.points[0][1], 0.1);
  assert.strictEqual(v1.stepMin, 15);
  assert.ok(v1.license.includes('SMARD'));
  // Energy-Charts v2 envelope
  const v2 = parseSpot({ unit: 'EUR/MWh', interval_minutes: 60, data: [{ timestamp: '2026-11-20T00:00:00Z', values: { price: 90 } }, { timestamp: '2026-11-20T01:00:00Z', values: { price: -5 } }] });
  assert.strictEqual(v2.stepMin, 60);
  assert.strictEqual(v2.points[1][1], -0.005);
  assert.throws(() => parseSpot({ unit: 'DKK / MWh', unix_seconds: [t0], price: [500] }), /DKK/);

  const tmp = path.join(os2.tmpdir(), `price-${process.pid}.json`);
  try { fs.unlinkSync(tmp); } catch (_) { /* none */ }
  let now = new Date(2026, 10, 20, 14, 7).getTime(); // local 14:07
  const calls = [];
  let failSpot = false;
  const fetchJson = async (url) => {
    calls.push(url);
    if (url.includes('eurostat')) return js;
    if (failSpot) throw new Error('offline');
    const d = new Date(now); const start = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime() / 1000;
    const secs = [], price = [];
    for (let i = 0; i < 48 * 4; i++) { secs.push(start + i * 900); price.push(i >= 52 && i < 64 ? 20 : 100); } // 13:00–16:00 cheap
    return { unix_seconds: secs, price, unit: 'EUR / MWh' };
  };
  const ps = new PriceService({ file: tmp, fetchJson, now: () => now });

  // manual with a night rate across midnight
  ps.configure({ priceMode: 'manual', pricePerKWh: '0,32', priceNightEnabled: true, priceNightPerKWh: 0.25, priceNightFrom: '22:00', priceNightTo: '06:00' });
  assert.strictEqual(ps.priceAt(new Date(2026, 10, 20, 12, 0).getTime()).eur, 0.32, 'comma decimal accepted');
  assert.strictEqual(ps.priceAt(new Date(2026, 10, 20, 23, 30).getTime()).eur, 0.25);
  assert.strictEqual(ps.priceAt(new Date(2026, 10, 21, 5, 59).getTime()).eur, 0.25);
  assert.strictEqual(ps.priceAt(new Date(2026, 10, 21, 6, 0).getTime()).source, 'manual');

  // location: offline fallback for Germany, then Eurostat
  ps.configure({ priceMode: 'location', priceCountry: 'DE', pricePerKWh: 0.30 });
  assert.strictEqual(ps.priceAt().eur, 0.37);
  assert.strictEqual(ps.priceAt().source, 'builtin');
  (async () => {
    assert.ok(await ps.refresh());
    assert.strictEqual(ps.priceAt().eur, 0.379);
    assert.strictEqual(ps.priceAt().source, 'eurostat');
    assert.ok(!ps.needsEurostat(), 'cached for a week');
    // country without built-in value and no data → manual price
    ps.configure({ priceMode: 'location', priceCountry: 'XX', pricePerKWh: 0.30 });
    assert.strictEqual(ps.priceAt().source, 'fallback');

    // dynamic: exchange × VAT + fees
    ps.configure({ priceMode: 'dynamic', priceCountry: 'DE', priceSurchargeCt: 18, priceVatPct: 19 });
    assert.ok(await ps.refresh());
    const p = ps.priceAt(now);
    assert.strictEqual(p.source, 'spot');
    assert.ok(Math.abs(p.eur - (0.02 * 1.19 + 0.18)) < 1e-9, `14:07 is cheap: ${p.eur}`);
    assert.ok(Math.abs(ps.priceAt(new Date(2026, 10, 20, 18, 0).getTime()).eur - (0.1 * 1.19 + 0.18)) < 1e-9);
    const st = ps.status();
    assert.ok(st.curve.length === 192 && st.cheapest);
    assert.strictEqual(new Date(st.cheapest.start).getHours(), 14, 'cheapest 3 h starts now (inside the cheap block)');
    // offline later: keeps working from the cache and backs off
    failSpot = true;
    now += 7 * 3600000;
    const before = calls.length;
    await ps.refresh();
    assert.ok(ps.errors.spot && ps.errors.spot.includes('offline'));
    await ps.refresh();
    assert.strictEqual(calls.filter((c) => c.includes('energy-charts')).length, calls.slice(0, before).filter((c) => c.includes('energy-charts')).length + 1, 'backs off after a failure');
    assert.strictEqual(ps.priceAt(now).source, 'spot', 'still inside the cached 48 h');
    // persisted
    const ps2 = new PriceService({ file: tmp, fetchJson, now: () => now });
    ps2.configure({ priceMode: 'dynamic', priceCountry: 'DE' });
    assert.strictEqual(ps2.priceAt(now).source, 'spot');
    fs.unlinkSync(tmp);
    console.log('PRICE TESTS PASSED');
  })().catch((e) => { console.error(e); process.exit(1); });
}

// =====================================================================
// 1.7: cost per slice in the energy meter + summarize in €
// =====================================================================
{
  const { EnergyMeter } = require('../src/energy');
  const { summarize } = require('../src/history');
  const f = path.join(os2.tmpdir(), `energy-${process.pid}.json`);
  try { fs.unlinkSync(f); } catch (_) { /* none */ }
  const em = new EnergyMeter(f);
  // night (before 06:00) costs 0.20, day 0.40
  em.priceAt = (ms) => (new Date(ms).getHours() < 6 ? 0.2 : 0.4);
  const t0 = new Date(2026, 10, 20, 5, 0).getTime();
  em.tick(1000, 3600, t0 + 3600000); // started 05:00, app at 06:00: 1 kWh estimated in the night
  assert.ok(Math.abs(em.data.sessionEur - 0.2) < 1e-9, `night hour costs 0.20 € (${em.data.sessionEur})`);
  for (let i = 1; i <= 3600; i++) em.tick(1000, 3600 + i, t0 + 3600000 + i * 1000); // one day-time hour
  const snap = em.snapshot(t0 + 2 * 3600000);
  assert.ok(Math.abs(snap.sessionKWh - 2) < 1e-6);
  assert.ok(Math.abs(snap.sessionEur - 0.6) < 1e-6, `1 kWh night + 1 kWh day = 0.60 € (${snap.sessionEur})`);
  const day = em.data.days['2026-11-20'];
  assert.ok(Math.abs(day.eur - 0.6) < 1e-6);
  // summarize uses the stored € and prices old days without € at the average paid
  const days = { '2026-11-19': { wh: 1000, s: 3600 }, '2026-11-20': day };
  const h = summarize(null, days, t0 + 2 * 3600000, 200, 0.5);
  assert.ok(Math.abs(h.today.totalEur - 0.6) < 1e-6);
  assert.ok(Math.abs(h.avgPrice - 0.3) < 1e-6, 'average paid = 0.60 € / 2 kWh');
  assert.ok(Math.abs(h.week.totalEur - (0.6 + 1 * 0.3)) < 1e-6);
  const h0 = summarize(null, { '2026-11-20': { wh: 500, s: 100 } }, t0, 200, null);
  assert.strictEqual(h0.today.totalEur, null, 'no price known at all → no € figure');
  try { fs.unlinkSync(f); } catch (_) { /* none */ }
  console.log('ENERGY COST TESTS PASSED');
}

// =====================================================================
// 1.7: system health
// =====================================================================
{
  const H = require('../src/health');
  const boot = Date.UTC(2026, 10, 20, 7, 12);
  const iso = (ms) => new Date(ms).toISOString();
  const ev = (t, p, id, l, extra = {}) => ({ t: iso(t), p, id, l, r: 1, m: '', d: [], ...extra });
  const raw = {
    boot: iso(boot),
    events: [
      ev(boot + 60000, 'Microsoft-Windows-Kernel-Power', 41, 1, { d: ['0', '0', '0', '0'] }),
      ev(boot + 75000, 'EventLog', 6008, 2, { x: iso(boot - 9 * 3600000) }),
      ev(boot - 2 * 86400000, 'Microsoft-Windows-WHEA-Logger', 19, 3),
      ev(boot - 1 * 86400000, 'Microsoft-Windows-WHEA-Logger', 19, 3),
      ev(boot + 3600000, 'Display', 4101, 3, { m: 'Display driver nvlddmkm stopped responding and has successfully recovered.' }),
      ev(boot - 86400000, 'Microsoft-Windows-DistributedCOM', 10016, 2), // noise: ignored
      ev(boot + 100, 'Service Control Manager', 7000, 2, { d: ['SomeOldService'] }),
      ev(boot - 10 * 86400000, 'disk', 7, 2) // older than 7 days
    ]
  };
  const r = H.eventReport(raw, { now: boot + 2 * 3600000 });
  assert.strictEqual(r.shutdown.status, 'unexpected');
  assert.strictEqual(r.shutdown.at, boot - 9 * 3600000, 'time of the crash from 6008');
  const keys = r.items.map((i) => i.key);
  assert.ok(!keys.some((k) => k.includes('10016')), 'DCOM noise ignored');
  assert.ok(!keys.some((k) => k.includes('disk')), 'older than 7 days ignored');
  const sd = r.items.find((i) => i.key === 'event:shutdown');
  assert.strictEqual(sd.count, 1, '41 + 6008 are one incident');
  assert.ok(sd.sinceBoot);
  const whea = r.items.find((i) => i.eventId === 19);
  assert.strictEqual(whea.count, 2);
  assert.ok(!whea.sinceBoot);
  assert.ok(/Curve Optimizer/.test(whea.hint));
  assert.strictEqual(r.items[0].level, 'critical', 'sorted by severity');
  assert.ok(r.items.find((i) => i.title === 'A service failed to start').detail.includes('SomeOldService'));

  // blue screen: 1001 + 41 with a bugcheck → one crash item with the stop code
  const raw2 = { boot: iso(boot), events: [
    ev(boot + 50000, 'Microsoft-Windows-Kernel-Power', 41, 1, { d: ['292', '0', '0', '0'] }),
    ev(boot + 90000, 'Microsoft-Windows-WER-SystemErrorReporting', 1001, 2, { m: 'The computer has rebooted from a bugcheck.  The bugcheck was: 0x00000124 (0x0000000000000000, 0xffffb00c4e1a2028, 0x00000000be000000, 0x00000000800400a1).' })
  ] };
  const r2 = H.eventReport(raw2, { now: boot + 3600000 });
  assert.strictEqual(r2.shutdown.status, 'crash');
  assert.strictEqual(r2.shutdown.stop.hex, '0x00000124');
  assert.ok(!r2.items.some((i) => i.key === 'event:shutdown'), 'merged into the crash');
  const crash = r2.items.find((i) => i.key === 'event:crash');
  assert.strictEqual(crash.stop.name, 'WHEA_UNCORRECTABLE_ERROR');
  assert.ok(/PBO|EXPO/.test(crash.hint));
  // clean boot
  assert.strictEqual(H.eventReport({ boot: iso(boot), events: [] }, { now: boot + 1000 }).shutdown.status, 'clean');
  // single event object (ConvertTo-Json unwraps arrays of one)
  assert.strictEqual(H.eventReport({ boot: iso(boot), events: ev(boot + 1000, 'disk', 7, 2) }, { now: boot + 2000 }).items[0].title, 'Bad block on a disk');

  // live limits: hold time and hysteresis
  const la = new H.LiveAlerts();
  const cfg = { ...H.ALERT_DEFAULTS };
  let t = 0;
  const step = (temp) => { t += 1000; return la.check({ cpu: { temp } }, cfg, [], t); };
  for (let i = 0; i < 19; i++) assert.strictEqual(step(91).length, 0, 'not before 20 s');
  let a = step(91); a = step(92);
  assert.strictEqual(a.length, 1);
  assert.strictEqual(a[0].level, 'warning');
  assert.strictEqual(step(96)[0].level, 'critical');
  assert.strictEqual(step(87).length, 1, 'stays on between limit-5 and limit');
  assert.strictEqual(step(84).length, 0, 'clears below limit - 5');
  assert.strictEqual(la.check({}, { alertsEnabled: false }, [], t).length, 0);

  // drives: LHM SMART + Windows verdict + volumes
  const lhmDrives = require('../src/lhm').parse(require('./fixture.js')).drives;
  const d990 = lhmDrives.find((d) => /980/.test(d.name));
  assert.strictEqual(d990.wearPct, 3);
  assert.strictEqual(d990.spare, 100);
  assert.strictEqual(d990.writtenGB, 18200);
  const ps = { disks: [{ n: '0', name: 'Samsung SSD 980 PRO 1TB', health: 'Healthy', size: 1e12 }, { n: '1', name: 'Crucial P3 Plus 2TB', health: 'Warning', size: 2e12 }],
    volumes: [{ disk: '0', letter: 'C', label: 'Windows', size: 1e12, free: 0.05e12 }, { disk: '1', letter: 'D', label: 'Data', size: 2e12, free: 1.5e12 }] };
  const drives = H.drivesReport(lhmDrives, ps, { alertWearPct: 80 });
  const c = drives.find((d) => /980/.test(d.name));
  assert.strictEqual(c.volumes[0].letter, 'C');
  assert.ok(Math.abs(c.volumes[0].usedPct - 95) < 1e-9);
  assert.strictEqual(c.level, 'ok');
  const wd = drives.find((d) => /P3 Plus/.test(d.name));
  assert.strictEqual(wd.level, 'warning');
  const worn = H.drivesReport([{ name: 'Old SSD', wearPct: 101, spare: 5, spareThreshold: 10 }], null, {});
  assert.strictEqual(worn[0].level, 'critical');
  assert.strictEqual(worn[0].problems.length, 2);
  const vAlerts = new H.LiveAlerts().check({}, cfg, drives, 1);
  assert.ok(vAlerts.some((x) => x.key === 'live:volume:C' && /95 % full/.test(x.title)), 'C: 95 % full alert');

  // summary: banner priority and acknowledgement
  const s1 = H.summary({ events: r, live: [], drives: [], ack: {}, now: boot + 2 * 3600000 });
  assert.strictEqual(s1.level, 'critical');
  assert.strictEqual(s1.banner.key, 'event:shutdown');
  assert.ok(/^Unexpected shutdown/.test(s1.banner.text));
  const ack = { 'event:shutdown': boot + 2 * 3600000 };
  const s2 = H.summary({ events: r, live: [], drives: [], ack, now: boot + 2 * 3600000 });
  assert.notStrictEqual(s2.banner && s2.banner.key, 'event:shutdown', 'acknowledged crash leaves the banner');
  assert.strictEqual(s2.level, 'warning', 'WHEA 19 + GPU reset remain');
  const all = {}; for (const i of s1.items) all[i.key] = boot + 3 * 3600000;
  const s3 = H.summary({ events: r, live: [], drives: [], ack: all, now: boot + 3 * 3600000 });
  assert.strictEqual(s3.level, 'ok');
  assert.strictEqual(s3.banner, null);
  // a live critical outranks everything; live items can't be acknowledged away
  const live = [{ key: 'live:cpu-temp', kind: 'live', level: 'critical', title: 'CPU is hot: 97 °C', last: 1, since: 1, count: 1 }];
  const s4 = H.summary({ events: r, live, drives: [], ack: { ...all, 'live:cpu-temp': 9e15 }, now: boot });
  assert.strictEqual(s4.banner.key, 'live:cpu-temp');
  assert.ok(s4.banner.live);
  assert.strictEqual(H.stopCode(0x116).name, 'VIDEO_TDR_FAILURE');
  console.log('HEALTH TESTS PASSED');
}

// =====================================================================
// 1.8: processes and end task
// =====================================================================
{
  const P = require('../src/procs');
  const K = require('../src/killer');
  assert.deepStrictEqual(P.parseGpuInstance('pid_4321_luid_0x00000000_0x0000D1B2_phys_0_eng_3_engtype_VideoDecode'), { pid: 4321, type: 'VideoDecode' });
  assert.deepStrictEqual(P.rows([1, 'a', 2, 3]), [[1, 'a', 2, 3]], 'PowerShell single row unwrapped');
  // a Windows sample: 16 threads; chrome ×3, blender, ollama on the GPU
  const sample = {
    t: Date.now(), cores: 16,
    p: [[100, 'chrome', 32, 400e6], [101, 'chrome', 16, 300e6], [102, 'chrome', 0, 200e6], [200, 'blender', 480, 3e9], [300, 'ollama_llama_server', 16, 9e9], [0, 'Idle', 1500, 0], [400, 'Idle', 1, 0]],
    g: [['pid_300_luid_0x0_0x1_phys_0_eng_0_engtype_Compute 0', 70], ['pid_300_luid_0x0_0x1_phys_0_eng_1_engtype_Compute 0', 20], ['pid_100_luid_0x0_0x1_phys_0_eng_0_engtype_3D', 4], ['pid_100_luid_0x0_0x1_phys_0_eng_5_engtype_VideoDecode', 6]],
    m: [['pid_300_luid_0x0_0x1_phys_0', 12e9], ['pid_100_luid_0x0_0x1_phys_0', 300e6]]
  };
  const per = P.perProcess(sample, 16);
  assert.ok(!per.some((p) => p.name === 'Idle'), 'Idle ignored');
  assert.strictEqual(per.find((p) => p.pid === 200).cpu, 30, '480 % of one thread on 16 threads = 30 %');
  assert.strictEqual(per.find((p) => p.pid === 300).gpu, 90, 'engines of one type add up');
  assert.strictEqual(per.find((p) => p.pid === 100).gpu, 6, 'busiest engine type counts');
  const groups = P.attributePower(P.groupByName(per), 150, 300);
  const chrome = groups.find((g) => g.key === 'chrome');
  assert.strictEqual(chrome.count, 3);
  assert.strictEqual(chrome.cpu, 3);
  assert.strictEqual(chrome.ram, 900e6);
  assert.strictEqual(chrome.topPid, 100);
  const blender = groups.find((g) => g.key === 'blender');
  assert.ok(Math.abs(blender.watts - (30 / 34) * 150) < 1e-9, 'CPU power shared by CPU use');
  const oll = groups.find((g) => g.key === 'ollama_llama_server');
  assert.ok(Math.abs(oll.watts - ((1 / 34) * 150 + (90 / 96) * 300)) < 1e-9, 'GPU power shared by GPU use');
  assert.deepStrictEqual(P.topBy(groups, 'cpu').map((x) => x.name), ['blender', 'chrome', 'ollama_llama_server']);
  assert.deepStrictEqual(P.topBy(groups, 'ram').map((x) => x.name), ['ollama_llama_server', 'blender', 'chrome']);
  assert.deepStrictEqual(P.topBy(groups, 'gpu').map((x) => x.name), ['ollama_llama_server', 'chrome']);
  assert.strictEqual(P.topBy(groups, 'power')[0].name, 'ollama_llama_server');
  assert.deepStrictEqual(P.attributePower(P.groupByName(per), null, null).map((g) => g.watts), [0, 0, 0], 'no power data → no estimate');

  // ProcStats: snapshot + not-responding tracking
  let now = 1_000_000;
  const ps = new P.ProcStats({ platform: 'test', now: () => now });
  assert.strictEqual(ps.snapshot(1, 1), null, 'nothing before the first sample');
  ps.ingest({ ...sample, t: now });
  const snap = ps.snapshot(150, 300, 3, 10);
  assert.strictEqual(snap.top.cpu[0].name, 'blender');
  assert.strictEqual(snap.all.length, 3);
  assert.deepStrictEqual(ps.pidsOf('Chrome').sort(), [100, 101, 102]);
  ps.ingestHung([555, 'Photoshop', 'Untitled-1 @ 100%'], now);
  assert.strictEqual(ps.hungItems(now + 5000).length, 0, 'short stalls are not reported');
  const hi = ps.hungItems(now + 12000);
  assert.strictEqual(hi.length, 1);
  assert.strictEqual(hi[0].kill.pid, 555);
  assert.ok(/Photoshop/.test(hi[0].title) && /17 s/.test(hi[0].detail));
  ps.ingestHung([], now + 13000);
  assert.strictEqual(ps.hungItems(now + 20000).length, 0, 'recovered → gone');
  now += 60000;
  assert.strictEqual(ps.snapshot(1, 1), null, 'stale data is not shown');
  // hung item reaches the banner with its kill target
  const H = require('../src/health');
  const s = H.summary({ events: null, live: hi, drives: [], ack: {}, now });
  assert.deepStrictEqual(s.banner.kill, { pid: 555, name: 'Photoshop' });
  assert.ok(s.banner.text.startsWith('Not responding: Photoshop'));

  // classification
  const c1 = K.classify({ pid: 700, name: 'csrss.exe', path: 'C:\\Windows\\System32\\csrss.exe', session: 0 }, {});
  assert.ok(c1.block && /part of Windows/.test(c1.block));
  assert.ok(K.classify({ pid: 4, name: 'System' }).block);
  assert.ok(/HUD Monitor itself/.test(K.classify({ pid: 42, name: 'HUD Monitor.exe' }, { selfPids: [42] }).block));
  const c2 = K.classify({ pid: 900, name: 'explorer.exe', path: 'C:\\Windows\\explorer.exe', session: 1, owner: 'M' }, { windir: 'C:\\Windows' });
  assert.ok(!c2.block && c2.warnings.some((w) => /taskbar/.test(w)) && c2.warnings.some((w) => /part of Windows/.test(w)));
  const c3 = K.classify({ pid: 901, name: 'SomeService.exe', path: 'C:\\Program Files\\X\\svc.exe', session: 0, owner: 'SYSTEM' }, { windir: 'C:\\Windows' });
  assert.ok(c3.service && c3.warnings.some((w) => /administrator/.test(w)));
  const c4 = K.classify({ pid: 902, name: 'blender.exe', path: 'C:\\Program Files\\Blender\\blender.exe', session: 1, owner: 'M' }, { windir: 'C:\\Windows', hungFor: 30000 });
  assert.deepStrictEqual(c4.warnings, ['It has not responded for about 30 s.']);

  // the real flow on this machine (Linux): a child process, cancelled, then confirmed
  const { spawn: sp } = require('child_process');
  (async () => {
    const child = sp(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' }); // works on Windows and Linux
    await new Promise((r) => setTimeout(r, 200));
    const asked = [];
    const ui = (answer) => ({ confirm: async (o) => { asked.push(o.message); return answer; }, info: async (o) => { asked.push(`info:${o.message}`); } });
    let r = await K.endProcesses({ pids: [child.pid], label: 'test process', ui: ui(false) });
    assert.ok(r.cancelled && K.alive(child.pid), 'Cancel leaves it running');
    r = await K.endProcesses({ pids: [child.pid], label: 'test process', ui: ui(true) });
    assert.ok(r.ok && r.ended === 1, JSON.stringify(r));
    assert.ok(!K.alive(child.pid) || (await new Promise((res) => child.on('exit', () => res(true)))), 'ended');
    r = await K.endProcesses({ pids: [process.pid], label: 'node', selfPids: [process.pid], ui: ui(true) });
    assert.ok(r.blocked, 'own process refused');
    r = await K.endProcesses({ pids: [999999], label: 'ghost', ui: ui(true) });
    assert.ok(r.ok && asked.includes('info:ghost has already closed.'));
    console.log('PROCESS TESTS PASSED');
  })().catch((e) => { console.error(e); process.exit(1); });
}

// 1.8.1: adapter setting "Ethernet" must not pick "vEthernet (Default Switch)"
{
  const { parse } = require('../src/lhm');
  const fx = JSON.parse(JSON.stringify(require('./fixture.js')));
  // make the virtual switch the busier one, so only the name decides
  const walk = (n) => { if (n.SensorId === '/nic/{AAA}/data/3') n.RawValue = 999; (n.Children || []).forEach(walk); };
  walk(fx);
  assert.strictEqual(parse(fx, { networkAdapter: 'Ethernet' }).net.name, 'Ethernet');
  assert.strictEqual(parse(fx, { networkAdapter: 'vEther' }).net.name, 'vEthernet (Default Switch)');
  console.log('ADAPTER TESTS PASSED');
}

// =====================================================================
// 1.9: laptop battery, currencies, tiers
// =====================================================================
{
  const { parse } = require('../src/lhm');
  const { parseWinBattery } = require('../src/fallbacks');
  const fx = JSON.parse(JSON.stringify(require('./fixture.js')));
  fx.Children[0].Children.push({ Text: 'Battery', HardwareId: '/battery/DELL-ABC_1', ImageURL: 'images_icon/battery.png', Children: [
    { Text: 'Levels', Children: [{ Text: 'Charge Level', Type: 'Level', SensorId: '/battery/DELL-ABC_1/level/0', RawValue: 64, Value: '64 %' }, { Text: 'Degradation Level', Type: 'Level', SensorId: '/battery/DELL-ABC_1/level/1', RawValue: 12, Value: '12 %' }] },
    { Text: 'Powers', Children: [{ Text: 'Discharge Rate', Type: 'Power', SensorId: '/battery/DELL-ABC_1/power/0', RawValue: 23.5, Value: '23.5 W' }] },
    { Text: 'Times', Children: [{ Text: 'Remaining Time (Estimated)', Type: 'TimeSpan', SensorId: '/battery/DELL-ABC_1/timespan/0', RawValue: 7800, Value: '2:10:00' }] }
  ] });
  const b = parse(fx).battery;
  assert.strictEqual(b.level, 64);
  assert.strictEqual(b.state, 'discharging');
  assert.strictEqual(b.watts, 23.5);
  assert.strictEqual(b.onAC, false);
  assert.strictEqual(b.remainingS, 7800);
  assert.strictEqual(parse(require('./fixture.js')).battery, null, 'desktops have no battery');
  const w = parseWinBattery({ name: 'DELL', level: 81, status: 1, runMin: 95, online: false, charging: false, discharging: true, chargeRate: 0, dischargeRate: 17800, full: 42000, design: 56000 });
  assert.strictEqual(w.state, 'discharging');
  assert.strictEqual(w.watts, 17.8);
  assert.strictEqual(w.remainingS, 5700);
  assert.ok(Math.abs(w.wearPct - 25) < 1e-9);
  const ac = parseWinBattery({ level: 100, runMin: 71582788, online: true, charging: false, discharging: false });
  assert.strictEqual(ac.state, 'idle');
  assert.strictEqual(ac.remainingS, null, '71582788 = unknown');
  assert.strictEqual(parseWinBattery({ none: true }), null);

  const C = require('../renderer/currency.js');
  assert.strictEqual(C.formatter('EUR').money(0.411), '41.1 ct');
  assert.strictEqual(C.formatter('EUR').money(20.183), '20.18 €');
  assert.strictEqual(C.formatter('USD').money(3.5), '$3.50');
  assert.strictEqual(C.formatter('USD').perKWh(0.164), '16.4¢/kWh');
  assert.strictEqual(C.formatter('IRT', 'fa').money(12345.4), '12,345 تومان');
  assert.strictEqual(C.formatter('IRR').perKWh(1500), '1,500 IRR/kWh');
  assert.strictEqual(C.formatter('XYZ').code, 'EUR', 'unknown currency falls back to EUR');

  const { PriceService } = require('../src/price');
  const ps = new PriceService({ file: path.join(require('os').tmpdir(), `tiers-${process.pid}.json`), fetchJson: async () => { throw new Error('offline'); } });
  ps.configure({ currency: 'IRT', priceMode: 'location', priceManualKind: 'tiered', priceTiers: [{ upTo: 200, price: 150 }, { upTo: null, price: 900 }, { upTo: 100, price: 80 }], priceTierHomeKWh: 150 });
  assert.strictEqual(ps.cfg.mode, 'manual', 'non-euro currencies always use the manual price');
  ps.monthKWh = () => 30;
  assert.strictEqual(ps.priceAt(new Date(2026, 10, 2, 12).getTime()).eur, 80, 'day 2: 150 × 1/30 + 30 kWh → tier 1');
  const late = ps.priceAt(new Date(2026, 10, 29, 12).getTime());
  assert.strictEqual(late.eur, 150, 'day 29: ~173 kWh → tier 2');
  assert.strictEqual(late.tier, 1);
  ps.monthKWh = () => 400;
  assert.strictEqual(ps.priceAt(new Date(2026, 10, 15).getTime()).eur, 900, 'above the last limit');
  ps.configure({ currency: 'EUR', priceMode: 'manual', priceNightEnabled: true, pricePerKWh: 0.3, priceNightPerKWh: 0.2 });
  assert.strictEqual(ps.cfg.kind, 'daynight', 'old night-rate settings become "day and night"');
  console.log('BATTERY + CURRENCY + TIER TESTS PASSED');
}

// ---------- Persian interface ----------
{
  const fs = require('fs');
  const I = require('../renderer/i18n.js');
  const FA = require('../renderer/lang-fa.js');
  I.register('fa', FA);
  const t = I.translator('fa');
  assert.strictEqual(t('Settings…'), 'تنظیمات…');
  assert.strictEqual(t('{n} processes', { n: 7 }), '7 پردازه', 'placeholders are filled in');
  assert.strictEqual(t('Some string nobody translated'), 'Some string nobody translated', 'missing keys fall back to English');
  assert.strictEqual(I.translator('en')('{n} min', { n: 3 }), '3 min');
  assert.ok(I.isRtl('fa') && !I.isRtl('en'));
  I.setLanguage('fa');
  const fd = I.dateLine(new Date(2026, 2, 21), ' · ');
  I.setLanguage('en');
  assert.match(fd, /1405\/01\/01/, 'Persian dates use the solar Hijri calendar (1 Farvardin 1405 = 21 March 2026)');
  assert.match(fd, /شنبه/);

  // every {placeholder} in a key must survive translation
  for (const [k, v] of Object.entries(FA)) {
    const ph = s => (s.match(/\{\w+\}/g) || []).sort().join();
    assert.strictEqual(ph(v), ph(k), `placeholders differ for "${k}"`);
  }

  // every string the code passes to t()/tr()/T() has a Persian entry
  const SAME = new Set(['HUD Monitor', 'Event Viewer', 'HUD', 'kWh', 'ct/kWh', '°C', 'GB', 'TB', 'MB/s', '€/kWh', 'فارسی (Persian)']);
  const missing = [];
  const files = ['src/main.js', 'src/health.js', 'src/killer.js', 'src/procs.js', 'src/price.js', 'renderer/app.js', 'renderer/full.js', 'renderer/settings.js'];
  for (const f of files) {
    const src = fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
    for (const m of src.matchAll(/\b(?:t|tr|T)\(\s*'((?:[^'\\]|\\.)*)'/g)) {
      const key = m[1].replace(/\\'/g, "'").replace(/\\"/g, '"');
      if (/[A-Za-z]{2}/.test(key) && !FA[key] && !SAME.has(key)) missing.push(`${f}: ${key}`);
    }
  }
  assert.deepStrictEqual(missing, [], 'untranslated strings');

  // the static HTML text is covered too
  for (const f of ['index.html', 'full.html', 'settings.html']) {
    const html = fs.readFileSync(path.join(__dirname, '..', 'renderer', f), 'utf8').replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>|<svg[\s\S]*?<\/svg>/g, '');
    const texts = [...html.matchAll(/>([^<>]*[A-Za-z]{3}[^<>]*)</g)].map(m => m[1].replace(/\s+/g, ' ').trim())
      .concat([...html.matchAll(/\b(?:title|aria-label|placeholder|data-label)="([^"]*[A-Za-z]{3}[^"]*)"/g)].map(m => m[1]))
      .map(s => s.replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&#39;/g, "'"));
    const left = texts.filter(s => s && !FA[s] && !SAME.has(s) && !/^[A-Z]{2,5}$/.test(s) && !/^(https?:|C:|[A-Z][\w .+-]*\.(exe|json|ps1)$)/.test(s));
    assert.deepStrictEqual([...new Set(left)].filter(s => !/^(LibreHardwareMonitor|English|Oxanium \+ Rajdhani|Orbitron \+ Exo 2|Rajdhani|Chakra Petch|nvidia-smi|Energy-Charts|Eurostat|GitHub|MIT)$/.test(s)), [], `untranslated text in ${f}`);
  }
  console.log('PERSIAN INTERFACE TESTS PASSED');
}

// ---- 1.9.1: sleep must never count as on-time or energy ----
{
  const { buildIntervals, subtractGaps, summarize, eventCounts } = require('../src/history');
  const T = (s) => new Date(s).getTime();
  const iso = (s) => new Date(s).toISOString();

  // Modern Standby PCs log Kernel-Power 506/507 instead of 42 / Power-Troubleshooter 1.
  const ms = [
    { p: 'Microsoft-Windows-Kernel-General', id: 12, t: iso('2026-11-29T18:00:00') },
    { p: 'Microsoft-Windows-Kernel-Power', id: 506, t: iso('2026-11-29T20:00:00') },
    { p: 'Microsoft-Windows-Kernel-Power', id: 507, t: iso('2026-11-30T19:00:00') }
  ];
  const now = T('2026-11-30T21:00:00');
  const ivMs = buildIntervals(ms, now);
  assert.deepStrictEqual(ivMs.map((x) => (x.end - x.start) / 3600000), [2, 2], 'standby is off-time');
  assert.deepStrictEqual(eventCounts(ms), { boot: 1, off: 1, wake: 1, crash: 0, standby: 2 });

  // A PC whose log shows no sleep at all: the sleeps the app saw are cut out.
  const noSleep = buildIntervals([{ p: 'Microsoft-Windows-Kernel-General', id: 12, t: iso('2026-11-29T18:00:00') }], now);
  const cut = subtractGaps(noSleep, [[T('2026-11-29T20:00:00'), T('2026-11-30T19:00:00')]]);
  assert.deepStrictEqual(cut.map((x) => (x.end - x.start) / 3600000), [2, 2]);
  assert.ok(!cut[0].open && cut[1].open && cut[1].start === T('2026-11-30T19:00:00'), 'session starts at the wake');
  const sum = summarize(cut, {}, now, 200);
  assert.ok(Math.abs(sum.today.onH - 2) < 1e-9, 'today 2 h on, not 21 h: ' + sum.today.onH);
  assert.strictEqual(sum.sessionStart, T('2026-11-30T19:00:00'));

  // Days saved by 1.9.0 with a sleep counted in are scaled down to the on-time.
  const bad = { '2026-11-30': { wh: 12 * 280, s: 12 * 3600, eur: 12 * 0.28 * 0.35 } }; // 12 h at 280 W "measured"
  const s2 = summarize(cut, bad, now, 200, 0.35);
  assert.ok(Math.abs(s2.today.measuredKWh - 2 * 0.28) < 1e-6, 'scaled to 2 h: ' + s2.today.measuredKWh);
  assert.ok(Math.abs(s2.today.totalEur - 2 * 0.28 * 0.35) < 1e-6);
  // ...but days older than the Windows history are left alone
  const s3 = summarize(cut, { '2026-11-01': { wh: 1000, s: 3600 } }, now, 200, 0.35);
  assert.ok(Math.abs(s3.month.measuredKWh - 1) < 1e-9, 'uncovered days untouched');

  // Energy meter: the 1.9.0 bug. Measured, slept 12 h, then the first sample after waking came with an
  // uptime that still reached back to before the sleep (event log not re-read yet, or no wake event).
  const run = (withSleep) => {
    const f = path.join(os.tmpdir(), `energy-sleep-${withSleep}-${Date.now()}.json`);
    const m = new EnergyMeter(f);
    let t = T('2026-11-28T00:00:00');
    const boot = t - 600000;
    m.tick(280, 600, t);
    for (let i = 0; i < 60; i++) { t += 1000; m.tick(280, (t - boot) / 1000, t); }
    m.save(); m.data.lastSave = t; // suspend saves
    m.pause();
    const wake = t + 12 * 3600000;
    if (withSleep) m.markSleep(t, wake); else m.restartSession();
    const t2 = wake + 10000;
    m.tick(170, (t2 - boot) / 1000, t2); // stale uptime: since the boot before the sleep
    fs.unlinkSync(f);
    return m;
  };
  const before = run(false), after = run(true);
  assert.ok(before.data.days['2026-11-28'].wh > 2000, 'reproduces the 1.9.0 bug (sleep counted)');
  const wh = after.data.days['2026-11-28'].wh;
  assert.ok(wh < 10, 'no sleep counted, got ' + wh + ' Wh');
  assert.ok(Math.abs(after.snapshot().sessionKWh - (170 * 10) / 3600 / 1000) < 1e-9, 'new session starts at the wake');
  assert.strictEqual(after.lastWake(), T('2026-11-28T00:01:00') + 12 * 3600000);

  // markSleep ignores short pauses and merges overlaps
  const f3 = path.join(os.tmpdir(), `energy-merge-${Date.now()}.json`);
  const m3 = new EnergyMeter(f3);
  assert.strictEqual(m3.markSleep(0 + 1e12, 1e12 + 30000), false, 'under a minute is not sleep');
  m3.markSleep(1e12, 1e12 + 3600000); m3.markSleep(1e12 + 1800000, 1e12 + 7200000);
  assert.deepStrictEqual(m3.data.sleeps, [[1e12, 1e12 + 7200000]]);
  console.log('SLEEP TESTS PASSED');
}
