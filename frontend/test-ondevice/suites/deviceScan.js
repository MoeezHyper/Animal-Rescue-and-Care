'use strict';
// (8) runDeviceScan (src/api/index.js), "Read again" (src/services/rereadRecord.js)
// and describeAiError (src/screens/ai/aiHelpers.js): every scan runs on the
// phone and is uploaded once with device_result / device_ocr; nothing is ever
// sent for a server to analyse. Rejected files, a phone that can't finish,
// unread vet reports, a refused result, offline saves, and the `background`
// mode (result returned at once, upload queued).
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
    stubs['../services/scanQueue'] = compile(path.join(FRONTEND, 'src/services/scanQueue.js'));
    const api = compile(path.join(FRONTEND, 'src/api/index.js'));
    // "Read again" with the real api module and a fake file system.
    stubs['../api/index'] = api;
    stubs['../utils/medicalRecords'] = compile(path.join(FRONTEND, 'src/utils/medicalRecords.js'));
    stubs['./region'] = { getRegion: () => ({ dateOrder: state.dateOrder || 'dmy' }) };
    stubs['expo-file-system'] = {
      Paths: { cache: 'file:///cache' },
      File: class File {
        constructor(dir, name) { this.uri = `${dir}/${name}`; }
        get exists() { return state.disk.has(this.uri); }
        delete() { state.disk.delete(this.uri); }
        static async downloadFileAsync(url, file, options) {
          state.downloads.push({ url, uri: file.uri, options });
          if (state.downloadError) throw state.downloadError;
          state.disk.add(file.uri);
          return file;
        }
      },
    };
    const { rereadRecord } = compile(path.join(FRONTEND, 'src/services/rereadRecord.js'));
    const helpers = compile(path.join(FRONTEND, 'src/screens/ai/aiHelpers.js'));
    return { api, helpers, rateLimit, rereadRecord, restore };
  } catch (e) {
    restore();
    throw e;
  }
}

module.exports = async function deviceScanSuite() {
  const s = new Suite('deviceScan');
  const state = {
    supported: true, ondevice: {}, os: 'ios', alerts: [], bars: [], asked: 0, cameraAllowed: false, cameraOpened: 0,
    disk: new Set(), downloads: [], downloadError: null,
  };
  const { api, helpers, rateLimit, rereadRecord, restore } = loadSources(state);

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
    // A phone that can't finish: nothing is uploaded, a clear message instead.
    const failsWith = async (code, title, over) => {
      const b = { queued: 0 };
      const c = mk({ background: { enqueue: () => { b.queued += 1; return null; } }, keepUnsaved: true, ...over });
      const err = await settle(api.runDeviceScan(c.opts));
      assert.ok(err, code);
      assert.equal(err.code, code);
      assert.equal(err.response, undefined);
      assert.deepEqual(c.calls, [], 'nothing is sent to the server');
      assert.equal(b.queued, 0);
      const ui = helpers.describeAiError(err, 'dog');
      assert.deepEqual([ui.code, ui.title, ui.message], [code, title, err.message]);
      assert.equal(helpers.scanErrorInfo(err, { species: 'dog' }).title, title);
      assert.doesNotMatch(err.message, /server|E_[A-Z]|native/i);
    };
    await t('unsupported -> "Update Needed", no device call, no upload', async () => {
      state.supported = false;
      let ran = false;
      state.ondevice = { run: async () => { ran = true; } };
      await failsWith('device_unavailable', 'Update Needed');
      state.supported = true;
      assert.equal(ran, false);
      state.ondevice = { run: async () => ({ ok: false, code: 'E_UNAVAILABLE', message: 'x', fallback: true }) };
      await failsWith('device_unavailable', 'Update Needed');
    });
    await t('phone failure (model error, crash, no module, empty result) -> "Couldn\'t Finish", no upload', async () => {
      const runs = [
        { run: async () => ({ ok: false, code: 'E_MODEL', message: 'native text', userError: false, fallback: true }) },
        { run: async () => { throw Object.assign(new Error('boom'), { code: 'E_MODEL' }); } },
        { run: async () => ({ ok: true }) },
        { run: async () => undefined },
        null,
      ];
      for (const od of runs) {
        state.ondevice = od;
        await failsWith('device_failed', "Couldn't Finish");
      }
    });
    await t('time limit -> "Taking Too Long", no upload', async () => {
      state.ondevice = { run: async () => ({ ok: false, code: 'E_TIMEOUT', message: 'On-device analysis took longer than 45 s.', fallback: true }) };
      await failsWith('device_timeout', 'Taking Too Long');
    });
    await t('a photo or sound the phone cannot open -> "Can\'t Use This File" in plain words', async () => {
      for (const [code, text] of [['E_IMAGE_DECODE', /open this photo/], ['E_AUDIO_DECODE', /open this recording/]]) {
        state.ondevice = { run: async () => ({ ok: false, code, message: 'native decoder text', fallback: true }) };
        const c = mk();
        const err = await settle(api.runDeviceScan(c.opts));
        assert.deepEqual(c.calls, []);
        assert.equal(err.status, 400);
        assert.equal(err.response.data.error, 'invalid_input');
        const ui = helpers.describeAiError(err, 'cat');
        assert.equal(ui.title, "Can't Use This File");
        assert.match(ui.message, text);
      }
    });
    await t('device ok -> one upload with device_result JSON', async () => {
      state.ondevice = { run: async () => ({ ok: true, result: BREED, engine: 'device', timings: { total: 5 } }) };
      const c = mk();
      const r = await api.runDeviceScan(c.opts);
      assert.equal(c.calls.length, 1);
      assert.deepEqual(JSON.parse(c.calls[0].device_result), BREED);
      assert.deepEqual(r.deviceResult, BREED);
      assert.equal(r.deviceError, null);
      assert.deepEqual(c.stages, ['device', 'save']);
    });
    await t('device ok, field device_ocr for OCR', async () => {
      state.ondevice = { run: async () => ({ ok: true, result: { text: 'x' } }) };
      const c = mk({ field: 'device_ocr' });
      await api.runDeviceScan(c.opts);
      assert.ok(c.calls[0].device_ocr);
    });
    await t('AI user error -> thrown like an HTTP 422, no upload', async () => {
      const message = 'The uploaded audio sounds like a dog, not a cat. Please upload the correct audio for this section.';
      state.ondevice = {
        run: async () => ({ ok: false, code: 'audio_mismatch', message, userError: true, fallback: false, detected_species: 'dog', expected_species: 'cat' }),
      };
      const c = mk();
      const err = await settle(api.runDeviceScan(c.opts));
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
    await t('AI user errors with CODE / lowercase key map to the same UI', async () => {
      for (const code of ['IMAGE_MISMATCH', 'image_mismatch', 'SPECIES_MISMATCH', 'no_detection', 'LOW_CONFIDENCE']) {
        const message = `msg ${code}`;
        state.ondevice = { run: async () => ({ ok: false, code, message, userError: true, fallback: false }) };
        const err = await settle(api.runDeviceScan(mk().opts));
        const key = code.toLowerCase();
        const server = httpErr(422, { success: false, error: key, code: key.toUpperCase(), message });
        const a = helpers.describeAiError(err, 'Dog');
        assert.deepEqual(a, helpers.describeAiError(server, 'Dog'), code);
        assert.equal(a.inline, true, code);
      }
    });
    await t('rejected image file -> invalid_input 400', async () => {
      state.ondevice = {
        run: async () => ({ ok: false, code: 'E_IMAGE_DECODE', message: 'Invalid or unsupported image file. Please upload a JPEG, PNG or WEBP photo.', userError: true }),
      };
      const err = await settle(api.runDeviceScan(mk().opts));
      assert.equal(err.response.status, 400);
      assert.equal(err.response.data.error, 'invalid_input');
      const server = httpErr(400, { success: false, error: 'invalid_input', code: 'INVALID_INPUT', message: err.message });
      assert.deepEqual(helpers.describeAiError(err, 'cat'), helpers.describeAiError(server, 'cat'));
    });
    // Vet reports: a report the phone can't read is still saved (saveUnread).
    const ocr = (over = {}) => mk({ field: 'device_ocr', saveUnread: true, ...over });
    await t('OCR: no text found -> saved as an unread report', async () => {
      for (const code of ['no_text', 'NO_TEXT']) {
        state.ondevice = { run: async () => ({ ok: false, code, message: 'm', userError: true }) };
        const c = ocr();
        const r = await api.runDeviceScan(c.opts);
        assert.equal(r.deviceResult, null, code);
        assert.deepEqual(r.deviceError, { error: 'no_text', code: 'NO_TEXT', message: 'm' });
        assert.deepEqual(JSON.parse(c.calls[0].device_ocr), r.deviceError);
        assert.equal(c.calls.length, 1);
      }
    });
    await t('OCR: the phone cannot read the file or finish -> still saved, with a plain message', async () => {
      const unread = { error: 'no_text', code: 'NO_TEXT', message: "The text in this report couldn't be read." };
      const outcomes = [
        { ok: false, code: 'E_PDF_CORRUPT', message: 'native text', fallback: true },
        { ok: false, code: 'E_PDF_RENDER', message: 'native text', fallback: true },
        { ok: false, code: 'E_OCR', message: 'native text', fallback: true },
        { ok: false, code: 'E_TIMEOUT', message: 'native text', fallback: true },
      ];
      for (const outcome of outcomes) {
        state.ondevice = { run: async () => outcome };
        const c = ocr();
        const r = await api.runDeviceScan(c.opts);
        assert.deepEqual(JSON.parse(c.calls[0].device_ocr), unread, outcome.code);
        assert.equal(r.deviceResult, null);
        assert.ok(r.response);
      }
      state.supported = false;
      const c = ocr();
      await api.runDeviceScan(c.opts);
      state.supported = true;
      assert.deepEqual(JSON.parse(c.calls[0].device_ocr), unread, 'unsupported phone');
    });
    await t('OCR: a locked or empty PDF is refused at once, nothing uploaded', async () => {
      const message = 'This PDF is password protected. Please upload an unlocked copy.';
      const body = { code: 'INVALID_INPUT', details: null, error: 'invalid_input', message };
      for (const outcome of [
        { ok: false, code: 'E_PDF_PASSWORD', message, userError: true },
        { ok: false, code: 'INVALID_INPUT', message, userError: true, fallback: false, status: 400, body },
      ]) {
        state.ondevice = { run: async () => outcome };
        const c = ocr();
        const err = await settle(api.runDeviceScan(c.opts));
        assert.equal(err.status, 400);
        assert.equal(err.message, message);
        assert.equal(err.response.data.error, 'invalid_input');
        assert.deepEqual(c.calls, []);
      }
    });
    const refusal = () => httpErr(400, { error: 'invalid_device_result', code: 'INVALID_DEVICE_RESULT', message: 'Invalid device_result: bad' });
    await t('AI result refused by the backend -> shown, not saved (saveError), never re-sent', async () => {
      state.ondevice = { run: async () => ({ ok: true, result: BREED }) };
      let sent = 0;
      const upload = async () => { sent += 1; throw refusal(); };
      const r = await api.runDeviceScan(mk({ keepUnsaved: true, upload }).opts);
      assert.equal(r.response, null);
      assert.deepEqual(r.deviceResult, BREED);
      assert.equal(api.isResultRefused(r.saveError), true);
      assert.equal(sent, 1);
      assert.equal(api.isResultRefused(httpErr(400, { code: 'INVALID_INPUT' })), false);
      assert.equal(api.isResultRefused(Object.assign(new Error('x'), { status: 400, data: { code: 'INVALID_DEVICE_RESULT' } })), true);
    });
    await t('OCR reading refused by the backend -> the report is still saved, unread', async () => {
      state.ondevice = { run: async () => ({ ok: true, result: { text: 'x' } }) };
      const sent = [];
      const upload = async (fd) => {
        sent.push(JSON.parse(fd.get('device_ocr')));
        if (sent.length === 1) throw refusal();
        return { data: { record: { id: 'r1' } } };
      };
      const r = await api.runDeviceScan(ocr({ upload }).opts);
      assert.equal(r.response.data.record.id, 'r1');
      assert.equal(sent.length, 2);
      assert.equal(sent[1].error, 'no_text');
      assert.equal(r.deviceResult, null);
      // refused twice: thrown, no loop
      let n = 0;
      await assert.rejects(api.runDeviceScan(ocr({ upload: async () => { n += 1; throw refusal(); } }).opts));
      assert.equal(n, 2);
    });
    await t('offline save with keepUnsaved -> device result returned, saveError set', async () => {
      state.ondevice = { run: async () => ({ ok: true, result: BREED }) };
      const netErr = Object.assign(new Error('NET'), { isNetworkError: true });
      const r = await api.runDeviceScan(mk({ keepUnsaved: true, upload: async () => { throw netErr; } }).opts);
      assert.equal(r.response, null);
      assert.equal(r.saveError, netErr);
      assert.deepEqual(r.deviceResult, BREED);
      const r5 = await api.runDeviceScan(mk({ keepUnsaved: true, upload: async () => { throw httpErr(503, { message: 'down' }); } }).opts);
      assert.equal(r5.response, null);
    });
    await t('offline save without keepUnsaved (OCR) -> error thrown', async () => {
      state.ondevice = { run: async () => ({ ok: true, result: { text: 'x' } }) };
      const c = mk({ field: 'device_ocr', upload: async () => { throw new Error('Network Error'); } });
      await assert.rejects(api.runDeviceScan(c.opts), /Network Error/);
    });
    await t('4xx from backend (413) is thrown, not hidden', async () => {
      state.ondevice = { run: async () => ({ ok: true, result: BREED }) };
      const c = mk({ keepUnsaved: true, upload: async () => { throw httpErr(413, { message: 'File too large' }); } });
      await assert.rejects(api.runDeviceScan(c.opts), /File too large/);
    });
    await t('429 on the save with keepUnsaved -> the finished device result is kept (saveError is the 429)', async () => {
      state.ondevice = { run: async () => ({ ok: true, result: BREED }) };
      const rl = Object.assign(httpErr(429, { message: 'Too many AI scans' }), { rateLimited: true, retryAfterMs: 30000 });
      const r = await api.runDeviceScan(mk({ keepUnsaved: true, upload: async () => { throw rl; } }).opts);
      assert.equal(r.response, null);
      assert.deepEqual(r.deviceResult, BREED);
      assert.equal(r.saveError, rl);
      // a synthetic (cooldown) 429 has no response: kept too
      const syn = Object.assign(new Error('slow down'), { status: 429, rateLimited: true, retryAfterMs: 5000 });
      const r2 = await api.runDeviceScan(mk({ keepUnsaved: true, upload: async () => { throw syn; } }).opts);
      assert.equal(r2.saveError, syn);
      // without keepUnsaved (OCR) it is still thrown, with the server's message
      const c = mk({ field: 'device_ocr', upload: async () => { throw rl; } });
      state.ondevice = { run: async () => ({ ok: true, result: { text: 'x' } }) };
      await assert.rejects(api.runDeviceScan(c.opts), /Too many AI scans/);
    });
    await t('429 with a background saver -> the save is queued (the queue waits out Retry-After), nothing uploaded now', async () => {
      state.ondevice = { run: async () => ({ ok: true, result: BREED }) };
      const queued = [];
      const c = mk({
        keepUnsaved: true,
        upload: async () => { throw httpErr(429, { message: 'Too many AI scans' }); },
        background: { enqueue: (payload) => { queued.push(payload); return { id: 'q1', status: 'pending', promise: new Promise(() => {}) }; } },
      });
      const r = await api.runDeviceScan(c.opts);
      assert.equal(r.save.id, 'q1');
      assert.deepEqual(queued, [BREED]);
      assert.deepEqual(c.calls, []);
    });
    await t('real device user error shape (status + body) -> same UI as an HTTP 422', async () => {
      const body = {
        code: 'IMAGE_MISMATCH', details: null, detected_species: 'dog', detection_confidence: 0.91, error: 'image_mismatch',
        expected_species: 'cat', message: "This looks like a dog image. Please upload a photo of your cat's eye in the cat section.",
      };
      state.ondevice = { run: async () => ({ ok: false, code: 'IMAGE_MISMATCH', message: body.message, userError: true, fallback: false, status: 422, body }) };
      const err = await settle(api.runDeviceScan(mk().opts));
      const server = httpErr(422, { success: false, ...body, error: 'image_mismatch', code: 'IMAGE_MISMATCH', message: body.message });
      assert.deepEqual(err.response, server.response);
      assert.equal(err.status, 422);
      assert.deepEqual(helpers.describeAiError(err, 'Cat eye'), helpers.describeAiError(server, 'Cat eye'));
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
      const r = await api.runDeviceScan(c.opts);
      assert.equal(r.response, null);
      assert.deepEqual(r.deviceResult, BREED);
      assert.equal(r.deviceError, null);
      assert.equal(r.save.id, 'id-1');
      assert.equal(r.save.status, 'pending');
      assert.deepEqual(b.queued, [BREED]);
      assert.equal(c.calls.length, 0);
      assert.deepEqual(c.stages, ['device']);
    });
    await t('background: a phone that cannot finish queues nothing (AI) or the unread report (OCR)', async () => {
      state.ondevice = { run: async () => ({ ok: false, code: 'E_MODEL', message: 'x', fallback: true }) };
      const b = bg();
      const c = mk({ background: b.background });
      assert.equal((await settle(api.runDeviceScan(c.opts))).code, 'device_failed');
      assert.equal(b.queued.length, 0);
      assert.equal(c.calls.length, 0);
      const o = ocr({ background: b.background });
      const r = await api.runDeviceScan(o.opts);
      assert.equal(r.save.id, 'id-1');
      assert.equal(b.queued[0].error, 'no_text');
      assert.equal(o.calls.length, 0);
    });
    await t('background: AI user error -> thrown as before, nothing queued', async () => {
      state.ondevice = { run: async () => ({ ok: false, code: 'image_mismatch', message: 'm', userError: true }) };
      const b = bg();
      const c = mk({ background: b.background });
      const err = await settle(api.runDeviceScan(c.opts));
      assert.equal(err.response.status, 422);
      assert.equal(b.queued.length, 0);
      assert.equal(c.calls.length, 0);
    });
    await t('background: OCR no_text is queued (the backend records it as a failed record)', async () => {
      state.ondevice = { run: async () => ({ ok: false, code: 'no_text', message: 'No text found', userError: true }) };
      const b = bg();
      const c = mk({ field: 'device_ocr', saveUnread: true, background: b.background });
      const r = await api.runDeviceScan(c.opts);
      assert.equal(r.deviceResult, null);
      assert.deepEqual(r.deviceError, { error: 'no_text', code: 'NO_TEXT', message: 'No text found' });
      assert.deepEqual(b.queued, [r.deviceError]);
      assert.equal(c.calls.length, 0);
    });
    await t('background: OCR invalid_input -> thrown at once like the backend 400 (nothing queued or stored)', async () => {
      const message = 'This PDF is password protected. Please upload an unlocked copy.';
      state.ondevice = { run: async () => ({ ok: false, code: 'E_PDF_PASSWORD', message, userError: true }) };
      const b = bg();
      const c = mk({ field: 'device_ocr', saveUnread: true, background: b.background });
      const err = await settle(api.runDeviceScan(c.opts));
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
      const r = await api.runDeviceScan(c.opts);
      assert.equal(r.save, undefined);
      assert.equal(c.calls.length, 1);
      assert.deepEqual(JSON.parse(c.calls[0].device_result), BREED);
      assert.deepEqual(c.stages, ['device', 'save']);
    });
    await t('background: null saver (no user) -> synchronous save as before', async () => {
      state.ondevice = { run: async () => ({ ok: true, result: BREED }) };
      const c = mk({ background: null });
      const r = await api.runDeviceScan(c.opts);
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
    await t('aiUpload without the owner check (screens): 401 -> refresh -> resend', async () => {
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

    // ── "Read again" (services/rereadRecord) ─────────────────────────────
    const READING = { text: 'Bruno', structured: { pet_name: 'Bruno' }, summary: 's', confidence: 0.9, pages: 1 };
    const reread = async ({ record = {}, outcome = { ok: true, result: READING }, post } = {}) => {
      const seen = { posts: [], extracted: [] };
      state.downloads = [];
      state.post = async (url, body) => {
        seen.posts.push({ url, body });
        return post ? post() : { data: { success: true, record: { id: 'rec-1', ocr_status: 'completed' } } };
      };
      state.ondevice = {
        extractDocument: async (uri, mime, opts) => {
          seen.extracted.push({ uri, mime, opts, onDisk: state.disk.has(uri) });
          return outcome;
        },
      };
      const rec = { id: 'rec-1', document_url: 'https://x.supabase.co/storage/v1/object/public/b/medical-records/a.pdf', file_type: 'application/pdf', ...record };
      try { seen.record = await rereadRecord(rec); } catch (e) { seen.error = e; }
      state.post = null;
      assert.equal(state.disk.size, 0, 'the downloaded copy is removed');
      return seen;
    };
    await t('read again: downloads the report, reads it on the phone, sends the reading', async () => {
      state.dateOrder = 'mdy';
      const r = await reread();
      state.dateOrder = null;
      assert.equal(r.error, undefined, r.error && r.error.message);
      assert.equal(state.downloads.length, 1);
      assert.match(state.downloads[0].url, /medical-records\/a\.pdf$/);
      assert.deepEqual(state.downloads[0].options, { idempotent: true });
      assert.deepEqual(r.extracted, [{ uri: 'file:///cache/vet-report-rec-1.pdf', mime: 'application/pdf', opts: { dateOrder: 'mdy' }, onDisk: true }]);
      assert.equal(r.posts.length, 1);
      assert.equal(r.posts[0].url, '/ocr/record/rec-1/reprocess');
      assert.deepEqual(Object.keys(r.posts[0].body), ['device_ocr']);
      assert.deepEqual(JSON.parse(r.posts[0].body.device_ocr), READING);
      assert.equal(r.record.ocr_status, 'completed');
    });
    await t('read again: the file type comes from the record, else from the address', async () => {
      const cases = [
        [{ file_type: 'image/png', document_url: 'https://x/a' }, 'image/png', /\.png$/],
        [{ file_type: null, document_url: 'https://x/a.webp?t=1' }, 'image/webp', /\.webp$/],
        [{ file_type: null, document_url: 'https://x/a.PDF' }, 'application/pdf', /\.pdf$/],
        [{ file_type: null, document_url: 'https://x/a' }, 'image/jpeg', /\.jpg$/],
      ];
      for (const [record, mime, name] of cases) {
        const r = await reread({ record });
        assert.equal(r.extracted[0].mime, mime);
        assert.match(r.extracted[0].uri, name);
      }
    });
    await t('read again: no connection, no text, or a phone that cannot finish -> clear error, record untouched', async () => {
      state.downloadError = new Error('UnableToDownload: 503');
      let r = await reread();
      state.downloadError = null;
      assert.match(r.error.message, /Couldn't download the vet report/);
      assert.equal(r.extracted.length + r.posts.length, 0);

      r = await reread({ outcome: { ok: false, code: 'NO_TEXT', message: 'No text', userError: true, status: 422, body: { error: 'no_text', message: 'No text' } } });
      assert.equal(r.error.code, 'no_text');
      assert.equal(r.posts.length, 0);

      r = await reread({ outcome: { ok: false, code: 'E_TIMEOUT', message: 'x', fallback: true } });
      assert.equal(r.error.code, 'device_timeout');
      assert.equal(r.posts.length, 0);
    });
    await t('read again: a refused reading and a failed save', async () => {
      let r = await reread({ post: () => { throw Object.assign(new Error('Invalid device_ocr: x'), { status: 400, data: { code: 'INVALID_DEVICE_RESULT' } }); } });
      assert.match(r.error.message, /fill them in by hand/);
      r = await reread({ post: () => { throw Object.assign(new Error('NET'), { isNetworkError: true }); } });
      assert.equal(r.error.message, 'NET');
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
