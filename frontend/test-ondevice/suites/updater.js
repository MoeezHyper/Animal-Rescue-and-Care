'use strict';
// In-app updater (src/services/appUpdateCore.js + appUpdate.js) and
// scripts/make-update-json.js:
//   - manifest validation, version comparison, throttle, snooze, free space,
//     download outcome table, certificate matching;
//   - the whole flow against a fake world (fetch, AsyncStorage, legacy
//     expo-file-system resumable downloads, the app-updater native module,
//     AppState): check -> download with progress -> SHA-256 -> ready ->
//     permission -> installer; resume after an app restart; restart when the
//     server ignores Range; checksum retry; signature / downgrade checks;
//     installer cancelled; clean-up after an update; disabled builds; 404 /
//     offline checks; one fetch for concurrent checks;
//   - make-update-json.js output passes validateManifest (CI and app agree).
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const Module = require('module');
const { FRONTEND, Suite } = require('../lib/util');

const babel = require(path.join(FRONTEND, 'node_modules/@babel/core'));
const cjsPlugin = path.join(FRONTEND, 'node_modules/@babel/plugin-transform-modules-commonjs');

const GH = 'https://github.com/MoeezHyper/Animal-Rescue-and-Care';
const MANIFEST_URL = `${GH}/releases/latest/download/update.json`;
const PKG = 'com.animalrescue.care';
const CERT = 'ab'.repeat(32);
const OTHER_CERT = 'cd'.repeat(32);
const SHA = 'e3'.repeat(32);
const SIZE = 1000;

const rawManifest = (over = {}) => ({
  schema: 1,
  packageName: PKG,
  versionCode: 1042,
  versionName: '1.0.42',
  tag: 'v1.0.42',
  commit: 'f'.repeat(40),
  publishedAt: '2026-12-16T09:12:00Z',
  minSdk: 24,
  minSupportedVersionCode: 0,
  apkName: 'animal-rescue-1.0.42.apk',
  apkUrl: `${GH}/releases/download/v1.0.42/animal-rescue-1.0.42.apk`,
  size: SIZE,
  sha256: SHA,
  md5: '0'.repeat(32),
  signingCertSha256: CERT,
  notes: 'Faster scans',
  notesUrl: `${GH}/releases/tag/v1.0.42`,
  ...over,
});

/** Compile an ES module source with stubbed requires (and optional injected globals). */
function compile(file, stubs, inject) {
  let { code } = babel.transformFileSync(file, { babelrc: false, configFile: false, plugins: [cjsPlugin] });
  if (inject) {
    const nl = code.indexOf('\n');
    code = `${code.slice(0, nl + 1)}const { ${Object.keys(inject).join(', ')} } = require('__inject');\n${code.slice(nl + 1)}`;
  }
  const m = new Module(file, module);
  m.filename = file;
  m.paths = Module._nodeModulePaths(path.dirname(file));
  m.require = (req) => {
    if (req === '__inject') return inject;
    if (Object.prototype.hasOwnProperty.call(stubs, req)) return stubs[req];
    throw new Error(`unexpected require ${req} from ${path.basename(file)}`);
  };
  m._compile(code, file);
  return m.exports;
}

const CORE_FILE = path.join(FRONTEND, 'src/services/appUpdateCore.js');
const SERVICE_FILE = path.join(FRONTEND, 'src/services/appUpdate.js');
const loadCore = () => compile(CORE_FILE, {});

const tick = (n = 8) => new Promise((r) => { let i = 0; const step = () => (++i >= n ? r() : setImmediate(step)); setImmediate(step); });

/** A deterministic world shared by "app restarts" (new service instances). */
function makeWorld(over = {}) {
  const w = {
    clock: 1_700_000_000_000,
    os: 'android',
    dev: false,
    available: true,
    manifestUrl: MANIFEST_URL,
    installed: { versionCode: 1001, versionName: '1.0.1' },
    canInstall: true,
    installedCerts: [CERT],
    free: 10 * 1024 * 1024 * 1024,
    store: new Map(),
    files: new Map(), // uri -> bytes
    fetches: [],
    manifest: rawManifest(),
    manifestStatus: 200,
    fetchError: null,
    fetchDelay: 0,
    // download server: (url, resumeFrom) -> { status, bytes } | { error } | { hang: bytes }
    serve: (url, from) => (from ? { status: 206, bytes: SIZE - from } : { status: 200, bytes: SIZE }),
    downloads: [],
    shaQueue: [],
    apkInfo: null,
    inspectThrows: false,
    installs: [],
    settingsOpened: 0,
    appStateFns: [],
    timers: [],
    pendingCancels: [],
    ...over,
  };
  return w;
}

function loadService(w, core) {
  const legacy = {
    cacheDirectory: 'file:///cache/',
    getInfoAsync: async (uri) => (w.files.has(uri) ? { exists: true, size: w.files.get(uri) } : { exists: false }),
    deleteAsync: async (uri) => {
      if (uri.endsWith('/')) [...w.files.keys()].filter((k) => k.startsWith(uri)).forEach((k) => w.files.delete(k));
      else w.files.delete(uri);
    },
    makeDirectoryAsync: async () => {},
    readDirectoryAsync: async (dir) => [...w.files.keys()].filter((k) => k.startsWith(dir) && !k.slice(dir.length).includes('/')).map((k) => k.slice(dir.length)),
    moveAsync: async ({ from, to }) => {
      if (!w.files.has(from)) throw new Error('no such file');
      w.files.set(to, w.files.get(from));
      w.files.delete(from);
    },
    createDownloadResumable: (url, fileUri, _opts, onProgress, resumeData) => {
      let cancelled = false;
      let resolveHang = null;
      const run = async () => {
        const from = resumeData ? Number(resumeData) : 0;
        w.downloads.push({ url, fileUri, resumeData });
        const r = w.serve(url, from);
        if (r.error) throw r.error;
        const base = from ? (w.files.get(fileUri) || 0) : 0;
        if (r.hang != null) {
          w.files.set(fileUri, base + r.hang);
          onProgress?.({ totalBytesWritten: from + r.hang, totalBytesExpectedToWrite: SIZE });
          return new Promise((res) => { resolveHang = () => res(null); if (cancelled) res(null); });
        }
        const half = Math.floor(r.bytes / 2);
        onProgress?.({ totalBytesWritten: from + half, totalBytesExpectedToWrite: from + r.bytes });
        w.files.set(fileUri, base + r.bytes);
        onProgress?.({ totalBytesWritten: from + r.bytes, totalBytesExpectedToWrite: from + r.bytes });
        return cancelled ? null : { uri: fileUri, status: r.status, headers: {} };
      };
      return {
        downloadAsync: run,
        resumeAsync: run,
        cancelAsync: async () => { cancelled = true; if (resolveHang) resolveHang(); },
      };
    },
  };
  const native = {
    isAvailable: () => w.available,
    getInstallState: () => ({
      sdkInt: 34,
      packageName: PKG,
      versionCode: w.installed.versionCode,
      versionName: w.installed.versionName,
      canRequestPackageInstalls: w.canInstall,
      signingCertSha256: w.installedCerts,
      installerPackageName: null,
    }),
    openInstallPermissionSettings: () => { w.settingsOpened += 1; },
    sha256File: async (uri) => {
      if (!w.files.has(uri)) throw Object.assign(new Error('no file'), { code: 'E_NO_FILE' });
      return w.shaQueue.length ? w.shaQueue.shift() : (w.manifest && w.manifest.sha256);
    },
    inspectApk: async (uri) => {
      if (w.inspectThrows || !w.files.has(uri)) throw Object.assign(new Error('bad apk'), { code: 'E_APK_INVALID' });
      return w.apkInfo || { packageName: PKG, versionCode: w.manifest.versionCode, versionName: w.manifest.versionName, signingCertSha256: [CERT] };
    },
    installApk: (uri) => { w.installs.push(uri); },
  };
  const stubs = {
    'react-native': {
      Platform: { OS: w.os },
      AppState: { currentState: 'active', addEventListener: (_t, fn) => { w.appStateFns.push(fn); return { remove() {} }; } },
    },
    '@react-native-async-storage/async-storage': {
      __esModule: true,
      default: {
        getItem: async (k) => (w.store.has(k) ? w.store.get(k) : null),
        setItem: async (k, v) => { w.store.set(k, v); },
        removeItem: async (k) => { w.store.delete(k); },
      },
    },
    'expo-file-system/legacy': legacy,
    'expo-file-system': { Paths: { get availableDiskSpace() { return w.free; } } },
    '../../modules/app-updater': native,
    './appUpdateCore': core,
  };
  const fakeFetch = async (url, opts) => {
    w.fetches.push({ url, opts });
    if (w.fetchDelay) await new Promise((r) => setTimeout(r, w.fetchDelay));
    if (w.fetchError) throw w.fetchError;
    const status = w.manifestStatus;
    return { status, ok: status >= 200 && status < 300, json: async () => JSON.parse(JSON.stringify(w.manifest)) };
  };
  const inject = {
    fetch: fakeFetch,
    Date: { now: () => w.clock },
    setTimeout: (fn, ms) => { const t = { fn, ms, done: false }; w.timers.push(t); return t; },
    clearTimeout: (t) => { if (t) t.done = true; },
    __DEV__: w.dev,
  };
  const prevEnv = process.env.EXPO_PUBLIC_UPDATE_MANIFEST_URL;
  if (w.manifestUrl == null) delete process.env.EXPO_PUBLIC_UPDATE_MANIFEST_URL;
  else process.env.EXPO_PUBLIC_UPDATE_MANIFEST_URL = w.manifestUrl;
  try {
    return compile(SERVICE_FILE, stubs, inject);
  } finally {
    if (prevEnv === undefined) delete process.env.EXPO_PUBLIC_UPDATE_MANIFEST_URL;
    else process.env.EXPO_PUBLIC_UPDATE_MANIFEST_URL = prevEnv;
  }
}

const appState = (w, next) => w.appStateFns.forEach((fn) => fn(next));
const filesIn = (w) => [...w.files.keys()].filter((k) => k.startsWith('file:///cache/updates/'));

function coreChecks(s, C) {
  const v = (over, opts = { packageName: PKG, manifestUrl: MANIFEST_URL }) => C.validateManifest(rawManifest(over), opts);
  s.check('validateManifest: valid sample', v({}).ok === true, JSON.stringify(v({})));
  const bads = {
    'wrong package': { packageName: 'com.other.app' },
    'latest in apkUrl': { apkUrl: `${GH}/releases/latest/download/animal-rescue-1.0.42.apk` },
    'tag mismatch in apkUrl': { apkUrl: `${GH}/releases/download/v1.0.41/animal-rescue-1.0.42.apk` },
    'other repo': { apkUrl: 'https://github.com/evil/repo/releases/download/v1.0.42/a.apk' },
    'http from another origin': { apkUrl: 'http://evil.example/a.apk' },
    'not an .apk': { apkUrl: `${GH}/releases/download/v1.0.42/a.zip` },
    'bad sha': { sha256: 'xyz' },
    'upper-case sha': { sha256: SHA.toUpperCase() },
    'size 0': { size: 0 },
    'size huge': { size: 2 * 1024 * 1024 * 1024 },
    'schema 2': { schema: 2 },
    'bad tag': { tag: 'latest' },
    'versionCode 0': { versionCode: 0 },
    'versionCode float': { versionCode: 10.5 },
    'empty versionName': { versionName: ' ' },
    'bad cert': { signingCertSha256: 'nope' },
    'negative minSupported': { minSupportedVersionCode: -1 },
  };
  for (const [label, over] of Object.entries(bads)) s.check(`validateManifest rejects: ${label}`, v(over).ok === false);
  s.check('validateManifest: rejects non-objects', [null, 'x', [], 5].every((x) => C.validateManifest(x, { packageName: PKG, manifestUrl: MANIFEST_URL }).ok === false));
  const local = 'http://10.0.2.2:8080/update.json';
  s.check('validateManifest: same-origin http accepted for a local test manifest',
    v({ apkUrl: 'http://10.0.2.2:8080/app-b.apk' }, { packageName: PKG, manifestUrl: local }).ok === true);
  s.check('validateManifest: other origin rejected for a local test manifest',
    v({ apkUrl: 'http://10.0.2.3:8080/app-b.apk' }, { packageName: PKG, manifestUrl: local }).ok === false);
  const long = v({ notes: 'x'.repeat(5000), notesUrl: 'http://evil.example' });
  s.check('validateManifest: long notes trimmed, non-github notesUrl dropped', long.ok && long.manifest.notes.length === 3998 && long.manifest.notesUrl === null);
  s.check('validateManifest: defaults for missing min fields',
    (() => { const r = rawManifest(); delete r.minSdk; delete r.minSupportedVersionCode; const o = C.validateManifest(r, { packageName: PKG, manifestUrl: MANIFEST_URL }); return o.ok && o.manifest.minSdk === 0 && o.manifest.minSupportedVersionCode === 0; })());

  const m = v({}).manifest;
  s.check('compareVersions: same -> none', C.compareVersions(1042, m, 34) === 'none');
  s.check('compareVersions: newer installed -> none', C.compareVersions(1050, m, 34) === 'none');
  s.check('compareVersions: older -> optional', C.compareVersions(1041, m, 34) === 'optional');
  s.check('compareVersions: below minSupported -> mandatory', C.compareVersions(1001, { ...m, minSupportedVersionCode: 1002 }, 34) === 'mandatory');
  s.check('compareVersions: at minSupported -> optional', C.compareVersions(1002, { ...m, minSupportedVersionCode: 1002 }, 34) === 'optional');
  s.check('compareVersions: sdk too old -> unsupportedSdk', C.compareVersions(1001, { ...m, minSdk: 35 }, 34) === 'unsupportedSdk');

  const H = C.CHECK_THROTTLE_MS;
  s.check('throttle is 6 h', H === 6 * 3600 * 1000);
  s.check('shouldCheck: foreground within 6 h -> no', C.shouldCheck({ now: 1e9 + H - 1, lastCheckAt: 1e9, reason: 'foreground' }) === false);
  s.check('shouldCheck: foreground after 6 h -> yes', C.shouldCheck({ now: 1e9 + H, lastCheckAt: 1e9, reason: 'foreground' }) === true);
  s.check('shouldCheck: manual / start always', C.shouldCheck({ now: 1e9, lastCheckAt: 1e9, reason: 'manual' }) && C.shouldCheck({ now: 1e9, lastCheckAt: 1e9, reason: 'start' }));
  const st = { snoozedVersionCode: 1042, snoozeUntil: 1e9 + C.SNOOZE_MS };
  s.check('snooze: hides that version', C.isSnoozed(st, m, 1e9) === true);
  s.check('snooze: expires after 24 h', C.isSnoozed(st, m, 1e9 + C.SNOOZE_MS) === false);
  s.check('snooze: newer version shows', C.isSnoozed(st, { ...m, versionCode: 1043 }, 1e9) === false);
  s.check('snooze: ignored when mandatory', C.isSnoozed(st, m, 1e9, true) === false);

  const rfb = C.requiredFreeBytes(100 * 1024 * 1024) - 100 * 1024 * 1024;
  s.check('requiredFreeBytes = size x 2.2 + 100 MB', rfb >= 220 * 1024 * 1024 && rfb <= 220 * 1024 * 1024 + 1, rfb);
  const cd = (status, resumed, fileSize) => C.classifyDownloadResult({ result: status == null ? null : { status }, resumed, fileSize, expectedSize: 1000 });
  const table = [
    [[null, false, 0], 'cancelled'], [[200, false, 1000], 'ok'], [[200, false, 400], 'resume'], [[200, false, 1200], 'restart'],
    [[404, false, 1000], 'httpError'], [[500, false, 10], 'httpError'], [[206, true, 1000], 'ok'], [[206, true, 900], 'resume'],
    [[200, true, 1000], 'restart'], [[416, true, 1000], 'restart'], [[404, true, 600], 'restart'], [[206, true, 1500], 'restart'],
  ];
  for (const [[st2, res, size], want] of table) {
    s.check(`classifyDownloadResult(${st2}, resumed=${res}, ${size}) = ${want}`, cd(st2, res, size) === want, cd(st2, res, size));
  }
  s.check('file names keyed by versionCode + sha', C.partFileName(m) === `app-1042-${SHA.slice(0, 12)}.apk.part` && C.apkFileName(m) === `app-1042-${SHA.slice(0, 12)}.apk`);
  s.check('versionCodeOfFile', C.versionCodeOfFile(C.apkFileName(m)) === 1042 && C.versionCodeOfFile(C.partFileName(m)) === 1042 && C.versionCodeOfFile('x.apk') === null);
  s.check('certMatches: overlap -> match', C.certMatches([OTHER_CERT, CERT], [CERT]) === 'match');
  s.check('certMatches: none -> mismatch', C.certMatches([CERT], [OTHER_CERT]) === 'mismatch');
  s.check('certMatches: null/empty -> unknown', C.certMatches([CERT], null) === 'unknown' && C.certMatches([CERT], []) === 'unknown');
  s.check('errorMessage: noSpace MB', /Free up about 5 MB/.test(C.errorMessage('noSpace', { neededBytes: 5 * 1024 * 1024 })));
  s.check('errorMessage: manual offline', C.errorMessage('offline', { manual: true }) === "Couldn't check for updates. Check your connection.");
}

async function flowChecks(s, C) {
  // ── 13: disabled builds never fetch ───────────────────────────────────────
  for (const [label, over] of [['__DEV__', { dev: true }], ['iOS', { os: 'ios' }], ['module unavailable', { available: false }]]) {
    const w = makeWorld(over);
    const A = loadService(w, C);
    const r = await A.checkForUpdate({ manual: true });
    await A.start();
    s.check(`disabled (${label}): no fetch, enabled=false`, w.fetches.length === 0 && r.status === 'disabled' && A.getState().enabled === false && A.isEnabled() === false);
  }
  {
    const w = makeWorld({ manifestUrl: null });
    const A = loadService(w, C);
    s.check('env unset: default GitHub manifest URL', A.MANIFEST_URL === MANIFEST_URL);
  }

  // ── 6: full flow ──────────────────────────────────────────────────────────
  {
    const w = makeWorld({ canInstall: false });
    const A = loadService(w, C);
    await A.start();
    s.check('start: first check scheduled ~5 s after start', w.timers.some((t) => t.ms === 5000) && w.fetches.length === 0);
    w.timers.find((t) => t.ms === 5000).fn();
    await tick(20);
    s.check('start check: one fetch with no-cache + cache-buster', w.fetches.length === 1 && /\?t=\d+$/.test(w.fetches[0].url) && w.fetches[0].opts.headers['Cache-Control'] === 'no-cache');
    let st = A.getState();
    s.check('available: phase + manifest + not mandatory', st.phase === 'available' && st.manifest.versionCode === 1042 && st.mandatory === false, JSON.stringify({ phase: st.phase }));
    const seen = [];
    const unsub = A.subscribe((x) => { if (x.progress) seen.push(x.progress.written); });
    const ok = await A.startDownload();
    unsub();
    st = A.getState();
    s.check('download: progress events, total = manifest size', seen.length >= 2 && seen.includes(SIZE) && seen.some((x) => x > 0 && x < SIZE), JSON.stringify(seen));
    s.check('download: verified -> ready with the .apk', ok === true && st.phase === 'ready' && st.apkUri === `file:///cache/updates/${C.apkFileName(st.manifest)}` && w.files.get(st.apkUri) === SIZE, st.phase);
    s.check('download: part file renamed (none left)', filesIn(w).length === 1);
    s.check('download: fresh download from the versioned URL', w.downloads.length === 1 && w.downloads[0].url === rawManifest().apkUrl && w.downloads[0].resumeData === undefined);
    await A.installUpdate();
    s.check('no install permission -> needsPermission, installer not opened', A.getState().phase === 'needsPermission' && w.installs.length === 0);
    A.openPermissionSettings();
    s.check('Open settings -> native settings page', w.settingsOpened === 1);
    appState(w, 'background');
    appState(w, 'active');
    await tick();
    s.check('back without allowing -> permissionDenied, still needsPermission', A.getState().phase === 'needsPermission' && A.getState().error?.kind === 'permissionDenied');
    A.openPermissionSettings();
    w.canInstall = true;
    appState(w, 'background');
    appState(w, 'active');
    await tick(20);
    st = A.getState();
    s.check('allowed + back -> installer opened with the .apk URI', w.installs.length === 1 && w.installs[0] === st.apkUri && st.phase === 'installing', st.phase);
    const saved = JSON.parse(w.store.get('appUpdate:v1'));
    s.check('pendingInstall persisted before the installer', saved.pendingInstall && saved.pendingInstall.versionCode === 1042);
    // ── 11: installer cancelled ─────────────────────────────────────────────
    appState(w, 'background');
    appState(w, 'active');
    await tick();
    st = A.getState();
    s.check('installer cancelled -> ready again, error installerCancelled', st.phase === 'ready' && st.error?.kind === 'installerCancelled');
    s.check('foreground while installer flow pending: no extra fetch', w.fetches.length === 1);

    // ── 12: the update was installed -> next start cleans up ────────────────
    await A.installUpdate();
    s.check('install again -> installer opened again', w.installs.length === 2);
    w.installed = { versionCode: 1042, versionName: '1.0.42' };
    const B = loadService(w, C);
    await B.start();
    st = B.getState();
    s.check('after update: files deleted', filesIn(w).length === 0);
    s.check('after update: "Updated to" once', st.updatedTo === '1.0.42');
    B.consumeUpdatedNotice();
    s.check('after update: notice consumed', B.getState().updatedTo === null);
    const saved2 = JSON.parse(w.store.get('appUpdate:v1'));
    s.check('after update: stored download/pending/manifest cleared', !saved2.download && !saved2.pendingInstall && !saved2.manifest);
    const r = await B.checkForUpdate({ manual: true });
    s.check('manifest == installed -> up to date', r.status === 'upToDate' && B.getState().phase === 'upToDate');
  }

  // ── 7: resume after an app restart ────────────────────────────────────────
  {
    const w = makeWorld({ serve: () => ({ hang: 400 }) });
    const A = loadService(w, C);
    await A.checkForUpdate({ manual: true });
    const p = A.startDownload();
    await tick();
    s.check('downloading phase while running', A.getState().phase === 'downloading');
    await A.cancelDownload();
    await p;
    let st = A.getState();
    s.check('cancel -> available, partial kept', st.phase === 'available' && st.partialBytes === 400, JSON.stringify({ phase: st.phase, part: st.partialBytes }));
    // "App restart": a new instance with the same storage + files.
    w.serve = (url, from) => (from ? { status: 206, bytes: SIZE - from } : { status: 200, bytes: SIZE });
    const B = loadService(w, C);
    await B.start();
    st = B.getState();
    s.check('restart: restored as available with the partial download', st.phase === 'available' && st.partialBytes === 400);
    await B.startDownload();
    const last = w.downloads[w.downloads.length - 1];
    s.check('restart: resumes with resumeData = bytes on disk', last.resumeData === '400' && B.getState().phase === 'ready', JSON.stringify(last));
  }

  // ── 8: server ignores Range (200 on resume) -> one fresh restart; again -> http ──
  {
    const w = makeWorld();
    w.files.set(`file:///cache/updates/${C.partFileName(rawManifest())}`, 300);
    w.store.set('appUpdate:v1', JSON.stringify({
      download: { versionCode: 1042, sha256: SHA, partUri: `file:///cache/updates/${C.partFileName(rawManifest())}`, apkUri: `file:///cache/updates/${C.apkFileName(rawManifest())}`, verified: false },
    }));
    w.serve = (url, from) => (from ? { status: 200, bytes: SIZE } : { status: 200, bytes: SIZE });
    const A = loadService(w, C);
    await A.checkForUpdate({ manual: true });
    s.check('partial from storage shown as resume point', A.getState().partialBytes === 300);
    await A.startDownload();
    s.check('200 on resume -> part deleted, fresh download, ready', w.downloads.length === 2 && w.downloads[0].resumeData === '300' && w.downloads[1].resumeData === undefined && A.getState().phase === 'ready', JSON.stringify(w.downloads));

    const w2 = makeWorld();
    w2.serve = (url, from) => (from ? { status: 200, bytes: SIZE } : { status: 200, bytes: 500 });
    const B = loadService(w2, C);
    await B.checkForUpdate({ manual: true });
    await B.startDownload();
    const st = B.getState();
    s.check('short download then Range ignored twice -> error http, phase available', st.phase === 'available' && st.error?.kind === 'http', JSON.stringify({ phase: st.phase, e: st.error }));
    const w3 = makeWorld({ serve: () => ({ status: 404, bytes: 9 }) });
    const D = loadService(w3, C);
    await D.checkForUpdate({ manual: true });
    await D.startDownload();
    s.check('404 download -> error http, no file left', D.getState().error?.kind === 'http' && filesIn(w3).length === 0);
    const w4 = makeWorld({ serve: () => ({ error: new Error('socket closed') }) });
    const E = loadService(w4, C);
    await E.checkForUpdate({ manual: true });
    await E.startDownload();
    s.check('network failure -> error download (retryable)', E.getState().error?.kind === 'download' && E.getState().error.retryable === true);

    // Complete part on disk (app closed while verifying): verified as is, no Range request past the end.
    const w5 = makeWorld();
    const part5 = `file:///cache/updates/${C.partFileName(rawManifest())}`;
    w5.files.set(part5, SIZE);
    w5.store.set('appUpdate:v1', JSON.stringify({
      download: { versionCode: 1042, sha256: SHA, partUri: part5, apkUri: `file:///cache/updates/${C.apkFileName(rawManifest())}`, verified: false },
    }));
    const F = loadService(w5, C);
    await F.checkForUpdate({ manual: true });
    await F.startDownload();
    s.check('complete part from an earlier run -> no download, verified, ready', w5.downloads.length === 0 && F.getState().phase === 'ready', JSON.stringify({ d: w5.downloads, phase: F.getState().phase }));
  }

  // ── 9: checksum mismatch -> one automatic retry, then error ──────────────
  {
    const w = makeWorld({ shaQueue: ['00'.repeat(32)] });
    const A = loadService(w, C);
    await A.checkForUpdate({ manual: true });
    await A.startDownload();
    s.check('one bad checksum -> automatic re-download -> ready', w.downloads.length === 2 && A.getState().phase === 'ready');
    const w2 = makeWorld({ shaQueue: ['00'.repeat(32), '11'.repeat(32)] });
    const B = loadService(w2, C);
    await B.checkForUpdate({ manual: true });
    await B.startDownload();
    const st = B.getState();
    s.check('two bad checksums -> error checksum, files deleted', st.error?.kind === 'checksum' && filesIn(w2).length === 0 && w2.downloads.length === 2 && st.phase === 'available');
  }

  // ── 5: not enough space -> no download started ───────────────────────────
  {
    const w = makeWorld({ free: 50 * 1024 * 1024 });
    const A = loadService(w, C);
    await A.checkForUpdate({ manual: true });
    await A.startDownload();
    const st = A.getState();
    s.check('noSpace: error with MB, nothing downloaded', st.error?.kind === 'noSpace' && /Free up about \d+ MB/.test(st.error.message) && w.downloads.length === 0);
  }

  // ── 10: pre-install checks ───────────────────────────────────────────────
  {
    const w = makeWorld();
    const A = loadService(w, C);
    await A.start();
    await A.checkForUpdate({ manual: true });
    await A.startDownload();
    w.apkInfo = { packageName: PKG, versionCode: 1042, versionName: '1.0.42', signingCertSha256: [OTHER_CERT] };
    await A.installUpdate();
    s.check('cert mismatch -> signatureMismatch, installer NOT opened', A.getState().error?.kind === 'signatureMismatch' && w.installs.length === 0 && A.getState().error.retryable === false);
    w.apkInfo = { packageName: PKG, versionCode: 1042, versionName: '1.0.42', signingCertSha256: null };
    A.dismissError();
    await A.installUpdate();
    s.check('unknown certs -> install proceeds', w.installs.length === 1 && A.getState().phase === 'installing');
    appState(w, 'background');
    appState(w, 'active');
    await tick();
    w.apkInfo = { packageName: PKG, versionCode: 1000, versionName: '1.0.0', signingCertSha256: [CERT] };
    await A.installUpdate();
    s.check('lower versionCode in the APK -> downgrade', A.getState().error?.kind === 'downgrade' && w.installs.length === 1);
    w.apkInfo = { packageName: 'com.other', versionCode: 1042, signingCertSha256: [CERT] };
    await A.installUpdate();
    s.check('other package -> apkInvalid, download dropped', A.getState().error?.kind === 'apkInvalid' && filesIn(w).length === 0 && A.getState().phase === 'available');
  }

  // ── 14: 404 manifest / offline ───────────────────────────────────────────
  {
    const w = makeWorld({ manifestStatus: 404 });
    const A = loadService(w, C);
    const r = await A.checkForUpdate({ reason: 'start' });
    s.check('404 manifest -> silently up to date', r.status === 'upToDate' && A.getState().error === null && A.getState().phase === 'upToDate');
    const w2 = makeWorld({ fetchError: new TypeError('Network request failed') });
    const B = loadService(w2, C);
    const r2 = await B.checkForUpdate({ reason: 'start' });
    s.check('network error on auto check -> silent', r2.status === 'error' && B.getState().error === null && B.getState().lastResult === null);
    const r3 = await B.checkForUpdate({ manual: true });
    s.check('network error on manual check -> offline message', r3.status === 'error' && r3.kind === 'offline' && r3.message === "Couldn't check for updates. Check your connection." && B.getState().lastResult === 'error');
    const w3 = makeWorld({ manifest: rawManifest({ packageName: 'com.evil' }) });
    const D = loadService(w3, C);
    const r4 = await D.checkForUpdate({ manual: true });
    s.check('invalid manifest -> manifestInvalid, nothing offered', r4.kind === 'manifestInvalid' && D.getState().manifest === null);
  }

  // ── throttle, snooze, mandatory ──────────────────────────────────────────
  {
    const w = makeWorld();
    const A = loadService(w, C);
    await A.start();
    await A.checkForUpdate({ reason: 'start' });
    const n = w.fetches.length;
    appState(w, 'background');
    appState(w, 'active');
    await tick();
    s.check('foreground within 6 h: no fetch', w.fetches.length === n);
    w.clock += 6 * 3600 * 1000;
    appState(w, 'background');
    appState(w, 'active');
    await tick(20);
    s.check('foreground after 6 h: fetch', w.fetches.length === n + 1);
    await A.snooze();
    s.check('Later: snoozed (banner hidden)', A.getState().snoozed === true);
    const B = loadService(w, C);
    await B.checkForUpdate({ reason: 'start' });
    s.check('snooze survives a restart for that version', B.getState().snoozed === true && B.getState().phase === 'available');
    const r = await B.checkForUpdate({ manual: true });
    s.check('manual check ignores the snooze', r.status === 'available' && B.getState().snoozed === false);
    w.manifest = rawManifest({ versionCode: 1043, versionName: '1.0.43', tag: 'v1.0.43', apkUrl: `${GH}/releases/download/v1.0.43/a.apk` });
    const D = loadService(w, C);
    await D.checkForUpdate({ reason: 'start' });
    s.check('newer version ignores the snooze', D.getState().snoozed === false && D.getState().manifest.versionCode === 1043);
    w.manifest = rawManifest({ minSupportedVersionCode: 1040 });
    const E = loadService(w, C);
    await E.checkForUpdate({ reason: 'start' });
    await E.snooze();
    s.check('mandatory: Later is ignored', E.getState().mandatory === true && E.getState().snoozed === false);
  }

  // ── 15: concurrency ──────────────────────────────────────────────────────
  {
    const w = makeWorld({ fetchDelay: 5 });
    const A = loadService(w, C);
    const [a, b] = await Promise.all([A.checkForUpdate({ manual: true }), A.checkForUpdate({ reason: 'start' })]);
    s.check('two checks at once -> one fetch', w.fetches.length === 1 && a === b);
    const [d1, d2] = await Promise.all([A.startDownload(), A.startDownload()]);
    s.check('two downloads at once -> one download', w.downloads.length === 1 && d1 === true && d2 === true);
  }

  // ── a newer release replaces an older finished download ──────────────────
  {
    const w = makeWorld();
    const A = loadService(w, C);
    await A.checkForUpdate({ manual: true });
    await A.startDownload();
    const oldApk = A.getState().apkUri;
    w.manifest = rawManifest({ versionCode: 1043, versionName: '1.0.43', tag: 'v1.0.43', sha256: 'aa'.repeat(32), apkUrl: `${GH}/releases/download/v1.0.43/a.apk` });
    await A.checkForUpdate({ manual: true });
    s.check('newer release: old APK deleted, new one offered', !w.files.has(oldApk) && A.getState().phase === 'available' && A.getState().manifest.versionCode === 1043);
  }
}

async function scriptChecks(s, C) {
  const tool = require(path.join(FRONTEND, 'scripts/make-update-json.js'));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'upd-'));
  try {
    const apk = path.join(dir, 'animal-rescue-1.0.42.apk');
    const bytes = crypto.randomBytes(300_000);
    fs.writeFileSync(apk, bytes);
    const out = path.join(dir, 'update.json');
    const certColons = CERT.toUpperCase().match(/../g).join(':');
    const { spawnSync } = require('child_process');
    const r = spawnSync(process.execPath, [path.join(FRONTEND, 'scripts/make-update-json.js'),
      '--apk', apk, '--version-name', '1.0.42', '--version-code', '1042', '--tag', 'v1.0.42', '--commit', 'f'.repeat(40),
      '--cert', certColons, '--url', `${GH}/releases/download/v1.0.42/animal-rescue-1.0.42.apk`,
      '--notes-url', `${GH}/releases/tag/v1.0.42`, '--notes', '- Faster scans\n- Fixes', '--min-supported', '0', '--out', out], { encoding: 'utf8' });
    s.check('make-update-json: exits 0', r.status === 0, r.stderr);
    const j = JSON.parse(fs.readFileSync(out, 'utf8'));
    s.check('make-update-json: size / sha256 / md5 right',
      j.size === bytes.length && j.sha256 === crypto.createHash('sha256').update(bytes).digest('hex') && j.md5 === crypto.createHash('md5').update(bytes).digest('hex'));
    s.check('make-update-json: cert normalised', j.signingCertSha256 === CERT);
    const v = C.validateManifest(j, { packageName: PKG, manifestUrl: MANIFEST_URL });
    s.check('make-update-json output passes validateManifest', v.ok === true, JSON.stringify(v));
    let threw = false;
    try { tool.normalizeCert('12:34'); } catch { threw = true; }
    s.check('make-update-json: rejects a short cert', threw);
    const bad = spawnSync(process.execPath, [path.join(FRONTEND, 'scripts/make-update-json.js'), '--apk', apk], { encoding: 'utf8' });
    s.check('make-update-json: missing args -> exit 1', bad.status === 1);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

module.exports = async function updaterSuite() {
  const s = new Suite('updater');
  const C = loadCore();
  coreChecks(s, C);
  await flowChecks(s, C);
  await scriptChecks(s, C);
  return s;
};
