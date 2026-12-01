'use strict';
// Integrates power (W) over time into Wh and keeps:
//   session      – since the PC was switched on / woke up (resumes across widget restarts)
//   days         – per local day: measured Wh, the seconds they cover and what they cost (last 70 days)
//   sleeps       – [start, end] periods (ms) the app saw the PC asleep (suspend/resume, or its timer
//                  standing still), used to cut sleep out of on-time and never to count it as energy
// Cost is added slice by slice at the price of that moment (night rates, hourly exchange prices).
// Today / month totals are derived from `days`. Persisted in energy.json.
const fs = require('fs');

const MAX_STEP_S = 5; // ignore gaps (sleep, suspended widget) longer than this
const PRICE_SLICE_MS = 15 * 60 * 1000; // longest span priced at one moment
const KEEP_DAYS = 70;
const MIN_SLEEP_MS = 60 * 1000;

function dayKey(d) {
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}
const monthKey = (d) => dayKey(d).slice(0, 7);
function nextMidnight(ms) {
  const d = new Date(ms);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1).getTime();
}

class EnergyMeter {
  constructor(file) {
    this.file = file;
    this.lastT = null;
    this.lastW = null;
    this.dirty = false;
    this.started = false;
    this.priceAt = null; // (ms) => € per kWh, set by the app
    this.data = { bootTime: 0, sessionWh: 0, sessionEstimatedWh: 0, sessionEur: 0, days: {}, sleeps: [], lastSave: 0 };
    try {
      const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
      Object.assign(this.data, raw);
      if (!raw.days) {
        // 1.x files kept only today/month totals: carry today over.
        this.data.days = {};
        if (raw.day && raw.dayWh) this.data.days[raw.day] = { wh: raw.dayWh, s: 0 };
      }
    } catch (_) { /* first run */ }
    if (!Array.isArray(this.data.sleeps)) this.data.sleeps = [];
  }

  price(ms) {
    if (!this.priceAt) return null;
    try { const p = this.priceAt(ms); return Number.isFinite(p) ? p : null; } catch (_) { return null; }
  }

  // Add a constant-power span, split at local midnights and priced in ≤15-minute slices. Returns € added.
  addSpan(fromMs, toMs, watts) {
    let a = fromMs;
    let eur = 0;
    while (a < toMs) {
      const b = Math.min(toMs, nextMidnight(a), a + PRICE_SLICE_MS);
      const k = dayKey(new Date(a));
      const day = this.data.days[k] || (this.data.days[k] = { wh: 0, s: 0 });
      const wh = (watts * (b - a)) / 3600000;
      day.wh += wh;
      day.s += (b - a) / 1000;
      const p = this.price((a + b) / 2);
      if (p !== null) {
        const e = (wh / 1000) * p;
        day.eur = (day.eur || 0) + e;
        eur += e;
      }
      a = b;
    }
    return eur;
  }

  // uptimeS: seconds since the PC was switched on (or woke). watts: current wall draw.
  tick(watts, uptimeS, now = Date.now()) {
    if (!Number.isFinite(watts) || watts < 0) return;
    const d = this.data;
    if (!this.started) {
      this.started = true;
      let bootTime = now - uptimeS * 1000;
      // Never reach back across a sleep the app saw, whatever the uptime source says.
      const wake = this.lastWake();
      if (wake && wake > bootTime && wake <= now) bootTime = wake;
      if (Math.abs(bootTime - d.bootTime) < 120000 && d.lastSave > bootTime) {
        // Same power-on session as before: fill the gap since the last save.
        const from = Math.max(d.lastSave, bootTime);
        const wh = (watts * Math.max(0, now - from)) / 3600000;
        d.sessionEstimatedWh += wh;
        d.sessionWh += wh;
        d.sessionEur = (d.sessionEur || 0) + this.addSpan(from, now, watts);
      } else {
        // New session: estimate the time between switch-on and widget start.
        d.bootTime = bootTime;
        const est = (watts * Math.max(0, now - bootTime)) / 3600000;
        d.sessionWh = est;
        d.sessionEstimatedWh = est;
        d.sessionEur = this.addSpan(bootTime, now, watts);
      }
    } else if (this.lastT !== null) {
      const dt = Math.min((now - this.lastT) / 1000, MAX_STEP_S);
      const w = (watts + this.lastW) / 2;
      d.sessionWh += (w * dt) / 3600;
      d.sessionEur = (d.sessionEur || 0) + this.addSpan(now - dt * 1000, now, w);
    }
    this.lastT = now;
    this.lastW = watts;
    this.dirty = true;
  }

  // Called on system suspend: the next tick starts a new integration step
  // instead of counting the time asleep.
  pause() {
    this.lastT = null;
    this.lastW = null;
  }

  // The PC was asleep from `fromMs` to `toMs`: remember it and start a new session at `toMs`.
  markSleep(fromMs, toMs) {
    if (!(toMs - fromMs >= MIN_SLEEP_MS)) return false;
    const list = this.data.sleeps.filter((g) => Array.isArray(g) && g[1] > g[0]);
    list.push([fromMs, toMs]);
    list.sort((a, b) => a[0] - b[0]);
    const merged = [];
    for (const g of list) {
      const last = merged[merged.length - 1];
      if (last && g[0] <= last[1]) last[1] = Math.max(last[1], g[1]);
      else merged.push([g[0], g[1]]);
    }
    const cut = toMs - KEEP_DAYS * 86400000;
    this.data.sleeps = merged.filter((g) => g[1] > cut).slice(-2000);
    this.restartSession();
    this.dirty = true;
    return true;
  }

  // End of the latest sleep the app saw (ms), or 0.
  lastWake() {
    const s = this.data.sleeps;
    return s.length ? s[s.length - 1][1] : 0;
  }

  // A new power-on session (boot or wake) was detected outside tick().
  restartSession() {
    this.started = false;
    this.lastT = null;
    this.lastW = null;
  }

  reset() {
    Object.assign(this.data, { sessionWh: 0, sessionEstimatedWh: 0, sessionEur: 0, days: {} }); // sleeps stay: they are on-time facts, not counters
    this.dirty = true;
    this.save();
  }

  prune(now = Date.now()) {
    const cutoff = dayKey(new Date(now - KEEP_DAYS * 86400000));
    for (const k of Object.keys(this.data.days)) if (k < cutoff) delete this.data.days[k];
  }

  save() {
    if (!this.dirty) return;
    this.prune();
    this.data.lastSave = Date.now();
    try {
      fs.writeFileSync(this.file, JSON.stringify(this.data, null, 1));
      this.dirty = false;
    } catch (_) { /* try again next time */ }
  }

  snapshot(now = Date.now()) {
    const d = this.data;
    const today = dayKey(new Date(now));
    const month = monthKey(new Date(now));
    let monthWh = 0;
    for (const [k, v] of Object.entries(d.days)) if (k.startsWith(month)) monthWh += v.wh;
    return {
      sessionKWh: d.sessionWh / 1000,
      sessionEur: Number.isFinite(d.sessionEur) ? d.sessionEur : null,
      sessionEstimatedKWh: d.sessionEstimatedWh / 1000,
      todayKWh: ((d.days[today] && d.days[today].wh) || 0) / 1000,
      monthKWh: monthWh / 1000
    };
  }
}

module.exports = { EnergyMeter, dayKey, monthKey };
