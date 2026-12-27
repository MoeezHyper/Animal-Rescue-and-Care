'use strict';
// (8) runDeviceFirst orchestration (src/api/index.js) and describeAiError
// parity (src/screens/ai/aiHelpers.js): unsupported -> server,
// device ok -> one upload with device_result / device_ocr, fallbacks, user
// errors shaped exactly like the backend's forwarded Flask errors, OCR user
// errors recorded by the backend, INVALID_DEVICE_RESULT retry, offline save,
// and the `background` mode (result returned at once, upload queued).
//
// The real source files are transpiled with the app's own Babel (already in
// node_modules); axiosClient / useOnDeviceAi / react-native / expo-image-picker
// are stubbed through Module hooks that are removed again when the suite ends.
const path = require('path');
const Module = require('module');
const assert = require('assert/strict');
const { FRONTEND, Suite } = require('../lib/util');

const BREED = {
  breed: 'Shiba', confidence: 0.68, species: 'Dog', top_breeds: [], top_predictions: [],
  is_mixed: false, mixed_breeds: [], mixed_label: null,
};
const httpErr = (status, data) => Object.assign(new Error((data && data.message) || `HTTP ${status}`), {
  status, code: data && data.error, response: { status, data },
});
const settle = (p) => p.then(() => null, (e) => e);

function loadSources(state) {
  const babel = require(path.join(FRONTEND, 'node_modules/@babel/core'));
  const cjsPlugin = path.join(FRONTEND, 'node_modules/@babel/plugin-transform-modules-commonjs');
  const axiosStub = {
    __esModule: true,
    default: { defaults: { headers: { common: {} } }, get() {}, post: (...a) => (state.post ? state.post(...a) : undefined) },
    API_BASE_URL: 'http://x',
    getApiBaseUrl: () => 'http://x',
    NETWORK_ERROR_MESSAGE: 'NET',
    TIMEOUT_ERROR_MESSAGE: 'TIMEOUT',
    refreshAccessToken: async () => (state.refresh ? state.refresh() : null),
    notifyNetworkSuccess: () => {},
    isNetworkError: (e) => /network/i.test(String(e && e.message)),
  };
  const stubs = {
    './axiosClient': axiosStub,
    '../../api/axiosClient': axiosStub,
    '../hooks/useOnDeviceAi': {
      loadOnDevice: () => state.ondevice,
      shouldRunOnDevice: async () => state.supported,
    },
    'react-native': {
      Alert: { alert: (...a) => state.alerts.push(a) },
      Linking: {},
      Platform: { get OS() { return state.os; }, isPad: false },
      StatusBar: {
        pushStackEntry: (props) => { state.bars.push(props); return props; },
        popStackEntry: (entry) => { state.bars = state.bars.filter((x) => x !== entry); },
      },
    },
    'expo-image-picker': {
      requestCameraPermissionsAsync: async () => ({ granted: state.cameraAllowed, canAskAgain: true }),
      requestMediaLibraryPermissionsAsync: async () => { state.asked += 1; return { granted: false }; },
      launchCameraAsync: async () => { state.cameraOpened += 1; return { canceled: false, assets: [{ uri: 'cam' }] }; },
      launchImageLibraryAsync: (options) => state.gallery(options),
    },
    // aiHelpers' import of the hooks module (which also imports @react-navigation/native, an
    // ESM package Node can't load without Metro). Only keepModelsWhile is used there.
    '../../hooks/useOnDeviceAi': {
      keepModelsWhile: async (task) => task(),
    },
  };
  const origResolve = Module._resolveFilename;
  const origLoad = Module._load;
  const hadDev = Object.prototype.hasOwnProperty.call(global, '__DEV__');
  const prevDev = global.__DEV__;
  Module._resolveFilename = function resolve(req, ...rest) {
    if (Object.prototype.hasOwnProperty.call(stubs, req)) return `stub:${req}`;
    return origResolve.call(this, req, ...rest);
  };
  Module._load = function load(req, ...rest) {
    if (Object.prototype.hasOwnProperty.call(stubs, req)) return stubs[req];
    return origLoad.call(this, req, ...rest);
  };
  global.__DEV__ = false;
  const restore = () => {
    Module._resolveFilename = origResolve;
    Module._load = origLoad;
    if (hadDev) global.__DEV__ = prevDev;
    else delete global.__DEV__;
  };
  try {
    const compile = (file) => {
      const { code } = babel.transformFileSync(file, {
        babelrc: false, configFile: false, plugins: [cjsPlugin],
      });
      const m = new Module(file, module);
      m.filename = file;
      m.paths = Module._nodeModulePaths(path.dirname(file));
      m._compile(code, file);
      return m.exports;
    };
    // The real 429 helpers (pure), shared by api/index.js and aiHelpers.js.
    const rateLimit = compile(path.join(FRONTEND, 'src/utils/rateLimit.js'));
    stubs['../utils/rateLimit'] = rateLimit;
    stubs['../../utils/rateLimit'] = rateLimit;
    stubs['../../utils/openGallery'] = compile(path.join(FRONTEND, 'src/utils/openGallery.js'));
    const api = compile(path.join(FRONTEND, 'src/api/index.js'));
    const helpers = compile(path.join(FRONTEND, 'src/screens/ai/aiHelpers.js'));
    return { api, helpers, rateLimit, restore };
  } catch (e) {
    restore();
    throw e;
  }
}

module.exports = async function deviceFirstSuite() {
  const s = new Suite('deviceFirst');
  const state = {
    supported: true, ondevice: {}, os: 'ios', alerts: [], bars: [], asked: 0, cameraAllowed: false, cameraOpened: 0,
  };
  const { api, helpers, rateLimit, restore } = loadSources(state);

  const t = async (name, fn) => {
    try {
      await fn();
      s.check(name, true);
    } catch (e) {
      s.check(name, false, e && e.message);
    }
  };
  const mk = (over = {}) => {
    const calls = [];
    const stages = [];
    return {
      calls,
      stages,
      opts: {
        runOnDevice: async (od) => od.run(),
        buildForm: () => { const fd = new FormData(); fd.append('image', 'IMG'); return fd; },
        upload: async (fd) => { calls.push(Object.fromEntries(fd.entries())); return { data: { ok: true, n: calls.length } }; },
        onStage: (st) => stages.push(st),
        ...over,
      },
    };
  };

  try {
    await t('unsupported -> plain server upload, no device call', async () => {
      state.supported = false;
      let ran = false;
      state.ondevice = { run: async () => { ran = true; } };
      const c = mk();
      const r = await api.runDeviceFirst(c.opts);
      state.supported = true;
      assert.equal(r.engine, 'server');
      assert.equal(ran, false);
      assert.deepEqual(c.calls, [{ image: 'IMG' }]);
      assert.deepEqual(c.stages, ['server']);
    });
    await t('device ok -> one upload with device_result JSON', async () => {
      state.ondevice = { run: async () => ({ ok: true, result: BREED, engine: 'device', timings: { total: 5 } }) };
      const c = mk();
      const r = await api.runDeviceFirst(c.opts);
      assert.equal(r.engine, 'device');
      assert.equal(c.calls.length, 1);
      assert.deepEqual(JSON.parse(c.calls[0].device_result), BREED);
      assert.deepEqual(r.deviceResult, BREED);
      assert.deepEqual(c.stages, ['device', 'save']);
    });
    await t('device ok, field device_ocr for OCR', async () => {
      state.ondevice = { run: async () => ({ ok: true, result: { text: 'x' } }) };
      const c = mk({ field: 'device_ocr' });
      await api.runDeviceFirst(c.opts);
      assert.ok(c.calls[0].device_ocr);
    });
    await t('device fallback -> server upload without device_result', async () => {
      state.ondevice = { run: async () => ({ ok: false, code: 'E_MODEL', message: 'x', userError: false, fallback: true }) };
      const c = mk();
      const r = await api.runDeviceFirst(c.opts);
      assert.equal(r.engine, 'server');
      assert.deepEqual(c.calls, [{ image: 'IMG' }]);
      assert.deepEqual(c.stages, ['device', 'server']);
    });
    await t('device throws / native module missing -> server', async () => {
      state.ondevice = { run: async () => { throw Object.assign(new Error('boom'), { code: 'E_MODEL' }); } };
      assert.equal((await api.runDeviceFirst(mk().opts)).engine, 'server');
      state.ondevice = null;
      assert.equal((await api.runDeviceFirst(mk().opts)).engine, 'server');
    });
    await t('AI user error -> thrown like the server 422, no upload', async () => {
      const message = 'The uploaded audio sounds like a dog, not a cat. Please upload the correct audio for this section.';
      state.ondevice = {
        run: async () => ({ ok: false, code: 'audio_mismatch', message, userError: true, fallback: false, detected_species: 'dog', expected_species: 'cat' }),
      };
      const c = mk();
      const err = await settle(api.runDeviceFirst(c.opts));
      assert.ok(err);
      assert.equal(c.calls.length, 0);
      assert.equal(err.response.status, 422);
      assert.equal(err.response.data.error, 'audio_mismatch');
      const server = httpErr(422, {
        success: false, error: 'audio_mismatch', code: 'AUDIO_MISMATCH', message: err.message,
        detected_species: 'dog', expected_species: 'cat', classifier_confidence: 0.9, details: null,
      });
      assert.deepEqual(helpers.describeAiError(err, 'cat'), helpers.describeAiError(server, 'cat'));
    });
    await t('AI user errors with Flask CODE / lowercase key map to the same UI', async () => {
      for (const code of ['IMAGE_MISMATCH', 'image_mismatch', 'SPECIES_MISMATCH', 'no_detection', 'LOW_CONFIDENCE']) {
        const message = `msg ${code}`;
        state.ondevice = { run: async () => ({ ok: false, code, message, userError: true, fallback: false }) };
        const err = await settle(api.runDeviceFirst(mk().opts));
        const key = code.toLowerCase();
        const server = httpErr(422, { success: false, error: key, code: key.toUpperCase(), message });
        const a = helpers.describeAiError(err, 'Dog');
        assert.deepEqual(a, helpers.describeAiError(server, 'Dog'), code);
        assert.equal(a.inline, true, code);
      }
    });
    await t('native decode error -> invalid_input 400 (same as server)', async () => {
      state.ondevice = {
        run: async () => ({ ok: false, code: 'E_IMAGE_DECODE', message: 'Invalid or unsupported image file. Please upload a JPEG, PNG or WEBP photo.', userError: true }),
      };
      const err = await settle(api.runDeviceFirst(mk().opts));
      assert.equal(err.response.status, 400);
      assert.equal(err.response.data.error, 'invalid_input');
      const server = httpErr(400, { success: false, error: 'invalid_input', code: 'INVALID_INPUT', message: err.message });
      assert.deepEqual(helpers.describeAiError(err, 'cat'), helpers.describeAiError(server, 'cat'));
    });
    await t('OCR user errors are sent to the backend (no_text / password PDF)', async () => {
      const pairs = [['no_text', 'no_text'], ['NO_TEXT', 'no_text'], ['E_PDF_PASSWORD', 'invalid_input'], ['E_PDF_CORRUPT', 'invalid_input'], ['invalid_input', 'invalid_input']];
      for (const [code, key] of pairs) {
        state.ondevice = { run: async () => ({ ok: false, code, message: 'm', userError: true }) };
        const c = mk({ field: 'device_ocr', sendUserErrors: true });
        const r = await api.runDeviceFirst(c.opts);
        assert.equal(r.engine, 'device', code);
        assert.equal(r.deviceResult, null, code);
        assert.deepEqual(JSON.parse(c.calls[0].device_ocr), { error: key, code: key.toUpperCase(), message: 'm' });
      }
    });
    await t('OCR user error the backend cannot record -> server path', async () => {
      state.ondevice = { run: async () => ({ ok: false, code: 'weird', message: 'm', userError: true }) };
      const c = mk({ field: 'device_ocr', sendUserErrors: true });
      const r = await api.runDeviceFirst(c.opts);
      assert.equal(r.engine, 'server');
      assert.equal(c.calls[0].device_ocr, undefined);
    });
    await t('backend rejects device result (INVALID_DEVICE_RESULT) -> retried via server', async () => {
      state.ondevice = { run: async () => ({ ok: true, result: BREED }) };
      const calls = [];
      const c = mk({
        upload: async (fd) => {
          const e = Object.fromEntries(fd.entries());
          calls.push(e);
          if (e.device_result) throw httpErr(400, { error: 'invalid_device_result', code: 'INVALID_DEVICE_RESULT', message: 'bad' });
          return { data: { server: true } };
        },
      });
      const r = await api.runDeviceFirst(c.opts);
      assert.equal(r.engine, 'server');
      assert.deepEqual(r.response.data, { server: true });
      assert.equal(calls.length, 2);
      assert.equal(calls[1].device_result, undefined);
    });
    await t('offline save with keepUnsaved -> device result returned, saveError set', async () => {
      state.ondevice = { run: async () => ({ ok: true, result: BREED }) };
      const netErr = Object.assign(new Error('NET'), { isNetworkError: true });
      const r = await api.runDeviceFirst(mk({ keepUnsaved: true, upload: async () => { throw netErr; } }).opts);
      assert.equal(r.response, null);
      assert.equal(r.saveError, netErr);
      assert.deepEqual(r.deviceResult, BREED);
      const r5 = await api.runDeviceFirst(mk({ keepUnsaved: true, upload: async () => { throw httpErr(503, { message: 'down' }); } }).opts);
      assert.equal(r5.response, null);
    });
    await t('offline save without keepUnsaved (OCR) -> error thrown', async () => {
      state.ondevice = { run: async () => ({ ok: true, result: { text: 'x' } }) };
      const c = mk({ field: 'device_ocr', upload: async () => { throw new Error('Network Error'); } });
      await assert.rejects(api.runDeviceFirst(c.opts), /Network Error/);
    });
    await t('4xx from backend (413) is thrown, not hidden', async () => {
      state.ondevice = { run: async () => ({ ok: true, result: BREED }) };
      const c = mk({ keepUnsaved: true, upload: async () => { throw httpErr(413, { message: 'File too large' }); } });
      await assert.rejects(api.runDeviceFirst(c.opts), /File too large/);
    });
    await t('429 on the save with keepUnsaved -> the finished device result is kept (saveError is the 429)', async () => {
      state.ondevice = { run: async () => ({ ok: true, result: BREED }) };
      const rl = Object.assign(httpErr(429, { message: 'Too many AI scans' }), { rateLimited: true, retryAfterMs: 30000 });
      const r = await api.runDeviceFirst(mk({ keepUnsaved: true, upload: async () => { throw rl; } }).opts);
      assert.equal(r.response, null);
      assert.equal(r.engine, 'device');
      assert.deepEqual(r.deviceResult, BREED);
      assert.equal(r.saveError, rl);
      // a synthetic (cooldown) 429 has no response: kept too
      const syn = Object.assign(new Error('slow down'), { status: 429, rateLimited: true, retryAfterMs: 5000 });
      const r2 = await api.runDeviceFirst(mk({ keepUnsaved: true, upload: async () => { throw syn; } }).opts);
      assert.equal(r2.saveError, syn);
      // without keepUnsaved (OCR) it is still thrown, with the server's message
      const c = mk({ field: 'device_ocr', upload: async () => { throw rl; } });
      state.ondevice = { run: async () => ({ ok: true, result: { text: 'x' } }) };
      await assert.rejects(api.runDeviceFirst(c.opts), /Too many AI scans/);
    });
    await t('429 with a background saver -> the save is queued (the queue waits out Retry-After), nothing uploaded now', async () => {
      state.ondevice = { run: async () => ({ ok: true, result: BREED }) };
      const queued = [];
      const c = mk({
        keepUnsaved: true,
        upload: async () => { throw httpErr(429, { message: 'Too many AI scans' }); },
        background: { enqueue: (payload) => { queued.push(payload); return { id: 'q1', status: 'pending', promise: new Promise(() => {}) }; } },
      });
      const r = await api.runDeviceFirst(c.opts);
      assert.equal(r.save.id, 'q1');
      assert.deepEqual(queued, [BREED]);
      assert.deepEqual(c.calls, []);
    });
    await t('real device user error shape (status + Flask body) -> same UI as server', async () => {
      const body = {
        code: 'IMAGE_MISMATCH', details: null, detected_species: 'dog', detection_confidence: 0.91, error: 'image_mismatch',
        expected_species: 'cat', message: "This looks like a dog image. Please upload a photo of your cat's eye in the cat section.",
      };
      state.ondevice = { run: async () => ({ ok: false, code: 'IMAGE_MISMATCH', message: body.message, userError: true, fallback: false, status: 422, body }) };
      const err = await settle(api.runDeviceFirst(mk().opts));
      // What the backend forwards for the same Flask 422 (aiController.extractFlaskError):
      const server = httpErr(422, { success: false, ...body, error: 'image_mismatch', code: 'IMAGE_MISMATCH', message: body.message });
      assert.deepEqual(err.response, server.response);
      assert.equal(err.status, 422);
      assert.deepEqual(helpers.describeAiError(err, 'Cat eye'), helpers.describeAiError(server, 'Cat eye'));
    });
    await t('real device OCR user error (body.error) -> device_ocr payload', async () => {
      const body = { code: 'INVALID_INPUT', details: null, error: 'invalid_input', message: 'This PDF is password protected. Please upload an unlocked copy.' };
      state.ondevice = { run: async () => ({ ok: false, code: 'INVALID_INPUT', message: body.message, userError: true, fallback: false, status: 400, body }) };
      const c = mk({ field: 'device_ocr', sendUserErrors: true });
      await api.runDeviceFirst(c.opts);
      assert.deepEqual(JSON.parse(c.calls[0].device_ocr), { error: 'invalid_input', code: 'INVALID_INPUT', message: body.message });
    });
    // ── background mode (services/scanSync) ──────────────────────────────
    const bg = (over = {}) => {
      const queued = [];
      return {
        queued,
        background: {
          enqueue: (payload) => {
            if (over.throws) throw new Error('nobody is signed in');
            queued.push(payload);
            return { id: `id-${queued.length}`, status: 'pending', promise: Promise.resolve({ status: 'saved' }) };
          },
        },
      };
    };
    await t('background: device ok -> result returned at once, save queued, nothing uploaded', async () => {
      state.ondevice = { run: async () => ({ ok: true, result: BREED }) };
      const b = bg();
      const c = mk({ keepUnsaved: true, background: b.background });
      const r = await api.runDeviceFirst(c.opts);
      assert.equal(r.response, null);
      assert.equal(r.engine, 'device');
      assert.deepEqual(r.deviceResult, BREED);
      assert.equal(r.deviceError, null);
      assert.equal(r.save.id, 'id-1');
      assert.equal(r.save.status, 'pending');
      assert.deepEqual(b.queued, [BREED]);
      assert.equal(c.calls.length, 0);
      assert.deepEqual(c.stages, ['device']);
    });
    await t('background: unsupported -> synchronous server upload, nothing queued', async () => {
      state.supported = false;
      const b = bg();
      const c = mk({ background: b.background });
      const r = await api.runDeviceFirst(c.opts);
      state.supported = true;
      assert.equal(r.engine, 'server');
      assert.equal(r.save, undefined);
      assert.deepEqual(c.calls, [{ image: 'IMG' }]);
      assert.equal(b.queued.length, 0);
    });
    await t('background: device fallback -> synchronous server upload, nothing queued', async () => {
      state.ondevice = { run: async () => ({ ok: false, code: 'E_MODEL', message: 'x', fallback: true }) };
      const b = bg();
      const c = mk({ background: b.background });
      const r = await api.runDeviceFirst(c.opts);
      assert.equal(r.engine, 'server');
      assert.equal(b.queued.length, 0);
      assert.equal(c.calls.length, 1);
    });
    await t('background: AI user error -> thrown as before, nothing queued', async () => {
      state.ondevice = { run: async () => ({ ok: false, code: 'image_mismatch', message: 'm', userError: true }) };
      const b = bg();
      const c = mk({ background: b.background });
      const err = await settle(api.runDeviceFirst(c.opts));
      assert.equal(err.response.status, 422);
      assert.equal(b.queued.length, 0);
      assert.equal(c.calls.length, 0);
    });
    await t('background: OCR no_text is queued (the backend records it as a failed record)', async () => {
      state.ondevice = { run: async () => ({ ok: false, code: 'no_text', message: 'No text found', userError: true }) };
      const b = bg();
      const c = mk({ field: 'device_ocr', sendUserErrors: true, background: b.background });
      const r = await api.runDeviceFirst(c.opts);
      assert.equal(r.engine, 'device');
      assert.equal(r.deviceResult, null);
      assert.deepEqual(r.deviceError, { error: 'no_text', code: 'NO_TEXT', message: 'No text found' });
      assert.deepEqual(b.queued, [r.deviceError]);
      assert.equal(c.calls.length, 0);
    });
    await t('background: OCR invalid_input -> thrown at once like the backend 400 (nothing queued or stored)', async () => {
      const message = 'This PDF is password protected. Please upload an unlocked copy.';
      state.ondevice = { run: async () => ({ ok: false, code: 'E_PDF_PASSWORD', message, userError: true }) };
      const b = bg();
      const c = mk({ field: 'device_ocr', sendUserErrors: true, background: b.background });
      const err = await settle(api.runDeviceFirst(c.opts));
      assert.ok(err);
      assert.equal(err.status, 400);
      assert.deepEqual(err.response.data, { success: false, error: 'invalid_input', code: 'INVALID_INPUT', message });
      assert.equal(err.message, message);
      assert.equal(b.queued.length, 0);
      assert.equal(c.calls.length, 0);
    });
    await t('background: queueing failing (signed out) -> synchronous save as before', async () => {
      state.ondevice = { run: async () => ({ ok: true, result: BREED }) };
      const b = bg({ throws: true });
      const c = mk({ background: b.background });
      const r = await api.runDeviceFirst(c.opts);
      assert.equal(r.engine, 'device');
      assert.equal(r.save, undefined);
      assert.equal(c.calls.length, 1);
      assert.deepEqual(JSON.parse(c.calls[0].device_result), BREED);
      assert.deepEqual(c.stages, ['device', 'save']);
    });
    await t('background: null saver (no user) -> synchronous save as before', async () => {
      state.ondevice = { run: async () => ({ ok: true, result: BREED }) };
      const c = mk({ background: null });
      const r = await api.runDeviceFirst(c.opts);
      assert.equal(c.calls.length, 1);
      assert.ok(r.response);
    });

    // Background saves (services/scanSync) pass { isCurrentUser }: a scan is
    // never sent, re-sent or token-refreshed for anyone but its owner.
    const withFetch = async (impl, fn) => {
      const prev = global.fetch;
      global.fetch = impl;
      try { return await fn(); } finally { global.fetch = prev; }
    };
    const jsonRes = (status, body) => ({ status, ok: status >= 200 && status < 300, json: async () => body });
    await t('aiUpload owner check: nothing is sent once another user is signed in', async () => {
      let sent = 0;
      const err = await withFetch(async () => { sent += 1; return jsonRes(200, {}); },
        () => settle(api.aiApi.detectDogBreed(new FormData(), { isCurrentUser: () => false })));
      assert.equal(sent, 0);
      assert.equal(err && err.userChanged, true);
    });
    await t('aiUpload owner check: a network retry is not re-sent after a user switch', async () => {
      let sent = 0;
      let owner = true;
      const err = await withFetch(async () => { sent += 1; owner = false; throw new Error('Network request failed'); },
        () => settle(api.aiApi.detectDogBreed(new FormData(), { isCurrentUser: () => owner })));
      assert.equal(sent, 1);
      assert.equal(err && err.userChanged, true);
    });
    await t('aiUpload owner check: 401 is not refreshed / re-sent for a different user', async () => {
      let sent = 0;
      let refreshed = 0;
      state.refresh = () => { refreshed += 1; return 'tok-b'; };
      let owner = true;
      const err = await withFetch(async () => { sent += 1; owner = false; return jsonRes(401, { message: 'expired' }); },
        () => settle(api.aiApi.detectDogBreed(new FormData(), { isCurrentUser: () => owner })));
      state.refresh = null;
      assert.equal(sent, 1);
      assert.equal(refreshed, 0);
      assert.equal(err && err.status, 401);
    });
    await t('aiUpload without the owner check (screens, server path) is unchanged: 401 -> refresh -> resend', async () => {
      let sent = 0;
      state.refresh = () => 'tok-a2';
      const r = await withFetch(async () => { sent += 1; return sent === 1 ? jsonRes(401, {}) : jsonRes(200, { success: true }); },
        () => api.aiApi.detectDogBreed(new FormData()));
      state.refresh = null;
      assert.equal(sent, 2);
      assert.deepEqual(r, { data: { success: true } });
    });
    await t('ocrApi.upload owner check: rejected before sending; the check travels in the axios config', async () => {
      const posts = [];
      state.post = (...a) => { posts.push(a); return Promise.resolve({ data: {} }); };
      const err = await settle(api.ocrApi.upload(new FormData(), { isCurrentUser: () => false }));
      assert.equal(err && err.userChanged, true);
      assert.equal(posts.length, 0);
      const isCurrentUser = () => true;
      await api.ocrApi.upload(new FormData(), { isCurrentUser });
      await api.ocrApi.upload(new FormData());
      state.post = null;
      assert.equal(posts.length, 2);
      assert.equal(posts[0][2].isCurrentUser, isCurrentUser);
      assert.equal('isCurrentUser' in posts[1][2], false);
    });

    // 429 ("slow down") from the fetch-based AI upload.
    const res429 = (body, retryAfter) => ({
      status: 429, ok: false, json: async () => body,
      headers: new Headers(retryAfter == null ? {} : { 'Retry-After': String(retryAfter) }),
    });
    await t('aiUpload 429: not retried; err.rateLimited / retryAfterMs (Retry-After header) and the server message', async () => {
      rateLimit.clearRateLimitCooldowns();
      let sent = 0;
      const body = { success: false, code: 'RATE_LIMITED', message: 'Too many uploads in a short time. Please wait 30 seconds and try again.', retryAfter: 30 };
      const err = await withFetch(async () => { sent += 1; return res429(body, 30); },
        () => settle(api.aiApi.detectDogBreed(new FormData())));
      assert.equal(sent, 1, 'never re-sent');
      assert.equal(err.status, 429);
      assert.equal(err.rateLimited, true);
      assert.equal(err.retryAfterMs, 30000);
      assert.equal(err.message, body.message);
      assert.equal(err.response.data.code, 'RATE_LIMITED');
      const info = helpers.describeAiError(err, 'Dog');
      assert.deepEqual(info, { code: 'rate_limited', title: 'Slow Down', message: body.message, inline: true });
      rateLimit.clearRateLimitCooldowns();
    });
    await t('aiUpload 429 without a message or header: friendly text with the wait (never "HTTP 429"); body retryAfter used', async () => {
      rateLimit.clearRateLimitCooldowns();
      const err = await withFetch(async () => res429(null), () => settle(api.aiApi.detectCatEmotion(new FormData())));
      assert.equal(err.retryAfterMs, 10000);
      assert.doesNotMatch(err.message, /HTTP 429/);
      assert.match(err.message, /wait 10 seconds/);
      assert.match(helpers.describeAiError(err, 'cat').message, /wait 10 seconds/);
      rateLimit.clearRateLimitCooldowns();
      const err2 = await withFetch(async () => res429({ success: false, retryAfter: 45 }), () => settle(api.aiApi.detectCatEmotion(new FormData())));
      assert.equal(err2.retryAfterMs, 45000);
      assert.match(err2.message, /wait 45 seconds/);
      rateLimit.clearRateLimitCooldowns();
    });
    await t('aiUpload cooldown: after a 429, background uploads get a local 429 (no request); user uploads are still sent', async () => {
      rateLimit.clearRateLimitCooldowns();
      let sent = 0;
      await withFetch(async () => { sent += 1; return res429({ message: 'slow' }, 20); },
        () => settle(api.aiApi.detectDogBreed(new FormData())));
      assert.equal(sent, 1);
      const bg = await withFetch(async () => { sent += 1; return jsonRes(200, {}); },
        () => settle(api.aiApi.detectDogBreed(new FormData(), { isCurrentUser: () => true, background: true })));
      assert.equal(sent, 1, 'background upload answered locally');
      assert.equal(bg.status, 429);
      assert.equal(bg.rateLimited, true);
      assert.ok(bg.retryAfterMs > 0 && bg.retryAfterMs <= 20000, String(bg.retryAfterMs));
      const fg = await withFetch(async () => { sent += 1; return jsonRes(200, { success: true }); },
        () => api.aiApi.detectDogBreed(new FormData()));
      assert.equal(sent, 2, 'a user upload is always sent');
      assert.deepEqual(fg, { data: { success: true } });
      rateLimit.clearRateLimitCooldowns();
      await withFetch(async () => { sent += 1; return jsonRes(200, { success: true }); },
        () => api.aiApi.detectDogBreed(new FormData(), { background: true }));
      assert.equal(sent, 3, 'sent again once the cooldown is over');
    });
    await t('other statuses unchanged: 503 has no rateLimited / retryAfterMs; describeAiError as before', async () => {
      rateLimit.clearRateLimitCooldowns();
      const err = await withFetch(async () => jsonRes(503, { message: 'down' }), () => settle(api.aiApi.detectDogBreed(new FormData())));
      assert.equal(err.status, 503);
      assert.equal(err.rateLimited, undefined);
      assert.equal(err.retryAfterMs, undefined);
      assert.equal(helpers.describeAiError(err, 'dog').code, 'unavailable');
      assert.equal(rateLimit.cooldowns.remaining('upload'), 0);
    });

    await t('device result without a result object -> server', async () => {
      state.ondevice = { run: async () => ({ ok: true }) };
      assert.equal((await api.runDeviceFirst(mk().opts)).engine, 'server');
    });

    // The phone's gallery (src/utils/openGallery.js, through pickImageAsset).
    const later = (ms, value) => new Promise((done) => { setTimeout(() => done(value), ms); });
    const photo = { canceled: false, assets: [{ uri: 'pic' }] };
    await t('gallery opens without asking for a permission (a "no" can not lock it)', async () => {
      let options = null;
      state.gallery = async (o) => { options = o; return photo; };
      assert.deepEqual(await helpers.pickImageAsset(false, { quality: 0.5 }), { uri: 'pic' });
      assert.equal(state.asked, 0);
      assert.deepEqual(options, { mediaTypes: ['images'], quality: 0.5 });
      assert.equal(state.alerts.length, 0);
    });
    await t('gallery on iPhone: white status bar while it is up, put back when it closes', async () => {
      state.gallery = () => later(400, photo);
      const open = helpers.pickImageAsset(false);
      await later(320);
      assert.deepEqual(state.bars, [{ barStyle: 'light-content', animated: true }]);
      await open;
      assert.deepEqual(state.bars, []);
      state.gallery = async () => ({ canceled: true, assets: null });
      assert.equal(await helpers.pickImageAsset(false), null);
      await later(300);
      assert.deepEqual(state.bars, [], 'closed at once: never changed');
    });
    await t('gallery on Android: status bar left alone', async () => {
      state.os = 'android';
      state.gallery = () => later(300, photo);
      const open = helpers.pickImageAsset(false);
      await later(280);
      assert.deepEqual(state.bars, []);
      await open;
      state.os = 'ios';
    });
    await t('gallery fails: message shown, status bar put back', async () => {
      state.gallery = () => later(300).then(() => { throw new Error('no gallery'); });
      assert.equal(await helpers.pickImageAsset(false), null);
      assert.deepEqual(state.alerts.pop(), ['Error', 'no gallery']);
      assert.deepEqual(state.bars, []);
    });
    await t('double tap opens the gallery once, and it opens again after closing', async () => {
      let opened = 0;
      state.gallery = () => { opened += 1; return later(300, photo); };
      const first = helpers.pickImageAsset(false);
      assert.equal(await helpers.pickImageAsset(false), null, 'second tap: nothing');
      assert.deepEqual(await first, { uri: 'pic' });
      assert.equal(opened, 1);
      assert.deepEqual(state.bars, []);
      assert.deepEqual(await helpers.pickImageAsset(false), { uri: 'pic' }, 'opens again at once');
      assert.equal(opened, 2);
      assert.equal(state.alerts.length, 0);
    });
    await t('a gallery call that never answers does not lock the button', async () => {
      state.gallery = () => new Promise(() => {});
      helpers.pickImageAsset(false);
      await later(1050);
      state.gallery = async () => photo;
      assert.deepEqual(await helpers.pickImageAsset(false), { uri: 'pic' });
      state.bars.length = 0;
    });
    await t('camera still needs its permission', async () => {
      assert.equal(await helpers.pickImageAsset(true), null);
      assert.equal(state.cameraOpened, 0);
      assert.equal(state.alerts.pop()[0], 'Permission Required');
      state.cameraAllowed = true;
      assert.deepEqual(await helpers.pickImageAsset(true), { uri: 'cam' });
    });
  } finally {
    restore();
  }
  return s;
};
