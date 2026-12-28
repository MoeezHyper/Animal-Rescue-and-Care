'use strict';
// (10) Background save queue (src/services/scanQueue.js): on-device results are
// shown at once and their upload is queued, persisted, retried and
// deduplicated. The real source is transpiled with the app's own Babel; the
// environment (AsyncStorage, file copies, upload API, timers, clock) is faked
// here, so every scenario is deterministic:
//   enqueue + immediate save, serialisation, retry/backoff, retryable vs
//   non-retryable errors, refused results (INVALID_DEVICE_RESULT), 401,
//   per-user isolation, idempotent retry after a timeout that actually
//   succeeded, give-up + manual retry, persistence across an app restart
//   (incl. a kill mid-upload), file cleanup, discard, AppState / network
//   nudges, list helpers for the history screens, 429 (Retry-After, no
//   backoff growth, queue-wide pause, no early wake-ups) and upload pacing.
const path = require('path');
const Module = require('module');
const assert = require('assert/strict');
const { FRONTEND, Suite } = require('../lib/util');

function loadQueue() {
  const babel = require(path.join(FRONTEND, 'node_modules/@babel/core'));
  const cjsPlugin = path.join(FRONTEND, 'node_modules/@babel/plugin-transform-modules-commonjs');
  const file = path.join(FRONTEND, 'src/services/scanQueue.js');
  const { code } = babel.transformFileSync(file, { babelrc: false, configFile: false, plugins: [cjsPlugin] });
  const m = new Module(file, module);
  m.filename = file;
  m.paths = Module._nodeModulePaths(path.dirname(file));
  m._compile(code, file);
  return m.exports;
}

const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const BREED = { breed: 'Shiba', confidence: 0.68, species: 'Dog', top_breeds: [], top_predictions: [], is_mixed: false, mixed_breeds: [], mixed_label: null };
const OCR = {
  text: 'Clinic\nDr. Sara Khan', structured: { vet_name: 'Dr. Sara Khan', visit_date: '2026-03-12', diagnosis: 'Otitis' },
  summary: 'Ear infection', confidence: 0.87, pages: 1, page_sources: ['ocr'], truncated_pages: false,
};

const netErr = () => Object.assign(new Error("Can't reach the server"), { isNetworkError: true });
const timeoutErr = () => Object.assign(new Error('The server is taking too long'), { isNetworkError: true, isTimeout: true });
// aiUpload's shape
const httpErr = (status, data = {}) => Object.assign(new Error(data.message || `HTTP ${status}`), {
  status, code: data.error || null, response: { status, data },
});
// axiosClient's wrapped shape (OCR uploads)
const axiosErr = (status, data = {}) => Object.assign(new Error(data.message || `HTTP ${status}`), { status, data });

class FakeForm {
  constructor() { this.parts = []; }
  append(k, v) { this.parts.push([k, v]); }
  get(k) { const p = this.parts.find(([n]) => n === k); return p ? p[1] : undefined; }
  keys() { return this.parts.map(([k]) => k); }
}

/** A deterministic world: clock, timers, storage, files, uploaders. */
function makeWorld(Q, opts = {}) {
  const w = {
    clock: opts.clock ?? 1_700_000_000_000,
    timers: [],
    seq: 0,
    store: opts.store || new Map(),
    files: opts.files || new Set(['file:///cache/ImagePicker/a.jpg', 'file:///cache/rec.m4a', 'file:///cache/doc.pdf']),
    copies: [],
    removed: [],
    calls: [],
    events: [],
    saved: [],
    logs: [],
    script: [], // queued uploader behaviours (functions) - default: success
    failStorage: false,
  };
  const storage = {
    getItem: async (k) => (w.store.has(k) ? w.store.get(k) : null),
    setItem: async (k, v) => { if (w.failStorage) throw new Error('disk full'); w.store.set(k, v); },
    removeItem: async (k) => { if (w.failStorage) throw new Error('disk full'); w.store.delete(k); },
  };
  const files = {
    persist: (uri, id, name) => {
      if (opts.copyFails) throw new Error('copy failed');
      const ext = (/\.[a-z0-9]+$/i.exec(name || uri) || [''])[0];
      const dest = `file:///documents/scan-queue/${id}${ext}`;
      if (!w.files.has(uri)) throw new Error('source missing');
      w.files.add(dest);
      w.copies.push([uri, dest]);
      return { uri: dest, size: 123 };
    },
    remove: (uri) => { w.removed.push(uri); w.files.delete(uri); },
    exists: (uri) => w.files.has(uri),
    resolve: (uri) => uri.replace(/^file:\/\/\/old-container\/documents\//, 'file:///documents/'),
    list: () => {
      if (opts.listFails) throw new Error('cannot list');
      return [...w.files]
        .filter((u) => u.startsWith('file:///documents/scan-queue/'))
        .map((u) => ({ uri: u, name: u.slice('file:///documents/scan-queue/'.length) }));
    },
  };
  const upload = (endpoint) => async (form, ctx) => {
    const call = { endpoint, form, ctx, user: w.q.getUser(), at: w.clock };
    w.calls.push(call);
    const next = w.script.shift();
    if (next) return next(call);
    return { data: { success: true, prediction: { id: `row-${w.calls.length}` } } };
  };
  const uploaders = {
    'ai/breed/dog': upload('ai/breed/dog'),
    'ai/emotion/cat': upload('ai/emotion/cat'),
    'ocr/upload': upload('ocr/upload'),
  };
  w.timersApi = {
    setTimeout: (fn, ms) => { const t = { id: ++w.seq, at: w.clock + Math.max(0, ms || 0), fn }; w.timers.push(t); return t.id; },
    clearTimeout: (id) => { w.timers = w.timers.filter((t) => t.id !== id); },
  };
  w.q = Q.createScanQueue({
    storage,
    files,
    uploaders,
    makeForm: () => new FakeForm(),
    now: () => w.clock,
    timers: w.timersApi,
    onSaved: (entry, data) => { w.saved.push({ entry, data }); },
    log: (...a) => w.logs.push(a.join(' ')),
    newId: opts.newId,
    probe: opts.probe,
    // Pacing between uploads is off unless a test asks for it (the tests
    // below were written for back-to-back uploads; pacing has its own tests).
    minGapMs: opts.minGapMs ?? 0,
    random: opts.random ?? (() => 0),
  });
  w.q.subscribe((e) => w.events.push(e.type));
  /** Let promise chains settle (real macrotasks; the queue's timers are fake). */
  w.settle = async () => { for (let i = 0; i < 8; i++) await new Promise((r) => setImmediate(r)); };
  /** Advance the fake clock, firing due timers in order. */
  w.tick = async (ms = 0) => {
    const end = w.clock + ms;
    await w.settle();
    for (;;) {
      w.timers.sort((a, b) => a.at - b.at || a.id - b.id);
      const t = w.timers[0];
      if (!t || t.at > end) break;
      w.timers.shift();
      w.clock = Math.max(w.clock, t.at);
      t.fn();
      await w.settle();
    }
    w.clock = end;
    await w.settle();
  };
  w.enqueueBreed = (extra = {}) => w.q.enqueue({
    kind: 'ai', endpoint: 'ai/breed/dog', fileField: 'image',
    file: { uri: 'file:///cache/ImagePicker/a.jpg', name: 'pet.jpg', type: 'image/jpeg' },
    fields: { pet_id: 'pet-1' }, payload: BREED, meta: { predictionType: 'breed_dog' }, ...extra,
  });
  w.index = () => JSON.parse(w.store.get('scanSync:v1:index') || '[]');
  return w;
}

module.exports = async function scanSyncSuite() {
  const s = new Suite('scanSync');
  const Q = loadQueue();
  const t = async (name, fn) => {
    try {
      await fn();
      s.check(name, true);
    } catch (e) {
      s.check(name, false, e && (e.stack || e.message).split('\n').slice(0, 3).join(' | '));
    }
  };

  await t('enqueue returns at once; the save starts right after (one upload with file, fields, device result, client id)', async () => {
    const w = makeWorld(Q);
    w.q.setUser('user-a');
    const r = w.enqueueBreed();
    assert.equal(r.status, 'pending');
    assert.match(r.id, UUID_V4);
    assert.equal(w.calls.length, 0, 'nothing uploaded synchronously');
    assert.equal(w.q.list().length, 1);
    await w.tick(0);
    assert.equal(w.calls.length, 1);
    const f = w.calls[0].form;
    assert.deepEqual(f.keys(), ['image', 'pet_id', 'device_result', 'client_scan_id']);
    assert.deepEqual(f.get('image'), { uri: `file:///documents/scan-queue/${r.id}.jpg`, name: 'pet.jpg', type: 'image/jpeg' });
    assert.equal(f.get('pet_id'), 'pet-1');
    assert.deepEqual(JSON.parse(f.get('device_result')), BREED);
    assert.equal(f.get('client_scan_id'), r.id);
    assert.equal(w.calls[0].user, 'user-a');
    const outcome = await r.promise;
    assert.equal(outcome.status, 'saved');
    assert.deepEqual(outcome.data, { success: true, prediction: { id: 'row-1' } });
    assert.equal(w.q.list().length, 0);
    assert.equal(w.saved.length, 1, 'onSaved (cache invalidation) ran');
    assert.equal(w.saved[0].entry.id, r.id);
    assert.deepEqual(w.q.getOutcome(r.id).status, 'saved');
    assert.ok(w.events.includes('enqueued') && w.events.includes('saved'));
    await w.q.settled();
    assert.deepEqual(w.index(), []);
    assert.equal(w.store.has(`scanSync:v1:entry:${r.id}`), false);
  });

  await t('the picked file is copied out of the cache; the copy (never the original) is deleted after the save', async () => {
    const w = makeWorld(Q);
    w.q.setUser('user-a');
    const r = w.enqueueBreed();
    await w.tick(0);
    assert.deepEqual(w.copies, [['file:///cache/ImagePicker/a.jpg', `file:///documents/scan-queue/${r.id}.jpg`]]);
    assert.deepEqual(w.removed, [`file:///documents/scan-queue/${r.id}.jpg`]);
    assert.ok(w.files.has('file:///cache/ImagePicker/a.jpg'));
  });

  await t('the copy failing falls back to the original file (scan still saved, original kept)', async () => {
    const w = makeWorld(Q, { copyFails: true });
    w.q.setUser('user-a');
    w.enqueueBreed();
    await w.tick(0);
    assert.equal(w.calls.length, 1);
    assert.equal(w.calls[0].form.get('image').uri, 'file:///cache/ImagePicker/a.jpg');
    assert.deepEqual(w.removed, []);
  });

  await t('uploads are serialised (one at a time, oldest first)', async () => {
    const w = makeWorld(Q);
    w.q.setUser('user-a');
    let inFlight = 0;
    let maxInFlight = 0;
    const order = [];
    const slow = (call) => new Promise((resolve) => {
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      order.push(call.form.get('client_scan_id'));
      w.timersApi.setTimeout(() => { inFlight -= 1; resolve({ data: { ok: true } }); }, 1000);
    });
    w.script.push(slow, slow, slow);
    const ids = [];
    ids.push(w.enqueueBreed().id);
    w.clock += 1;
    ids.push(w.enqueueBreed().id);
    w.clock += 1;
    ids.push(w.enqueueBreed().id);
    await w.tick(0);
    assert.equal(w.calls.length, 1);
    await w.tick(5000);
    assert.equal(w.calls.length, 3);
    assert.equal(maxInFlight, 1);
    assert.deepEqual(order, ids);
    assert.equal(w.q.list().length, 0);
  });

  await t('network errors retry with exponential backoff (5 s, 15 s, 1 min, 5 min, 15 min, 1 h cap)', async () => {
    const w = makeWorld(Q);
    w.q.setUser('user-a');
    for (let i = 0; i < 8; i++) w.script.push(() => { throw netErr(); });
    const r = w.enqueueBreed();
    await w.tick(0);
    assert.equal(w.calls.length, 1);
    let e = w.q.get(r.id);
    assert.equal(e.status, 'pending');
    assert.equal(e.attempts, 1);
    assert.equal(e.lastError.network, true);
    assert.equal(Q.describeSaveState(e, null), 'offline');
    const gaps = [5000, 15000, 60000, 300000, 900000, 3600000, 3600000];
    for (const gap of gaps) {
      const n = w.calls.length;
      await w.tick(gap - 1);
      assert.equal(w.calls.length, n, `no retry before ${gap} ms`);
      await w.tick(1);
      assert.equal(w.calls.length, n + 1, `retry at ${gap} ms`);
    }
    e = w.q.get(r.id);
    assert.equal(e.attempts, 8);
    assert.deepEqual(Q.BACKOFF_MS, [5000, 15000, 60000, 300000, 900000, 3600000]);
    // ...and then it goes through.
    await w.tick(3600000);
    assert.equal(w.q.list().length, 0);
    assert.equal((await r.promise).status, 'saved');
  });

  await t('error classification: retryable vs non-retryable (both error shapes)', async () => {
    const c = Q.classifySaveError;
    assert.equal(c(netErr()).kind, 'retry');
    assert.equal(c(netErr()).network, true);
    assert.equal(c(timeoutErr()).kind, 'retry');
    assert.equal(c(new Error('Network request failed')).kind, 'retry');
    for (const st of [500, 502, 503, 504, 429, 408]) {
      assert.equal(c(httpErr(st)).kind, 'retry', `${st}`);
      assert.equal(c(axiosErr(st)).kind, 'retry', `axios ${st}`);
      assert.equal(c(httpErr(st)).network, false);
    }
    assert.equal(c(httpErr(400, { code: 'INVALID_DEVICE_RESULT', message: 'Invalid device_result: x' })).kind, 'refused');
    assert.equal(c(axiosErr(400, { code: 'INVALID_DEVICE_RESULT' })).kind, 'refused');
    assert.equal(c(httpErr(401)).kind, 'auth');
    assert.equal(c(axiosErr(401)).kind, 'auth');
    for (const st of [400, 403, 404, 413, 422]) {
      assert.equal(c(httpErr(st, { code: 'X' })).kind, 'drop', `${st}`);
      assert.equal(c(axiosErr(st)).kind, 'drop', `axios ${st}`);
    }
    assert.equal(c(axiosErr(400, { error: 'invalid_input', code: 'INVALID_INPUT', message: 'Password PDF' })).message, 'Password PDF');
  });

  await t('5xx and 429 retry like network errors but are not "network" (no nudge)', async () => {
    const w = makeWorld(Q);
    w.q.setUser('user-a');
    w.script.push(() => { throw httpErr(503, { message: 'down' }); });
    const r = w.enqueueBreed();
    await w.tick(0);
    const e = w.q.get(r.id);
    assert.equal(e.lastError.status, 503);
    assert.equal(e.lastError.network, false);
    w.q.nudge();
    await w.tick(0);
    assert.equal(w.calls.length, 1, 'a working network does not retry a failing server early');
    await w.tick(5000);
    assert.equal(w.calls.length, 2);
  });

  const refusal = () => { throw httpErr(400, { error: 'invalid_device_result', code: 'INVALID_DEVICE_RESULT', message: 'Invalid device_result: breed' }); };
  await t('400 INVALID_DEVICE_RESULT on an AI scan -> dropped with a plain message, never sent without its result', async () => {
    const w = makeWorld(Q);
    w.q.setUser('user-a');
    w.script.push(refusal);
    const r = w.enqueueBreed();
    await w.tick(0);
    const o = await r.promise;
    assert.equal(o.status, 'dropped');
    assert.equal(o.reason, 'rejected');
    assert.match(o.message, /Update the app and scan again/);
    await w.tick(600000);
    assert.equal(w.calls.length, 1);
    assert.ok(w.calls[0].form.get('device_result'));
  });

  await t('400 INVALID_DEVICE_RESULT on a vet report -> sent once more as an unread report, so it is still saved', async () => {
    const enqueue = (w) => w.q.enqueue({
      kind: 'ocr', endpoint: 'ocr/upload', fileField: 'document', resultField: 'device_ocr',
      file: { uri: 'file:///cache/doc.pdf', name: 'r.pdf', type: 'application/pdf' }, fields: { pet_id: 'pet-1' },
      payload: { text: 'x', structured: {}, summary: 's' },
    });
    const w = makeWorld(Q);
    w.q.setUser('user-a');
    w.script.push(refusal);
    w.script.push(() => ({ data: { success: true, record: { id: 'rec-1' } } }));
    const r = enqueue(w);
    await w.tick(0);
    await w.tick(5000);
    assert.equal(w.calls.length, 2);
    assert.deepEqual(JSON.parse(w.calls[1].form.get('device_ocr')), Q.unreadReport());
    assert.equal(w.calls[1].form.get('client_scan_id'), r.id, 'still idempotent');
    assert.equal(w.calls[1].form.get('pet_id'), 'pet-1');
    const o = await r.promise;
    assert.equal(o.status, 'saved');
    assert.equal(o.data.record.id, 'rec-1');

    // Refused again: dropped, no loop.
    const w2 = makeWorld(Q);
    w2.q.setUser('user-a');
    w2.script.push(refusal);
    w2.script.push(refusal);
    const r2 = enqueue(w2);
    await w2.tick(0);
    await w2.tick(600000);
    assert.equal((await r2.promise).status, 'dropped');
    assert.equal(w2.calls.length, 2);
  });

  await t('403/404 (pet gone) and 413 are dropped with a reason; the copied file is deleted', async () => {
    for (const [status, reason] of [[404, 'not_found'], [403, 'not_found'], [413, 'too_large'], [400, 'rejected']]) {
      const w = makeWorld(Q);
      w.q.setUser('user-a');
      w.script.push(() => { throw axiosErr(status, { message: `nope ${status}` }); });
      const r = w.enqueueBreed();
      await w.tick(0);
      const o = await r.promise;
      assert.equal(o.status, 'dropped', `${status}`);
      assert.equal(o.reason, reason, `${status}`);
      assert.equal(o.message, `nope ${status}`);
      assert.equal(w.q.list().length, 0);
      assert.deepEqual(w.removed, [`file:///documents/scan-queue/${r.id}.jpg`]);
      assert.ok(w.events.includes('dropped'));
      assert.ok(w.logs.some((l) => l.includes('dropped')), 'reason logged');
      assert.equal(Q.describeSaveState(null, o), 'dropped');
    }
  });

  await t('401 waits for a sign-in (no retries meanwhile); the next sign-in / token refresh retries it', async () => {
    const w = makeWorld(Q);
    w.q.setUser('user-a');
    w.script.push(() => { throw httpErr(401, { message: 'Session expired' }); });
    const r = w.enqueueBreed();
    await w.tick(0);
    const e = w.q.get(r.id);
    assert.equal(e.waitingForAuth, true);
    assert.equal(Q.describeSaveState(e, null), 'auth');
    await w.tick(3 * 3600000);
    assert.equal(w.calls.length, 1, 'no retry while signed out of the session');
    w.q.setUser('user-a'); // TOKEN_REFRESHED / SIGNED_IN
    await w.tick(0);
    assert.equal(w.calls.length, 2);
    assert.equal((await r.promise).status, 'saved');
  });

  await t("per-user: only the signed-in user's scans are sent, never with another user's session", async () => {
    const w = makeWorld(Q);
    w.q.setUser('user-a');
    w.script.push(() => { throw netErr(); });
    const a = w.enqueueBreed();
    await w.tick(0);
    assert.equal(w.calls.length, 1);
    w.q.setUser(null); // logout: kept on the device
    await w.tick(3600000);
    assert.equal(w.calls.length, 1);
    w.q.setUser('user-b'); // someone else signs in
    await w.tick(3600000);
    assert.equal(w.calls.length, 1, "user-a's scan is not uploaded for user-b");
    assert.deepEqual(w.q.list(), [], "user-b doesn't see user-a's queue");
    assert.equal(w.q.list({ all: true }).length, 1);
    const b = w.enqueueBreed();
    assert.equal(w.q.get(b.id).userId, 'user-b');
    await w.tick(0);
    assert.equal(w.calls.length, 2);
    assert.equal(w.calls[1].user, 'user-b');
    assert.equal(w.calls[1].form.get('client_scan_id'), b.id);
    w.q.setUser('user-a'); // back: synced at once
    await w.tick(0);
    assert.equal(w.calls.length, 3);
    assert.equal(w.calls[2].user, 'user-a');
    assert.equal(w.calls[2].form.get('client_scan_id'), a.id);
    assert.equal((await a.promise).status, 'saved');
    assert.throws(() => { w.q.setUser(null); w.enqueueBreed(); }, /nobody is signed in/);
  });

  await t('idempotent retry: a timeout whose request actually succeeded is saved once (same client id)', async () => {
    const w = makeWorld(Q);
    w.q.setUser('user-a');
    // Backend stand-in honouring client_scan_id (backend utils/clientScan.js).
    const rows = new Map();
    const backend = (call) => {
      const key = `${call.user}:${call.form.get('client_scan_id')}`;
      if (!rows.has(key)) rows.set(key, { id: `row-${rows.size + 1}`, result: JSON.parse(call.form.get('device_result')) });
      return { data: { success: true, prediction: rows.get(key), duplicate: call.form.get('client_scan_id') && rows.size > 0 } };
    };
    w.script.push((call) => { backend(call); throw timeoutErr(); }); // saved, but the response is lost
    w.script.push((call) => backend(call));
    const r = w.enqueueBreed();
    await w.tick(0);
    assert.equal(w.q.get(r.id).lastError.network, true);
    await w.tick(5000);
    const o = await r.promise;
    assert.equal(o.status, 'saved');
    assert.equal(rows.size, 1, 'one history row');
    assert.equal(o.data.prediction.id, 'row-1');
    assert.equal(w.calls[0].form.get('client_scan_id'), w.calls[1].form.get('client_scan_id'));
  });

  await t('gives up after 7 days of failures (kept as "failed" for Retry / Discard); Retry revives it', async () => {
    const w = makeWorld(Q);
    w.q.setUser('user-a');
    for (let i = 0; i < 400; i++) w.script.push(() => { throw netErr(); });
    const r = w.enqueueBreed();
    await w.tick(0);
    await w.tick(Q.MAX_AGE_MS + 3600000);
    const e = w.q.get(r.id);
    assert.equal(e.status, 'failed');
    assert.equal(e.lastError.gaveUp, true);
    assert.equal(Q.describeSaveState(e, null), 'failed');
    assert.ok(w.events.includes('failed'));
    const n = w.calls.length;
    assert.ok(n > 150 && n < 200, `about one attempt an hour (${n})`);
    await w.tick(3 * 24 * 3600000);
    assert.equal(w.calls.length, n, 'no attempts after giving up');
    assert.equal(w.q.list().length, 1, 'still visible');
    assert.ok(w.files.has(e.file.uri), 'file kept for a manual retry');
    w.script.length = 0;
    assert.equal(w.q.retry(r.id), true);
    await w.tick(0);
    assert.equal(w.calls.length, n + 1);
    assert.equal((await r.promise).status, 'saved');
  });

  await t('discard: removes a queued (not uploading) scan and its file; resolves "discarded"', async () => {
    const w = makeWorld(Q);
    w.q.setUser('user-a');
    let release;
    w.script.push(() => new Promise((_, reject) => { release = () => reject(netErr()); }));
    const r = w.enqueueBreed();
    await w.tick(0);
    assert.equal(w.q.get(r.id).status, 'saving');
    assert.equal(w.q.discard(r.id), false, 'not while uploading');
    release();
    await w.tick(0);
    assert.equal(w.q.discard(r.id), true);
    const o = await r.promise;
    assert.equal(o.status, 'discarded');
    assert.equal(Q.describeSaveState(null, o), 'discarded');
    assert.deepEqual(w.removed, [`file:///documents/scan-queue/${r.id}.jpg`]);
    await w.q.settled();
    assert.deepEqual(w.index(), []);
    await w.tick(3600000);
    assert.equal(w.calls.length, 1);
  });

  await t('a file deleted from the device meanwhile -> dropped as file_missing (no endless retries)', async () => {
    const w = makeWorld(Q);
    w.q.setUser('user-a');
    w.script.push(() => { throw netErr(); });
    const r = w.enqueueBreed();
    await w.tick(0);
    w.files.delete(w.q.get(r.id).file.uri);
    await w.tick(5000);
    const o = await r.promise;
    assert.equal(o.status, 'dropped');
    assert.equal(o.reason, 'file_missing');
    assert.equal(w.calls.length, 1);
  });

  await t('persistence: entries survive an app restart (fresh queue from storage) and sync on sign-in', async () => {
    const w1 = makeWorld(Q);
    w1.q.setUser('user-a');
    w1.script.push(() => { throw netErr(); });
    const r = w1.enqueueBreed();
    const o = w1.q.enqueue({
      kind: 'ocr', endpoint: 'ocr/upload', fileField: 'document', resultField: 'device_ocr',
      file: { uri: 'file:///cache/doc.pdf', name: 'report.pdf', type: 'application/pdf' },
      fields: { record_type: 'Checkup', pet_id: '' }, payload: OCR, meta: { petName: null },
    });
    w1.script.push(() => { throw netErr(); });
    await w1.tick(0);
    await w1.q.settled();
    assert.equal(w1.calls.length, 2);
    assert.deepEqual(new Set(w1.index()), new Set([r.id, o.id]));

    // "Restart": new queue, same storage and files; the picker cache is gone.
    w1.files.delete('file:///cache/ImagePicker/a.jpg');
    w1.files.delete('file:///cache/doc.pdf');
    const w2 = makeWorld(Q, { store: w1.store, files: w1.files, clock: w1.clock + 60000 });
    await w2.q.init();
    assert.equal(w2.q.list({ all: true }).length, 2);
    assert.equal(w2.calls.length, 0, 'nothing sent before a user is known');
    w2.q.setUser('user-a');
    await w2.tick(0);
    assert.equal(w2.calls.length, 2);
    assert.equal(w2.calls[0].form.get('client_scan_id'), r.id, 'oldest first, same client id');
    assert.equal(w2.calls[1].form.get('client_scan_id'), o.id);
    assert.deepEqual(JSON.parse(w2.calls[1].form.get('device_ocr')), OCR);
    assert.equal(w2.calls[1].form.get('record_type'), 'Checkup');
    assert.equal(w2.calls[1].form.get('pet_id'), undefined, 'blank fields are not sent');
    assert.deepEqual(w2.calls[1].form.get('document'), { uri: `file:///documents/scan-queue/${o.id}.pdf`, name: 'report.pdf', type: 'application/pdf' });
    assert.equal(w2.q.list({ all: true }).length, 0);
    await w2.q.settled();
    assert.deepEqual(w2.index(), []);
    assert.equal([...w2.store.keys()].filter((k) => k.startsWith('scanSync:')).length, 1, 'only the (empty) index is left');
    assert.ok(!w2.files.has(`file:///documents/scan-queue/${r.id}.jpg`) && !w2.files.has(`file:///documents/scan-queue/${o.id}.pdf`));
  });

  await t('persistence: an app killed mid-upload retries the entry on the next start', async () => {
    const w1 = makeWorld(Q);
    w1.q.setUser('user-a');
    w1.script.push(() => new Promise(() => {})); // never answers (app killed)
    const r = w1.enqueueBreed();
    await w1.tick(0);
    await w1.q.settled();
    assert.equal(JSON.parse(w1.store.get(`scanSync:v1:entry:${r.id}`)).status, 'saving');
    const w2 = makeWorld(Q, { store: w1.store, files: w1.files, clock: w1.clock + 1000 });
    w2.q.setUser('user-a');
    await w2.tick(0);
    assert.equal(w2.calls.length, 1);
    assert.equal(w2.calls[0].form.get('client_scan_id'), r.id);
    assert.equal(w2.q.list().length, 0);
  });

  await t('persistence: a copy stored under an old app container path (iOS update) is re-pointed, not dropped', async () => {
    const w1 = makeWorld(Q);
    w1.q.setUser('user-a');
    w1.script.push(() => { throw netErr(); });
    const r = w1.enqueueBreed();
    await w1.tick(0);
    await w1.q.settled();
    const key = `scanSync:v1:entry:${r.id}`;
    const stored = JSON.parse(w1.store.get(key));
    stored.file.uri = stored.file.uri.replace('file:///documents/', 'file:///old-container/documents/');
    w1.store.set(key, JSON.stringify(stored));
    const w2 = makeWorld(Q, { store: w1.store, files: w1.files, clock: w1.clock + 1000 });
    w2.q.setUser('user-a');
    await w2.tick(0);
    assert.equal(w2.calls.length, 1);
    assert.equal(w2.calls[0].form.get('image').uri, `file:///documents/scan-queue/${r.id}.jpg`);
    assert.equal((await w2.q.waitFor(r.id)).status, 'saved');
    assert.deepEqual(w2.removed, [`file:///documents/scan-queue/${r.id}.jpg`]);
  });

  await t('a storage failure never blocks the upload', async () => {
    const w = makeWorld(Q);
    w.failStorage = true;
    w.q.setUser('user-a');
    const r = w.enqueueBreed();
    await w.tick(0);
    assert.equal((await r.promise).status, 'saved');
    assert.ok(w.logs.some((l) => l.includes('storage write failed')));
  });

  await t('AppState: no timers in the background; coming back to the foreground retries at once', async () => {
    const w = makeWorld(Q);
    w.q.setUser('user-a');
    w.script.push(() => { throw netErr(); });
    const r = w.enqueueBreed();
    await w.tick(0);
    assert.ok(w.timers.length > 0);
    w.q.setAppActive(false);
    assert.equal(w.timers.length, 0);
    await w.tick(10 * 60000);
    assert.equal(w.calls.length, 1);
    w.clock += 1000;
    w.q.setAppActive(true);
    await w.tick(0);
    assert.equal(w.calls.length, 2);
    assert.equal((await r.promise).status, 'saved');
  });

  await t('while active the queue re-checks at least every minute (light interval)', async () => {
    const w = makeWorld(Q);
    w.q.setUser('user-a');
    for (let i = 0; i < 6; i++) w.script.push(() => { throw netErr(); });
    w.enqueueBreed();
    await w.tick(0);
    await w.tick(5000 + 15000 + 60000 + 300000);
    assert.equal(w.calls.length, 5);
    assert.ok(w.timers.length === 1 && w.timers[0].at - w.clock <= Q.TICK_MS, 'next check within a minute');
  });

  await t('network nudge: a successful call elsewhere retries offline scans now (throttled)', async () => {
    const w = makeWorld(Q);
    w.q.setUser('user-a');
    w.script.push(() => { throw netErr(); }, () => { throw netErr(); });
    const r = w.enqueueBreed();
    await w.tick(0);
    await w.tick(1000);
    w.q.nudge();
    await w.tick(0);
    assert.equal(w.calls.length, 2, 'nudged retry');
    await w.tick(1000);
    w.q.nudge(); // within 10 s of the last nudge
    await w.tick(0);
    assert.equal(w.calls.length, 2, 'throttled');
    await w.tick(15000);
    assert.equal(w.calls.length, 3);
    assert.equal((await r.promise).status, 'saved');
  });

  await t('reachability probe: scans waiting because the phone was offline retry as soon as the server is reachable again', async () => {
    const net = { up: false, probes: 0 };
    const w = makeWorld(Q, { probe: async () => { net.probes += 1; return net.up; } });
    w.q.setUser('user-a');
    // offline for a long time: attempts climb to the 1 h backoff
    for (let i = 0; i < 6; i++) w.script.push(() => { throw netErr(); });
    const r = w.enqueueBreed();
    await w.tick(0);
    await w.tick(5000 + 15000 + 60000 + 300000 + 900000);
    assert.equal(w.calls.length, 6);
    const e = w.q.list()[0];
    assert.equal(e.nextAttemptAt - w.clock > 30 * 60000, true, 'waiting out the 1 h backoff');
    assert.ok(net.probes >= 2, 'probed while offline');
    assert.ok(w.timers.length === 1 && w.timers[0].at - w.clock <= Q.PROBE_MS, 'next check within PROBE_MS');
    net.up = true;
    await w.tick(Q.PROBE_MS);
    assert.equal(w.calls.length, 7, 'retried right after the server became reachable');
    assert.equal((await r.promise).status, 'saved');
    const n = net.probes;
    await w.tick(5 * Q.PROBE_MS);
    assert.equal(net.probes, n, 'no probes once nothing waits');
  });

  await t('reachability probe: never wakes timeouts or a scan that failed again while the server answered (no hammering); idle in the background', async () => {
    const net = { up: true, probes: 0 };
    const w = makeWorld(Q, { probe: async () => { net.probes += 1; return net.up; } });
    w.q.setUser('user-a');
    w.script.push(() => { throw netErr(); }, () => { throw netErr(); }, () => { throw netErr(); });
    w.enqueueBreed();
    await w.tick(0); // fails (1), backoff 5 s; probe says reachable -> no wake
    await w.tick(5000); // fails (2), backoff 15 s
    await w.tick(15000); // fails (3), backoff 60 s
    assert.equal(w.calls.length, 3);
    await w.tick(Q.PROBE_MS);
    assert.equal(w.calls.length, 3, 'reachable server + failing upload: waits out the backoff');
    await w.tick(60000);
    assert.equal(w.calls.length, 4, 'backoff still applies');
    // timeouts are never woken by a probe
    const w2 = makeWorld(Q, { probe: async () => { net.probes += 1; return net.up; } });
    w2.q.setUser('user-a');
    for (let i = 0; i < 6; i++) w2.script.push(() => { throw timeoutErr(); });
    w2.enqueueBreed();
    await w2.tick(0);
    await w2.tick(5000 + 15000 + 60000 + 300000 + 900000);
    assert.equal(w2.calls.length, 6);
    assert.equal(w2.q.list()[0].lastError.timeout, true);
    net.up = false;
    await w2.tick(Q.PROBE_MS);
    net.up = true;
    await w2.tick(2 * Q.PROBE_MS);
    assert.equal(w2.calls.length, 6, 'timeout waits out its backoff');
    // background: no probes
    const w3 = makeWorld(Q, { probe: async () => { net.probes += 1; return false; } });
    w3.q.setUser('user-a');
    w3.script.push(() => { throw netErr(); });
    w3.enqueueBreed();
    await w3.tick(0);
    w3.q.setAppActive(false);
    const p = net.probes;
    await w3.tick(10 * Q.PROBE_MS);
    assert.equal(net.probes, p, 'no probes in the background');
    assert.equal(w3.timers.length, 0);
  });

  await t('retryAll: every entry of the user is tried now (also failed ones)', async () => {
    const w = makeWorld(Q);
    w.q.setUser('user-a');
    w.script.push(() => { throw netErr(); }, () => { throw netErr(); });
    w.enqueueBreed();
    w.clock += 1;
    w.enqueueBreed();
    await w.tick(0);
    assert.equal(w.calls.length, 2);
    assert.equal(w.q.retryAll(), 2);
    await w.tick(0);
    assert.equal(w.calls.length, 4);
    assert.equal(w.q.list().length, 0);
  });

  await t('retryAll also retries a scan that waited for a sign-in after a 401', async () => {
    const w = makeWorld(Q);
    w.q.setUser('user-a');
    w.script.push(() => { throw httpErr(401, { message: 'Session expired' }); });
    const r = w.enqueueBreed();
    await w.tick(0);
    assert.equal(w.q.get(r.id).waitingForAuth, true);
    assert.equal(w.q.retryAll(), 1);
    await w.tick(0);
    assert.equal(w.calls.length, 2);
    assert.equal((await r.promise).status, 'saved');
  });

  await t('enqueue validates its input; list filters by kind and pet', async () => {
    const w = makeWorld(Q);
    w.q.setUser('user-a');
    assert.throws(() => w.q.enqueue({ endpoint: 'ai/nope', fileField: 'image', file: { uri: 'x' } }), /unknown endpoint/);
    assert.throws(() => w.q.enqueue({ endpoint: 'ai/breed/dog', fileField: 'image' }), /file is required/);
    w.script.push(() => { throw netErr(); }, () => { throw netErr(); }, () => { throw netErr(); });
    w.enqueueBreed();
    w.enqueueBreed({ fields: { pet_id: 'pet-2' } });
    w.q.enqueue({
      kind: 'ocr', endpoint: 'ocr/upload', fileField: 'document', resultField: 'device_ocr',
      file: { uri: 'file:///cache/doc.pdf', name: 'r.pdf', type: 'application/pdf' }, payload: OCR,
    });
    await w.tick(0);
    assert.equal(w.q.list().length, 3);
    assert.equal(w.q.list({ kind: 'ai' }).length, 2);
    assert.equal(w.q.list({ kind: 'ai', petId: 'pet-2' }).length, 1);
    assert.equal(w.q.list({ kind: 'ocr' }).length, 1);
    const snap = w.q.getSnapshot();
    assert.ok(Object.isFrozen(snap) && Object.isFrozen(snap[0]));
    assert.equal(snap[0].kind, 'ocr', 'newest first');
  });

  await t('toPendingPrediction: history-row shape for "Waiting to sync" items', async () => {
    const w = makeWorld(Q);
    w.q.setUser('user-a');
    w.script.push(() => { throw netErr(); });
    const r = w.enqueueBreed();
    await w.tick(0);
    const p = Q.toPendingPrediction(w.q.get(r.id));
    assert.equal(p.id, `pending:${r.id}`);
    assert.equal(p.pending, true);
    assert.equal(p.prediction_type, 'breed_dog');
    assert.equal(p.pet_id, 'pet-1');
    assert.equal(p.confidence, 68);
    assert.deepEqual(p.result, { ...BREED, engine: 'device' });
    assert.equal(p.input_url, `file:///documents/scan-queue/${r.id}.jpg`);
    assert.equal(p.syncState, 'offline');
    assert.equal(new Date(p.created_at).getTime(), w.q.get(r.id).createdAt);
  });

  await t('toPendingRecord: same prefill / _meta the backend stores; no_text -> failed record', async () => {
    const base = { id: 'x', userId: 'u', createdAt: Date.UTC(2026, 2, 20), file: { uri: 'file:///d/x.pdf', type: 'application/pdf' }, status: 'pending' };
    let rec = Q.toPendingRecord({ ...base, fields: { record_type: 'Checkup', pet_id: 'p1' }, payload: OCR, meta: { petName: 'Bruno' } });
    assert.equal(rec.vet_name, 'Dr. Sara Khan');
    assert.equal(rec.visit_date, '2026-03-12');
    assert.equal(rec.record_type, 'Checkup');
    assert.deepEqual(rec.pet, { id: 'p1', name: 'Bruno' });
    assert.equal(rec.ocr_status, 'completed');
    assert.equal(rec.summary, 'Ear infection');
    assert.deepEqual(rec.structured_data._meta, { confidence: 0.87, pages: 1, engine: 'device' });
    assert.equal(rec.document_url, null);
    assert.equal(rec.local_uri, 'file:///d/x.pdf');
    rec = Q.toPendingRecord({ ...base, fields: { vet_name: 'Dr Own', visit_date: '2026-01-02' }, payload: { ...OCR, structured: { visit_date: '2026-02-30' } } });
    assert.equal(rec.vet_name, 'Dr Own');
    assert.equal(rec.visit_date, '2026-01-02');
    assert.equal(rec.record_type, 'Other');
    rec = Q.toPendingRecord({ ...base, fields: {}, payload: { ...OCR, structured: { visit_date: '2026-02-30' } } });
    assert.equal(rec.visit_date, null, 'invalid dates are not prefilled (backend isValidDate)');
    rec = Q.toPendingRecord({ ...base, fields: {}, payload: { error: 'no_text', code: 'NO_TEXT', message: 'No text' } });
    assert.equal(rec.ocr_status, 'failed');
    assert.equal(rec.ocr_message, 'No text');
    assert.deepEqual(rec.structured_data, {});
    assert.equal(rec.summary, null);
  });

  await t("each upload gets its owner (ctx.isCurrentUser) and stops when another user signs in mid-upload", async () => {
    const w = makeWorld(Q);
    w.q.setUser('user-a');
    let release;
    // The API layer (aiUpload / axios 401 refresh) checks ctx before every
    // (re)send and throws err.userChanged once the owner is gone.
    w.script.push((call) => new Promise((_, reject) => {
      release = () => reject(Object.assign(new Error('switched'), { userChanged: !call.ctx.isCurrentUser() }));
    }));
    const r = w.enqueueBreed();
    await w.tick(0);
    const ctx = w.calls[0].ctx;
    assert.equal(ctx.userId, 'user-a');
    assert.equal(ctx.isCurrentUser(), true);
    w.q.setUser(null);
    w.q.setUser('user-b');
    assert.equal(ctx.isCurrentUser(), false, 'owner no longer signed in');
    release();
    await w.tick(3600000);
    assert.equal(Q.classifySaveError(Object.assign(new Error('x'), { userChanged: true })).kind, 'auth');
    const e = w.q.list({ all: true })[0];
    assert.equal(e.waitingForAuth, true);
    assert.equal(w.calls.length, 1, 'never re-sent while user-b is signed in');
    w.q.setUser('user-a');
    await w.tick(0);
    assert.equal(w.calls.length, 2);
    assert.equal(w.calls[1].user, 'user-a');
    assert.equal((await r.promise).status, 'saved');
  });

  await t('orphan copies (no stored entry) are deleted on start; live copies and other files are kept', async () => {
    const w1 = makeWorld(Q);
    w1.q.setUser('user-a');
    w1.script.push(() => { throw netErr(); });
    const r = w1.enqueueBreed();
    await w1.tick(0);
    await w1.q.settled();
    const live = `file:///documents/scan-queue/${r.id}.jpg`;
    const orphan = 'file:///documents/scan-queue/0b6f3a52-1c2d-4e5f-8a9b-0c1d2e3f4a5b.jpg';
    const other = 'file:///documents/scan-queue/notes.txt';
    w1.files.add(orphan);
    w1.files.add(other);
    const w2 = makeWorld(Q, { store: w1.store, files: w1.files, clock: w1.clock + 1000 });
    await w2.q.init();
    assert.deepEqual(w2.removed, [orphan]);
    assert.ok(w2.files.has(live) && w2.files.has(other));
    // An unreadable queue never deletes anything.
    w1.files.add(orphan);
    const broken = new Map(w1.store);
    broken.set(`scanSync:v1:entry:${r.id}`, '{not json');
    const w3 = makeWorld(Q, { store: broken, files: w1.files });
    await w3.q.init();
    assert.deepEqual(w3.removed, [], 'no clean-up when an entry could not be read');
    const w4 = makeWorld(Q, { store: w1.store, files: w1.files, listFails: true });
    await w4.q.init();
    assert.equal(w4.q.list({ all: true }).length, 1, 'a failing listing is harmless');
  });

  await t('no work is scheduled by a network nudge while the app is in the background', async () => {
    const w = makeWorld(Q);
    w.q.setUser('user-a');
    w.script.push(() => { throw netErr(); });
    w.enqueueBreed();
    await w.tick(0);
    w.q.setAppActive(false);
    await w.tick(20000);
    w.q.nudge();
    assert.equal(w.timers.length, 0);
    await w.tick(60000);
    assert.equal(w.calls.length, 1);
  });

  // ── 429 (rate limited) ──
  // aiUpload / axiosClient set err.retryAfterMs from Retry-After.
  const rateErr = (retryAfterMs, shape = 'fetch') => {
    const data = { success: false, code: 'RATE_LIMITED', message: 'Too many uploads in a short time.', retryAfter: Math.ceil(retryAfterMs / 1000) };
    const e = shape === 'fetch' ? httpErr(429, data) : axiosErr(429, data);
    e.rateLimited = true;
    e.retryAfterMs = retryAfterMs;
    return e;
  };

  await t('429: classifySaveError carries retryAfterMs (fetch-style and axios-style errors, body retryAfter, default)', async () => {
    const c = Q.classifySaveError;
    const a = c(rateErr(30000));
    assert.equal(a.kind, 'retry');
    assert.equal(a.rateLimited, true);
    assert.equal(a.retryAfterMs, 30000);
    assert.equal(a.network, false);
    assert.equal(a.message, 'Too many uploads in a short time.');
    assert.equal(c(rateErr(12000, 'axios')).retryAfterMs, 12000);
    // no retryAfterMs on the error: the body's retryAfter (seconds) is used
    assert.equal(c(httpErr(429, { message: 'slow', retryAfter: 7 })).retryAfterMs, 7000);
    assert.equal(c(axiosErr(429, { message: 'slow', retryAfter: 9 })).retryAfterMs, 9000);
    // nothing at all: default
    assert.equal(c(httpErr(429, { message: 'slow' })).retryAfterMs, Q.RATE_LIMIT_DEFAULT_WAIT_MS);
    // other retryable statuses carry none
    assert.equal(c(httpErr(503)).retryAfterMs, undefined);
    assert.equal(c(httpErr(503)).rateLimited, undefined);
  });

  await t('429: next attempt waits Retry-After (+ jitter), not the 5 s backoff; attempts not incremented; shown as "saving"', async () => {
    const w = makeWorld(Q);
    w.q.setUser('user-a');
    w.script.push(() => { throw rateErr(30000); });
    const r = w.enqueueBreed();
    await w.tick(0);
    assert.equal(w.calls.length, 1);
    assert.equal(w.calls[0].ctx.background, true, 'uploads are flagged as background work');
    let e = w.q.get(r.id);
    assert.equal(e.status, 'pending');
    assert.equal(e.attempts, 0, 'a 429 is not a failed attempt');
    assert.equal(e.lastError.status, 429);
    assert.equal(e.lastError.rateLimited, true);
    assert.equal(e.nextAttemptAt - w.clock, 30000);
    assert.equal(e.lastError.retryAt, e.nextAttemptAt);
    assert.equal(Q.describeSaveState(e, null), 'saving', 'not an offline / failed state');
    await w.tick(29999);
    assert.equal(w.calls.length, 1, 'no retry before Retry-After');
    await w.tick(1);
    assert.equal(w.calls.length, 2);
    assert.equal((await r.promise).status, 'saved');
    // jitter: up to +20 %
    const w2 = makeWorld(Q, { random: () => 1 });
    w2.q.setUser('user-a');
    w2.script.push(() => { throw rateErr(30000); });
    const r2 = w2.enqueueBreed();
    await w2.tick(0);
    e = w2.q.get(r2.id);
    assert.equal(e.nextAttemptAt - w2.clock, 36000);
    // a tiny Retry-After is floored at 5 s
    const w3 = makeWorld(Q);
    w3.q.setUser('user-a');
    w3.script.push(() => { throw rateErr(1000); });
    const r3 = w3.enqueueBreed();
    await w3.tick(0);
    assert.equal(w3.q.get(r3.id).nextAttemptAt - w3.clock, Q.RATE_LIMIT_MIN_WAIT_MS);
  });

  await t('429: repeated 429s never grow the backoff (each wait = Retry-After)', async () => {
    const w = makeWorld(Q);
    w.q.setUser('user-a');
    for (let i = 0; i < 4; i++) w.script.push(() => { throw rateErr(20000); });
    const r = w.enqueueBreed();
    await w.tick(0);
    for (let i = 0; i < 4; i++) {
      const n = w.calls.length;
      await w.tick(19999);
      assert.equal(w.calls.length, n, `no early retry (${i})`);
      await w.tick(1);
      assert.equal(w.calls.length, n + 1, `retry after 20 s (${i})`);
    }
    assert.equal((await r.promise).status, 'saved');
    assert.equal(w.calls.length, 5);
  });

  await t('429: foreground, network nudges and retryAll do not retry before Retry-After', async () => {
    const w = makeWorld(Q, { probe: async () => true });
    w.q.setUser('user-a');
    w.script.push(() => { throw rateErr(60000); });
    const r = w.enqueueBreed();
    await w.tick(0);
    const retryAt = w.q.get(r.id).lastError.retryAt;
    await w.tick(1000);
    w.q.setAppActive(false);
    w.q.setAppActive(true);
    await w.tick(0);
    assert.equal(w.calls.length, 1, 'coming back to the foreground');
    w.q.nudge();
    await w.tick(0);
    assert.equal(w.calls.length, 1, 'network nudge');
    assert.equal(w.q.retryAll(), 1);
    await w.tick(0);
    assert.equal(w.calls.length, 1, 'retryAll');
    assert.equal(w.q.get(r.id).nextAttemptAt, retryAt);
    // a sign-in (user switch back) keeps it too
    w.q.setUser(null);
    w.q.setUser('user-a');
    await w.tick(0);
    assert.equal(w.calls.length, 1, 'sign-in');
    await w.tick(retryAt - w.clock);
    assert.equal(w.calls.length, 2, 'retried at Retry-After');
    assert.equal((await r.promise).status, 'saved');
  });

  await t('429: the whole queue of that user pauses (a second due scan waits too); other users are not paused', async () => {
    const w = makeWorld(Q);
    w.q.setUser('user-a');
    w.script.push(() => { throw rateErr(30000); });
    const a = w.enqueueBreed();
    w.clock += 1;
    const b = w.enqueueBreed();
    await w.tick(0);
    assert.equal(w.calls.length, 1, 'b is held back by the pause');
    assert.equal(w.q.get(b.id).lastError, null);
    await w.tick(29998);
    assert.equal(w.calls.length, 1);
    await w.tick(10);
    assert.equal(w.calls.length, 3, 'both go once the pause is over');
    assert.equal((await a.promise).status, 'saved');
    assert.equal((await b.promise).status, 'saved');
    // per user: user-b's scans are not held back by user-a's pause
    const w2 = makeWorld(Q);
    w2.q.setUser('user-a');
    w2.script.push(() => { throw rateErr(30000); });
    w2.enqueueBreed();
    await w2.tick(0);
    w2.q.setUser('user-b');
    const c = w2.enqueueBreed();
    await w2.tick(0);
    assert.equal(w2.calls.length, 2);
    assert.equal(w2.calls[1].user, 'user-b');
    assert.equal((await c.promise).status, 'saved');
  });

  await t('429: the user\'s own Retry on one scan may go early; another 429 reschedules it', async () => {
    const w = makeWorld(Q);
    w.q.setUser('user-a');
    w.script.push(() => { throw rateErr(30000); }, () => { throw rateErr(40000); });
    const r = w.enqueueBreed();
    await w.tick(0);
    await w.tick(1000);
    assert.equal(w.q.retry(r.id), true);
    await w.tick(0);
    assert.equal(w.calls.length, 2, 'explicit retry is sent');
    assert.equal(w.calls[1].ctx.background, false, 'as the user\'s own request: the API layer\'s 429 cooldown must not answer it locally');
    const e = w.q.get(r.id);
    assert.equal(e.nextAttemptAt - w.clock, 40000, 'rescheduled by the new Retry-After');
    await w.tick(39999);
    assert.equal(w.calls.length, 2);
    await w.tick(1);
    assert.equal(w.calls.length, 3);
    assert.equal(w.calls[2].ctx.background, true, 'automatic attempts are background again');
    assert.equal((await r.promise).status, 'saved');
    // the scan the user retried goes first, ahead of older queued ones the pause held back
    const w2 = makeWorld(Q);
    w2.q.setUser('user-a');
    w2.script.push(() => { throw rateErr(30000); });
    const first = w2.enqueueBreed();
    await w2.tick(0);
    w2.clock += 1;
    const second = w2.enqueueBreed();
    w2.clock += 1;
    const third = w2.enqueueBreed();
    await w2.tick(0);
    assert.equal(w2.calls.length, 1, 'second / third held back by the pause');
    assert.equal(w2.q.retry(third.id), true);
    await w2.tick(0);
    assert.ok(w2.calls.length >= 2);
    assert.equal(w2.calls[1].form.get('client_scan_id'), third.id, 'the retried scan is sent first');
    assert.equal(w2.calls[1].ctx.background, false);
    assert.ok(w2.calls.slice(2).every((c) => c.ctx.background === true), 'the others stay background');
    await w2.tick(30000);
    for (const p of [first, second, third]) assert.equal((await p.promise).status, 'saved');
  });

  await t('429: the pause survives an app restart (stored retryAt)', async () => {
    const w1 = makeWorld(Q);
    w1.q.setUser('user-a');
    w1.script.push(() => { throw rateErr(60000); });
    const r = w1.enqueueBreed();
    await w1.tick(0);
    await w1.q.settled();
    const w2 = makeWorld(Q, { store: w1.store, files: w1.files, clock: w1.clock + 10000 });
    await w2.q.init();
    w2.q.setUser('user-a');
    w2.q.setAppActive(true);
    await w2.tick(0);
    assert.equal(w2.calls.length, 0, 'still waiting after the restart');
    await w2.tick(50000);
    assert.equal(w2.calls.length, 1);
    assert.equal(w2.calls[0].form.get('client_scan_id'), r.id);
    assert.equal(w2.q.list().length, 0);
  });

  await t('pacing: uploads of a backlog start at least UPLOAD_MIN_GAP_MS apart (default 2 s)', async () => {
    assert.equal(Q.UPLOAD_MIN_GAP_MS, 2000);
    const w = makeWorld(Q, { minGapMs: Q.UPLOAD_MIN_GAP_MS });
    w.q.setUser('user-a');
    const ids = [];
    for (let i = 0; i < 4; i++) {
      ids.push(w.enqueueBreed().id);
      w.clock += 1;
    }
    await w.tick(0);
    assert.equal(w.calls.length, 1, 'first goes at once');
    await w.tick(10000);
    assert.equal(w.calls.length, 4);
    for (let i = 1; i < w.calls.length; i++) {
      assert.ok(w.calls[i].at - w.calls[i - 1].at >= 2000, `gap ${i}: ${w.calls[i].at - w.calls[i - 1].at} ms`);
    }
    assert.deepEqual(w.calls.map((c) => c.form.get('client_scan_id')), ids);
    // flush() resolves (no busy loop) while the next upload is held back by pacing
    w.enqueueBreed();
    w.clock += 1;
    w.enqueueBreed();
    await w.tick(0);
    assert.equal(w.calls.length, 5);
    await w.q.flush();
    assert.equal(w.calls.length, 5, 'the next one still waits for its slot');
    await w.tick(2000);
    assert.equal(w.calls.length, 6);
    assert.equal(w.q.list().length, 0);
  });

  await t('newClientId: RFC 4122 v4, unique', async () => {
    const ids = new Set(Array.from({ length: 500 }, () => Q.newClientId()));
    assert.equal(ids.size, 500);
    for (const id of ids) assert.match(id, UUID_V4);
    assert.match(Q.newClientId(() => new Uint8Array(16)), UUID_V4);
  });

  return s;
};
