// Scanned date order: the backend asks Flask to read dates month first
// (date_order=mdy) only for countries that write them that way (US, PH), on
// upload and on reprocess. Everyone else, and old app builds, send exactly
// the same request as before (no extra field).
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const axios = require('axios');
const { startHarness, form } = require('./helpers/harness');
const S = require('./helpers/samples');

let h;
let bodies = [];
const users = Array.from({ length: 10 }, (_, i) => ({ id: crypto.randomUUID(), email: `d${i}@x.test`, name: `Owner ${i}`, role: 'user' }));
let next = 0;
const PDF = { bytes: Buffer.from('%PDF-1.4 fake'), type: 'application/pdf', name: 'report.pdf' };

test.before(async () => {
  h = await startHarness();
  h.flask.routes['/ocr/extract'] = { status: 200, body: S.ocr() };
  // Keep each multipart body the stub Flask receives (the stub records sizes only).
  h.flask.server.on('request', (req) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => bodies.push(Buffer.concat(chunks).toString('latin1')));
  });
});
test.after(async () => { await h.close(); });

const fresh = (extra = {}) => {
  const me = { ...users[next++], ...extra };
  h.fake.reset({ users: [me] });
  h.flask.calls.length = 0;
  bodies = [];
  return me;
};
const dateOrderField = (body) => /name="date_order"\r\n\r\nmdy\r\n/.test(body);
const hasDateOrder = (body) => body.includes('name="date_order"');

test('US: upload asks Flask for month-first dates', async () => {
  const me = fresh();
  const res = await h.post('/api/ocr/upload', form('document', PDF), me, { 'X-Region-Country': 'US' });
  assert.equal(res.status, 201, JSON.stringify(res.body));
  assert.equal(bodies.length, 1);
  assert.ok(dateOrderField(bodies[0]), bodies[0].slice(0, 400));
});

test('no header (old builds), PK and GB: the request is unchanged', async () => {
  for (const headers of [{}, { 'X-Region-Country': 'PK' }, { 'X-Region-Country': 'GB' }]) {
    const me = fresh();
    const res = await h.post('/api/ocr/upload', form('document', PDF), me, headers);
    assert.equal(res.status, 201, JSON.stringify(res.body));
    assert.equal(bodies.length, 1);
    assert.ok(!hasDateOrder(bodies[0]), JSON.stringify(headers));
  }
});

test('the account country counts when the app sends no header', async () => {
  const me = fresh({ user_metadata: { region: { detected: 'US' } } });
  const res = await h.post('/api/ocr/upload', form('document', PDF), me);
  assert.equal(res.status, 201, JSON.stringify(res.body));
  assert.ok(dateOrderField(bodies[0]));
});

test('reprocess passes the date order too', async (t) => {
  const me = fresh();
  const up = await h.post('/api/ocr/upload', form('document', PDF), me);
  assert.equal(up.status, 201, JSON.stringify(up.body));
  const recordId = up.body.record.id;
  // The stored document is downloaded from storage first: answer that locally.
  const realGet = axios.get;
  t.after(() => { axios.get = realGet; });
  axios.get = async (url, opts) => (String(url).startsWith('https://fake.supabase.co/')
    ? { data: PDF.bytes, headers: { 'content-type': 'application/pdf' } }
    : realGet(url, opts));

  bodies = [];
  const us = await h.post(`/api/ocr/record/${recordId}/reprocess`, {}, me, { 'X-Region-Country': 'US' });
  assert.equal(us.status, 200, JSON.stringify(us.body));
  assert.equal(bodies.length, 1);
  assert.ok(dateOrderField(bodies[0]));

  bodies = [];
  const pk = await h.post(`/api/ocr/record/${recordId}/reprocess`, {}, me);
  assert.equal(pk.status, 200, JSON.stringify(pk.body));
  assert.equal(bodies.length, 1);
  assert.ok(!hasDateOrder(bodies[0]));
});

test('flaskClient.postFile appends optional text fields', async () => {
  fresh();
  const flask = require('../services/flaskClient');
  await flask.postFile('/ocr/extract', Buffer.from('x'), { mimetype: 'image/jpeg', fields: { date_order: 'mdy', skip: undefined } });
  assert.ok(dateOrderField(bodies[0]));
  assert.ok(!bodies[0].includes('name="skip"'));
  bodies = [];
  await flask.postFile('/ocr/extract', Buffer.from('x'), { mimetype: 'image/jpeg' });
  assert.ok(!hasDateOrder(bodies[0]));
});
