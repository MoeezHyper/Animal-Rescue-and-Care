'use strict';
// (2) YOLO parity. Raw TFLite outputs recorded in Python are fed through
// src/ondevice/vision.js + pipelines.js with a mocked native module. Expected
// values come from ultralytics' non_max_suppression/scale_boxes and from
// app.py's endpoint functions.
//   fixtures/vision.json.gz       legacy square letterbox (tools/gen_fixtures.py);
//                                 still the path for single-shape model files
//   fixtures/vision_rect.json.gz  the server's rect letterbox (LetterBox auto=True,
//                                 stride 32) + multi-shape signatures
//                                 (tools/gen_rect_fixtures.py)
// plus letterboxPlan() against ultralytics' LetterBox geometry for 687 sizes
// (the JVM test's plans.json) and the capability / geometry-mismatch fallbacks.
const fs = require('fs');
const path = require('path');
const { ASSETS, FRONTEND, Suite, canon, diff, f32, importSrc, readJson, readJsonGz } = require('../lib/util');

/** Rebuild the full [1, C, N] tensor from the sparse fixture columns. */
function denseTensor(t) {
  const [, c, n] = t.shape;
  const out = new Float32Array(c * n);
  const vals = f32(t.values);
  t.anchors.forEach((a, i) => {
    for (let k = 0; k < c; k++) out[k * n + a] = vals[i * c + k];
  });
  return out;
}

function compareDetections(got, exp) {
  if (got.length !== exp.length) return `count ${got.length} != ${exp.length}`;
  for (let i = 0; i < exp.length; i++) {
    const [cls, conf, box] = exp[i];
    const g = got[i];
    if (g.cls !== cls) return `#${i} cls ${g.cls} != ${cls}`;
    if (g.conf !== conf) return `#${i} conf ${g.conf} != ${conf}`;
    for (let k = 0; k < 4; k++) if (Math.abs(g.box[k] - box[k]) > 1e-3) return `#${i} box ${g.box} != ${box}`;
  }
  return null;
}

/** Compare a pipeline Result with app.py's outcome ({ok,result} | {ok:false,status,body}). */
function compareOutcome(res, exp) {
  if (exp.ok) {
    if (!res.ok) return `expected success, got ${res.code}: ${res.message}`;
    if (res.engine !== 'device') return 'engine != device';
    if (canon(res.result) !== canon(exp.result)) return diff(res.result, exp.result) || 'key order';
    return null;
  }
  if (res.ok) return `expected ${exp.body.code}, got success ${canon(res.result).slice(0, 120)}`;
  if (!res.userError || res.fallback) return `expected user error, got ${res.code} (fallback=${res.fallback}) ${res.message}`;
  if (res.status !== exp.status) return `status ${res.status} != ${exp.status}`;
  if (res.code !== exp.body.code || res.message !== exp.body.message) return `code/message ${res.code}: ${res.message}`;
  if (canon(res.body) !== canon(exp.body)) return diff(res.body, exp.body) || 'body key order';
  return null;
}

module.exports = async function visionSuite() {
  const s = new Suite('vision');
  const fx = readJsonGz(path.join(__dirname, '..', 'fixtures', 'vision.json.gz'));
  const V = await importSrc('vision.js');
  const { runBreed, runEyeDisease, runImageSpecies } = await importSrc('pipelines.js');
  const { createModelMeta } = await importSrc('modelMeta.js');

  // Metadata: the real models.json when it exists (also checks it), else one
  // built from the fixture (labels + sizes of the exported models).
  const metaJsonPath = path.join(ASSETS, 'models.json');
  let metaJson;
  if (fs.existsSync(metaJsonPath)) {
    metaJson = readJson(metaJsonPath);
    const meta = createModelMeta(metaJson);
    for (const key of Object.keys(fx.sizes)) {
      s.check(`models.json inputSize ${key}`, meta.inputSize(key, null) === fx.sizes[key],
        `${meta.inputSize(key, null)} != ${fx.sizes[key]}`);
      if (key === 'pet_breed' || key === 'cat_dog_detection') {
        s.check(`models.json labels ${key}`, canon(meta.labels(key, null)) === canon(fx.names[key]),
          canon(meta.labels(key, null)));
      }
    }
  } else {
    s.skip('models.json cross-check', 'assets/models/models.json not generated yet');
    metaJson = { models: Object.keys(fx.sizes).map((k) => ({ key: k, inputSize: fx.sizes[k], names: { ...fx.names[k] } })) };
  }
  const fullMeta = createModelMeta(metaJson);
  // The legacy fixture was recorded with the square letterbox: run it through the
  // single-shape (square) path whatever the bundled models.json says.
  const meta = { ...fullMeta, letterboxAuto: () => false };

  // ── decodeDetections vs ultralytics, per case / model / conf ──
  for (const [id, c] of Object.entries(fx.cases)) {
    for (const [tag, exp] of Object.entries(c.detections)) {
      const [key, conf] = tag.split('@');
      const t = c.tensors[key];
      const got = V.decodeDetections(denseTensor(t), t.shape, {
        inputSize: fx.sizes[key], numClasses: fx.names[key].length, conf: Number(conf), letterbox: t.letterbox,
      });
      const d = compareDetections(got, exp);
      s.check(`decode ${id} ${tag}`, !d, d);
    }
  }
  // Dense, heavily overlapping candidates (NMS ordering + suppression).
  for (const dc of fx.dense.cases) {
    const got = V.decodeDetections(denseTensor(fx.dense), fx.dense.shape, {
      inputSize: 640, numClasses: 23, conf: dc.conf, letterbox: fx.dense.letterbox,
    });
    const d = compareDetections(got, dc.expected);
    s.check(`dense NMS conf=${dc.conf} (${dc.expected.length} boxes)`, !d, d);
  }
  // Transposed layout [1, N, C] decodes the same.
  {
    const c = fx.cases.syn_mixed || Object.values(fx.cases)[0];
    const t = c.tensors.pet_breed;
    const [, ch, n] = t.shape;
    const dense = denseTensor(t);
    const tr = new Float32Array(dense.length);
    for (let k = 0; k < ch; k++) for (let a = 0; a < n; a++) tr[a * ch + k] = dense[k * n + a];
    const got = V.decodeDetections(tr, [1, n, ch], { inputSize: 640, numClasses: 23, conf: 0.15, letterbox: t.letterbox });
    const d = compareDetections(got, c.detections['pet_breed@0.15']);
    s.check('decode transposed [1,N,C] layout', !d, d);
  }

  // ── full pipelines with a mocked native module vs app.py payloads ──
  for (const [id, c] of Object.entries(fx.cases)) {
    const calls = [];
    const native = {
      loadModel: async (uri) => uri,
      runImageModel: async (handle, imageUri, opts) => {
        calls.push(handle);
        const t = c.tensors[handle];
        if (!t) throw Object.assign(new Error(`no tensor for ${handle}`), { code: 'E_MODEL' });
        if (opts.size !== fx.sizes[handle]) throw new Error(`size ${opts.size} for ${handle}`);
        // Alternate number[] / Float32Array outputs: the JS side must accept both.
        const out = denseTensor(t);
        return { output: calls.length % 2 ? out : Array.from(out), shape: t.shape, ...t.letterbox };
      },
    };
    const deps = { native, getHandle: async (key) => key, getForest: () => null, meta };
    const runs = {
      eye_cat: () => runEyeDisease(deps, 'cat', `file:///${id}.jpg`),
      eye_dog: () => runEyeDisease(deps, 'dog', `file:///${id}.jpg`),
      breed_cat: () => runBreed(deps, 'cat', `file:///${id}.jpg`),
      breed_dog: () => runBreed(deps, 'dog', `file:///${id}.jpg`),
      breed_any: () => runBreed(deps, undefined, `file:///${id}.jpg`),
    };
    for (const [name, fn] of Object.entries(runs)) {
      const res = await fn();
      const d = compareOutcome(res, c.expected[name]);
      s.check(`pipeline ${id} ${name}`, !d, d);
    }
    const gate = await runImageSpecies(deps, `file:///${id}.jpg`);
    s.check(`species gate ${id}`, gate.ok && typeof gate.result.detected_species === 'string');
  }

  // ── failure mapping ──
  const failing = (err) => ({
    native: { loadModel: async (u) => u, runImageModel: async () => { throw err; } },
    getHandle: async (k) => k, getForest: () => null, meta,
  });
  let r = await runBreed(failing(Object.assign(new Error('bad image'), { code: 'E_IMAGE_DECODE' })), 'dog', 'file:///x');
  s.check('image decode error -> fallback', !r.ok && r.fallback && !r.userError && r.code === 'E_IMAGE_DECODE');
  r = await runEyeDisease({ ...failing(new Error('x')), getHandle: async () => { throw Object.assign(new Error('load'), { code: 'E_MODEL' }); } }, 'cat', 'file:///x');
  s.check('model load error -> fallback', !r.ok && r.fallback && r.code === 'E_MODEL');
  r = await runEyeDisease(failing(new Error('x')), 'horse', 'file:///x');
  s.check('unsupported species -> fallback', !r.ok && r.fallback && r.code === 'E_ARGS');
  const huge = {
    native: { runImageModel: async () => ({ output: new Float32Array(6 * 8400), shape: [1, 6, 8400], ratio: 0.1, padX: 0, padY: 0, width: 12000, height: 9000 }) },
    getHandle: async (k) => k, getForest: () => null, meta,
  };
  r = await runBreed(huge, 'cat', 'file:///x');
  s.check('>100 MP image -> server message', !r.ok && r.userError && r.status === 400
    && r.message === 'Image is too large (12000x9000). Please upload a photo under 100 megapixels.');

  // Species argument: case-insensitive like the screens' route params ('Dog' -> dog filter).
  {
    const [id, c] = Object.entries(fx.cases).find(([, cc]) => cc.expected.breed_dog) || [];
    if (id) {
      const native = {
        runImageModel: async (handle) => {
          const t = c.tensors[handle];
          return { output: denseTensor(t), shape: t.shape, ...t.letterbox };
        },
      };
      const deps = { native, getHandle: async (key) => key, getForest: () => null, meta };
      const res = await runBreed(deps, ' Dog ', `file:///${id}.jpg`);
      const d = compareOutcome(res, c.expected.breed_dog);
      s.check('species "Dog" behaves like "dog"', !d, d);
    }
  }

  // ── rect letterbox: geometry vs ultralytics LetterBox ──
  const plansPath = path.join(FRONTEND, 'modules', 'ondevice-ai', 'android', 'src', 'test', 'resources', 'rect', 'plans.json');
  if (fs.existsSync(plansPath)) {
    const plans = readJson(plansPath);
    let bad = null;
    for (const p of plans) {
      const [th, tw] = p.target ? p.target : [p.imgsz, p.imgsz];
      const g = V.letterboxPlan(p.w, p.h, th, tw, { auto: !p.target, stride: 32 });
      if (g.inputWidth !== p.W || g.inputHeight !== p.H || g.resizedWidth !== p.newW || g.resizedHeight !== p.newH
        || g.padLeft !== p.left || g.padTop !== p.top || g.signature !== `h${p.H}_w${p.W}`) {
        bad = `${p.w}x${p.h}@${p.imgsz}${p.target ? ` target ${p.target}` : ''}: ${JSON.stringify(g)} vs ${JSON.stringify(p)}`;
        break;
      }
    }
    s.check(`letterboxPlan == ultralytics LetterBox (${plans.length} sizes)`, !bad, bad);
  } else {
    s.skip('letterboxPlan vs ultralytics', 'plans.json missing (ai-services/mobile_export/make_native_fixtures.py)');
  }
  // Every rect shape of every model is a signature of the bundled multi-shape file.
  if (metaJson && metaJson.models && !Array.isArray(metaJson.models)) {
    for (const [key, size] of Object.entries(fx.sizes)) {
      if (!fullMeta.letterboxAuto(key)) {
        s.check(`models.json ${key} is multi-shape (letterbox rect)`, false, 'single-shape model file');
        continue;
      }
      const sigs = new Set(fullMeta.signatures(key));
      const missing = [];
      for (let w = 1; w <= 4 * size; w += 7) {
        const g = V.letterboxPlan(w, size, size, size, { auto: true, stride: fullMeta.stride(key) });
        const g2 = V.letterboxPlan(size, w, size, size, { auto: true, stride: fullMeta.stride(key) });
        for (const sig of [g.signature, g2.signature]) if (!sigs.has(sig)) missing.push(sig);
      }
      s.check(`models.json ${key}: ${sigs.size} signatures cover every letterbox shape`,
        missing.length === 0 && sigs.size === 2 * (size / 32) - 1, missing.slice(0, 5).join(','));
    }
  }

  // ── rect letterbox: decode + full pipelines vs ultralytics / app.py ──
  const rectPath = path.join(__dirname, '..', 'fixtures', 'vision_rect.json.gz');
  if (!fs.existsSync(rectPath)) {
    s.skip('rect fixtures', 'fixtures/vision_rect.json.gz missing (tools/gen_rect_fixtures.py)');
  } else {
    const rx = readJsonGz(rectPath);
    const rectMeta = createModelMeta({
      models: Object.fromEntries(Object.entries(rx.sizes).map(([k, size]) => [k, {
        inputSize: size, labels: rx.names[k], letterbox: 'rect', stride: 32,
      }])),
    });
    const nativeOut = (t) => ({
      output: denseTensor(t), shape: t.shape, ratio: t.geometry.ratio, padX: t.geometry.padX, padY: t.geometry.padY,
      width: t.geometry.preparedWidth, height: t.geometry.preparedHeight, inputSize: t.geometry.inputSize,
      inputWidth: t.geometry.inputWidth, inputHeight: t.geometry.inputHeight,
      resizedWidth: t.geometry.resizedWidth, resizedHeight: t.geometry.resizedHeight,
      preparedWidth: t.geometry.preparedWidth, preparedHeight: t.geometry.preparedHeight,
      letterbox: 'rect', signature: t.geometry.signature,
    });
    let geoBad = null;
    for (const [id, c] of Object.entries(rx.cases)) {
      for (const [key, t] of Object.entries(c.tensors)) {
        const g = t.geometry;
        const plan = V.letterboxPlan(g.preparedWidth, g.preparedHeight, g.inputSize, g.inputSize, { auto: true, stride: 32 });
        if (plan.signature !== g.signature || plan.padLeft !== g.padX || plan.padTop !== g.padY) {
          geoBad = geoBad || `${id} ${key}: ${plan.signature} vs ${g.signature}`;
        }
      }
      for (const [tag, exp] of Object.entries(c.detections)) {
        const [key, conf] = tag.split('@');
        const t = c.tensors[key];
        const got = V.decodeDetections(denseTensor(t), t.shape, {
          inputSize: rx.sizes[key], numClasses: rx.names[key].length, conf: Number(conf), letterbox: nativeOut(t),
        });
        const d = compareDetections(got, exp);
        s.check(`rect decode ${id} ${tag} (${t.geometry.signature})`, !d, d);
      }
      const seen = [];
      const native = {
        runImageModel: async (handle, imageUri, opts) => {
          seen.push(opts);
          const t = c.tensors[handle];
          if (!t) throw Object.assign(new Error(`no tensor for ${handle}`), { code: 'E_MODEL' });
          if (opts.size !== rx.sizes[handle] || opts.auto !== true || opts.stride !== 32) {
            throw Object.assign(new Error(`options ${JSON.stringify(opts)} for ${handle}`), { code: 'E_MODEL' });
          }
          return nativeOut(t);
        },
      };
      const deps = { native, getHandle: async (key) => key, getForest: () => null, meta: rectMeta, capabilities: ['rectLetterbox', 'multiShapeModels', 'unloadModel'] };
      const runs = {
        eye_cat: () => runEyeDisease(deps, 'cat', `file:///${id}.jpg`),
        eye_dog: () => runEyeDisease(deps, 'dog', `file:///${id}.jpg`),
        breed_cat: () => runBreed(deps, 'cat', `file:///${id}.jpg`),
        breed_dog: () => runBreed(deps, 'dog', `file:///${id}.jpg`),
        breed_any: () => runBreed(deps, undefined, `file:///${id}.jpg`),
      };
      for (const [name, fn] of Object.entries(runs)) {
        const res = await fn();
        const d = compareOutcome(res, c.expected[name]);
        s.check(`rect pipeline ${id} ${name}`, !d, d);
      }
    }
    s.check('rect geometry: letterboxPlan == native/ultralytics geometry for every fixture', !geoBad, geoBad);

    // Fallbacks: an old native build (no multi-shape support) and a geometry mismatch.
    const [cid, c0] = Object.entries(rx.cases)[0];
    const okNative = { runImageModel: async (h) => nativeOut(c0.tensors[h]) };
    let r = await runBreed({ native: okNative, getHandle: async (k) => k, getForest: () => null, meta: rectMeta, capabilities: [] }, 'dog', `file:///${cid}.jpg`);
    s.check('multi-shape models + native without multiShapeModels -> E_UNAVAILABLE fallback',
      !r.ok && r.fallback && r.code === 'E_UNAVAILABLE', JSON.stringify(r).slice(0, 200));
    const skewed = { runImageModel: async (h) => ({ ...nativeOut(c0.tensors[h]), padY: nativeOut(c0.tensors[h]).padY + 1 }) };
    r = await runBreed({ native: skewed, getHandle: async (k) => k, getForest: () => null, meta: rectMeta, capabilities: ['multiShapeModels'] }, 'dog', `file:///${cid}.jpg`);
    s.check('native letterbox != server letterbox -> E_MODEL fallback', !r.ok && r.fallback && r.code === 'E_MODEL', JSON.stringify(r).slice(0, 200));
    const noGeo = { runImageModel: async (h) => { const o = nativeOut(c0.tensors[h]); delete o.inputWidth; return o; } };
    r = await runBreed({ native: noGeo, getHandle: async (k) => k, getForest: () => null, meta: rectMeta }, 'dog', `file:///${cid}.jpg`);
    s.check('rect model without geometry in the native result -> E_MODEL fallback', !r.ok && r.fallback && r.code === 'E_MODEL');
  }

  // scale_boxes geometry: the gain may be below the letterbox ratio when rounding lands on the stride.
  {
    const g = V.scaleBoxesGeometry(448, 640, 333, 500);
    s.check('scaleBoxesGeometry 500x333 -> 640x448', g.gain === Math.min(448 / 333, 640 / 500) && g.padX === 0 && g.padY === 11,
      JSON.stringify(g));
  }

  // ── small helpers ──
  s.check('formatBreedName', V.formatBreedName('dog_german_shepherd') === 'German Shepherd'
    && V.formatBreedName('korat-cat') === 'Korat' && V.formatBreedName('siberian-husky') === 'Siberian Husky'
    && V.formatBreedName('dog_shih_tzu') === 'Shih Tzu');
  s.check('detectBreedSpecies', V.detectBreedSpecies('korat-cat') === 'cat' && V.detectBreedSpecies('siberian-husky') === 'dog'
    && V.detectBreedSpecies('hotdog') === 'dog' && V.detectBreedSpecies('x') === 'unknown');
  return s;
};
