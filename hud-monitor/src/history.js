'use strict';
// PC on-time from the Windows System event log (no admin rights needed), used to
//  - know when this power-on session really started (Fast Startup breaks Windows uptime)
//  - estimate energy for the hours HUD Monitor was not running.
//
// Events used:
//   on : Kernel-General 12 (OS started), Power-Troubleshooter 1 (woke up; carries SleepTime),
//        Kernel-Power 107 (resumed), Kernel-Power 507 (left Modern Standby)
//   off: Kernel-General 13 (OS shut down), Kernel-Power 42 (going to sleep / hibernate / Fast Startup),
//        Kernel-Power 506 (entered Modern Standby: PCs whose "Sleep" is S0 low-power idle log no 42)
//   fix: EventLog 6008 (the previous shutdown was unexpected; carries its time)
// Sleep periods the app saw itself (suspend/resume, or its timer stopping) are cut out as well,
// so on-time stays right even when the event log has no sleep events.
const { execFile } = require('child_process');
const { dayKey } = require('./energy');

const DAY = 86400000;

const PS_SCRIPT = `
$ErrorActionPreference='SilentlyContinue'
$since=(Get-Date).AddDays(-63)
$ev=Get-WinEvent -FilterHashtable @{LogName='System'; StartTime=$since; Id=1,12,13,41,42,107,506,507,6008}
$out=foreach($e in $ev){
  $p=$e.ProviderName; $x=$null
  if($e.Id -eq 6008 -and $p -eq 'EventLog'){
    try{ $s=(($e.Properties[1].Value)+' '+($e.Properties[0].Value)) -replace '[\\u200e\\u200f]',''; $x=([datetime]::Parse($s)).ToUniversalTime().ToString('o') }catch{}
  }
  if($e.Id -eq 1 -and $p -like '*Power-Troubleshooter'){
    try{ $x=([datetime]$e.Properties[0].Value).ToUniversalTime().ToString('o') }catch{}
  }
  [pscustomobject]@{p=$p;id=$e.Id;t=$e.TimeCreated.ToUniversalTime().ToString('o');x=$x}
}
ConvertTo-Json -Compress -InputObject @($out)
`;

function readWindowsEvents(log) {
  return new Promise((resolve) => {
    if (process.platform !== 'win32') { resolve(null); return; }
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', PS_SCRIPT],
      { windowsHide: true, timeout: 60000, maxBuffer: 16 * 1024 * 1024 }, (err, stdout) => {
        if (err) { log('event log read failed', String(err.message)); resolve(null); return; }
        try {
          const txt = String(stdout).trim();
          const arr = txt ? JSON.parse(txt) : [];
          resolve((Array.isArray(arr) ? arr : [arr]).filter(Boolean));
        } catch (e) {
          log('event log parse failed', String(e.message));
          resolve(null);
        }
      });
  });
}

function classify(e) {
  const p = String(e.p || '');
  const id = Number(e.id);
  if (id === 12 && /Kernel-General/i.test(p)) return 'boot';
  if (id === 13 && /Kernel-General/i.test(p)) return 'off';
  if (id === 42 && /Kernel-Power/i.test(p)) return 'off';
  if (id === 107 && /Kernel-Power/i.test(p)) return 'wake';
  if (id === 506 && /Kernel-Power/i.test(p)) return 'off';
  if (id === 507 && /Kernel-Power/i.test(p)) return 'wake';
  if (id === 1 && /Power-Troubleshooter/i.test(p)) return 'wake';
  if (id === 6008 && /^EventLog$/i.test(p)) return 'crash';
  return null;
}

// events: [{p, id, t: ISO, x: ISO|null}] → [{start, end, open, crash}] (ms, oldest first)
function buildIntervals(events, now = Date.now()) {
  const ev = events
    .map((e) => ({ kind: classify(e), t: Date.parse(e.t), x: e.x ? Date.parse(e.x) : null }))
    .filter((e) => e.kind && Number.isFinite(e.t))
    .sort((a, b) => a.t - b.t);
  const out = [];
  let cur = null;
  let lastClosedUnknown = null;
  for (const e of ev) {
    if (e.kind === 'boot' || e.kind === 'wake') {
      if (cur) {
        // Was still "on": the off event is missing (crash, power loss) or this is a duplicate wake.
        if (e.kind === 'wake' && e.t - cur.start < 120000) continue; // 107 and PT 1 for the same wake
        let end = e.kind === 'wake' && e.x && e.x > cur.start ? e.x : e.t;
        cur.end = end;
        if (e.kind === 'boot') { cur.crash = true; lastClosedUnknown = cur; }
        out.push(cur);
      }
      cur = { start: e.t, end: null };
    } else if (e.kind === 'off') {
      if (cur) {
        cur.end = e.t;
        out.push(cur);
        cur = null;
      }
    } else if (e.kind === 'crash') {
      // 6008 is logged after the next boot and states when the lost session ended.
      if (lastClosedUnknown && e.x && e.x > lastClosedUnknown.start && e.x < lastClosedUnknown.end) lastClosedUnknown.end = e.x;
      lastClosedUnknown = null;
    }
  }
  if (cur) { cur.end = now; cur.open = true; out.push(cur); }
  return out;
}

// Cut known sleep periods ([[start, end], …] in ms) out of the on-periods.
function subtractGaps(intervals, gaps) {
  if (!intervals) return intervals;
  const gs = (gaps || []).filter((g) => Array.isArray(g) && g[1] > g[0]).slice().sort((a, b) => a[0] - b[0]);
  if (!gs.length) return intervals;
  const out = [];
  for (const iv of intervals) {
    let pieces = [{ ...iv }];
    for (const [g0, g1] of gs) {
      const next = [];
      for (const pc of pieces) {
        if (g1 <= pc.start || g0 >= pc.end) { next.push(pc); continue; }
        if (g0 > pc.start) next.push({ ...pc, end: g0, open: false });
        if (g1 < pc.end) next.push({ ...pc, start: g1, crash: false });
      }
      pieces = next;
    }
    out.push(...pieces);
  }
  return out;
}

// Count the kinds of power events read (written to hud.log, to see what a PC logs).
function eventCounts(events) {
  const c = { boot: 0, off: 0, wake: 0, crash: 0, standby: 0 };
  for (const e of events || []) {
    const k = classify(e);
    if (k) c[k]++;
    if (Number(e.id) === 506 || Number(e.id) === 507) c.standby++;
  }
  return c;
}

function overlap(a0, a1, b0, b1) {
  return Math.max(0, Math.min(a1, b1) - Math.max(a0, b0));
}

function periodStarts(now) {
  const d = new Date(now);
  const today = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const dow = (d.getDay() + 6) % 7; // Monday = 0
  const week = today - dow * DAY;
  const month = new Date(d.getFullYear(), d.getMonth(), 1).getTime();
  return { today, week, month };
}

// Combine Windows on-time with the energy the app measured per day.
//   intervals: from buildIntervals (or null when Windows history is unavailable)
//   days: energy.data.days  { 'YYYY-MM-DD': { wh, s, eur } }
//   priceNow: € per kWh, used for hours the app did not measure and for days stored before prices were tracked
function summarize(intervals, days, now = Date.now(), fallbackW = 150, priceNow = null) {
  const ps = periodStarts(now);
  const onSeconds = (start, end) => (intervals
    ? intervals.reduce((a, iv) => a + overlap(iv.start, iv.open ? Math.max(iv.end, now) : iv.end, start, end), 0) / 1000
    : null);
  // Days saved by older versions can hold time the PC was asleep (counted at the last wattage).
  // A day can't have been measured for longer than the PC was on, so scale such days down.
  // Only days the Windows history fully covers (it reaches back about 9 weeks).
  const coverStart = intervals && intervals.length ? intervals[0].start : Infinity;
  const fixed = {};
  for (const [k, v] of Object.entries(days || {})) {
    const [y, m, dd] = k.split('-').map(Number);
    const d0 = new Date(y, m - 1, dd).getTime();
    const on = d0 >= coverStart ? onSeconds(d0, Math.min(now, new Date(y, m - 1, dd + 1).getTime())) : null;
    if (on !== null && v.s > on + 600) {
      const f = Math.max(0, on) / v.s;
      fixed[k] = { ...v, wh: v.wh * f, s: on, ...(Number.isFinite(v.eur) ? { eur: v.eur * f } : {}) };
    } else fixed[k] = v;
  }
  // average wall power over the last 30 days of measurements
  const cutoff = dayKey(new Date(now - 30 * DAY));
  let mWh = 0, mS = 0;
  for (const [k, v] of Object.entries(fixed)) if (k >= cutoff && v.s > 0) { mWh += v.wh; mS += v.s; }
  const avgW = mS > 600 ? mWh / (mS / 3600) : fallbackW;
  const avgMeasured = mS > 600;
  // average € per kWh actually paid over the same 30 days (falls back to the current price)
  let pKWh = 0, pEur = 0;
  for (const [k, v] of Object.entries(fixed)) if (k >= cutoff && Number.isFinite(v.eur) && v.wh > 0) { pKWh += v.wh / 1000; pEur += v.eur; }
  const avgPrice = pKWh > 0.5 ? pEur / pKWh : (Number.isFinite(priceNow) ? priceNow : null);

  function period(start, end) {
    let measuredWh = 0, measuredS = 0, measuredEur = 0, priced = avgPrice !== null;
    for (const [k, v] of Object.entries(fixed)) {
      const [y, m, dd] = k.split('-').map(Number);
      const t = new Date(y, m - 1, dd).getTime();
      if (t >= start && t < end) {
        measuredWh += v.wh; measuredS += v.s;
        if (Number.isFinite(v.eur)) measuredEur += v.eur;
        else if (avgPrice !== null) measuredEur += (v.wh / 1000) * avgPrice;
        else priced = false;
      }
    }
    const onS = onSeconds(start, end);
    const untrackedS = onS === null ? 0 : Math.max(0, onS - measuredS);
    const estWh = (untrackedS / 3600) * avgW;
    return {
      onH: onS === null ? measuredS / 3600 : onS / 3600,
      measuredKWh: measuredWh / 1000,
      estimatedKWh: estWh / 1000,
      totalKWh: (measuredWh + estWh) / 1000,
      totalEur: priced ? measuredEur + (avgPrice !== null ? (estWh / 1000) * avgPrice : 0) : null
    };
  }

  const days7 = [];
  for (let i = 6; i >= 0; i--) {
    const start = new Date(new Date(ps.today).getTime() - i * DAY);
    const s0 = new Date(start.getFullYear(), start.getMonth(), start.getDate()).getTime();
    const s1 = new Date(start.getFullYear(), start.getMonth(), start.getDate() + 1).getTime();
    days7.push({ label: ['Su', 'Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa'][start.getDay()], ...period(s0, Math.min(s1, now)) });
  }

  const last = intervals && intervals.length ? intervals[intervals.length - 1] : null;
  return {
    source: intervals ? 'windows' : 'app',
    avgW,
    avgMeasured,
    avgPrice,
    today: period(ps.today, now),
    week: period(ps.week, now),
    month: period(ps.month, now),
    days7,
    sessionStart: last && last.open ? last.start : null
  };
}

module.exports = { readWindowsEvents, buildIntervals, subtractGaps, eventCounts, summarize, classify, periodStarts };
