'use strict';
// What one kWh costs, at any moment.
//
//   location – national household average (Eurostat nrg_pc_204, consumption band 2 500–4 999 kWh,
//              all taxes included; updated twice a year). Offline fallback for Germany: BDEW 2026.
//   dynamic  – hourly / 15-min tariffs (Tibber, Ostrom, …): day-ahead exchange price from Energy-Charts
//              (Fraunhofer ISE) × (1 + VAT) + your fixed per-kWh fees.
//   manual   – the price from your contract: one price, a day / night rate, or tiers by monthly use
//              (stepped tariffs as in Iran or parts of the US), in any currency.
// Country averages and exchange prices exist only in euros; other currencies always use manual prices.
//
// Network access goes through an injected fetchJson(url) so this file stays testable.
const fs = require('fs');

const COUNTRIES = {
  AT: 'Austria', BE: 'Belgium', BG: 'Bulgaria', HR: 'Croatia', CY: 'Cyprus', CZ: 'Czechia', DK: 'Denmark',
  EE: 'Estonia', FI: 'Finland', FR: 'France', DE: 'Germany', GR: 'Greece', HU: 'Hungary', IE: 'Ireland',
  IT: 'Italy', LV: 'Latvia', LT: 'Lithuania', LU: 'Luxembourg', MT: 'Malta', NL: 'Netherlands', PL: 'Poland',
  PT: 'Portugal', RO: 'Romania', SK: 'Slovakia', SI: 'Slovenia', ES: 'Spain', SE: 'Sweden',
  NO: 'Norway', IS: 'Iceland', AL: 'Albania', BA: 'Bosnia and Herzegovina', GE: 'Georgia', MD: 'Moldova',
  ME: 'Montenegro', MK: 'North Macedonia', RS: 'Serbia', TR: 'Türkiye', UA: 'Ukraine', XK: 'Kosovo'
};
const EUROSTAT_GEO = { GR: 'EL' }; // Eurostat's own code for Greece
// Day-ahead bidding zones that Energy-Charts publishes in EUR.
const ZONES = [
  ['DE-LU', 'Germany / Luxembourg'], ['AT', 'Austria'], ['NL', 'Netherlands'], ['BE', 'Belgium'],
  ['FR', 'France'], ['CH', 'Switzerland'], ['CZ', 'Czechia'], ['SI', 'Slovenia'], ['IT-NORTH', 'Italy (North)']
];
const COUNTRY_ZONE = { DE: 'DE-LU', LU: 'DE-LU', AT: 'AT', NL: 'NL', BE: 'BE', FR: 'FR', CH: 'CH', CZ: 'CZ', SI: 'SI', IT: 'IT-NORTH' };
// Used only when the network was never reachable.
const BUILTIN = { DE: { value: 0.37, label: 'BDEW 2026 average' } };

// Interface language: the app sets a translator (English text in, translated text out).
let T = (s, p) => (p ? String(s).replace(/\{(\w+)\}/g, (m, k) => (p[k] !== undefined && p[k] !== null ? String(p[k]) : m)) : String(s));
function setTranslator(fn) { if (typeof fn === 'function') T = fn; }

const MIN = 60000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

const pad = (n) => String(n).padStart(2, '0');
const localDate = (ms) => { const d = new Date(ms); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };
const num = (v, d) => { const n = typeof v === 'string' ? Number(v.replace(',', '.')) : Number(v); return Number.isFinite(n) ? n : d; };
function minutesOf(hhmm, d) {
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(hhmm || '').trim());
  if (!m) return d;
  return Math.min(23, Number(m[1])) * 60 + Math.min(59, Number(m[2]));
}

function eurostatUrl(country) {
  const geo = EUROSTAT_GEO[country] || country;
  return 'https://ec.europa.eu/eurostat/api/dissemination/statistics/1.0/data/nrg_pc_204' +
    `?format=JSON&lang=EN&geo=${encodeURIComponent(geo)}&nrg_cons=KWH2500-4999&tax=I_TAX&currency=EUR&unit=KWH&lastTimePeriod=4`;
}
function spotUrl(zone, startDate, endDate) {
  return `https://api.energy-charts.info/price?bzn=${encodeURIComponent(zone)}&start=${startDate}&end=${endDate}`;
}

// JSON-stat 2.0 → latest period with a value. All dimensions except time are filtered to one value.
function parseEurostat(js) {
  if (!js || !Array.isArray(js.id) || !Array.isArray(js.size) || !js.dimension) throw new Error('not a JSON-stat dataset');
  const ti = js.id.findIndex((d) => String(d).toLowerCase() === 'time');
  if (ti < 0) throw new Error('no time dimension');
  const timeDim = js.dimension[js.id[ti]];
  const index = (timeDim && timeDim.category && timeDim.category.index) || {};
  let stride = 1;
  for (let i = ti + 1; i < js.size.length; i++) stride *= js.size[i];
  const at = (k) => (Array.isArray(js.value) ? js.value[k] : js.value ? js.value[String(k)] : undefined);
  let best = null;
  const entries = Array.isArray(index) ? index.map((p, i) => [p, i]) : Object.entries(index);
  for (const [period, pos] of entries) {
    const v = Number(at(pos * stride));
    if (Number.isFinite(v) && v > 0 && (!best || period > best.period)) best = { period, value: v };
  }
  if (!best) throw new Error('no value in the response');
  return { ...best, updated: js.updated || null };
}

// Energy-Charts day-ahead price, v1 (/price) or v2 (/v2/price) shape → [[ms, € per kWh], …]
function parseSpot(js) {
  if (!js || typeof js !== 'object') throw new Error('empty response');
  const unitRaw = typeof js.unit === 'string' ? js.unit : js.unit ? JSON.stringify(js.unit) : '';
  const u = unitRaw.toLowerCase().replace(/\s/g, '');
  if (u && !u.includes('eur')) throw new Error(`this zone is priced in ${unitRaw}, not EUR`);
  const div = u.includes('/kwh') ? (u.includes('ct') || u.includes('cent') ? 100 : 1) : 1000; // default €/MWh
  const pts = [];
  if (Array.isArray(js.unix_seconds) && Array.isArray(js.price)) {
    js.unix_seconds.forEach((s, i) => { const v = Number(js.price[i]); if (Number.isFinite(s) && js.price[i] !== null && Number.isFinite(v)) pts.push([s * 1000, v / div]); });
  } else if (Array.isArray(js.data)) {
    for (const d of js.data) {
      const t = typeof d.timestamp === 'number' ? (d.timestamp < 1e12 ? d.timestamp * 1000 : d.timestamp) : Date.parse(d.timestamp);
      const v = Object.values(d.values || {}).map(Number).find((x) => Number.isFinite(x));
      if (Number.isFinite(t) && v !== undefined) pts.push([t, v / div]);
    }
  } else {
    throw new Error('unknown price format');
  }
  if (!pts.length) throw new Error('no prices in the response');
  pts.sort((a, b) => a[0] - b[0]);
  let step = Number(js.interval_minutes) || 0;
  if (!step && pts.length > 1) {
    const diffs = pts.slice(1).map((p, i) => (p[0] - pts[i][0]) / MIN).filter((x) => x > 0).sort((a, b) => a - b);
    step = diffs[Math.floor(diffs.length / 2)] || 60;
  }
  const lic = js.license_info || (js.license && (js.license.name || js.license.text || js.license)) || '';
  return { points: pts, stepMin: step || 60, license: typeof lic === 'string' ? lic : JSON.stringify(lic) };
}

class PriceService {
  constructor({ file, fetchJson, log = () => {}, now = () => Date.now() }) {
    this.file = file;
    this.fetchJson = fetchJson;
    this.log = log;
    this.now = now;
    this.cfg = PriceService.config({});
    this.cache = { eurostat: {}, spot: null };
    this.errors = {};
    this.nextTry = {};
    this.busy = false;
    this.monthKWh = null; // (ms) => kWh this PC used so far in that month; set by the app for tiered prices
    try { Object.assign(this.cache, JSON.parse(fs.readFileSync(file, 'utf8'))); } catch (_) { /* first run */ }
  }

  static config(s) {
    const country = String(s.priceCountry || '').toUpperCase();
    const currency = String(s.currency || 'EUR').toUpperCase();
    let mode = ['location', 'dynamic', 'manual'].includes(s.priceMode) ? s.priceMode : 'manual';
    if (currency !== 'EUR') mode = 'manual';
    const kind = ['flat', 'daynight', 'tiered'].includes(s.priceManualKind) ? s.priceManualKind : s.priceNightEnabled ? 'daynight' : 'flat';
    const tiers = (Array.isArray(s.priceTiers) ? s.priceTiers : [])
      .map((x) => ({ upTo: x && x.upTo !== null && x.upTo !== '' && x.upTo !== undefined ? num(x.upTo, null) : null, price: Math.max(0, num(x && x.price, 0)) }))
      .filter((x) => x.upTo === null || x.upTo > 0)
      .sort((a, b) => (a.upTo === null ? 1 : b.upTo === null ? -1 : a.upTo - b.upTo));
    return {
      mode,
      currency,
      kind,
      tiers,
      homeKWh: Math.max(0, num(s.priceTierHomeKWh, 0)),
      country,
      zone: s.priceZone || COUNTRY_ZONE[country] || 'DE-LU',
      surcharge: num(s.priceSurchargeCt, 18) / 100,
      vat: Math.min(0.5, Math.max(0, num(s.priceVatPct, 19) / 100)),
      manual: Math.max(0, num(s.pricePerKWh, 0.35)),
      nightOn: kind === 'daynight',
      night: Math.max(0, num(s.priceNightPerKWh, 0.28)),
      nightFrom: minutesOf(s.priceNightFrom, 22 * 60),
      nightTo: minutesOf(s.priceNightTo, 6 * 60)
    };
  }

  configure(settings) {
    const before = JSON.stringify(this.cfg);
    this.cfg = PriceService.config(settings);
    if (JSON.stringify(this.cfg) !== before) { this.nextTry = {}; this.errors = {}; }
  }

  save() {
    try { fs.writeFileSync(this.file, JSON.stringify(this.cache)); } catch (e) { this.log('price save', e); }
  }

  locationPrice() {
    const c = this.cfg.country;
    const e = this.cache.eurostat[c];
    if (e && e.value > 0) return { eur: e.value, source: 'eurostat', label: T('{country} average · Eurostat {period}', { country: T(COUNTRIES[c] || c), period: e.period }) };
    if (BUILTIN[c]) return { eur: BUILTIN[c].value, source: 'builtin', label: T('{country} average · {src} (offline)', { country: T(COUNTRIES[c]), src: T(BUILTIN[c].label) }) };
    return null;
  }

  spotAt(ms) {
    const s = this.cache.spot;
    if (!s || s.zone !== this.cfg.zone || !s.points || !s.points.length) return null;
    const step = (s.stepMin || 60) * MIN;
    // points are sorted: binary search for the last start <= ms
    let lo = 0, hi = s.points.length - 1, hit = -1;
    while (lo <= hi) { const mid = (lo + hi) >> 1; if (s.points[mid][0] <= ms) { hit = mid; lo = mid + 1; } else hi = mid - 1; }
    if (hit >= 0 && ms < s.points[hit][0] + step) return s.points[hit][1];
    return null;
  }

  spotAverage(days = 7) {
    const s = this.cache.spot;
    if (!s || s.zone !== this.cfg.zone || !s.points) return null;
    const from = this.now() - days * DAY;
    const v = s.points.filter((p) => p[0] >= from).map((p) => p[1]);
    return v.length >= 12 ? v.reduce((a, b) => a + b, 0) / v.length : null;
  }

  final(spot) { return spot * (1 + this.cfg.vat) + this.cfg.surcharge; }

  // Household use so far this month, for tiered prices: the rest of the home (spread evenly over the
  // month) plus what this PC has used. The PC's next kWh is priced at the tier this total has reached.
  monthUse(ms) {
    const d = new Date(ms);
    const start = new Date(d.getFullYear(), d.getMonth(), 1).getTime();
    const end = new Date(d.getFullYear(), d.getMonth() + 1, 1).getTime();
    const frac = Math.min(1, Math.max(0, (ms - start) / (end - start)));
    let pc = 0;
    try { pc = this.monthKWh ? Number(this.monthKWh(ms)) || 0 : 0; } catch (_) { pc = 0; }
    return this.cfg.homeKWh * frac + pc;
  }

  // € per kWh at a moment, plus where it came from.
  priceAt(ms = this.now()) {
    const c = this.cfg;
    if (c.mode === 'manual') {
      if (c.kind === 'tiered' && c.tiers.length) {
        const use = this.monthUse(ms);
        let i = c.tiers.findIndex((x) => x.upTo === null || use < x.upTo);
        if (i < 0) i = c.tiers.length - 1;
        const from = i === 0 ? 0 : c.tiers[i - 1].upTo;
        const to = c.tiers[i].upTo;
        return { eur: c.tiers[i].price, source: 'manual-tier', tier: i, use, label: to === null ? T('Tier {n}: above {from} kWh per month', { n: i + 1, from }) : T('Tier {n}: {from}–{to} kWh per month', { n: i + 1, from, to }) };
      }
      if (c.nightOn) {
        const d = new Date(ms);
        const m = d.getHours() * 60 + d.getMinutes();
        const inNight = c.nightFrom <= c.nightTo ? m >= c.nightFrom && m < c.nightTo : m >= c.nightFrom || m < c.nightTo;
        if (inNight) return { eur: c.night, source: 'manual-night', label: T('Your night rate') };
      }
      return { eur: c.manual, source: 'manual', label: c.nightOn ? T('Your day rate') : T('Your price') };
    }
    if (c.mode === 'dynamic') {
      const spot = this.spotAt(ms);
      if (spot !== null) return { eur: this.final(spot), source: 'spot', label: T('Exchange price {zone} + your fees', { zone: c.zone }), spot };
      const avg = this.spotAverage();
      if (avg !== null) return { eur: this.final(avg), source: 'spot-avg', label: T('7-day exchange average {zone} + your fees (no current price)', { zone: c.zone }) };
    }
    const loc = this.locationPrice();
    if (loc) return c.mode === 'dynamic' ? { ...loc, label: T('{label} (no exchange price yet)', { label: loc.label }) } : loc;
    return { eur: c.manual, source: 'fallback', label: c.mode === 'location' ? T('No data for this country yet. Using your own price.') : T('Using your own price until prices load.') };
  }

  // Everything the settings window and the dashboard show about the price.
  status() {
    const now = this.now();
    const p = this.priceAt(now);
    const out = { mode: this.cfg.mode, eurPerKWh: p.eur, source: p.source, label: p.label, error: this.errors[this.cfg.mode === 'dynamic' ? 'spot' : 'eurostat'] || null, curve: null, cheapest: null, updatedAt: null, license: '' };
    if (this.cfg.mode === 'location') {
      const e = this.cache.eurostat[this.cfg.country];
      out.updatedAt = e ? e.fetchedAt : null;
    }
    if (this.cfg.mode === 'dynamic' && this.cache.spot && this.cache.spot.zone === this.cfg.zone) {
      const s = this.cache.spot;
      out.updatedAt = s.fetchedAt;
      out.license = s.license || '';
      const d0 = new Date(now); const start = new Date(d0.getFullYear(), d0.getMonth(), d0.getDate()).getTime();
      out.curve = s.points.filter((x) => x[0] >= start && x[0] < start + 2 * DAY).map(([t, v]) => [t, this.final(v)]);
      out.stepMin = s.stepMin;
      out.cheapest = PriceService.cheapestWindow(out.curve, now, 3 * HOUR, s.stepMin || 60);
    }
    return out;
  }

  // Cheapest block of `len` ms that starts now or later.
  static cheapestWindow(curve, now, len, stepMin) {
    if (!curve || !curve.length) return null;
    const step = stepMin * MIN;
    const n = Math.max(1, Math.round(len / step));
    const future = curve.filter((p) => p[0] + step > now);
    let best = null;
    for (let i = 0; i + n <= future.length; i++) {
      if (future[i + n - 1][0] - future[i][0] !== (n - 1) * step) continue; // gap
      const avg = future.slice(i, i + n).reduce((a, p) => a + p[1], 0) / n;
      if (!best || avg < best.avg) best = { start: Math.max(now, future[i][0]), end: future[i][0] + n * step, avg };
    }
    return best;
  }

  async fetchEurostat(country) {
    const js = await this.fetchJson(eurostatUrl(country));
    const r = parseEurostat(js);
    this.cache.eurostat[country] = { value: r.value, period: r.period, fetchedAt: this.now() };
    this.log(`price: Eurostat ${country} ${r.period} = ${r.value} €/kWh`);
  }

  async fetchSpot(zone) {
    const now = this.now();
    const js = await this.fetchJson(spotUrl(zone, localDate(now), localDate(now + DAY)));
    const r = parseSpot(js);
    const keepFrom = now - 8 * DAY;
    const old = this.cache.spot && this.cache.spot.zone === zone ? this.cache.spot.points.filter((p) => p[0] >= keepFrom && p[0] < r.points[0][0]) : [];
    this.cache.spot = { zone, points: old.concat(r.points), stepMin: r.stepMin, license: r.license, fetchedAt: now };
    this.log(`price: ${r.points.length} exchange prices for ${zone} (${r.stepMin} min)`);
  }

  needsEurostat() {
    const c = this.cfg.country;
    if (!c || !COUNTRIES[c] || this.cfg.mode === 'manual') return false;
    const e = this.cache.eurostat[c];
    return !e || this.now() - e.fetchedAt > 7 * DAY;
  }

  needsSpot() {
    if (this.cfg.mode !== 'dynamic') return false;
    const s = this.cache.spot;
    const now = this.now();
    if (!s || s.zone !== this.cfg.zone || this.spotAt(now) === null) return true;
    const last = s.points[s.points.length - 1][0];
    const hour = new Date(now).getHours();
    // Tomorrow's prices are published around 13:00 local time.
    if (hour >= 13 && last < now + 12 * HOUR && now - s.fetchedAt > 30 * MIN) return true;
    return now - s.fetchedAt > 6 * HOUR;
  }

  // Fetch whatever is missing or old. Never throws; failures back off.
  async refresh(force = false) {
    if (this.busy) return false;
    this.busy = true;
    let changed = false;
    try {
      const jobs = [];
      if ((force && this.cfg.mode !== 'manual' && this.cfg.country) || this.needsEurostat()) jobs.push(['eurostat', () => this.fetchEurostat(this.cfg.country), 60 * MIN]);
      if ((force && this.cfg.mode === 'dynamic') || this.needsSpot()) jobs.push(['spot', () => this.fetchSpot(this.cfg.zone), 10 * MIN]);
      for (const [name, job, backoff] of jobs) {
        if (!force && this.nextTry[name] && this.now() < this.nextTry[name]) continue;
        try {
          await job();
          this.errors[name] = null;
          changed = true;
        } catch (e) {
          this.errors[name] = String((e && e.message) || e);
          this.nextTry[name] = this.now() + backoff;
          this.log(`price: ${name} failed: ${this.errors[name]}`);
        }
      }
      if (changed) this.save();
    } finally {
      this.busy = false;
    }
    return changed;
  }
}

module.exports = { setTranslator, PriceService, parseEurostat, parseSpot, eurostatUrl, spotUrl, COUNTRIES, ZONES, COUNTRY_ZONE };
