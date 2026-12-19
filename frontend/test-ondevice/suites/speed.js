'use strict';
// (11) Speed paths: every one must give exactly the results of the plain path.
//   a) breed: the breed model's native call overlapped with the cat/dog gate's
//      (pipelines.js gateThenBreed) == one after the other: same payloads and
//      user errors for every rect fixture, same native calls in the same order,
//      same error precedence (gate failure wins; breed failure after the gate);
//   b) emotion: all YAMNet windows in one runModelBatch() call == one runModel()
//      per window: same window bytes, same payloads (vs app.py's recorded runs),
//      fallback to per-window calls on builds without the capability;
//   c) runner cancel tokens (prefetch): never started / freed at once / native
//      calls rejected with E_CANCELLED after cancel;
//   d) index.js prewarm(): models + engines loaded once inside the queue; a
//      picked file's result computed ahead of time is returned by the scan call
//      (one native run, same result), and is NOT reused when the file changed,
//      after cancel, when it was a fallback, without fileStamp, or with
//      prefetch switched off;
//   e) src/hooks/useOnDevicePrewarm: prewarm while focused + supported, cancel
//      on blur / file change / unmount, nothing when unsupported; a stale
//      stored "off" is ignored and removed.
const fs = require('fs');
const path = require('path');
const Module = require('module');
const { ASSETS, FRONTEND, Suite, canon, f32, findModelFile, importSrc, readJson, readJsonGz } = require('../lib/util');

const SRC = path.join(FRONTEND, 'src', 'ondevice');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Rebuild the full [1, C, N] tensor from the sparse fixture columns (as in suites/vision.js). */
function denseTensor(t) {
  const [, c, n] = t.shape;
  const out = new Float32Array(c * n);
  const vals = f32(t.values);
  t.anchors.forEach((a, i) => {
    for (let k = 0; k < c; k++) out[k * n + a] = vals[i * c + k];
  });
  return out;
}

const strip = (res) => {
  if (!res || typeof res !== 'object') return res;
  const { timings, ...rest } = res;
  return rest;
};

// ── a) overlapped breed == sequential breed ─────────────────────────────────
async function overlapChecks(s) {
  const rectPath = path.join(__dirname, '..', 'fixtures', 'vision_rect.json.gz');
  if (!fs.existsSync(rectPath)) {
    s.skip('overlap fixtures', 'fixtures/vision_rect.json.gz missing');
    return;
  }
  const P = await importSrc('pipelines.js');
  const { createModelMeta } = await importSrc('modelMeta.js');
  const rx = readJsonGz(rectPath);
  const meta = createModelMeta({
    models: Object.fromEntries(Object.entries(rx.sizes).map(([k, size]) => [k, {
      inputSize: size, labels: rx.names[k], letterbox: 'rect', stride: 32,
    }])),
  });
  const caps = ['rectLetterbox', 'multiShapeModels', 'unloadModel'];
  const nativeOut = (t) => ({
    output: denseTensor(t), shape: t.shape, ratio: t.geometry.ratio, padX: t.geometry.padX, padY: t.geometry.padY,
    width: t.geometry.preparedWidth, height: t.geometry.preparedHeight, inputSize: t.geometry.inputSize,
    inputWidth: t.geometry.inputWidth, inputHeight: t.geometry.inputHeight,
    resizedWidth: t.geometry.resizedWidth, resizedHeight: t.geometry.resizedHeight,
    preparedWidth: t.geometry.preparedWidth, preparedHeight: t.geometry.preparedHeight,
    letterbox: 'rect', signature: t.geometry.signature,
  });
  const saved = { ...P.pipelineTuning };
  try {
    let cases = 0;
    for (const [id, c] of Object.entries(rx.cases)) {
      for (const species of ['cat', 'dog', undefined, ' Dog ']) {
        const outcome = {};
        for (const overlap of [false, true]) {
          P.pipelineTuning.overlapBreed = overlap;
          const calls = [];
          let active = 0;
          let maxActive = 0;
          const native = {
            runImageModel: async (handle, uri, opts) => {
              calls.push(`${handle}|${uri}|${JSON.stringify(opts)}`);
              active++;
              maxActive = Math.max(maxActive, active);
              await sleep(handle === 'cat_dog_detection' ? 3 : 1);
              active--;
              return nativeOut(c.tensors[handle]);
            },
          };
          const deps = { native, getHandle: async (k) => k, getForest: () => null, meta, capabilities: caps };
          const res = await P.runBreed(deps, species, `file:///${id}.jpg`);
          outcome[overlap] = { res: canon(strip(res)), calls: calls.join('\n'), maxActive };
        }
        cases++;
        s.check(`overlap ${id} breed(${species}): same result as sequential`, outcome.true.res === outcome.false.res,
          `${outcome.true.res.slice(0, 160)} vs ${outcome.false.res.slice(0, 160)}`);
        s.check(`overlap ${id} breed(${species}): same native calls, gate first`, outcome.true.calls === outcome.false.calls
          && outcome.true.calls.startsWith('cat_dog_detection|'), outcome.true.calls);
        s.check(`overlap ${id} breed(${species}): calls really overlap`, outcome.true.maxActive === 2 && outcome.false.maxActive === 1);
      }
    }
    s.check('overlap: fixture cases covered', cases >= 8, String(cases));

    // Error precedence.
    const t0 = Object.values(rx.cases)[0];
    const okOut = (h) => nativeOut(t0.tensors[h]);
    const runWith = async (native, getHandle = async (k) => k, capabilities = caps) => {
      const results = {};
      for (const overlap of [false, true]) {
        P.pipelineTuning.overlapBreed = overlap;
        results[overlap] = strip(await P.runBreed({ native, getHandle, getForest: () => null, meta, capabilities }, 'dog', 'file:///x.jpg'));
      }
      return results;
    };
    const err = (code, msg) => Object.assign(new Error(msg), { code });
    let breedSettled = false;
    let r = await runWith({
      runImageModel: async (h) => {
        if (h === 'cat_dog_detection') { await sleep(2); throw err('E_IMAGE_DECODE', 'bad image'); }
        await sleep(15);
        breedSettled = true;
        throw err('E_MODEL', 'breed failed too');
      },
    });
    s.check('gate failure wins over a breed failure (both modes)', canon(r.true) === canon(r.false)
      && r.true.code === 'E_IMAGE_DECODE' && r.true.fallback, JSON.stringify(r.true).slice(0, 160));
    s.check('gate failure: the overlapped breed call is awaited before returning', breedSettled);
    r = await runWith({
      runImageModel: async (h) => {
        if (h === 'pet_breed') throw err('E_MODEL', 'breed failed');
        return okOut(h);
      },
    });
    s.check('breed failure reported after a successful gate (both modes)', canon(r.true) === canon(r.false) && r.true.code === 'E_MODEL');
    r = await runWith({ runImageModel: async (h) => okOut(h) }, async (k) => {
      if (k === 'pet_breed') throw err('E_MODEL', 'load failed');
      return k;
    });
    s.check('breed load failure == sequential', canon(r.true) === canon(r.false) && r.true.code === 'E_MODEL', JSON.stringify(r.true).slice(0, 120));
    let breedCalls = 0;
    r = await runWith({ runImageModel: async (h) => { if (h === 'pet_breed') breedCalls++; return okOut(h); } }, async (k) => {
      if (k === 'cat_dog_detection') throw err('E_MODEL', 'gate load failed');
      return k;
    });
    s.check('gate load failure: breed model never started (both modes)', canon(r.true) === canon(r.false) && breedCalls === 0);
    r = await runWith({
      runImageModel: async (h) => ({ ...okOut(h), width: 12000, height: 9000 }),
    });
    s.check('>100 MP user error identical in both modes', canon(r.true) === canon(r.false) && r.true.userError && r.true.status === 400);
    r = await runWith({ runImageModel: async (h) => okOut(h) }, async (k) => k, []);
    s.check('no multiShapeModels capability: same E_UNAVAILABLE fallback', canon(r.true) === canon(r.false) && r.true.code === 'E_UNAVAILABLE');
  } finally {
    Object.assign(P.pipelineTuning, saved);
  }
}

// ── b) batched YAMNet windows == one call per window ────────────────────────
function loadForests(R) {
  const forests = {};
  for (const pet of ['cat', 'dog']) {
    const file = findModelFile(`${pet}_emotion_rf.json`, `rf/${pet}_rf.json`);
    if (!file) return null;
    forests[pet] = R.compileForest(readJson(file));
  }
  return forests;
}

function fingerprint(win) {
  let sum = 0;
  let sq = 0;
  for (let i = 0; i < win.length; i++) {
    sum += win[i];
    sq += win[i] * win[i];
  }
  return [sum, sq, Array.from(win.subarray(0, 8))];
}

function sameWindow(fp, rec) {
  const [sum, sq, samples] = fp;
  const [rsum, rsq, rsamples] = rec;
  if (Math.abs(sum - rsum) > 1e-3 + 1e-5 * Math.abs(rsum)) return false;
  if (Math.abs(sq - rsq) > 1e-3 + 1e-5 * Math.abs(rsq)) return false;
  return samples.every((v, i) => Math.abs(v - rsamples[i]) <= 1e-5);
}

const bytesOf = (f) => Buffer.from(f.buffer, f.byteOffset, f.byteLength).toString('base64');

async function batchChecks(s) {
  const P = await importSrc('pipelines.js');
  const R = await importSrc('rf.js');
  const { createModelMeta } = await importSrc('modelMeta.js');
  const fx = readJsonGz(path.join(__dirname, '..', 'fixtures', 'audio.json.gz'));
  const forests = loadForests(R);
  if (!forests) {
    s.skip('batch checks', 'RandomForest JSON missing');
    return;
  }
  const metaPath = path.join(ASSETS, 'models.json');
  const meta = createModelMeta(fs.existsSync(metaPath) ? readJson(metaPath) : null);
  const saved = { ...P.pipelineTuning };
  const capsAll = ['runModelBatch'];
  try {
    let compared = 0;
    let batchedRuns = 0;
    for (const [id, clip] of Object.entries(fx.clips)) {
      const waveform = f32(clip.waveform);
      for (const [runId, run] of Object.entries(clip.runs)) {
        const [, pet] = runId.split(':');
        const modes = {};
        for (const batch of [false, true]) {
          P.pipelineTuning.batchYamnet = batch;
          const windows = [];
          let batchCalls = 0;
          let headCalls = 0;
          const yamOne = (input) => {
            windows.push(bytesOf(input));
            const rec = run.yamnet.find((r) => sameWindow(fingerprint(input), r.fp));
            const emb = rec ? f32(rec.emb) : new Float32Array(1024);
            return { outputs: [{ data: new Float32Array(521), shape: [1, 521] }, { data: emb, shape: [1, 1024] }] };
          };
          const native = {
            decodeAudio: async () => Array.from(waveform),
            runModel: async (handle, input, shape) => {
              if (handle === 'yamnet') {
                if (shape.join() !== '15600') throw new Error('shape');
                return yamOne(input);
              }
              const rec = run.head[headCalls++];
              return { outputs: [{ data: rec ? rec.probs : [0, 0, 1], shape: [1, 3] }] };
            },
            // Same contract as the native wrapper (modules/ondevice-ai runModelBatch): items in order.
            runModelBatch: async (handle, input, shape, count) => {
              batchCalls++;
              if (handle !== 'yamnet' || shape.join() !== '15600' || input.length !== 15600 * count) throw new Error('batch args');
              const items = [];
              for (let i = 0; i < count; i++) items.push(yamOne(input.slice(i * 15600, (i + 1) * 15600)));
              return { items };
            },
          };
          const deps = { native, getHandle: async (k) => k, getForest: (p) => forests[p], meta, capabilities: capsAll };
          const res = await P.runEmotion(deps, pet, 'file:///clip.m4a');
          modes[batch] = { res: canon(strip(res)), windows: windows.join(','), batchCalls, n: windows.length };
        }
        compared++;
        if (modes.true.batchCalls > 0) batchedRuns++;
        const exp = run.expected;
        s.check(`batch ${id} ${runId}: same payload as per-window calls`, modes.true.res === modes.false.res,
          `${modes.true.res.slice(0, 160)} vs ${modes.false.res.slice(0, 160)}`);
        s.check(`batch ${id} ${runId}: identical window bytes, in order`, modes.true.windows === modes.false.windows && modes.true.n === run.yamnet.length,
          `${modes.true.n} vs ${modes.false.n} (server ${run.yamnet.length})`);
        s.check(`batch ${id} ${runId}: app.py outcome kept`, exp.ok ? JSON.parse(modes.true.res).ok === true : JSON.parse(modes.true.res).userError === true);
        s.check(`batch ${id} ${runId}: per-window mode makes no batch call`, modes.false.batchCalls === 0);
      }
    }
    s.check('batch: some runs really batched', compared > 4 && batchedRuns > 0, `${batchedRuns}/${compared}`);

    // Capability missing / native says unavailable -> per-window calls, same result.
    P.pipelineTuning.batchYamnet = true;
    // 3 s synthetic clip (several windows for both YAMNet passes); the fake head says "dog".
    const wave = Float32Array.from({ length: 48000 }, (_, i) => 0.4 * Math.sin(i / 9) * (1 + Math.sin(i / 3000)));
    const mk = (batchImpl) => {
      const st = { single: 0, batch: 0, head: 0 };
      const native = {
        decodeAudio: async () => wave,
        runModel: async (h, input) => {
          if (h === 'yamnet') {
            st.single++;
            return { outputs: [{ data: Float32Array.from({ length: 1024 }, (_, j) => (input[j * 7] || 0) + j * 1e-3), shape: [1, 1024] }] };
          }
          st.head++;
          return { outputs: [{ data: [0.1, 0.8, 0.1], shape: [1, 3] }] };
        },
        runModelBatch: batchImpl ? async (...a) => { st.batch++; return batchImpl(...a); } : undefined,
      };
      return { native, st };
    };
    const pet = 'dog';
    const base = mk(null);
    const ref = strip(await P.runEmotion({ native: base.native, getHandle: async (k) => k, getForest: (p) => forests[p], meta, capabilities: [] }, pet, 'file:///a.wav'));
    const unavailable = mk(async () => { throw Object.assign(new Error('no'), { code: 'E_UNAVAILABLE' }); });
    const r1 = strip(await P.runEmotion({ native: unavailable.native, getHandle: async (k) => k, getForest: (p) => forests[p], meta, capabilities: capsAll }, pet, 'file:///a.wav'));
    s.check('reference run passes the gate', ref.ok === true, JSON.stringify(ref).slice(0, 120));
    s.check('batch E_UNAVAILABLE -> per-window calls, same result', canon(r1) === canon(ref) && unavailable.st.single === base.st.single && unavailable.st.batch >= 1,
      JSON.stringify({ st: unavailable.st, base: base.st }));
    const nocap = mk(async () => { throw new Error('must not be called'); });
    const r2 = strip(await P.runEmotion({ native: nocap.native, getHandle: async (k) => k, getForest: (p) => forests[p], meta, capabilities: ['unloadModel'] }, pet, 'file:///a.wav'));
    s.check('no runModelBatch capability -> never batched', canon(r2) === canon(ref) && nocap.st.batch === 0);
    const failing = mk(async () => { throw Object.assign(new Error('interpreter failed'), { code: 'E_MODEL' }); });
    const r3 = await P.runEmotion({ native: failing.native, getHandle: async (k) => k, getForest: (p) => forests[p], meta, capabilities: capsAll }, pet, 'file:///a.wav');
    s.check('batch E_MODEL -> fallback E_MODEL (like a failing runModel)', !r3.ok && r3.fallback && r3.code === 'E_MODEL', JSON.stringify(r3).slice(0, 120));
  } finally {
    Object.assign(P.pipelineTuning, saved);
  }
}

// ── c) runner cancel tokens ──────────────────────────────────────────────────
async function cancelChecks(s) {
  const { createRunner, createCancelToken, abortableNative } = await importSrc('runner.js');
  const run = createRunner({ timeouts: { image: 1000 } });
  let started = 0;
  const t1 = createCancelToken();
  const blocker = run('image', async () => { await sleep(20); return { ok: true, n: 1 }; });
  const queued = run('image', async () => { started++; return { ok: true }; }, t1);
  t1.cancel();
  const [b, q] = await Promise.all([blocker, queued]);
  s.check('cancel before start: task never runs, E_CANCELLED', b.ok && !q.ok && q.code === 'E_CANCELLED' && q.fallback && started === 0, JSON.stringify(q));

  const t2 = createCancelToken();
  let nativeErr = null;
  const native = { runModel: async () => { await sleep(30); return 'late'; } };
  const t0 = Date.now();
  const running = run('image', async (control) => {
    const guarded = abortableNative(native, control);
    await guarded.runModel();
    try {
      await guarded.runModel();
    } catch (e) {
      nativeErr = e;
    }
    return { ok: true };
  }, t2);
  await sleep(5);
  t2.cancel();
  const res = await running;
  s.check('cancel while running: resolves at once with E_CANCELLED', !res.ok && res.code === 'E_CANCELLED' && Date.now() - t0 < 25, `${Date.now() - t0} ms`);
  const next = await run('image', async () => ({ ok: true, after: true }));
  s.check('cancelled run frees the queue', next.ok && next.after === true);
  await sleep(40);
  s.check('native calls after cancel reject with E_CANCELLED', nativeErr && nativeErr.code === 'E_CANCELLED', nativeErr && nativeErr.code);
  const t3 = createCancelToken();
  const plain = await run('image', async () => ({ ok: true }), t3);
  t3.cancel();
  s.check('cancel after completion is a no-op', plain.ok === true);
  // Time-outs keep their own code.
  const quick = createRunner({ timeouts: { image: 10 } });
  let timeoutErr = null;
  const tr = await quick('image', async (control) => {
    await sleep(25);
    try { await abortableNative({ runModel: async () => 1 }, control).runModel(); } catch (e) { timeoutErr = e; }
    return { ok: true };
  });
  await sleep(30);
  s.check('time-outs still report E_TIMEOUT', !tr.ok && tr.code === 'E_TIMEOUT' && timeoutErr && timeoutErr.code === 'E_TIMEOUT');
}

// ── d) index.js prewarm / prefetch ───────────────────────────────────────────
function loadIndex(state) {
  const babel = require(path.join(FRONTEND, 'node_modules/@babel/core'));
  const cjsPlugin = path.join(FRONTEND, 'node_modules/@babel/plugin-transform-modules-commonjs');
  const nativeProxy = new Proxy({}, {
    get: (_, name) => (state.native ? state.native[name] : undefined),
    has: (_, name) => Boolean(state.native) && name in state.native,
  });
  const stubs = {
    'react-native': {
      Platform: { OS: 'android' },
      AppState: { addEventListener: (ev, cb) => { state.appStateListeners.push([ev, cb]); return { remove() {} }; } },
    },
    'expo-asset': { Asset: { fromModule: (mod) => ({ downloadAsync: async () => {}, localUri: `file:///models/${mod}` }) } },
    '../../modules/ondevice-ai': { __esModule: true, default: nativeProxy },
  };
  const origResolve = Module._resolveFilename;
  const origLoad = Module._load;
  const origJs = Module._extensions['.js'];
  const hadDev = Object.prototype.hasOwnProperty.call(global, '__DEV__');
  const prevDev = global.__DEV__;
  const loaded = [];
  Module._resolveFilename = function resolve(req, parent, ...rest) {
    if (Object.prototype.hasOwnProperty.call(stubs, req)) return `stub:${req}`;
    if (/\.tflite$/.test(req)) return `stub:tflite:${path.basename(req)}`;
    return origResolve.call(this, req, parent, ...rest);
  };
  Module._load = function load(req, parent, ...rest) {
    if (Object.prototype.hasOwnProperty.call(stubs, req)) return stubs[req];
    if (/\.tflite$/.test(req)) return path.basename(req);
    return origLoad.call(this, req, parent, ...rest);
  };
  Module._extensions['.js'] = function js(m, filename) {
    if (!filename.startsWith(SRC)) return origJs(m, filename);
    loaded.push(filename);
    const { code } = babel.transformSync(fs.readFileSync(filename, 'utf8'), {
      filename, babelrc: false, configFile: false, plugins: [cjsPlugin],
    });
    return m._compile(code, filename);
  };
  global.__DEV__ = false;
  const restore = () => {
    Module._resolveFilename = origResolve;
    Module._load = origLoad;
    Module._extensions['.js'] = origJs;
    for (const f of loaded) delete require.cache[f];
    if (hadDev) global.__DEV__ = prevDev;
    else delete global.__DEV__;
  };
  try {
    return { api: require(path.join(SRC, 'index.js')), vision: require(path.join(SRC, 'vision.js')), restore };
  } catch (e) {
    restore();
    throw e;
  }
}

async function prewarmChecks(s) {
  const meta = readJson(path.join(ASSETS, 'models.json'));
  const state = { native: null, appStateListeners: [] };
  const { api, vision, restore } = loadIndex(state);
  const live = new Map();
  let next = 0;
  const log = [];
  let caps = ['rectLetterbox', 'multiShapeModels', 'unloadModel', 'runModelBatch', 'fileStamp', 'warmUp', 'sharedImageDecode'];
  const stamps = {};
  // A new file version before each prefetch (a scan of a file version marks it consumed).
  let stampSeq = 1000;
  const bump = (uri) => { stampSeq += 1; stamps[uri] = `${stampSeq}:${stampSeq}`; };
  let imageDelay = 5;
  let failNext = null;
  const keyOf = (uri) => path.basename(uri, '.tflite');
  // A confident detection at the image centre: Dog for the gate, a dog breed, a dog eye disease.
  const hitClass = {
    cat_dog_detection: meta.models.cat_dog_detection.labels.indexOf('Dog'),
    pet_breed: meta.models.pet_breed.labels.findIndex((l) => /^dog_/.test(l)),
    dog_eyes_disease: 0,
    cat_eyes_disease: 0,
  };
  const imageOut = (key) => {
    const m = meta.models[key];
    const p = vision.letterboxPlan(640, 480, m.inputSize, m.inputSize, { auto: true, stride: 32 });
    const n = (p.inputHeight / 8) * (p.inputWidth / 8) + (p.inputHeight / 16) * (p.inputWidth / 16) + (p.inputHeight / 32) * (p.inputWidth / 32);
    const c = 4 + m.labels.length;
    const output = new Float32Array(c * n);
    output[0] = 0.5; output[n] = 0.5; output[2 * n] = 0.3; output[3 * n] = 0.3;
    output[(4 + hitClass[key]) * n] = 0.91;
    return {
      output, shape: [1, c, n], ratio: p.ratio, padX: p.padLeft, padY: p.padTop, width: 640, height: 480,
      inputSize: m.inputSize, inputWidth: p.inputWidth, inputHeight: p.inputHeight, resizedWidth: p.resizedWidth,
      resizedHeight: p.resizedHeight, preparedWidth: 640, preparedHeight: 480, letterbox: 'rect', signature: p.signature,
    };
  };
  state.native = {
    isAvailable: () => true,
    capabilities: () => caps,
    fileStamp: (uri) => (Object.prototype.hasOwnProperty.call(stamps, uri) ? stamps[uri] : null),
    warmUp: async (kind) => { log.push(`warmUp:${kind}`); return true; },
    loadModel: async (uri) => { const h = `h${++next}`; live.set(h, keyOf(uri)); log.push(`load:${keyOf(uri)}`); return h; },
    unloadModel: async (h) => { log.push(`unload:${live.get(h)}`); live.delete(h); },
    runImageModel: async (h, uri) => {
      const key = live.get(h);
      log.push(`image:${key}:${uri}`);
      await sleep(imageDelay);
      if (failNext && failNext(key)) { failNext = null; throw Object.assign(new Error('boom'), { code: 'E_MODEL' }); }
      return imageOut(key);
    },
    runModel: async (h, input) => {
      const key = live.get(h);
      log.push(`model:${key}:${input.length}`);
      return key === 'yamnet'
        ? { outputs: [{ data: new Float32Array(1024).fill(0.01), shape: [1, 1024] }] }
        : { outputs: [{ data: Float32Array.from([0.9, 0.05, 0.05]), shape: [1, 3] }] };
    },
    runModelBatch: async (h, input, shape, count) => {
      log.push(`batch:${live.get(h)}:${count}`);
      return { items: Array.from({ length: count }, () => ({ outputs: [{ data: new Float32Array(1024).fill(0.01), shape: [1, 1024] }] })) };
    },
    decodeAudio: async (uri) => { log.push(`decode:${uri}`); return Float32Array.from({ length: 16000 * 2 }, (_, i) => 0.3 * Math.sin(i / 7)); },
    recognizeText: async (uri) => { log.push(`ocr:${uri}`); return { width: 10, height: 10, lines: [], engine: 'mlkit-text-recognition-v2' }; },
    analyzePdf: async () => ({ pageCount: 0, truncated: false, pages: [] }),
  };
  const count = (prefix) => log.filter((l) => l.startsWith(prefix)).length;
  const settle = () => sleep(imageDelay * 6 + 20);
  try {
    s.check('prewarm is exported', typeof api.prewarm === 'function' && typeof api.setOnDeviceTuning === 'function');

    // 1. Focus only: models loaded inside the queue, once.
    let cancel = api.prewarm({ feature: 'breed', species: 'dog' });
    await settle();
    s.check('focus prewarm(breed) loads gate + breed models', count('load:cat_dog_detection') === 1 && count('load:pet_breed') === 1
      && count('image:') === 0, log.join(' '));
    cancel();

    // 2. Picked photo: computed ahead; the scan call returns it without running again.
    stamps['file:///p1.jpg'] = '100:1';
    const fresh = strip(await api.detectBreed('dog', 'file:///p1.jpg'));
    log.length = 0;
    bump('file:///p1.jpg');
    cancel = api.prewarm({ feature: 'breed', species: 'Dog', uri: 'file:///p1.jpg' });
    await settle();
    s.check('picked photo: run started ahead of time', count('image:') === 2, log.join(' '));
    let res = await api.detectBreed(' dog', 'file:///p1.jpg');
    s.check('scan takes the prefetched result: no second run', count('image:') === 2 && res.prefetched === true, log.join(' '));
    s.check('prefetched result == a fresh run', canon(strip({ ...res, prefetched: undefined })) === canon({ ...fresh, prefetched: undefined })
      && res.ok === true, JSON.stringify(res).slice(0, 200));
    cancel(); // already taken: must not abort anything
    log.length = 0;
    res = await api.detectBreed('dog', 'file:///p1.jpg');
    s.check('taken once: the next scan runs normally', count('image:') === 2 && !res.prefetched);
    s.check('a normal scan gives the same result as the prefetched one', res.ok === true
      && canon(strip({ ...res, prefetched: undefined })) === canon({ ...fresh, prefetched: undefined }));

    // 2b. Refocus with the same, already scanned file: nothing is computed again
    //     (no CPU during the screen transition); the scan then runs normally.
    log.length = 0;
    cancel = api.prewarm({ feature: 'breed', species: 'dog', uri: 'file:///p1.jpg' });
    await settle();
    s.check('refocus after the scan (same file version): no background run', count('image:') === 0, log.join(' '));
    res = await api.detectBreed('dog', 'file:///p1.jpg');
    s.check('refocus after the scan: the tap runs normally', res.ok === true && !res.prefetched && count('image:') === 2, log.join(' '));
    cancel();
    log.length = 0;
    cancel = api.prewarm({ feature: 'eye', species: 'dog', uri: 'file:///p1.jpg' });
    await settle();
    s.check('another feature on the same file is still computed ahead', count('image:') === 2, log.join(' '));
    cancel();
    log.length = 0;
    bump('file:///p1.jpg');
    cancel = api.prewarm({ feature: 'breed', species: 'dog', uri: 'file:///p1.jpg' });
    await settle();
    s.check('a new version of the file is computed ahead again', count('image:') === 2, log.join(' '));
    cancel();
    stamps['file:///p1.jpg'] = '100:1';
    log.length = 0;
    res = await api.detectBreed('dog', 'file:///p1.jpg');
    cancel = api.prewarm({ feature: 'breed', species: 'dog', uri: 'file:///p1.jpg' });
    await settle();
    s.check('a normal scan (no prefetch) also marks the file version as shown', res.ok && count('image:') === 2, log.join(' '));
    cancel();
    failNext = (key) => key === 'pet_breed';
    bump('file:///p1.jpg');
    log.length = 0;
    res = await api.detectBreed('dog', 'file:///p1.jpg');
    cancel = api.prewarm({ feature: 'breed', species: 'dog', uri: 'file:///p1.jpg' });
    await settle();
    s.check('a scan that fell back does not block the prefetch', !res.ok && count('image:') === 4, log.join(' '));
    cancel();
    failNext = null;

    // 3. Scan pressed while the prefetch is still running: waits for it, one run.
    log.length = 0;
    imageDelay = 30;
    bump('file:///p1.jpg');
    cancel = api.prewarm({ feature: 'breed', species: 'dog', uri: 'file:///p1.jpg' });
    await sleep(15);
    res = await api.detectBreed('dog', 'file:///p1.jpg');
    s.check('scan during the prefetch: joins it (one run)', count('image:') === 2 && res.prefetched === true && res.ok, log.join(' '));
    cancel();
    imageDelay = 5;

    // 4. File changed after the prefetch: computed again.
    log.length = 0;
    bump('file:///p1.jpg');
    cancel = api.prewarm({ feature: 'breed', species: 'dog', uri: 'file:///p1.jpg' });
    await settle();
    stamps['file:///p1.jpg'] = '101:2';
    res = await api.detectBreed('dog', 'file:///p1.jpg');
    s.check('file changed since the prefetch: run again', count('image:') === 4 && !res.prefetched, log.join(' '));
    cancel();

    // 5. Cancel before the scan: aborted (no native call after the cancel), not reused.
    //    Eye runs its two models one after the other: the eye model must never start.
    log.length = 0;
    imageDelay = 30;
    bump('file:///p1.jpg');
    cancel = api.prewarm({ feature: 'eye', species: 'dog', uri: 'file:///p1.jpg' });
    await sleep(10);
    cancel();
    await sleep(60);
    s.check('cancelled prefetch: no native call after the cancel', count('image:cat_dog_detection') === 1
      && count('image:dog_eyes_disease') === 0, log.join(' '));
    res = await api.detectEyeDisease('dog', 'file:///p1.jpg');
    s.check('cancelled prefetch is not reused', !res.prefetched && res.ok, JSON.stringify(res).slice(0, 120));
    log.length = 0;
    bump('file:///p1.jpg');
    cancel = api.prewarm({ feature: 'breed', species: 'dog', uri: 'file:///p1.jpg' });
    await sleep(10);
    cancel();
    await sleep(60);
    const abortedRuns = count('image:');
    res = await api.detectBreed('dog', 'file:///p1.jpg');
    s.check('cancelled breed prefetch: only its two in-flight calls, not reused', abortedRuns === 2 && !res.prefetched && res.ok, log.join(' '));
    imageDelay = 5;

    // 6. A fallback is never reused.
    log.length = 0;
    failNext = (key) => key === 'pet_breed';
    bump('file:///p1.jpg');
    cancel = api.prewarm({ feature: 'breed', species: 'dog', uri: 'file:///p1.jpg' });
    await settle();
    res = await api.detectBreed('dog', 'file:///p1.jpg');
    s.check('prefetch ended in a fallback: the scan runs again', res.ok && !res.prefetched && count('image:') === 4, log.join(' '));
    cancel();

    // 7. Other species / other file / no stamp / switched off: not taken / not started.
    log.length = 0;
    bump('file:///p1.jpg');
    cancel = api.prewarm({ feature: 'breed', species: 'dog', uri: 'file:///p1.jpg' });
    await settle();
    res = await api.detectBreed('cat', 'file:///p1.jpg');
    s.check('different species: not taken', !res.prefetched && count('image:') === 4);
    cancel();
    log.length = 0;
    cancel = api.prewarm({ feature: 'breed', species: 'dog', uri: 'content://media/1' });
    await settle();
    s.check('no file stamp (content://): nothing computed ahead', count('image:') === 0);
    cancel();
    api.setOnDeviceTuning({ prefetch: false });
    log.length = 0;
    bump('file:///p1.jpg');
    cancel = api.prewarm({ feature: 'breed', species: 'dog', uri: 'file:///p1.jpg' });
    await settle();
    s.check('prefetch switched off: nothing computed ahead', count('image:') === 0);
    cancel();
    s.check('tuning flags', JSON.stringify(api.setOnDeviceTuning({ prefetch: true })) === JSON.stringify({ prefetch: true, overlapBreed: true, batchYamnet: true }));
    const savedStamp = state.native.fileStamp;
    delete state.native.fileStamp;
    log.length = 0;
    bump('file:///p1.jpg');
    cancel = api.prewarm({ feature: 'breed', species: 'dog', uri: 'file:///p1.jpg' });
    await settle();
    s.check('older build without fileStamp: nothing computed ahead', count('image:') === 0);
    cancel();
    state.native.fileStamp = savedStamp;

    // 8. Eye + emotion + document.
    stamps['file:///eye.jpg'] = '5:5';
    log.length = 0;
    const eyeFresh = strip(await api.detectEyeDisease('dog', 'file:///eye.jpg'));
    log.length = 0;
    bump('file:///eye.jpg');
    cancel = api.prewarm({ feature: 'eye', species: 'dog', uri: 'file:///eye.jpg' });
    await settle();
    res = await api.detectEyeDisease('Dog', 'file:///eye.jpg');
    s.check('eye: prefetched == fresh, one run', res.prefetched === true && canon({ ...strip(res), prefetched: undefined }) === canon({ ...eyeFresh, prefetched: undefined })
      && count('image:') === 2, log.join(' '));
    cancel();
    stamps['file:///rec.m4a'] = '7:7';
    log.length = 0;
    cancel = api.prewarm({ feature: 'emotion', species: 'Cat' });
    await settle();
    s.check('focus prewarm(emotion): audio models loaded + one zero warm-up run each',
      count('load:yamnet') === 1 && count('load:audio_head') === 1 && count('model:yamnet:15600') === 1 && count('model:audio_head:1024') === 1, log.join(' '));
    cancel();
    log.length = 0;
    cancel = api.prewarm({ feature: 'emotion', species: 'Cat' });
    await settle();
    s.check('second emotion focus: no second warm-up run', count('model:') === 0, log.join(' '));
    cancel();
    const emoFresh = strip(await api.detectEmotion('cat', 'file:///rec.m4a'));
    log.length = 0;
    bump('file:///rec.m4a');
    cancel = api.prewarm({ feature: 'emotion', species: 'Cat', uri: 'file:///rec.m4a' });
    await settle();
    res = await api.detectEmotion('Cat', 'file:///rec.m4a');
    s.check('emotion: prefetched == fresh, decoded once', res.prefetched === true && count('decode:') === 1
      && canon({ ...strip(res), prefetched: undefined }) === canon({ ...emoFresh, prefetched: undefined }), log.join(' '));
    cancel();
    log.length = 0;
    cancel = api.prewarm({ feature: 'document' });
    await settle();
    s.check('focus prewarm(document): text + pdf engines warmed, models kept', count('warmUp:text') === 1 && count('warmUp:pdf') === 1
      && count('unload:') === 0, log.join(' '));
    cancel();
    log.length = 0;
    cancel = api.prewarm({ feature: 'document' });
    await settle();
    s.check('engines warmed only once', count('warmUp:') === 0);
    cancel();
    stamps['file:///doc.jpg'] = '9:9';
    const docFresh = strip(await api.extractDocument('file:///doc.jpg', 'image/jpeg'));
    log.length = 0;
    bump('file:///doc.jpg');
    cancel = api.prewarm({ feature: 'document', uri: 'file:///doc.jpg', mimeType: 'image/jpeg' });
    await settle();
    res = await api.extractDocument('file:///doc.jpg', 'image/jpeg');
    s.check('document: prefetched == fresh, one OCR', res.prefetched === true && count('ocr:') === 1
      && canon({ ...strip(res), prefetched: undefined }) === canon({ ...docFresh, prefetched: undefined }), log.join(' '));
    cancel();
    log.length = 0;
    bump('file:///doc.jpg');
    cancel = api.prewarm({ feature: 'document', uri: 'file:///doc.jpg', mimeType: 'image/jpeg' });
    await settle();
    res = await api.extractDocument('file:///doc.jpg', 'application/pdf');
    s.check('document with another mime type: not taken', !res.prefetched);
    cancel();

    // 9. No warmUp capability -> no engine warm-up; unavailable / switched off -> no-op.
    caps = caps.filter((c) => c !== 'warmUp');
    const { warmUp } = state.native;
    log.length = 0;
    // (engines already warm; check with a fresh module state is not possible here, so only the switch-off paths)
    api.setOnDeviceEnabled(false);
    bump('file:///p1.jpg');
    cancel = api.prewarm({ feature: 'breed', species: 'dog', uri: 'file:///p1.jpg' });
    await settle();
    s.check('on-device switched off: prewarm is a no-op', log.length === 0 && typeof cancel === 'function');
    api.setOnDeviceEnabled(true);
    s.check('unknown feature: no-op', typeof api.prewarm({ feature: 'nope' }) === 'function');
    state.native.warmUp = warmUp;

    // 10. Background while prewarm is queued: everything still unloads afterwards.
    log.length = 0;
    imageDelay = 20;
    bump('file:///p1.jpg');
    cancel = api.prewarm({ feature: 'breed', species: 'dog', uri: 'file:///p1.jpg' });
    for (const [, cb] of state.appStateListeners) cb('background');
    await sleep(200);
    s.check('background after a prewarm: all models unloaded once the queue drains', live.size === 0, JSON.stringify([...live.values()]));
    for (const [, cb] of state.appStateListeners) cb('active');
    res = await api.detectBreed('dog', 'file:///p1.jpg');
    s.check('result computed before going to the background is still taken', res.prefetched === true && res.ok, JSON.stringify(res).slice(0, 120));
    cancel();
    imageDelay = 5;
  } finally {
    restore();
  }
}

// ── e) the screen hook ───────────────────────────────────────────────────────
async function hookChecks(s) {
  const babel = require(path.join(FRONTEND, 'node_modules/@babel/core'));
  const cjsPlugin = path.join(FRONTEND, 'node_modules/@babel/plugin-transform-modules-commonjs');
  const file = path.join(FRONTEND, 'src', 'hooks', 'useOnDeviceAi.js');
  const calls = [];
  let focused = true;
  const enabledSetting = '0'; // a stale "off" from an old build: must be ignored
  const removed = [];
  const effects = [];
  const ondevice = {
    isOnDeviceAvailable: () => true,
    prewarm: (opts) => {
      const id = calls.length;
      calls.push({ opts, cancelled: false });
      return () => { calls[id].cancelled = true; };
    },
  };
  const stubs = {
    react: {
      useState: (v) => [typeof v === 'function' ? v() : v, () => {}],
      useEffect: (fn, deps) => effects.push({ fn, deps }),
    },
    '@react-native-async-storage/async-storage': { __esModule: true, default: { getItem: async () => enabledSetting, setItem: async () => {}, removeItem: async (k) => { removed.push(k); } } },
    '@react-navigation/native': { useIsFocused: () => focused },
    '../ondevice': ondevice,
  };
  const { code } = babel.transformSync(fs.readFileSync(file, 'utf8'), { filename: file, babelrc: false, configFile: false, plugins: [cjsPlugin] });
  const m = new Module(file, module);
  m.filename = file;
  m.require = (req) => {
    if (Object.prototype.hasOwnProperty.call(stubs, req)) return stubs[req];
    throw new Error(`unexpected require ${req}`);
  };
  const hadDev = Object.prototype.hasOwnProperty.call(global, '__DEV__');
  global.__DEV__ = false;
  try {
    m._compile(code, file);
  } finally {
    if (!hadDev) delete global.__DEV__;
  }
  const hook = m.exports.useOnDevicePrewarm;
  s.check('useOnDevicePrewarm exported', typeof hook === 'function');
  if (typeof hook !== 'function') return;
  // Minimal effect runner: render, run the effect, return its cleanup.
  const render = (props) => {
    effects.length = 0;
    hook(props);
    const e = effects[effects.length - 1];
    return e.fn();
  };
  let cleanup = render({ feature: 'breed', species: 'dog', uri: 'file:///a.jpg' });
  await sleep(5);
  s.check('focused (stale stored off ignored): prewarm called with the screen\'s values', calls.length === 1
    && canon(calls[0].opts) === canon({ feature: 'breed', species: 'dog', uri: 'file:///a.jpg', mimeType: undefined }), JSON.stringify(calls));
  s.check('legacy settings:onDeviceAi removed', removed.includes('settings:onDeviceAi'), JSON.stringify(removed));
  if (typeof cleanup === 'function') cleanup();
  s.check('cleanup (blur / new file / unmount) cancels it', calls[0].cancelled === true);
  cleanup = render({ feature: 'breed', species: 'dog', uri: null });
  if (typeof cleanup === 'function') cleanup();
  await sleep(5);
  s.check('cleanup before the setting is read: prewarm never starts', calls.length === 1);
  focused = false;
  cleanup = render({ feature: 'breed', species: 'dog', uri: 'file:///a.jpg' });
  await sleep(5);
  s.check('not focused: nothing', calls.length === 1 && cleanup === undefined);
  focused = true;
  cleanup = render({ feature: 'document', uri: 'file:///d.pdf', mimeType: 'application/pdf', enabled: false });
  await sleep(5);
  s.check('enabled: false: nothing', calls.length === 1);
  cleanup = render({ feature: 'emotion', species: 'Cat' });
  await sleep(5);
  s.check('focus only, no uri: prewarm', calls.length === 2 && calls[1].opts.uri === undefined);
  if (typeof cleanup === 'function') cleanup();
  s.check('hook deps cover every input', canon(effects[effects.length - 1].deps) === canon([true, true, 'emotion', 'Cat', undefined, undefined, undefined]));
  cleanup = render({ feature: 'document', uri: 'file:///m.jpg', mimeType: 'image/jpeg', dateOrder: 'mdy' });
  await sleep(5);
  s.check('dateOrder is a dep and reaches prewarm', calls.length === 3 && calls[2].opts.dateOrder === 'mdy'
    && canon(effects[effects.length - 1].deps) === canon([true, true, 'document', undefined, 'file:///m.jpg', 'image/jpeg', 'mdy']), JSON.stringify(calls[2] && calls[2].opts));
  if (typeof cleanup === 'function') cleanup();
  ondevice.isOnDeviceAvailable = () => false;
  cleanup = render({ feature: 'breed', species: 'dog', uri: 'file:///b.jpg' });
  await sleep(5);
  s.check('unsupported build/device: nothing', calls.length === 3);
  if (typeof cleanup === 'function') cleanup();
  ondevice.isOnDeviceAvailable = () => true;
  s.check('no user setting exported', ['getOnDeviceAiEnabled', 'setOnDeviceAiEnabled', 'useOnDeviceAiSetting', 'default']
    .every((k) => !(k in m.exports)));
}

module.exports = async function speedSuite() {
  const s = new Suite('speed');
  await overlapChecks(s);
  await batchChecks(s);
  await cancelChecks(s);
  await prewarmChecks(s);
  await hookChecks(s);
  return s;
};
