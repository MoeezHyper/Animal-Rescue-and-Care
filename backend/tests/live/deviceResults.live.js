#!/usr/bin/env node
/*
 * OPT-IN live test (NOT part of `npm test`; the file name does not match
 * tests/**\/*.test.js on purpose).
 *
 * Talks to the REAL running backend and the REAL Supabase project from .env.
 * The phone runs every AI scan and reads every vet report; this checks how the
 * backend stores what the phone sends:
 *   A. device_result: the backend stores the phone's result as-is
 *      (+ engine:'device'), with the right confidence %, prediction_type, pet,
 *      input_url and pets.breed (incl. a mixed breed); a tampered result is
 *      rejected with 400 INVALID_DEVICE_RESULT, a missing one with 400
 *      DEVICE_RESULT_REQUIRED.
 *   B. device_ocr: a medical record is saved from the phone's reading
 *      (engine:'device', prefill), no_text is saved as a failed record, and
 *      reading that record again (reprocess) fills it in.
 *
 * Data: creates one temporary zz-test-*@example.com account and two zz-test
 * pets, and deletes every account, pet, prediction, medical record and stored
 * file they produced at the end (also after a failure). Nothing else is touched.
 *
 * Run (the backend on :5000 must already be running):
 *   cd backend
 *   node tests/live/deviceResults.live.js
 * Override: LIVE_API_URL (default http://localhost:5000/api).
 * Exit code 0 when every check passes, 1 otherwise.
 */
const path = require('path');
const fs = require('fs');
const assert = require('assert');

const BACKEND = path.resolve(__dirname, '..', '..');
require('dotenv').config({ path: path.join(BACKEND, '.env'), quiet: true });
const { createClient } = require('@supabase/supabase-js');
const S = require('../helpers/samples');

const REPO = path.resolve(BACKEND, '..');
const API = process.env.LIVE_API_URL || 'http://localhost:5000/api';
const FX = path.join(REPO, 'frontend', 'src', 'ondevice', '__fixtures__');
const GOLDEN = path.join(REPO, 'frontend', 'test-ondevice', 'golden', 'vet-report-bruno.json');
const fx = (name) => path.join(FX, name);

for (const k of ['SUPABASE_URL', 'SUPABASE_SERVICE_KEY', 'SUPABASE_PUBLISHABLE_KEY']) {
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
let token = '';
const api = async (method, url, body) => {
  const json = body !== undefined && !(body instanceof FormData);
  for (let attempt = 0; attempt < 3; attempt++) {
    const r = await fetch(API + url, {
      method,
      headers: { Authorization: `Bearer ${token}`, ...(json ? { 'Content-Type': 'application/json' } : {}) },
      body: json ? JSON.stringify(body) : body,
    });
    if (r.status === 429) { console.log('   (rate limited, waiting 61 s)'); await sleep(61000); continue; }
    return { status: r.status, data: await r.json().catch(() => null) };
  }
  throw new Error('rate limited');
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
  const anon = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_PUBLISHABLE_KEY, { auth: { persistSession: false } });
  const { data: s, error: se } = await anon.auth.signInWithPassword({ email, password: PASSWORD });
  if (se) throw new Error(se.message);
  return { id: data.user.id, token: s.session.access_token };
};

async function preflight() {
  const ok = async (url) => { try { return (await fetch(url)).ok; } catch { return false; } };
  const backendRoot = API.replace(/\/api\/?$/, '');
  if (!(await ok(`${backendRoot}/health`))) throw new Error(`Backend is not reachable at ${backendRoot}/health - start the backend first`);
}

async function main() {
  const u = await makeUser('device');
  token = u.token;
  const mkPet = async (name, species) => {
    const { data: d } = await api('POST', '/pets', { name, species, breed: 'Unknown', age_years: 2, weight_kg: 5 });
    return d.pet?.id || d.data?.id;
  };
  const dogPet = await mkPet('ZZ Rex', 'Dog');
  const catPet = await mkPet('ZZ Mia', 'Cat');
  check('setup: two zz-test pets created', dogPet && catPet);

  // ── A. device_result submissions ──
  const devCases = [
    ['breed', 'dog_shiba.jpg', S.dogBreed()],
    ['breed/dog', 'dog_shiba.jpg', S.dogBreed()],
    ['eye-disease/cat', 'cat_eye_conjunctivitis.jpg', S.catEye()],
    ['eye-disease/dog', 'dog_eye_cataract.jpg', S.dogEye()],
    ['emotion/cat', 'cat_meow_socks.m4a', S.catEmotion()],
    ['emotion/dog', 'dog_bark.wav', S.dogEmotion()],
  ];
  let devOk = 0;
  for (const [ep, base, result] of devCases) {
    const [family, sub] = ep.split('/');
    const pet = sub === 'cat' ? catPet : dogPet;
    const field = family === 'emotion' ? 'audio' : 'image';
    const r = await api('POST', `/ai/${ep}`, form(field, fx(base), { pet_id: pet, device_result: { ...result, engine: 'device' } }));
    const pred = r.data?.prediction;
    const { data: row } = pred?.id ? await admin.from('ai_predictions').select('*').eq('id', pred.id).single() : { data: null };
    const typ = family === 'emotion' ? `emotion_${sub}` : family === 'eye-disease' ? `eye_disease_${sub}` : (sub ? `breed_${sub}` : 'breed');
    const expPct = Math.round(Math.min(Math.max(result.confidence * 100, 0), 100) * 100) / 100;
    let ok = r.status === 200 && row && row.result.engine === 'device' && eq(strip(row.result), result) && Number(row.confidence) === expPct
      && row.pet_id === pet && row.prediction_type === typ && row.input_url && row.user_id === u.id;
    if (ok && family === 'breed') {
      const { data: p } = await admin.from('pets').select('breed').eq('id', pet).single();
      ok = p.breed === result.breed;
      if (!ok) console.log('   pets.breed', p.breed, '!=', result.breed);
    }
    if (ok) devOk++;
    else console.log('   DEVICE FAIL', ep, r.status, JSON.stringify(r.data).slice(0, 300));
  }
  const mixed = S.mixedDogBreed();
  const mr = await api('POST', '/ai/breed/dog', form('image', fx('dog_stray.jpg'), { pet_id: dogPet, device_result: mixed }));
  const { data: pm } = await admin.from('pets').select('breed').eq('id', dogPet).single();
  check('device_result: mixed breed -> pets.breed = "Beagle / Pug mix"', mr.status === 200 && pm.breed === 'Beagle / Pug mix', pm.breed);
  check(`device_result: saved row == validated result + engine:'device', confidence %, type, pet, input_url, pets.breed (${devOk}/${devCases.length})`,
    devOk === devCases.length);
  const bad = { ...S.dogBreed(), breed: 'Not A Breed' };
  const br = await api('POST', '/ai/breed', form('image', fx('dog_shiba.jpg'), { pet_id: dogPet, device_result: bad }));
  check('device_result: tampered result -> 400 INVALID_DEVICE_RESULT', br.status === 400 && br.data?.code === 'INVALID_DEVICE_RESULT');
  const none = await api('POST', '/ai/breed/dog', form('image', fx('dog_shiba.jpg'), { pet_id: dogPet }));
  check('no device_result -> 400 DEVICE_RESULT_REQUIRED', none.status === 400 && none.data?.code === 'DEVICE_RESULT_REQUIRED');

  // ── B. device_ocr ──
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
  const again = await api('POST', `/ocr/record/${nr.data?.record?.id}/reprocess`, { device_ocr: JSON.stringify(goldPayload) });
  const re = again.data?.record;
  check('reprocess with device_ocr -> the failed record is filled in',
    again.status === 200 && again.data.success === true && re.id === nr.data.record.id && re.ocr_status === 'completed'
      && re.extracted_text === goldPayload.text && re.structured_data?._meta?.engine === 'device');
  const noOcr = await api('POST', `/ocr/record/${nr.data?.record?.id}/reprocess`, {});
  const noOcrUp = await api('POST', '/ocr/upload', form('document', fx('vet-report-bruno.png'), { pet_id: dogPet }));
  check('no device_ocr -> 400 DEVICE_RESULT_REQUIRED (upload and reprocess)',
    [noOcr, noOcrUp].every((r) => r.status === 400 && r.data?.code === 'DEVICE_RESULT_REQUIRED'));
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
  check(`cleanup: removed ${users.length} zz-test account(s) and ${files.length} stored files`, !Object.keys(left).length,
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
    console.log(`== LIVE deviceResults: ${results.length - failed.length}/${results.length} passed`);
    process.exitCode = failed.length ? 1 : 0;
  }
})();
