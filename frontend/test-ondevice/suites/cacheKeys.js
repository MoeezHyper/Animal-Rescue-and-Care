'use strict';
// (16) Query cache keys (src/utils/queryKeys.js): every cached screen key is
//   invalidated by the mutation helpers that change its data, and only by
//   those; role-dependent staff keys never collide across roles. Real sources
//   through Babel (ESM -> CJS); AsyncStorage is an in-memory fake.
const path = require('path');
const Module = require('module');
const assert = require('assert/strict');
const { FRONTEND, Suite } = require('../lib/util');

function makeLoader(stubs = {}) {
  const babel = require(path.join(FRONTEND, 'node_modules/@babel/core'));
  const cjsPlugin = path.join(FRONTEND, 'node_modules/@babel/plugin-transform-modules-commonjs');
  const cache = new Map();
  const load = (file) => {
    const resolved = file.endsWith('.js') ? file : `${file}.js`;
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

function fakeAsyncStorage() {
  const store = new Map();
  return {
    __esModule: true,
    default: {
      getItem: async (k) => (store.has(k) ? store.get(k) : null),
      setItem: async (k, v) => { store.set(k, v); },
      removeItem: async (k) => { store.delete(k); },
      getAllKeys: async () => [...store.keys()],
      multiRemove: async (ks) => { ks.forEach((k) => store.delete(k)); },
    },
  };
}

module.exports = async function cacheKeysSuite() {
  const s = new Suite('cacheKeys');
  const t = async (name, fn) => {
    try {
      await fn();
      s.check(name, true);
    } catch (e) {
      s.check(name, false, e && (e.stack || e.message).split('\n').slice(0, 3).join(' | '));
    }
  };

  const load = makeLoader({ '@react-native-async-storage/async-storage': fakeAsyncStorage() });
  const Q = load('src/utils/queryCache.js');
  const K = load('src/utils/queryKeys.js');
  const { qk } = K;

  // Screen keys added for the dashboards / staff screens, by name.
  const KEYS = {
    donationStats: qk.donationStats('admin'),
    reportsLatest: qk.reportsLatest('admin'),
    reportStats: qk.reportStats('ngo'),
    reportCases: qk.reportCases({ status: 'open', urgency: '', assigned: '', role: 'ngo' }),
    report: qk.report('r1'),
    reportTrack: qk.report(undefined, 'SAR-2026-0001'),
    vetSetup: qk.vetSetup(),
    adminHealth: qk.adminHealthOverview(),
    listingRequests: qk.adoptionListingRequests('l1'),
    campaigns: qk.campaigns('all'),
    upcoming: qk.appointments('upcoming'),
    history: qk.appointmentHistory(),
  };

  // Which helper must invalidate which keys (all others must stay fresh).
  const EXPECT = {
    invalidateReportQueries: ['reportsLatest', 'reportStats', 'reportCases', 'report', 'reportTrack'],
    invalidateDonationQueries: ['donationStats', 'campaigns'],
    invalidateAppointmentQueries: ['upcoming', 'history'],
    invalidateVetQueries: ['vetSetup'],
    invalidateAdoptionQueries: ['listingRequests'],
    invalidatePredictionQueries: ['adminHealth'],
    invalidatePetQueries: ['adminHealth', 'upcoming', 'history'],
  };

  try {
    Q.setQueryCacheScope('u1');

    await t('role-dependent staff keys differ per role', async () => {
      const str = (k) => Q.serializeKey(k);
      assert.notEqual(str(qk.donationStats('admin')), str(qk.donationStats('ngo')));
      assert.notEqual(str(qk.reportStats('admin')), str(qk.reportStats('ngo')));
      assert.notEqual(str(qk.reportsLatest('admin')), str(qk.reportsLatest('user')));
      assert.notEqual(
        str(qk.reportCases({ status: 'open', role: 'admin' })),
        str(qk.reportCases({ status: 'open', role: 'ngo' })),
      );
      // No key is a prefix of another screen's key by accident.
      assert.notEqual(str(qk.adoptionListingRequests('l1')).startsWith(`${str(qk.myAdoptionRequests())}|`), true);
      assert.notEqual(str(qk.report('r1')), str(qk.report(undefined, 'r1')));
    });

    for (const [helper, expected] of Object.entries(EXPECT)) {
      await t(`${helper} invalidates exactly ${expected.join(', ')} (of the screen keys)`, async () => {
        for (const key of Object.values(KEYS)) Q.setQueryData(key, { seeded: true });
        await K[helper]();
        for (const [name, key] of Object.entries(KEYS)) {
          const entry = Q.getQueryEntry(key);
          const invalidated = entry.updatedAt === 0;
          assert.equal(invalidated, expected.includes(name), `${name}: ${invalidated ? 'invalidated' : 'still fresh'}`);
          assert.ok(entry.hasData, `${name}: data kept on screen while refetching`);
        }
      });
    }
  } finally {
    await Q.clearQueryCache();
  }
  return s;
};
