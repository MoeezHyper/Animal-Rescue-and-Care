// Unit tests for the rate-limit factory (utils/rateLimit.js) and the per-user
// layer (middleware/rateLimits.js), with an injected clock and fake req/res.
const test = require('node:test');
const assert = require('node:assert');
const path = require('path');
const { EventEmitter } = require('events');
const { spawnSync } = require('child_process');

const {
  createRateLimiter, createConcurrencyLimiter, createExpiringSet, envInt, envFloat, envBool,
  _logSummary, resetAll,
} = require('../utils/rateLimit');

const BACKEND = path.resolve(__dirname, '..');

// ─── Fakes ───────────────────────────────────────────────────────────────────

const clock = (start = 1000) => {
  let t = start;
  const now = () => t;
  now.advance = (ms) => { t += ms; };
  now.set = (ms) => { t = ms; };
  return now;
};

const mkReq = (o = {}) => ({
  method: 'GET', path: '/x', baseUrl: '', originalUrl: '/x', url: '/x', headers: {}, ip: '1.2.3.4', ...o,
});

const mkRes = () => {
  const res = new EventEmitter();
  res.headers = {};
  res.locals = {};
  res.headersSent = false;
  res.statusCode = 200;
  res.set = (k, v) => { res.headers[k.toLowerCase()] = v; return res; };
  res.status = (c) => { res.statusCode = c; return res; };
  res.json = (b) => { res.body = b; res.headersSent = true; return res; };
  return res;
};

/** Run middleware once; returns { passed, res }. */
const run = (mw, req = mkReq(), res = mkRes()) => {
  let passed = false;
  mw(req, res, () => { passed = true; });
  return { passed, res };
};

/** Capture console.warn / console.error lines while fn runs. */
const capture = (fn) => {
  const lines = [];
  const { warn, error, log } = console;
  console.warn = (...a) => lines.push(a.join(' '));
  console.error = (...a) => lines.push(a.join(' '));
  console.log = (...a) => lines.push(a.join(' '));
  try { fn(); } finally { Object.assign(console, { warn, error, log }); }
  return lines;
};

const limiter = (o) => createRateLimiter({ register: false, settings: { multiplier: 1, disabled: false, log: true }, ...o });

// ─── 1. Single window ────────────────────────────────────────────────────────

test('single window: allows L at once, then blocks; refills one every T', () => {
  const now = clock();
  const l = limiter({ windows: [{ windowMs: 10000, max: 5 }], now, key: () => 'k' }); // T = 2 s
  for (let i = 0; i < 5; i++) assert.ok(run(l).passed, `request ${i + 1} allowed`);
  const blocked = run(l);
  assert.strictEqual(blocked.passed, false);
  assert.strictEqual(blocked.res.statusCode, 429);
  assert.strictEqual(blocked.res.headers['retry-after'], '2'); // ceil(T)

  now.advance(1999);
  assert.strictEqual(run(l).passed, false, 'not yet refilled');
  now.advance(1);
  assert.ok(run(l).passed, 'exactly one more after T');
  assert.strictEqual(run(l).passed, false);
});

test('legacy { windowMs, max } options still work (60/min style limiters)', () => {
  const now = clock();
  const l = limiter({ windowMs: 60000, max: 3, now });
  const req = mkReq({ user: { id: 'u1' } });
  for (let i = 0; i < 3; i++) assert.ok(run(l, req).passed);
  const r = run(l, req);
  assert.strictEqual(r.res.statusCode, 429);
  assert.strictEqual(r.res.headers['retry-after'], '20');
  // Default key: the user when signed in, else the IP.
  assert.ok(run(l, mkReq({ user: { id: 'u2' } })).passed);
  assert.ok(l.has('u:u1') && l.has('u:u2'));
  run(l, mkReq());
  assert.ok(l.has('ip:1.2.3.4'));
});

// ─── 2. Two windows ──────────────────────────────────────────────────────────

test('two windows: burst capped by the short window, sustained rate by the long one', () => {
  const now = clock(0);
  const l = limiter({
    windows: [{ windowMs: 10000, max: 5 }, { windowMs: 60000, max: 20 }],
    now, key: () => 'k',
  });
  let burst = 0;
  for (let i = 0; i < 50; i++) if (run(l).passed) burst += 1;
  assert.strictEqual(burst, 5, 'burst = short-window max');

  // Hammer every 100 ms for 10 minutes: long-run rate is min(5/10 s, 20/60 s) = 1 per 3 s.
  let allowed = burst;
  for (let t = 100; t <= 600000; t += 100) {
    now.set(t);
    if (run(l).passed) allowed += 1;
  }
  // 20 (initial long-window bucket) + 600 s / 3 s.
  assert.ok(allowed >= 218 && allowed <= 222, `allowed ${allowed} ~ 220`);
});

test('no 2x burst across a window boundary', () => {
  const now = clock(0);
  const l = limiter({ windows: [{ windowMs: 60000, max: 10 }], now, key: () => 'k' }); // T = 6 s
  now.set(59000);
  for (let i = 0; i < 10; i++) assert.ok(run(l).passed);
  now.set(61000); // "next minute" in a fixed-window limiter
  let second = 0;
  for (let i = 0; i < 10; i++) if (run(l).passed) second += 1;
  assert.strictEqual(second, 0, 'second batch blocked');
});

// ─── 3. Blocked requests do not consume quota ────────────────────────────────

test('blocked requests do not consume quota; waiting Retry-After always works', () => {
  const now = clock();
  const l = limiter({ windows: [{ windowMs: 10000, max: 2 }, { windowMs: 60000, max: 4 }], now, key: () => 'k' });
  run(l); run(l);
  let retry;
  for (let i = 0; i < 100; i++) {
    const r = run(l);
    assert.strictEqual(r.passed, false);
    retry = Number(r.res.headers['retry-after']);
  }
  now.advance(retry * 1000);
  assert.ok(run(l).passed, 'allowed after waiting Retry-After despite 100 blocked attempts');
});

// ─── 4. Headers ──────────────────────────────────────────────────────────────

test('RateLimit-* headers on allowed requests', () => {
  const now = clock();
  const l = limiter({ windows: [{ windowMs: 10000, max: 5 }, { windowMs: 60000, max: 20 }], now, key: () => 'k' });
  const { res } = run(l);
  assert.strictEqual(res.headers['ratelimit-limit'], '5');
  assert.strictEqual(res.headers['ratelimit-remaining'], '4');
  assert.strictEqual(res.headers['ratelimit-reset'], '2'); // 2 s until the 10 s bucket is full again
  assert.strictEqual(res.headers['ratelimit-policy'], '5;w=10, 20;w=60');
  assert.strictEqual(res.headers.ratelimit, 'limit=5, remaining=4, reset=2');
  for (let i = 0; i < 3; i++) run(l);
  const last = run(l).res;
  assert.strictEqual(last.headers['ratelimit-remaining'], '0');
  assert.strictEqual(last.headers['ratelimit-reset'], '10');
});

test('binding window: the long window reports when it has fewer left', () => {
  const now = clock();
  const l = limiter({ windows: [{ windowMs: 10000, max: 10 }, { windowMs: 60000, max: 12 }], now, key: () => 'k' });
  for (let i = 0; i < 9; i++) run(l);
  now.advance(10000); // short window full again (10 left); long window: 12 - 9 + refill(10 s * 12/60 s = 2) = 5
  const { res } = run(l);
  assert.strictEqual(res.headers['ratelimit-limit'], '12');
  assert.strictEqual(res.headers['ratelimit-remaining'], '4');
});

test('two limiters in series: the most constraining one sets the headers', () => {
  const now = clock();
  const loose = limiter({ name: 'loose', windows: [{ windowMs: 60000, max: 100 }], now, key: () => 'k' });
  const tight = limiter({ name: 'tight', windows: [{ windowMs: 60000, max: 3 }], now, key: () => 'k' });
  for (const order of [[loose, tight], [tight, loose]]) {
    loose.reset(); tight.reset();
    const req = mkReq();
    const res = mkRes();
    run(order[0], req, res);
    run(order[1], req, res);
    assert.strictEqual(res.headers['ratelimit-limit'], '3');
    assert.strictEqual(res.headers['ratelimit-remaining'], '2');
  }
});

test("headers: 'block' writes headers only on a 429", () => {
  const now = clock();
  const l = limiter({ windows: [{ windowMs: 10000, max: 1 }], now, key: () => 'k', headers: 'block' });
  const ok = run(l).res;
  assert.strictEqual(ok.headers['ratelimit-limit'], undefined);
  const blocked = run(l).res;
  assert.strictEqual(blocked.statusCode, 429);
  assert.strictEqual(blocked.headers['ratelimit-limit'], '1');
  assert.strictEqual(blocked.headers['ratelimit-remaining'], '0');
});

// ─── 5. 429 response ─────────────────────────────────────────────────────────

test('429 body, Retry-After, Cache-Control and Connection: close for large bodies', () => {
  const now = clock();
  const l = limiter({ windows: [{ windowMs: 60000, max: 1 }], now, key: () => 'k' });
  run(l);
  const { res } = run(l, mkReq({ headers: { 'content-length': '500' } }));
  assert.strictEqual(res.statusCode, 429);
  assert.deepStrictEqual(res.body, {
    success: false,
    code: 'RATE_LIMITED',
    message: "You're doing that a bit too quickly. Please wait 60 seconds and try again.",
    retryAfter: 60,
  });
  assert.strictEqual(res.headers['retry-after'], '60');
  assert.strictEqual(res.headers['cache-control'], 'no-store');
  assert.strictEqual(res.headers.connection, undefined, 'small body: keep the connection');

  const big = run(l, mkReq({ headers: { 'content-length': String(5 * 1024 * 1024) } })).res;
  assert.strictEqual(big.headers.connection, 'close');
  const chunked = run(l, mkReq({ headers: { 'transfer-encoding': 'chunked' } })).res;
  assert.strictEqual(chunked.headers.connection, 'close');
});

test('custom static message is kept; "1 second" is singular', () => {
  const now = clock();
  const fixed = limiter({ windows: [{ windowMs: 60000, max: 1 }], now, key: () => 'k', message: 'Too many AI scans.' });
  run(fixed);
  assert.strictEqual(run(fixed).res.body.message, 'Too many AI scans.');
  const fast = limiter({ windows: [{ windowMs: 1000, max: 1 }], now, key: () => 'k' });
  run(fast);
  assert.match(run(fast).res.body.message, /wait 1 second and/);
});

// ─── 6. Disabled switch, multiplier and env parsing ──────────────────────────

test('disabled: pass-through, no headers, nothing stored', () => {
  const l = createRateLimiter({ register: false, settings: { disabled: true }, windows: [{ windowMs: 60000, max: 1 }], key: () => 'k' });
  for (let i = 0; i < 10; i++) {
    const r = run(l);
    assert.ok(r.passed);
    assert.deepStrictEqual(r.res.headers, {});
  }
  assert.strictEqual(l.size(), 0);
  assert.strictEqual(l.check('k').allowed, true);
});

test('global multiplier scales every max (minimum 1); per-request multiplier too', () => {
  const now = clock();
  const l = createRateLimiter({
    register: false, settings: { multiplier: 2, disabled: false, log: false }, now,
    windows: [{ windowMs: 10000, max: 3 }, { windowMs: 60000, max: 10 }], key: () => 'k',
  });
  let n = 0;
  while (run(l).passed) n += 1;
  assert.strictEqual(n, 6);
  assert.strictEqual(l.check('k').policy, '6;w=10, 20;w=60');

  const tiny = createRateLimiter({ register: false, settings: { multiplier: 0.1 }, now, windows: [{ windowMs: 1000, max: 3 }], key: () => 'k' });
  assert.strictEqual(tiny.check('k').limit, 1, 'never below 1');

  const roles = limiter({ windows: [{ windowMs: 10000, max: 4 }], now, key: (r) => r.k, multiplier: (r) => r.m });
  const count = (k, m) => { let c = 0; while (run(roles, mkReq({ k, m })).passed) c += 1; return c; };
  assert.strictEqual(count('a', 1), 4);
  assert.strictEqual(count('b', 1.5), 6);
  assert.strictEqual(count('c', 2), 8);
  assert.strictEqual(count('d', NaN), 4, 'invalid multiplier -> 1');
});

test('env parsing: valid values, defaults, invalid values warn once without the value', () => {
  const env = { A: '42', B: ' 7 ', C: 'abc', D: '-3', E: '0', F: '1.5', G: '', H: '2.5', I: '1e3', Z: '0', T: 'true', N: 'off', Q: 'maybe' };
  let lines = capture(() => {
    assert.strictEqual(envInt('A', 1, { env }), 42);
    assert.strictEqual(envInt('B', 1, { env }), 7);
    assert.strictEqual(envInt('C', 9, { env }), 9);
    assert.strictEqual(envInt('C', 9, { env }), 9);
    assert.strictEqual(envInt('D', 9, { env }), 9);
    assert.strictEqual(envInt('E', 9, { env }), 9, '0 rejected unless allowZero');
    assert.strictEqual(envInt('Z', 9, { env, allowZero: true }), 0);
    assert.strictEqual(envInt('F', 9, { env }), 9, 'not an integer');
    assert.strictEqual(envInt('G', 9, { env }), 9, 'empty -> default, no warning');
    assert.strictEqual(envInt('MISSING', 9, { env }), 9);
    assert.strictEqual(envFloat('H', 1, { env }), 2.5);
    assert.strictEqual(envFloat('I', 1, { env }), 1, 'exponent form rejected');
    assert.strictEqual(envBool('T', false, env), true);
    assert.strictEqual(envBool('N', true, env), false);
    assert.strictEqual(envBool('Q', false, env), false);
  });
  assert.strictEqual(lines.filter((l) => l.includes(' C;')).length, 1, 'one warning per variable');
  for (const name of ['C', 'D', 'E', 'F', 'I', 'Q']) {
    assert.ok(lines.some((l) => l.includes(`invalid ${name};`)), `warned about ${name}`);
  }
  assert.ok(!lines.some((l) => l.includes('abc') || l.includes('maybe')), 'values never printed');
  lines = capture(() => envInt('G', 9, { env }));
  assert.deepStrictEqual(lines, []);
});

test('env at module load: RATE_LIMIT_DISABLED / RATE_LIMIT_MULTIPLIER / RL_* in a fresh process', () => {
  const script = `
    const rl = require('./middleware/rateLimits');
    const { settings } = require('./utils/rateLimit');
    console.log('RESULT ' + JSON.stringify({ settings, read10s: rl.LIMITS.read10s, write10s: rl.LIMITS.write10s,
      policy: rl.userReadLimiter.check('u:x').policy, allowed: rl.userReadLimiter.check('u:x').allowed }));
  `;
  const runNode = (env) => {
    const out = spawnSync(process.execPath, ['-e', script], {
      cwd: BACKEND, encoding: 'utf8', env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, NODE_ENV: 'test', ...env },
    });
    const line = (out.stdout || '').split('\n').find((l) => l.startsWith('RESULT '));
    assert.ok(line, `child failed: ${out.stderr}`);
    return { ...JSON.parse(line.slice(7)), stderr: out.stderr };
  };

  const a = runNode({ RATE_LIMIT_MULTIPLIER: '2', RL_READ_10S: '7', RL_WRITE_10S: 'nonsense' });
  assert.strictEqual(a.settings.multiplier, 2);
  assert.strictEqual(a.read10s, 7);
  assert.strictEqual(a.write10s, 15, 'invalid -> default');
  assert.strictEqual(a.policy, '14;w=10, 480;w=60');
  assert.match(a.stderr, /Ignoring invalid RL_WRITE_10S; using the default \(15\)/);
  assert.ok(!a.stderr.includes('nonsense'));

  const b = runNode({ RATE_LIMIT_DISABLED: '1' });
  assert.strictEqual(b.settings.disabled, true);
  assert.strictEqual(b.allowed, true);
  assert.match(b.stderr, /RATE_LIMIT_DISABLED/);

  const c = runNode({ RATE_LIMIT_DISABLED: '1', NODE_ENV: 'production' });
  assert.match(c.stderr, /WARNING: RATE_LIMIT_DISABLED is set in production/);
});

// ─── 7. Pruning and key cap ──────────────────────────────────────────────────

test('sweep removes fully refilled keys; lazy reuse of idle entries', () => {
  const now = clock();
  const l = limiter({ windows: [{ windowMs: 10000, max: 5 }, { windowMs: 60000, max: 10 }], now, key: (r) => r.k });
  run(l, mkReq({ k: 'a' }));
  run(l, mkReq({ k: 'b' }));
  now.advance(6000);
  for (let i = 0; i < 3; i++) run(l, mkReq({ k: 'b' }));
  now.advance(1000); // a: both windows refilled (2 s and 6 s); b: not yet
  l.sweep();
  assert.strictEqual(l.has('a'), false);
  assert.strictEqual(l.has('b'), true);
  now.advance(60000);
  l.sweep();
  assert.strictEqual(l.size(), 0);
});

test('maxKeys evicts the least recently used key and logs the cap once per minute', () => {
  const now = clock();
  const l = limiter({ name: 'capped', windows: [{ windowMs: 60000, max: 5 }], now, key: (r) => r.k, maxKeys: 3 });
  const lines = capture(() => {
    run(l, mkReq({ k: 'a' }));
    run(l, mkReq({ k: 'b' }));
    run(l, mkReq({ k: 'c' }));
    run(l, mkReq({ k: 'a' })); // a becomes most recent
    run(l, mkReq({ k: 'd' })); // evicts b
    run(l, mkReq({ k: 'e' })); // evicts c
  });
  assert.strictEqual(l.size(), 3);
  assert.deepStrictEqual(['a', 'b', 'c', 'd', 'e'].map((k) => l.has(k)), [true, false, false, true, true]);
  assert.strictEqual(lines.filter((x) => x.includes('capped key cap reached')).length, 1);
});

// ─── 8. Fail-open ────────────────────────────────────────────────────────────

test('fail-open: a throwing key function lets the request through and logs once', () => {
  const l = limiter({ name: 'broken', windows: [{ windowMs: 1000, max: 1 }], key: () => { throw new Error('boom'); } });
  let results;
  const lines = capture(() => { results = [run(l), run(l), run(l)]; });
  assert.ok(results.every((r) => r.passed && r.res.statusCode === 200));
  assert.strictEqual(lines.filter((x) => x.includes('broken failed')).length, 1);
});

test('null key and skip() bypass the limiter', () => {
  const now = clock();
  const l = limiter({ windows: [{ windowMs: 1000, max: 1 }], now, key: (r) => r.k ?? null, skip: (r) => r.path === '/health' });
  for (let i = 0; i < 5; i++) assert.ok(run(l, mkReq({ k: null })).passed);
  for (let i = 0; i < 5; i++) assert.ok(run(l, mkReq({ k: 'a', path: '/health' })).passed);
  assert.strictEqual(l.size(), 0);
});

// ─── 9. Logging ──────────────────────────────────────────────────────────────

test('logging: one line per block episode, summary counts, never the query string', () => {
  const now = clock();
  const l = createRateLimiter({
    name: 'email-test', settings: { multiplier: 1, disabled: false, log: true }, now,
    windows: [{ windowMs: 60000, max: 1 }], key: () => 'ip:9.9.9.9',
  });
  const req = () => mkReq({
    method: 'GET', baseUrl: '/api/auth', path: '/email-available', headers: {},
    originalUrl: '/api/auth/email-available?email=secret.person@example.com',
    url: '/email-available?email=secret.person@example.com', query: { email: 'secret.person@example.com' },
  });
  const lines = capture(() => {
    _logSummary(); // drain other limiters' counters in this process
  });
  void lines;
  const out = capture(() => {
    run(l, req());
    run(l, req()); run(l, req()); run(l, req()); // one episode, 3 blocks
    now.advance(60000);
    run(l, req()); // allowed: the episode ends
    run(l, req()); // new episode
    _logSummary();
    _logSummary(); // nothing new -> no second summary
  });
  const blocks = out.filter((x) => x.includes('block limiter=email-test'));
  assert.strictEqual(blocks.length, 2);
  assert.match(blocks[0], /key=ip:9\.9\.9\.9 role=- route=GET \/api\/auth\/email-available retryAfter=60s/);
  const summaries = out.filter((x) => x.includes('60s summary'));
  assert.strictEqual(summaries.length, 1);
  assert.match(summaries[0], /email-test 4 blocked \(1 key\)/);
  assert.ok(!out.join('\n').includes('secret.person'), 'the email never reaches the log');
  assert.ok(!out.join('\n').includes('?'), 'no query string');
});

test('RATE_LIMIT_LOG off: no block lines', () => {
  const now = clock();
  const l = createRateLimiter({ register: false, settings: { log: false }, now, windows: [{ windowMs: 60000, max: 1 }], key: () => 'k' });
  const out = capture(() => { run(l); run(l); run(l); });
  assert.deepStrictEqual(out, []);
});

// ─── check / hit (failed-auth style) ─────────────────────────────────────────

test('check() peeks without consuming; hit() counts but never extends past a full bucket', () => {
  const now = clock();
  const l = limiter({ windows: [{ windowMs: 60000, max: 3 }], now, key: () => 'k' });
  for (let i = 0; i < 10; i++) assert.ok(l.check('ip:a').allowed);
  assert.strictEqual(l.size(), 0);
  l.hit('ip:a'); l.hit('ip:a');
  assert.ok(l.check('ip:a').allowed);
  l.hit('ip:a');
  const gate = l.check('ip:a');
  assert.strictEqual(gate.allowed, false);
  assert.strictEqual(gate.retryAfter, 20); // T of the 60 s window
  for (let i = 0; i < 50; i++) l.hit('ip:a'); // a flood of failures is capped at a full bucket
  now.advance(20000);
  assert.ok(l.check('ip:a').allowed, 'one more after T, not a self-extending lock-out');
});

test('failed-auth style windows: 3 per minute and 5 per 15 minutes', () => {
  const now = clock();
  const l = limiter({ windows: [{ windowMs: 60000, max: 3 }, { windowMs: 900000, max: 5 }], now, key: () => 'k' });
  l.hit('ip:a'); l.hit('ip:a'); l.hit('ip:a');
  assert.strictEqual(l.check('ip:a').retryAfter, 20);
  now.advance(60000);
  l.hit('ip:a'); l.hit('ip:a');
  const long = l.check('ip:a');
  assert.strictEqual(long.allowed, false, '5 in 15 min reached although the minute window has room');
  assert.strictEqual(long.limit, 5);
  assert.strictEqual(long.retryAfter, 120); // T = 180 s: the first slot frees at 180 s, now is 60 s
});

// ─── 11. Concurrency ─────────────────────────────────────────────────────────

test('concurrency: the 4th in-flight request gets 429; finish and close release once', () => {
  const c = createConcurrencyLimiter({ register: false, settings: { multiplier: 1, disabled: false, log: false }, max: 3, key: (r) => r.k });
  const req = mkReq({ k: 'u:1' });
  const a = run(c, req); const b = run(c, req); const d = run(c, req);
  assert.ok(a.passed && b.passed && d.passed);
  const blocked = run(c, req);
  assert.strictEqual(blocked.passed, false);
  assert.strictEqual(blocked.res.statusCode, 429);
  assert.strictEqual(blocked.res.headers['retry-after'], '5');
  assert.strictEqual(blocked.res.body.code, 'RATE_LIMITED');
  assert.match(blocked.res.body.message, /upload is still in progress/);
  assert.ok(run(c, mkReq({ k: 'u:2' })).passed, 'other users unaffected');

  a.res.emit('finish');
  a.res.emit('close'); // the same request: released once
  assert.strictEqual(c.inFlight('u:1'), 2);
  assert.ok(run(c, req).passed);
  assert.strictEqual(run(c, req).passed, false);
  b.res.emit('close'); // aborted upload
  assert.strictEqual(c.inFlight('u:1'), 2);
  assert.ok(run(c, req).passed);
});

test('concurrency: 0 = off, disabled = off, multiplier scales the cap', () => {
  const off = createConcurrencyLimiter({ register: false, settings: { multiplier: 1 }, max: 0, key: () => 'k' });
  for (let i = 0; i < 10; i++) assert.ok(run(off).passed);
  const dis = createConcurrencyLimiter({ register: false, settings: { disabled: true }, max: 1, key: () => 'k' });
  for (let i = 0; i < 10; i++) assert.ok(run(dis).passed);
  const scaled = createConcurrencyLimiter({ register: false, settings: { multiplier: 2, log: false }, max: 3, key: () => 'k' });
  assert.strictEqual(scaled.max, 6);
});

// ─── Expiring set (auth caches) ──────────────────────────────────────────────

test('expiring set: expiry and bounded size (oldest first)', () => {
  const now = clock(0);
  const s = createExpiringSet({ max: 2, now });
  s.add('a', 100);
  s.add('past', 0); // already expired: ignored
  assert.ok(s.has('a'));
  assert.ok(!s.has('past'));
  s.add('b', 1000);
  s.add('c', 1000); // evicts a
  assert.deepStrictEqual([s.has('a'), s.has('b'), s.has('c')], [false, true, true]);
  now.set(1000);
  assert.ok(!s.has('b'));
  s.sweep();
  assert.strictEqual(s.size(), 0);
});

// ─── 10. L3: classification and role multipliers (default env) ──────────────

test('L3: request classes, role multipliers on read/write only, read-state exempt', () => {
  const rl = require('../middleware/rateLimits');
  resetAll();
  const { applyUserLimits, classifyRequest } = rl;
  const mp = { 'content-type': 'multipart/form-data; boundary=x' };
  assert.strictEqual(classifyRequest(mkReq({ method: 'GET' })), 'read');
  assert.strictEqual(classifyRequest(mkReq({ method: 'HEAD' })), 'read');
  assert.strictEqual(classifyRequest(mkReq({ method: 'POST', headers: { 'content-type': 'application/json' } })), 'write');
  assert.strictEqual(classifyRequest(mkReq({ method: 'DELETE' })), 'write');
  assert.strictEqual(classifyRequest(mkReq({ method: 'PATCH', headers: mp })), 'upload');
  assert.strictEqual(classifyRequest(mkReq({ method: 'GET', headers: mp })), 'read');

  const count = (user, method, headers = {}, originalUrl = '/api/x') => {
    let n = 0;
    const responses = [];
    for (let i = 0; i < 500; i++) {
      const r = run(applyUserLimits, mkReq({ method, headers, originalUrl, user }));
      if (!r.passed) { responses.push(r.res); break; }
      n += 1;
      r.res.emit('finish'); // release upload slots
    }
    return n;
  };
  const u = (role) => ({ id: `${role}-${Math.random()}`, role });
  assert.strictEqual(count(u('user'), 'GET'), 60);
  assert.strictEqual(count(u('vet'), 'GET'), 90);
  assert.strictEqual(count(u('ngo'), 'GET'), 90);
  assert.strictEqual(count(u('admin'), 'GET'), 120);
  assert.strictEqual(count(u('user'), 'POST'), 15);
  assert.strictEqual(count(u('vet'), 'PUT'), 22);
  assert.strictEqual(count(u('admin'), 'DELETE'), 30);
  assert.strictEqual(count(u('user'), 'POST', mp), 15);
  assert.strictEqual(count(u('admin'), 'POST', mp), 15, 'no role multiplier on uploads');

  // Separate buckets: a user out of writes can still read and upload.
  const same = u('user');
  count(same, 'POST');
  assert.ok(run(applyUserLimits, mkReq({ method: 'GET', user: same })).passed);
  assert.ok(run(applyUserLimits, mkReq({ method: 'POST', headers: mp, user: same })).passed);

  // PUT /api/notifications/read-state is not counted in the write bucket.
  const sync = u('user');
  assert.strictEqual(count(sync, 'PUT', { 'content-type': 'application/json' }, '/api/notifications/read-state?x=1'), 500);
  assert.strictEqual(count(sync, 'PUT', { 'content-type': 'application/json' }, '/api/notifications/other'), 15);

  // Applied once per request even if verifyToken ran twice.
  const twice = mkReq({ method: 'GET', user: same });
  const res = mkRes();
  let calls = 0;
  applyUserLimits(twice, res, () => { calls += 1; });
  applyUserLimits(twice, res, () => { calls += 1; });
  assert.strictEqual(calls, 2);
  assert.strictEqual(rl.userReadLimiter.check(`u:${same.id}`).remaining, 60 - 3);
});

test('L3: upload concurrency through applyUserLimits (default 3 in flight)', () => {
  const { applyUserLimits } = require('../middleware/rateLimits');
  resetAll();
  const mp = { 'content-type': 'multipart/form-data; boundary=x' };
  const user = { id: 'uploader', role: 'admin' };
  const open = [];
  for (let i = 0; i < 3; i++) {
    const r = run(applyUserLimits, mkReq({ method: 'POST', headers: mp, user }));
    assert.ok(r.passed);
    open.push(r.res);
  }
  const blocked = run(applyUserLimits, mkReq({ method: 'POST', headers: mp, user }));
  assert.strictEqual(blocked.res.statusCode, 429);
  assert.match(blocked.res.body.message, /still in progress/);
  open[0].emit('close');
  assert.ok(run(applyUserLimits, mkReq({ method: 'POST', headers: mp, user })).passed);
  // The blocked one consumed no upload-rate quota: 4 counted so far, 11 left.
  const { userUploadLimiter } = require('../middleware/rateLimits');
  assert.strictEqual(userUploadLimiter.check('u:uploader').remaining, 15 - 4 - 1);
});
