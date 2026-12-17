// Unit tests for utils/deviceResults.js (validation of on-device AI results).
// Run: npm test   (node --test)
const test = require('node:test');
const assert = require('node:assert/strict');
const d = require('../utils/deviceResults');
const S = require('./helpers/samples');

const rejects = (fn, re) => assert.throws(fn, (err) => err instanceof d.DeviceResultError && (!re || re.test(err.message)));

test('breed display names match app.py _format_breed_name', () => {
  const { formatBreedName } = d._internal;
  assert.equal(formatBreedName('dog_german_shepherd'), 'German Shepherd');
  assert.equal(formatBreedName('dog_shih_tzu'), 'Shih Tzu');
  assert.equal(formatBreedName('korat-cat'), 'Korat');
  assert.equal(formatBreedName('siberian-husky'), 'Siberian Husky');
  assert.equal(formatBreedName('cat_khao_manee'), 'Khao Manee');
  assert.equal(Object.keys(d._internal.BREED_SPECIES_BY_NAME).length, 23);
  assert.equal(d._internal.BREED_SPECIES_BY_NAME['Siberian Husky'], 'Dog');
  assert.equal(d._internal.BREED_SPECIES_BY_NAME.Korat, 'Cat');
});

test('eye display names match app.py (cat: underscores → spaces, dog: title case)', () => {
  assert.deepEqual(d._internal.eyeDisplayNames('cat'), ['Cataracts', 'Conjunctivitis', 'Corneal Ulcer', 'Glaucoma', 'Healthy', 'Uveitis']);
  assert.deepEqual(d._internal.eyeDisplayNames('dog'), ['Cataract', 'Cherry Eye', 'Conjunctivitis', 'Glaucoma', 'Iris Atrophy']);
});

test('parseDeviceField: absent / blank → undefined, bad JSON / non-object / oversized → error', () => {
  assert.equal(d.parseDeviceField(undefined, 'device_result'), undefined);
  assert.equal(d.parseDeviceField('', 'device_result'), undefined);
  assert.equal(d.parseDeviceField('null', 'device_result'), undefined);
  assert.deepEqual(d.parseDeviceField('{"a":1}', 'device_result'), { a: 1 });
  rejects(() => d.parseDeviceField('{oops', 'device_result'), /not valid JSON/);
  rejects(() => d.parseDeviceField('[1,2]', 'device_result'), /JSON object/);
  rejects(() => d.parseDeviceField('"str"', 'device_result'), /JSON object/);
  rejects(() => d.parseDeviceField(['{}', '{}'], 'device_result'), /single JSON string/);
  const big = JSON.stringify({ text: 'x'.repeat(d.MAX_DEVICE_JSON_BYTES) });
  rejects(() => d.parseDeviceField(big, 'device_result'), /too large/);
});

test('emotion: valid results pass unchanged, in Flask key order', () => {
  for (const [sample, pet] of [[S.catEmotion(), 'cat'], [S.dogEmotion(), 'dog']]) {
    const out = d.validateEmotion(sample, pet);
    assert.deepEqual(out, sample);
    assert.deepEqual(Object.keys(out), ['emotion', 'confidence', 'all_emotions', 'pet_type', 'advice', 'audio_duration_seconds']);
  }
  // A client-sent engine key is tolerated and dropped (the server sets it).
  assert.equal('engine' in d.validateEmotion({ ...S.catEmotion(), engine: 'device' }, 'cat'), false);
});

test('emotion: wrong labels, species, ranges and extra fields are rejected', () => {
  rejects(() => d.validateEmotion({ ...S.catEmotion(), emotion: 'Calm' }, 'cat'), /emotion/); // dog-only label
  rejects(() => d.validateEmotion(S.catEmotion(), 'dog'), /emotion|pet_type/);
  rejects(() => d.validateEmotion({ ...S.catEmotion(), confidence: 81 }, 'cat'), /between 0 and 1/);
  rejects(() => d.validateEmotion({ ...S.catEmotion(), confidence: '0.8' }, 'cat'), /between 0 and 1/);
  rejects(() => d.validateEmotion({ ...S.catEmotion(), confidence: NaN }, 'cat'), /between 0 and 1/);
  rejects(() => d.validateEmotion({ ...S.catEmotion(), all_emotions: { Happy: 0.8, Sleepy: 0.2 } }, 'cat'), /label/);
  rejects(() => d.validateEmotion({ ...S.catEmotion(), all_emotions: { Angry: 1 } }, 'cat'), /predicted emotion/);
  rejects(() => d.validateEmotion({ ...S.catEmotion(), advice: 'x'.repeat(501) }, 'cat'), /too long/);
  rejects(() => d.validateEmotion({ ...S.catEmotion(), extra: 1 }, 'cat'), /unknown field/);
  rejects(() => d.validateEmotion({ ...S.catEmotion(), audio_duration_seconds: -1 }, 'cat'), /seconds/);
  const { advice, ...noAdvice } = S.catEmotion();
  rejects(() => d.validateEmotion(noAdvice, 'cat'), /advice/);
});

test('eye disease: valid cat/dog results pass; foreign labels rejected', () => {
  assert.deepEqual(d.validateEyeDisease(S.catEye(), 'cat'), S.catEye());
  assert.deepEqual(d.validateEyeDisease(S.dogEye(), 'dog'), S.dogEye());
  rejects(() => d.validateEyeDisease(S.catEye(), 'dog'), /disease|pet_type/);
  rejects(() => d.validateEyeDisease({ ...S.dogEye(), disease: 'cherry eye' }, 'dog'), /disease/); // raw, not display
  rejects(() => d.validateEyeDisease({ ...S.catEye(), severity: 'Critical' }, 'cat'), /severity/);
  rejects(() => d.validateEyeDisease({ ...S.catEye(), all_diseases: { 'Corneal Ulcer': 0.77 } }, 'cat'), /label/);
  rejects(() => d.validateEyeDisease({ ...S.catEye(), all_diseases: {} }, 'cat'), /entries/);
});

test('breed: valid single, mixed and generic results pass', () => {
  assert.deepEqual(d.validateBreed(S.dogBreed(), 'dog'), S.dogBreed());
  assert.deepEqual(d.validateBreed(S.mixedDogBreed(), 'dog'), S.mixedDogBreed());
  assert.deepEqual(d.validateBreed(S.catBreed(), 'cat'), S.catBreed());
  assert.deepEqual(d.validateBreed(S.catBreed(), null), S.catBreed());
});

test('breed: species filter, unknown breeds and forged mixed labels are rejected', () => {
  rejects(() => d.validateBreed(S.dogBreed(), 'cat'), /breed/);
  rejects(() => d.validateBreed({ ...S.dogBreed(), breed: 'Golden Retriever' }, 'dog'), /breed/);
  rejects(() => d.validateBreed({ ...S.dogBreed(), species: 'Cat' }, null), /species/);
  rejects(() => d.validateBreed({ ...S.mixedDogBreed(), mixed_label: 'DROP TABLE pets' }, 'dog'), /mixed_label/);
  rejects(() => d.validateBreed({ ...S.mixedDogBreed(), mixed_breeds: ['Beagle'] }, 'dog'), /mixed_breeds/);
  rejects(() => d.validateBreed({ ...S.dogBreed(), mixed_label: 'Shiba mix' }, 'dog'), /empty/);
  rejects(() => d.validateBreed({ ...S.dogBreed(), top_breeds: [] }, 'dog'), /top_breeds/);
  rejects(() => d.validateBreed({ ...S.dogBreed(), top_breeds: [{ breed: 'Pug', confidence: 0.2, species: 'Cat' }] }, 'dog'), /species/);
  rejects(() => d.validateBreed({ ...S.dogBreed(), is_mixed: 'no' }, 'dog'), /is_mixed/);
});

test('headline label/confidence must agree with the per-label scores (as Flask builds them)', () => {
  // Emotion: predicted emotion must be the top score, confidence its score.
  rejects(() => d.validateEmotion({ ...S.catEmotion(), emotion: 'Angry' }, 'cat'), /confidence|higher score/);
  rejects(() => d.validateEmotion({ ...S.catEmotion(), confidence: 0.99 }, 'cat'), /confidence does not match/);
  // Eye: same, keyed by raw class name; severity follows app.py get_eye_severity().
  rejects(() => d.validateEyeDisease({ ...S.dogEye(), confidence: 0.5 }, 'dog'), /confidence does not match/);
  rejects(() => d.validateEyeDisease({
    ...S.dogEye(), disease: 'Conjunctivitis', confidence: 0.12, severity: 'Mild',
    recommendation: 'Consult a vet for antibiotic eye drops. Keep the eye clean.',
  }, 'dog'), /higher score/);
  rejects(() => d.validateEyeDisease({ ...S.catEye(), severity: 'Mild' }, 'cat'), /severity does not match/);
  const healthy = {
    ...S.catEye(), disease: 'Healthy', confidence: 0.9, severity: 'Normal',
    all_diseases: { ...S.catEye().all_diseases, Corneal_Ulcer: 0.1, Healthy: 0.9 },
  };
  assert.equal(d.validateEyeDisease(healthy, 'cat').severity, 'Normal');
  // Breed: top_breeds starts with the breed, is sorted and unique; top_predictions mirrors it.
  const b = S.dogBreed();
  rejects(() => d.validateBreed({ ...b, confidence: 0.9 }, 'dog'), /top_breeds must start/);
  rejects(() => d.validateBreed({ ...b, top_breeds: [...b.top_breeds].reverse(), top_predictions: [...b.top_predictions].reverse() }, 'dog'), /top_breeds must start|sorted/);
  rejects(() => d.validateBreed({ ...b, top_breeds: [b.top_breeds[0], b.top_breeds[0]], top_predictions: [b.top_predictions[0], b.top_predictions[0]] }, 'dog'), /twice/);
  rejects(() => d.validateBreed({ ...b, top_predictions: [b.top_predictions[0]] }, 'dog'), /top_predictions must match/);
  // Mixed: distinct breeds of one species (the label is written to the pet record).
  const m = S.mixedDogBreed();
  rejects(() => d.validateBreed({ ...m, mixed_breeds: ['Beagle', 'Beagle'], mixed_label: 'Beagle / Beagle mix' }, 'dog'), /twice/);
  rejects(() => d.validateBreed({ ...m, mixed_breeds: ['Beagle', 'Persian'], mixed_label: 'Beagle / Persian mix' }, null), /same species/);
});

test('ocr: a valid /ocr/extract payload passes unchanged', () => {
  const out = d.validateOcr(S.ocr());
  assert.equal(out.ok, true);
  assert.deepEqual(out.data, S.ocr());
});

test('ocr: device failures map to the runOcr() failure shape', () => {
  const noText = d.validateOcr({ error: 'no_text', code: 'NO_TEXT', message: 'No readable text was found in the document.' });
  assert.deepEqual(noText, { ok: false, status: 422, error: 'no_text', code: 'NO_TEXT', message: 'No readable text was found in the document.' });
  const locked = d.validateOcr({ error: 'invalid_input', message: 'This PDF is password protected. Please upload an unlocked copy.' });
  assert.equal(locked.status, 400);
  assert.equal(locked.code, 'INVALID_INPUT');
  rejects(() => d.validateOcr({ error: 'model_unavailable', message: 'x' }), /error/);
});

test('ocr: malformed payloads are rejected', () => {
  assert.equal(d.validateOcr({ ...S.ocr(), confidence: null }).data.confidence, null); // ML Kit on iOS gives no score
  rejects(() => d.validateOcr({ ...S.ocr(), confidence: undefined }), /confidence/);
  rejects(() => d.validateOcr({ ...S.ocr(), confidence: 1.2 }), /confidence/);
  rejects(() => d.validateOcr({ ...S.ocr(), pages: 0 }), /pages/);
  rejects(() => d.validateOcr({ ...S.ocr(), page_sources: ['ocr', 'ocr'] }), /page_sources/);
  rejects(() => d.validateOcr({ ...S.ocr(), page_sources: ['magic'] }), /page_sources/);
  rejects(() => d.validateOcr({ ...S.ocr(), text: '' }), /text/);
  rejects(() => d.validateOcr({ ...S.ocr(), truncated_pages: 'no' }), /truncated_pages/);
  const s = S.ocr();
  rejects(() => d.validateOcr({ ...s, structured: { ...s.structured, visit_date: '2026-02-30' } }), /visit_date/);
  rejects(() => d.validateOcr({ ...s, structured: { ...s.structured, password: 'x' } }), /unknown field/);
  rejects(() => d.validateOcr({ ...s, structured: { ...s.structured, weight_kg: 99999 } }), /weight_kg/);
  rejects(() => d.validateOcr({ ...s, structured: { ...s.structured, medications: [{ dosage: '5 mg' }] } }), /name is required/);
  rejects(() => d.validateOcr({ ...s, structured: { ...s.structured, vaccinations: [42] } }), /vaccinations/);
  rejects(() => d.validateOcr({ ...s, structured: { ...s.structured, lab_results: { WBC: 11 } } }), /lab_results/);
});

test('markDevice adds engine:"device" without touching the result', () => {
  const r = S.dogBreed();
  assert.deepEqual(d.markDevice(r), { ...r, engine: 'device' });
  assert.equal('engine' in r, false);
});
