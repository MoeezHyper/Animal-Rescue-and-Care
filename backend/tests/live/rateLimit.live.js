#!/usr/bin/env node
/*
 * OPT-IN live rate-limit test (NOT part of `npm test`).
 *
 * Talks to the REAL running backend and the REAL Supabase project from .env:
 *   1. real Supabase access tokens pass the local JWT pre-check (200);
 *   2. per-user read bucket: L+1 cheap GETs -> 429 with Retry-After,
 *      RateLimit-* headers and the JSON shape; user 2 on the same IP still
 *      gets 200; after waiting Retry-After user 1 gets 200 again;
 *   3. write bucket: POST /api/nutrition {} (400, nothing stored) until 429;
 *   4. upload bucket: multipart POST /api/pets without a name (400, nothing
 *      stored) until 429;
 *   5. /health x100 -> all 200;
 *   6. failed-auth limiter: forged JWT-shaped tokens -> 401 until the IP's
 *      budget is used, then 429; user 1's (already verified) token still 200.
 * The limits are read from the RateLimit-Policy headers, so the test works
 * with any RATE_LIMIT_MULTIPLIER.
 *
 * CAUTION: step 6 uses up the failed-auth budget of this machine's IP for up
 * to 15 minutes. Run this test LAST, or restart the backend afterwards before
 * running other live suites.
 *
 * Data: creates two temporary zz-test-rl-*@example.com accounts and deletes
 * them (and any rows they could have produced) at the end, also after a
 * failure. Every write it sends fails validation, so nothing else is stored.
 *
 * Run (backend on :5000 must already be running):
 *   cd backend
 *   node tests/live/rateLimit.live.js
 * Override: LIVE_API_URL (default http://localhost:5000/api).
 */
const path = require('path');
const crypto = require('crypto');

const BACKEND = path.resolve(__dirname, '..', '..');
require('dotenv').config({ path: path.join(BACKEND, '.env'), quiet: true });
const { createClient } = require('@supabase/supabase-js');

const API = process.env.LIVE_API_URL || 'http://localhost:5000/api';
const ROOT = API.replace(/\/api\/?$/, '');

for (const k of ['SUPABASE_URL', 'SUPABASE_SERVICE_KEY', 'SUPABASE_PUBLISHABLE_KEY']) {
  if (!process.env[k]) {
    console.error(`${k} is not set (expected in ${path.join(BACKEND, '.env')})`);
    process.exit(1);
  }
}
const admin = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_KEY, { auth: { persistSession: false } });
const stamp = Date.now();
const PASSWORD = `Zz-test-${stamp}!a`;
const users = [];
const results = [];

const check = (name, ok, detail = '') => {
  results.push({ name, ok: !!ok });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  - ${detail}` : ''}`);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const makeUser = async (label) => {
  const email = `zz-test-rl-${label}-${stamp}@example.com`;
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

const call = async (method, url, { token, json, body, headers = {} } = {}) => {
  const h = { ...headers };
  if (token) h.Authorization = `Bearer ${token}`;
  let payload = body;
  if (json !== undefined) {
    payload = JSON.stringify(json);
    h['Content-Type'] = 'application/json';
  }
  const res = await fetch(url.startsWith('http') ? url : API + url, { method, headers: h, body: payload });
  return { status: res.status, headers: res.headers, body: await res.json().catch(() => null) };
};

/** "60;w=10, 240;w=60" -> [{ limit: 60, w: 10 }, { limit: 240, w: 60 }] */
const parsePolicy = (p) => String(p || '').split(',').map((s) => s.trim()).filter(Boolean).map((s) => {
  const [limit, w] = s.split(';w=');
  return { limit: Number(limit), w: Number(w) };
});

const isRateLimited = (r) =>
  r.status === 429 && r.body?.code === 'RATE_LIMITED' && r.body?.success === false
  && Number(r.headers.get('retry-after')) >= 1 && r.body.retryAfter === Number(r.headers.get('retry-after'))
  && typeof r.body.message === 'string' && !/429/.test(r.body.message);

/** Send `send()` until a 429 (at most `cap` times). Returns { count, last, first }. */
const untilLimited = async (send, cap) => {
  let first = null;
  for (let i = 0; i < cap; i++) {
    const r = await send(i);
    if (!first) first = r;
    if (r.status === 429) return { count: i, last: r, first };
  }
  return { count: cap, last: null, first };
};

const forgedJwt = () => {
  const enc = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
  return `${enc({ alg: 'HS256', typ: 'JWT' })}.${enc({ sub: crypto.randomUUID(), exp: Math.floor(Date.now() / 1000) + 3600, role: 'authenticated' })}.${crypto.randomBytes(32).toString('base64url')}`;
};

async function main() {
  const u1 = await makeUser('one');
  const u2 = await makeUser('two');

  // 1. Real tokens pass the pre-check; read the active read policy.
  const me = await call('GET', '/auth/me', { token: u1.token });
  check('real Supabase token accepted (GET /auth/me 200)', me.status === 200, `status ${me.status}`);
  const readPolicy = parsePolicy(me.headers.get('ratelimit-policy'));
  check('read policy header present', readPolicy.length === 2, me.headers.get('ratelimit-policy') || 'missing');
  const readBurst = readPolicy[0]?.limit || 60;

  // 2. Read bucket.
  const reads = await untilLimited(() => call('GET', '/nutrition/foods', { token: u1.token }), readBurst * 2 + 10);
  check(`reads: at least the burst (${readBurst}) allowed before 429`, reads.count >= readBurst - 1, `allowed ${reads.count + 1} incl. /auth/me`);
  check('reads: 429 shape, Retry-After and RateLimit-* headers', reads.last && isRateLimited(reads.last)
    && reads.last.headers.get('ratelimit-remaining') === '0' && reads.last.headers.get('ratelimit-policy'),
  reads.last ? JSON.stringify(reads.last.body) : 'never limited');
  const u2read = await call('GET', '/nutrition/foods', { token: u2.token });
  check('reads: another user on the same IP still 200', u2read.status === 200, `status ${u2read.status}`);
  const wait = Number(reads.last?.headers.get('retry-after') || 1);
  await sleep(wait * 1000 + 100);
  const after = await call('GET', '/nutrition/foods', { token: u1.token });
  check(`reads: 200 again after waiting Retry-After (${wait}s)`, after.status === 200, `status ${after.status}`);

  // 3. Write bucket (validation errors: nothing is stored).
  const writes = await untilLimited(() => call('POST', '/nutrition', { token: u1.token, json: {} }), 200);
  const writeBurst = parsePolicy(writes.first?.headers.get('ratelimit-policy'))[0]?.limit;
  check('writes: 400 until the write burst, then 429', writes.last && isRateLimited(writes.last)
    && writes.first.status === 400 && writes.count >= (writeBurst || 1), `allowed ${writes.count}, policy ${writes.first?.headers.get('ratelimit-policy')}`);

  // 4. Upload bucket (multipart without a pet name: 400, nothing stored).
  const uploads = await untilLimited(() => {
    const fd = new FormData();
    fd.append('species', 'dog');
    return call('POST', '/pets', { token: u1.token, body: fd });
  }, 200);
  const uploadBurst = parsePolicy(uploads.first?.headers.get('ratelimit-policy'))[0]?.limit;
  check('uploads: 400 until the upload burst, then 429', uploads.last && isRateLimited(uploads.last)
    && uploads.first.status === 400 && uploads.count >= (uploadBurst || 1) && /upload/i.test(uploads.last.body.message),
  `allowed ${uploads.count}, policy ${uploads.first?.headers.get('ratelimit-policy')}`);
  const readsStillOk = await call('GET', '/nutrition/foods', { token: u2.token });
  check('uploads/writes: other buckets and users unaffected', readsStillOk.status === 200);

  // 5. /health is never limited.
  let healthOk = 0;
  for (let i = 0; i < 100; i++) if ((await call('GET', `${ROOT}/health`)).status === 200) healthOk += 1;
  check('/health x100 -> all 200', healthOk === 100, `${healthOk}/100`);

  // 6. Failed-auth limiter (uses up this IP's budget: run last).
  const bad = await untilLimited(() => call('GET', '/pets', { token: forgedJwt() }), 400);
  check('forged tokens: 401 until the failed-auth budget is used, then 429', bad.last && isRateLimited(bad.last)
    && bad.first.status === 401 && bad.count >= 1 && /sign-in attempts/i.test(bad.last.body.message),
  `401 x${bad.count}`);
  const stillOk = await call('GET', '/pets', { token: u1.token });
  check('verified user on the gated IP still 200', stillOk.status === 200, `status ${stillOk.status}`);
  const malformed = await call('GET', '/pets', { token: 'not-a-real-token' });
  check('malformed token still a local 401 (not 429)', malformed.status === 401, `status ${malformed.status}`);
}

async function cleanup() {
  if (!users.length) return;
  for (const t of ['nutrition_logs', 'pets']) {
    await admin.from(t).delete().in(t === 'pets' ? 'owner_id' : 'user_id', users);
  }
  for (const id of users) {
    await admin.from('users').delete().eq('id', id);
    await admin.auth.admin.deleteUser(id);
  }
  const left = {};
  for (const [t, col] of [['users', 'id'], ['pets', 'owner_id']]) {
    const { count } = await admin.from(t).select('*', { count: 'exact', head: true }).in(col, users);
    if (count) left[t] = count;
  }
  const authLeft = [];
  for (const id of users) {
    const { data } = await admin.auth.admin.getUserById(id);
    if (data?.user) authLeft.push(id);
  }
  check(`cleanup: removed ${users.length} zz-test-rl accounts`, !Object.keys(left).length && !authLeft.length,
    Object.keys(left).length || authLeft.length ? `LEFTOVER ${JSON.stringify({ ...left, auth: authLeft.length })}` : '');
}

(async () => {
  try {
    const h = await fetch(`${ROOT}/health`).then((r) => r.ok).catch(() => false);
    if (!h) throw new Error(`Backend is not reachable at ${ROOT}/health - start the backend first`);
    await main();
  } catch (e) {
    check('run', false, e && e.stack);
  } finally {
    try { await cleanup(); } catch (e) { check('cleanup', false, e && e.stack); }
    const failed = results.filter((r) => !r.ok);
    console.log(`== LIVE rateLimit: ${results.length - failed.length}/${results.length} passed`);
    process.exitCode = failed.length ? 1 : 0;
  }
})();
