// HTTP tests for POST /api/ocr/upload and POST /api/ocr/record/:id/reprocess:
// the phone reads every report and sends its reading (`device_ocr`).
// Real Express app + fake Supabase (tests/helpers/harness.js).
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const { startHarness, form } = require('./helpers/harness');
const S = require('./helpers/samples');

let h;
// One user per test keeps us under the OCR rate limit (10/min per user).
const users = Array.from({ length: 24 }, (_, i) => ({ id: crypto.randomUUID(), email: `o${i}@x.test`, name: `Owner ${i}`, role: 'user' }));
let next = 0;
let me;
// Fresh pet id per test: the access check caches pet owners.
let petId;
const PDF = { bytes: Buffer.from('%PDF-1.4 fake'), type: 'application/pdf', name: 'report.pdf' };

test.before(async () => {
  h = await startHarness();
});
test.after(async () => { await h.close(); });
test.beforeEach(() => {
  me = users[next++];
  petId = crypto.randomUUID();
  h.fake.reset({ users, pets: [{ id: petId, owner_id: me.id, name: 'Bruno', species: 'dog', breed: null }] });
});

test('no device_ocr (outdated app): refused, nothing stored', async () => {
  const res = await h.post('/api/ocr/upload', form('document', PDF, { pet_id: petId }), me);
  assert.equal(res.status, 400);
  assert.deepEqual(res.body, {
    success: false,
    error: 'device_result_required',
    code: 'DEVICE_RESULT_REQUIRED',
    message: 'Reports are now read on your phone. Please update the app and try again.',
  });
  assert.equal(h.fake.log.uploads.length, 0);
  assert.equal(h.fake.db.medical_records.length, 0);
});

test('device_ocr success: record saved with prefill and engine:"device"', async () => {
  const res = await h.post('/api/ocr/upload', form('document', {}, { pet_id: petId, record_type: 'Checkup', device_ocr: S.ocr() }), me);
  assert.equal(res.status, 201, JSON.stringify(res.body));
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

test('device_ocr no_text: record saved as failed', async () => {
  const message = 'No readable text was found in the document. Try a clearer, well-lit photo or a higher-quality scan.';
  const res = await h.post('/api/ocr/upload', form('document', {}, { device_ocr: { error: 'no_text', code: 'NO_TEXT', message } }), me);
  assert.equal(res.status, 201, JSON.stringify(res.body));
  assert.equal(res.body.record.ocr_status, 'failed');
  assert.deepEqual(res.body.ocr, { status: 'failed', error: 'no_text', code: 'NO_TEXT', message });
});

test('device_ocr invalid_input (e.g. password PDF): 400 and nothing stored', async () => {
  const message = 'This PDF is password protected. Please upload an unlocked copy.';
  const res = await h.post('/api/ocr/upload', form('document', PDF, { device_ocr: { error: 'invalid_input', message } }), me);
  assert.equal(res.status, 400);
  assert.deepEqual(res.body, { success: false, error: 'invalid_input', code: 'INVALID_INPUT', message });
  assert.equal(h.fake.log.uploads.length, 0);
  assert.equal(h.fake.db.medical_records.length, 0);
});

test('invalid device_ocr → 400 INVALID_DEVICE_RESULT, nothing stored', async () => {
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
  assert.equal(h.fake.log.uploads.length, 0);
});

test('device_ocr still checks pet access', async () => {
  h.fake.db.pets[0].owner_id = crypto.randomUUID();
  const res = await h.post('/api/ocr/upload', form('document', {}, { pet_id: petId, device_ocr: S.ocr() }), me);
  assert.equal(res.status, 404);
  assert.equal(h.fake.log.uploads.length, 0);
});

// ─── "Read again": the phone reads the stored document again ─────────────────
const NO_TEXT = { error: 'no_text', code: 'NO_TEXT', message: 'No readable text was found in the document.' };
const upload = async (deviceOcr, fields = {}) => {
  const res = await h.post('/api/ocr/upload', form('document', PDF, { pet_id: petId, device_ocr: deviceOcr, ...fields }), me);
  assert.equal(res.status, 201, JSON.stringify(res.body));
  return res.body.record;
};
const reprocess = (id, deviceOcr, user = me) => h.post(
  `/api/ocr/record/${id}/reprocess`,
  deviceOcr === undefined ? {} : { device_ocr: typeof deviceOcr === 'string' ? deviceOcr : JSON.stringify(deviceOcr) },
  user,
);

test('reprocess: a failed record is filled from the new reading, prefill and client id kept', async () => {
  const scanId = crypto.randomUUID();
  const record = await upload(NO_TEXT, { client_scan_id: scanId });
  assert.equal(record.ocr_status, 'failed');
  const res = await reprocess(record.id, S.ocr());
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.equal(res.body.success, true);
  assert.deepEqual(res.body.ocr, { status: 'completed', confidence: 0.8731, pages: 1, engine: 'device' });
  const saved = res.body.record;
  assert.equal(saved.id, record.id);
  assert.equal(saved.document_url, record.document_url);
  assert.equal(saved.ocr_status, 'completed');
  assert.equal(saved.extracted_text, S.ocr().text);
  assert.equal(saved.vet_name, 'Dr. Sara Khan');
  assert.equal(saved.visit_date, '2026-03-12');
  assert.equal(saved.pet.name, 'Bruno');
  assert.deepEqual(saved.structured_data._meta, { confidence: 0.8731, pages: 1, engine: 'device', client_scan_id: scanId });
  assert.equal(h.fake.log.uploads.length, 1); // only the upload stored a file
  assert.equal(h.fake.db.medical_records.length, 1);
});

test('reprocess: a vet name and date entered by hand are kept', async () => {
  const record = await upload(NO_TEXT, { vet_name: 'Dr Own', visit_date: '2026-01-02' });
  const res = await reprocess(record.id, S.ocr());
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.equal(res.body.record.vet_name, 'Dr Own');
  assert.equal(res.body.record.visit_date, '2026-01-02');
});

test('reprocess: no text again keeps the record (a hand-filled one stays "manual")', async () => {
  const record = await upload(NO_TEXT);
  let res = await reprocess(record.id, NO_TEXT);
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.equal(res.body.success, false);
  assert.equal(res.body.message, NO_TEXT.message);
  assert.equal(res.body.record.ocr_status, 'failed');

  const edited = await h.patch(`/api/ocr/record/${record.id}`, { summary: 'Typed by hand' }, me);
  assert.equal(edited.body.record.ocr_status, 'manual');
  res = await reprocess(record.id, NO_TEXT);
  assert.equal(res.body.success, false);
  assert.equal(res.body.record.ocr_status, 'manual');
  assert.equal(res.body.record.summary, 'Typed by hand');
});

test('reprocess without a reading (outdated app) or with an invalid one is refused, record unchanged', async () => {
  const record = await upload(S.ocr());
  const missing = await reprocess(record.id, undefined);
  assert.equal(missing.status, 400);
  assert.equal(missing.body.code, 'DEVICE_RESULT_REQUIRED');
  for (const bad of ['[]', '{oops', { ...S.ocr(), confidence: 87 }]) {
    const res = await reprocess(record.id, bad);
    assert.equal(res.status, 400, JSON.stringify(res.body));
    assert.equal(res.body.code, 'INVALID_DEVICE_RESULT');
  }
  const after = await h.get(`/api/ocr/record/${record.id}`, me);
  assert.deepEqual(after.body.record, record);
});

test("reprocess: someone else's record is not found, and a record without a document is refused", async () => {
  const record = await upload(S.ocr());
  const stranger = users[next++];
  const other = await reprocess(record.id, S.ocr(), stranger);
  assert.equal(other.status, 404);
  h.fake.db.medical_records[0].document_url = null;
  const none = await reprocess(record.id, S.ocr());
  assert.equal(none.status, 400);
  assert.match(none.body.message, /not available/);
});
