// The viewer's region for one request: IANA time zone, country and display
// currency.
//
// Sources, strongest first:
//   1. Headers the app sends on every request (X-Timezone, X-Region-Country,
//      X-Currency + X-Currency-Rate).
//   2. The account copy in Supabase auth user_metadata.region (req.user.region,
//      set by middleware/auth.js), for requests without the headers.
//   3. Defaults: Asia/Karachi, PK, PKR. Old app builds send no headers, so they
//      get exactly the old behaviour.
// Region data only changes wording, dates and rules. It is never used for access
// control.
const { DEFAULT_TZ, isValidTimeZone } = require('./timeZone');

const COUNTRY_RE = /^[A-Z]{2}$/;
const CURRENCY_RE = /^[A-Z]{3}$/;
const DEFAULT_COUNTRY = 'PK';
const DEFAULT_CURRENCY = 'PKR';
const MAX_RATE = 1000;

// Rabies vaccination is not routine for pets that stay at home in these
// rabies-free countries. Japan and Hong Kong are rabies-free too, but yearly
// rabies shots for dogs are required by law there, so only cats are listed.
const RABIES_FREE_CORE = ['GB', 'IE', 'AU', 'NZ', 'SG', 'IS', 'NO', 'SE', 'FI', 'FJ'];
const RABIES_NOT_ROUTINE = {
  dog: new Set(RABIES_FREE_CORE),
  cat: new Set([...RABIES_FREE_CORE, 'JP', 'HK']),
};

// Scanned dates like 03/04/2026 are read month first here (4 March becomes 3 April elsewhere).
const MONTH_FIRST_COUNTRIES = new Set(['US', 'PH']);
const isMonthFirst = (country) => MONTH_FIRST_COUNTRIES.has(String(country || '').toUpperCase());

let regionNames = null;
const knownMemo = new Map();
/** A two-letter code that Intl knows as a region ('GB' yes, 'XX' no). Regex only if Intl can't tell. */
const isCountryCode = (code) => {
  if (typeof code !== 'string' || !COUNTRY_RE.test(code)) return false;
  if (knownMemo.has(code)) return knownMemo.get(code);
  let ok = true;
  try {
    if (regionNames === null) regionNames = new Intl.DisplayNames(['en'], { type: 'region' });
    const name = regionNames.of(code);
    ok = Boolean(name) && name !== code && !/unknown/i.test(name);
  } catch (_e) {
    regionNames = regionNames || false;
    ok = true;
  }
  knownMemo.set(code, ok);
  return ok;
};

const upper = (v) => (typeof v === 'string' ? v.trim().toUpperCase() : '');
const countryOrNull = (v) => {
  const c = upper(v);
  return isCountryCode(c) ? c : null;
};
const currencyOrNull = (v) => {
  const c = upper(v);
  return CURRENCY_RE.test(c) ? c : null;
};

/** user_metadata.region -> { country, currency, detected, timeZone } (each may be null), or null. */
const sanitizeRegion = (meta) => {
  if (!meta || typeof meta !== 'object' || Array.isArray(meta)) return null;
  const out = {
    country: countryOrNull(meta.country),
    currency: currencyOrNull(meta.currency),
    detected: countryOrNull(meta.detected),
    timeZone: isValidTimeZone(meta.timeZone) ? meta.timeZone : null,
  };
  return out.country || out.currency || out.detected || out.timeZone ? out : null;
};

const headerOf = (req, name) => {
  const v = req && req.headers ? req.headers[name] : undefined;
  return Array.isArray(v) ? v[0] : v;
};

/**
 * The request's region, memoised on req._region:
 * { timeZone, timeZoneSource, country, countrySource, currency, currencySource, rate }
 * rate = units of `currency` per 1 PKR (1 for PKR).
 */
const resolveRegion = (req) => {
  if (req && req._region) return req._region;
  const account = (req && req.user && req.user.region) || null;

  let timeZone = DEFAULT_TZ;
  let timeZoneSource = 'default';
  const hTz = headerOf(req, 'x-timezone');
  if (isValidTimeZone(typeof hTz === 'string' ? hTz.trim() : hTz)) {
    timeZone = hTz.trim();
    timeZoneSource = 'header';
  } else if (account && isValidTimeZone(account.timeZone)) {
    timeZone = account.timeZone;
    timeZoneSource = 'account';
  }

  let country = DEFAULT_COUNTRY;
  let countrySource = 'default';
  const hCountry = countryOrNull(headerOf(req, 'x-region-country'));
  const aCountry = account ? countryOrNull(account.country) || countryOrNull(account.detected) : null;
  if (hCountry) {
    country = hCountry;
    countrySource = 'header';
  } else if (aCountry) {
    country = aCountry;
    countrySource = 'account';
  }

  let currency = DEFAULT_CURRENCY;
  let currencySource = 'default';
  let rate = 1;
  const hCurrency = currencyOrNull(headerOf(req, 'x-currency'));
  if (hCurrency === DEFAULT_CURRENCY) {
    currencySource = 'header';
  } else if (hCurrency) {
    const r = Number(headerOf(req, 'x-currency-rate'));
    if (Number.isFinite(r) && r > 0 && r <= MAX_RATE) {
      currency = hCurrency;
      currencySource = 'header';
      rate = r;
    }
  }

  const region = { timeZone, timeZoneSource, country, countrySource, currency, currencySource, rate };
  if (req && typeof req === 'object') req._region = region;
  return region;
};

/** The request's IANA time zone (Asia/Karachi when unknown). */
const resolveTimeZone = (req) => resolveRegion(req).timeZone;

/** The viewer's country, or null when nothing told us (never stamp 'PK' on data from old builds). */
const knownCountry = (req) => {
  const r = resolveRegion(req);
  return r.countrySource === 'default' ? null : r.country;
};

/** Short cache-key part for data whose text depends on the region. */
const regionVariant = (region) =>
  `${region?.timeZone || DEFAULT_TZ}|${region?.country || DEFAULT_COUNTRY}|${region?.currency || DEFAULT_CURRENCY}|${region?.rate ?? 1}`;

/** Exactly the old server formatRs. */
const formatPkr = (n) =>
  `Rs ${Number(n || 0).toLocaleString('en-PK', { minimumFractionDigits: 0, maximumFractionDigits: 2 })}`;

/** An amount stored in PKR, shown in the viewer's currency: 'Rs 1,500' or '≈ £4.00'. */
const formatMoneyFor = (pkr, { currency = DEFAULT_CURRENCY, rate = 1 } = {}) => {
  const code = currencyOrNull(currency);
  const r = Number(rate);
  if (!code || code === DEFAULT_CURRENCY || !Number.isFinite(r) || r <= 0) return formatPkr(pkr);
  const value = Number(pkr || 0) * r;
  try {
    const opts = { style: 'currency', currency: code };
    if (Math.abs(value) >= 100) {
      opts.minimumFractionDigits = 0;
      opts.maximumFractionDigits = 0;
    }
    return `≈ ${new Intl.NumberFormat('en-US', opts).format(value)}`;
  } catch (_e) {
    return `≈ ${code} ${value.toFixed(Math.abs(value) >= 100 ? 0 : 2)}`;
  }
};

module.exports = {
  COUNTRY_RE,
  CURRENCY_RE,
  DEFAULT_COUNTRY,
  DEFAULT_CURRENCY,
  RABIES_NOT_ROUTINE,
  MONTH_FIRST_COUNTRIES,
  isMonthFirst,
  isCountryCode,
  sanitizeRegion,
  resolveRegion,
  resolveTimeZone,
  knownCountry,
  regionVariant,
  formatPkr,
  formatMoneyFor,
};
