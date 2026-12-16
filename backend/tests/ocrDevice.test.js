// HTTP tests for POST /api/ocr/upload with and without on-device OCR.
// Real Express app + fake Supabase + stub Flask (tests/helpers/harness.js).
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const { startHarness, form } = require('./helpers/harness');
const S = require('./helpers/samples');

let h;
// One user per test keeps us under the OCR rate limit (10/min per user).
const users = Array.from({ length: 10 }, (_, i) => ({ id: crypto.randomUUID(), email: `o${i}@x.test`, name: `Owner ${i}`, role: 'user' }));
let next = 0;
let me;
// Fresh pet id per test: the access check caches pet owners.
let petId;
const PDF = { bytes: Buffer.from('%PDF-1.4 fake'), type: 'application/pdf', name: 'report.pdf' };

test.before(async () => {
  h = await startHarness();
  h.flask.routes['/ocr/extract'] = { status: 200, body: S.ocr() };
});
test.after(async () => { await h.close(); });
test.beforeEach(() => {
  me = users[next++];
  petId = crypto.randomUUID();
  h.fake.reset({ users, pets: [{ id: petId, owner_id: me.id, name: 'Bruno', species: 'dog', breed: null }] });
  h.flask.calls.length = 0;
});

test('no device_ocr: Flask OCR runs and the record is saved as before', async () => {
  const res = await h.post('/api/ocr/upload', form('document', PDF, { pet_id: petId }), me);
  assert.equal(res.status, 201, JSON.stringify(res.body));
  assert.equal(h.flask.calls.length, 1);
  assert.equal(h.flask.calls[0].path, '/ocr/extract');
  assert.deepEqual(res.body.ocr, { status: 'completed', confidence: 0.8731, pages: 1 });
  assert.deepEqual(res.body.record.structured_data._meta, { confidence: 0.8731, pages: 1 });
});

test('device_ocr success: Flask skipped, record saved with prefill and engine:"device"', async () => {
  const res = await h.post('/api/ocr/upload', form('document', {}, { pet_id: petId, record_type: 'Checkup', device_ocr: S.ocr() }), me);
  assert.equal(res.status, 201, JSON.stringify(res.body));
  assert.equal(h.flask.calls.length, 0);
  assert.equal(h.fake.log.uploads.length, 1);
  const { record, ocr } = res.body;
  assert.deepEqual(ocr, { status: 'completed', confidence: 0.8731, pages: 1, engine: 'device' });
  assert.equal(record.ocr_status, 'completed');
  assert.equal(record.extracted_text, S.ocr().text);
  assert.equal(record.summary, S.ocr().summary);
  assert.equal(record.vet_name, 'Dr. Sara Khan'); // prefilled from structured
  assert.equal(record.visit_date, '2026-03-12');
  assert.equal(record.record_type, 'Checkup');
  assert.equal(record.pet.name, 'Bruno');
  const { _meta, ...structured } = record.structured_data;
  assert.deepEqual(structured, S.ocr().structured);
  assert.deepEqual(_meta, { confidence: 0.8731, pages: 1, engine: 'device' });
});

test('device_ocr: user-entered vet name / date win over the prefill', async () => {
  const res = await h.post('/api/ocr/upload', form('document', {}, { vet_name: 'Dr Own', visit_date: '2026-01-02', device_ocr: S.ocr() }), me);
  assert.equal(res.status, 201, JSON.stringify(res.body));
  assert.equal(res.body.record.vet_name, 'Dr Own');
  assert.equal(res.body.record.visit_date, '2026-01-02');
});

test('device_ocr no_text: record saved as failed (same as a Flask no_text)', async () => {
  const message = 'No readable text was found in the document. Try a clearer, well-lit photo or a higher-quality scan.';
  const res = await h.post('/api/ocr/upload', form('document', {}, { device_ocr: { error: 'no_text', code: 'NO_TEXT', message } }), me);
  assert.equal(res.status, 201, JSON.stringify(res.body));
  assert.equal(h.flask.calls.length, 0);
  assert.equal(res.body.record.ocr_status, 'failed');
  assert.deepEqual(res.body.ocr, { status: 'failed', error: 'no_text', code: 'NO_TEXT', message });
});

test('device_ocr invalid_input (e.g. password PDF): 400 and nothing stored (same as Flask)', async () => {
  const message = 'This PDF is password protected. Please upload an unlocked copy.';
  const res = await h.post('/api/ocr/upload', form('document', PDF, { device_ocr: { error: 'invalid_input', message } }), me);
  assert.equal(res.status, 400);
  assert.deepEqual(res.body, { success: false, error: 'invalid_input', code: 'INVALID_INPUT', message });
  assert.equal(h.fake.log.uploads.length, 0);
  assert.equal(h.fake.db.medical_records.length, 0);
});

test('invalid device_ocr → 400 INVALID_DEVICE_RESULT, nothing stored, Flask not called', async () => {
  const bad = [
    { ...S.ocr(), structured: { ...S.ocr().structured, evil: '<script>' } },
    { ...S.ocr(), confidence: 87 },
    { error: 'model_unavailable', message: 'x' },
    '[]',
  ];
  for (const payload of bad) {
    const res = await h.post('/api/ocr/upload', form('document', {}, { device_ocr: payload }), me);
    assert.equal(res.status, 400, JSON.stringify(res.body));
    assert.equal(res.body.code, 'INVALID_DEVICE_RESULT');
  }
  assert.equal(h.flask.calls.length, 0);
  assert.equal(h.fake.log.uploads.length, 0);
});

test('device_ocr still checks pet access', async () => {
  h.fake.db.pets[0].owner_id = crypto.randomUUID();
  const res = await h.post('/api/ocr/upload', form('document', {}, { pet_id: petId, device_ocr: S.ocr() }), me);
  assert.equal(res.status, 404);
  assert.equal(h.fake.log.uploads.length, 0);
});
