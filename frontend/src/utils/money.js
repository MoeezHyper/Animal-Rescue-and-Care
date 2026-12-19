// Money in the user's display currency (Settings > Region > Currency).
//
// Every amount the app stores and sends is in Pakistani rupees (PKR). Screens
// show it in the chosen currency, converted with an approximate exchange rate
// and marked "≈". PKR output is exactly the old formatRs / formatRsShort.
//
// Pure: the current region (currency, country, rates) is read through an
// injectable getter that services/region.js sets, so this file is host-testable
// and has no React Native imports.
import { CURRENCIES } from './regionData';

/**
 * PKR for 1 unit of each currency. Approximate; refreshed at runtime by
 * services/region.js (open.er-api.com, then jsdelivr), which keeps a fetched
 * value only when validRate() accepts it.
 */
export const BUNDLED_FX = {
  date: '2026-12-01',
  pkrPerUnit: {
    PKR: 1, USD: 281, EUR: 325, GBP: 375, AED: 76.5, SAR: 74.9, QAR: 77.2,
    KWD: 917, OMR: 730, BHD: 746, INR: 3.2, BDT: 2.3, LKR: 0.93, NPR: 2.0, AFN: 4.1, CNY: 39.4, JPY: 1.85, KRW: 0.2,
    HKD: 36.1, SGD: 217, MYR: 66.5, THB: 8.7, IDR: 0.0169, PHP: 4.8, TRY: 6.7, CHF: 352, SEK: 29.8, NOK: 28, DKK: 43.6,
    AUD: 185, NZD: 162, CAD: 201, ZAR: 16.2, EGP: 5.9, NGN: 0.19, KES: 2.17, BRL: 52, MXN: 15.3,
  },
};

const PK_REGION = Object.freeze({ country: 'PK', currency: 'PKR', rates: BUNDLED_FX.pkrPerUnit });
let regionGetter = () => PK_REGION;

/** services/region.js: fn() -> { country, currency, rates } (rates: PKR per unit). */
export const setMoneyRegionGetter = (fn) => {
  regionGetter = typeof fn === 'function' ? fn : () => PK_REGION;
};

const current = () => {
  try {
    return regionGetter() || PK_REGION;
  } catch (_e) {
    return PK_REGION;
  }
};

/** The display currency in use right now ('PKR' unless the user's region says otherwise). */
export const currentCurrency = () => {
  const c = current().currency;
  return CURRENCIES[c] ? c : 'PKR';
};

/** A plausible PKR-per-unit rate: finite, > 0 and within x0.2 to x5 of the bundled value. */
export const validRate = (code, pkrPerUnit) => {
  const v = Number(pkrPerUnit);
  if (code === 'PKR') return v === 1;
  const base = BUNDLED_FX.pkrPerUnit[code];
  if (!base || !Number.isFinite(v) || v <= 0) return false;
  return v >= base * 0.2 && v <= base * 5;
};

/** PKR for 1 unit of `currency` (1 for PKR), or null when unknown. */
export const pkrPerUnitOf = (currency, region = current()) => {
  if (currency === 'PKR') return 1;
  const r = region && region.rates ? region.rates[currency] : undefined;
  if (validRate(currency, r)) return Number(r);
  return BUNDLED_FX.pkrPerUnit[currency] || null;
};

const round2 = (x) => Math.round((Number(x) + Number.EPSILON) * 100) / 100;

// ─── PKR (exactly the old donationFormat.formatRs / formatRsShort) ─────────────

/** 'Rs 1,500', always in PKR. */
export const formatPkr = (n) => {
  const v = Number(n) || 0;
  return `Rs ${v.toLocaleString('en-PK', { minimumFractionDigits: 0, maximumFractionDigits: 2 })}`;
};

const SHORT_UNITS = [
  [1e9, 'B'],
  [1e6, 'M'],
  [1e3, 'K'],
];

/** Truncated short number: 12.5 for 12,560 / 1000 (one decimal below 100, none above). */
const shortScaled = (v) => {
  const abs = Math.abs(v);
  for (const [size, suffix] of SHORT_UNITS) {
    if (abs >= size) {
      const scaled = v / size;
      const digits = Math.abs(scaled) < 100 ? 1 : 0;
      const factor = 10 ** digits;
      // Round down so 999,950 shows 999K, never a misleading 1000K.
      return { value: Math.trunc(scaled * factor) / factor, digits, suffix };
    }
  }
  return null;
};

/** 'Rs 12.5K', always in PKR. Amounts under 10,000 stay exact. */
export const formatPkrShort = (n) => {
  const v = Number(n) || 0;
  if (Math.abs(v) < 10000) return formatPkr(Math.round(v));
  const s = shortScaled(v);
  return `Rs ${s.value.toFixed(s.digits).replace(/\.0$/, '')}${s.suffix}`;
};

// ─── Other currencies ─────────────────────────────────────────────────────────

const nfCache = new Map();
const numberFormat = (country, code, minFD, maxFD) => {
  const key = `${country || ''}|${code}|${minFD}|${maxFD}`;
  if (nfCache.has(key)) return nfCache.get(key);
  let nf = null;
  const locales = country && /^[A-Z]{2}$/.test(country) ? [`en-${country}`, 'en-US'] : ['en-US'];
  for (const loc of locales) {
    try {
      nf = new Intl.NumberFormat(loc, {
        style: 'currency',
        currency: code,
        minimumFractionDigits: minFD,
        maximumFractionDigits: maxFD,
      });
      break;
    } catch (_e) {
      nf = null;
    }
  }
  if (nfCache.size > 200) nfCache.clear();
  nfCache.set(key, nf);
  return nf;
};

const decimalsOf = (code) => (CURRENCIES[code] ? CURRENCIES[code].decimals : 2);

/** value in units of `code` -> '£4.20' (no '≈'). */
const formatUnits = (value, code, country, { minFD, maxFD }) => {
  const nf = numberFormat(country, code, minFD, maxFD);
  if (nf) {
    try {
      return nf.format(value);
    } catch (_e) {
      // fall through
    }
  }
  const sym = CURRENCIES[code] ? CURRENCIES[code].symbol : code;
  return `${sym} ${value.toFixed(maxFD)}`;
};

/** value in units of `code`, short: '£12.5K' (exact below 10,000 units). */
const formatUnitsShort = (value, code, country) => {
  const s = Math.abs(value) >= 10000 ? shortScaled(value) : null;
  if (!s) return formatUnits(value, code, country, fractionFor(value, code));
  const nf = numberFormat(country, code, 0, s.digits);
  if (nf) {
    try {
      const parts = nf.formatToParts(s.value);
      const numeric = ['integer', 'group', 'decimal', 'fraction'];
      let last = -1;
      parts.forEach((p, i) => {
        if (numeric.includes(p.type)) last = i;
      });
      if (last >= 0) {
        return parts.map((p, i) => (i === last ? `${p.value}${s.suffix}` : p.value)).join('');
      }
    } catch (_e) {
      try {
        return `${nf.format(s.value)}${s.suffix}`;
      } catch (_e2) {
        // fall through
      }
    }
  }
  const sym = CURRENCIES[code] ? CURRENCIES[code].symbol : code;
  return `${sym} ${s.value.toFixed(s.digits).replace(/\.0$/, '')}${s.suffix}`;
};

/** Whole units from 100 up; below that the currency's usual decimals. */
const fractionFor = (value, code) => {
  const d = Math.abs(value) >= 100 ? 0 : decimalsOf(code);
  return { minFD: d, maxFD: d };
};

/**
 * An amount stored in PKR, shown in the user's currency.
 *   PKR: 'Rs 1,500' (exactly the old formatRs; short: the old formatRsShort)
 *   other: '≈ £4.20' (approx: false drops the '≈ ')
 */
export const formatMoney = (pkr, { currency, short = false, approx = true } = {}) => {
  const region = current();
  const code = currency || region.currency || 'PKR';
  if (code === 'PKR' || !CURRENCIES[code]) return short ? formatPkrShort(pkr) : formatPkr(pkr);
  const rate = pkrPerUnitOf(code, region);
  if (!rate) return short ? formatPkrShort(pkr) : formatPkr(pkr);
  const value = (Number(pkr) || 0) / rate;
  const text = short ? formatUnitsShort(value, code, region.country) : formatUnits(value, code, region.country, fractionFor(value, code));
  return approx ? `≈ ${text}` : text;
};

/**
 * An amount that is already in `currency` (preset chips, previews of what the
 * user typed): '$5', '£2.50', 'Rs 500'. No '≈'.
 */
export const formatInCurrency = (amount, currency = currentCurrency()) => {
  const code = CURRENCIES[currency] ? currency : 'PKR';
  if (code === 'PKR') return formatPkr(amount);
  const v = Number(amount) || 0;
  const d = decimalsOf(code);
  const whole = Math.abs(v - Math.round(v)) < 1e-9;
  return formatUnits(v, code, current().country, { minFD: whole ? 0 : d, maxFD: d });
};

/** { text, pkrText, converted } for screens that also show the PKR amount small. */
export const moneyParts = (pkr, opts = {}) => {
  const code = opts.currency || current().currency || 'PKR';
  const converted = code !== 'PKR' && Boolean(CURRENCIES[code]);
  return { text: formatMoney(pkr, opts), pkrText: formatPkr(pkr), converted };
};

/** PKR -> units of `currency`. */
export const fromPkr = (pkr, currency = currentCurrency()) => {
  const v = Number(pkr) || 0;
  if (currency === 'PKR') return v;
  const rate = pkrPerUnitOf(currency);
  return rate ? v / rate : v;
};

/** Units of `currency` -> PKR, rounded to 2 decimals. */
export const toPkr = (amount, currency = currentCurrency()) => {
  const v = Number(amount) || 0;
  if (currency === 'PKR') return round2(v);
  const rate = pkrPerUnitOf(currency);
  return round2(rate ? v * rate : v);
};

/** Digit groups: '1,500' (first 1-3 digits, then groups of 3) or, with commas, '1,50,000'. */
const validGroups = (text, sep) => {
  // South Asian grouping with commas: '1,50,000' and '12,34,567'.
  if (sep === ',' && /^\d{1,2}(,\d{2})*,\d{3}$/.test(text)) return true;
  const parts = text.split(sep);
  if (!/^\d{1,3}$/.test(parts[0])) return false;
  return parts.slice(1).every((p) => /^\d{3}$/.test(p));
};

/**
 * What the user typed -> a number, or null. Accepts '150.50', '150,50' (a comma
 * before 1 or 2 final digits is a decimal comma), '1,500', '1.500.000',
 * '1.234,56' and '1,234.56'. At most 2 decimals.
 */
export const parseAmount = (text) => {
  if (typeof text === 'number') return Number.isFinite(text) && text >= 0 ? text : null;
  const s = String(text ?? '').trim().replace(/[\s\u00A0\u202F]/g, '');
  if (!s || !/^[\d.,]+$/.test(s) || !/\d/.test(s)) return null;
  const hasComma = s.includes(',');
  const hasDot = s.includes('.');
  let normalized;
  if (hasComma && hasDot) {
    const dec = s.lastIndexOf(',') > s.lastIndexOf('.') ? ',' : '.';
    const group = dec === ',' ? '.' : ',';
    const pieces = s.split(dec);
    if (pieces.length !== 2) return null;
    if (!validGroups(pieces[0], group)) return null;
    normalized = `${pieces[0].split(group).join('')}.${pieces[1]}`;
  } else if (hasComma) {
    const pieces = s.split(',');
    if (pieces.length === 2 && pieces[0] !== '' && /^\d{1,2}$/.test(pieces[1])) normalized = `${pieces[0]}.${pieces[1]}`;
    else if (validGroups(s, ',')) normalized = s.replace(/,/g, '');
    else return null;
  } else if (hasDot) {
    const pieces = s.split('.');
    if (pieces.length === 2) normalized = s;
    else if (validGroups(s, '.')) normalized = s.replace(/\./g, '');
    else return null;
  } else {
    normalized = s;
  }
  if (!/^\d+(\.\d{1,2})?$/.test(normalized)) return null;
  return Number(normalized);
};

const PKR_PRESETS = [500, 1000, 2500, 5000];
const PRESET_BASE_PKR = [1400, 2800, 7000, 14000];

/** The nearest "nice" amount (1, 2, 2.5 or 5 times a power of ten). */
const niceRound = (x) => {
  if (!(x > 0)) return 0;
  const pow = 10 ** Math.floor(Math.log10(x));
  let best = pow;
  for (const m of [1, 2, 2.5, 5, 10]) {
    const c = m * pow;
    if (Math.abs(Math.log(c / x)) < Math.abs(Math.log(best / x))) best = c;
  }
  return Number(best.toPrecision(6));
};

/** Donation preset amounts in units of `currency` (PKR: 500, 1,000, 2,500, 5,000). */
export const presetsFor = (currency = currentCurrency()) => {
  if (currency === 'PKR' || !CURRENCIES[currency]) return [...PKR_PRESETS];
  const out = [];
  PRESET_BASE_PKR.forEach((pkr) => {
    const v = niceRound(fromPkr(pkr, currency));
    if (v > 0 && !out.includes(v)) out.push(v);
  });
  return out.sort((a, b) => a - b);
};
