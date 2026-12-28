// Rate limiting through the real app (fake Supabase): the global
// per-IP guard (L1), per-user classes (L3) and endpoint limiters (L4), with
// small explicit limits. Each test uses its own client IP (X-Forwarded-For,
// TRUST_PROXY=1) and its own users so the buckets never overlap.
const test = require('node:test');
const assert = require('node:assert');
const crypto = require('crypto');

// Must be set before the app (and its limiters) load.
Object.assign(process.env, {
  TRUST_PROXY: '1',
  AUTH_JWT_PRECHECK: '1',
  RATE_LIMIT_MULTIPLIER: '1',
  RATE_LIMIT_LOG: '0',
  RL_IP_10S: '50',
  RL_IP_60S: '55', // after a block the next slot is ~1.1 s away (timing slack)
  RL_READ_10S: '3',
  RL_WRITE_10S: '2',
  RL_UPLOAD_10S: '2',
  RL_UPLOAD_CONCURRENCY: '1',
  RL_AI_60S: '1',
});

const { startHarness, form, jwtFor } = require('./helpers/harness');

let h;
let ipSeq = 0;
const freshIp = () => `10.1.0.${++ipSeq}`;

const mkUser = (role = 'user') => {
  const id = crypto.randomUUID();
  const user = { id, email: `zz-test-${id.slice(0, 8)}@example.com`, role, name: 'ZZ' };
  h.fake.db.users.push(user);
  return { ...user, token: jwtFor(user) };
};

/** One request. `ip` becomes the client IP; returns { status, headers, body }. */
const call = async (method, url, { user, token, ip, json, body, headers = {} } = {}) => {
  const hdrs = { 'X-Forwarded-For': ip || '10.1.255.1', ...headers };
  const tok = token ?? user?.token;
  if (tok) hdrs.Authorization = `Bearer ${tok}`;
  let payload = body;
  if (json !== undefined) {
    payload = JSON.stringify(json);
    hdrs['Content-Type'] = 'application/json';
  }
  const res = await fetch(h.base + url, { method, headers: hdrs, body: payload });
  const text = await res.text();
  let parsed = null;
  try { parsed = JSON.parse(text); } catch { /* not JSON */ }
  return { status: res.status, headers: res.headers, body: parsed };
};

const assert429 = (r, { messageRe } = {}) => {
  assert.strictEqual(r.status, 429, `expected 429, got ${r.status} ${JSON.stringify(r.body)}`);
  assert.strictEqual(r.body.success, false);
  assert.strictEqual(r.body.code, 'RATE_LIMITED');
  assert.ok(Number(r.headers.get('retry-after')) >= 1);
  assert.strictEqual(r.body.retryAfter, Number(r.headers.get('retry-after')));
  assert.strictEqual(r.headers.get('cache-control'), 'no-store');
  assert.strictEqual(r.headers.get('ratelimit-remaining'), '0');
  if (messageRe) assert.match(r.body.message, messageRe);
};

test.before(async () => {
  h = await startHarness();
  h.fake.reset();
});
test.after(async () => { await h.close(); });

test('L3 read: per user, with RateLimit headers; another user on the same IP is unaffected', async () => {
  const ip = freshIp();
  const a = mkUser();
  const b = mkUser();
  for (let i = 0; i < 3; i++) {
    const r = await call('GET', '/api/nutrition/foods', { user: a, ip });
    assert.strictEqual(r.status, 200);
    assert.strictEqual(r.headers.get('ratelimit-limit'), '3');
    assert.strictEqual(r.headers.get('ratelimit-remaining'), String(2 - i));
    assert.strictEqual(r.headers.get('ratelimit-policy'), '3;w=10, 240;w=60');
  }
  const blocked = await call('GET', '/api/nutrition/foods', { user: a, ip });
  assert429(blocked, { messageRe: /a bit too quickly\. Please wait \d+ seconds? and try again\./ });
  assert.strictEqual(blocked.headers.get('retry-after'), '4'); // T = 10 s / 3

  const other = await call('GET', '/api/nutrition/foods', { user: b, ip });
  assert.strictEqual(other.status, 200);
});

test('L3 covers every router (cache-hit and fresh-verify paths alike)', async () => {
  const ip = freshIp();
  const u = mkUser();
  // First request verifies with Supabase, the rest hit the 30 s token cache.
  const urls = ['/api/auth/me', '/api/pets', '/api/notifications/read-state'];
  for (const url of urls) assert.notStrictEqual((await call('GET', url, { user: u, ip })).status, 429);
  assert429(await call('GET', '/api/vets', { user: u, ip }));
  assert429(await call('GET', '/api/admin/health-overview', { user: u, ip })); // before authorizeRoles
});

test('L3 role multiplier: vet gets x1.5 reads', async () => {
  const ip = freshIp();
  const vet = mkUser('vet');
  for (let i = 0; i < 4; i++) assert.strictEqual((await call('GET', '/api/nutrition/foods', { user: vet, ip })).status, 200);
  assert429(await call('GET', '/api/nutrition/foods', { user: vet, ip }));
});

test('L3 write and upload buckets are separate; a blocked upload never reaches multer or Storage', async () => {
  const ip = freshIp();
  const u = mkUser();
  // Writes (JSON): 2 per 10 s.
  for (let i = 0; i < 2; i++) assert.strictEqual((await call('POST', '/api/nutrition', { user: u, ip, json: {} })).status, 400);
  assert429(await call('POST', '/api/nutrition', { user: u, ip, json: {} }));

  // Uploads (multipart) still have their own budget.
  const before = h.fake.log.uploads.length;
  for (let i = 0; i < 2; i++) {
    const r = await call('POST', '/api/pets', { user: u, ip, body: form('avatar', {}, { name: `ZZ ${i}`, species: 'dog' }) });
    assert.strictEqual(r.status, 201, JSON.stringify(r.body));
  }
  assert.strictEqual(h.fake.log.uploads.length, before + 2);

  // Third upload: a malformed multipart body would be a 400 from multer; the
  // limiter answers first, and nothing is parsed or stored.
  const blocked = await call('POST', '/api/pets', {
    user: u, ip,
    headers: { 'Content-Type': 'multipart/form-data; boundary=zzz' },
    body: 'this is not multipart at all',
  });
  assert429(blocked, { messageRe: /Too many uploads in a short time/ });
  assert.strictEqual(h.fake.log.uploads.length, before + 2);
});

test('L3 upload concurrency: a second upload while one is in flight gets 429', async () => {
  const ip = freshIp();
  const u = mkUser();
  h.fake.hooks.uploadDelayMs = 300;
  try {
    const [r1, r2] = await Promise.all([
      call('POST', '/api/pets', { user: u, ip, body: form('avatar', {}, { name: 'ZZ a', species: 'dog' }) }),
      new Promise((r) => setTimeout(r, 50)).then(() =>
        call('POST', '/api/pets', { user: u, ip, body: form('avatar', {}, { name: 'ZZ b', species: 'dog' }) })),
    ]);
    assert.strictEqual(r1.status, 201);
    assert.strictEqual(r2.status, 429);
    assert.strictEqual(r2.headers.get('retry-after'), '5');
    assert.match(r2.body.message, /still in progress/);
  } finally {
    h.fake.hooks.uploadDelayMs = 0;
  }
  // The slot was released when the first response finished.
  const r3 = await call('POST', '/api/pets', { user: u, ip, body: form('avatar', {}, { name: 'ZZ c', species: 'dog' }) });
  assert.strictEqual(r3.status, 201);
});

test('PUT /api/notifications/read-state is not counted in the write bucket', async () => {
  const ip = freshIp();
  const u = mkUser();
  for (let i = 0; i < 5; i++) {
    const r = await call('PUT', '/api/notifications/read-state', { user: u, ip, json: {} });
    assert.notStrictEqual(r.status, 429);
  }
  for (let i = 0; i < 2; i++) assert.strictEqual((await call('POST', '/api/nutrition', { user: u, ip, json: {} })).status, 400);
  assert429(await call('POST', '/api/nutrition', { user: u, ip, json: {} }));
});

test('L4 endpoint limiters still fire (ai 1/min here) with RateLimit headers', async () => {
  const ip = freshIp();
  const u = mkUser();
  const first = await call('POST', '/api/ai/breed/dog', { user: u, ip, body: form('image') });
  assert.notStrictEqual(first.status, 429);
  const second = await call('POST', '/api/ai/breed/dog', { user: u, ip, body: form('image') });
  assert429(second, { messageRe: /Too many AI scans/ });
  assert.strictEqual(second.headers.get('ratelimit-policy'), '1;w=60');
  assert.strictEqual(second.headers.get('ratelimit-limit'), '1');
});

test('L4 email check stays per IP (10/min), unauthenticated', async () => {
  const ip = freshIp();
  for (let i = 0; i < 10; i++) {
    const r = await call('GET', '/api/auth/email-available?email=zz-test-x@example.com', { ip });
    assert.notStrictEqual(r.status, 429);
  }
  assert429(await call('GET', '/api/auth/email-available?email=zz-test-x@example.com', { ip }));
  assert.notStrictEqual((await call('GET', '/api/auth/email-available?email=zz-test-x@example.com', { ip: freshIp() })).status, 429);
});

test('L1: per-IP flood guard before body parsing; /health is never limited', async () => {
  const ip = freshIp();
  const first = await call('GET', '/api/nope', { ip });
  assert.strictEqual(first.status, 404);
  assert.strictEqual(first.headers.get('ratelimit-limit'), null, 'L1 adds headers only when it blocks');
  // 50 at once, then 5 per second refill while the loop runs.
  let allowed = 1;
  let blocked;
  for (let i = 0; i < 100 && !blocked; i++) {
    const r = await call('GET', '/api/nope', { ip });
    if (r.status === 429) blocked = r;
    else { assert.strictEqual(r.status, 404); allowed += 1; }
  }
  assert.ok(blocked, 'blocked eventually');
  assert.ok(allowed >= 50 && allowed <= 60, `allowed ${allowed}`); // + refill while looping
  assert429(blocked, { messageRe: /Too many requests from your network/ });
  assert.strictEqual(blocked.headers.get('ratelimit-policy'), '50;w=10, 55;w=60');

  // The bucket refills (5 per second), so drain it again right before each check.
  const exhaust = async () => {
    for (let i = 0; i < 200; i++) if ((await call('GET', '/api/nope', { ip })).status === 429) return;
    assert.fail('could not exhaust the IP bucket');
  };

  // Before express.json: a malformed body gets 429, not 400.
  await exhaust();
  const malformed = await call('POST', '/api/nutrition', {
    ip, headers: { 'Content-Type': 'application/json' }, body: '{not json',
  });
  assert.strictEqual(malformed.status, 429);
  // Before verifyToken: no Supabase call for a blocked IP.
  const u = mkUser();
  await exhaust();
  const calls = h.fake.log.getUser;
  assert.strictEqual((await call('GET', '/api/pets', { user: { ...u, token: jwtFor(u, { exp: Math.floor(Date.now() / 1000) + 7200 }) }, ip })).status, 429);
  assert.strictEqual(h.fake.log.getUser, calls);

  // /health: any number, any form, from the exhausted IP.
  for (let i = 0; i < 200; i++) assert.strictEqual((await call('GET', '/health', { ip })).status, 200);
  assert.notStrictEqual((await call('GET', '/health?detail=1', { ip })).status, 429);
  assert.notStrictEqual((await call('GET', '/health/', { ip })).status, 429);
  assert.notStrictEqual((await call('HEAD', '/health', { ip })).status, 429);

  // Another IP is unaffected.
  assert.strictEqual((await call('GET', '/api/nope', { ip: freshIp() })).status, 404);
});

test('CORS exposes the rate-limit headers to web clients', async () => {
  const ip = freshIp();
  const u = mkUser();
  const r = await call('GET', '/api/nutrition/foods', { user: u, ip, headers: { Origin: 'http://localhost:8081' } });
  const exposed = String(r.headers.get('access-control-expose-headers'));
  for (const name of ['Retry-After', 'RateLimit-Limit', 'RateLimit-Remaining', 'RateLimit-Reset', 'RateLimit-Policy']) {
    assert.ok(exposed.includes(name), `${name} exposed`);
  }
});

test('L1: the /health exemption cannot carry a body or reach other paths', async () => {
  const ip = freshIp();
  const exhaust = async () => {
    for (let i = 0; i < 200; i++) if ((await call('GET', '/api/nope', { ip })).status === 429) return;
    assert.fail('could not exhaust the IP bucket');
  };
  await exhaust();
  // Not routed to the health controller: limited like anything else.
  assert.strictEqual((await call('GET', '/health//', { ip })).status, 429);
  assert.strictEqual((await call('POST', '/health', { ip, json: { pad: 'x'.repeat(1000) } })).status, 429);
  // A GET /health carrying a JSON body would otherwise be parsed by express.json
  // (fetch() cannot send a GET body, so use http.request).
  const getWithBody = () => new Promise((resolve, reject) => {
    const payload = JSON.stringify({ pad: 'x'.repeat(1000) });
    const r = require('http').request(`${h.base}/health`, {
      method: 'GET',
      headers: { 'X-Forwarded-For': ip, 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) },
    }, (res) => { res.resume(); res.on('end', () => resolve(res.statusCode)); });
    r.on('error', reject);
    r.end(payload);
  });
  assert.strictEqual(await getWithBody(), 429);
  // Real probes still pass.
  assert.strictEqual((await call('GET', '/health', { ip })).status, 200);
  assert.strictEqual((await call('GET', '/HEALTH/', { ip })).status, 200);
});

test('L1: rotating IPv6 addresses inside one /64 shares one bucket', async () => {
  const prefix = '2400:adc1:1a2:3b4c';
  let blocked = false;
  for (let i = 1; i < 200 && !blocked; i++) {
    const r = await call('GET', '/api/nope', { ip: `${prefix}:${i.toString(16)}::${i.toString(16)}` });
    if (r.status === 429) blocked = true;
  }
  assert.ok(blocked, 'one /64 is one client');
  assert.strictEqual((await call('GET', '/api/nope', { ip: '2400:adc1:1a2:3b4d::1' })).status, 404);
});

test('L3: PUT .../read-state// (a 404, not the read-state route) is counted as a write', async () => {
  const ip = freshIp();
  const u = mkUser();
  for (let i = 0; i < 2; i++) {
    assert.strictEqual((await call('PUT', '/api/notifications/read-state//', { user: u, ip, json: {} })).status, 404);
  }
  assert429(await call('PUT', '/api/notifications/read-state//', { user: u, ip, json: {} }));
});

test('/health?detail=1 is never limited but parallel requests share one DB check (5 s cache)', async () => {
  require('../controllers/healthController')._resetHealthCache();
  const dbChecks = () => h.fake.log.selects.filter((s) => s.table === 'users').length;
  const before = dbChecks();
  const ip = freshIp();
  const rs = await Promise.all(Array.from({ length: 20 }, () => call('GET', '/health?detail=1', { ip })));
  for (const r of rs) {
    assert.strictEqual(r.status, 200);
    assert.strictEqual(r.body.status, 'OK');
    assert.deepStrictEqual(r.body.checks, { database: 'ok' });
  }
  for (let i = 0; i < 10; i++) assert.strictEqual((await call('GET', '/health?detail=1', { ip })).status, 200);
  assert.strictEqual(dbChecks(), before + 1);
});
