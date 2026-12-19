// HTTP tests for the pet species guard on AI scans and for
// PATCH /api/ai/predictions/:id (add a quick check to a pet).
// Real Express app + fake Supabase + stub Flask (tests/helpers/harness.js).
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const { startHarness, form } = require('./helpers/harness');
const S = require('./helpers/samples');

let h;

// One fresh user (and fresh pet ids) per test, so rate limits and the cached
// pet owner never leak between tests.
const newUser = (tag = 'u') => {
  const id = crypto.randomUUID();
  return { id, email: `${tag}-${id.slice(0, 8)}@x.test`, name: `User ${tag}`, role: 'user' };
};
const newPet = (owner, extra = {}) => ({
  id: crypto.randomUUID(), owner_id: owner.id, name: 'Rex', species: 'dog', breed: 'Unknown', ...extra,
});
const newRow = (user, extra = {}) => ({
  id: crypto.randomUUID(),
  user_id: user.id,
  pet_id: null,
  prediction_type: 'breed_dog',
  input_url: null,
  result: S.dogBreed(),
  confidence: 68.12,
  created_at: new Date().toISOString(),
  ...extra,
});

const seed = ({ users = [], pets = [], ai_predictions = [] }) => {
  h.fake.reset({ users, pets, ai_predictions });
  h.flask.calls.length = 0;
};

const MISMATCH = /doesn't match Misu's species, so it was saved as a quick check/;

test.before(async () => {
  h = await startHarness();
  h.flask.routes['/predict/breed/dog'] = { status: 200, body: S.dogBreed() };
});
test.after(async () => { await h.close(); });

// ─── Species guard on new scans ──────────────────────────────────────────────

test('dog pet + dog breed scan: linked, no warning, breed updated', async () => {
  const user = newUser();
  const pet = newPet(user);
  seed({ users: [user], pets: [pet] });
  const res = await h.post('/api/ai/breed/dog', form('image', {}, { pet_id: pet.id, device_result: S.dogBreed() }), user);
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.equal(res.body.prediction.pet_id, pet.id);
  assert.equal(res.body.warning, undefined);
  assert.equal(h.fake.db.pets[0].breed, 'Shiba');
});

test('cat pet + dog breed scan: saved as a quick check with a warning, cat breed untouched', async () => {
  const user = newUser();
  const pet = newPet(user, { name: 'Misu', species: 'cat', breed: 'Korat' });
  seed({ users: [user], pets: [pet] });
  const res = await h.post('/api/ai/breed/dog', form('image', {}, { pet_id: pet.id, device_result: S.dogBreed() }), user);
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.equal(res.body.prediction.pet_id, null);
  assert.match(res.body.warning, MISMATCH);
  assert.equal(h.fake.db.pets[0].breed, 'Korat');
  assert.equal(h.fake.db.ai_predictions.length, 1);
  assert.equal(h.fake.db.ai_predictions[0].pet_id, null);
});

test('pets with no species stored are still linked', async () => {
  const user = newUser();
  const noSpecies = newPet(user, { species: null });
  const blank = newPet(user, { species: '' });
  seed({ users: [user], pets: [noSpecies, blank] });
  for (const pet of [noSpecies, blank]) {
    const res = await h.post(
      '/api/ai/emotion/cat',
      form('audio', { type: 'audio/wav', name: 'rec.wav' }, { pet_id: pet.id, device_result: S.catEmotion() }),
      user,
    );
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.equal(res.body.prediction.pet_id, pet.id);
    assert.equal(res.body.warning, undefined);
  }
});

test('species is compared trimmed and case-insensitive', async () => {
  const user = newUser();
  const pet = newPet(user, { species: ' Dog ' });
  seed({ users: [user], pets: [pet] });
  const res = await h.post('/api/ai/eye-disease/dog', form('image', {}, { pet_id: pet.id, device_result: S.dogEye() }), user);
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.equal(res.body.prediction.pet_id, pet.id);
  assert.equal(res.body.warning, undefined);
});

test('server path (Flask) applies the same guard', async () => {
  const user = newUser();
  const pet = newPet(user, { name: 'Misu', species: 'cat', breed: 'Korat' });
  seed({ users: [user], pets: [pet] });
  const res = await h.post('/api/ai/breed/dog', form('image', {}, { pet_id: pet.id }), user);
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.equal(h.flask.calls.length, 1);
  assert.equal(h.flask.calls[0].path, '/predict/breed/dog');
  assert.equal(res.body.prediction.pet_id, null);
  assert.match(res.body.warning, MISMATCH);
  assert.equal(h.fake.db.pets[0].breed, 'Korat');
});

test('generic /breed: a Dog result on a cat pet is a quick check and the breed is untouched', async () => {
  const user = newUser();
  const pet = newPet(user, { name: 'Misu', species: 'cat', breed: 'Korat' });
  seed({ users: [user], pets: [pet] });
  const res = await h.post('/api/ai/breed', form('image', {}, { pet_id: pet.id, device_result: S.dogBreed() }), user);
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.equal(res.body.prediction.pet_id, null);
  assert.match(res.body.warning, MISMATCH);
  assert.equal(h.fake.db.pets[0].breed, 'Korat');
  assert.equal(h.fake.db.ai_predictions[0].pet_id, null);
});

test('generic /breed (Flask): same guard; a matching species still links and updates the breed', async () => {
  const user = newUser();
  const cat = newPet(user, { name: 'Misu', species: 'cat', breed: 'Korat' });
  const dog = newPet(user, { name: 'Rex', species: 'dog', breed: 'Unknown' });
  seed({ users: [user], pets: [cat, dog] });
  h.flask.routes['/predict/breed'] = { status: 200, body: S.dogBreed() };

  let res = await h.post('/api/ai/breed', form('image', {}, { pet_id: cat.id }), user);
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.equal(h.flask.calls[0].path, '/predict/breed');
  assert.equal(res.body.prediction.pet_id, null);
  assert.match(res.body.warning, MISMATCH);
  assert.equal(h.fake.db.pets[0].breed, 'Korat');

  res = await h.post('/api/ai/breed', form('image', {}, { pet_id: dog.id }), user);
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.equal(res.body.prediction.pet_id, dog.id);
  assert.equal(res.body.warning, undefined);
  assert.equal(h.fake.db.pets[1].breed, 'Shiba');
});

// ─── PATCH /api/ai/predictions/:id ───────────────────────────────────────────

test('PATCH links a quick breed check to a pet and updates the breed', async () => {
  const user = newUser();
  const pet = newPet(user);
  const row = newRow(user);
  seed({ users: [user], pets: [pet], ai_predictions: [row] });
  const res = await h.patch(`/api/ai/predictions/${row.id}`, { pet_id: pet.id }, user);
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.equal(res.body.success, true);
  assert.equal(res.body.prediction.id, row.id);
  assert.equal(res.body.prediction.pet_id, pet.id);
  assert.equal(h.fake.db.ai_predictions[0].pet_id, pet.id);
  assert.equal(h.fake.db.pets[0].breed, 'Shiba');
});

test('PATCH clears the cached pet history', async () => {
  const user = newUser();
  const pet = newPet(user);
  const row = newRow(user);
  seed({ users: [user], pets: [pet], ai_predictions: [row] });
  const before = await h.get(`/api/ai/predictions?pet_id=${pet.id}`, user);
  assert.equal(before.status, 200);
  assert.deepEqual(before.body.predictions, []);

  const res = await h.patch(`/api/ai/predictions/${row.id}`, { pet_id: pet.id }, user);
  assert.equal(res.status, 200, JSON.stringify(res.body));

  const after = await h.get(`/api/ai/predictions?pet_id=${pet.id}`, user);
  assert.equal(after.status, 200);
  assert.equal(after.body.cached, undefined);
  assert.deepEqual(after.body.predictions.map((p) => p.id), [row.id]);
});

test("PATCH on another user's scan is not found", async () => {
  const owner = newUser('owner');
  const intruder = newUser('intruder');
  const pet = newPet(intruder);
  const row = newRow(owner);
  seed({ users: [owner, intruder], pets: [pet], ai_predictions: [row] });
  const res = await h.patch(`/api/ai/predictions/${row.id}`, { pet_id: pet.id }, intruder);
  assert.equal(res.status, 404);
  assert.equal(res.body.error, 'not_found');
  assert.equal(h.fake.db.ai_predictions[0].pet_id, null);
});

test("PATCH to someone else's pet is pet_not_found and changes nothing", async () => {
  const user = newUser();
  const stranger = newUser('stranger');
  const pet = newPet(stranger);
  const row = newRow(user);
  seed({ users: [user, stranger], pets: [pet], ai_predictions: [row] });
  const res = await h.patch(`/api/ai/predictions/${row.id}`, { pet_id: pet.id }, user);
  assert.equal(res.status, 404);
  assert.equal(res.body.error, 'pet_not_found');
  assert.equal(h.fake.db.ai_predictions[0].pet_id, null);
  assert.equal(h.fake.db.pets[0].breed, 'Unknown');
});

test('PATCH on a scan already saved to a pet: 409 for another pet, 200 unchanged for the same pet', async () => {
  const user = newUser();
  const linked = newPet(user, { name: 'Bruno' });
  const otherPet = newPet(user, { name: 'Max' });
  const row = newRow(user, { pet_id: linked.id });
  seed({ users: [user], pets: [linked, otherPet], ai_predictions: [row] });

  let res = await h.patch(`/api/ai/predictions/${row.id}`, { pet_id: otherPet.id }, user);
  assert.equal(res.status, 409);
  assert.equal(res.body.error, 'already_linked');
  assert.equal(h.fake.db.ai_predictions[0].pet_id, linked.id);

  res = await h.patch(`/api/ai/predictions/${row.id}`, { pet_id: linked.id }, user);
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.equal(res.body.unchanged, true);
  assert.equal(res.body.prediction.pet_id, linked.id);
});

test('PATCH a cat check onto a dog is a species mismatch', async () => {
  const user = newUser();
  const pet = newPet(user, { name: 'Bruno', species: 'Dog' });
  const row = newRow(user, { prediction_type: 'eye_disease_cat', result: S.catEye(), confidence: 77.31 });
  seed({ users: [user], pets: [pet], ai_predictions: [row] });
  const res = await h.patch(`/api/ai/predictions/${row.id}`, { pet_id: pet.id }, user);
  assert.equal(res.status, 422);
  assert.equal(res.body.error, 'species_mismatch');
  assert.match(res.body.message, /cat check, and Bruno is saved as a dog/);
  assert.equal(h.fake.db.ai_predictions[0].pet_id, null);
});

test('PATCH with a bad id is 404, without pet_id is 400', async () => {
  const user = newUser();
  const pet = newPet(user);
  const row = newRow(user);
  seed({ users: [user], pets: [pet], ai_predictions: [row] });

  let res = await h.patch('/api/ai/predictions/abc', { pet_id: pet.id }, user);
  assert.equal(res.status, 404);
  assert.equal(res.body.error, 'not_found');

  res = await h.patch(`/api/ai/predictions/${row.id}`, {}, user);
  assert.equal(res.status, 400);
  assert.equal(res.body.error, 'invalid_pet');
  assert.equal(h.fake.db.ai_predictions[0].pet_id, null);
});
