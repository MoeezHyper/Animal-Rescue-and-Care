// Audio preprocessing for the emotion pipeline, ported from app.py:
//   colab_preprocess_audio()            -> rmsNormalize()      (species gate)
//   preprocess_audio_for_cat_emotion()  -> preprocessCat()     (pad/cut to 3 s)
//   preprocess_audio_for_dog_emotion()  -> preprocessDog()     (trim + pre-emphasis)
//   librosa.effects.trim(top_db=30)     -> trimSilence()
//   YAMNet's internal framing           -> yamnetWindows()
//   predict_from_waveform() tail        -> emotionFromProbabilities()
//
// numpy does this maths in float32; Math.fround reproduces the roundings that
// matter (the test harness checks every array against librosa/numpy at 1e-5).
import {
  AUDIO_CLASSIFIER_LABELS,
  CAT_LABEL_BY_INDEX,
  DOG_LABEL_BY_INDEX,
  MIN_AUDIO_SECONDS,
  TARGET_SAMPLES,
  TARGET_SAMPLE_RATE,
  getEmotionAdvice,
} from './rules.js';
import { argmax, f32, pyFixed, pyRound } from './pyCompat.js';

const FLOAT32_MAX = 3.4028234663852886e38;

// YAMNet (patch window 0.96 s + STFT 25 ms - hop 10 ms = 0.975 s; patch hop 0.48 s).
export const YAMNET_WINDOW = 15600;
export const YAMNET_HOP = 7680;

/** np.nan_to_num on a float32 waveform (in place). */
export function nanToNum(x) {
  for (let i = 0; i < x.length; i++) {
    const v = x[i];
    if (!Number.isFinite(v)) x[i] = Number.isNaN(v) ? 0 : v > 0 ? FLOAT32_MAX : -FLOAT32_MAX;
  }
  return x;
}

/** sqrt(mean(x**2)) as numpy computes it for a float32 array (float32 result). */
function rmsOf(x) {
  let sum = 0;
  for (let i = 0; i < x.length; i++) sum += f32(x[i] * x[i]);
  return f32(Math.sqrt(f32(sum / x.length)));
}

/**
 * Scale to RMS 0.1 and clip to [-1, 1] (app.py colab_preprocess_audio and the
 * last step of both emotion preprocessors). Returns a new Float32Array.
 */
export function rmsNormalize(x) {
  const out = new Float32Array(x.length);
  const rms = x.length ? rmsOf(x) : 0;
  // 0.1 / np.float32 is a float64 scalar; numpy then multiplies in float32.
  const gain = rms > 0 ? f32(0.1 / rms) : 1;
  for (let i = 0; i < x.length; i++) {
    const v = rms > 0 ? f32(x[i] * gain) : x[i];
    out[i] = v > 1 ? 1 : v < -1 ? -1 : v;
  }
  return out;
}

/**
 * librosa.effects.trim(y, top_db, ref=np.max, frame_length=2048, hop_length=512)
 * (librosa 0.10): frame RMS with centred zero padding, amplitude_to_db against
 * the loudest frame (amin 1e-5), keep frames > -top_db. Returns [start, end).
 */
export function trimSilence(y, topDb = 30, frameLength = 2048, hopLength = 512) {
  const n = y.length;
  const half = Math.floor(frameLength / 2);
  const nFrames = 1 + Math.floor((n + 2 * half - frameLength) / hopLength);
  if (nFrames <= 0) return [0, 0];
  // Prefix sums of float32 squares give each frame's mean power quickly.
  const prefix = new Float64Array(n + 1);
  for (let i = 0; i < n; i++) prefix[i + 1] = prefix[i] + f32(y[i] * y[i]);
  const power = new Float64Array(nFrames);
  let maxRms = 0;
  for (let t = 0; t < nFrames; t++) {
    // Frame t covers padded samples [t*hop, t*hop + frameLength) = original [s, e).
    const s = Math.max(0, t * hopLength - half);
    const e = Math.min(n, t * hopLength - half + frameLength);
    const meanPower = e > s ? f32((prefix[e] - prefix[s]) / frameLength) : 0;
    const rms = f32(Math.sqrt(meanPower));
    power[t] = f32(rms * rms);
    if (rms > maxRms) maxRms = rms;
  }
  const amin = 1e-10;
  const refDb = 10 * Math.log10(Math.max(amin, f32(maxRms * maxRms)));
  let first = -1;
  let last = -1;
  for (let t = 0; t < nFrames; t++) {
    const db = f32(10 * Math.log10(Math.max(amin, power[t])) - refDb);
    if (db > -topDb) {
      if (first < 0) first = t;
      last = t;
    }
  }
  if (first < 0) return [0, 0];
  return [first * hopLength, Math.min(n, (last + 1) * hopLength)];
}

/** app.py preprocess_audio_for_dog_emotion(). */
export function preprocessDog(waveform) {
  const [start, end] = trimSilence(waveform, 30);
  let trimmed = waveform.subarray(start, end);
  if (trimmed.length < TARGET_SAMPLE_RATE * 0.1) trimmed = waveform;
  if (!trimmed.length) return new Float32Array(0);
  // Pre-emphasis y[n] = x[n] - 0.97 x[n-1] (alpha is cast to float32 by numpy).
  const alpha = f32(0.97);
  const pe = new Float32Array(trimmed.length);
  pe[0] = trimmed[0];
  for (let i = 1; i < trimmed.length; i++) pe[i] = f32(trimmed[i] - f32(alpha * trimmed[i - 1]));
  return rmsNormalize(pe);
}

/** app.py preprocess_audio_for_cat_emotion(): first 3 s, zero padded. */
export function preprocessCat(waveform) {
  const fixed = new Float32Array(TARGET_SAMPLES);
  fixed.set(waveform.subarray(0, Math.min(waveform.length, TARGET_SAMPLES)));
  return rmsNormalize(fixed);
}

/**
 * Split a waveform the way YAMNet frames a full-length input: at least one
 * 0.975 s window, then whole 0.48 s hops (zero padded). Running the fixed
 * [15600] model on each window reproduces the full-length run's embeddings.
 * Returns an array of Float32Array views (each YAMNET_WINDOW long).
 */
export function yamnetWindows(waveform) {
  const n = waveform.length;
  const pad = n < YAMNET_WINDOW ? YAMNET_WINDOW - n : (YAMNET_HOP - ((n - YAMNET_WINDOW) % YAMNET_HOP)) % YAMNET_HOP;
  let padded = waveform;
  if (pad) {
    padded = new Float32Array(n + pad);
    padded.set(waveform);
  }
  const windows = [];
  for (let s = 0; s + YAMNET_WINDOW <= padded.length; s += YAMNET_HOP) {
    windows.push(padded.subarray(s, s + YAMNET_WINDOW));
  }
  return windows;
}

/** np.mean(embeddings, axis=0) for float32 rows (numpy accumulates row by row). */
export function meanRows(rows) {
  if (!rows.length) throw new Error('No YAMNet embeddings.');
  const dim = rows[0].length;
  const acc = new Float32Array(dim);
  for (const row of rows) for (let j = 0; j < dim; j++) acc[j] = f32(acc[j] + row[j]);
  for (let j = 0; j < dim; j++) acc[j] = f32(acc[j] / rows.length);
  return acc;
}

/**
 * Checks app.py preprocess_audio_for_yamnet() applies after decoding.
 * Returns null when fine, else {status, error, code, message}.
 */
export function validateWaveform(waveform) {
  if (!waveform || waveform.length === 0) {
    return { status: 400, error: 'invalid_input', code: 'INVALID_INPUT', message: 'Audio file is empty or unreadable.' };
  }
  if (waveform.length < TARGET_SAMPLE_RATE * MIN_AUDIO_SECONDS) {
    return {
      status: 400,
      error: 'invalid_input',
      code: 'INVALID_INPUT',
      message:
        `Audio is too short (${pyFixed(waveform.length / TARGET_SAMPLE_RATE, 2)}s). `
        + `Please record at least ${MIN_AUDIO_SECONDS} seconds of your pet.`,
    };
  }
  return null;
}

/**
 * app.py classify_audio_species() tail: argmax of the head's probabilities.
 * labels default to models/labels.json order.
 */
export function speciesFromHead(probs, labels) {
  const names = labels && labels.length ? labels : AUDIO_CLASSIFIER_LABELS;
  const idx = argmax(probs);
  return { species: idx < names.length ? names[idx] : 'none', confidence: probs[idx] };
}

/** The AUDIO_MISMATCH rejection from app.py _compute_emotion(). */
export function audioMismatch(detectedSpecies, petType, classifierConfidence) {
  const message = detectedSpecies === 'none'
    ? `The uploaded audio does not appear to contain a ${petType} sound. Please upload a clear recording of your pet.`
    : `The uploaded audio sounds like a ${detectedSpecies}, not a ${petType}. Please upload the correct audio for this section.`;
  return {
    status: 422,
    error: 'audio_mismatch',
    code: 'AUDIO_MISMATCH',
    message,
    extra: {
      detected_species: detectedSpecies,
      expected_species: petType,
      classifier_confidence: pyRound(classifierConfidence, 6),
    },
  };
}

/**
 * app.py predict_from_waveform() after predict_proba: map RF classes to the
 * emotion labels and build the /predict/emotion payload.
 *
 * @param classes  rf.classes_ as dumped to JSON (ints or label strings)
 * @param probs    predict_proba row
 */
export function emotionFromProbabilities(petType, classes, probs, waveformLength) {
  const labelByIndex = petType === 'dog' ? DOG_LABEL_BY_INDEX : CAT_LABEL_BY_INDEX;
  const expected = labelByIndex;
  let all = {};
  for (const label of expected) all[label] = 0.0;
  const lookup = {};
  for (const label of expected) lookup[label.toLowerCase()] = label;

  classes.forEach((cls, i) => {
    let label = null;
    // Same branches as app.py: integer classes index the label table, string
    // classes are matched by name (a string '0' is a name, as in Python).
    if (typeof cls === 'number') {
      label = Number.isInteger(cls) && cls >= 0 && cls < labelByIndex.length ? labelByIndex[cls] : null;
    } else if (typeof cls === 'string') {
      const key = cls.trim().toLowerCase();
      label = Object.prototype.hasOwnProperty.call(lookup, key) ? lookup[key] : null;
    }
    if (label) all[label] = probs[i];
  });

  if (Object.values(all).every((score) => score === 0)) {
    all = {};
    classes.forEach((cls, i) => {
      const raw = String(cls).trim();
      all[raw ? raw[0].toUpperCase() + raw.slice(1) : 'Unknown'] = probs[i];
    });
  }

  let predicted = null;
  for (const label of Object.keys(all)) if (predicted === null || all[label] > all[predicted]) predicted = label;
  const rounded = {};
  for (const label of Object.keys(all)) rounded[label] = pyRound(all[label], 6);

  return {
    emotion: predicted,
    confidence: pyRound(all[predicted], 6),
    all_emotions: rounded,
    pet_type: petType,
    advice: getEmotionAdvice(predicted, petType),
    audio_duration_seconds: pyRound(waveformLength / TARGET_SAMPLE_RATE, 2),
  };
}
