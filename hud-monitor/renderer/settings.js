'use strict';
(function () {
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => Array.from(r.querySelectorAll(s));
  const TABS = ['general', 'look', 'price', 'alerts', 'health', 'procs', 'sensors', 'about'];
  let prSort = 'cpu';
  const BG_OTHERS = [['live', 'Live (animated)'], ['ink', 'Ink & smoke'], ['nebula', 'Nebula'], ['hex', 'Hex grid'], ['carbon', 'Carbon'], ['plain', 'Plain'], ['image', 'Image / GIF'], ['slideshow', 'Slideshow folder'], ['video', 'Video']];
  const DESIGN_TEXT = { hud: 'Angled cut corners', glass: 'Frosted, rounded', neon: 'Glowing edges', minimal: 'No frames' };
  let P = null;
  let tab = 'general';
  let cur = window.HUDCurrency.formatter('EUR', 'en');
  const tr = (s, p) => window.HUDI18n.t(s, p);
  let lastLang = 'en';
  const loc = () => (window.HUDI18n.lang === 'fa' ? 'fa-IR-u-ca-persian-nu-latn' : undefined);

  // ---------- helpers ----------
  const ok = (v) => typeof v === 'number' && Number.isFinite(v);
  const ct = (v) => cur.priceNumber(v);
  const when = (ms) => (ok(ms) ? new Date(ms).toLocaleString(loc(), { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : '—');
  const hhmm = (ms) => new Date(ms).toLocaleTimeString(loc(), { hour: '2-digit', minute: '2-digit' });
  const base = (p) => (p ? String(p).split(/[\\/]/).pop() : '');
  function el(tag, cls, text) {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text !== undefined && text !== null) e.textContent = text;
    return e;
  }
  function svgEl(tag, attrs, parent) {
    const e = document.createElementNS('http://www.w3.org/2000/svg', tag);
    for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
    if (parent) parent.appendChild(e);
    return e;
  }
  let toastTimer = null;
  function toast(msg, bad) {
    const t = $('#toast');
    t.textContent = msg;
    t.classList.toggle('bad', !!bad);
    t.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { t.hidden = true; }, 3200);
  }
  // Fill a <select> only when its options change, so an open list or focus isn't disturbed.
  function options(sel, list) {
    const sig = JSON.stringify(list);
    if (sel.dataset.sig === sig) return;
    sel.dataset.sig = sig;
    sel.textContent = '';
    for (const [v, label] of list) { const o = el('option', null, label); o.value = String(v); sel.appendChild(o); }
  }
  function setVal(e, v) {
    if (e.type === 'checkbox') { e.checked = !!v; return; }
    if (e.type === 'radio') { e.checked = String(e.value) === String(v); return; }
    if (document.activeElement === e) return; // don't overwrite while typing
    const s = v === null || v === undefined ? '' : String(v);
    if (e.tagName === 'SELECT' && !Array.from(e.options).some((o) => o.value === s)) return;
    e.value = s;
  }

  // ---------- tabs ----------
  function showTab(t) {
    if (!TABS.includes(t)) t = 'general';
    tab = t;
    for (const s of $$('section[data-panel]')) s.classList.toggle('on', s.dataset.panel === t);
    for (const b of $$('#nav button')) { if (b.dataset.tab === t) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current'); }
    $('#main').scrollTop = 0;
  }
  $('#nav').addEventListener('click', (e) => { const b = e.target.closest('button[data-tab]'); if (b) showTab(b.dataset.tab); });

  // ---------- saving ----------
  async function save(patch, source) {
    const r = await window.cfg.set(patch);
    if (!r) return;
    const bad = r.errors && Object.keys(r.errors).length;
    if (source) source.classList.toggle('invalid', !!bad);
    if (bad) toast(tr('That value is outside the allowed range.'), true);
    P = r;
    render();
  }
  for (const e of $$('[data-key]')) {
    e.addEventListener('change', () => {
      let v;
      if (e.type === 'checkbox') v = e.checked;
      else if (e.type === 'radio') { if (!e.checked) return; v = e.value; } else v = e.value;
      if (e.dataset.type === 'num') {
        v = Number(String(v).replace(',', '.'));
        if (!Number.isFinite(v)) { e.classList.add('invalid'); toast(tr('Please enter a number.'), true); return; }
      }
      save({ [e.dataset.key]: v }, e);
    });
  }
  $('#startup').addEventListener('change', async (e) => { const r = await window.cfg.action('setStartup', e.target.checked); if (r) { P = r; render(); } });
  document.addEventListener('click', async (e) => {
    const b = e.target.closest('[data-action]');
    if (!b) return;
    b.disabled = true;
    try {
      const r = await window.cfg.action(b.dataset.action, b.dataset.arg);
      if (r && !r.error) { P = r; render(); }
      if (b.dataset.action === 'refreshPrice') toast(P && P.price && P.price.error ? tr('Could not update: {e}', { e: P.price.error }) : tr('Price updated.'), !!(P && P.price && P.price.error));
      if (b.dataset.action === 'refreshHealth') toast(tr('Health check finished.'));
      if (b.dataset.action === 'kill' && r && r.endResult && r.endResult.ok && r.endResult.ended) toast(r.endResult.ended === 1 ? tr('Ended 1 process.') : tr('Ended {n} processes.', { n: r.endResult.ended }));
    } finally { b.disabled = false; }
  });

  // ---------- render ----------
  function render() {
    if (!P) return;
    const s = P.settings;
    const m = P.meta;
    if (m.language !== lastLang) {
      lastLang = m.language;
      window.HUDI18n.applyToDocument(m.language, { rtl: true });
      for (const e of $$('[data-sig]')) delete e.dataset.sig;
      for (const e of $$('[data-built]')) { delete e.dataset.built; e.textContent = ''; }
    }
    cur = window.HUDCurrency.formatter(s.currency || 'EUR', m.language || 'en');
    options($('#currency'), m.currencies.map((c) => [c.code, `${tr(c.name)} (${m.language === 'fa' ? c.symFa : c.sym})`]));
    const theme = m.themes.find((t) => t.id === s.theme);
    const root = document.documentElement.style;
    root.setProperty('--accent', theme ? theme.accent : s.accent);
    root.setProperty('--accent2', theme ? theme.accent2 : s.accent2);
    $('#ver').textContent = `Version ${m.version}`;
    $('#about-ver').textContent = m.version;

    // dynamic option lists
    const bgList = [['wallpapers', tr('All wallpapers (changing)')], ...m.wallpapers.map((w) => [`wp:${w.id}`, tr(w.name)]), ...BG_OTHERS.map(([v, l]) => [v, tr(l)])];
    for (const sel of $$('.bg-select')) options(sel, bgList);
    const detected = m.countries.find((c) => c.code === s.priceCountryEffective);
    options($('#country'), [['', tr('Automatic (Windows region: {c})', { c: detected ? tr(detected.name) : s.priceCountryEffective || '—' })], ...m.countries.map((c) => [c.code, tr(c.name)])]);
    const autoZone = m.countryZone[s.priceCountryEffective];
    const autoZoneName = (m.zones.find((z) => z.id === autoZone) || {}).name;
    options($('#zone'), [['', tr('Automatic ({z})', { z: tr(autoZoneName || 'Germany / Luxembourg') })], ...m.zones.map((z) => [z.id, `${tr(z.name)} (${z.id})`])]);
    const adapters = m.adapters.slice();
    if (s.networkAdapter && !adapters.includes(s.networkAdapter)) adapters.push(s.networkAdapter);
    options($('#adapter'), [['', tr('Automatic (busiest adapter)')], ...adapters.map((a) => [a, a])]);
    const letters = new Set([s.diskLetter]);
    if (P.health) for (const d of P.health.drives || []) for (const v of d.volumes || []) letters.add(v.letter);
    if (letters.size < 2) 'CDEFGH'.split('').forEach((l) => letters.add(l));
    options($('#diskLetter'), [...letters].filter(Boolean).sort().map((l) => [l, `${l}:`]));

    for (const e of $$('[data-key]')) setVal(e, s[e.dataset.key]);
    $('#startup').checked = !!m.startup;
    const f = m.files;
    $('#bg-file').textContent = s.background === 'image' ? base(f.image) || tr('Built-in sample until you choose a file') : s.background === 'slideshow' ? base(f.slideshow) || tr('Choose a folder') : s.background === 'video' ? base(f.video) || tr('Choose a file') : tr('Built-in');
    $('#custom-colors').hidden = s.theme !== 'custom';

    renderThemes(m.themes, s);
    renderDesigns(m.designs, s);
    renderPrice();
    renderHealth();
    renderProcs();

    // sensors
    $('#lhm-state').textContent = m.lhmOk ? tr('Connected: CPU temperature and power are available.') : tr('Not running: CPU temperature and PSU power are missing.');
    $('#btn-sensors').disabled = m.platform !== 'win32';
    $('#btn-ev').hidden = m.platform !== 'win32';
    $('#files').textContent = f.settings;
    $('#side-lhm').textContent = m.lhmOk ? tr('connected') : tr('not running');
  }

  function renderThemes(themes, s) {
    const box = $('#themes');
    if (!box.dataset.built) {
      box.dataset.built = '1';
      for (const t of [...themes, { id: 'custom', name: 'Custom', accent: s.accent, accent2: s.accent2, wallpaper: '' }]) {
        const b = el('button', 'theme');
        b.type = 'button';
        b.dataset.id = t.id;
        b.setAttribute('role', 'radio');
        const sw = el('span', 'sw');
        const i1 = el('i'); const i2 = el('i');
        sw.append(i1, i2);
        b.append(sw, el('b', null, tr(t.name)));
        box.appendChild(b);
        b.addEventListener('click', () => save({ theme: t.id }));
      }
    }
    for (const b of $$('.theme', box)) {
      const t = themes.find((x) => x.id === b.dataset.id) || { accent: s.accent, accent2: s.accent2, wallpaper: '' };
      b.setAttribute('aria-checked', String(s.theme === b.dataset.id));
      const sw = $('.sw', b);
      const [i1, i2] = sw.querySelectorAll('i');
      i1.style.background = t.accent; i2.style.background = t.accent2;
      if (t.wallpaper && t.wallpaper.startsWith('wp:')) sw.style.backgroundImage = `linear-gradient(180deg, rgba(0,0,0,.05), rgba(0,0,0,.55)), url('wallpapers/${t.wallpaper.slice(3)}.jpg')`;
      else sw.style.backgroundImage = `radial-gradient(circle at 75% 30%, ${t.accent}55, transparent 60%), radial-gradient(circle at 20% 80%, ${t.accent2}44, transparent 55%), linear-gradient(135deg, #10111a, #06070b)`;
    }
  }

  function renderDesigns(designs, s) {
    const box = $('#designs');
    if (!box.dataset.built) {
      box.dataset.built = '1';
      for (const d of designs) {
        const b = el('button', 'design');
        b.type = 'button';
        b.dataset.id = d.id;
        b.setAttribute('role', 'radio');
        const pv = el('span', 'pv'); pv.appendChild(el('span'));
        b.append(pv, el('b', null, tr(d.name.split(' (')[0])), el('small', null, tr(DESIGN_TEXT[d.id] || '')));
        b.addEventListener('click', () => save({ design: d.id }));
        box.appendChild(b);
      }
    }
    for (const b of $$('.design', box)) b.setAttribute('aria-checked', String(s.design === b.dataset.id));
  }

  // ---------- price ----------
  function renderPrice() {
    const s = P.settings;
    const p = P.price;
    const euro = (s.currency || 'EUR') === 'EUR';
    const mode = euro ? s.priceMode : 'manual';
    for (const b of $$('.mode-box')) b.classList.toggle('on', b.dataset.mode === mode);
    for (const inp of $$('input[name="priceMode"]')) {
      const off = !euro && inp.value !== 'manual';
      inp.disabled = off;
      inp.closest('.choice').classList.toggle('off', off);
      if (!euro) inp.checked = inp.value === 'manual';
    }
    $('#eur-only').hidden = euro;
    const kind = s.priceManualKind || 'flat';
    for (const r of $$('.mode-box[data-mode="manual"] [class*="k-"]')) {
      const kinds = ['flat', 'daynight', 'tiered'].filter((k) => r.classList.contains(`k-${k}`) || r.classList.contains(`k-${k}-only`));
      if (kinds.length) r.classList.toggle('hide', !kinds.includes(kind));
    }
    for (const u of $$('.cur-unit')) u.textContent = cur.inputUnit;
    renderTiers(s);
    if (!p) return;
    $('#p-now').textContent = '';
    $('#p-now').append(document.createTextNode(ct(p.eurPerKWh)), el('em', null, cur.priceUnit));
    $('#p-label').textContent = p.label || '';
    $('#p-updated').textContent = s.priceMode === 'manual' ? '' : p.updatedAt ? tr('Updated {t}', { t: when(p.updatedAt) }) : tr('Not downloaded yet');
    const err = $('#p-error');
    err.hidden = !p.error || s.priceMode === 'manual';
    err.textContent = p.error ? (p.source === 'fallback' ? tr('Could not download prices: {e}. Using your own price for now.', { e: p.error }) : tr('Could not download prices: {e}. Using the last known value for now.', { e: p.error })) : '';
    $('#side-price').textContent = cur.perKWh(p.eurPerKWh);
    if (s.priceMode === 'dynamic') drawChart(p);
  }

  function drawChart(p) {
    const svg = $('#p-chart');
    const axis = $('#p-axis');
    svg.textContent = '';
    axis.textContent = '';
    const now = Date.now();
    const d0 = new Date(now);
    const start = new Date(d0.getFullYear(), d0.getMonth(), d0.getDate()).getTime();
    const end = start + 2 * 86400000;
    const W = 960, H = 200, pad = 4;
    const curve = (p.curve || []).filter((x) => x[0] >= start && x[0] < end);
    $('#p-license').textContent = `${tr('Exchange prices: Energy-Charts.info (Fraunhofer ISE)')}${p.license ? ' · ' + p.license : ''}`;
    if (!curve.length) {
      svgEl('text', { x: W / 2, y: H / 2, 'text-anchor': 'middle', fill: '#7d8095', 'font-size': 16 }, svg).textContent = tr('No exchange prices yet: press "Update now" or check the internet connection.');
      $('#p-cheap').textContent = '';
      return;
    }
    const step = (p.stepMin || 60) * 60000;
    const vals = curve.map((x) => x[1]);
    const lo = Math.min(0, ...vals);
    const hi = Math.max(...vals) * 1.08 || 1;
    const y = (v) => pad + (H - 2 * pad) * (1 - (v - lo) / (hi - lo));
    const x = (t) => ((t - start) / (end - start)) * W;
    // grid
    for (const g of [0.25, 0.5, 0.75]) svgEl('line', { x1: 0, x2: W, y1: pad + (H - 2 * pad) * g, y2: pad + (H - 2 * pad) * g, stroke: '#262836', 'stroke-width': 1, 'vector-effect': 'non-scaling-stroke' }, svg);
    svgEl('line', { x1: x(start + 86400000), x2: x(start + 86400000), y1: 0, y2: H, stroke: '#3a3d52', 'stroke-width': 1, 'stroke-dasharray': '4 4', 'vector-effect': 'non-scaling-stroke' }, svg);
    const cs = getComputedStyle(document.documentElement);
    const acc = cs.getPropertyValue('--accent').trim();
    const acc2 = cs.getPropertyValue('--accent2').trim();
    const ch = p.cheapest;
    for (const [t, v] of curve) {
      const isNow = now >= t && now < t + step;
      const cheap = ch && t >= ch.start - step + 1 && t < ch.end;
      const top = y(Math.max(v, 0)), bot = y(Math.min(v, 0));
      svgEl('rect', { x: x(t) + 0.6, y: top, width: Math.max(0.8, x(t + step) - x(t) - 1.2), height: Math.max(1, bot - top), fill: isNow ? acc : cheap ? acc2 : '#3b3e57', opacity: t + step < now && !isNow ? 0.55 : 1 }, svg);
    }
    svgEl('line', { x1: x(now), x2: x(now), y1: 0, y2: H, stroke: '#ffffff', 'stroke-width': 1.5, 'vector-effect': 'non-scaling-stroke' }, svg);
    const tomorrow = new Date(start + 86400000).toLocaleDateString(loc(), { weekday: 'short' });
    const marks = [[0, '0:00'], [6, '6:00'], [12, '12:00'], [18, '18:00'], [24, `${tomorrow} 0:00`], [30, '6:00'], [36, '12:00'], [42, '18:00']];
    for (const [h, label] of marks) {
      const sp = el('span', null, label);
      sp.style.left = `${(h / 48) * 100}%`;
      if (h === 0) sp.style.transform = 'none';
      axis.appendChild(sp);
    }
    const max = Math.max(...vals), min = Math.min(...vals);
    let text = tr('Range {a}–{b} {u}', { a: ct(min), b: ct(max), u: cur.sub || '' });
    if (ch) text = `${tr('Cheapest 3 h: {from}–{to} · Ø {p} {u}', { from: hhmm(ch.start), to: hhmm(ch.end), p: ct(ch.avg), u: cur.sub || '' })} · ${text}`;
    if (curve[curve.length - 1][0] < start + 86400000) text += ' · ' + tr('tomorrow from about 13:00');
    $('#p-cheap').textContent = text;
  }

  // ---------- tiers ----------
  function readTiers() {
    const rows = $$('#tiers .tier');
    return rows.map((r, i) => ({
      upTo: i === rows.length - 1 ? null : Number(String($('[data-f="upTo"]', r).value).replace(',', '.')),
      price: Number(String($('[data-f="price"]', r).value).replace(',', '.'))
    }));
  }
  function renderTiers(s, force) {
    const box = $('#tiers');
    if (!force && box.contains(document.activeElement)) return;
    const tiers = Array.isArray(s.priceTiers) && s.priceTiers.length ? s.priceTiers : [{ upTo: null, price: s.pricePerKWh }];
    const sig = JSON.stringify([tiers, s.currency, window.HUDI18n.lang]);
    if (!force && box.dataset.sig === sig) return;
    box.dataset.sig = sig;
    box.textContent = '';
    let from = 0;
    tiers.forEach((x, i) => {
      const last = i === tiers.length - 1;
      const row = el('div', 'tier');
      row.appendChild(el('span', 'tl', last ? (tiers.length === 1 ? tr('Every kWh') : tr('Above {n} kWh', { n: from })) : tr('{n} to', { n: from })));
      if (!last) {
        const up = el('input');
        up.type = 'number'; up.min = '1'; up.step = 'any'; up.value = x.upTo; up.dataset.f = 'upTo';
        up.setAttribute('aria-label', tr('Tier {n} ends at (kWh)', { n: i + 1 }));
        row.append(up, el('span', 'dim', 'kWh'));
      }
      row.appendChild(el('span', 'arrow', '→'));
      const pr = el('input');
      pr.type = 'number'; pr.min = '0'; pr.step = 'any'; pr.value = x.price; pr.dataset.f = 'price';
      pr.setAttribute('aria-label', tr('Tier {n} price', { n: i + 1 }));
      row.append(pr, el('span', 'cur-unit', cur.inputUnit));
      if (tiers.length > 1) {
        const rm = el('button', 'btn ghost rm', tr('Remove'));
        rm.type = 'button';
        rm.addEventListener('click', () => {
          const t2 = readTiers();
          t2.splice(i, 1);
          t2[t2.length - 1].upTo = null;
          save({ priceTiers: t2 });
        });
        row.appendChild(rm);
      }
      box.appendChild(row);
      from = x.upTo;
    });
    if (tiers.length < 10) {
      const add = el('button', 'btn add', tr('+ Add a tier'));
      add.type = 'button';
      add.addEventListener('click', () => {
        const t2 = readTiers();
        const prev = t2.length > 1 ? t2[t2.length - 2].upTo : 0;
        t2.splice(t2.length - 1, 0, { upTo: (prev || 0) + 100, price: t2[t2.length - 1].price });
        save({ priceTiers: t2 });
      });
      box.appendChild(add);
    }
  }
  $('#tiers').addEventListener('change', (e) => {
    if (!e.target.matches('input')) return;
    save({ priceTiers: readTiers() }, e.target);
  });

  // ---------- health ----------
  function renderHealth() {
    const h = P.health;
    const dot = $('#nav-health');
    if (!h) { $('#h-title').textContent = tr('Checking…'); dot.removeAttribute('data-level'); return; }
    dot.dataset.level = h.level;
    const hero = $('#h-hero');
    hero.dataset.level = h.level;
    const openItems = h.items.filter((i) => !i.acked && i.level !== 'info');
    const nCrit = openItems.filter((i) => i.level === 'critical').length;
    const nWarn = openItems.filter((i) => i.level === 'warning').length;
    const parts = [];
    if (nCrit) parts.push(nCrit === 1 ? tr('1 problem') : tr('{n} problems', { n: nCrit }));
    if (nWarn) parts.push(nWarn === 1 ? tr('1 warning') : tr('{n} warnings', { n: nWarn }));
    $('#h-title').textContent = parts.length ? parts.join(tr(', ')) : tr('No problems found');
    const sd = h.shutdown;
    $('#h-shutdown').textContent = sd ? `${sd.detail}${sd.at ? ` (${when(sd.at)})` : ''}` : P.meta.platform === 'win32' ? tr('Reading the Windows event log…') : tr('The event log is only available on Windows.');

    const box = $('#h-items');
    box.textContent = '';
    const open = h.items.filter((i) => !i.acked && i.level !== 'info');
    const rest = h.items.filter((i) => i.acked || i.level === 'info');
    if (!open.length) box.appendChild(el('div', 'none', tr('Nothing new. Crashes, hardware errors, disk errors and live limits are being watched.')));
    for (const i of open) box.appendChild(itemCard(i));
    if (rest.length) {
      const det = el('details', 'more');
      det.appendChild(el('summary', null, tr('Seen and minor ({n})', { n: rest.length })));
      for (const i of rest) det.appendChild(itemCard(i));
      box.appendChild(det);
    }

    const dbox = $('#h-drives');
    dbox.textContent = '';
    if (!h.drives || !h.drives.length) dbox.appendChild(el('div', 'empty', tr('No drive data yet.')));
    for (const d of h.drives || []) dbox.appendChild(driveCard(d));
    $('#h-checked').textContent = tr("Updated {t}. Drive wear and spare come from the drives' own SMART data; Windows' verdict from Storage Spaces.", { t: when(h.checkedAt) });
  }

  function itemCard(i) {
    const c = el('div', 'item' + (i.acked ? ' acked' : ''));
    c.dataset.level = i.level;
    c.appendChild(el('span', 'bar'));
    const body = el('div', 'body');
    const t = el('div', 't');
    t.appendChild(el('b', null, i.title));
    if (i.kind === 'live') t.appendChild(el('span', 'tag live', tr('now')));
    if (i.sinceBoot) t.appendChild(el('span', 'tag boot', tr('this boot')));
    if (i.count > 1) t.appendChild(el('span', 'tag', `${i.count}×`));
    body.appendChild(t);
    if (i.detail) body.appendChild(el('div', 'd', i.detail));
    if (i.hint) body.appendChild(el('div', 'h', i.hint));
    const meta = [];
    if (i.kind === 'live') meta.push(tr('Since {t}', { t: hhmm(i.since) }));
    if (i.kind === 'event') {
      meta.push(tr('Last {t}', { t: when(i.last) }));
      if (i.count > 1) meta.push(tr('first {t}', { t: when(i.first) }));
      meta.push(tr('Event {id} · {p}', { id: i.eventId, p: i.provider }));
    }
    if (meta.length) body.appendChild(el('div', 'meta', meta.join(' · ')));
    c.appendChild(body);
    const act = el('div', 'act');
    if (i.kill) {
      const k = el('button', 'btn danger', tr('End task…'));
      k.type = 'button';
      k.dataset.action = 'kill';
      k.dataset.arg = JSON.stringify({ pid: i.kill.pid, name: i.kill.name });
      act.appendChild(k);
    }
    if (i.kind !== 'live' && !i.acked && i.level !== 'info') {
      const b = el('button', 'btn ghost', tr('Mark as seen'));
      b.type = 'button';
      b.dataset.action = 'ack';
      b.dataset.arg = i.key;
      act.appendChild(b);
    }
    c.appendChild(act);
    return c;
  }

  function driveCard(d) {
    const c = el('div', 'drive');
    c.dataset.level = d.level;
    const n = el('div', 'n');
    n.appendChild(el('b', null, d.name));
    const health = d.level !== 'ok' ? d.level : d.health ? (String(d.health).toLowerCase() === 'healthy' ? 'ok' : 'unknown') : 'unknown';
    n.appendChild(el('span', `pill ${health === 'ok' ? '' : health}`, d.level === 'critical' ? tr('Failing') : d.level === 'warning' ? tr('Warning') : d.health ? tr(d.health) : tr('No verdict')));
    c.appendChild(n);
    const kv = el('div', 'kvs');
    const add = (k, v) => { const x = el('div'); x.append(el('span', null, k), el('b', null, v)); kv.appendChild(x); };
    add(tr('Temp'), ok(d.temp) ? `${Math.round(d.temp)} °C` : '—');
    add(tr('Wear'), ok(d.wearPct) ? `${Math.round(d.wearPct)} %` : '—');
    add(tr('Spare'), ok(d.spare) ? `${Math.round(d.spare)} %` : '—');
    add(tr('Written'), ok(d.writtenTB) ? `${d.writtenTB.toFixed(1)} TB` : '—');
    c.appendChild(kv);
    for (const v of d.volumes || []) {
      const row = el('div', 'vol');
      row.appendChild(el('b', null, `${v.letter}:`));
      const tr = el('div', 'track');
      const fill = el('div', 'fill' + (v.usedPct >= (P.settings.alertDiskPct || 90) ? (v.usedPct >= 98 ? ' critical' : ' warning') : ''));
      fill.style.width = `${Math.max(0, Math.min(100, v.usedPct || 0))}%`;
      tr.appendChild(fill);
      row.appendChild(tr);
      row.appendChild(el('span', null, tr('{free} free of {size}', { free: gb(v.freeGB), size: gb(v.sizeGB) })));
      c.appendChild(row);
    }
    for (const p of d.problems || []) c.appendChild(el('div', `prob ${p.level}`, p.text));
    return c;
  }
  function gb(x) { return !ok(x) ? '—' : x >= 1000 ? `${(x / 1000).toFixed(2)} TB` : `${x.toFixed(x >= 100 ? 0 : 1)} GB`; }

  // ---------- processes ----------
  $('#pr-sort').addEventListener('click', (e) => { const b = e.target.closest('button[data-sort]'); if (b) { prSort = b.dataset.sort; renderProcs(); } });
  const pct = (v, d = 1) => (ok(v) && v >= 0.05 ? `${v < 10 ? v.toFixed(d) : Math.round(v)} %` : '–');
  const bytes = (v) => (!ok(v) || v < 1e6 ? '–' : v >= 1e9 ? `${(v / 1e9).toFixed(2)} GB` : `${Math.round(v / 1e6)} MB`);
  function renderProcs() {
    const pr = P.procs;
    for (const b of $$('#pr-sort button')) b.setAttribute('aria-checked', String(b.dataset.sort === prSort));
    const dot = $('#nav-procs');
    const hung = pr && pr.hung ? pr.hung : [];
    if (hung.length) dot.dataset.level = 'warning'; else dot.removeAttribute('data-level');
    const hb = $('#pr-hung');
    hb.textContent = '';
    for (const i of hung) hb.appendChild(itemCard(i));
    if (hung.length) hb.style.marginTop = '16px';
    const tb = $('#pr-table');
    if (!pr || !pr.all) {
      tb.textContent = '';
      tb.appendChild(el('div', 'empty', pr && pr.platform === 'win32' ? tr('Reading Windows performance counters…') : tr('Starting…')));
      $('#pr-updated').textContent = '';
      return;
    }
    $('#pr-updated').textContent = tr('Updated {t}', { t: new Date(pr.at).toLocaleTimeString(loc()) });
    const rows = pr.all.slice().sort((a, b) => (b[prSort] || 0) - (a[prSort] || 0)).slice(0, 25);
    const sig = JSON.stringify([prSort, window.HUDI18n.lang, rows.map((r) => [r.name, r.count, Math.round(r.cpu * 10), Math.round(r.ram / 1e6), Math.round(r.gpu), Math.round(r.vram / 1e6), Math.round(r.watts)])]);
    if (tb.dataset.sig === sig) return;
    tb.dataset.sig = sig;
    tb.textContent = '';
    const head = el('div', 'pr h');
    head.setAttribute('role', 'row');
    for (const [label, key] of [['Program', ''], ['CPU', 'cpu'], ['Memory', 'ram'], ['GPU', 'gpu'], ['VRAM', ''], ['Power', 'watts'], ['', '']]) {
      const s = el('span', key === prSort ? 'sorted' : '', label ? tr(label) : '');
      s.setAttribute('role', 'columnheader');
      head.appendChild(s);
    }
    tb.appendChild(head);
    for (const r of rows) {
      const row = el('div', 'pr');
      row.setAttribute('role', 'row');
      const n = el('span', null, r.name);
      if (r.count > 1) n.appendChild(el('span', 'cnt', `×${r.count}`));
      const cells = [n, el('span', r.cpu >= 1 ? 'hot' : r.cpu < 0.05 ? 'z' : '', pct(r.cpu)), el('span', r.ram >= 1e9 ? 'hot' : '', bytes(r.ram)),
        el('span', r.gpu >= 1 ? 'hot' : r.gpu < 0.5 ? 'z' : '', r.gpu >= 0.5 ? `${Math.round(r.gpu)} %` : '–'), el('span', r.vram < 1e6 ? 'z' : '', bytes(r.vram)),
        el('span', r.watts >= 1 ? 'hot' : 'z', r.watts >= 0.5 ? `~${Math.round(r.watts)} W` : '–')];
      for (const c of cells) { c.setAttribute('role', 'cell'); row.appendChild(c); }
      const b = el('button', 'btn ghost', tr('End…'));
      b.type = 'button';
      b.title = r.count > 1 ? tr('End {name} ({n} processes)', { name: r.name, n: r.count }) : tr('End {name}', { name: r.name });
      b.dataset.action = 'kill';
      b.dataset.arg = JSON.stringify({ name: r.name, pid: r.pid, group: true });
      row.appendChild(b);
      tb.appendChild(row);
    }
  }

  // ---------- start ----------
  window.cfg.onUpdate((p) => { P = p; render(); });
  window.cfg.onTab((t) => showTab(t));
  showTab((location.hash || '#general').slice(1));
  window.cfg.get().then((p) => { P = p; render(); });
})();
