'use strict';
// Interface languages. English text is the key; other languages map it to a translation (lang-*.js).
// Used by the windows (window.HUDI18n) and by the main process (require).
(function (root) {
  const dicts = {};
  const RTL = new Set(['fa']);
  let lang = 'en';

  function fmt(s, p) {
    s = String(s);
    return p ? s.replace(/\{(\w+)\}/g, (m, k) => (p[k] !== undefined && p[k] !== null ? String(p[k]) : m)) : s;
  }
  function translator(l) {
    const d = dicts[l] || null;
    return (s, p) => fmt(d && Object.prototype.hasOwnProperty.call(d, s) ? d[s] : s, p);
  }
  let tr = translator('en');

  function register(l, dict) { dicts[l] = dict; if (l === lang) tr = translator(l); }
  function setLanguage(l) { lang = dicts[l] ? l : 'en'; tr = translator(lang); return lang; }
  function t(s, p) { return tr(s, p); }
  function isRtl(l) { return RTL.has(l || lang); }

  // "2026-11-27 · FRI" in English; the Persian (Jalali) calendar and weekday in Persian.
  const DAYS = ['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'];
  function dateLine(d, sep) {
    const pad = (n) => String(n).padStart(2, '0');
    if (lang === 'fa') {
      try {
        const date = new Intl.DateTimeFormat('fa-IR-u-ca-persian-nu-latn', { year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);
        const day = new Intl.DateTimeFormat('fa-IR', { weekday: 'long' }).format(d);
        return `${day}${sep || ' · '}${date.replace(/[‎‏]/g, '')}`;
      } catch (_) { /* no ICU data: fall through */ }
    }
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}${sep || ' · '}${DAYS[d.getDay()]}`;
  }

  // Translate the static text of a page. The English original of every text node and attribute is kept,
  // so switching the language back works without reloading.
  const textOriginal = new WeakMap();
  const attrOriginal = new WeakMap();
  const ATTRS = ['title', 'aria-label', 'placeholder', 'data-label'];
  const norm = (s) => String(s).replace(/\s+/g, ' ').trim();
  function translateDom(el) {
    if (!el || typeof document === 'undefined') return;
    const walker = document.createTreeWalker(el, 4 /* NodeFilter.SHOW_TEXT */, {
      acceptNode: (n) => (n.parentElement && (/^(SCRIPT|STYLE)$/.test(n.parentElement.tagName) || n.parentElement.closest('[data-no-i18n]')) ? 2 : 1)
    });
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      let o = textOriginal.get(n);
      if (o === undefined) { o = n.nodeValue; textOriginal.set(n, o); }
      const key = norm(o);
      if (!key) continue;
      const out = t(key);
      const lead = o.match(/^\s*/)[0];
      const trail = o.match(/\s*$/)[0];
      n.nodeValue = out === key ? o : lead + out + trail;
    }
    for (const e of el.querySelectorAll('[title],[aria-label],[placeholder],[data-label]')) {
      let m = attrOriginal.get(e);
      if (!m) { m = {}; attrOriginal.set(e, m); }
      for (const a of ATTRS) {
        if (!e.hasAttribute(a)) continue;
        if (!(a in m)) m[a] = e.getAttribute(a);
        e.setAttribute(a, t(norm(m[a])));
      }
    }
  }
  // Sets <html lang/dir> and translates the page; dir only where the layout supports right-to-left.
  function applyToDocument(l, { rtl = false } = {}) {
    setLanguage(l);
    const h = document.documentElement;
    h.lang = lang;
    h.dir = rtl && isRtl() ? 'rtl' : 'ltr';
    translateDom(document.body);
    if (document.title) {
      if (!h.dataset.titleEn) h.dataset.titleEn = document.title;
      document.title = t(h.dataset.titleEn);
    }
  }

  const api = { register, setLanguage, t, fmt, translator, isRtl, dateLine, translateDom, applyToDocument, get lang() { return lang; } };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.HUDI18n = api;
})(this);
