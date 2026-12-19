// Settings > Region: the user's country and display currency, plus the phone's
// time zone (automatic, no setting).
//
// Country and currency are each either a manual choice or Automatic (null).
// Automatic country: the phone's time zone first (many phones in Pakistan run
// an en-US locale, but their zone is Asia/Karachi), then the phone's locale
// region, then Pakistan. Automatic currency: the country's own currency.
//
// Same pattern as services/serverAddress.js: a module store read synchronously
// (getRegion, regionHeaders) and saved in AsyncStorage. The choices are copied
// to the account (Supabase user_metadata.region) so the server knows them for
// requests without headers and another phone can pick them up.
//
// Every request carries the region as headers (api/axiosClient.js):
// X-Timezone, X-Region-Country, X-Currency and X-Currency-Rate.
import AsyncStorage from '@react-native-async-storage/async-storage';
import { supabase } from '../config/supabase';
import { clearQueryCache } from '../utils/queryCache';
import {
  COUNTRIES,
  CURRENCIES,
  TZ_COUNTRY,
  dateOrderFor,
  defaultCurrencyFor,
  isCountryCode,
  isCurrencyCode,
  unitsFor,
} from '../utils/regionData';
import { BUNDLED_FX, setMoneyRegionGetter, validRate } from '../utils/money';
import { deviceTimeZone } from '../utils/timeZone';

export const REGION_KEY = 'settings:region';
export const FX_KEY = 'settings:region:fx';

const HOUR = 60 * 60 * 1000;
export const FX_MAX_AGE_MS = 24 * HOUR;
export const FX_RETRY_AFTER_MS = 6 * HOUR;
export const FX_TIMEOUT_MS = 8000;
export const FX_URLS = {
  erApi: 'https://open.er-api.com/v6/latest/PKR',
  jsdelivr: 'https://cdn.jsdelivr.net/npm/@fawazahmed0/currency-api@latest/v1/currencies/pkr.json',
};

// React Native is required lazily (and guarded) so plain-Node tests can load
// this module through the axios client without a React Native runtime.
let rnModule = null;
const rn = () => {
  if (rnModule === null) {
    try {
      // eslint-disable-next-line global-require
      rnModule = require('react-native') || {};
    } catch (_e) {
      rnModule = {};
    }
  }
  return rnModule;
};

// ─── Detection (pure) ────────────────────────────────────────────────────────

const LOCALE_REGION_RE = /[-_]([A-Z]{2})(?![A-Za-z])/;

/**
 * { timeZone, localeIds } -> { country, source }. Time zone first, then the
 * first locale id with a known region ('en_GB', 'en-GB'), then Pakistan.
 */
export const detectRegion = ({ timeZone, localeIds } = {}) => {
  if (timeZone && Object.prototype.hasOwnProperty.call(TZ_COUNTRY, timeZone)) {
    return { country: TZ_COUNTRY[timeZone], source: 'timezone' };
  }
  for (const id of localeIds || []) {
    const m = LOCALE_REGION_RE.exec(String(id || ''));
    if (m && isCountryCode(m[1])) return { country: m[1], source: 'locale' };
  }
  return { country: 'PK', source: 'default' };
};

/** Locale ids the phone reports (iOS settings, Android I18nManager, Intl). */
const deviceLocaleIds = () => {
  const ids = [];
  const push = (v) => {
    if (typeof v === 'string' && v) ids.push(v);
  };
  const RN = rn();
  try {
    const settings = RN.NativeModules?.SettingsManager?.settings;
    push(settings?.AppleLocale);
    push(settings?.AppleLanguages?.[0]);
  } catch (_e) {
    // not iOS
  }
  try {
    const native = RN.NativeModules?.I18nManager;
    push(native?.localeIdentifier);
    push(native?.getConstants?.()?.localeIdentifier);
  } catch (_e) {
    // not available
  }
  try {
    push(RN.I18nManager?.getConstants?.()?.localeIdentifier);
  } catch (_e) {
    // not available
  }
  try {
    push(Intl.DateTimeFormat().resolvedOptions().locale);
  } catch (_e) {
    // no Intl
  }
  return ids;
};

const detectNow = () => {
  const timeZone = deviceTimeZone();
  let localeIds = [];
  try {
    localeIds = deviceLocaleIds();
  } catch (_e) {
    localeIds = [];
  }
  return { ...detectRegion({ timeZone, localeIds }), timeZone };
};

// ─── State ─────────────────────────────────────────────────────────────────────

let detected = detectNow(); // { country, source, timeZone }
let stored = { country: null, currency: null, updatedAt: null }; // manual choices (null = Automatic)
let fx = { date: BUNDLED_FX.date, source: 'bundled', fetched: {}, fetchedAt: 0, lastFailAt: null };
let loaded = false;
let loadPromise = null;
let version = 0; // bumps on every set, so a late load never overwrites a newer choice
const listeners = new Set();

const ratesTable = () => ({ ...BUNDLED_FX.pkrPerUnit, ...fx.fetched });

const build = () => {
  const country = stored.country || detected.country;
  const autoCurrency = defaultCurrencyFor(country);
  const currency = stored.currency || autoCurrency;
  const rates = ratesTable();
  const fetchedRate = currency !== 'PKR' && validRate(currency, fx.fetched[currency]);
  return {
    country,
    countryAuto: !stored.country,
    detectedCountry: detected.country,
    countrySource: stored.country ? 'manual' : detected.source,
    currency,
    currencyAuto: !stored.currency,
    autoCurrency,
    timeZone: detected.timeZone,
    units: unitsFor(country),
    dateOrder: dateOrderFor(country),
    isPakistan: country === 'PK',
    pkrPerUnit: currency === 'PKR' ? 1 : fetchedRate ? Number(fx.fetched[currency]) : BUNDLED_FX.pkrPerUnit[currency],
    rateDate: fetchedRate ? fx.date : BUNDLED_FX.date,
    rateSource: fetchedRate ? fx.source : 'bundled',
    rates,
    loaded,
  };
};

// Fields that decide whether the snapshot changed (rates are covered by pkrPerUnit + rateDate).
const SNAPSHOT_KEYS = [
  'country', 'countryAuto', 'detectedCountry', 'countrySource', 'currency', 'currencyAuto', 'autoCurrency',
  'timeZone', 'pkrPerUnit', 'rateDate', 'rateSource', 'loaded',
];
const sameSnapshot = (a, b) => SNAPSHOT_KEYS.every((k) => a[k] === b[k]) && Object.keys(a.rates).length === Object.keys(b.rates).length;

let snapshot = build();

/** Recompute; true when something visible changed. */
const rebuild = () => {
  const next = build();
  if (sameSnapshot(next, snapshot)) {
    // Rates of other currencies may still have changed: keep the object, update the table.
    snapshot.rates = next.rates;
    return false;
  }
  snapshot = next;
  return true;
};

const emit = () => {
  listeners.forEach((fn) => {
    try {
      fn(snapshot);
    } catch (_e) {
      // a listener must never break the setting
    }
  });
};

// utils/money.js formats with the current region.
setMoneyRegionGetter(() => snapshot);

/** The effective region (same object until something changes). */
export const getRegion = () => snapshot;
export const isRegionLoaded = () => loaded;

/** fn(region) after every change. Returns an unsubscribe function. */
export const subscribeRegion = (fn) => {
  listeners.add(fn);
  return () => listeners.delete(fn);
};

/** Headers for every backend request. */
export const regionHeaders = () => {
  const r = snapshot;
  const h = {};
  if (r.timeZone) h['X-Timezone'] = r.timeZone;
  h['X-Region-Country'] = r.country;
  h['X-Currency'] = r.currency;
  if (r.currency !== 'PKR' && r.pkrPerUnit > 0) h['X-Currency-Rate'] = String(Number((1 / r.pkrPerUnit).toPrecision(6)));
  return h;
};

// ─── Storage ───────────────────────────────────────────────────────────────────

const cleanCountry = (v) => (isCountryCode(v) ? v : null);
const cleanCurrency = (v) => (isCurrencyCode(v) ? v : null);

const parseJson = (text) => {
  try {
    return text ? JSON.parse(text) : null;
  } catch (_e) {
    return null;
  }
};

const persistRegion = async () => {
  try {
    await AsyncStorage.setItem(
      REGION_KEY,
      JSON.stringify({ v: 1, country: stored.country, currency: stored.currency, updatedAt: stored.updatedAt }),
    );
  } catch (_e) {
    // the in-memory choice still applies for this session
  }
};

const persistFx = async () => {
  try {
    await AsyncStorage.setItem(
      FX_KEY,
      JSON.stringify({
        v: 1,
        date: fx.date,
        fetchedAt: fx.fetchedAt,
        source: fx.source,
        pkrPerUnit: fx.fetched,
        lastFailAt: fx.lastFailAt,
      }),
    );
  } catch (_e) {
    // best effort
  }
};

const readFx = (raw) => {
  const saved = parseJson(raw);
  if (!saved || typeof saved !== 'object' || !saved.pkrPerUnit) return null;
  const fetched = {};
  Object.entries(saved.pkrPerUnit).forEach(([code, v]) => {
    if (code !== 'PKR' && validRate(code, v)) fetched[code] = Number(v);
  });
  return {
    date: typeof saved.date === 'string' ? saved.date : BUNDLED_FX.date,
    source: typeof saved.source === 'string' ? saved.source : 'bundled',
    fetched,
    fetchedAt: Number(saved.fetchedAt) || 0,
    lastFailAt: Number(saved.lastFailAt) || null,
  };
};

/** Reads the saved choices and rates once. Safe to call many times. */
export const loadRegion = () => {
  if (!loadPromise) {
    const startedAt = version;
    loadPromise = Promise.resolve()
      .then(() => Promise.all([AsyncStorage.getItem(REGION_KEY), AsyncStorage.getItem(FX_KEY)]))
      .then(([rawRegion, rawFx]) => {
        const savedFx = readFx(rawFx);
        if (savedFx) fx = savedFx;
        if (version !== startedAt) return; // a choice was made meanwhile
        const saved = parseJson(rawRegion);
        if (saved && typeof saved === 'object') {
          stored = {
            country: cleanCountry(saved.country),
            currency: cleanCurrency(saved.currency),
            updatedAt: typeof saved.updatedAt === 'string' ? saved.updatedAt : null,
          };
        }
      })
      .catch(() => {})
      .finally(() => {
        loaded = true;
        if (rebuild()) emit();
        refreshFxRates().catch(() => {});
      });
  }
  return loadPromise;
};

/** Resolves once the saved choices are known, or after `timeoutMs` (never rejects). */
export const whenRegionLoaded = (timeoutMs = 1500) => {
  if (loaded) return Promise.resolve();
  let timer;
  return Promise.race([
    loadRegion(),
    new Promise((resolve) => {
      timer = setTimeout(resolve, timeoutMs);
    }),
  ]).finally(() => clearTimeout(timer));
};

// ─── Exchange rates ─────────────────────────────────────────────────────────────

const isoDay = (ms) => new Date(ms).toISOString().slice(0, 10);

const fetchJson = async (url, fetchImpl) => {
  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = setTimeout(() => controller?.abort(), FX_TIMEOUT_MS);
  try {
    const res = await fetchImpl(url, { method: 'GET', headers: { Accept: 'application/json' }, signal: controller?.signal });
    if (!res || !res.ok) return null;
    return await res.json();
  } catch (_e) {
    return null;
  } finally {
    clearTimeout(timer);
  }
};

/** units-per-PKR table -> PKR-per-unit for the currencies we know, valid ones only. */
const toPkrPerUnit = (unitsPerPkr, lowerCase) => {
  const out = {};
  Object.keys(CURRENCIES).forEach((code) => {
    if (code === 'PKR') return;
    const v = Number(unitsPerPkr?.[lowerCase ? code.toLowerCase() : code]);
    if (!(v > 0)) return;
    const pkr = 1 / v;
    if (validRate(code, pkr)) out[code] = Number(pkr.toPrecision(8));
  });
  return out;
};

const fetchErApi = async (fetchImpl, now) => {
  const body = await fetchJson(FX_URLS.erApi, fetchImpl);
  if (!body || body.result !== 'success' || !body.rates) return null;
  const rates = toPkrPerUnit(body.rates, false);
  if (!Object.keys(rates).length) return null;
  const ts = Number(body.time_last_update_unix);
  return { rates, date: ts > 0 ? isoDay(ts * 1000) : isoDay(now), source: 'open.er-api.com' };
};

const fetchJsdelivr = async (fetchImpl, now) => {
  const body = await fetchJson(FX_URLS.jsdelivr, fetchImpl);
  if (!body || !body.pkr) return null;
  const rates = toPkrPerUnit(body.pkr, true);
  if (!Object.keys(rates).length) return null;
  const date = typeof body.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(body.date) ? body.date : isoDay(now);
  return { rates, date, source: 'jsdelivr' };
};

let fxInflight = null;

/**
 * Refresh the exchange rates (only needed while the currency is not PKR).
 * Skipped when the saved table is under 24 h old or the last failure was under
 * 6 h ago, unless `force`. Failures are silent: the saved or bundled rates stay.
 */
export const refreshFxRates = ({ force = false, fetchImpl = globalThis.fetch } = {}) => {
  const now = Date.now();
  if (!force) {
    if (snapshot.currency === 'PKR') return Promise.resolve();
    if (fx.fetchedAt && now - fx.fetchedAt < FX_MAX_AGE_MS && fx.fetched[snapshot.currency]) return Promise.resolve();
    if (fx.lastFailAt && now - fx.lastFailAt < FX_RETRY_AFTER_MS) return Promise.resolve();
  }
  if (typeof fetchImpl !== 'function') return Promise.resolve();
  // A forced refresh waits for one already running, then asks again.
  if (fxInflight) return force ? fxInflight.then(() => refreshFxRates({ force, fetchImpl })) : fxInflight;
  fxInflight = (async () => {
    let result = await fetchErApi(fetchImpl, now);
    if (!result) result = await fetchJsdelivr(fetchImpl, now);
    if (result) {
      fx = { date: result.date, source: result.source, fetched: result.rates, fetchedAt: Date.now(), lastFailAt: null };
    } else {
      fx = { ...fx, lastFailAt: Date.now() };
    }
    await persistFx();
    if (rebuild()) emit();
  })()
    .catch(() => {})
    .finally(() => {
      fxInflight = null;
    });
  return fxInflight;
};

// ─── Account copy (Supabase user_metadata.region) ──────────────────────────────

const accountPayload = () => ({
  country: stored.country,
  currency: stored.currency,
  detected: detected.country,
  timeZone: detected.timeZone,
  updatedAt: stored.updatedAt || new Date().toISOString(),
});

const writeAccount = async () => {
  try {
    await supabase.auth.updateUser({ data: { region: accountPayload() } });
  } catch (_e) {
    // silent: the phone keeps its choice and headers carry it anyway
  }
};

/** After a change on this phone: copy it to the signed-in account (if any). */
const pushToAccount = async () => {
  try {
    const { data } = await supabase.auth.getSession();
    if (data?.session?.user) await writeAccount();
  } catch (_e) {
    // not signed in, or offline
  }
};

/**
 * Line the phone's choices up with the account's copy after a sign-in or app
 * start. Never call it for TOKEN_REFRESHED or USER_UPDATED (updateUser fires
 * USER_UPDATED itself). A user who never changed the setting never causes a write.
 */
export const syncRegionWithAccount = async (user) => {
  try {
    if (!user || !user.id) return;
    // Runs in the background, so wait for the real saved choice (no time limit):
    // comparing against an empty one could let an older account copy win.
    await loadRegion();
    const meta = user.user_metadata?.region;
    const remote = meta && typeof meta === 'object' ? meta : null;
    const rc = cleanCountry(remote?.country);
    const rcur = cleanCurrency(remote?.currency);
    const remoteAt = Date.parse(remote?.updatedAt) || 0;
    const localAt = Date.parse(stored.updatedAt) || 0;

    // 1. The account has a newer choice (made on another phone): use it here.
    if (remote && remoteAt > localAt) {
      const changed = rc !== stored.country || rcur !== stored.currency;
      stored = { country: rc, currency: rcur, updatedAt: remote.updatedAt };
      await persistRegion();
      if (changed) {
        version += 1;
        if (rebuild()) {
          clearQueryCache();
          emit();
        }
        refreshFxRates().catch(() => {});
      }
      return;
    }

    // 2. This phone has a choice the account doesn't (or was reset to Automatic since).
    const localManual = Boolean(stored.country || stored.currency);
    const remoteManual = Boolean(rc || rcur);
    const differs = rc !== stored.country || rcur !== stored.currency;
    if ((localManual && differs) || (!localManual && remoteManual && localAt > remoteAt)) {
      await writeAccount();
    }
    // 3. Otherwise nothing to do.
  } catch (_e) {
    // silent
  }
};

// ─── Changing the setting ───────────────────────────────────────────────────────

const applyChange = async (patch) => {
  version += 1;
  loaded = true;
  stored = { ...stored, ...patch, updatedAt: new Date().toISOString() };
  const changed = rebuild();
  await persistRegion();
  // Server text depends on the region (amounts, dates, vaccine rules): load it again.
  if (changed) clearQueryCache();
  emit();
  refreshFxRates().catch(() => {});
  pushToAccount();
  return snapshot;
};

/** Pick a country (ISO code), or null for Automatic. */
export const setCountry = (code) => {
  const next = code === null || code === undefined ? null : cleanCountry(code);
  if (code && !next) return Promise.resolve(snapshot);
  return applyChange({ country: next });
};

/** Pick a display currency (ISO code), or null for Automatic. */
export const setCurrency = (code) => {
  const next = code === null || code === undefined ? null : cleanCurrency(code);
  if (code && !next) return Promise.resolve(snapshot);
  return applyChange({ currency: next });
};

// ─── App foreground: follow the phone (travel) ───────────────────────────────

const onForeground = () => {
  const next = detectNow();
  if (next.country !== detected.country || next.timeZone !== detected.timeZone || next.source !== detected.source) {
    detected = next;
    if (rebuild()) {
      clearQueryCache();
      emit();
    }
  }
  refreshFxRates().catch(() => {});
};

try {
  rn().AppState?.addEventListener?.('change', (state) => {
    if (state === 'active') onForeground();
  });
} catch (_e) {
  // no AppState (tests)
}

/** Short label for Profile: 'Pakistan · Rs (PKR)', 'United Kingdom · GBP'. */
export const regionSummary = (r = snapshot) => {
  const name = COUNTRIES[r.country]?.name || r.country;
  return `${name} · ${r.currency === 'PKR' ? 'Rs (PKR)' : r.currency}`;
};

loadRegion();
