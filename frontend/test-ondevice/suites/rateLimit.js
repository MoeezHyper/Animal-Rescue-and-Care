'use strict';
// (15) HTTP 429 handling (src/utils/rateLimit.js and its users):
//   Retry-After parsing (delta-seconds, HTTP-date, garbage -> default, clamp),
//   the friendly fallback text, the shared axios client end to end with a fake
//   adapter (429 fields, server message preferred, nothing retried, the client
//   cooldown answering *background* requests locally and per request class,
//   user requests always sent, other statuses / 401 refresh unchanged), the
//   query cache honouring retryAt for non-forced fetches, and the screens'
//   errorMessage helper. Real sources through the app's Babel; React Native,
//   AsyncStorage, supabase and the server-address service are stubbed.
const path = require('path');
const Module = require('module');
const assert = require('assert/strict');
const { FRONTEND, Suite } = require('../lib/util');

/** Load src files through Babel (ESM -> CJS); relative imports too, stubs by specifier. */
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

module.exports = async function rateLimitSuite() {
  const s = new Suite('rateLimit');
  const t = async (name, fn) => {
    try {
      await fn();
      s.check(name, true);
    } catch (e) {
      s.check(name, false, e && (e.stack || e.message).split('\n').slice(0, 3).join(' | '));
    }
  };

  const hadDev = Object.prototype.hasOwnProperty.call(global, '__DEV__');
  const prevDev = global.__DEV__;
  global.__DEV__ = false;

  const refresh = { calls: 0, token: 'tok-new' };
  const load = makeLoader({
    '@react-native-async-storage/async-storage': fakeAsyncStorage(),
    '../config/supabase': {
      supabase: {
        auth: {
          refreshSession: async () => {
            refresh.calls += 1;
            return { data: { session: refresh.token ? { access_token: refresh.token } : null }, error: null };
          },
        },
      },
    },
    '../services/serverAddress': {
      BUILD_API_URL: 'http://api.test/api',
      DEFAULT_API_URL: 'http://10.0.2.2:5000/api',
      getApiBaseUrl: () => 'http://api.test/api',
      isServerAddressLoaded: () => true,
      whenServerAddressLoaded: async () => {},
      subscribeServerAddress: () => () => {},
    },
  });

  try {
    const R = load('src/utils/rateLimit.js');
    const A = load('src/api/axiosClient.js');
    const Q = load('src/utils/queryCache.js');
    const H = load('src/utils/screenHelpers.js');
    // The app's modules share one rateLimit instance (same loader cache).
    assert.equal(load('src/utils/rateLimit.js'), R);
    const axios = require(path.join(FRONTEND, 'node_modules/axios'));

    // ── pure helpers ──
    await t('parseRetryAfter: delta-seconds, HTTP-date, garbage -> null', async () => {
      const now = Date.UTC(2026, 11, 17, 10, 0, 0);
      assert.equal(R.parseRetryAfter('30', now), 30000);
      assert.equal(R.parseRetryAfter(' 5 ', now), 5000);
      assert.equal(R.parseRetryAfter('0', now), 0);
      assert.equal(R.parseRetryAfter(12, now), 12000);
      assert.equal(R.parseRetryAfter(['7'], now), 7000);
      assert.equal(R.parseRetryAfter(new Date(now + 45000).toUTCString(), now), 45000);
      assert.equal(R.parseRetryAfter(new Date(now - 45000).toUTCString(), now), 0, 'a date in the past: no wait');
      // obsolete HTTP-date forms are accepted too
      assert.equal(R.parseRetryAfter('Thursday, 17-Dec-26 10:00:30 GMT', now), 30000);
      // junk V8's lenient Date.parse would read as a date in 2001 ("retry now")
      for (const junk of ['Retry 5', 'abc 1', '1 2', 'in 5 minutes']) {
        assert.equal(R.parseRetryAfter(junk, now), null, junk);
      }
      for (const bad of [null, undefined, '', 'soon', '-5', '1e3', 'NaN', '12abc', {}]) {
        assert.equal(R.parseRetryAfter(bad, now), null, JSON.stringify(bad));
      }
    });

    await t('retryAfterMsFrom: header, else body retryAfter (s), else 10 s; clamped to 1 s .. 15 min', async () => {
      assert.equal(R.retryAfterMsFrom({ header: '30' }), 30000);
      assert.equal(R.retryAfterMsFrom({ header: '30', body: { retryAfter: 99 } }), 30000, 'header wins');
      assert.equal(R.retryAfterMsFrom({ body: { retryAfter: 12 } }), 12000);
      assert.equal(R.retryAfterMsFrom({ header: 'garbage', body: { retryAfter: '8' } }), 8000);
      assert.equal(R.retryAfterMsFrom({ header: 'Retry 5', body: { retryAfter: 8 } }), 8000, 'junk header: body wins, not 1 s');
      assert.equal(R.retryAfterMsFrom({ header: 'abc 1' }), R.RETRY_AFTER_DEFAULT_MS);
      assert.equal(R.retryAfterMsFrom({}), R.RETRY_AFTER_DEFAULT_MS);
      assert.equal(R.retryAfterMsFrom({ body: { retryAfter: 'x' } }), 10000);
      assert.equal(R.retryAfterMsFrom({ header: '0' }), 1000, 'floor 1 s');
      assert.equal(R.retryAfterMsFrom({ header: '86400' }), 15 * 60000, 'cap 15 min');
    });

    await t('rateLimitMessage: friendly, mentions the wait; never "429"', async () => {
      assert.equal(R.rateLimitMessage(30000), "You're doing that a bit too quickly. Please wait 30 seconds and try again.");
      assert.match(R.rateLimitMessage(1000), /wait 1 second and/);
      assert.match(R.rateLimitMessage(1500), /wait 2 seconds/);
      assert.match(R.rateLimitMessage(5 * 60000), /wait about 5 minutes/);
      assert.match(R.rateLimitMessage(null), /wait a few seconds/);
      assert.doesNotMatch(R.rateLimitMessage(30000), /429/);
    });

    await t('isRateLimited / getRetryAfterMs over every error shape', async () => {
      assert.equal(R.isRateLimited(null), false);
      assert.equal(R.isRateLimited({ status: 500 }), false);
      assert.equal(R.isRateLimited({ status: 429 }), true);
      assert.equal(R.isRateLimited({ response: { status: 429 } }), true);
      assert.equal(R.isRateLimited({ rateLimited: true }), true);
      assert.equal(R.getRetryAfterMs({ status: 500 }), null);
      assert.equal(R.getRetryAfterMs({ status: 429, retryAfterMs: 4000 }), 4000);
      assert.equal(R.getRetryAfterMs({ status: 429, data: { retryAfter: 9 } }), 9000);
      assert.equal(R.getRetryAfterMs({ response: { status: 429, headers: { 'Retry-After': '6' }, data: {} } }), 6000);
      assert.equal(R.getRetryAfterMs({ status: 429 }), 10000);
    });

    await t('requestClass mirrors the backend split (read / write / upload / readState)', async () => {
      assert.equal(R.requestClass({ method: 'get', url: '/pets' }), 'read');
      assert.equal(R.requestClass({ method: 'HEAD' }), 'read');
      assert.equal(R.requestClass({ method: 'post', url: '/reports', multipart: true }), 'upload');
      assert.equal(R.requestClass({ method: 'patch', url: '/reports/1/status' }), 'write');
      assert.equal(R.requestClass({ method: 'put', url: '/notifications/read-state' }), 'readState');
      assert.equal(R.requestClass({ method: 'get', url: '/notifications/read-state' }), 'read');
      assert.equal(R.requestClass({ method: 'get', url: '/auth/email-available' }), 'emailCheck', 'per-IP limiter');
      assert.equal(R.requestClass({ method: 'get', url: '/auth/email-available?email=a' }), 'emailCheck');
      assert.equal(R.requestClass({ method: 'get', url: '/auth/me' }), 'read');
    });

    await t('cooldowns: per class, never shortened, expire', async () => {
      let now = 1000;
      const c = R.createCooldowns({ now: () => now });
      c.note('read', 5000);
      c.note('read', 2000);
      assert.equal(c.remaining('read'), 5000, 'a shorter 429 does not shorten it');
      assert.equal(c.remaining('write'), 0);
      now += 4000;
      assert.equal(c.remaining('read'), 1000);
      now += 1000;
      assert.equal(c.remaining('read'), 0);
      c.note('upload', 3000);
      c.clear();
      assert.equal(c.remaining('upload'), 0);
    });

    // ── the shared axios client (real interceptors, fake adapter) ──
    const client = A.axiosClient;
    const sent = [];
    const script = [];
    client.defaults.adapter = async (config) => {
      sent.push(config);
      const r = script.shift() || { status: 200, data: { ok: true } };
      if (r.network) throw new axios.AxiosError('Network Error', 'ERR_NETWORK', config, {});
      const response = { data: r.data, status: r.status, statusText: '', headers: r.headers || {}, config, request: {} };
      if (r.status >= 200 && r.status < 300) return response;
      throw new axios.AxiosError(`Request failed with status code ${r.status}`, 'ERR_BAD_REQUEST', config, {}, response);
    };
    const settle = (p) => p.then((v) => ({ ok: v }), (e) => e);
    const reset = () => { sent.length = 0; script.length = 0; R.clearRateLimitCooldowns(); };
    const RL_BODY = {
      success: false, code: 'RATE_LIMITED', retryAfter: 30,
      message: "You're doing that a bit too quickly. Please wait 30 seconds and try again.",
    };

    await t('axios 429: server message kept, rateLimited / retryAfterMs from Retry-After, not retried', async () => {
      reset();
      script.push({ status: 429, data: RL_BODY, headers: new axios.AxiosHeaders({ 'Retry-After': '30', 'RateLimit-Remaining': '0' }) });
      const err = await settle(client.get('/pets'));
      assert.equal(sent.length, 1, 'no automatic retry');
      assert.equal(err.status, 429);
      assert.equal(err.rateLimited, true);
      assert.equal(err.retryAfterMs, 30000);
      assert.equal(err.message, RL_BODY.message);
      assert.deepEqual(err.data, RL_BODY);
      assert.equal(err.isNetworkError, false);
      assert.equal(err.background, false);
      assert.equal(A.isRateLimited(err), true);
      assert.equal(A.getRetryAfterMs(err), 30000);
      assert.equal(A.getErrorMessage(err), RL_BODY.message);
      assert.equal(H.errorMessage(err), RL_BODY.message);
    });

    await t('axios 429 without a server message or header: friendly default with the body / default wait', async () => {
      reset();
      script.push({ status: 429, data: '' });
      const err = await settle(client.post('/nutrition', { pet_id: 'p' }));
      assert.equal(err.retryAfterMs, 10000);
      assert.equal(err.message, "You're doing that a bit too quickly. Please wait 10 seconds and try again.");
      reset();
      script.push({ status: 429, data: { success: false, retryAfter: 4 }, headers: { 'retry-after': 'not-a-date' } });
      const err2 = await settle(client.get('/vets'));
      assert.equal(err2.retryAfterMs, 4000);
      assert.match(err2.message, /wait 4 seconds/);
      assert.match(H.errorMessage({ status: 429, message: '' }), /wait a few seconds/);
    });

    await t('cooldown: background requests of the same class are answered locally (no request), user requests are sent', async () => {
      reset();
      script.push({ status: 429, data: RL_BODY, headers: { 'retry-after': '20' } });
      await settle(client.get('/notifications'));
      assert.equal(sent.length, 1);
      const bg = await settle(client.get('/notifications', { background: true }));
      assert.equal(sent.length, 1, 'no request during the cooldown');
      assert.equal(bg.status, 429);
      assert.equal(bg.rateLimited, true);
      assert.equal(bg.background, true);
      assert.equal(bg.synthetic, true);
      assert.ok(bg.retryAfterMs > 0 && bg.retryAfterMs <= 20000, String(bg.retryAfterMs));
      assert.match(bg.message, /too quickly/);
      assert.equal(bg.isNetworkError, undefined, 'not mistaken for a network error');
      // another class is not held back
      const w = await settle(client.put('/notifications/read-state', { readIds: [] }, { background: true }));
      assert.deepEqual(w, { ok: w.ok });
      assert.equal(sent.length, 2, 'readState is its own class');
      // the user's own request always goes out
      const fg = await settle(client.get('/notifications'));
      assert.equal(sent.length, 3);
      assert.deepEqual(fg.ok.data, { ok: true });
      R.clearRateLimitCooldowns();
      await settle(client.get('/notifications', { background: true }));
      assert.equal(sent.length, 4, 'sent again once the cooldown is over');
    });

    await t('cooldown classes: a read 429 does not hold back background uploads / writes, an upload 429 does hold uploads', async () => {
      reset();
      script.push({ status: 429, data: RL_BODY, headers: { 'retry-after': '20' } });
      await settle(client.get('/pets'));
      await settle(client.post('/ocr/upload', new FormData(), { background: true }));
      await settle(client.post('/nutrition', {}, { background: true }));
      assert.equal(sent.length, 3);
      script.push({ status: 429, data: RL_BODY, headers: { 'retry-after': '20' } });
      const up = await settle(client.post('/ocr/upload', new FormData()));
      assert.equal(up.rateLimited, true);
      assert.equal(sent.length, 4);
      const bgUp = await settle(client.post('/ocr/upload', new FormData(), { background: true }));
      assert.equal(sent.length, 4, 'background upload held back');
      assert.equal(bgUp.rateLimited, true);
      // a background 429 that really came from the server is flagged background too
      reset();
      script.push({ status: 429, data: RL_BODY, headers: { 'retry-after': '3' } });
      const real = await settle(client.get('/notifications', { background: true }));
      assert.equal(real.background, true);
      assert.equal(real.synthetic, undefined);
    });

    await t('a 429 from the per-IP sign-up email check does not hold back the user\'s background reads', async () => {
      reset();
      script.push({ status: 429, data: RL_BODY, headers: { 'retry-after': '60' } });
      const e = await settle(client.get('/auth/email-available', { params: { email: 'zz-test@example.com' } }));
      assert.equal(e.rateLimited, true);
      assert.equal(R.cooldowns.remaining('read'), 0);
      await settle(client.get('/notifications', { background: true }));
      assert.equal(sent.length, 2, 'background read still sent');
    });

    await t('other statuses unchanged: 500 / 404 / 403 / network keep their messages, no rateLimited, no cooldown', async () => {
      reset();
      script.push(
        { status: 500, data: {} },
        { status: 404, data: {} },
        { status: 403, data: { message: 'Only vets can do that' } },
        { network: true },
      );
      const e500 = await settle(client.get('/a', { background: true }));
      const e404 = await settle(client.get('/b'));
      const e403 = await settle(client.get('/c'));
      const eNet = await settle(client.get('/d'));
      assert.equal(e500.message, 'The server ran into a problem. Please try again in a moment.');
      assert.equal(e404.message, 'The requested item could not be found.');
      assert.equal(e403.message, 'Only vets can do that');
      assert.equal(eNet.isNetworkError, true);
      assert.equal(eNet.message, A.NETWORK_ERROR_MESSAGE);
      for (const e of [e500, e404, e403, eNet]) {
        assert.equal(e.rateLimited, false);
        assert.equal(e.retryAfterMs, null);
      }
      assert.equal(R.cooldowns.remaining('read'), 0);
      await settle(client.get('/e', { background: true }));
      assert.equal(sent.length, 5, 'background requests still go out');
    });

    await t('401 path unchanged: one refresh, one resend; a 429 never triggers a refresh', async () => {
      reset();
      refresh.calls = 0;
      script.push({ status: 401, data: { message: 'expired' } }, { status: 200, data: { user: { role: 'vet' } } });
      const r = await settle(client.get('/auth/me'));
      assert.deepEqual(r.ok.data, { user: { role: 'vet' } });
      assert.equal(refresh.calls, 1);
      assert.equal(sent.length, 2);
      assert.equal(String(sent[1].headers.Authorization || sent[1].headers.get('Authorization')), 'Bearer tok-new');
      reset();
      script.push({ status: 429, data: RL_BODY, headers: { 'retry-after': '5' } });
      await settle(client.get('/auth/me'));
      assert.equal(refresh.calls, 1, 'no token refresh for a 429');
      assert.equal(sent.length, 1);
      delete client.defaults.headers.common.Authorization;
    });

    // ── query cache ──
    await t('queryCache: after a 429, non-forced fetches serve the cached data until retryAt; forced ones go out', async () => {
      Q.setQueryCacheScope('u1');
      const KEY = ['vets', ''];
      let calls = 0;
      let next = () => Promise.resolve(['v1']);
      const fetcher = () => { calls += 1; return next(); };
      await Q.ensureQuery(KEY, fetcher, { force: true });
      assert.equal(calls, 1);
      next = () => Promise.reject(Object.assign(new Error('slow'), { status: 429, rateLimited: true, retryAfterMs: 30000 }));
      await assert.rejects(Q.ensureQuery(KEY, fetcher, { force: true }), /slow/);
      assert.equal(calls, 2);
      const entry = Q.getQueryEntry(KEY);
      assert.ok(entry.retryAt > Date.now() + 25000 && entry.retryAt <= Date.now() + 30000, String(entry.retryAt - Date.now()));
      // focus / mount refetch of stale data: nothing sent, cached data served
      assert.deepEqual(await Q.ensureQuery(KEY, fetcher, { ttl: 0 }), ['v1']);
      assert.equal(calls, 2, 'no request before retryAt');
      // pull-to-refresh / Retry button: sent
      next = () => Promise.resolve(['v2']);
      assert.deepEqual(await Q.ensureQuery(KEY, fetcher, { force: true }), ['v2']);
      assert.equal(calls, 3);
      assert.equal(Q.getQueryEntry(KEY).retryAt, 0, 'cleared by a success');
      assert.deepEqual(await Q.ensureQuery(['vets', 'x'], () => Promise.resolve([]), { ttl: 0 }), []);
      // no cached data: the 429 is rethrown without a request
      const K2 = ['adoptions', {}];
      next = () => Promise.reject(Object.assign(new Error('slow'), { status: 429, retryAfterMs: 30000 }));
      await assert.rejects(Q.ensureQuery(K2, fetcher, { ttl: 0 }), /slow/);
      assert.equal(calls, 4);
      await assert.rejects(Q.ensureQuery(K2, fetcher, { ttl: 0 }), /slow/);
      assert.equal(calls, 4, 'still no request');
      // other errors: refetched as before
      const K3 = ['reports', {}];
      next = () => Promise.reject(Object.assign(new Error('down'), { status: 503 }));
      await assert.rejects(Q.ensureQuery(K3, fetcher, { ttl: 0 }), /down/);
      await assert.rejects(Q.ensureQuery(K3, fetcher, { ttl: 0 }), /down/);
      assert.equal(calls, 6);
      assert.equal(Q.getQueryEntry(K3).retryAt, 0);
      // retryDelayOf: how long a screen waits before its one deferred refetch
      assert.equal(Q.retryDelayOf(K3), 0);
      const d = Q.retryDelayOf(K2);
      assert.ok(d > 25000 && d <= 30000, String(d));
      assert.equal(Q.retryDelayOf(K2, Q.getQueryEntry(K2).retryAt + 1), 0);
      // an invalidation (the user's own change) keeps retryAt: the refetch it
      // triggers serves the cached data until then, never sends early
      next = () => Promise.resolve(['v3']);
      await Q.invalidateQueries(['adoptions']);
      await assert.rejects(Q.ensureQuery(K2, fetcher, { ttl: 0 }), /slow/);
      assert.equal(calls, 6, 'nothing sent before retryAt');
      await Q.clearQueryCache();
    });
  } finally {
    if (hadDev) global.__DEV__ = prevDev;
    else delete global.__DEV__;
  }
  return s;
};
