// HTTP tests for POST /api/ai/*: the phone runs every scan and sends its
// result (`device_result`); the server checks and stores it.
// Real Express app + fake Supabase (tests/helpers/harness.js).
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const { startHarness, form } = require('./helpers/harness');
const S = require('./helpers/samples');

let h;
// Several users so the per-user AI rate limit (20/min) is never hit.
const users = Array.from({ length: 6 }, (_, i) => ({ id: crypto.randomUUID(), email: `u${i}@x.test`, name: `User ${i}`, role: 'user' }));
const [owner, other, u3, u4, u5, u6] = users;
const petId = crypto.randomUUID();

const seed = () => {
  h.fake.reset({
    users,
    pets: [{ id: petId, owner_id: owner.id, name: 'Bruno', species: 'dog', breed: 'Unknown' }],
  });
};

test.before(async () => {
  h = await startHarness();
});
test.after(async () => { await h.close(); });
test.beforeEach(seed);

test('no device_result (outdated app): refused on every route, nothing stored', async () => {
  const wav = { type: 'audio/wav', name: 'a.wav' };
  const cases = [
    ['/api/ai/breed', 'image'], ['/api/ai/breed/dog', 'image'], ['/api/ai/breed/cat', 'image'],
    ['/api/ai/eye-disease', 'image'], ['/api/ai/eye-disease/dog', 'image'], ['/api/ai/eye-disease/cat', 'image'],
    ['/api/ai/emotion', 'audio'], ['/api/ai/emotion/dog', 'audio'], ['/api/ai/emotion/cat', 'audio'],
  ];
  for (const [url, field] of cases) {
    for (const extra of [{}, { device_result: '' }, { device_result: 'null' }]) {
      const res = await h.post(url, form(field, field === 'audio' ? wav : {}, { pet_id: petId, ...extra }), owner);
      assert.equal(res.status, 400, `${url}: ${JSON.stringify(res.body)}`);
      assert.deepEqual(res.body, {
        success: false,
        error: 'device_result_required',
        code: 'DEVICE_RESULT_REQUIRED',
        message: 'Scans now run on your phone. Please update the app and try again.',
      });
    }
  }
  assert.equal(h.fake.log.uploads.length, 0);
  assert.equal(h.fake.db.ai_predictions.length, 0);
  assert.equal(h.fake.db.pets[0].breed, 'Unknown');
});

test('device breed result: file stored, history saved, pet breed updated', async () => {
  const res = await h.post('/api/ai/breed/dog', form('image', {}, { pet_id: petId, device_result: S.mixedDogBreed() }), owner);
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.deepEqual(res.body.prediction.result, { ...S.mixedDogBreed(), engine: 'device' });
  assert.equal(res.body.prediction.prediction_type, 'breed_dog');
  assert.equal(res.body.prediction.confidence, 45);
  assert.equal(res.body.prediction.pet_id, petId);
  assert.match(res.body.prediction.input_url, /breed-detection\//);
  assert.equal(h.fake.log.uploads.length, 1);
  assert.equal(h.fake.db.ai_predictions.length, 1);
  // Mixed breeds are stored on the pet with their label.
  assert.equal(h.fake.db.pets[0].breed, 'Beagle / Pug mix');
});

test('device emotion result for cat and dog routes (and the generic /emotion route)', async () => {
  let res = await h.post('/api/ai/emotion/cat', form('audio', { type: 'audio/mp4', name: 'rec.m4a' }, { device_result: S.catEmotion() }), u3);
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.equal(res.body.prediction.prediction_type, 'emotion_cat');
  assert.equal(res.body.prediction.confidence, 81);
  assert.equal(res.body.prediction.result.engine, 'device');
  assert.equal(res.body.prediction.result.emotion, 'Happy');

  res = await h.post('/api/ai/emotion/dog', form('audio', { type: 'audio/wav', name: 'rec.wav' }, { device_result: S.dogEmotion() }), u3);
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.equal(res.body.prediction.prediction_type, 'emotion_dog');

  res = await h.post('/api/ai/emotion', form('audio', { type: 'audio/wav', name: 'rec.wav' }, { pet_type: 'dog', device_result: S.dogEmotion() }), u3);
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.equal(res.body.prediction.prediction_type, 'emotion_dog');

  // iOS uploads label every .wav audio/vnd.wave; it is stored as audio/wav.
  res = await h.post('/api/ai/emotion/cat', form('audio', { type: 'audio/vnd.wave', name: 'rec.wav' }, { device_result: S.catEmotion() }), u3);
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.equal(res.body.prediction.prediction_type, 'emotion_cat');
});

test('device eye-disease result is saved with the right prediction type', async () => {
  const res = await h.post('/api/ai/eye-disease/dog', form('image', {}, { device_result: S.dogEye() }), u4);
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.equal(res.body.prediction.prediction_type, 'eye_disease_dog');
  assert.equal(res.body.prediction.confidence, 91.2);
  assert.deepEqual(res.body.prediction.result, { ...S.dogEye(), engine: 'device' });
});

test('invalid device_result → 400 INVALID_DEVICE_RESULT, nothing stored', async () => {
  const cases = [
    ['/api/ai/breed/cat', 'image', S.dogBreed()], // dog breed on the cat route
    ['/api/ai/eye-disease/cat', 'image', S.dogEye()],
    ['/api/ai/emotion/dog', 'audio', S.catEmotion()],
    ['/api/ai/breed/dog', 'image', { ...S.dogBreed(), confidence: 1.5 }],
    ['/api/ai/breed/dog', 'image', '{not json'],
  ];
  for (const [url, field, payload] of cases) {
    const res = await h.post(url, form(field, field === 'audio' ? { type: 'audio/wav', name: 'a.wav' } : {}, { device_result: payload }), u5);
    assert.equal(res.status, 400, `${url}: ${JSON.stringify(res.body)}`);
    assert.equal(res.body.code, 'INVALID_DEVICE_RESULT');
    assert.equal(res.body.error, 'invalid_device_result');
  }
  assert.equal(h.fake.log.uploads.length, 0);
  assert.equal(h.fake.db.ai_predictions.length, 0);
});

test('device result still requires the file', async () => {
  const fd = new FormData();
  fd.append('device_result', JSON.stringify(S.dogBreed()));
  const res = await h.post('/api/ai/breed/dog', fd, u6);
  assert.equal(res.status, 400);
  assert.equal(res.body.message, 'Image required');
});

test("a pet the user can't access is not linked or updated", async () => {
  const res = await h.post('/api/ai/breed/dog', form('image', {}, { pet_id: petId, device_result: S.dogBreed() }), other);
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.equal(res.body.prediction.pet_id, null);
  assert.match(res.body.warning, /Selected pet was not found/);
  assert.equal(h.fake.db.pets[0].breed, 'Unknown');
});

test('history lists device results like any other prediction', async () => {
  await h.post('/api/ai/emotion/cat', form('audio', { type: 'audio/wav', name: 'a.wav' }, { device_result: S.catEmotion() }), u6);
  const res = await fetch(`${h.base}/api/ai/predictions?type=emotion_cat`, { headers: { Authorization: `Bearer tok-${u6.id}` } });
  const body = await res.json();
  assert.equal(res.status, 200);
  assert.equal(body.predictions.length, 1);
  assert.equal(body.predictions[0].result.engine, 'device');
});
