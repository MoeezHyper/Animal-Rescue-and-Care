// PATCH /api/ocr/record/:id with `pet_id`: moving a saved medical record to
// another pet, or off every pet, through the real Express app and the fake
// Supabase client.
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const path = require('path');
const { startHarness } = require('./helpers/harness');

const id = () => crypto.randomUUID();

const owner = { id: id(), email: 'owner@x.test', name: 'Olivia', role: 'user' };
const other = { id: id(), email: 'other@x.test', name: 'Omar', role: 'user' };
const vet = { id: id(), email: 'vet@x.test', name: 'Sara', role: 'vet' };
const users = [owner, other, vet];

let h;
let cache;

test.before(async () => {
  h = await startHarness();
  cache = require(path.join(__dirname, '..', 'utils', 'cache'));
});
test.after(async () => { await h.close(); });

const pets = {
  bella: { id: id(), owner_id: owner.id, name: 'Bella', species: 'dog' },
  max: { id: id(), owner_id: owner.id, name: 'Max', species: 'cat' },
  rex: { id: id(), owner_id: other.id, name: 'Rex', species: 'dog' },
};

const seed = (overrides = {}) => {
  cache.clear();
  const record = {
    id: id(), pet_id: pets.bella.id, user_id: owner.id, record_type: 'Checkup',
    document_url: 'https://fake.supabase.co/storage/v1/object/public/uploads/medical-records/a.jpg',
    file_type: 'image/jpeg', ocr_status: 'completed', structured_data: {}, ...overrides,
  };
  h.fake.reset({
    users,
    pets: Object.values(pets),
    medical_records: [record],
    appointments: [{ id: id(), pet_id: pets.bella.id, owner_id: owner.id, vet_id: vet.id, status: 'confirmed', appointment_date: new Date().toISOString() }],
  });
  return record;
};
const row = (record) => h.fake.db.medical_records.find((r) => r.id === record.id);

test('the owner moves a record to another of their pets', async () => {
  const record = seed();
  const r = await h.patch(`/api/ocr/record/${record.id}`, { pet_id: pets.max.id }, owner);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(row(record).pet_id, pets.max.id);
  assert.equal(r.body.record.pet?.name, 'Max');
});

test('a record cannot be moved to someone else\'s pet', async () => {
  const record = seed();
  const r = await h.patch(`/api/ocr/record/${record.id}`, { pet_id: pets.rex.id }, owner);
  assert.equal(r.status, 404, JSON.stringify(r.body));
  assert.equal(row(record).pet_id, pets.bella.id);
});

test('a malformed pet id is rejected, not treated as unlinking', async () => {
  const record = seed();
  const r = await h.patch(`/api/ocr/record/${record.id}`, { pet_id: 'not-a-uuid' }, owner);
  assert.equal(r.status, 404, JSON.stringify(r.body));
  assert.equal(row(record).pet_id, pets.bella.id);
});

test('the uploader unlinks a record from its pet with null', async () => {
  const record = seed();
  const r = await h.patch(`/api/ocr/record/${record.id}`, { pet_id: null }, owner);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(row(record).pet_id, null);
  assert.equal(r.body.record.pet, null);
  // Still listed for the uploader.
  const list = await h.get('/api/ocr', owner);
  assert.ok(list.body.records.some((x) => x.id === record.id));
});

test('an empty string also unlinks', async () => {
  const record = seed();
  const r = await h.patch(`/api/ocr/record/${record.id}`, { pet_id: '' }, owner);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(row(record).pet_id, null);
});

test('the pet owner cannot unlink a record a vet added', async () => {
  const record = seed({ user_id: vet.id });
  const r = await h.patch(`/api/ocr/record/${record.id}`, { pet_id: null }, owner);
  assert.equal(r.status, 403, JSON.stringify(r.body));
  assert.equal(row(record).pet_id, pets.bella.id);
});

test('a record the caller does not own cannot be moved', async () => {
  const record = seed();
  const r = await h.patch(`/api/ocr/record/${record.id}`, { pet_id: pets.rex.id }, other);
  assert.equal(r.status, 404, JSON.stringify(r.body));
  assert.equal(row(record).pet_id, pets.bella.id);
});

test('moving to the same pet is a no-op success', async () => {
  const record = seed();
  const r = await h.patch(`/api/ocr/record/${record.id}`, { pet_id: pets.bella.id }, owner);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(row(record).pet_id, pets.bella.id);
});

test('moving a failed record does not mark it as filled in by hand', async () => {
  const record = seed({ ocr_status: 'failed' });
  const r = await h.patch(`/api/ocr/record/${record.id}`, { pet_id: pets.max.id }, owner);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(row(record).ocr_status, 'failed');
});

test('a move can come with other edits in the same request', async () => {
  const record = seed();
  const r = await h.patch(`/api/ocr/record/${record.id}`, { pet_id: pets.max.id, vet_name: 'Dr Khan' }, owner);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(row(record).pet_id, pets.max.id);
  assert.equal(row(record).vet_name, 'Dr Khan');
});

test('edits without pet_id leave the pet alone', async () => {
  const record = seed();
  const r = await h.patch(`/api/ocr/record/${record.id}`, { vet_name: 'Dr Khan' }, owner);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(row(record).pet_id, pets.bella.id);
});
