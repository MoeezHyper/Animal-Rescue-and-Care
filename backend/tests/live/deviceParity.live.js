#!/usr/bin/env node
/*
 * OPT-IN live no-regression test (NOT part of `npm test`; the file name does
 * not match tests/**\/*.test.js on purpose).
 *
 * Talks to the REAL running services and the REAL Supabase project from .env:
 *   A. server path: backend POST /api/ai/* and /api/ocr/upload return exactly
 *      what Flask (ai-services/app.py) returns for the same file;
 *      a breed scan with pet_id updates pets.breed.
 *   B. device_result: the backend stores the phone's result as-is
 *      (+ engine:'device'), with the right confidence %, prediction_type, pet,
 *      input_url and pets.breed (incl. a mixed breed); a tampered result is
 *      rejected with 400 INVALID_DEVICE_RESULT.
 *   C. device_ocr: a medical record is saved from the phone's OCR payload
 *      (engine:'device', prefill), no_text is saved as a failed record, and no
 *      device submission ever reaches Flask.
 *
 * Data: creates three temporary zz-test-*@example.com accounts and two zz-test
 * pets, and deletes every account, pet, prediction, medical record and stored
 * file they produced at the end (also after a failure). Nothing else is touched.
 *
 * Run (backend on :5000 and Flask on :5001 must already be running):
 *   cd backend
 *   node tests/live/deviceParity.live.js
 * Overrides: LIVE_API_URL (default http://localhost:5000/api),
 *            LIVE_FLASK_URL (default http://localhost:5001).
 * Exit code 0 when every check passes, 1 otherwise. Takes ~1-3 minutes
 * (it waits out the per-user AI rate limit when needed).
 */
const path = require('path');
const fs = require('fs');
const assert = require('assert');

const BACKEND = path.resolve(__dirname, '..', '..');
require('dotenv').config({ path: path.join(BACKEND, '.env'), quiet: true });
const { createClient } = require('@supabase/supabase-js');

const REPO = path.resolve(BACKEND, '..');
const API = process.env.LIVE_API_URL || 'http://localhost:5000/api';
const FLASK = process.env.LIVE_FLASK_URL || 'http://localhost:5001';
const FX = path.join(REPO, 'frontend', 'src', 'ondevice', '__fixtures__');
const GOLDEN = path.join(REPO, 'frontend', 'test-ondevice', 'golden', 'vet-report-bruno.json');
const fx = (name) => path.join(FX, name);

for (const k of ['SUPABASE_URL', 'SUPABASE_SERVICE_KEY', 'SUPABASE_ANON_KEY']) {
  if (!process.env[k]) {
    console.error(`${k} is not set (expected in ${path.join(BACKEND, '.env')})`);
    process.exit(1);
  }
}
const admin = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_KEY, { auth: { persistSession: false } });
const BUCKET = process.env.SUPABASE_BUCKET || 'animal-rescue';
const stamp = Date.now();
const PASSWORD = `Zz-test-${stamp}!a`;
const users = [];
const results = [];

const check = (name, ok, detail = '') => {
  results.push({ name, ok: !!ok });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  - ${detail}` : ''}`);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const mime = (f) => ({ '.jpg': 'image/jpeg', '.png': 'image/png', '.pdf': 'application/pdf', '.wav': 'audio/wav', '.m4a': 'audio/mp4' })[path.extname(f).toLowerCase()];
const form = (field, file, fields = {}) => {
  const fd = new FormData();
  fd.append(field, new Blob([fs.readFileSync(file)], { type: mime(file) }), path.basename(file));
  for (const [k, v] of Object.entries(fields)) fd.append(k, typeof v === 'string' ? v : JSON.stringify(v));
  return fd;
};
const flask = async (ep, file) => {
  const r = await fetch(FLASK + ep, { method: 'POST', body: form('file', file) });
  return { status: r.status, data: await r.json().catch(() => null) };
};
let tokens = [];
let ti = 0;
const api = async (method, url, fd) => {
  for (let attempt = 0; attempt < 6; attempt++) {
    const r = await fetch(API + url, { method, headers: { Authorization: `Bearer ${tokens[ti % tokens.length]}` }, body: fd });
    if (r.status === 429) {
      ti++;
      if (ti % tokens.length === 0) { console.log('   (rate limited, waiting 61 s)'); await sleep(61000); }
      continue;
    }
    return { status: r.status, data: await r.json().catch(() => null) };
  }
  throw new Error('rate limited');
};
const flaskCount = async () => {
  const h = await (await fetch(`${FLASK}/health`)).json();
  return h.result_cache.hits + h.result_cache.misses;
};
const strip = (o) => { const c = JSON.parse(JSON.stringify(o)); delete c.engine; return c; };
const eq = (a, b) => { try { assert.deepStrictEqual(a, b); return true; } catch { return false; } };

const makeUser = async (label) => {
  const email = `zz-test-${label}-${stamp}@example.com`;
  const { data, error } = await admin.auth.admin.createUser({
    email, password: PASSWORD, email_confirm: true, user_metadata: { name: `ZZ ${label}`, role: 'user' },
  });
  if (error) throw new Error(error.message);
  users.push(data.user.id);
  const anon = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_ANON_KEY, { auth: { persistSession: false } });
  const { data: s, error: se } = await anon.auth.signInWithPassword({ email, password: PASSWORD });
  if (se) throw new Error(se.message);
  return { id: data.user.id, token: s.session.access_token };
};

async function preflight() {
  const ok = async (url) => { try { return (await fetch(url)).ok; } catch { return false; } };
  const backendRoot = API.replace(/\/api\/?$/, '');
  if (!(await ok(`${FLASK}/health`))) throw new Error(`Flask is not reachable at ${FLASK}/health - start ai-services first`);
  if (!(await ok(`${backendRoot}/health`))) throw new Error(`Backend is not reachable at ${backendRoot}/health - start the backend first`);
}

async function main() {
  const u = await makeUser('direct');
  const u2 = await makeUser('direct2');
  const u3 = await makeUser('direct3');
  tokens = [u.token, u2.token, u3.token];
  // Pets belong to user 1; scans with a pet_id are made by user 1.
  const mkPet = async (name, species) => {
    const r = await fetch(`${API}/pets`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${u.token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ name, species, breed: 'Unknown', age_years: 2, weight_kg: 5 }),
    });
    const d = await r.json();
    return d.pet?.id || d.data?.id;
  };
  const dogPet = await mkPet('ZZ Rex', 'Dog');
  const catPet = await mkPet('ZZ Mia', 'Cat');
  check('setup: two zz-test pets created', dogPet && catPet);

  // ── A. server path parity: backend result == Flask direct ──
  const imgs = ['dog_stray.jpg', 'dog_shiba.jpg', 'cat_kitten.jpg', 'cat_siamese_exif6.jpg', 'nonpet_teapot.jpg', 'cat_eye_conjunctivitis.jpg', 'dog_eye_cataract.jpg'].map(fx);
  const auds = ['cat_meow.wav', 'cat_meow_socks.m4a', 'dog_bark.wav', 'dog_bark_perro.m4a', 'noise_doorbell.wav'].map(fx);
  const cases = [];
  for (const f of imgs) for (const ep of ['breed', 'breed/dog', 'breed/cat']) cases.push([ep, f, 'image']);
  for (const f of imgs) for (const ep of ['eye-disease/cat', 'eye-disease/dog']) cases.push([ep, f, 'image']);
  for (const f of auds) for (const ep of ['emotion/cat', 'emotion/dog']) cases.push([ep, f, 'audio']);
  const flaskResults = {};
  let parityOk = 0;
  for (const [ep, f, field] of cases) {
    const fl = await flask(`/predict/${ep}`, f);
    const be = await api('POST', `/ai/${ep}`, form(field, f));
    const key = `${ep} ${path.basename(f)}`;
    flaskResults[key] = fl;
    let ok;
    if (fl.status === 200) {
      ok = be.status === 200 && eq(be.data?.prediction?.result, fl.data) && !('engine' in (be.data.prediction.result || {}));
    } else {
      ok = (be.status === fl.status && eq(be.data, { success: false, ...fl.data }))
        || (be.status === fl.status && be.data?.code === fl.data?.code && be.data?.error === fl.data?.error);
    }
    if (ok) parityOk++;
    else console.log('   MISMATCH', key, fl.status, JSON.stringify(fl.data).slice(0, 200), '| backend', be.status, JSON.stringify(be.data).slice(0, 300));
  }
  check(`server path: backend /api/ai/* result identical to Flask direct (${parityOk}/${cases.length})`, parityOk === cases.length);

  tokens = [u.token]; ti = 0; // OCR parity uses the pet owner
  const docs = ['vet-report-bruno.png', 'vet-report-phone-photo.jpg', 'vet-report-scanned.pdf', 'vet-report-textlayer.pdf', 'vet-report-locked.pdf', 'nonpet_teapot.jpg'].map(fx);
  let ocrOk = 0;
  for (const f of docs) {
    const fl = await flask('/ocr/extract', f);
    const be = await api('POST', '/ocr/upload', form('document', f, { pet_id: dogPet }));
    let ok;
    if (fl.status === 200) {
      const r = be.data?.record;
      const sd = r?.structured_data || {};
      const { _meta, ...structured } = sd;
      ok = be.status === 201 && r.extracted_text === fl.data.text && eq(structured, fl.data.structured) && r.summary === fl.data.summary
        && eq(_meta, { confidence: fl.data.confidence, pages: fl.data.pages }) && r.ocr_status === 'completed'
        && eq(be.data.ocr, { status: 'completed', confidence: fl.data.confidence, pages: fl.data.pages })
        && (fl.data.structured.vet_name ? r.vet_name === fl.data.structured.vet_name : true)
        && (fl.data.structured.visit_date ? r.visit_date === fl.data.structured.visit_date : true);
    } else if (fl.data?.error === 'no_text') {
      ok = be.status === 201 && be.data.record.ocr_status === 'failed' && be.data.ocr.code === fl.data.code;
    } else {
      ok = be.status === fl.status && be.data?.error === fl.data?.error;
    }
    if (ok) ocrOk++;
    else console.log('   OCR MISMATCH', path.basename(f), fl.status, JSON.stringify(fl.data).slice(0, 200), '| backend', be.status, JSON.stringify(be.data).slice(0, 300));
  }
  check(`server path: /api/ocr/upload record identical to Flask /ocr/extract (${ocrOk}/${docs.length})`, ocrOk === docs.length);

  // Server-path breed scan with pet_id updates pets.breed.
  const sb = await api('POST', '/ai/breed', form('image', fx('dog_shiba.jpg'), { pet_id: dogPet }));
  const { data: p1 } = await admin.from('pets').select('breed').eq('id', dogPet).single();
  const sr = sb.data?.prediction?.result;
  const expBreed1 = sr?.is_mixed ? sr.mixed_label : sr?.breed;
  check('server path: breed scan with pet_id updates pets.breed', sb.status === 200 && p1.breed === expBreed1, `${p1.breed}`);

  // ── B. device_result submissions ──
  const n0 = await flaskCount();
  const devCases = Object.entries(flaskResults).filter(([, fl]) => fl.status === 200).map(([key, fl]) => [key, fl.data]);
  let devOk = 0;
  const tried = new Set();
  for (const [key, result] of devCases) {
    const [ep, base] = key.split(' ');
    const family = ep.split('/')[0];
    if (tried.has(ep)) continue;
    tried.add(ep);
    const pet = ep.includes('cat') || (family === 'breed' && result.species === 'Cat') ? catPet : dogPet;
    const field = family === 'emotion' ? 'audio' : 'image';
    const r = await api('POST', `/ai/${ep}`, form(field, fx(base), { pet_id: pet, device_result: { ...result, engine: 'device' } }));
    const pred = r.data?.prediction;
    const { data: row } = pred?.id ? await admin.from('ai_predictions').select('*').eq('id', pred.id).single() : { data: null };
    const sub = ep.split('/')[1];
    const typ = family === 'emotion' ? `emotion_${sub}` : family === 'eye-disease' ? `eye_disease_${sub}` : (sub ? `breed_${sub}` : 'breed');
    const expPct = Math.round(Math.min(Math.max(result.confidence * 100, 0), 100) * 100) / 100;
    let ok = r.status === 200 && row && row.result.engine === 'device' && eq(strip(row.result), result) && Number(row.confidence) === expPct
      && row.pet_id === pet && row.prediction_type === typ && row.input_url && row.user_id === u.id;
    if (ok && family === 'breed') {
      const { data: p } = await admin.from('pets').select('breed').eq('id', pet).single();
      const exp = result.is_mixed ? result.mixed_label : result.breed;
      ok = p.breed === exp;
      if (!ok) console.log('   pets.breed', p.breed, '!=', exp);
    }
    if (ok) devOk++;
    else console.log('   DEVICE FAIL', key, r.status, JSON.stringify(r.data).slice(0, 300));
  }
  const mixed = {
    breed: 'Beagle', confidence: 0.45, species: 'Dog',
    top_breeds: [{ breed: 'Beagle', confidence: 0.45, species: 'Dog' }, { breed: 'Pug', confidence: 0.3, species: 'Dog' }],
    top_predictions: [{ breed: 'Beagle', confidence: 0.45 }, { breed: 'Pug', confidence: 0.3 }],
    is_mixed: true, mixed_breeds: ['Beagle', 'Pug'], mixed_label: 'Beagle / Pug mix',
  };
  const mr = await api('POST', '/ai/breed/dog', form('image', fx('dog_stray.jpg'), { pet_id: dogPet, device_result: mixed }));
  const { data: pm } = await admin.from('pets').select('breed').eq('id', dogPet).single();
  check('device_result: mixed breed -> pets.breed = "Beagle / Pug mix"', mr.status === 200 && pm.breed === 'Beagle / Pug mix', pm.breed);
  check(`device_result: saved row == validated result + engine:'device', confidence %, type, pet, input_url, pets.breed (${devOk}/${tried.size})`,
    tried.size > 0 && devOk === tried.size);
  const breedCase = devCases.find(([k]) => k.startsWith('breed '));
  const bad = { ...(breedCase ? breedCase[1] : mixed), breed: 'Not A Breed' };
  const br = await api('POST', '/ai/breed', form('image', fx('dog_shiba.jpg'), { pet_id: dogPet, device_result: bad }));
  check('device_result: tampered result -> 400 INVALID_DEVICE_RESULT', br.status === 400 && br.data?.code === 'INVALID_DEVICE_RESULT');

  // ── C. device_ocr ──
  const goldPayload = JSON.parse(fs.readFileSync(GOLDEN, 'utf8')).payload;
  const or = await api('POST', '/ocr/upload', form('document', fx('vet-report-bruno.png'), { pet_id: dogPet, device_ocr: goldPayload }));
  const rec = or.data?.record;
  const { _meta, ...st } = rec?.structured_data || {};
  check('device_ocr: record saved with device payload, engine:device, prefill',
    or.status === 201 && rec.ocr_status === 'completed' && rec.extracted_text === goldPayload.text && eq(st, goldPayload.structured)
      && _meta?.engine === 'device' && or.data.ocr.engine === 'device'
      && (!goldPayload.structured.vet_name || rec.vet_name === goldPayload.structured.vet_name), JSON.stringify(_meta));
  const nr = await api('POST', '/ocr/upload', form('document', fx('nonpet_teapot.jpg'), { pet_id: dogPet, device_ocr: { error: 'no_text', message: 'No readable text' } }));
  check('device_ocr no_text -> record saved as failed', nr.status === 201 && nr.data.record.ocr_status === 'failed');
  const n1 = await flaskCount();
  check('device submissions never called Flask (Flask cache hits+misses unchanged)', n1 === n0, `${n0} -> ${n1}`);
}

async function cleanup() {
  if (!users.length) return;
  const files = [];
  const storagePath = (url) => {
    const m = `/object/public/${BUCKET}/`;
    const i = url ? url.indexOf(m) : -1;
    return i >= 0 ? decodeURIComponent(url.slice(i + m.length)) : null;
  };
  for (const [t, c] of [['ai_predictions', 'input_url'], ['medical_records', 'document_url'], ['pets', 'avatar_url']]) {
    const { data } = await admin.from(t).select(c).in(t === 'pets' ? 'owner_id' : 'user_id', users);
    (data || []).forEach((r) => { const p = storagePath(r[c]); if (p) files.push(p); });
  }
  for (let i = 0; i < files.length; i += 100) await admin.storage.from(BUCKET).remove(files.slice(i, i + 100));
  await admin.from('ai_predictions').delete().in('user_id', users);
  await admin.from('medical_records').delete().in('user_id', users);
  await admin.from('pets').delete().in('owner_id', users);
  for (const id of users) {
    await admin.from('users').delete().eq('id', id);
    await admin.auth.admin.deleteUser(id);
  }
  const left = {};
  for (const [t, col] of [['users', 'id'], ['pets', 'owner_id'], ['ai_predictions', 'user_id'], ['medical_records', 'user_id']]) {
    const { count } = await admin.from(t).select('*', { count: 'exact', head: true }).in(col, users);
    if (count) left[t] = count;
  }
  check(`cleanup: removed ${users.length} zz-test accounts and ${files.length} stored files`, !Object.keys(left).length,
    Object.keys(left).length ? `LEFTOVER ${JSON.stringify(left)}` : '');
}

(async () => {
  try {
    await preflight();
    await main();
  } catch (e) {
    check('run', false, e && e.stack);
  } finally {
    try { await cleanup(); } catch (e) { check('cleanup', false, e && e.stack); }
    const failed = results.filter((r) => !r.ok);
    console.log(`== LIVE deviceParity: ${results.length - failed.length}/${results.length} passed`);
    process.exitCode = failed.length ? 1 : 0;
  }
})();
