'use strict';
// Settings > Region (src/services/region.js and its helpers): automatic
// detection, money in the chosen currency (PKR byte-identical to the old
// formatRs / formatRsShort), comma-safe amount parsing, exchange-rate refresh,
// the account copy in user_metadata, request headers, phone and time zone
// helpers, and the donation helpers built on them.
const fs = require('fs');
const path = require('path');
const Module = require('module');
const { FRONTEND, Suite } = require('../lib/util');

const babel = require(path.join(FRONTEND, 'node_modules/@babel/core'));
const cjsPlugin = path.join(FRONTEND, 'node_modules/@babel/plugin-transform-modules-commonjs');

/** A fresh module graph: src files through Babel (relative imports too), stubs by specifier. */
function makeLoader(stubs = {}) {
  const cache = new Map();
  const load = (file) => {
    const resolved = /\.(js|jsx)$/.test(file) ? file : `${file}.js`;
    if (cache.has(resolved)) return cache.get(resolved).exports;
    const { code } = babel.transformFileSync(resolved, { babelrc: false, configFile: false, plugins: [cjsPlugin] });
    const m = new Module(resolved, module);
    m.filename = resolved;
    m.paths = Module._nodeModulePaths(path.dirname(resolved));
    m.require = (id) => {
      if (Object.prototype.hasOwnProperty.call(stubs, id)) return stubs[id];
      if (id.startsWith('.')) return load(path.resolve(path.dirname(resolved), id));
      return Module.prototype.require.call(m, id);
    };
    cache.set(resolved, m);
    m._compile(code, resolved);
    return m.exports;
  };
  return (rel) => load(path.join(FRONTEND, rel));
}

const tick = (n = 8) => new Promise((r) => { let i = 0; const step = () => (++i >= n ? r() : setImmediate(step)); setImmediate(step); });

/** A store world: AsyncStorage, supabase auth, query cache and AppState stubs. */
function world(over = {}) {
  const w = {
    ...over,
    store: new Map(over.store || []),
    session: over.session === undefined ? null : over.session,
    updates: [],
    cleared: 0,
    appState: [],
  };
  w.stubs = {
    '@react-native-async-storage/async-storage': {
      __esModule: true,
      default: {
        getItem: async (k) => (w.store.has(k) ? w.store.get(k) : null),
        setItem: async (k, v) => { w.store.set(k, v); },
        removeItem: async (k) => { w.store.delete(k); },
      },
    },
    '../config/supabase': {
      supabase: {
        auth: {
          getSession: async () => ({ data: { session: w.session } }),
          updateUser: async (attrs) => { w.updates.push(attrs); return { data: {}, error: null }; },
        },
      },
    },
    '../utils/queryCache': { clearQueryCache: async () => { w.cleared += 1; } },
    'react-native': {
      NativeModules: over.nativeModules || {},
      I18nManager: { getConstants: () => ({ localeIdentifier: over.localeIdentifier || null }) },
      AppState: { addEventListener: (_e, fn) => { w.appState.push(fn); return { remove() {} }; } },
      Platform: { OS: 'android' },
    },
  };
  return w;
}

/** Load services/region.js in a fresh graph with the device time zone `tz`. */
async function loadStore(w, tz = 'Asia/Karachi') {
  const prevTz = process.env.TZ;
  process.env.TZ = tz;
  try {
    const load = makeLoader(w.stubs);
    const R = load('src/services/region.js');
    const M = load('src/utils/money.js');
    const D = load('src/utils/donationFormat.js');
    await R.whenRegionLoaded();
    await tick();
    return { R, M, D, load };
  } finally {
    w.restoreTz = () => {
      if (prevTz === undefined) delete process.env.TZ;
      else process.env.TZ = prevTz;
    };
  }
}

// The old donationFormat helpers (before Settings > Region), for byte-identical checks.
const oldFormatRs = (n) => {
  const v = Number(n) || 0;
  return `Rs ${v.toLocaleString('en-PK', { minimumFractionDigits: 0, maximumFractionDigits: 2 })}`;
};
const oldFormatRsShort = (n) => {
  const v = Number(n) || 0;
  const abs = Math.abs(v);
  if (abs < 10000) return oldFormatRs(Math.round(v));
  for (const [size, suffix] of [[1e9, 'B'], [1e6, 'M'], [1e3, 'K']]) {
    if (abs >= size) {
      const scaled = v / size;
      const digits = Math.abs(scaled) < 100 ? 1 : 0;
      const factor = 10 ** digits;
      const rounded = Math.trunc(scaled * factor) / factor;
      return `Rs ${rounded.toFixed(digits).replace(/\.0$/, '')}${suffix}`;
    }
  }
  return oldFormatRs(v);
};

const erApiBody = (overrides = {}) => ({
  result: 'success',
  time_last_update_unix: Date.UTC(2026, 11, 18) / 1000,
  rates: { PKR: 1, USD: 1 / 280, GBP: 1 / 376, EUR: 1 / 326, AED: 1 / 76.4, ...overrides },
});
const okJson = (body) => async (url) => ({ ok: true, status: 200, json: async () => body, url });

module.exports = async function regionSuite() {
  const s = new Suite('region');
  const t = async (name, fn) => {
    try {
      await fn();
      s.check(name, true);
    } catch (e) {
      s.check(name, false, e && `${String(e.message).replace(/\s*\n\s*/g, ' | ').slice(0, 500)} @ ${String(e.stack || '').split('\n').find((l) => /region\.js:\d+/.test(l)) || ''}`);
    }
  };
  const assert = require('assert/strict');
  const prevTz = process.env.TZ;
  const restoreTz = () => {
    if (prevTz === undefined) delete process.env.TZ;
    else process.env.TZ = prevTz;
  };
  // Never reach the real exchange-rate services: the automatic refresh after
  // load sees a failing network unless a test passes its own fetchImpl.
  const realFetch = globalThis.fetch;
  globalThis.fetch = async () => ({ ok: false, status: 503, json: async () => ({}) });

  try {
    // ── Pure helpers ──────────────────────────────────────────────────────────
    const pure = makeLoader({});
    const RD = pure('src/utils/regionData.js');
    const M = pure('src/utils/money.js');
    const P = pure('src/utils/phone.js');
    const TZ = pure('src/utils/timeZone.js');

    await t('regionData: every ISO country with a currency and dial code; picker data', () => {
      assert.ok(Object.keys(RD.COUNTRIES).length >= 249);
      for (const c of Object.values(RD.COUNTRIES)) {
        assert.match(c.code, /^[A-Z]{2}$/);
        assert.match(c.currency, /^[A-Z]{3}$/);
        assert.match(c.dial, /^\d{1,4}$/);
      }
      assert.equal(RD.COUNTRIES.PK.city, 'Lahore');
      assert.equal(RD.flagEmoji('GB'), '\u{1F1EC}\u{1F1E7}');
      assert.equal(RD.flagEmoji('gb'), '');
      for (const code of ['PKR', 'USD', 'EUR', 'GBP', 'AED', 'SAR', 'INR', 'AUD', 'CAD', 'JPY']) assert.ok(RD.CURRENCIES[code], code);
      assert.deepEqual(Object.keys(RD.CURRENCIES).sort(), Object.keys(M.BUNDLED_FX.pkrPerUnit).sort());
      assert.equal(RD.defaultCurrencyFor('PK'), 'PKR');
      assert.equal(RD.defaultCurrencyFor('GB'), 'GBP');
      assert.equal(RD.defaultCurrencyFor('DE'), 'EUR');
      assert.equal(RD.defaultCurrencyFor('AR'), 'USD'); // no bundled ARS rate
      assert.equal(RD.unitsFor('US'), 'mi');
      assert.equal(RD.unitsFor('PK'), 'km');
      assert.equal(RD.dateOrderFor('US'), 'mdy');
      assert.equal(RD.dateOrderFor('PK'), 'dmy');
      for (const z of RD.TIME_ZONES) {
        assert.ok(z.country === null || RD.TZ_COUNTRY[z.id] === z.country, z.id);
        assert.doesNotThrow(() => new Intl.DateTimeFormat('en-US', { timeZone: z.id }), z.id);
      }
      assert.equal(RD.TZ_COUNTRY['Asia/Calcutta'], 'IN');
      assert.equal(RD.TZ_COUNTRY.UTC, undefined);
      assert.ok(RD.countrySearchText('GB').includes('uk'));
    });

    await t('detectRegion: time zone first (en-US phone in Asia/Karachi is PK), then locale, then PK', () => {
      const R0 = makeLoader(world().stubs)('src/services/region.js');
      assert.deepEqual(R0.detectRegion({ timeZone: 'Asia/Karachi', localeIds: ['en-US', 'en_US'] }), { country: 'PK', source: 'timezone' });
      assert.deepEqual(R0.detectRegion({ timeZone: 'Europe/London', localeIds: ['en-PK'] }), { country: 'GB', source: 'timezone' });
      assert.deepEqual(R0.detectRegion({ timeZone: 'UTC', localeIds: ['en_GB'] }), { country: 'GB', source: 'locale' });
      assert.deepEqual(R0.detectRegion({ timeZone: 'Etc/GMT+5', localeIds: ['zh-Hans-CN'] }), { country: 'CN', source: 'locale' });
      assert.deepEqual(R0.detectRegion({ timeZone: null, localeIds: ['en', 'xx-QQ'] }), { country: 'PK', source: 'default' });
      assert.deepEqual(R0.detectRegion({}), { country: 'PK', source: 'default' });
    });

    await t('formatMoney (PKR) is byte-identical to the old formatRs / formatRsShort', () => {
      const values = [0, 1, 9.5, 99.99, 100, 500, 950, 1000, 1500, 9999, 9999.6, 10000, 12345, 12560, 99999, 100000,
        150000.25, 999950, 1000000, 1234567, 999999999, 1e9, 3.4e9, -500, -15000, null, undefined, '', '2500', 'abc', NaN];
      for (const v of values) {
        assert.equal(M.formatMoney(v), oldFormatRs(v), `formatMoney(${v})`);
        assert.equal(M.formatMoney(v, { short: true }), oldFormatRsShort(v), `short(${v})`);
        assert.equal(M.formatPkr(v), oldFormatRs(v));
        assert.equal(M.formatPkrShort(v), oldFormatRsShort(v));
      }
      assert.equal(M.formatInCurrency(500, 'PKR'), 'Rs 500');
    });

    await t('formatMoney (other currencies): converted, marked with ≈, PKR line on request', () => {
      // A Pakistani user who picks US dollars sees "US$" (en-PK); in the US it is "$".
      assert.equal(M.formatMoney(150000, { currency: 'USD' }), '≈ US$534');
      M.setMoneyRegionGetter(() => ({ country: 'US', currency: 'USD', rates: M.BUNDLED_FX.pkrPerUnit }));
      assert.equal(M.formatMoney(1500), '≈ $5.34');
      assert.equal(M.currentCurrency(), 'USD');
      assert.equal(M.formatMoney(1500, { currency: 'GBP' }), '≈ £4.00');
      assert.equal(M.formatMoney(150000, { currency: 'USD' }), '≈ $534');
      assert.equal(M.formatMoney(1500, { currency: 'GBP', approx: false }), '£4.00');
      assert.equal(M.formatMoney(15000000, { currency: 'USD', short: true }), '≈ $53.3K');
      assert.equal(M.formatMoney(1850, { currency: 'JPY' }), '≈ ¥1,000');
      assert.deepEqual(M.moneyParts(1400, { currency: 'USD' }), { text: '≈ $4.98', pkrText: 'Rs 1,400', converted: true });
      assert.deepEqual(M.moneyParts(1400, { currency: 'PKR' }), { text: 'Rs 1,400', pkrText: 'Rs 1,400', converted: false });
      assert.equal(M.formatInCurrency(5, 'USD'), '$5');
      assert.equal(M.formatInCurrency(2.5, 'GBP'), '£2.50');
      assert.equal(M.formatMoney(100, { currency: 'XYZ' }), 'Rs 100');
      M.setMoneyRegionGetter(null);
      assert.equal(M.formatMoney(1500), 'Rs 1,500');
    });

    await t('parseAmount: comma-decimal safe, groups checked, at most 2 decimals', () => {
      const table = [
        ['150,50', 150.5], ['1,500', 1500], ['1.500.000', 1500000], ['1.234,56', 1234.56], ['1,234.56', 1234.56],
        ['12,345', 12345], ['abc', null], ['1,2,3', null], ['150,505', 150505], ['150.5', 150.5], ['1500', 1500],
        [' 1 500 ', 1500], ['', null], ['.', null], [',', null], ['1.500', null], ['1,50', 1.5], ['1.2.3', null],
        ['5.', null], ['-5', null], ['1e3', null], ['0.5', 0.5], ['1,234,567.89', 1234567.89], ['12,34,567', 1234567], ['1,50,000', 150000], ['1,00,000.50', 100000.5], ['1,2,345', null], ['1,5,00', null],
        ['1.234.567,8', 1234567.8], [null, null], [undefined, null],
      ];
      for (const [input, want] of table) assert.equal(M.parseAmount(input), want, JSON.stringify(input));
    });

    await t('toPkr / fromPkr round trips and rounding; presets; validRate', () => {
      assert.equal(M.toPkr(5, 'USD'), 1405);
      assert.equal(M.toPkr(1.005, 'PKR'), 1.01);
      assert.equal(M.toPkr(0.1, 'KWD'), 91.7);
      assert.equal(M.fromPkr(281, 'USD'), 1);
      assert.equal(M.fromPkr(500, 'PKR'), 500);
      assert.equal(M.toPkr(M.fromPkr(375, 'GBP'), 'GBP'), 375);
      assert.deepEqual(M.presetsFor('PKR'), [500, 1000, 2500, 5000]);
      assert.deepEqual(M.presetsFor('USD'), [5, 10, 25, 50]);
      assert.deepEqual(M.presetsFor('GBP'), [5, 10, 20, 50]);
      assert.deepEqual(M.presetsFor('JPY'), [1000, 2000, 5000, 10000]);
      for (const code of Object.keys(M.BUNDLED_FX.pkrPerUnit)) {
        const presets = M.presetsFor(code);
        assert.ok(presets.length >= 2, code);
        presets.forEach((p) => assert.ok(M.toPkr(p, code) >= 100 && M.toPkr(p, code) <= 1000000, `${code} ${p}`));
      }
      assert.equal(M.validRate('USD', 281), true);
      assert.equal(M.validRate('USD', 2810), false);
      assert.equal(M.validRate('USD', 28), false);
      assert.equal(M.validRate('USD', -1), false);
      assert.equal(M.validRate('USD', 'abc'), false);
      assert.equal(M.validRate('XYZ', 1), false);
      assert.equal(M.validRate('PKR', 1), true);
    });

    await t('phone: tel links drop "(0)" after a country code; placeholders keep Pakistan text', () => {
      assert.equal(P.telUri('+44 (0)20 7946 0958'), 'tel:+442079460958');
      assert.equal(P.telUri('+92 300 1234567'), 'tel:+923001234567');
      assert.equal(P.telUri('(555) 123-4567'), 'tel:5551234567');
      assert.equal(P.telUri('0300-1234567'), 'tel:03001234567');
      assert.equal(P.telUri('12'), null);
      assert.equal(P.telUri(null), null);
      assert.equal(P.phonePlaceholder('PK'), '+92 300 1234567');
      assert.equal(P.phonePlaceholder('GB'), '+44 20 7946 0958');
      assert.equal(P.phonePlaceholder('DE'), '+49 123 456 789');
      assert.equal(P.phonePlaceholder('??'), 'Include your country code');
      assert.equal(P.clinicPlaceholder('PK'), 'e.g. PetCare Clinic, Lahore');
      assert.equal(P.clinicPlaceholder('GB'), 'e.g. PetCare Clinic, London');
      assert.equal(P.clinicPlaceholder('LI'), 'e.g. PetCare Clinic');
    });

    await t('timeZone helpers: Pakistan copy unchanged, labels and offsets', () => {
      assert.equal(TZ.zoneLabel('Asia/Karachi'), 'Pakistan time');
      assert.equal(TZ.zoneLabel('Europe/London'), 'London time');
      assert.equal(TZ.zoneLabel('America/Argentina/Cordoba'), 'Cordoba time');
      assert.equal(TZ.gmtLabel('Asia/Karachi'), 'GMT+5');
      assert.equal(TZ.gmtLabel('Asia/Kolkata'), 'GMT+5:30');
      assert.equal(TZ.gmtLabel('America/Los_Angeles', new Date(Date.UTC(2026, 0, 15))), 'GMT-8');
      assert.equal(TZ.gmtLabel('Europe/London', new Date(Date.UTC(2026, 0, 15))), 'GMT+0');
      assert.equal(TZ.offsetMinutesIn('Europe/London', new Date(Date.UTC(2026, 6, 1))), 60);
      assert.equal(TZ.dateIn('Pacific/Auckland', new Date(Date.UTC(2026, 5, 1, 12))), '2026-06-02');
      assert.equal(TZ.weekdayIn('Asia/Karachi', new Date(Date.UTC(2026, 5, 1, 20))), 2);
      assert.equal(TZ.isValidTimeZone('Mars/Base'), false);
      assert.equal(TZ.isValidTimeZone('Asia/Tokyo'), true);
    });

    // ── The store ─────────────────────────────────────────────────────────────

    await t('Pakistan phone, no choice: PK, PKR, km, Pakistan headers, no rate header, no writes', async () => {
      const w = world({ localeIdentifier: 'en_US' });
      const { R, D } = await loadStore(w, 'Asia/Karachi');
      const r = R.getRegion();
      assert.equal(r.country, 'PK');
      assert.equal(r.countryAuto, true);
      assert.equal(r.countrySource, 'timezone');
      assert.equal(r.currency, 'PKR');
      assert.equal(r.units, 'km');
      assert.equal(r.dateOrder, 'dmy');
      assert.equal(r.isPakistan, true);
      assert.equal(r.loaded, true);
      assert.deepEqual(R.regionHeaders(), { 'X-Timezone': 'Asia/Karachi', 'X-Region-Country': 'PK', 'X-Currency': 'PKR' });
      assert.equal(D.formatRs(1500), 'Rs 1,500');
      assert.equal(D.formatRsShort(12560), 'Rs 12.5K');
      assert.deepEqual(D.amountPresets(), [500, 1000, 2500, 5000]);
      assert.equal(R.regionSummary(), 'Pakistan · Rs (PKR)');
      await R.syncRegionWithAccount({ id: 'u1', user_metadata: { name: 'A' } });
      assert.equal(w.updates.length, 0, 'never-touched settings never write to the account');
      assert.equal(w.store.has(R.REGION_KEY), false);
      w.restoreTz();
    });

    await t('London phone: Automatic (United Kingdom) / GBP, miles, converted money and rate header', async () => {
      const w = world();
      const { R, D } = await loadStore(w, 'Europe/London');
      const r = R.getRegion();
      assert.deepEqual([r.country, r.countryAuto, r.currency, r.currencyAuto, r.units, r.isPakistan], ['GB', true, 'GBP', true, 'mi', false]);
      assert.equal(r.timeZone, 'Europe/London');
      const h = R.regionHeaders();
      assert.equal(h['X-Currency'], 'GBP');
      assert.equal(h['X-Currency-Rate'], String(Number((1 / 375).toPrecision(6))));
      assert.equal(D.formatRs(1500), '≈ £4.00');
      assert.equal(D.formatPkr(1500), 'Rs 1,500');
      assert.deepEqual(D.amountPresets(), [5, 10, 20, 50]);
      assert.equal(D.donationAmountPkr('150,50'), 56437.5);
      assert.equal(D.amountError('0,10'), 'Minimum donation is ≈ £0.27.');
      assert.equal(D.amountError('5'), null);
      w.restoreTz();
    });

    await t('setCountry / setCurrency: separate, persisted, Automatic again with null; cache cleared; account written', async () => {
      const w = world({ session: { user: { id: 'u1' } } });
      const { R } = await loadStore(w, 'Asia/Karachi');
      const seen = [];
      R.subscribeRegion((r) => seen.push(r.country));
      await R.setCountry('AE');
      let r = R.getRegion();
      assert.deepEqual([r.country, r.countryAuto, r.currency, r.currencyAuto], ['AE', false, 'AED', true]);
      assert.equal(w.cleared, 1);
      await R.setCurrency('USD');
      await R.setCountry('GB');
      r = R.getRegion();
      assert.deepEqual([r.country, r.currency, r.currencyAuto], ['GB', 'USD', false], 'a manual currency stays');
      const saved = JSON.parse(w.store.get(R.REGION_KEY));
      assert.deepEqual([saved.v, saved.country, saved.currency], [1, 'GB', 'USD']);
      await tick();
      assert.ok(w.updates.length >= 1);
      const last = w.updates[w.updates.length - 1].data.region;
      assert.deepEqual([last.country, last.currency, last.detected, last.timeZone], ['GB', 'USD', 'PK', 'Asia/Karachi']);
      await R.setCountry(null);
      await R.setCurrency(null);
      r = R.getRegion();
      assert.deepEqual([r.country, r.countryAuto, r.currency, r.currencyAuto], ['PK', true, 'PKR', true]);
      assert.ok(seen.length >= 4);
      const before = R.getRegion();
      await R.setCountry('ZZ'); // unknown: ignored
      assert.equal(R.getRegion(), before);
      w.restoreTz();
    });

    await t('saved choices load from AsyncStorage before the first request', async () => {
      const w = world({ store: [['settings:region', JSON.stringify({ v: 1, country: 'US', currency: null, updatedAt: '2026-12-01T00:00:00Z' })]] });
      const { R } = await loadStore(w, 'Asia/Karachi');
      const r = R.getRegion();
      assert.deepEqual([r.country, r.countryAuto, r.detectedCountry, r.currency, r.units, r.dateOrder], ['US', false, 'PK', 'USD', 'mi', 'mdy']);
      w.restoreTz();
    });

    await t('account sync: a newer remote choice is adopted without writing back; a local choice is written once', async () => {
      const w = world({ store: [['settings:region', JSON.stringify({ v: 1, country: 'GB', currency: null, updatedAt: '2026-12-01T00:00:00Z' })]] });
      const { R } = await loadStore(w, 'Asia/Karachi');
      await R.syncRegionWithAccount({ id: 'u1', user_metadata: { region: { country: 'CA', currency: 'USD', updatedAt: '2026-12-10T00:00:00Z' } } });
      let r = R.getRegion();
      assert.deepEqual([r.country, r.currency], ['CA', 'USD']);
      assert.equal(w.updates.length, 0);
      assert.equal(w.cleared, 1);

      const w2 = world({ store: [['settings:region', JSON.stringify({ v: 1, country: 'GB', currency: null, updatedAt: '2026-12-10T00:00:00Z' })]] });
      const { R: R2 } = await loadStore(w2, 'Asia/Karachi');
      await R2.syncRegionWithAccount({ id: 'u1', user_metadata: {} });
      assert.equal(w2.updates.length, 1);
      assert.equal(w2.updates[0].data.region.country, 'GB');
      // Already the same: no second write.
      await R2.syncRegionWithAccount({ id: 'u1', user_metadata: { region: w2.updates[0].data.region } });
      assert.equal(w2.updates.length, 1);
      // Reset to Automatic here after a manual choice on the account: written.
      const w3 = world({ store: [['settings:region', JSON.stringify({ v: 1, country: null, currency: null, updatedAt: '2026-12-15T00:00:00Z' })]] });
      const { R: R3 } = await loadStore(w3, 'Asia/Karachi');
      await R3.syncRegionWithAccount({ id: 'u1', user_metadata: { region: { country: 'GB', currency: null, updatedAt: '2026-12-01T00:00:00Z' } } });
      assert.equal(w3.updates.length, 1);
      assert.equal(w3.updates[0].data.region.country, null);
      r = R3.getRegion();
      assert.equal(r.country, 'PK');
      [w, w2, w3].forEach((x) => x.restoreTz && x.restoreTz());
    });

    await t('exchange rates: open.er-api.com, then jsdelivr; bad values dropped; 24 h cache; 6 h back-off', async () => {
      const w = world();
      const { R } = await loadStore(w, 'Europe/London');
      const calls = [];
      await R.refreshFxRates({ force: true, fetchImpl: async (url) => { calls.push(url); return okJson(erApiBody({ EUR: 5 }))(url); } });
      let r = R.getRegion();
      assert.equal(calls[0], R.FX_URLS.erApi);
      assert.equal(r.rateSource, 'open.er-api.com');
      assert.equal(r.rateDate, '2026-12-18');
      assert.equal(Math.round(r.pkrPerUnit), 376);
      assert.equal(r.rates.EUR, 325, 'an implausible EUR rate keeps the bundled one');
      const saved = JSON.parse(w.store.get(R.FX_KEY));
      assert.equal(saved.source, 'open.er-api.com');
      // Fresh: no request within 24 h.
      calls.length = 0;
      await R.refreshFxRates({ fetchImpl: async (url) => { calls.push(url); return null; } });
      assert.equal(calls.length, 0);

      const w2 = world();
      const { R: R2 } = await loadStore(w2, 'Europe/London');
      const calls2 = [];
      await R2.refreshFxRates({
        force: true,
        fetchImpl: async (url) => {
          calls2.push(url);
          if (url === R2.FX_URLS.erApi) throw new Error('offline');
          return okJson({ date: '2026-12-17', pkr: { usd: 1 / 282, gbp: 1 / 377 } })(url);
        },
      });
      r = R2.getRegion();
      assert.deepEqual(calls2, [R2.FX_URLS.erApi, R2.FX_URLS.jsdelivr]);
      assert.deepEqual([r.rateSource, r.rateDate, Math.round(r.pkrPerUnit)], ['jsdelivr', '2026-12-17', 377]);

      const w3 = world();
      const { R: R3 } = await loadStore(w3, 'Europe/London');
      const calls3 = [];
      const fail = async (url) => { calls3.push(url); return { ok: false, status: 500, json: async () => ({}) }; };
      await R3.refreshFxRates({ force: true, fetchImpl: fail });
      r = R3.getRegion();
      assert.deepEqual([r.rateSource, r.pkrPerUnit], ['bundled', 375]);
      assert.ok(JSON.parse(w3.store.get(R3.FX_KEY)).lastFailAt > 0);
      calls3.length = 0;
      await R3.refreshFxRates({ fetchImpl: fail });
      assert.equal(calls3.length, 0, 'no retry within 6 h of a failure');
      [w, w2, w3].forEach((x) => x.restoreTz && x.restoreTz());
    });

    await t('app foreground: an automatic country follows the phone (travel), a manual one stays', async () => {
      const w = world();
      const { R } = await loadStore(w, 'Asia/Karachi');
      assert.equal(R.getRegion().country, 'PK');
      process.env.TZ = 'Asia/Dubai';
      w.appState.forEach((fn) => fn('active'));
      let r = R.getRegion();
      assert.deepEqual([r.country, r.currency, r.timeZone], ['AE', 'AED', 'Asia/Dubai']);
      assert.ok(w.cleared >= 1);
      await R.setCountry('PK');
      process.env.TZ = 'Europe/London';
      w.appState.forEach((fn) => fn('active'));
      r = R.getRegion();
      assert.deepEqual([r.country, r.currency, r.timeZone, r.detectedCountry], ['PK', 'PKR', 'Europe/London', 'GB']);
      w.restoreTz();
    });

    await t('donation helpers: isPkMobile accepts 0092; PKR amount rules unchanged except comma decimals', async () => {
      const w = world();
      const { D } = await loadStore(w, 'Asia/Karachi');
      assert.equal(D.isPkMobile('00923001234567'), true);
      assert.equal(D.isPkMobile('+92 300 1234567'), true);
      assert.equal(D.isPkMobile('03001234567'), true);
      assert.equal(D.isPkMobile('0044123'), false);
      assert.equal(D.amountError(''), 'Choose an amount first.');
      assert.equal(D.amountError('abc'), 'Enter a valid amount (up to 2 decimals).');
      assert.equal(D.amountError('50'), 'Minimum donation is Rs 100.');
      assert.equal(D.amountError('2000000'), 'Maximum donation is Rs 1,000,000.');
      assert.equal(D.amountError('1,500'), null);
      assert.equal(D.amountError('150,50'), null);
      assert.equal(D.donationAmountPkr('150,50'), 150.5);
      assert.equal(D.donationAmountPkr('1,500'), 1500);
      assert.equal(D.amountError('1.500'), 'Enter a valid amount (up to 2 decimals).');
      w.restoreTz();
    });

    await t('axios requests carry the region headers', async () => {
      const w = world();
      w.stubs['../services/serverAddress'] = {
        BUILD_API_URL: 'http://api.test/api',
        DEFAULT_API_URL: 'http://10.0.2.2:5000/api',
        getApiBaseUrl: () => 'http://api.test/api',
        isServerAddressLoaded: () => true,
        whenServerAddressLoaded: async () => {},
        subscribeServerAddress: () => () => {},
      };
      w.stubs['../config/supabase'].supabase.auth.refreshSession = async () => ({ data: { session: null }, error: null });
      const hadDev = Object.prototype.hasOwnProperty.call(global, '__DEV__');
      const prevDev = global.__DEV__;
      global.__DEV__ = false;
      process.env.TZ = 'Europe/London';
      try {
        const load = makeLoader(w.stubs);
        const A = load('src/api/axiosClient.js');
        let sent = null;
        await A.axiosClient.get('/vets', {
          adapter: async (config) => {
            sent = config;
            return { data: {}, status: 200, statusText: 'OK', headers: {}, config };
          },
        });
        const get = (k) => (typeof sent.headers.get === 'function' ? sent.headers.get(k) : sent.headers[k]);
        assert.equal(get('X-Timezone'), 'Europe/London');
        assert.equal(get('X-Region-Country'), 'GB');
        assert.equal(get('X-Currency'), 'GBP');
        assert.ok(Number(get('X-Currency-Rate')) > 0);
        assert.equal(typeof A.regionHeaders, 'function');
      } finally {
        if (hadDev) global.__DEV__ = prevDev;
        else delete global.__DEV__;
        restoreTz();
      }
      const apiSrc = fs.readFileSync(path.join(FRONTEND, 'src/api/index.js'), 'utf8');
      assert.match(apiSrc, /regionHeadersSafe\(\)/);
      assert.match(apiSrc, /updateMyAvailability: \(availability, extra = \{\}\)/);
    });

    await t('house rules: no em dashes in new files, no autoFocus, text-only heading, route and Profile row', () => {
      const files = [
        'src/utils/regionData.js', 'src/utils/money.js', 'src/utils/timeZone.js', 'src/utils/phone.js',
        'src/services/region.js', 'src/hooks/useRegion.js', 'src/screens/settings/RegionScreen.jsx',
        'src/components/RegionPickerSheet.jsx',
      ];
      for (const f of files) {
        const text = fs.readFileSync(path.join(FRONTEND, f), 'utf8');
        assert.ok(!text.includes('\u2014'), `${f} has an em dash`);
        assert.ok(!/autoFocus/.test(text), `${f} uses autoFocus`);
      }
      const screen = fs.readFileSync(path.join(FRONTEND, 'src/screens/settings/RegionScreen.jsx'), 'utf8');
      assert.match(screen, /<ScreenHeader title="Region" subtitle="Country and currency" \/>/);
      const nav = fs.readFileSync(path.join(FRONTEND, 'src/navigation/MainNavigator.js'), 'utf8');
      assert.match(nav, /<Stack\.Screen name="Region" component=\{RegionScreen\} \/>/);
      const profile = fs.readFileSync(path.join(FRONTEND, 'src/screens/ProfileScreen.jsx'), 'utf8');
      assert.match(profile, /navigation\.navigate\("Region"\)/);
      const auth = fs.readFileSync(path.join(FRONTEND, 'src/context/AuthContext.js'), 'utf8');
      assert.match(auth, /event !== "USER_UPDATED" && userObj\?\.id\) syncRegionWithAccount\(userObj\)/);
    });
  } finally {
    restoreTz();
    globalThis.fetch = realFetch;
  }
  return s;
};
