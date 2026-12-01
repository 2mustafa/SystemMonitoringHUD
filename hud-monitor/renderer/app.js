'use strict';
(() => {
  const $ = (id) => document.getElementById(id);
  const SVGNS = 'http://www.w3.org/2000/svg';
  const t = (s, p) => (window.HUDI18n ? window.HUDI18n.t(s, p) : s);

  const C = 2 * Math.PI * 52; // dial circumference
  const SWEEP = C * 0.75;     // 270° arc
  let price = 0.35;
  let cpuPeak = null;
  const netHistory = [];

  // ---------- formatting ----------
  const ok = (v) => typeof v === 'number' && Number.isFinite(v);
  const f = (v, d = 0, unit = '') => (ok(v) ? v.toFixed(d) + unit : '—');
  const pad = (n) => String(n).padStart(2, '0');
  function rate(bps) {
    if (!ok(bps)) return '—';
    if (bps >= 1e9) return (bps / 1e9).toFixed(2) + ' GB/s';
    if (bps >= 1e6) return (bps / 1e6).toFixed(1) + ' MB/s';
    if (bps >= 1e3) return (bps / 1e3).toFixed(0) + ' KB/s';
    return bps.toFixed(0) + ' B/s';
  }
  function gb(v) {
    if (!ok(v)) return '—';
    return v >= 1000 ? (v / 1024).toFixed(2) + ' TB' : v.toFixed(1) + ' GB';
  }
  let cur = window.HUDCurrency.formatter('EUR', 'en');
  function money(v) { return cur.money(v); }
  function dur(s) {
    if (!ok(s)) return '—';
    s = Math.floor(s);
    const d = Math.floor(s / 86400);
    const h = Math.floor((s % 86400) / 3600);
    const m = Math.floor((s % 3600) / 60);
    return d > 0 ? `${d}d ${h}h ${pad(m)}m` : `${h}h ${pad(m)}m ${pad(s % 60)}s`;
  }
  const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
  const shortName = (n) => String(n || '').replace(/^(AMD|Intel\(R\)|NVIDIA|Samsung SSD|WDC|WD_BLACK)\s+/i, '').replace(/\s+\d+-Core Processor$/i, '').trim();
  const text = (id, v) => { const el = $(id); if (el.textContent !== v) el.textContent = v; };
  const width = (id, pct) => { $(id).style.width = clamp(ok(pct) ? pct : 0, 0, 100) + '%'; };

  // ---------- dials ----------
  function el(tag, attrs) {
    const e = document.createElementNS(SVGNS, tag);
    for (const k in attrs) e.setAttribute(k, attrs[k]);
    return e;
  }
  function buildDial(svg, colorVar) {
    svg.append(
      el('circle', { cx: 64, cy: 64, r: 56, fill: 'none', stroke: '#1d1d26', 'stroke-width': 1 }),
      el('circle', { cx: 64, cy: 64, r: 52, fill: 'none', stroke: '#24242e', 'stroke-width': 7, 'stroke-dasharray': `${SWEEP} ${C}`, transform: 'rotate(135 64 64)' })
    );
    const arc = el('circle', { class: 'arc', cx: 64, cy: 64, r: 52, fill: 'none', stroke: `var(${colorVar})`, 'stroke-width': 7, 'stroke-dasharray': `0 ${C}`, transform: 'rotate(135 64 64)' });
    svg.append(arc);
    for (let i = 0; i <= 20; i++) {
      const th = (-135 + 270 * i / 20) * Math.PI / 180;
      const major = i % 5 === 0;
      const r0 = 44, r1 = major ? 37 : 40;
      svg.append(el('line', {
        x1: (64 + r0 * Math.sin(th)).toFixed(1), y1: (64 - r0 * Math.cos(th)).toFixed(1),
        x2: (64 + r1 * Math.sin(th)).toFixed(1), y2: (64 - r1 * Math.cos(th)).toFixed(1),
        stroke: major ? '#d9d9e2' : '#5c5c68', 'stroke-width': major ? 1.6 : 1
      }));
    }
    const needle = el('line', { class: 'needle', x1: 64, y1: 72, x2: 64, y2: 26, stroke: '#ffffff', 'stroke-width': 2.4, 'stroke-linecap': 'round' });
    svg.append(needle);
    svg.append(el('circle', { cx: 64, cy: 64, r: 6, fill: '#0a0a10', stroke: `var(${colorVar})`, 'stroke-width': 2 }));
    const pct = el('text', { x: 64, y: 104, 'text-anchor': 'middle', 'font-size': 20, 'font-weight': 700, fill: '#f2f2f6' });
    pct.textContent = '—';
    const lbl = el('text', { x: 64, y: 117, 'text-anchor': 'middle', 'font-size': 8, 'letter-spacing': 2, fill: '#b4b4c0' });
    lbl.textContent = 'LOAD'; // translated with the page
    svg.append(pct, lbl);
    return (p) => {
      const v = ok(p) ? clamp(p, 0, 100) : 0;
      arc.setAttribute('stroke-dasharray', `${(SWEEP * v / 100).toFixed(1)} ${C}`);
      needle.style.transform = `rotate(${(v * 2.7 - 135).toFixed(1)}deg)`;
      pct.textContent = ok(p) ? Math.round(p) + '%' : '—';
    };
  }
  const cpuDial = buildDial($('cpu-dial'), '--accent');
  const gpuDial = buildDial($('gpu-dial'), '--accent2');

  // ---------- clock ----------
  const DAYS = ['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'];
  function tickClock() {
    const d = new Date();
    text('clock', `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`);
    text('date', window.HUDI18n ? window.HUDI18n.dateLine(d) : `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} · ${DAYS[d.getDay()]}`);
  }
  tickClock();
  setInterval(tickClock, 1000);


  // ---------- internet: 5-minute averages in megabytes ----------
  const mbps = (v) => (!(typeof v === 'number' && Number.isFinite(v)) ? '—' : (v < 10 ? v.toFixed(2) : v.toFixed(1)) + ' MB/s');
  const mbv = (v) => (!(typeof v === 'number' && Number.isFinite(v)) ? '—' : v < 100 ? v.toFixed(1) + ' MB' : Math.round(v) + ' MB');
  const hhmm = (ms) => { const d = new Date(ms); return String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0'); };
  function net5View(n5) {
    if (!n5) return { w: null, label: '—', series: [] };
    const w = n5.last || n5.current;
    const label = n5.last ? `${hhmm(n5.last.start)}–${hhmm(n5.last.end)}` : t('first 5 min · {s} s', { s: Math.round((n5.current && n5.current.elapsed) || 0) });
    const series = [...n5.history.map((x) => x.downMBps), ...(n5.current ? [n5.current.downMBps] : [])].slice(-24);
    const upSeries = [...n5.history.map((x) => x.upMBps), ...(n5.current ? [n5.current.upMBps] : [])].slice(-24);
    return { w, label, series, upSeries };
  }

  // ---------- render ----------
  function render(m) {

    const cpu = m.cpu || {};
    text('cpu-name', shortName(cpu.name) || '—');
    cpuDial(cpu.load);
    text('cpu-temp', f(cpu.temp, 0, '°'));
    width('cpu-temp-bar', cpu.temp);
    text('cpu-clock', f(cpu.clock, 0, ' MHz'));
    text('cpu-power', f(cpu.power, 0, ' W'));
    text('cpu-volt', f(cpu.volt, 2, ' V'));
    if (ok(cpu.temp)) cpuPeak = cpuPeak === null ? cpu.temp : Math.max(cpuPeak, cpu.temp);
    text('cpu-peak', f(cpuPeak, 0, '°'));

    const gpu = m.gpu || {};
    text('gpu-name', shortName(gpu.name) || '—');
    gpuDial(gpu.load);
    text('gpu-temp', f(gpu.temp, 0, '°'));
    width('gpu-temp-bar', gpu.temp);
    text('gpu-clock', f(gpu.clock, 0, ' MHz'));
    text('gpu-power', f(gpu.power, 0, ' W'));
    text('gpu-vram', ok(gpu.vramUsed) ? `${gpu.vramUsed.toFixed(1)}/${f(gpu.vramTotal, 0)} GB` : '—');
    text('gpu-hot', f(gpu.hotspot, 0, '°'));

    const ram = m.ram || {};
    text('ram-load', f(ram.load, 0, '%'));
    width('ram-bar', ram.load);
    text('ram-used', ok(ram.usedGB) ? `${ram.usedGB.toFixed(1)} / ${f(ram.totalGB, 0)} GB` : '—');
    text('ram-free', ok(ram.availGB) ? t('{v} GB free', { v: ram.availGB.toFixed(1) }) : '—');

    const d = m.drive || {};
    text('drv-letter', (d.letter || 'C') + ':');
    text('drv-name', shortName(d.name) || t('Drive'));
    text('drv-used', f(d.usedPct, 0, '%'));
    text('drv-temp', f(d.temp, 0, '°'));
    width('drv-bar', d.usedPct);
    if (ok(d.totalBytes)) {
      const tb = (b) => b / 1e12;
      text('drv-space', t('{used} / {total} TB used', { used: tb(d.totalBytes - d.freeBytes).toFixed(2), total: tb(d.totalBytes).toFixed(1) }));
    } else text('drv-space', '—');
    text('drv-io', ok(d.readBps) || ok(d.writeBps) ? `R ${rate(d.readBps)} · W ${rate(d.writeBps)}` : '—');
    $('drv-io').title = ok(d.activity) ? `${d.activity.toFixed(0)}% busy` : '';

    const v5 = net5View(m.net5);
    text('net-down', '↓ ' + mbps(v5.w && v5.w.downMBps));
    text('net-up', '↑ ' + mbps(v5.w && v5.w.upMBps));
    text('net-total', v5.w ? `${v5.label} · \u2066↓ ${mbv(v5.w.downMB)} ↑ ${mbv(v5.w.upMB)}\u2069` : '—'); // LRI…PDI: keep the traffic figures in order inside Persian text
    const nmax = Math.max(0.01, ...v5.series);
    const step = 120 / 23, off = 24 - v5.series.length;
    $('net-spark').setAttribute('points', v5.series.map((v, i) => `${((i + off) * step).toFixed(1)},${(16 - 14 * v / nmax).toFixed(1)}`).join(' '));

    const p = m.power || {};
    const SRC = { wall: 'WALL', psu: 'PSU', estimate: 'EST.', battery: 'BATTERY', none: 'N/A' };
    text('pwr-src', SRC[p.source] ? t(SRC[p.source]) : '—');
    text('pwr-watts', f(p.watts, 0, ' W'));
    text('pwr-kwh', ok(p.sessionKWh) ? t('{v} kWh since on', { v: p.sessionKWh.toFixed(3) }) : '—');
    text('pwr-cost', money(eurOr(p.sessionEur, p.sessionKWh)));
    text('pwr-rate', ok(p.watts) ? `${money(ok(p.ratePerHourEur) ? p.ratePerHourEur : p.watts / 1000 * priceNow(p))}/h · ${cur.perKWh(priceNow(p))}` : '—');
    renderBattery(m.battery);
    text('today', money(eurOr(p.todayEur, p.todayKWh)));
    text('month', money(eurOr(p.monthEur, p.monthKWh)));
    renderHealth(m.health);
    text('uptime', dur(m.uptimeS));
  }


  // ---------- laptop battery ----------
  function hm(s) { const m = Math.round(s / 60); return m >= 60 ? t('{h} h {m} min', { h: Math.floor(m / 60), m: m % 60 }) : t('{m} min', { m }); }
  function renderBattery(b) {
    const e = document.getElementById('batt');
    if (!e) return;
    if (!b || !(typeof b.level === 'number' && isFinite(b.level))) { e.hidden = true; return; }
    e.hidden = false;
    e.dataset.state = b.state;
    e.dataset.low = String(b.level <= 20 && b.state === 'discharging');
    document.getElementById('batt-fill').style.width = `${Math.max(4, Math.min(100, b.level))}%`;
    let s = `${Math.round(b.level)}%`;
    if (b.state === 'discharging') s += ' · ' + (typeof b.remainingS === 'number' && b.remainingS > 0 ? t('{time} left', { time: hm(b.remainingS) }) : t('on battery'));
    else if (b.state === 'charging') s += ' · ' + t('charging');
    else s += ' · ' + t('plugged in');
    document.getElementById('batt-text').textContent = s;
  }
  const eurOr = (eur, kwh) => (ok(eur) ? eur : ok(kwh) ? kwh * price : null);
  const priceNow = (p) => (ok(p.priceNow) ? p.priceNow : price);

  // ---------- system health strip ----------
  function renderHealth(h) {
    const host = document.getElementById('alert');
    if (!host) return;
    const b = h && h.banner;
    host.parentElement.classList.toggle('has-alert', !!b);
    document.body.classList.toggle('alerting', !!b);
    if (b) {
      host.dataset.level = b.level;
      host.dataset.key = b.key;
      host.dataset.kill = b.kill ? JSON.stringify(b.kill) : '';
      document.getElementById('alert-text').textContent = b.text;
      host.title = b.text;
      const x = document.getElementById('alert-x');
      if (x) x.hidden = !!b.live;
    }
    const hb = document.getElementById('health');
    if (hb) {
      hb.dataset.level = h ? h.level : '';
      hb.title = !h ? t('System health: checking…') : h.level === 'ok' ? t('System health: no problems') : t('System health: {n} to look at', { n: h.count });
    }
  }
  for (const id of ['alert-open', 'health']) {
    const e = document.getElementById(id);
    if (!e) continue;
    e.addEventListener('click', () => {
      if (!window.hud) return;
      const host = document.getElementById('alert');
      const kill = id === 'alert-open' && host && host.dataset.kill ? JSON.parse(host.dataset.kill) : null;
      if (kill) window.hud.endTask(kill); else window.hud.openSettings('health');
    });
  }
  const ax = document.getElementById('alert-x');
  if (ax) ax.addEventListener('click', () => { const host = document.getElementById('alert'); if (window.hud) window.hud.ackHealth(host.dataset.key || 'all'); host.parentElement.classList.remove('has-alert'); });

  window.HUDBG.init({ host: document.body, width: 640, height: 420, sample: 'media/sample-wide.gif' });
  let lastLang = 'en';
  function applySettings(s) {
    if (window.HUDI18n && s.language && s.language !== lastLang) {
      lastLang = s.language;
      window.HUDI18n.applyToDocument(s.language);
      for (const e of document.querySelectorAll('[data-sig]')) delete e.dataset.sig; // redraw lists in the new language
    }
    price = Number(s.pricePerKWh) || 0;
    cur = window.HUDCurrency.formatter(s.currency || 'EUR', s.language || 'en');
    document.documentElement.dataset.font = s.fontTheme || 'oxanium';
    document.documentElement.dataset.design = s.design || 'hud';
    document.documentElement.dataset.theme = s.theme || 'crimson';
    const root = document.documentElement.style;
    if (s.accent) root.setProperty('--accent', s.accent);
    if (s.accent2) root.setProperty('--accent2', s.accent2);
    window.HUDBG.apply(s);
  }

  $('gear').addEventListener('click', () => window.hud && window.hud.openSettings());
  $('gear').addEventListener('contextmenu', (e) => { e.preventDefault(); if (window.hud) window.hud.openMenu(); });
  $('fs').addEventListener('click', () => window.hud && window.hud.setMode('fullscreen'));
  $('min').addEventListener('click', () => window.hud && window.hud.minimize && window.hud.minimize());
  window.addEventListener('keydown', (e) => { if (e.key === 'F11') { e.preventDefault(); if (window.hud) window.hud.setMode('fullscreen'); } });
  if (window.hud) {
    window.hud.onStats(render);
    window.hud.onSettings(applySettings);
  }
  // Exposed for testing with recorded data.
  window.__hud = { render, applySettings };
})();
