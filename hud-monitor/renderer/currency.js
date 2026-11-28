'use strict';
// Currencies for costs and prices. Shared by the dashboards (window.HUDCurrency) and the main process (require).
(function (root) {
  // sym: symbol, after: symbol after the number, dec: decimals, sub: name of 1/100 (shown for amounts under 1),
  // tight: no space before the sub-unit ("41.1¢"), symFa: symbol in the Persian interface
  const CURRENCIES = {
    EUR: { name: 'Euro', sym: '€', after: true, dec: 2, sub: 'ct' },
    USD: { name: 'US dollar', sym: '$', after: false, dec: 2, sub: '¢', tight: true },
    GBP: { name: 'Pound sterling', sym: '£', after: false, dec: 2, sub: 'p', tight: true },
    CHF: { name: 'Swiss franc', sym: 'CHF', after: false, dec: 2, sub: 'Rp.' },
    PLN: { name: 'Polish złoty', sym: 'zł', after: true, dec: 2, sub: 'gr' },
    CZK: { name: 'Czech koruna', sym: 'Kč', after: true, dec: 2 },
    SEK: { name: 'Swedish krona', sym: 'kr', after: true, dec: 2, sub: 'öre' },
    NOK: { name: 'Norwegian krone', sym: 'kr', after: true, dec: 2, sub: 'øre' },
    DKK: { name: 'Danish krone', sym: 'kr', after: true, dec: 2, sub: 'øre' },
    HUF: { name: 'Hungarian forint', sym: 'Ft', after: true, dec: 0 },
    TRY: { name: 'Turkish lira', sym: '₺', after: false, dec: 2 },
    IRR: { name: 'Iranian rial', sym: 'IRR', symFa: 'ریال', after: true, dec: 0 },
    IRT: { name: 'Iranian toman', sym: 'Toman', symFa: 'تومان', after: true, dec: 0 },
    AFN: { name: 'Afghan afghani', sym: 'AFN', symFa: 'افغانی', after: true, dec: 2 },
    CAD: { name: 'Canadian dollar', sym: 'CA$', after: false, dec: 2, sub: '¢', tight: true },
    AUD: { name: 'Australian dollar', sym: 'A$', after: false, dec: 2, sub: '¢', tight: true },
    INR: { name: 'Indian rupee', sym: '₹', after: false, dec: 2 },
    JPY: { name: 'Japanese yen', sym: '¥', after: false, dec: 0 },
    CNY: { name: 'Chinese yuan', sym: 'CN¥', after: false, dec: 2 },
    AED: { name: 'UAE dirham', sym: 'AED', after: false, dec: 2 }
  };

  const num = (v, d) => v.toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d });
  const finite = (v) => typeof v === 'number' && isFinite(v);

  function formatter(code, lang) {
    const c = CURRENCIES[code] || CURRENCIES.EUR;
    const sym = lang === 'fa' && c.symFa ? c.symFa : c.sym;
    const withSym = (n) => (c.after ? `${n} ${sym}` : `${sym}${/[A-Za-z.]$/.test(sym) ? ' ' : ''}${n}`);
    const withSub = (n) => `${n}${c.tight ? '' : ' '}${c.sub}`;
    // An amount of money: "41.1 ct", "20.18 €", "$3.71", "12,345 Toman"
    const money = (v) => {
      if (!finite(v)) return '—';
      if (c.sub && Math.abs(v) < 1) return withSub((v * 100).toFixed(1));
      return withSym(num(v, c.dec));
    };
    // The price of one kWh, in sub-units where they exist: "38.1 ct/kWh", "16.4¢/kWh", "1,500 IRR/kWh"
    const priceNumber = (v) => {
      if (!finite(v)) return '—';
      if (c.sub) return (v * 100).toFixed(1);
      return num(v, v >= 100 ? 0 : v >= 10 ? 1 : Math.max(2, c.dec));
    };
    const priceUnit = c.sub ? `${c.sub}/kWh` : `${sym}/kWh`;
    const perKWh = (v) => (finite(v) ? `${priceNumber(v)}${c.sub && c.tight ? '' : ' '}${priceUnit}` : '—');
    return { code: CURRENCIES[code] ? code : 'EUR', sym, sub: c.sub || null, money, priceNumber, priceUnit, perKWh, inputUnit: `${sym}/kWh` };
  }

  const api = { CURRENCIES, formatter };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.HUDCurrency = api;
})(this);
