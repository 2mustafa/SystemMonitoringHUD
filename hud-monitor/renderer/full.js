'use strict';
// Full-screen dashboard. Layout is in rem; the root font size follows the screen,
// so the same design fills 1080p, 1440p, 4K and ultrawide monitors.
(() => {
  const $ = (id) => document.getElementById(id);
  const NS = 'http://www.w3.org/2000/svg';
  const HIST = 120;
  let price = 0.35;
  const hist = { cpuLoad: [], cpuTemp: [], gpuLoad: [], gpuTemp: [], power: [], down: [], up: [] };
  let cpuPeak = null;
  let gpuPeak = null;

  // ---------- scale ----------
  function scale() {
    const s = Math.min(window.innerWidth / 1920, window.innerHeight / 1080);
    document.documentElement.style.fontSize = Math.max(9, Math.min(48, 16 * s)) + 'px';
    if (window.HUDBG) window.HUDBG.resize(window.innerWidth, window.innerHeight);
  }
  window.addEventListener('resize', scale);

  // ---------- helpers ----------
  const t = (s, p) => (window.HUDI18n ? window.HUDI18n.t(s, p) : s);
  const ok = (v) => typeof v === 'number' && Number.isFinite(v);
  const f = (v, d = 0, unit = '') => (ok(v) ? v.toFixed(d) + unit : '—');
  const pad = (n) => String(n).padStart(2, '0');
  const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
  const text = (id, v) => { const el = $(id); if (el && el.textContent !== v) el.textContent = v; };
  const width = (id, pct) => { $(id).style.width = clamp(ok(pct) ? pct : 0, 0, 100) + '%'; };
  const shortName = (n) => String(n || '').replace(/^(AMD|Intel\(R\)|NVIDIA|Samsung SSD|WDC|WD_BLACK)\s+/i, '').replace(/\s+\d+-Core Processor$/i, '').trim();
  function rate(bps) {
    if (!ok(bps)) return '—';
    if (bps >= 1e9) return (bps / 1e9).toFixed(2) + ' GB/s';
    if (bps >= 1e6) return (bps / 1e6).toFixed(1) + ' MB/s';
    if (bps >= 1e3) return (bps / 1e3).toFixed(0) + ' KB/s';
    return bps.toFixed(0) + ' B/s';
  }
  const gb = (v) => (!ok(v) ? '—' : v >= 1000 ? (v / 1024).toFixed(2) + ' TB' : v.toFixed(1) + ' GB');
  let cur = window.HUDCurrency.formatter('EUR', 'en');
  const money = (v) => cur.money(v);
  function dur(s) {
    if (!ok(s)) return '—';
    s = Math.floor(s);
    const d = Math.floor(s / 86400), h = Math.floor((s % 86400) / 3600), m = Math.floor((s % 3600) / 60);
    return d > 0 ? `${d}d ${h}h ${pad(m)}m` : `${h}h ${pad(m)}m ${pad(s % 60)}s`;
  }
  function el(tag, attrs, parent) {
    const e = document.createElementNS(NS, tag);
    for (const k in attrs) e.setAttribute(k, attrs[k]);
    if (parent) parent.append(e);
    return e;
  }
  function push(arr, v) { arr.push(ok(v) ? v : null); while (arr.length > HIST) arr.shift(); }

  // ---------- temperature dial (0–100 °C) ----------
  function buildDial(svg, colorVar) {
    const c = 115, r = 96, C = 2 * Math.PI * r, SWEEP = C * 0.75;
    el('circle', { cx: c, cy: c, r: 110, fill: 'rgba(8,8,13,.55)', stroke: '#2c2c38', 'stroke-width': 2 }, svg);
    el('circle', { cx: c, cy: c, r, fill: 'none', stroke: '#262631', 'stroke-width': 10, 'stroke-dasharray': `${SWEEP} ${C}`, transform: `rotate(135 ${c} ${c})` }, svg);
    el('circle', { cx: c, cy: c, r, fill: 'none', stroke: '#e5322d', 'stroke-width': 10, 'stroke-dasharray': `0 ${SWEEP * 0.85} ${SWEEP * 0.15} ${C}`, transform: `rotate(135 ${c} ${c})`, opacity: 0.5 }, svg);
    const arc = el('circle', { class: 'arc', cx: c, cy: c, r, fill: 'none', stroke: `var(${colorVar})`, 'stroke-width': 10, 'stroke-dasharray': `0 ${C}`, transform: `rotate(135 ${c} ${c})` }, svg);
    for (let i = 0; i <= 20; i++) {
      const th = (-135 + 270 * i / 20) * Math.PI / 180, major = i % 4 === 0;
      const r0 = 84, r1 = major ? 71 : 78;
      el('line', { x1: (c + r0 * Math.sin(th)).toFixed(1), y1: (c - r0 * Math.cos(th)).toFixed(1), x2: (c + r1 * Math.sin(th)).toFixed(1), y2: (c - r1 * Math.cos(th)).toFixed(1), stroke: major ? '#dcdce6' : '#5c5c6a', 'stroke-width': major ? 2.2 : 1.2 }, svg);
      if (major) {
        const t = el('text', { x: (c + 58 * Math.sin(th)).toFixed(1), y: (c - 58 * Math.cos(th) + 5).toFixed(1), 'text-anchor': 'middle', 'font-size': 13, fill: '#babac8' }, svg);
        t.textContent = String(i * 5);
      }
    }
    const needle = el('line', { class: 'needle', x1: c, y1: c + 14, x2: c, y2: c - 80, stroke: '#ffffff', 'stroke-width': 3.5, 'stroke-linecap': 'round' }, svg);
    el('circle', { cx: c, cy: c, r: 10, fill: '#0a0a10', stroke: `var(${colorVar})`, 'stroke-width': 3 }, svg);
    const val = el('text', { x: c, y: 200, 'text-anchor': 'middle', 'font-size': 34, 'font-weight': 700, fill: '#f4f4f8' }, svg);
    const lbl = el('text', { x: c, y: 220, 'text-anchor': 'middle', 'font-size': 11, 'letter-spacing': 3, fill: '#b8b8c6' }, svg);
    lbl.textContent = 'TEMP °C';
    return (t) => {
      const v = ok(t) ? clamp(t, 0, 100) : 0;
      arc.setAttribute('stroke-dasharray', `${(SWEEP * v / 100).toFixed(1)} ${C}`);
      needle.style.transform = `rotate(${(v * 2.7 - 135).toFixed(1)}deg)`;
      val.textContent = ok(t) ? Math.round(t) + '°' : '—';
    };
  }
  const cpuDial = buildDial($('cpu-dial'), '--accent');
  const gpuDial = buildDial($('gpu-dial'), '--accent2');

  // ---------- graphs ----------
  function drawGraph(svg, series) {
    const w = 600, h = 100;
    while (svg.firstChild) svg.firstChild.remove();
    for (const g of [0.25, 0.5, 0.75]) el('line', { x1: 0, y1: h * g, x2: w, y2: h * g, stroke: '#2c2c38', 'stroke-width': 1, 'vector-effect': 'non-scaling-stroke' }, svg);
    for (const s of series) {
      const step = w / (HIST - 1), off = HIST - s.data.length;
      const pts = [];
      s.data.forEach((v, i) => { if (v !== null) pts.push([(i + off) * step, h - 2 - (h - 4) * clamp((v - s.min) / (s.max - s.min), 0, 1)]); });
      if (pts.length < 2) continue;
      const p = pts.map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`).join(' ');
      if (s.fill) el('polygon', { points: `${pts[0][0].toFixed(1)},${h} ${p} ${pts[pts.length - 1][0].toFixed(1)},${h}`, fill: s.color, 'fill-opacity': 0.18 }, svg);
      el('polyline', { points: p, fill: 'none', stroke: s.color, 'stroke-width': s.width || 2.2, 'vector-effect': 'non-scaling-stroke' }, svg);
    }
  }

  // 5-minute bars (last 2 h): download bars + upload line
  function drawBars(svg, down, up, color) {
    const w = 600, h = 100, slots = 24, bw = w / slots;
    while (svg.firstChild) svg.firstChild.remove();
    for (const g of [0.25, 0.5, 0.75]) el('line', { x1: 0, y1: h * g, x2: w, y2: h * g, stroke: '#2c2c38', 'stroke-width': 1, 'vector-effect': 'non-scaling-stroke' }, svg);
    const max = Math.max(0.05, ...down, ...up) * 1.1;
    const off = slots - down.length;
    down.forEach((v, i) => {
      const bh = Math.max(1, (h - 2) * v / max);
      el('rect', { x: ((i + off) * bw + 2).toFixed(1), y: (h - bh).toFixed(1), width: (bw - 4).toFixed(1), height: bh.toFixed(1), fill: color, 'fill-opacity': i === down.length - 1 ? 0.45 : 0.8 }, svg);
    });
    if (up.length > 1) {
      el('polyline', { points: up.map((v, i) => `${((i + off) * bw + bw / 2).toFixed(1)},${(h - 2 - (h - 4) * v / max).toFixed(1)}`).join(' '), fill: 'none', stroke: '#f4f4f8', 'stroke-width': 1.8, 'vector-effect': 'non-scaling-stroke' }, svg);
    }
  }

  // ---------- clock ----------
  const DAYS = ['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'];
  function tick() {
    const d = new Date();
    text('clock', `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`);
    text('date', window.HUDI18n ? window.HUDI18n.dateLine(d, '  ·  ') : `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}  ·  ${DAYS[d.getDay()]}`);
  }
  tick();
  setInterval(tick, 1000);

  // ---------- on-time history ----------
  const hours = (h) => (!ok(h) ? '—' : h < 10 ? h.toFixed(1) + ' h' : Math.round(h) + ' h');
  const kwh = (k) => (!ok(k) ? '—' : k < 10 ? k.toFixed(2) : k.toFixed(1));
  function renderHistory(h) {
    if (!h) return;
    for (const k of ['today', 'week', 'month']) {
      text(`h-${k}-on`, hours(h[k].onH));
      text(`h-${k}-kwh`, kwh(h[k].totalKWh));
      text(`h-${k}-cost`, money(eurOr(h[k].totalEur, h[k].totalKWh)));
    }
    text('hist-src', h.source === 'windows' ? t('FROM WINDOWS') : t('MEASURED'));
    const est = h.month.totalKWh > 0 ? Math.round(100 * h.month.estimatedKWh / h.month.totalKWh) : 0;
    text('h-foot', h.source === 'windows'
      ? t(h.avgMeasured ? 'Avg {w} W · {p}% of month estimated' : 'Avg {w} W (assumed) · {p}% of month estimated', { w: Math.round(h.avgW), p: est })
      : t('Avg {w} W · Windows history not available', { w: Math.round(h.avgW) }));
    const bars = $('h-bars');
    // Bar height = energy used that day, so it follows the cost (hours on are in the tooltip).
    const max = Math.max(0.05, ...h.days7.map((d) => (ok(d.totalKWh) ? d.totalKWh : 0)));
    if (bars.children.length !== 7) {
      bars.replaceChildren(...h.days7.map((_, i) => {
        const b = document.createElement('div'); b.className = 'bar7' + (i === 6 ? ' today' : '');
        b.append(document.createElement('i'), document.createElement('span'));
        return b;
      }));
    }
    h.days7.forEach((d, i) => {
      const b = bars.children[i];
      b.firstChild.style.height = `${Math.max(2, (100 * (ok(d.totalKWh) ? d.totalKWh : 0)) / max)}%`;
      b.lastChild.textContent = t(d.label);
      b.title = t('{day}: {h} on · {kwh} kWh · {cost}', { day: t(d.label), h: hours(d.onH), kwh: kwh(d.totalKWh), cost: money(eurOr(d.totalEur, d.totalKWh)) });
    });
  }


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
    const cpu = m.cpu || {}, gpu = m.gpu || {}, ram = m.ram || {}, d = m.drive || {}, n = m.net || {}, p = m.power || {};
    const css = getComputedStyle(document.documentElement);
    const A = css.getPropertyValue('--accent').trim() || '#e5322d';
    const B = css.getPropertyValue('--accent2').trim() || '#1fb5a8';

    text('sys-label', [shortName(cpu.name), shortName(gpu.name), ok(ram.totalGB) ? `${Math.round(ram.totalGB)} GB RAM` : ''].filter(Boolean).join('  /  ') || t('WORKSTATION'));
    text('uptime', dur(m.uptimeS));
    text('today', money(eurOr(p.todayEur, p.todayKWh)));
    text('month', money(eurOr(p.monthEur, p.monthKWh)));
    renderHealth(m.health);
    renderTop(m.procs === undefined ? null : m.procs);

    // CPU
    text('cpu-name', shortName(cpu.name) || '—');
    cpuDial(cpu.temp);
    if (ok(cpu.temp)) cpuPeak = cpuPeak === null ? cpu.temp : Math.max(cpuPeak, cpu.temp);
    text('cpu-load', f(cpu.load, 0, '%'));
    width('cpu-bar', cpu.load);
    text('cpu-clock', ok(cpu.clock) ? (cpu.clock / 1000).toFixed(2) + ' GHz' : '—');
    text('cpu-power', f(cpu.power, 0, ' W'));
    text('cpu-volt', f(cpu.volt, 2, ' V'));
    const recent = hist.cpuLoad.filter(ok);
    text('cpu-avg', recent.length ? (recent.reduce((a, b) => a + b, 0) / recent.length).toFixed(0) + '%' : '—');
    text('cpu-peak', f(cpuPeak, 0, '°'));
    text('cpu-max', f(cpu.coreMax, 0, '%'));

    // GPU
    text('gpu-name', shortName(gpu.name) || '—');
    gpuDial(gpu.temp);
    text('gpu-load', f(gpu.load, 0, '%'));
    width('gpu-bar', gpu.load);
    text('gpu-clock', f(gpu.clock, 0, ' MHz'));
    text('gpu-power', f(gpu.power, 0, ' W'));
    text('gpu-vram', ok(gpu.vramUsed) ? `${gpu.vramUsed.toFixed(1)} / ${f(gpu.vramTotal, 0)} GB` : '—');
    if (ok(gpu.temp)) gpuPeak = gpuPeak === null ? gpu.temp : Math.max(gpuPeak, gpu.temp);
    text('gpu-peak', f(gpuPeak, 0, '°'));
    text('gpu-hot', f(gpu.hotspot, 0, '°'));
    text('gpu-mem', f(gpu.memLoad, 0, '%'));

    push(hist.cpuLoad, cpu.load); push(hist.cpuTemp, cpu.temp);
    push(hist.gpuLoad, gpu.load); push(hist.gpuTemp, gpu.temp);
    push(hist.power, p.watts); push(hist.down, n.downBps); push(hist.up, n.upBps);
    drawGraph($('cpu-graph'), [{ data: hist.cpuLoad, min: 0, max: 100, color: A, fill: true }, { data: hist.cpuTemp, min: 20, max: 100, color: '#f4f4f8', width: 1.8 }]);
    drawGraph($('gpu-graph'), [{ data: hist.gpuLoad, min: 0, max: 100, color: B, fill: true }, { data: hist.gpuTemp, min: 20, max: 100, color: '#f4f4f8', width: 1.8 }]);
    const pmax = Math.max(100, ...hist.power.filter(ok)) * 1.1;
    drawGraph($('pwr-graph'), [{ data: hist.power, min: 0, max: pmax, color: A, fill: true }]);

    // RAM
    text('ram-load', f(ram.load, 0, '%'));
    width('ram-bar', ram.load);
    text('ram-used', ok(ram.usedGB) ? `${ram.usedGB.toFixed(1)} / ${f(ram.totalGB, 0)} GB` : '—');
    text('ram-free', ok(ram.availGB) ? t('{v} GB free', { v: ram.availGB.toFixed(1) }) : '—');

    // Drive
    text('drv-letter', (d.letter || 'C') + ':');
    text('drv-name', shortName(d.name) || t('Drive'));
    text('drv-used', f(d.usedPct, 0, '%'));
    text('drv-temp', f(d.temp, 0, '°'));
    width('drv-bar', d.usedPct);
    text('drv-space', ok(d.totalBytes) ? `${((d.totalBytes - d.freeBytes) / 1e12).toFixed(2)} / ${(d.totalBytes / 1e12).toFixed(1)} TB` : '—');
    text('drv-io', ok(d.readBps) || ok(d.writeBps) ? `R ${rate(d.readBps)} · W ${rate(d.writeBps)}` : '—');

    // Network
    text('net-name', n.name ? shortName(n.name) : '—');
    const v5 = net5View(m.net5);
    text('net-down', mbps(v5.w && v5.w.downMBps));
    text('net-up', mbps(v5.w && v5.w.upMBps));
    text('net-total', v5.w ? `${v5.label}  ·  \u2066↓ ${mbv(v5.w.downMB)}  ↑ ${mbv(v5.w.upMB)}\u2069` : '—'); // LRI…PDI: keep the traffic figures in order inside Persian text
    drawBars($('net-graph'), v5.series, v5.upSeries, B);

    renderHistory(m.history);

    // Power
    const SRC = { wall: 'WALL', psu: 'PSU', estimate: 'ESTIMATE', battery: 'BATTERY', none: 'NO DATA' };
    text('pwr-src', SRC[p.source] ? t(SRC[p.source]) : '—');
    text('pwr-watts', f(p.watts, 0, ' W'));
    text('pwr-cost', money(eurOr(p.sessionEur, p.sessionKWh)));
    text('pwr-rate', ok(p.watts) ? money(ok(p.ratePerHourEur) ? p.ratePerHourEur : p.watts / 1000 * priceNow(p)) : '—');
    renderBattery(m.battery);
    text('pwr-kwh', ok(p.sessionKWh) ? `${p.sessionKWh.toFixed(3)} kWh · ${cur.perKWh(priceNow(p))}` : '—');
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


  // ---------- top apps per section ----------
  const TOP_FMT = {
    cpu: (v) => `${v < 10 ? v.toFixed(1) : Math.round(v)}%`,
    gpu: (v) => `${Math.round(v)}%`,
    ram: (v) => (v >= 1e9 ? `${(v / 1e9).toFixed(1)} GB` : `${Math.round(v / 1e6)} MB`),
    power: (v) => `~${Math.round(v)} W`
  };
  function topNode(tag, cls, txt) { const e = document.createElement(tag); if (cls) e.className = cls; if (txt !== undefined) e.textContent = txt; return e; }
  // A list with less room than rows (short screens, tall fonts) hides the rows that don't fit
  // completely instead of cutting one in half.
  function fitTop() {
    for (const box of document.querySelectorAll('.top3.v')) {
      const rows = box.querySelectorAll('.tp');
      for (const r of rows) r.style.visibility = '';
      const bottom = box.getBoundingClientRect().bottom + 0.5;
      for (const r of rows) if (r.getBoundingClientRect().bottom > bottom) r.style.visibility = 'hidden';
    }
  }
  window.addEventListener('resize', () => requestAnimationFrame(fitTop));

  function renderTop(pr) {
    for (const k of ['cpu', 'gpu', 'ram', 'power']) {
      const box = document.getElementById(`top-${k}`);
      if (!box) continue;
      const list = pr && pr.top ? pr.top[k] : null;
      const sig = JSON.stringify([window.HUDI18n ? window.HUDI18n.lang : 'en', list ? list.map((x) => [x.name, x.count, TOP_FMT[k](x.value)]) : pr === null ? 'none' : 'wait']);
      if (box.dataset.sig === sig) continue;
      box.dataset.sig = sig;
      box.textContent = '';
      if (box.dataset.label) box.appendChild(topNode('span', 'tl', box.dataset.label));
      if (!list) { box.appendChild(topNode('span', 'none', t('reading processes…'))); continue; }
      if (!list.length) { box.appendChild(topNode('span', 'none', k === 'gpu' ? t('no app is using the GPU') : t('nothing busy'))); continue; }
      for (const x of list) {
        const b = topNode('button', 'tp');
        b.type = 'button';
        b.title = `${x.name}${x.count > 1 ? ' · ' + t('{n} processes', { n: x.count }) : ''} · ${t('click to end it (asks first)')}`;
        const n = topNode('span', 'n', x.name);
        if (x.count > 1) n.appendChild(topNode('span', 'c', ` ×${x.count}`));
        b.append(n, topNode('b', null, TOP_FMT[k](x.value)), topNode('i', null, '✕'));
        b.addEventListener('click', () => window.hud && window.hud.endTask({ name: x.name, pid: x.pid, group: true }));
        box.appendChild(b);
      }
    }
    fitTop();
  }

  // ---------- settings / controls ----------
  window.HUDBG.init({ host: document.body, width: window.innerWidth, height: window.innerHeight, sample: 'media/sample-wide.gif' });
  scale();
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
  $('btn-menu').addEventListener('click', () => window.hud && window.hud.openSettings());
  $('btn-window').addEventListener('click', () => window.hud && window.hud.setMode('window'));
  $('btn-min').addEventListener('click', () => window.hud && window.hud.minimize && window.hud.minimize());
  window.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' || e.key === 'F11') { e.preventDefault(); if (window.hud) window.hud.setMode('window'); }
  });
  window.addEventListener('contextmenu', (e) => { e.preventDefault(); if (window.hud) window.hud.openMenu(); });

  if (window.hud) {
    window.hud.onStats(render);
    window.hud.onSettings(applySettings);
  }
  window.__hud = { render, applySettings };
})();
