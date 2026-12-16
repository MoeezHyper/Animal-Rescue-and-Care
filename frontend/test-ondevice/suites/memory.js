'use strict';
// (9) Model memory policy through the public API (src/ondevice/index.js +
// models.js + runner.js createModelPool) with a mocked native module:
//   - a feature's models load lazily and stay loaded between its runs;
//   - starting another feature unloads the previous feature's models, but the
//     species gate (cat_dog_detection) stays;
//   - AppState 'background' unloads everything (queued behind a running run),
//     unless a picker holds the models (holdModels);
//   - releaseModels() unloads everything; models reload on the next run;
//   - multi-shape models + a native build without 'multiShapeModels' -> server.
// The real sources are transpiled with the app's Babel; react-native, expo-asset,
// the native module and the .tflite asset requires are stubbed (hooks removed
// when the suite ends).
const fs = require('fs');
const path = require('path');
const Module = require('module');
const { FRONTEND, Suite, readJson } = require('../lib/util');

const SRC = path.join(FRONTEND, 'src', 'ondevice');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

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
    'expo-asset': {
      Asset: {
        fromModule: (mod) => ({ downloadAsync: async () => {}, localUri: `file:///models/${mod}` }),
      },
    },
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
    const api = require(path.join(SRC, 'index.js'));
    const vision = require(path.join(SRC, 'vision.js'));
    return { api, vision, restore };
  } catch (e) {
    restore();
    throw e;
  }
}

module.exports = async function memorySuite() {
  const s = new Suite('memory');
  const meta = readJson(path.join(FRONTEND, 'assets', 'models', 'models.json'));
  const state = { native: null, appStateListeners: [] };
  const { api, vision, restore } = loadIndex(state);

  const loads = [];
  const unloads = [];
  const live = new Map(); // handle -> model key
  let next = 0;
  let caps = ['rectLetterbox', 'multiShapeModels', 'unloadModel'];
  const keyOf = (uri) => path.basename(uri, '.tflite');
  const imageGeometry = (key) => {
    const m = meta.models[key];
    const size = m.inputSize;
    const rect = m.letterbox === 'rect';
    const p = vision.letterboxPlan(640, 480, size, size, { auto: rect, stride: m.stride || 32 });
    const n = (p.inputHeight / 8) * (p.inputWidth / 8) + (p.inputHeight / 16) * (p.inputWidth / 16)
      + (p.inputHeight / 32) * (p.inputWidth / 32);
    const c = 4 + m.labels.length;
    return {
      output: new Float32Array(c * n), shape: [1, c, n], ratio: p.ratio, padX: p.padLeft, padY: p.padTop,
      width: 640, height: 480, inputSize: size, inputWidth: p.inputWidth, inputHeight: p.inputHeight,
      resizedWidth: p.resizedWidth, resizedHeight: p.resizedHeight, preparedWidth: 640, preparedHeight: 480,
      letterbox: rect ? 'rect' : 'square', signature: p.signature,
    };
  };
  let imageDelay = 0;
  state.native = {
    isAvailable: () => true,
    capabilities: () => caps,
    loadModel: async (uri) => {
      const key = keyOf(uri);
      loads.push(key);
      const h = `h${++next}`;
      live.set(h, key);
      return h;
    },
    unloadModel: async (h) => {
      unloads.push(live.get(h) || `?${h}`);
      live.delete(h);
    },
    runImageModel: async (h) => {
      if (!live.has(h)) throw Object.assign(new Error(`handle ${h} not loaded`), { code: 'E_MODEL' });
      if (imageDelay) await sleep(imageDelay);
      return imageGeometry(live.get(h));
    },
    runModel: async (h) => {
      if (!live.has(h)) throw Object.assign(new Error(`handle ${h} not loaded`), { code: 'E_MODEL' });
      const key = live.get(h);
      return key === 'yamnet'
        ? { outputs: [{ data: new Float32Array(1024).fill(0.01), shape: [1, 1024] }] }
        : { outputs: [{ data: Float32Array.from([0.9, 0.05, 0.05]), shape: [1, 3] }] };
    },
    decodeAudio: async () => Float32Array.from({ length: 16000 * 2 }, (_, i) => 0.3 * Math.sin(i / 7)),
    recognizeText: async () => ({ width: 10, height: 10, lines: [] }),
    analyzePdf: async () => ({ pageCount: 0, truncated: false, pages: [] }),
  };
  const loadedKeys = () => [...live.values()].sort().join(',');
  const reset = () => { loads.length = 0; unloads.length = 0; };

  try {
    s.check('native mock is picked up', api.isOnDeviceAvailable() === true);

    // 1. warm-up loads a feature's models; a run of the same feature unloads nothing.
    s.check('warmUp(breed) loads gate + breed', (await api.warmUp('breed')) === true
      && loadedKeys() === 'cat_dog_detection,pet_breed', loadedKeys());
    reset();
    let r = await api.detectBreed('dog', 'file:///a.jpg');
    s.check('breed run returns a server-shaped result', r && typeof r.ok === 'boolean' && r.engine !== 'server', JSON.stringify(r).slice(0, 160));
    s.check('same feature again: nothing unloaded or reloaded', unloads.length === 0 && loads.length === 0,
      JSON.stringify({ loads, unloads }));

    // 2. switching to emotion drops the breed model, keeps the species gate.
    reset();
    r = await api.detectEmotion('cat', 'file:///a.wav');
    s.check('emotion run completes', r && typeof r.ok === 'boolean', JSON.stringify(r).slice(0, 160));
    s.check('switch breed -> emotion: pet_breed unloaded, gate kept', unloads.join(',') === 'pet_breed'
      && loadedKeys() === 'audio_head,cat_dog_detection,yamnet', JSON.stringify({ unloads, loaded: loadedKeys() }));

    // 3. eye (cat): audio models dropped; the gate is reused, not reloaded.
    reset();
    await api.warmUp('eyeCat');
    r = await api.detectEyeDisease('cat', 'file:///b.jpg');
    s.check('switch emotion -> eye: audio models unloaded, gate not reloaded',
      unloads.sort().join(',') === 'audio_head,yamnet' && !loads.includes('cat_dog_detection')
      && loadedKeys() === 'cat_dog_detection,cat_eyes_disease', JSON.stringify({ loads, unloads, loaded: loadedKeys() }));
    // eye (dog) drops the cat eye model.
    reset();
    await api.detectEyeDisease('dog', 'file:///b.jpg');
    s.check('switch eye cat -> eye dog: cat_eyes_disease unloaded', unloads.join(',') === 'cat_eyes_disease',
      JSON.stringify(unloads));

    // 4. App goes to the background: everything unloaded, after the running run finishes.
    reset();
    s.check('AppState listener registered once', state.appStateListeners.length === 1,
      String(state.appStateListeners.length));
    // 4a. A picker / the camera holds the models through its trip to the background.
    const release = api.holdModels();
    const release2 = api.holdModels();
    for (const [, cb] of state.appStateListeners) cb('background');
    await sleep(10);
    s.check('background while a picker holds the models: nothing unloaded', live.size > 0 && unloads.length === 0,
      JSON.stringify({ unloads, loaded: loadedKeys() }));
    for (const [, cb] of state.appStateListeners) cb('active');
    release();
    release(); // idempotent: must not release the other hold
    for (const [, cb] of state.appStateListeners) cb('background');
    await sleep(10);
    s.check('a second hold still keeps them (release is idempotent)', live.size > 0 && unloads.length === 0,
      JSON.stringify({ unloads, loaded: loadedKeys() }));
    for (const [, cb] of state.appStateListeners) cb('active');
    release2();
    // 4b. Without a hold: queued behind a running run, then everything unloaded.
    imageDelay = 30;
    const running = api.detectBreed('dog', 'file:///a.jpg');
    await sleep(5);
    for (const [, cb] of state.appStateListeners) cb('background');
    await sleep(5);
    s.check('background: a running run keeps its models', live.size > 0 && unloads.length === 0,
      JSON.stringify({ unloads, loaded: loadedKeys() }));
    await running;
    imageDelay = 0;
    await sleep(20);
    s.check('background: all models unloaded (gate included)', live.size === 0
      && unloads.includes('cat_dog_detection'), JSON.stringify({ unloads, loaded: loadedKeys() }));
    for (const [, cb] of state.appStateListeners) cb('active');
    await sleep(5);

    // 5. Reload on the next run.
    reset();
    await api.detectImageSpecies('file:///c.jpg');
    s.check('after background: the next run reloads lazily', loads.join(',') === 'cat_dog_detection', loads.join(','));

    // 6. releaseModels.
    reset();
    s.check('releaseModels() -> true and unloads everything', (await api.releaseModels()) === true && live.size === 0
      && unloads.join(',') === 'cat_dog_detection', JSON.stringify(unloads));

    // 7. Document runs need no TFLite model: they unload the image/audio models.
    await api.warmUp('emotion');
    reset();
    await api.extractDocument('file:///d.png', 'image/png');
    s.check('document run unloads the audio models (keeps nothing but the gate)',
      unloads.sort().join(',') === 'audio_head,yamnet', JSON.stringify(unloads));

    // 8. Native without unloadModel (older build): switching features still works.
    const savedUnload = state.native.unloadModel;
    delete state.native.unloadModel;
    await api.warmUp('breed');
    r = await api.detectEmotion('dog', 'file:///a.wav');
    s.check('native without unloadModel: runs still work', r && typeof r.ok === 'boolean' && r.code !== 'E_DEVICE',
      JSON.stringify(r).slice(0, 160));
    state.native.unloadModel = savedUnload;

    // 9. Multi-shape models need the native capability, else the server path.
    const multi = meta.models.pet_breed && meta.models.pet_breed.letterbox === 'rect';
    if (multi) {
      caps = [];
      r = await api.detectBreed('dog', 'file:///a.jpg');
      s.check('multi-shape models + native without multiShapeModels -> E_UNAVAILABLE fallback',
        !r.ok && r.fallback && r.code === 'E_UNAVAILABLE', JSON.stringify(r).slice(0, 160));
      caps = ['rectLetterbox', 'multiShapeModels', 'unloadModel'];
    } else {
      s.skip('capability fallback', 'bundled models.json is single-shape');
    }
  } finally {
    restore();
  }
  return s;
};
