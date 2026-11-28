'use strict';
// PC on-time from the Windows System event log (no admin rights needed), used to
//  - know when this power-on session really started (Fast Startup breaks Windows uptime)
//  - estimate energy for the hours HUD Monitor was not running.
//
// Events used:
//   on : Kernel-General 12 (OS started), Power-Troubleshooter 1 (woke up; carries SleepTime),
//        Kernel-Power 107 (resumed)
//   off: Kernel-General 13 (OS shut down), Kernel-Power 42 (going to sleep / hibernate / Fast Startup)
//   fix: EventLog 6008 (the previous shutdown was unexpected; carries its time)
const { execFile } = require('child_process');
const { dayKey } = require('./energy');

const DAY = 86400000;

const PS_SCRIPT = `
$ErrorActionPreference='SilentlyContinue'
$since=(Get-Date).AddDays(-63)
$ev=Get-WinEvent -FilterHashtable @{LogName='System'; StartTime=$since; Id=1,12,13,41,42,107,6008}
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
  // average wall power over the last 30 days of measurements
  const cutoff = dayKey(new Date(now - 30 * DAY));
  let mWh = 0, mS = 0;
  for (const [k, v] of Object.entries(days || {})) if (k >= cutoff && v.s > 0) { mWh += v.wh; mS += v.s; }
  const avgW = mS > 600 ? mWh / (mS / 3600) : fallbackW;
  const avgMeasured = mS > 600;
  // average € per kWh actually paid over the same 30 days (falls back to the current price)
  let pKWh = 0, pEur = 0;
  for (const [k, v] of Object.entries(days || {})) if (k >= cutoff && Number.isFinite(v.eur) && v.wh > 0) { pKWh += v.wh / 1000; pEur += v.eur; }
  const avgPrice = pKWh > 0.5 ? pEur / pKWh : (Number.isFinite(priceNow) ? priceNow : null);

  function period(start, end) {
    let measuredWh = 0, measuredS = 0, measuredEur = 0, priced = avgPrice !== null;
    for (const [k, v] of Object.entries(days || {})) {
      const [y, m, dd] = k.split('-').map(Number);
      const t = new Date(y, m - 1, dd).getTime();
      if (t >= start && t < end) {
        measuredWh += v.wh; measuredS += v.s;
        if (Number.isFinite(v.eur)) measuredEur += v.eur;
        else if (avgPrice !== null) measuredEur += (v.wh / 1000) * avgPrice;
        else priced = false;
      }
    }
    let onS = null;
    if (intervals) onS = intervals.reduce((a, iv) => a + overlap(iv.start, iv.end, start, end), 0) / 1000;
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

module.exports = { readWindowsEvents, buildIntervals, summarize, classify, periodStarts };
