// Idempotent background saves: `client_scan_id` on /api/ai/* and /api/ocr/upload.
// The app retries a queued scan until the upload goes through; a retry of an
// upload that already succeeded (lost response, timeout) must return the row
// saved the first time instead of inserting a second one.
// Real Express app + fake Supabase + stub Flask (tests/helpers/harness.js).
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const { startHarness, form } = require('./helpers/harness');
const S = require('./helpers/samples');
const clientScan = require('../utils/clientScan');

let h;
// One user per test keeps us under the per-user AI (20/min) and OCR (10/min) limits.
const users = Array.from({ length: 40 }, (_, i) => ({ id: crypto.randomUUID(), email: `c${i}@x.test`, name: `Client ${i}`, role: 'user' }));
let next = 0;
let me;
let other;
let petId;

test.before(async () => {
  h = await startHarness();
  h.flask.routes['/predict/breed/dog'] = { status: 200, body: S.dogBreed() };
  h.flask.routes['/ocr/extract'] = { status: 200, body: S.ocr() };
});
test.after(async () => { await h.close(); });
test.beforeEach(() => {
  me = users[next++];
  other = users[next++];
  petId = crypto.randomUUID();
  h.fake.reset({ users, pets: [{ id: petId, owner_id: me.id, name: 'Bruno', species: 'dog', breed: 'Unknown' }] });
  h.flask.calls.length = 0;
});

test('AI: a duplicate submit returns the same row (no second insert, upload or breed update)', async () => {
  const id = crypto.randomUUID();
  const fields = { pet_id: petId, device_result: S.mixedDogBreed(), client_scan_id: id };
  const first = await h.post('/api/ai/breed/dog', form('image', {}, fields), me);
  assert.equal(first.status, 200, JSON.stringify(first.body));
  assert.equal(first.body.duplicate, undefined);
  assert.equal(first.body.prediction.result.client_scan_id, id);
  assert.equal(first.body.prediction.result.engine, 'device');
  assert.equal(h.fake.db.pets[0].breed, 'Beagle / Pug mix');

  // The pet's breed is edited by hand in between: a retry must not overwrite it.
  h.fake.db.pets[0].breed = 'Edited by owner';
  const again = await h.post('/api/ai/breed/dog', form('image', {}, fields), me);
  assert.equal(again.status, 200, JSON.stringify(again.body));
  assert.equal(again.body.duplicate, true);
  assert.equal(again.body.prediction.id, first.body.prediction.id);
  assert.deepEqual(again.body.prediction, first.body.prediction);
  assert.equal(h.fake.db.ai_predictions.length, 1);
  assert.equal(h.fake.log.uploads.length, 1);
  assert.equal(h.fake.db.pets[0].breed, 'Edited by owner');
  assert.equal(h.flask.calls.length, 0);
});

test('AI: server path (no device_result) with a client id is idempotent too (Flask called once)', async () => {
  const id = crypto.randomUUID();
  const a = await h.post('/api/ai/breed/dog', form('image', {}, { client_scan_id: id }), me);
  const b = await h.post('/api/ai/breed/dog', form('image', {}, { client_scan_id: id.toUpperCase() }), me);
  assert.equal(a.status, 200, JSON.stringify(a.body));
  assert.equal(b.status, 200, JSON.stringify(b.body));
  assert.equal(b.body.prediction.id, a.body.prediction.id);
  assert.equal(h.flask.calls.length, 1);
  assert.equal(h.fake.db.ai_predictions.length, 1);
  assert.deepEqual(a.body.prediction.result, { ...S.dogBreed(), client_scan_id: id });
});

test('AI: overlapping duplicate submits (retry while the first is still running) insert once', async () => {
  const id = crypto.randomUUID();
  const fields = { device_result: S.dogBreed(), client_scan_id: id };
  h.fake.hooks.uploadDelayMs = 60;
  const [a, b, c] = await Promise.all([1, 2, 3].map(() => h.post('/api/ai/breed/dog', form('image', {}, fields), me)));
  for (const r of [a, b, c]) assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(new Set([a, b, c].map((r) => r.body.prediction.id)).size, 1);
  assert.equal(h.fake.db.ai_predictions.length, 1);
  assert.equal(h.fake.log.uploads.length, 1);
  assert.equal(clientScan._locks.size, 0);
});

test("AI: the same client id from different users doesn't collide", async () => {
  const id = crypto.randomUUID();
  const a = await h.post('/api/ai/emotion/cat', form('audio', { type: 'audio/wav', name: 'a.wav' }, { device_result: S.catEmotion(), client_scan_id: id }), me);
  const b = await h.post('/api/ai/emotion/cat', form('audio', { type: 'audio/wav', name: 'a.wav' }, { device_result: S.catEmotion(), client_scan_id: id }), other);
  assert.equal(a.status, 200, JSON.stringify(a.body));
  assert.equal(b.status, 200, JSON.stringify(b.body));
  assert.notEqual(a.body.prediction.id, b.body.prediction.id);
  assert.equal(b.body.duplicate, undefined);
  assert.equal(a.body.prediction.user_id, me.id);
  assert.equal(b.body.prediction.user_id, other.id);
  assert.equal(h.fake.db.ai_predictions.length, 2);
});

test('AI: different client ids from one user are separate scans', async () => {
  const a = await h.post('/api/ai/eye-disease/dog', form('image', {}, { device_result: S.dogEye(), client_scan_id: crypto.randomUUID() }), me);
  const b = await h.post('/api/ai/eye-disease/dog', form('image', {}, { device_result: S.dogEye(), client_scan_id: crypto.randomUUID() }), me);
  assert.notEqual(a.body.prediction.id, b.body.prediction.id);
  assert.equal(h.fake.db.ai_predictions.length, 2);
});

test('AI: an invalid client id is rejected (400 INVALID_CLIENT_SCAN_ID), nothing stored', async () => {
  for (const bad of ['abc', '12345', `${crypto.randomUUID()}x`, "' or 1=1 --"]) {
    const res = await h.post('/api/ai/breed/dog', form('image', {}, { device_result: S.dogBreed(), client_scan_id: bad }), me);
    assert.equal(res.status, 400, `${bad}: ${JSON.stringify(res.body)}`);
    assert.equal(res.body.code, 'INVALID_CLIENT_SCAN_ID');
    assert.equal(res.body.error, 'invalid_client_scan_id');
  }
  // Sent twice → an array, not a single id.
  const fd = form('image', {}, { device_result: S.dogBreed() });
  fd.append('client_scan_id', crypto.randomUUID());
  fd.append('client_scan_id', crypto.randomUUID());
  const twice = await h.post('/api/ai/breed/dog', fd, me);
  assert.equal(twice.status, 400);
  assert.equal(twice.body.code, 'INVALID_CLIENT_SCAN_ID');
  assert.equal(h.fake.db.ai_predictions.length, 0);
  assert.equal(h.fake.log.uploads.length, 0);
});

test('AI: an invalid device result is still reported as INVALID_DEVICE_RESULT with a client id', async () => {
  const res = await h.post('/api/ai/breed/dog', form('image', {}, { device_result: { ...S.dogBreed(), confidence: 7 }, client_scan_id: crypto.randomUUID() }), me);
  assert.equal(res.status, 400);
  assert.equal(res.body.code, 'INVALID_DEVICE_RESULT');
});

test('AI: blank / "null" client ids behave like no id (old clients)', async () => {
  for (const blank of ['', 'null', 'undefined']) {
    const res = await h.post('/api/ai/breed/dog', form('image', {}, { device_result: S.dogBreed(), client_scan_id: blank }), me);
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.equal('client_scan_id' in res.body.prediction.result, false);
  }
  assert.equal(h.fake.db.ai_predictions.length, 3);
});

test('OCR: a duplicate upload returns the same record (200, duplicate) without storing the file again', async () => {
  const id = crypto.randomUUID();
  const fields = { pet_id: petId, record_type: 'Checkup', device_ocr: S.ocr(), client_scan_id: id };
  const first = await h.post('/api/ocr/upload', form('document', {}, fields), me);
  assert.equal(first.status, 201, JSON.stringify(first.body));
  assert.deepEqual(first.body.record.structured_data._meta, { confidence: 0.8731, pages: 1, engine: 'device', client_scan_id: id });

  const again = await h.post('/api/ocr/upload', form('document', {}, fields), me);
  assert.equal(again.status, 200, JSON.stringify(again.body));
  assert.equal(again.body.duplicate, true);
  assert.equal(again.body.record.id, first.body.record.id);
  assert.equal(again.body.record.pet.name, 'Bruno');
  assert.deepEqual(again.body.ocr, first.body.ocr);
  assert.equal(h.fake.db.medical_records.length, 1);
  assert.equal(h.fake.log.uploads.length, 1);
});

test('OCR: a device no_text record keeps the client id, so its retry is a duplicate too', async () => {
  const id = crypto.randomUUID();
  const message = 'No readable text was found in the document.';
  const fields = { device_ocr: { error: 'no_text', code: 'NO_TEXT', message }, client_scan_id: id };
  const first = await h.post('/api/ocr/upload', form('document', {}, fields), me);
  assert.equal(first.status, 201, JSON.stringify(first.body));
  assert.equal(first.body.record.ocr_status, 'failed');
  assert.deepEqual(first.body.record.structured_data, { _meta: { client_scan_id: id } });
  const again = await h.post('/api/ocr/upload', form('document', {}, fields), me);
  assert.equal(again.status, 200);
  assert.equal(again.body.record.id, first.body.record.id);
  assert.deepEqual(again.body.ocr, { status: 'failed' });
  assert.equal(h.fake.db.medical_records.length, 1);
});

test("OCR: different users don't collide; invalid ids are rejected", async () => {
  const id = crypto.randomUUID();
  const a = await h.post('/api/ocr/upload', form('document', {}, { device_ocr: S.ocr(), client_scan_id: id }), me);
  const b = await h.post('/api/ocr/upload', form('document', {}, { device_ocr: S.ocr(), client_scan_id: id }), other);
  assert.equal(a.status, 201);
  assert.equal(b.status, 201);
  assert.notEqual(a.body.record.id, b.body.record.id);
  const bad = await h.post('/api/ocr/upload', form('document', {}, { device_ocr: S.ocr(), client_scan_id: 'not-a-uuid' }), me);
  assert.equal(bad.status, 400);
  assert.equal(bad.body.code, 'INVALID_CLIENT_SCAN_ID');
  assert.equal(h.fake.db.medical_records.length, 2);
});

test('OCR: editing a record keeps its client id (a late retry still finds it)', async () => {
  const id = crypto.randomUUID();
  const first = await h.post('/api/ocr/upload', form('document', {}, { device_ocr: S.ocr(), client_scan_id: id }), me);
  const rec = first.body.record;
  const res = await fetch(`${h.base}/api/ocr/record/${rec.id}`, {
    method: 'PATCH',
    headers: { Authorization: `Bearer tok-${me.id}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ summary: 'Edited', structured_data: { diagnosis: 'Fine' } }),
  });
  assert.equal(res.status, 200);
  const again = await h.post('/api/ocr/upload', form('document', {}, { device_ocr: S.ocr(), client_scan_id: id }), me);
  assert.equal(again.status, 200);
  assert.equal(again.body.record.id, rec.id);
  assert.equal(again.body.record.summary, 'Edited');
});

test('parseClientScanId unit cases', () => {
  const id = crypto.randomUUID();
  assert.equal(clientScan.parseClientScanId(undefined), null);
  assert.equal(clientScan.parseClientScanId(' '), null);
  assert.equal(clientScan.parseClientScanId(id.toUpperCase()), id);
  assert.throws(() => clientScan.parseClientScanId([id]), clientScan.ClientScanIdError);
  assert.throws(() => clientScan.parseClientScanId('x'), /UUID/);
});
