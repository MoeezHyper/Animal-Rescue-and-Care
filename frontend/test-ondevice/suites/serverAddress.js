'use strict';
// Runtime "Server address" (src/services/serverAddress.js): input
// normalisation, the /health check, saving / resetting / persisting, the
// start-up mirror file, live listeners (axiosClient follows them), and that no
// other app file hard-codes a backend URL.
const fs = require('fs');
const path = require('path');
const Module = require('module');
const { FRONTEND, Suite } = require('../lib/util');

const babel = require(path.join(FRONTEND, 'node_modules/@babel/core'));
const cjsPlugin = path.join(FRONTEND, 'node_modules/@babel/plugin-transform-modules-commonjs');
const FILE = path.join(FRONTEND, 'src/services/serverAddress.js');

const tick = (n = 6) => new Promise((r) => { let i = 0; const step = () => (++i >= n ? r() : setImmediate(step)); setImmediate(step); });

function load(w) {
  const { code } = babel.transformFileSync(FILE, { babelrc: false, configFile: false, plugins: [cjsPlugin] });
  class FakeFile {
    constructor(dir, name) { this.key = `${dir}/${name}`; }
    get exists() { return w.files.has(this.key); }
    textSync() { return w.files.get(this.key); }
    write(t) { w.writes += 1; w.files.set(this.key, String(t)); }
    delete() { w.files.delete(this.key); }
  }
  const stubs = {
    'react-native': { Platform: { OS: w.os || 'android' } },
    '@react-native-async-storage/async-storage': {
      __esModule: true,
      default: {
        getItem: async (k) => { if (w.getDelay) await new Promise((r) => setTimeout(r, w.getDelay)); return w.store.has(k) ? w.store.get(k) : null; },
        setItem: async (k, v) => { if (w.failSet) throw new Error('disk full'); w.store.set(k, v); },
        removeItem: async (k) => { w.store.delete(k); },
      },
    },
    'expo-file-system': { File: FakeFile, Paths: { document: 'doc' } },
  };
  const prev = process.env.EXPO_PUBLIC_API_URL;
  if (w.buildUrl == null) delete process.env.EXPO_PUBLIC_API_URL;
  else process.env.EXPO_PUBLIC_API_URL = w.buildUrl;
  try {
    const m = new Module(FILE, module);
    m.filename = FILE;
    m.require = (req) => {
      if (Object.prototype.hasOwnProperty.call(stubs, req)) return stubs[req];
      throw new Error(`unexpected require ${req}`);
    };
    m._compile(code, FILE);
    return m.exports;
  } finally {
    if (prev === undefined) delete process.env.EXPO_PUBLIC_API_URL;
    else process.env.EXPO_PUBLIC_API_URL = prev;
  }
}

const world = (over = {}) => ({ store: new Map(), files: new Map(), writes: 0, buildUrl: 'http://192.168.1.10:5000/api', ...over });
const okHealth = async () => ({ ok: true, status: 200, json: async () => ({ status: 'OK', timestamp: 'x' }) });

module.exports = async function serverAddressSuite() {
  const s = new Suite('serverAddress');
  const S = load(world());

  const n = (x) => S.normalizeServerAddress(x);
  const cases = [
    ['192.168.1.5:5000', 'http://192.168.1.5:5000/api'],
    ['  http://192.168.1.5:5000/  ', 'http://192.168.1.5:5000/api'],
    ['http://192.168.1.5:5000/api/', 'http://192.168.1.5:5000/api'],
    ['HTTPS://Example.ORG', 'https://example.org/api'],
    ['https://abc.ngrok-free.app/api', 'https://abc.ngrok-free.app/api'],
    ['https://host.example/backend/api', 'https://host.example/backend/api'],
    ['localhost:5000', 'http://localhost:5000/api'],
    ['http://[::1]:5000', 'http://[::1]:5000/api'],
    ['10.0.2.2:05000', 'http://10.0.2.2:5000/api'],
  ];
  for (const [input, want] of cases) {
    const r = n(input);
    s.check(`normalize "${input.trim()}" -> ${want}`, r.ok && r.url === want, JSON.stringify(r));
  }
  for (const bad of ['', '   ', 'ftp://host', 'http://', 'http://host:99999', 'http://ho st', 'http://host/?q=1', 'http://user@host', 'http://-bad-.com', 'javascript:alert(1)']) {
    s.check(`normalize rejects "${bad}"`, n(bad).ok === false && typeof n(bad).message === 'string', JSON.stringify(n(bad)));
  }
  s.check('healthUrlFor strips /api', S.healthUrlFor('http://h:5000/api') === 'http://h:5000/health' && S.healthUrlFor('http://h/x/api/') === 'http://h/x/health');
  s.check('displayAddress', S.displayAddress('http://192.168.1.5:5000/api') === '192.168.1.5:5000/api');

  // checkServer
  const seen = [];
  const ok = await S.checkServer('http://h:5000/api', { fetchImpl: async (u, o) => { seen.push([u, o]); return okHealth(); } });
  s.check('checkServer: ok on /health JSON with status', ok.ok === true && seen[0][0] === 'http://h:5000/health' && seen[0][1].method === 'GET');
  const html = await S.checkServer('http://h/api', { fetchImpl: async () => ({ ok: true, status: 200, json: async () => { throw new Error('html'); } }) });
  s.check('checkServer: non-JSON -> notOurServer', html.ok === false && html.reason === 'notOurServer');
  const other = await S.checkServer('http://h/api', { fetchImpl: async () => ({ ok: true, status: 200, json: async () => ({ hello: 1 }) }) });
  s.check('checkServer: JSON without status -> notOurServer', other.reason === 'notOurServer');
  const e500 = await S.checkServer('http://h/api', { fetchImpl: async () => ({ ok: false, status: 503 }) });
  s.check('checkServer: HTTP error', e500.reason === 'http' && /503/.test(e500.message));
  const down = await S.checkServer('http://h/api', { fetchImpl: async () => { throw new TypeError('Network request failed'); } });
  s.check('checkServer: unreachable', down.reason === 'unreachable');
  const slow = await S.checkServer('http://h/api', {
    timeoutMs: 20,
    fetchImpl: (u, o) => new Promise((_, rej) => o.signal.addEventListener('abort', () => rej(new Error('aborted')))),
  });
  s.check('checkServer: timeout', slow.reason === 'timeout');

  // Defaults, set, reset, persist, listeners
  {
    const w = world();
    const A = load(w);
    await A.loadServerAddress();
    s.check('no saved address -> build default', A.getApiBaseUrl() === 'http://192.168.1.10:5000/api' && A.getServerAddressOverride() === null && A.isServerAddressLoaded());
    const urls = [];
    const unsub = A.subscribeServerAddress((u) => urls.push(u));
    const bad = await A.setServerAddress('10.0.0.9:5000', { fetchImpl: async () => { throw new Error('down'); } });
    s.check('failed check -> nothing saved', bad.ok === false && bad.reason === 'unreachable' && !w.store.size && A.getApiBaseUrl() === 'http://192.168.1.10:5000/api' && urls.length === 0);
    const good = await A.setServerAddress('10.0.0.9:5000', { fetchImpl: okHealth });
    s.check('good address -> saved, applied, listeners told', good.ok && good.url === 'http://10.0.0.9:5000/api' && w.store.get('settings:serverAddress') === 'http://10.0.0.9:5000/api'
      && A.getApiBaseUrl() === 'http://10.0.0.9:5000/api' && urls[0] === 'http://10.0.0.9:5000/api');
    s.check('mirror file written', w.files.get('doc/server-address.txt') === 'http://10.0.0.9:5000/api');
    const forced = await A.setServerAddress('10.0.0.8:5000', { check: false });
    s.check('save without check', forced.ok && A.getApiBaseUrl() === 'http://10.0.0.8:5000/api');

    // App restart: the mirror is read synchronously at load.
    const B = load(w);
    s.check('restart: saved address in use before AsyncStorage answers (mirror)', B.getApiBaseUrl() === 'http://10.0.0.8:5000/api');
    await B.loadServerAddress();
    s.check('restart: still the saved address after load', B.getApiBaseUrl() === 'http://10.0.0.8:5000/api');

    await A.resetServerAddress();
    s.check('reset -> build default, storage + mirror cleared, listener told', A.getApiBaseUrl() === 'http://192.168.1.10:5000/api'
      && !w.store.has('settings:serverAddress') && !w.files.has('doc/server-address.txt') && urls[urls.length - 1] === 'http://192.168.1.10:5000/api');
    const same = await A.setServerAddress('http://192.168.1.10:5000', { fetchImpl: okHealth });
    s.check('setting the default address = no override', same.ok && A.getServerAddressOverride() === null && !w.store.has('settings:serverAddress'));
    unsub();
    w.failSet = true;
    const nosave = await A.setServerAddress('10.0.0.7:5000', { check: false });
    s.check('storage failure -> error, old address kept', nosave.ok === false && nosave.reason === 'storage' && A.getApiBaseUrl() === 'http://192.168.1.10:5000/api');
  }
  {
    // AsyncStorage is the source of truth: a stale mirror is corrected.
    const w = world();
    w.files.set('doc/server-address.txt', 'http://1.1.1.1:5000/api');
    w.store.set('settings:serverAddress', 'http://2.2.2.2:5000/api');
    const A = load(w);
    s.check('stale mirror used first', A.getApiBaseUrl() === 'http://1.1.1.1:5000/api');
    const urls = [];
    A.subscribeServerAddress((u) => urls.push(u));
    await A.whenServerAddressLoaded();
    s.check('AsyncStorage wins and fixes the mirror', A.getApiBaseUrl() === 'http://2.2.2.2:5000/api' && w.files.get('doc/server-address.txt') === 'http://2.2.2.2:5000/api' && urls[0] === 'http://2.2.2.2:5000/api');
  }
  {
    // A choice made while the stored value is still loading is not overwritten.
    const w = world({ getDelay: 30 });
    w.store.set('settings:serverAddress', 'http://3.3.3.3:5000/api');
    const A = load(w);
    await A.setServerAddress('4.4.4.4:5000', { check: false });
    await A.loadServerAddress();
    await tick();
    s.check('late load never overwrites a newer choice', A.getApiBaseUrl() === 'http://4.4.4.4:5000/api');
    const t0 = Date.now();
    const w2 = world({ getDelay: 500 });
    const B = load(w2);
    await B.whenServerAddressLoaded(30);
    s.check('whenServerAddressLoaded gives up after its timeout', Date.now() - t0 < 400);
  }
  {
    const A = load(world({ buildUrl: null }));
    s.check('no EXPO_PUBLIC_API_URL -> emulator alias default', A.DEFAULT_API_URL === 'http://10.0.2.2:5000/api' && A.BUILD_API_URL === '');
    const I = load(world({ buildUrl: null, os: 'ios' }));
    s.check('iOS default -> localhost', I.DEFAULT_API_URL === 'http://localhost:5000/api');
    const W = load(world({ os: 'web' }));
    await W.setServerAddress('5.5.5.5:5000', { check: false });
    s.check('web: no mirror file, still works', W.getApiBaseUrl() === 'http://5.5.5.5:5000/api');
  }

  // No other app file builds a backend URL on its own.
  const offenders = [];
  const walk = (dir) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) { if (e.name !== '__fixtures__') walk(p); continue; }
      if (!/\.(js|jsx|ts|tsx)$/.test(e.name)) continue;
      const rel = path.relative(FRONTEND, p).replace(/\\/g, '/');
      if (rel === 'src/services/serverAddress.js') continue;
      const text = fs.readFileSync(p, 'utf8');
      if (/process\.env\.EXPO_PUBLIC_API_URL|https?:\/\/(?:10\.0\.2\.2|localhost|127\.0\.0\.1)[:/]/.test(text)) offenders.push(rel);
    }
  };
  walk(path.join(FRONTEND, 'src'));
  s.check('no hard-coded backend base URL outside serverAddress.js', offenders.length === 0, offenders.join(', '));
  const axiosSrc = fs.readFileSync(path.join(FRONTEND, 'src/api/axiosClient.js'), 'utf8');
  s.check('axiosClient follows the setting', /subscribeServerAddress\(/.test(axiosSrc) && /config\.baseURL = getApiBaseUrl\(\)/.test(axiosSrc));
  const apiSrc = fs.readFileSync(path.join(FRONTEND, 'src/api/index.js'), 'utf8');
  s.check('AI uploads (fetch) use the live base URL', /fetch\(`\$\{getApiBaseUrl\(\)\}\$\{path\}`/.test(apiSrc) && !/\$\{API_BASE_URL\}/.test(apiSrc));
  return s;
};
