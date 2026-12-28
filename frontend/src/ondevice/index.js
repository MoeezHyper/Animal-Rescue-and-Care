// On-device AI: public API used by the AI and OCR screens.
//
//   isOnDeviceAvailable()                    -> boolean
//   detectEmotion(species, audioUri)         -> Promise<Result>   (/predict/emotion/<species>)
//   detectEyeDisease(species, imageUri)      -> Promise<Result>   (/predict/eye-disease/<species>)
//   detectBreed(species | undefined, uri)    -> Promise<Result>   (/predict/breed[/<species>])
//   extractDocument(uri, mimeType, opts?)    -> Promise<Result>   (/ocr/extract)
//       opts.dateOrder 'mdy' reads 03/04/2026 as 4 March (default 'dmy')
//   holdModels()                             -> release()  keep models while a picker is open
//   prewarm({feature, species, uri, mimeType, dateOrder}) -> cancel()  screen focus / picked file:
//       loads the feature's models / OCR engines ahead of time and, once a file
//       is picked, computes its result in the background so the scan button
//       gets it at once (same computation, so the same result; see below)
//
// Result (see results.js):
//   { ok: true, result, engine: 'device', timings }
//     `result` is the JSON the backend stores.
//   { ok: false, code, message, userError, fallback, status?, body? }
//     userError -> the file was rejected: show the message
//     fallback  -> this phone couldn't do it: ask the user to try again (src/api)
//
// Never throws. Calls are serialised (one inference at a time) and each run is
// bounded by a time limit that turns into a `fallback` result, so a slow device never
// strands a user (runner.js).
import { AppState, Platform } from 'react-native';
import { getCapabilities, getNative } from './native.js';
import {
  FEATURE_MODELS,
  getForest,
  getModelHandle,
  getModelMeta,
  retainFeatureModels,
  unloadAllModels,
} from './models.js';
import {
  pipelineTuning,
  runAudioSpecies,
  runBreed,
  runEmotion,
  runEyeDisease,
  runImageSpecies,
} from './pipelines.js';
import { YAMNET_WINDOW } from './audio.js';
import { runDocument } from './ocr/document.js';
import { fallbackResult } from './results.js';
import { abortableNative, createCancelToken, createRunner } from './runner.js';

// Generous per-run limits (the first call also copies + loads the model files).
// The clock starts when the run starts, not while it waits in the queue.
// EXPO_PUBLIC_ONDEVICE_TIME_SCALE stretches them for the iOS emulator test build
// (ios-ipa.yml), whose CPU is emulated; unset (x1) everywhere else.
const TIME_SCALE = Math.max(1, Number(process.env.EXPO_PUBLIC_ONDEVICE_TIME_SCALE) || 1);
const TIMEOUT_MS = { image: 45000 * TIME_SCALE, audio: 60000 * TIME_SCALE, document: 120000 * TIME_SCALE };

let enabled = true;

/** Runtime switch (e.g. a "Run AI on this device" setting). Default on. */
export function setOnDeviceEnabled(value) {
  enabled = value !== false;
}

export const isOnDeviceEnabled = () => enabled;

/** True when the native module is present (dev/release builds, not Expo Go / web) and enabled. */
export function isOnDeviceAvailable() {
  if (!enabled || Platform.OS === 'web') return false;
  return getNative() !== null;
}

// getHandle uses the real module: finishing a model load is harmless (and
// cached), whereas the pipeline's own native calls stop once it times out.
function makeDeps(native, control) {
  return {
    native: abortableNative(native, control),
    getHandle: (key) => getModelHandle(native, key),
    getForest,
    meta: getModelMeta(),
    capabilities: getCapabilities(native),
  };
}

// One inference at a time: TFLite interpreters and the OCR engines are not
// meant to be driven concurrently, and the phone gains nothing from it. Each
// run gets its own time limit, which turns into a fallback (see runner.js).
const runQueued = createRunner({ timeouts: TIMEOUT_MS });

// Memory: when the app goes to the background every model is unloaded (queued,
// so a run in progress finishes first); they reload lazily on the next run.
// Exception: the system photo / file picker and the camera app also send this
// app to the background. A screen opening one holds the models (holdModels),
// otherwise every scan picked from the gallery would reload its models first
// (~1-2 s). A delayed unload is not an option: JS timers are paused while an
// Android app is in the background.
let appStateHooked = false;
let modelHolds = 0;

/**
 * Keep the loaded models through the next trip to the background (e.g. while
 * a picker is open). Returns release(); call it when the picker returns.
 */
export function holdModels() {
  modelHolds += 1;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    modelHolds -= 1;
  };
}

function hookAppState(native) {
  if (appStateHooked || !AppState || typeof AppState.addEventListener !== 'function') return;
  appStateHooked = true;
  AppState.addEventListener('change', (state) => {
    if (state === 'background' && modelHolds === 0) runQueued('maintenance', () => unloadAllModels(native));
  });
}

/**
 * Shared entry: availability check, serialisation, timeout, no throws.
 * `feature` (FEATURE_MODELS key): before the run starts, models of other
 * features are unloaded (the species gate stays). `cancelToken`: see runner.js.
 */
function run(kind, feature, pipeline, cancelToken) {
  const native = isOnDeviceAvailable() ? getNative() : null;
  if (!native) return Promise.resolve(fallbackResult('E_UNAVAILABLE', 'On-device AI is not available.'));
  hookAppState(native);
  return runQueued(kind, async (control) => {
    await retainFeatureModels(native, feature);
    return pipeline(makeDeps(native, control));
  }, cancelToken);
}

const eyeFeature = (species) => (String(species || '').trim().toLowerCase() === 'cat' ? 'eyeCat' : 'eyeDog');

// ─── Results computed ahead of time (prefetch) ──────────────────────────────
//
// Once a screen has a picked photo / recording / document, prewarm() starts the
// very run its scan button would start, with the same arguments, through the
// same queue. When the button is pressed, the public function below finds that
// run and returns its result instead of starting it again. It is the same
// computation on the same file, so the result is the same (the pipelines are
// deterministic: identical raw tensors run after run, cold or warm).
// Guards:
//   - the key is the function + its exact arguments (species compared after the
//     same trim/lower-case the pipelines apply);
//   - the file must be unchanged: native fileStamp() (size + mtime) is taken
//     when the run is started and must match when the result is taken. Files
//     without a stamp (content:// URIs, builds without fileStamp) are never
//     prefetched;
//   - a result is taken once; a fallback (timeout, cancel, native error) is
//     never reused - the scan then runs normally;
//   - cancel() (the screen loses focus, another file is picked) aborts the
//     run unless the scan button already took it.

/** Runtime switches for A/B measurements (results are identical either way). */
const tuning = { prefetch: true };

/**
 * Speed switches: { prefetch, overlapBreed, batchYamnet } (all default true).
 * For measurements only; results are the same with any combination.
 */
export function setOnDeviceTuning(values = {}) {
  for (const key of Object.keys(values)) {
    if (key in tuning) tuning[key] = values[key] !== false;
    else if (key in pipelineTuning) pipelineTuning[key] = values[key] !== false;
  }
  return getOnDeviceTuning();
}

export const getOnDeviceTuning = () => ({ ...tuning, ...pipelineTuning });

const MAX_PREFETCHED = 2;
const prefetched = new Map(); // key -> { key, stamp, token, promise, taken }

// Results already handed to a scan (key -> stamp). A screen that keeps its
// photo shown after the scan prewarms again when it regains focus (e.g. back
// from the history page); computing the same scan again then would only cost
// CPU during the screen transition. The next tap simply runs normally.
const MAX_CONSUMED = 16;
const consumed = new Map();

function markConsumed(key, stamp) {
  consumed.delete(key);
  consumed.set(key, stamp);
  while (consumed.size > MAX_CONSUMED) consumed.delete(consumed.keys().next().value);
}

function fileStampOf(native, uri) {
  try {
    if (!uri || typeof native.fileStamp !== 'function') return null;
    const stamp = native.fileStamp(String(uri));
    return typeof stamp === 'string' && stamp ? stamp : null;
  } catch {
    return null;
  }
}

const normArg = (value) => (value == null ? '' : String(value).trim().toLowerCase());
const prefetchKey = (fn, species, uri, extra) => JSON.stringify([fn, normArg(species), String(uri), extra == null ? '' : String(extra)]);

function dropPrefetch(entry) {
  if (prefetched.get(entry.key) === entry) prefetched.delete(entry.key);
  if (!entry.taken) entry.token.cancel();
}

/** Start `start(token)` ahead of time under `key` (replaces a stale entry). */
function startPrefetch(native, key, uri, start) {
  const stamp = fileStampOf(native, uri);
  if (!stamp) return null;
  if (consumed.get(key) === stamp) return null; // this exact scan was already shown
  const existing = prefetched.get(key);
  if (existing && existing.stamp === stamp) return existing;
  if (existing) dropPrefetch(existing);
  const token = createCancelToken();
  const entry = { key, stamp, token, promise: null, taken: false };
  entry.promise = start(token);
  prefetched.set(key, entry);
  while (prefetched.size > MAX_PREFETCHED) dropPrefetch(prefetched.values().next().value);
  return entry;
}

const reusable = (res) => Boolean(res && (res.ok === true || res.userError === true));

/**
 * The public entry points: take a matching prefetched run if there is one,
 * otherwise run now. `start(token?)` starts the run.
 */
function runOrTake(fn, species, uri, extra, start) {
  const native = tuning.prefetch && isOnDeviceAvailable() ? getNative() : null;
  if (!native) return start();
  const key = prefetchKey(fn, species, uri, extra);
  // A scan run now: remember it (see `consumed`) once it produced a result.
  const runNow = () => {
    const stamp = fileStampOf(native, uri);
    return start().then((res) => {
      if (stamp && reusable(res) && fileStampOf(native, uri) === stamp) markConsumed(key, stamp);
      return res;
    });
  };
  const entry = prefetched.get(key);
  if (!entry) return runNow();
  prefetched.delete(entry.key);
  if (fileStampOf(native, uri) !== entry.stamp) {
    entry.token.cancel(); // the file changed since: compute it again
    return runNow();
  }
  entry.taken = true;
  return entry.promise.then((res) => {
    if (!reusable(res)) return runNow();
    markConsumed(entry.key, entry.stamp);
    return { ...res, prefetched: true };
  });
}

const breedRun = (species, imageUri) => (token) =>
  run('image', 'breed', (deps) => runBreed(deps, species, imageUri), token);
const eyeRun = (species, imageUri) => (token) =>
  run('image', eyeFeature(species), (deps) => runEyeDisease(deps, species, imageUri), token);
const emotionRun = (species, audioUri) => (token) =>
  run('audio', 'emotion', (deps) => runEmotion(deps, species, audioUri), token);
// Scanned date order: 'mdy' (month first) or the default 'dmy'. The caller
// passes it in (this module does not read the region setting).
const docDateOrder = (opts) => (opts && opts.dateOrder === 'mdy' ? 'mdy' : 'dmy');
// Prefetch key extra for a document: the mime type as before, plus the date
// order when it is not the default, so a day-first result is never reused
// for a month-first scan (or the other way round).
const docExtra = (mimeType, dateOrder) =>
  (dateOrder === 'mdy' ? (mimeType == null ? '' : String(mimeType)) + '|mdy' : mimeType);
const documentRun = (uri, mimeType, dateOrder) => (token) =>
  run('document', 'document', (deps) => runDocument(deps, uri, mimeType, { dateOrder }), token);

export const detectEmotion = (species, audioUri) =>
  runOrTake('emotion', species, audioUri, null, emotionRun(species, audioUri));

export const detectEyeDisease = (species, imageUri) =>
  runOrTake('eye', species, imageUri, null, eyeRun(species, imageUri));

export const detectBreed = (species, imageUri) =>
  runOrTake('breed', species, imageUri, null, breedRun(species, imageUri));

export const extractDocument = (uri, mimeType, opts) => {
  const dateOrder = docDateOrder(opts);
  return runOrTake('document', null, uri, docExtra(mimeType, dateOrder), documentRun(uri, mimeType, dateOrder));
};

/** Species gates on their own (used by the dev self-test). */
export const detectImageSpecies = (imageUri) =>
  run('image', 'imageSpecies', (deps) => runImageSpecies(deps, imageUri));

export const detectAudioSpecies = (audioUri) =>
  run('audio', 'emotion', (deps) => runAudioSpecies(deps, audioUri));

/** Unload every on-device model now (queued behind a run in progress). Never throws. */
export function releaseModels() {
  const native = isOnDeviceAvailable() ? getNative() : null;
  if (!native) return Promise.resolve(false);
  return runQueued('maintenance', () => unloadAllModels(native)).then(() => true, () => false);
}

// ─── Preloading (screen focus) ──────────────────────────────────────────────

const warmedHandles = new Set(); // audio interpreters already run once
const warmedEngines = new Set(); // 'text' / 'pdf' engines initialised (native warmUp)

/**
 * One inference on zeros right after an audio model is loaded, so the first
 * real window doesn't pay the interpreter's first-run set-up. The models are
 * stateless: later outputs are unchanged.
 */
async function warmAudioModels(native) {
  const plan = [
    ['yamnet', new Float32Array(YAMNET_WINDOW), [YAMNET_WINDOW]],
    ['audio_head', new Float32Array(1024), [1, 1024]],
  ];
  for (const [key, input, shape] of plan) {
    const handle = await getModelHandle(native, key);
    if (warmedHandles.has(handle)) continue;
    await native.runModel(handle, input, shape);
    warmedHandles.add(handle);
  }
}

async function warmEngines(native, kinds) {
  if (typeof native.warmUp !== 'function' || !getCapabilities(native).includes('warmUp')) return;
  for (const kind of kinds) {
    if (warmedEngines.has(kind)) continue;
    if ((await native.warmUp(kind)) === true) warmedEngines.add(kind);
  }
}

/** Models + engines of one screen, loaded inside the run queue (see prewarm). */
async function warmFeature(native, featureKey, species, token) {
  // Model features drop other features' models as their run would. The OCR
  // screen keeps them (it is also a records list; its scan run unloads them).
  if ((FEATURE_MODELS[featureKey] || []).length) await retainFeatureModels(native, featureKey);
  for (const key of FEATURE_MODELS[featureKey] || []) {
    if (token.cancelled) return;
    await getModelHandle(native, key);
  }
  if (featureKey === 'emotion') {
    const pet = normArg(species);
    for (const forest of pet === 'cat' || pet === 'dog' ? [pet] : ['cat', 'dog']) getForest(forest);
    if (!token.cancelled) await warmAudioModels(native);
  }
  if (featureKey === 'document' && !token.cancelled) await warmEngines(native, ['text', 'pdf']);
}

const FEATURE_KINDS = { breed: 'image', eye: 'image', emotion: 'audio', document: 'document' };

/**
 * Call when an AI scan screen gains focus, and again whenever its picked file
 * changes. Returns cancel(): call it when the screen loses focus / the file
 * changes (useOnDevicePrewarm in src/hooks/useOnDeviceAi.js does both).
 *   feature   'breed' | 'eye' | 'emotion' | 'document'
 *   species   the screen's pet type (same value its scan passes)
 *   uri       the picked file (optional): its result is computed now
 *   mimeType  document only (same value its scan passes)
 *   dateOrder document only: 'mdy' or 'dmy' (same value its scan passes)
 * Loading happens inside the run queue (never alongside an inference) and
 * follows the memory policy: other features' models are unloaded as a run of
 * this feature would, and the app going to the background still unloads all.
 * Never throws; a no-op when on-device AI is unavailable or switched off.
 */
export function prewarm({ feature, species, uri, mimeType, dateOrder } = {}) {
  const noop = () => {};
  try {
    const native = isOnDeviceAvailable() ? getNative() : null;
    if (!native || !FEATURE_KINDS[feature]) return noop;
    hookAppState(native);
    const featureKey = feature === 'eye' ? eyeFeature(species) : feature;
    const token = createCancelToken();
    runQueued('maintenance', () => (token.cancelled ? null : warmFeature(native, featureKey, species, token)))
      .catch(() => {});
    let entry = null;
    if (uri && tuning.prefetch) {
      const runs = {
        breed: () => breedRun(species, uri),
        eye: () => eyeRun(species, uri),
        emotion: () => emotionRun(species, uri),
        document: () => documentRun(uri, mimeType, docDateOrder({ dateOrder })),
      };
      entry = startPrefetch(native, prefetchKey(feature, feature === 'document' ? null : species, uri,
        feature === 'document' ? docExtra(mimeType, docDateOrder({ dateOrder })) : null), uri, runs[feature]());
    }
    return () => {
      token.cancel();
      if (entry) dropPrefetch(entry);
    };
  } catch {
    return noop;
  }
}

/**
 * Optionally preload a feature's models (e.g. when its screen opens) so the
 * first analysis is faster. feature: 'breed' | 'eyeCat' | 'eyeDog' | 'emotion'.
 * Resolves to true when everything loaded; never throws.
 */
export async function warmUp(feature) {
  const native = isOnDeviceAvailable() ? getNative() : null;
  const keys = FEATURE_MODELS[feature];
  if (!native || !keys) return false;
  hookAppState(native);
  try {
    // Loads only (no unloading here: a run of another feature may be using its
    // models right now; the next run of this feature drops them).
    await Promise.all(keys.map((key) => getModelHandle(native, key)));
    if (feature === 'emotion') {
      getForest('cat');
      getForest('dog');
    }
    return true;
  } catch {
    return false;
  }
}
