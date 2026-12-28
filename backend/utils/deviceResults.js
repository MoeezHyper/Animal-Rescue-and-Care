// Validation for AI results computed on the phone ("on-device" inference).
//
// Every AI scan and vet-report reading runs on the phone. The app uploads the
// input file plus the result it produced (text field `device_result` on the
// /ai POST routes, `device_ocr` on POST /ocr/upload and on reprocess) and the
// server stores it. The server runs no models itself.
//
// A client-supplied result is untrusted, so it is validated strictly against
// the shape and label sets of the bundled models (the original versions are in
// ai-services/app.py). Each validator returns a fresh object holding only the
// known fields, in a fixed key order, or throws DeviceResultError (→ 400).

const MAX_DEVICE_JSON_BYTES = 256 * 1024;

// Key the backend adds to mark results produced on the phone. A client may
// echo it back; it is ignored and set by the server.
const ENGINE_KEY = 'engine';
const DEVICE_ENGINE = 'device';

// ─── Model label sets (must match ai-services/app.py and the .pt class names) ─
const EMOTION_LABELS = {
  cat: ['Angry', 'Defense', 'Distressed', 'Fighting', 'Happy'],
  dog: ['Angry', 'Calm', 'Distressed', 'Neutral'],
};

const EYE_CLASSES = {
  cat: ['Cataracts', 'Conjunctivitis', 'Corneal_Ulcer', 'Glaucoma', 'Healthy', 'Uveitis'],
  dog: ['cataract', 'cherry eye', 'conjunctivitis', 'glaucoma', 'iris atrophy'],
};
const EYE_SEVERITIES = ['Normal', 'Mild', 'Moderate', 'Severe'];
// app.py get_eye_severity() for every class the two eye models can report.
const EYE_SEVERITY_BY_CLASS = {
  Cataracts: 'Moderate', Conjunctivitis: 'Mild', Corneal_Ulcer: 'Severe', Glaucoma: 'Severe', Healthy: 'Normal', Uveitis: 'Moderate',
  cataract: 'Moderate', 'cherry eye': 'Moderate', conjunctivitis: 'Mild', glaucoma: 'Severe', 'iris atrophy': 'Moderate',
};

// The app rounds the headline confidence and the per-label scores identically,
// so for a genuine result they agree to well within this.
const SCORE_EPS = 1e-6;

const PET_BREED_CLASSES = [
  'cat_bengal', 'cat_burmese', 'cat_dragon_li', 'cat_khao_manee', 'cat_persian',
  'cat_russian_blue', 'cat_scottish_fold', 'cat_siamese', 'cat_singapura',
  'dog_beagle', 'dog_chihuahua', 'dog_german_shepherd', 'dog_labrador_retriever',
  'dog_phu_quoc_ridgeback', 'dog_pomeranian', 'dog_pug', 'dog_rottweiler',
  'dog_sheltie', 'dog_shiba', 'dog_shih_tzu', 'dog_thai_bangkaew',
  'korat-cat', 'siberian-husky',
];

// Python str.title(): upper-case the first letter of every alphabetic run.
const pyTitle = (s) => s.toLowerCase().replace(/(^|[^a-z])([a-z])/g, (_m, pre, ch) => pre + ch.toUpperCase());

/** Same as app.py _format_breed_name: 'dog_german_shepherd' → 'German Shepherd'. */
const formatBreedName = (raw) => {
  let name = raw;
  for (const prefix of ['cat_', 'dog_']) {
    if (name.startsWith(prefix)) {
      name = name.slice(prefix.length);
      break;
    }
  }
  if (name.endsWith('-cat')) name = name.slice(0, -4);
  return pyTitle(name.replace(/_/g, ' ').replace(/-/g, ' '));
};

/** Same as app.py _detect_breed_species for the known classes. */
const breedSpecies = (raw) => (raw.startsWith('cat_') || raw.endsWith('-cat') ? 'Cat' : 'Dog');

// Display name → 'Cat' | 'Dog'
const BREED_SPECIES_BY_NAME = Object.fromEntries(
  PET_BREED_CLASSES.map((raw) => [formatBreedName(raw), breedSpecies(raw)]),
);

/** app.py display name of one eye class (cat: underscores → spaces; dog: also title case). */
const eyeDisplayName = (raw, petType) => (petType === 'dog' ? pyTitle(raw.replace(/_/g, ' ')) : raw.replace(/_/g, ' '));

/** Display names the eye model can report. */
const eyeDisplayNames = (petType) => EYE_CLASSES[petType].map((c) => eyeDisplayName(c, petType));

// ─── OCR structured-field schema (app.py extract_structured) ─────────────────
const OCR_TEXT_FIELDS = [
  'pet_name', 'species', 'breed', 'age', 'sex', 'weight', 'owner_name', 'vet_name',
  'clinic_name', 'follow_up', 'diagnosis', 'symptoms', 'notes',
];
const OCR_DATE_FIELDS = ['visit_date', 'follow_up_date'];
const OCR_MED_KEYS = ['name', 'dosage', 'frequency', 'duration'];
const OCR_PAGE_SOURCES = ['text_layer', 'ocr'];
const OCR_MAX_PAGES = 50; // generous upper bound; the device reads at most 10
// Failures the app may send instead of a reading (see ocrController).
const OCR_DEVICE_ERRORS = ['no_text', 'invalid_input'];

// ─── Primitive checks ─────────────────────────────────────────────────────────
class DeviceResultError extends Error {
  constructor(message) {
    super(message);
    this.name = 'DeviceResultError';
  }
}

const fail = (message) => {
  throw new DeviceResultError(message);
};

const isPlainObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

const checkKeys = (obj, allowed, what) => {
  const extra = Object.keys(obj).filter((k) => !allowed.includes(k) && k !== ENGINE_KEY);
  if (extra.length) fail(`${what} has unknown field(s): ${extra.slice(0, 5).join(', ')}`);
};

const fraction = (v, name) => {
  if (typeof v !== 'number' || !Number.isFinite(v) || v < 0 || v > 1) fail(`${name} must be a number between 0 and 1`);
  return v;
};

const text = (v, name, max, { allowEmpty = false } = {}) => {
  if (typeof v !== 'string') fail(`${name} must be a string`);
  if (!allowEmpty && !v.trim()) fail(`${name} must not be empty`);
  if (v.length > max) fail(`${name} is too long`);
  return v;
};

const oneOf = (v, allowed, name) => {
  if (!allowed.includes(v)) fail(`${name} is not a recognised value`);
  return v;
};

const bool = (v, name) => {
  if (typeof v !== 'boolean') fail(`${name} must be true or false`);
  return v;
};

const list = (v, name, { min = 0, max }) => {
  if (!Array.isArray(v)) fail(`${name} must be an array`);
  if (v.length < min || v.length > max) fail(`${name} must have ${min}–${max} items`);
  return v;
};

/** { label: score } map whose labels are all in `labels`. */
const scoreMap = (v, labels, name) => {
  if (!isPlainObject(v)) fail(`${name} must be an object`);
  const keys = Object.keys(v);
  if (!keys.length || keys.length > labels.length) fail(`${name} has the wrong number of entries`);
  const out = {};
  for (const key of keys) {
    oneOf(key, labels, `${name} label`);
    out[key] = fraction(v[key], `${name}.${key}`);
  }
  return out;
};

/**
 * The predicted label must be the top-scoring one and the headline confidence
 * must be its score, exactly as the app builds them (max over the same scores).
 */
const checkHeadline = (scores, key, confidence, what) => {
  const top = scores[key];
  if (typeof top !== 'number') fail(`${what} must include the predicted label`);
  if (Math.abs(top - confidence) > SCORE_EPS) fail(`confidence does not match ${what}`);
  if (Object.values(scores).some((v) => v > top + SCORE_EPS)) fail(`${what} has a higher score than the predicted label`);
};

const isValidIsoDate = (value) => {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const d = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === value;
};

// ─── Parsing ──────────────────────────────────────────────────────────────────
/**
 * Read an optional JSON text field from a multipart body.
 * Returns undefined when the field is absent/blank, the parsed object otherwise.
 * Throws DeviceResultError for anything malformed or oversized.
 */
const parseDeviceField = (raw, fieldName) => {
  if (raw === undefined || raw === null) return undefined;
  if (typeof raw !== 'string') fail(`${fieldName} must be a single JSON string`);
  const trimmed = raw.trim();
  if (!trimmed || trimmed === 'null' || trimmed === 'undefined') return undefined;
  if (Buffer.byteLength(trimmed, 'utf8') > MAX_DEVICE_JSON_BYTES) fail(`${fieldName} is too large`);
  let parsed;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    fail(`${fieldName} is not valid JSON`);
  }
  if (!isPlainObject(parsed)) fail(`${fieldName} must be a JSON object`);
  return parsed;
};

// ─── Validators (one per endpoint family) ────────────────────────────────────
/** /predict/emotion/<pet> payload. */
const validateEmotion = (r, petType) => {
  const labels = EMOTION_LABELS[petType];
  checkKeys(r, ['emotion', 'confidence', 'all_emotions', 'pet_type', 'advice', 'audio_duration_seconds'], 'Emotion result');
  const emotion = oneOf(r.emotion, labels, 'emotion');
  const allEmotions = scoreMap(r.all_emotions, labels, 'all_emotions');
  if (!(emotion in allEmotions)) fail('all_emotions must include the predicted emotion');
  const confidence = fraction(r.confidence, 'confidence');
  checkHeadline(allEmotions, emotion, confidence, 'all_emotions');
  if (r.pet_type !== petType) fail(`pet_type must be "${petType}"`);
  const duration = r.audio_duration_seconds;
  if (typeof duration !== 'number' || !Number.isFinite(duration) || duration < 0 || duration > 3600) {
    fail('audio_duration_seconds must be a number of seconds');
  }
  return {
    emotion,
    confidence,
    all_emotions: allEmotions,
    pet_type: petType,
    advice: text(r.advice, 'advice', 500),
    audio_duration_seconds: duration,
  };
};

/** /predict/eye-disease/<pet> payload. */
const validateEyeDisease = (r, petType) => {
  checkKeys(r, ['disease', 'confidence', 'all_diseases', 'severity', 'recommendation', 'pet_type'], 'Eye disease result');
  const disease = oneOf(r.disease, eyeDisplayNames(petType), 'disease');
  if (r.pet_type !== petType) fail(`pet_type must be "${petType}"`);
  // all_diseases is keyed by the raw class name ('Corneal_Ulcer', 'cherry eye').
  const rawClass = EYE_CLASSES[petType].find((c) => eyeDisplayName(c, petType) === disease);
  const confidence = fraction(r.confidence, 'confidence');
  const allDiseases = scoreMap(r.all_diseases, EYE_CLASSES[petType], 'all_diseases');
  checkHeadline(allDiseases, rawClass, confidence, 'all_diseases');
  const severity = oneOf(r.severity, EYE_SEVERITIES, 'severity');
  if (severity !== EYE_SEVERITY_BY_CLASS[rawClass]) fail('severity does not match the disease');
  return {
    disease,
    confidence,
    all_diseases: allDiseases,
    severity,
    recommendation: text(r.recommendation, 'recommendation', 300),
    pet_type: petType,
  };
};

/** /predict/breed[/<species>] payload. `species` is 'cat', 'dog' or null. */
const validateBreed = (r, species) => {
  checkKeys(
    r,
    ['breed', 'confidence', 'species', 'top_breeds', 'top_predictions', 'is_mixed', 'mixed_breeds', 'mixed_label'],
    'Breed result',
  );
  const wanted = species ? species[0].toUpperCase() + species.slice(1) : null;
  const allowed = Object.keys(BREED_SPECIES_BY_NAME).filter((n) => !wanted || BREED_SPECIES_BY_NAME[n] === wanted);
  const breedName = (v, name) => oneOf(v, allowed, name);

  const breed = breedName(r.breed, 'breed');
  const resultSpecies = oneOf(r.species, ['Cat', 'Dog'], 'species');
  if (resultSpecies !== BREED_SPECIES_BY_NAME[breed]) fail('species does not match the breed');

  const topBreeds = list(r.top_breeds, 'top_breeds', { min: 1, max: 5 }).map((b, i) => {
    if (!isPlainObject(b)) fail(`top_breeds[${i}] must be an object`);
    checkKeys(b, ['breed', 'confidence', 'species'], `top_breeds[${i}]`);
    const name = breedName(b.breed, `top_breeds[${i}].breed`);
    if (b.species !== BREED_SPECIES_BY_NAME[name]) fail(`top_breeds[${i}].species does not match the breed`);
    return { breed: name, confidence: fraction(b.confidence, `top_breeds[${i}].confidence`), species: b.species };
  });
  const topPredictions = list(r.top_predictions, 'top_predictions', { min: 1, max: 5 }).map((b, i) => {
    if (!isPlainObject(b)) fail(`top_predictions[${i}] must be an object`);
    checkKeys(b, ['breed', 'confidence'], `top_predictions[${i}]`);
    return {
      breed: breedName(b.breed, `top_predictions[${i}].breed`),
      confidence: fraction(b.confidence, `top_predictions[${i}].confidence`),
    };
  });
  const confidence = fraction(r.confidence, 'confidence');

  // app.py: top_breeds = the best breeds in descending order (the first is the
  // headline breed), top_predictions = the same list without species.
  if (topBreeds[0].breed !== breed || Math.abs(topBreeds[0].confidence - confidence) > SCORE_EPS) {
    fail('top_breeds must start with the predicted breed and its confidence');
  }
  if (new Set(topBreeds.map((b) => b.breed)).size !== topBreeds.length) fail('top_breeds lists a breed twice');
  if (topBreeds.some((b, i) => i > 0 && b.confidence > topBreeds[i - 1].confidence + SCORE_EPS)) {
    fail('top_breeds must be sorted by confidence');
  }
  if (topPredictions.length !== topBreeds.length
    || topPredictions.some((p, i) => p.breed !== topBreeds[i].breed || p.confidence !== topBreeds[i].confidence)) {
    fail('top_predictions must match top_breeds');
  }

  const isMixed = bool(r.is_mixed, 'is_mixed');
  const mixedBreeds = list(r.mixed_breeds, 'mixed_breeds', { max: 3 }).map((b, i) => breedName(b, `mixed_breeds[${i}]`));
  let mixedLabel = null;
  if (isMixed) {
    // mixed_label is written onto the pet record, so it must be exactly what
    // the app builds from mixed_breeds: distinct breeds of the
    // headline breed's species, headline breed first.
    if (mixedBreeds.length < 2 || mixedBreeds[0] !== breed) fail('mixed_breeds must start with the breed and list a second one');
    if (new Set(mixedBreeds).size !== mixedBreeds.length) fail('mixed_breeds lists a breed twice');
    if (mixedBreeds.some((b) => BREED_SPECIES_BY_NAME[b] !== resultSpecies)) fail('mixed_breeds must all be the same species');
    mixedLabel = `${mixedBreeds.join(' / ')} mix`;
    if (r.mixed_label !== mixedLabel) fail('mixed_label does not match mixed_breeds');
  } else if (mixedBreeds.length || (r.mixed_label !== null && r.mixed_label !== undefined)) {
    fail('mixed_breeds / mixed_label must be empty when is_mixed is false');
  }

  return {
    breed,
    confidence,
    species: resultSpecies,
    top_breeds: topBreeds,
    top_predictions: topPredictions,
    is_mixed: isMixed,
    mixed_breeds: mixedBreeds,
    mixed_label: mixedLabel,
  };
};

/** structured fields from app.py extract_structured. */
const validateStructured = (s) => {
  if (!isPlainObject(s)) fail('structured must be an object');
  const allowed = [...OCR_TEXT_FIELDS, ...OCR_DATE_FIELDS, 'weight_kg', 'medications', 'vaccinations', 'lab_results'];
  checkKeys(s, allowed, 'structured');
  const out = {};
  for (const [key, value] of Object.entries(s)) {
    if (key === ENGINE_KEY) continue;
    if (OCR_TEXT_FIELDS.includes(key)) {
      out[key] = text(value, `structured.${key}`, 500);
    } else if (OCR_DATE_FIELDS.includes(key)) {
      if (!isValidIsoDate(value)) fail(`structured.${key} must be a YYYY-MM-DD date`);
      out[key] = value;
    } else if (key === 'weight_kg') {
      if (typeof value !== 'number' || !Number.isFinite(value) || value < 0.01 || value > 1500) {
        fail('structured.weight_kg must be a weight in kg');
      }
      out[key] = value;
    } else if (key === 'medications') {
      out[key] = list(value, 'structured.medications', { min: 1, max: 50 }).map((m, i) => {
        if (!isPlainObject(m)) fail(`structured.medications[${i}] must be an object`);
        checkKeys(m, OCR_MED_KEYS, `structured.medications[${i}]`);
        const med = {};
        // Keep app.py's key order (dosage is set before name there).
        for (const k of ['dosage', 'name', 'frequency', 'duration']) {
          if (m[k] !== undefined) med[k] = text(m[k], `structured.medications[${i}].${k}`, 200);
        }
        if (!med.name) fail(`structured.medications[${i}].name is required`);
        return med;
      });
    } else if (key === 'vaccinations') {
      out[key] = list(value, 'structured.vaccinations', { min: 1, max: 50 })
        .map((v, i) => text(v, `structured.vaccinations[${i}]`, 100));
    } else if (key === 'lab_results') {
      if (!isPlainObject(value)) fail('structured.lab_results must be an object');
      const entries = Object.entries(value);
      if (!entries.length || entries.length > 100) fail('structured.lab_results has the wrong number of entries');
      out[key] = Object.fromEntries(entries.map(([k, v]) => [
        text(k, 'structured.lab_results key', 60),
        // app.py keeps the rest of the line as the value (no length cap), so
        // allow a full PDF text-layer line here.
        text(v, `structured.lab_results.${k}`, 1000),
      ]));
    }
  }
  return out;
};

/**
 * /ocr/extract payload, or a device OCR failure { error, code, message }.
 * Returns { ok: true, data } or { ok: false, status, error, code, message }.
 */
const validateOcr = (r) => {
  if ('error' in r) {
    checkKeys(r, ['error', 'code', 'message', 'details'], 'OCR error');
    const error = oneOf(r.error, OCR_DEVICE_ERRORS, 'error');
    return {
      ok: false,
      status: error === 'no_text' ? 422 : 400,
      error,
      code: error.toUpperCase(),
      message: text(r.message, 'message', 300),
    };
  }
  checkKeys(r, ['text', 'structured', 'summary', 'confidence', 'pages', 'page_sources', 'truncated_pages'], 'OCR result');
  const pages = r.pages;
  if (!Number.isInteger(pages) || pages < 1 || pages > OCR_MAX_PAGES) fail('pages must be a page count');
  const sources = list(r.page_sources, 'page_sources', { min: pages, max: pages })
    .map((p, i) => oneOf(p, OCR_PAGE_SOURCES, `page_sources[${i}]`));
  return {
    ok: true,
    data: {
      text: text(r.text, 'text', 200000),
      structured: validateStructured(r.structured),
      summary: text(r.summary, 'summary', 5000),
      // null: the phone's text reader gives no score (ML Kit on iOS).
      confidence: r.confidence === null ? null : fraction(r.confidence, 'confidence'),
      pages,
      page_sources: sources,
      truncated_pages: bool(r.truncated_pages, 'truncated_pages'),
    },
  };
};

/** Mark a validated result as produced on the phone. */
const markDevice = (result) => ({ ...result, [ENGINE_KEY]: DEVICE_ENGINE });

/** The 400 body for a rejected device result. */
const invalidDeviceBody = (fieldName, err) => ({
  success: false,
  error: 'invalid_device_result',
  code: 'INVALID_DEVICE_RESULT',
  message: `Invalid ${fieldName}: ${err.message}`,
});

/** The 400 body for a request without the phone's result (an outdated app). */
const missingDeviceBody = (message) => ({
  success: false,
  error: 'device_result_required',
  code: 'DEVICE_RESULT_REQUIRED',
  message,
});

module.exports = {
  MAX_DEVICE_JSON_BYTES,
  DEVICE_ENGINE,
  DeviceResultError,
  parseDeviceField,
  validateEmotion,
  validateEyeDisease,
  validateBreed,
  validateOcr,
  markDevice,
  invalidDeviceBody,
  missingDeviceBody,
  // exported for tests
  _internal: { formatBreedName, eyeDisplayNames, BREED_SPECIES_BY_NAME, EMOTION_LABELS, EYE_CLASSES },
};
