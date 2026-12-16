// verifyToken: cheap local rejections (JWT pre-check, negative cache) and the
// failed-auth limiter (L2), through the real app with a fake Supabase. The
// fake accepts a JWT-shaped token whose `sub` is a known user and whose
// signature is "valid"; any other signature is a forged token.
const test = require('node:test');
const assert = require('node:assert');
const crypto = require('crypto');

Object.assign(process.env, {
  TRUST_PROXY: '1',
  AUTH_JWT_PRECHECK: '1',
  RATE_LIMIT_MULTIPLIER: '1',
  RATE_LIMIT_LOG: '0',
  RL_AUTHFAIL_60S: '3',
  RL_AUTHFAIL_15M: '100',
});

const { startHarness, jwtFor } = require('./helpers/harness');

let h;
let ipSeq = 0;
const freshIp = () => `10.2.0.${++ipSeq}`;
const nowSec = () => Math.floor(Date.now() / 1000);

const mkUser = (role = 'user') => {
  const id = crypto.randomUUID();
  const user = { id, email: `zz-test-${id.slice(0, 8)}@example.com`, role, name: 'ZZ' };
  h.fake.db.users.push(user);
  return user;
};
const forged = (n = 0) => jwtFor({ id: crypto.randomUUID() }, { sig: `forged${n}` });

const get = async (url, { token, ip, auth } = {}) => {
  const headers = { 'X-Forwarded-For': ip || '10.2.255.1' };
  if (auth !== undefined) headers.Authorization = auth;
  else if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(h.base + url, { headers });
  return { status: res.status, headers: res.headers, body: await res.json().catch(() => null) };
};

test.before(async () => {
  h = await startHarness();
  h.fake.reset();
});
test.after(async () => { await h.close(); });

test('missing, malformed and expired tokens: 401 locally, no Supabase call', async () => {
  const ip = freshIp();
  const u = mkUser();
  const before = h.fake.log.getUser;
  const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
  const cases = [
    { auth: undefined },
    { auth: 'Basic abc' },
    { auth: 'Bearer ' },
    { auth: 'Bearer not-a-real-token' },
    { auth: `Bearer tok-${u.id}` },
    { auth: 'Bearer a.b.c' }, // payload is not JSON
    { auth: `Bearer ${b64({ alg: 'HS256' })}.${b64({ sub: 'not-a-uuid', exp: nowSec() + 600 })}.valid` },
    { auth: `Bearer ${b64({ alg: 'HS256' })}.${b64({ sub: u.id })}.valid` }, // no exp
    { auth: `Bearer ${b64({ alg: 'HS256' })}.${b64({ sub: u.id, exp: String(nowSec() + 600) })}.valid` }, // exp not a number
    { auth: `Bearer ${jwtFor(u, { exp: nowSec() - 60 })}` }, // expired
    { auth: `Bearer ${jwtFor(u)}.extra` }, // 4 segments
    { auth: `Bearer ${jwtFor(u).replace('.valid', '.va+lid')}` }, // not base64url
  ];
  for (const c of cases) {
    const r = await get('/api/pets', { ip, auth: c.auth ?? undefined });
    assert.strictEqual(r.status, 401, `case ${c.auth}`);
  }
  assert.strictEqual(h.fake.log.getUser, before, 'Supabase Auth never called');
  // Local rejections never count towards the failed-auth limit.
  const ok = await get('/api/pets', { ip, token: jwtFor(u) });
  assert.strictEqual(ok.status, 200);
});

test('a token expired within the 5 s clock-skew allowance still goes to Supabase', async () => {
  const u = mkUser();
  const before = h.fake.log.getUser;
  const r = await get('/api/pets', { ip: freshIp(), token: jwtFor(u, { exp: nowSec() - 2 }) });
  assert.strictEqual(r.status, 401); // Supabase (fake) rejects it
  assert.strictEqual(h.fake.log.getUser, before + 1);
});

test('negative cache: the same rejected token twice costs one Supabase call', async () => {
  const ip = freshIp();
  const bad = forged('neg');
  const before = h.fake.log.getUser;
  assert.strictEqual((await get('/api/pets', { ip, token: bad })).status, 401);
  assert.strictEqual((await get('/api/pets', { ip, token: bad })).status, 401);
  assert.strictEqual((await get('/api/pets', { ip: freshIp(), token: bad })).status, 401);
  assert.strictEqual(h.fake.log.getUser, before + 1);
});

test('failed-auth gate: 4th forged token from one IP gets 429 without a Supabase call; verified users keep working', async () => {
  const ip = freshIp();
  const u = mkUser();
  const verified = jwtFor(u);
  assert.strictEqual((await get('/api/pets', { ip, token: verified })).status, 200);

  const before = h.fake.log.getUser;
  for (let i = 0; i < 3; i++) assert.strictEqual((await get('/api/pets', { ip, token: forged(i) })).status, 401);
  const gated = await get('/api/pets', { ip, token: forged(3) });
  assert.strictEqual(gated.status, 429);
  assert.strictEqual(gated.body.code, 'RATE_LIMITED');
  assert.match(gated.body.message, /Too many sign-in attempts from your network\. Please wait \d+ seconds? and try again\./);
  assert.ok(Number(gated.headers.get('retry-after')) >= 1);
  assert.strictEqual(h.fake.log.getUser, before + 3, 'no Supabase call once gated');

  // Already verified on this server: exempt even after its profile cache entry is gone.
  require('../utils/cache').invalidatePattern('auth:');
  assert.strictEqual((await get('/api/pets', { ip, token: verified })).status, 200);

  // A valid token new to this server, from the gated IP: 429 (accepted risk; friendly message).
  const fresh = jwtFor(u, { exp: nowSec() + 7000 });
  assert.strictEqual((await get('/api/pets', { ip, token: fresh })).status, 429);
  // The same token from another IP is fine.
  assert.strictEqual((await get('/api/pets', { ip: freshIp(), token: fresh })).status, 200);
});

test('Supabase 5xx / network errors are 503 and not counted; Supabase 429 is not counted or cached', async () => {
  const ip = freshIp();
  const u = mkUser();
  const tokens = Array.from({ length: 5 }, (_, i) => jwtFor(u, { exp: nowSec() + 3000 + i }));
  h.fake.hooks.authError = { name: 'AuthRetryableFetchError', message: 'fetch failed', status: 0 };
  for (const t of tokens) assert.strictEqual((await get('/api/pets', { ip, token: t })).status, 503);
  h.fake.hooks.authError = { name: 'AuthApiError', message: 'upstream', status: 500 };
  for (const t of tokens) assert.strictEqual((await get('/api/pets', { ip, token: t })).status, 503);
  h.fake.hooks.authError = { name: 'AuthApiError', message: 'rate limited', status: 429 };
  for (const t of tokens) assert.strictEqual((await get('/api/pets', { ip, token: t })).status, 401);
  h.fake.hooks.authError = null;

  // Nothing was counted (gate open) and nothing was negative-cached.
  for (const t of tokens) assert.strictEqual((await get('/api/pets', { ip, token: t })).status, 200);
  const { authFailLimiter } = require('../middleware/rateLimits');
  assert.strictEqual(authFailLimiter.check(`ip:${ip}`).allowed, true);
});

test('a parallel burst of forged tokens cannot slip past the gate (each call reserves budget)', async () => {
  const ip = freshIp();
  const before = h.fake.log.getUser;
  const results = await Promise.all(Array.from({ length: 12 }, (_, i) => get('/api/pets', { ip, token: forged(`burst${i}`) })));
  const statuses = results.map((r) => r.status).sort();
  assert.deepStrictEqual(statuses, [...Array(3).fill(401), ...Array(9).fill(429)]);
  assert.strictEqual(h.fake.log.getUser, before + 3, 'at most the budget reaches Supabase');
});

test('valid tokens refund their reservation; parallel requests with one token share one Supabase call', async () => {
  const ip = freshIp();
  const users = Array.from({ length: 6 }, () => mkUser());
  const before = h.fake.log.getUser;
  // 6 users (more than the 3-failure budget) sign in one after another from one IP.
  for (const u of users) assert.strictEqual((await get('/api/pets', { ip, token: jwtFor(u, { exp: nowSec() + 1800 }) })).status, 200);
  assert.strictEqual(h.fake.log.getUser, before + 6);
  const { authFailLimiter } = require('../middleware/rateLimits');
  assert.strictEqual(authFailLimiter.check(`ip:${ip}`).remaining, 2, 'budget intact (3 - this one)');

  // A cold start: 8 parallel requests with the same new token → one verification.
  const u = mkUser();
  const tok = jwtFor(u, { exp: nowSec() + 1900 });
  const mid = h.fake.log.getUser;
  const burst = await Promise.all(Array.from({ length: 8 }, () => get('/api/pets', { ip, token: tok })));
  assert.ok(burst.every((r) => r.status === 200));
  assert.strictEqual(h.fake.log.getUser, mid + 1);
  const { _authCaches } = require('../middleware/auth');
  assert.strictEqual(_authCaches.pendingVerifications.size, 0);
});

test('L3 applies on the fresh-verify path too (first request carries RateLimit headers)', async () => {
  const u = mkUser();
  const r = await get('/api/pets', { ip: freshIp(), token: jwtFor(u) });
  assert.strictEqual(r.status, 200);
  assert.strictEqual(r.headers.get('ratelimit-policy'), '60;w=10, 240;w=60');
  assert.strictEqual(r.headers.get('ratelimit-remaining'), '59');
});

test('failed-auth gate: rotating IPv6 addresses inside one /64 does not reset the budget', async () => {
  const prefix = '2400:adc1:77:9';
  const before = h.fake.log.getUser;
  for (let i = 0; i < 3; i++) {
    const r = await get('/api/pets', { ip: `${prefix}::${(i + 1).toString(16)}`, token: forged(`v6-${i}`) });
    assert.strictEqual(r.status, 401);
  }
  const gated = await get('/api/pets', { ip: `${prefix}:dead:beef:1:2`, token: forged('v6-x') });
  assert.strictEqual(gated.status, 429);
  assert.strictEqual(h.fake.log.getUser, before + 3);
  // Another /64 is another client.
  assert.strictEqual((await get('/api/pets', { ip: '2400:adc1:77:a::1', token: forged('v6-y') })).status, 401);
});

test('a previously verified token that Supabase now rejects loses its gate exemption', async () => {
  const ip = freshIp();
  const u = mkUser();
  const tok = jwtFor(u, { exp: nowSec() + 2500 });
  assert.strictEqual((await get('/api/pets', { ip, token: tok })).status, 200);
  const hash = crypto.createHash('sha256').update(tok).digest('base64url');
  const { _authCaches } = require('../middleware/auth');
  assert.strictEqual(_authCaches.verifiedTokens.has(hash), true);

  // Session revoked: the user is gone from Supabase Auth.
  h.fake.db.users.splice(h.fake.db.users.findIndex((x) => x.id === u.id), 1);
  require('../utils/cache').invalidatePattern('auth:');
  assert.strictEqual((await get('/api/pets', { ip, token: tok })).status, 401);
  assert.strictEqual(_authCaches.verifiedTokens.has(hash), false);
  assert.strictEqual(_authCaches.rejectedTokens.has(hash), true);
});

test('failed-auth gate fails open: a limiter error never turns valid sign-ins into 401s', async () => {
  const { authFailLimiter } = require('../middleware/rateLimits');
  const u = mkUser();
  const original = authFailLimiter.consume;
  const errors = [];
  const { error } = console;
  authFailLimiter.consume = () => { throw new Error('boom'); };
  console.error = (...a) => errors.push(a.join(' '));
  try {
    const r = await get('/api/pets', { ip: freshIp(), token: jwtFor(u, { exp: nowSec() + 2600 }) });
    assert.strictEqual(r.status, 200);
  } finally {
    authFailLimiter.consume = original;
    console.error = error;
  }
  assert.ok(errors.length <= 1);
  assert.ok(errors.every((l) => !l.includes('.valid')), 'no token in the log');
});
