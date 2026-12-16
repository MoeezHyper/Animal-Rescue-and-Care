// The four on-device pipelines, written against injected dependencies so the
// same code runs in the app (index.js wires the real native module + bundled
// models) and in the Node test harness (mocked module, recorded tensors).
//
//   deps = {
//     native,                       // OndeviceAi module (see native.js)
//     getHandle(key): Promise<any>, // loaded model handle (models.js)
//     getForest(species): object,   // RandomForest dump {classes, trees}
//     meta,                         // createModelMeta(models.json)
//   }
//
// Each pipeline replicates the matching app.py endpoint step for step and
// returns a Result (see results.js); it never throws.
import {
  AUDIO_CLASSIFIER_LABELS,
  BREED_CANDIDATE_CONF,
  CAT_DOG_DETECTION_CLASSES,
  CAT_EYE_DISEASE_CLASSES,
  DOG_EYE_DISEASE_CLASSES,
  MAX_AUDIO_SECONDS,
  MAX_IMAGE_PIXELS,
  PET_BREED_CLASSES,
  TARGET_SAMPLE_RATE,
  YOLO_DEFAULT_CONF,
} from './rules.js';
import {
  breedFromDetections,
  decodeDetections,
  eyeDiseaseFromDetections,
  imageSpeciesGate,
  letterboxPlan,
  speciesFromDetections,
} from './vision.js';
import {
  YAMNET_WINDOW,
  audioMismatch,
  emotionFromProbabilities,
  meanRows,
  nanToNum,
  preprocessCat,
  preprocessDog,
  rmsNormalize,
  speciesFromHead,
  validateWaveform,
  yamnetWindows,
} from './audio.js';
import { predictProba } from './rf.js';
import { toFloat32 } from './pyCompat.js';
import {
  createTimer,
  fallbackResult,
  isPipelineStop,
  okResult,
  pipelineStop,
  resultFromError,
  userErrorResult,
} from './results.js';

/**
 * Speed switches (results are identical either way; index.js setOnDeviceTuning() flips them for
 * A/B measurements):
 *   overlapBreed  start the breed model's native call while the cat/dog gate is still running
 *                 (the native side shares the image decode and runs one inference at a time);
 *   batchYamnet   send every YAMNet window of a clip in one native call (runModelBatch) instead
 *                 of one call per window.
 */
export const pipelineTuning = { overlapBreed: true, batchYamnet: true };

/** Native capability of runModelBatch(). */
export const BATCH_CAPABILITY = 'runModelBatch';

// Default square input sizes of the exported YOLO models (models.json wins).
const DEFAULT_INPUT_SIZE = {
  cat_dog_detection: 640,
  pet_breed: 640,
  dog_eyes_disease: 640,
  cat_eyes_disease: 768,
};

/** Throw a user-facing rejection built from a {status, error, code, message, extra} spec. */
function stopWithUserError(spec) {
  throw pipelineStop(userErrorResult(spec.status, spec.error, spec.message, spec.code, spec.extra));
}

/** Run a native call; turn its rejection into a fallback with the native code. */
async function nativeCall(promiseFactory, fallbackCode) {
  try {
    return await promiseFactory();
  } catch (err) {
    if (isPipelineStop(err)) throw err;
    const code = err && typeof err.code === 'string' && err.code ? err.code : fallbackCode;
    throw pipelineStop(fallbackResult(code, (err && err.message) || 'On-device call failed.', err));
  }
}

/** Wrap a pipeline body: Result on success, mapped Result on any error. */
async function runPipeline(body) {
  const timer = createTimer();
  try {
    const result = await body(timer);
    return okResult(result, timer.finish());
  } catch (err) {
    const res = resultFromError(err);
    res.timings = timer.finish();
    return res;
  }
}

// Some module builds may only accept plain arrays for tensor arguments; try a
// Float32Array first (zero-copy where supported) and remember if that failed.
let plainArrayInputs = false;
async function runTensor(native, handle, input, shape) {
  if (!plainArrayInputs) {
    try {
      return await native.runModel(handle, input, shape);
    } catch (err) {
      // Only a bridge type error means "no typed arrays"; real native errors
      // (E_MODEL, E_TIMEOUT after an abort, ...) are passed on unchanged.
      const code = err && err.code;
      if (typeof code === 'string' && code.startsWith('E_') && code !== 'E_UNKNOWN') throw err;
      plainArrayInputs = true;
    }
  }
  return native.runModel(handle, Array.from(input), shape);
}

// ─── Images ─────────────────────────────────────────────────────────────────

/** Native capability a multi-shape (rect letterbox) model file needs. */
export const MULTI_SHAPE_CAPABILITY = 'multiShapeModels';

/**
 * Check the native letterbox against ultralytics' own geometry (letterboxPlan):
 * a mismatch would mean a different input than the server's, so the run goes to
 * the server instead.
 */
function checkRectLetterbox(out, size, stride) {
  if (!(out.preparedWidth > 0 && out.preparedHeight > 0 && out.inputWidth > 0 && out.inputHeight > 0)) {
    throw pipelineStop(fallbackResult('E_MODEL', 'On-device letterbox geometry missing.'));
  }
  const plan = letterboxPlan(out.preparedWidth, out.preparedHeight, size, size, { auto: true, stride });
  if (plan.inputWidth !== out.inputWidth || plan.inputHeight !== out.inputHeight
    || plan.padLeft !== out.padX || plan.padTop !== out.padY) {
    throw pipelineStop(fallbackResult('E_MODEL',
      `On-device letterbox ${out.inputWidth}x${out.inputHeight} differs from the server's ${plan.inputWidth}x${plan.inputHeight}.`));
  }
}

/**
 * Letterbox + run one YOLO model and decode its boxes. Multi-shape models use
 * the server's rectangular letterbox (boxes in the prepared image's pixels,
 * exactly like app.py); legacy square models the square one (original pixels).
 * `onInvoked` (optional) is called as soon as the native call has been made.
 */
async function detect(deps, key, imageUri, { conf, labels }, onInvoked) {
  const { native, meta } = deps;
  const size = meta.inputSize(key, DEFAULT_INPUT_SIZE[key]);
  const rect = meta.letterboxAuto ? meta.letterboxAuto(key) : false;
  const stride = rect ? meta.stride(key) : 32;
  if (rect && Array.isArray(deps.capabilities) && !deps.capabilities.includes(MULTI_SHAPE_CAPABILITY)) {
    // An older native build would load every shape of the file at once (GBs).
    throw pipelineStop(fallbackResult('E_UNAVAILABLE', 'This app build cannot run the multi-shape on-device models.'));
  }
  const handle = await nativeCall(() => deps.getHandle(key), 'E_MODEL');
  const options = rect ? { size, auto: true, stride } : { size };
  const out = await nativeCall(() => {
    const call = native.runImageModel(handle, imageUri, options);
    if (onInvoked) onInvoked();
    return call;
  }, 'E_MODEL');
  if (out.width * out.height > MAX_IMAGE_PIXELS) {
    // decode_image_rgb() rejects these before decoding.
    stopWithUserError({
      status: 400,
      error: 'invalid_input',
      code: 'INVALID_INPUT',
      message: `Image is too large (${out.width}x${out.height}). Please upload a photo under ${Math.floor(MAX_IMAGE_PIXELS / 1000000)} megapixels.`,
    });
  }
  if (rect) checkRectLetterbox(out, size, stride);
  const detections = decodeDetections(toFloat32(out.output), out.shape, {
    inputSize: size,
    numClasses: labels.length,
    conf,
    letterbox: out,
  });
  return { detections, size: { width: out.width, height: out.height }, input: rect ? `${out.inputWidth}x${out.inputHeight}` : `${size}x${size}` };
}

/** cat_dog_detection species gate (detect_species_from_image). */
async function speciesGate(deps, imageUri, onInvoked) {
  const labels = deps.meta.labels('cat_dog_detection', CAT_DOG_DETECTION_CLASSES);
  const { detections } = await detect(deps, 'cat_dog_detection', imageUri, { conf: YOLO_DEFAULT_CONF, labels }, onInvoked);
  return speciesFromDetections(detections, labels);
}

/** 'cat' | 'dog' (any case, e.g. a route param 'Dog') or null. */
function normalizeSpecies(species) {
  const value = typeof species === 'string' ? species.trim().toLowerCase() : '';
  return value === 'cat' || value === 'dog' ? value : null;
}

/** /predict/eye-disease/<cat|dog> */
export function runEyeDisease(deps, species, imageUri) {
  return runPipeline(async (timer) => {
    const petType = normalizeSpecies(species);
    if (!petType) throw pipelineStop(fallbackResult('E_ARGS', `Unsupported species "${species}"`));
    const modelKey = petType === 'cat' ? 'cat_eyes_disease' : 'dog_eyes_disease';

    const gate = await timer.time('gateMs', () => speciesGate(deps, imageUri));
    const gateError = imageSpeciesGate(gate, petType, `${petType}'s eye`);
    if (gateError) stopWithUserError(gateError);

    const classNames = petType === 'cat' ? CAT_EYE_DISEASE_CLASSES : DOG_EYE_DISEASE_CLASSES;
    const { detections } = await timer.time('modelMs', () =>
      detect(deps, modelKey, imageUri, { conf: YOLO_DEFAULT_CONF, labels: classNames }));
    const outcome = eyeDiseaseFromDetections(petType, detections);
    if (outcome.error) stopWithUserError(outcome.error);
    return outcome.payload;
  });
}

/**
 * The gate and the breed model with the breed model's native call started as
 * soon as the gate's is under way (app.py always runs both; the breed model
 * does not depend on the gate's answer). Same calls, same order, same
 * results and same error precedence as running them one after the other:
 *   - nothing of the breed model starts before the gate's native call has;
 *   - a gate failure wins (the breed call is awaited first, then ignored);
 *   - a breed failure is reported only once the gate has succeeded.
 */
async function gateThenBreed(deps, imageUri, timer, names) {
  let breedRun = null;
  const startBreed = () => {
    breedRun = detect(deps, 'pet_breed', imageUri, { conf: BREED_CANDIDATE_CONF, labels: names });
    breedRun.catch(() => {}); // handled below, after the gate
  };
  let gate;
  try {
    gate = await timer.time('gateMs', () => speciesGate(deps, imageUri, startBreed));
  } catch (err) {
    if (breedRun) await breedRun.then(() => undefined, () => undefined);
    throw err;
  }
  if (!breedRun) startBreed(); // defensive: the gate resolved without a native call
  const { detections } = await timer.time('modelMs', () => breedRun);
  return { gate, detections };
}

/** /predict/breed, /predict/breed/cat, /predict/breed/dog */
export function runBreed(deps, species, imageUri) {
  return runPipeline(async (timer) => {
    const speciesFilter = normalizeSpecies(species);
    const names = deps.meta.labels('pet_breed', PET_BREED_CLASSES);
    let gate;
    let detections;
    if (pipelineTuning.overlapBreed) {
      ({ gate, detections } = await gateThenBreed(deps, imageUri, timer, names));
    } else {
      gate = await timer.time('gateMs', () => speciesGate(deps, imageUri));
      ({ detections } = await timer.time('modelMs', () =>
        detect(deps, 'pet_breed', imageUri, { conf: BREED_CANDIDATE_CONF, labels: names })));
    }
    const outcome = breedFromDetections(gate, detections, names, speciesFilter);
    if (outcome.error) stopWithUserError(outcome.error);
    return outcome.payload;
  });
}

/** Only the image species gate: { detected_species, detection_confidence }. */
export function runImageSpecies(deps, imageUri) {
  return runPipeline(async (timer) => {
    const gate = await timer.time('gateMs', () => speciesGate(deps, imageUri));
    return { detected_species: gate.species || 'none', detection_confidence: gate.confidence };
  });
}

// ─── Audio ──────────────────────────────────────────────────────────────────

/** Pick YAMNet's 1024-d embedding output (index from models.json, else by shape). */
function embeddingRows(outputs, preferredIndex) {
  const isEmbedding = (o) => o && o.shape && o.shape[o.shape.length - 1] === 1024;
  let out = Number.isInteger(preferredIndex) && isEmbedding(outputs[preferredIndex]) ? outputs[preferredIndex] : null;
  if (!out) out = outputs.find(isEmbedding);
  if (!out) throw new Error('YAMNet returned no 1024-d embedding output.');
  const data = toFloat32(out.data);
  const rows = [];
  for (let off = 0; off + 1024 <= data.length; off += 1024) rows.push(data.subarray(off, off + 1024));
  return rows;
}

/** True when every YAMNet window can go to the native side in one call. */
function canBatch(deps) {
  return pipelineTuning.batchYamnet
    && typeof deps.native.runModelBatch === 'function'
    && Array.isArray(deps.capabilities) && deps.capabilities.includes(BATCH_CAPABILITY);
}

/**
 * All windows in one runModelBatch() call: the same input bytes per window and
 * the same per-window outputs as one runModel() call each. Resolves to the
 * per-window results, or null when this build can't batch after all (the
 * caller then goes window by window).
 */
async function yamnetBatch(deps, handle, windows) {
  const packed = new Float32Array(windows.length * YAMNET_WINDOW);
  windows.forEach((window, i) => packed.set(window, i * YAMNET_WINDOW));
  let res;
  try {
    res = await deps.native.runModelBatch(handle, packed, [YAMNET_WINDOW], windows.length);
  } catch (err) {
    const code = err && err.code;
    if (code === 'E_UNAVAILABLE' || code === 'E_UNKNOWN' || !code) return null;
    throw err;
  }
  const items = (res && res.items) || [];
  if (items.length !== windows.length) throw new Error(`YAMNet batch returned ${items.length} of ${windows.length} windows.`);
  return items;
}

/** Mean YAMNet embedding of a waveform (full-length semantics, see audio.js). */
async function yamnetEmbedding(deps, waveform) {
  const samples = deps.meta.yamnetInputSamples(YAMNET_WINDOW);
  if (samples !== YAMNET_WINDOW) throw new Error(`Unsupported YAMNet input length ${samples}`);
  const handle = await nativeCall(() => deps.getHandle('yamnet'), 'E_MODEL');
  const index = deps.meta.embeddingOutputIndex();
  const windows = yamnetWindows(waveform);
  if (windows.length > 1 && canBatch(deps)) {
    const items = await nativeCall(() => yamnetBatch(deps, handle, windows), 'E_MODEL');
    if (items) {
      // Same post-processing as the per-window loop below, item by item.
      const rows = [];
      for (const item of items) rows.push(...embeddingRows(item.outputs || [], index));
      return meanRows(rows);
    }
  }
  const rows = [];
  for (const window of windows) {
    // slice(): a standalone buffer (no byteOffset) for the native bridge.
    const res = await nativeCall(() => runTensor(deps.native, handle, window.slice(), [YAMNET_WINDOW]), 'E_MODEL');
    rows.push(...embeddingRows(res.outputs || [], index));
  }
  return meanRows(rows);
}

/** app.py classify_audio_species(): { species, confidence }. */
async function classifyAudioSpecies(deps, waveform) {
  const features = await yamnetEmbedding(deps, rmsNormalize(waveform));
  const handle = await nativeCall(() => deps.getHandle('audio_head'), 'E_MODEL');
  const res = await nativeCall(() => runTensor(deps.native, handle, features, [1, 1024]), 'E_MODEL');
  const probs = Array.from(toFloat32(res.outputs[0].data));
  return speciesFromHead(probs, deps.meta.labels('audio_head', AUDIO_CLASSIFIER_LABELS));
}

/** Decode to 16 kHz mono and apply preprocess_audio_for_yamnet()'s checks. */
async function loadWaveform(deps, audioUri) {
  const decoded = await nativeCall(
    () => deps.native.decodeAudio(audioUri, { sampleRate: TARGET_SAMPLE_RATE, maxSeconds: MAX_AUDIO_SECONDS }),
    'E_AUDIO_DECODE',
  );
  let waveform = toFloat32(decoded);
  if (waveform === decoded) waveform = waveform.slice(); // never mutate the caller's buffer
  // Defensive cap in case a decoder ignores maxSeconds.
  const cap = TARGET_SAMPLE_RATE * MAX_AUDIO_SECONDS;
  if (waveform.length > cap) waveform = waveform.slice(0, cap);
  const invalid = validateWaveform(waveform);
  if (invalid) stopWithUserError(invalid);
  return nanToNum(waveform);
}

/** /predict/emotion/<cat|dog> */
export function runEmotion(deps, species, audioUri) {
  return runPipeline(async (timer) => {
    const petType = normalizeSpecies(species);
    if (!petType) throw pipelineStop(fallbackResult('E_ARGS', `Unsupported species "${species}"`));
    const waveform = await timer.time('decodeMs', () => loadWaveform(deps, audioUri));

    const gate = await timer.time('gateMs', () => classifyAudioSpecies(deps, waveform));
    if (gate.species !== petType) stopWithUserError(audioMismatch(gate.species, petType, gate.confidence));

    return timer.time('modelMs', async () => {
      const prepared = petType === 'dog' ? preprocessDog(waveform) : preprocessCat(waveform);
      const features = await yamnetEmbedding(deps, prepared);
      const forest = deps.getForest(petType);
      const probs = predictProba(forest, features);
      return emotionFromProbabilities(petType, forest.classes, probs, waveform.length);
    });
  });
}

/** Only the audio species gate: { detected_species, classifier_confidence }. */
export function runAudioSpecies(deps, audioUri) {
  return runPipeline(async (timer) => {
    const waveform = await timer.time('decodeMs', () => loadWaveform(deps, audioUri));
    const gate = await timer.time('gateMs', () => classifyAudioSpecies(deps, waveform));
    return { detected_species: gate.species, classifier_confidence: gate.confidence };
  });
}

