// Regression tests for problems found when reviewing the rate limiting:
// GCRA precision at long uptimes, IPv6 /64 keys, the /health skip and the
// read-state exemption matching exactly what Express routes, and the shared
// /health?detail=1 checks.
const test = require('node:test');
const assert = require('node:assert');

const { createRateLimiter, ipKeyFor } = require('../utils/rateLimit');
const { isHealthProbe, isClassExempt } = require('../middleware/rateLimits');

const limiterAt = (startMs, windows) => {
  let t = startMs;
  const now = () => t;
  now.advance = (ms) => { t += ms; };
  const l = createRateLimiter({
    windows, now, register: false, settings: { multiplier: 1, disabled: false, log: false },
  });
  return { l, now };
};

test('GCRA: exactly L per window even after weeks of uptime (large performance.now values)', () => {
  // A 1e-6 ms epsilon used to turn "7 per 10 s" into 6 once performance.now()
  // passed ~2.4e9 ms (28 days): L additions of T = W/L lose more than that.
  const starts = [1e3, 2.41e9, 3.85e9, 5e9, 8.6e9];
  for (const start of starts) {
    for (const L of [3, 7, 13, 15, 22, 45, 60, 240, 1000]) {
      for (const W of [10000, 60000, 600000]) {
        const { l, now } = limiterAt(start + 0.123456789 * L, [{ windowMs: W, max: L }]);
        let ok = 0;
        for (let i = 0; i < L + 2; i++) if (l.consume('k').allowed) ok += 1;
        assert.strictEqual(ok, L, `L=${L} W=${W} start=${start}`);
        // Exactly one more after one emission interval.
        now.advance(W / L);
        assert.strictEqual(l.consume('k').allowed, true, `refill L=${L} W=${W} start=${start}`);
        assert.strictEqual(l.consume('k').allowed, false, `no extra L=${L} W=${W} start=${start}`);
      }
    }
  }
});

test('GCRA: RateLimit-Remaining agrees with what is actually allowed at large clock values', () => {
  const { l } = limiterAt(4.2e9 + 0.37, [{ windowMs: 10000, max: 15 }, { windowMs: 60000, max: 45 }]);
  for (let i = 14; i >= 0; i--) {
    const info = l.consume('k');
    assert.strictEqual(info.allowed, true);
    assert.strictEqual(info.remaining, i);
  }
  assert.strictEqual(l.consume('k').allowed, false);
});

test('IP keys: IPv4-mapped IPv6 is the IPv4 key; IPv6 is keyed by its /64', () => {
  assert.strictEqual(ipKeyFor('1.2.3.4'), 'ip:1.2.3.4');
  assert.strictEqual(ipKeyFor('::ffff:1.2.3.4'), 'ip:1.2.3.4');
  assert.strictEqual(ipKeyFor('::FFFF:10.0.0.1'), 'ip:10.0.0.1');
  assert.strictEqual(ipKeyFor(''), 'ip:unknown');
  assert.strictEqual(ipKeyFor(undefined), 'ip:unknown');
  // Rotating the interface id inside one /64 does not give a new bucket.
  const a = ipKeyFor('2400:adc1:1a2:3b4c:1111:2222:3333:4444');
  const b = ipKeyFor('2400:adc1:1a2:3b4c:dead:beef:0:1');
  const c = ipKeyFor('2400:ADC1:01A2:3B4C::9');
  assert.strictEqual(a, 'ip:2400:adc1:1a2:3b4c::/64');
  assert.strictEqual(b, a);
  assert.strictEqual(c, a);
  // A different /64 is a different client.
  assert.notStrictEqual(ipKeyFor('2400:adc1:1a2:3b4d::1'), a);
  // Compressed forms, loopback, zone ids and embedded IPv4.
  assert.strictEqual(ipKeyFor('::1'), 'ip:0:0:0:0::/64');
  assert.strictEqual(ipKeyFor('fe80::1%eth0'), 'ip:fe80:0:0:0::/64');
  assert.strictEqual(ipKeyFor('2001:db8::'), 'ip:2001:db8:0:0::/64');
  assert.strictEqual(ipKeyFor('64:ff9b::1.2.3.4'), 'ip:64:ff9b:0:0::/64');
  // Garbage is kept as-is (still one key per distinct string).
  assert.strictEqual(ipKeyFor('zz::yy::1'), 'ip:zz::yy::1');
});

test('per-IP limiter: one IPv6 /64 shares one bucket', () => {
  const l = createRateLimiter({
    windows: [{ windowMs: 10000, max: 2 }], register: false,
    key: (req) => ipKeyFor(req.ip), settings: { multiplier: 1, disabled: false, log: false },
  });
  const res = () => ({ set() {}, status() { return this; }, json() { return this; }, locals: {}, headersSent: false });
  const pass = (ip) => { let p = false; l({ method: 'GET', path: '/x', headers: {}, ip }, res(), () => { p = true; }); return p; };
  assert.ok(pass('2400:1:2:3::a'));
  assert.ok(pass('2400:1:2:3::b'));
  assert.strictEqual(pass('2400:1:2:3::c'), false);
  assert.ok(pass('2400:1:2:4::a'));
});

test('L1 /health skip matches only real health probes', () => {
  const req = (method, path, headers = {}) => ({ method, path, headers });
  assert.ok(isHealthProbe(req('GET', '/health')));
  assert.ok(isHealthProbe(req('GET', '/health/')));
  assert.ok(isHealthProbe(req('GET', '/HEALTH')));
  assert.ok(isHealthProbe(req('HEAD', '/health')));
  assert.ok(isHealthProbe(req('GET', '/health', { 'content-length': '0' })));
  // Not routed to the health controller, or carrying a body for express.json.
  assert.strictEqual(isHealthProbe(req('GET', '/health//')), false);
  assert.strictEqual(isHealthProbe(req('GET', '//health')), false);
  assert.strictEqual(isHealthProbe(req('GET', '/healthz')), false);
  assert.strictEqual(isHealthProbe(req('POST', '/health')), false);
  assert.strictEqual(isHealthProbe(req('PUT', '/health')), false);
  assert.strictEqual(isHealthProbe(req('GET', '/health', { 'content-length': '1048576' })), false);
  assert.strictEqual(isHealthProbe(req('GET', '/health', { 'transfer-encoding': 'chunked' })), false);
});

test('L3 read-state exemption matches only what Express routes to readStateLimiter', () => {
  const req = (method, originalUrl) => ({ method, originalUrl, url: originalUrl, headers: {} });
  assert.ok(isClassExempt(req('PUT', '/api/notifications/read-state')));
  assert.ok(isClassExempt(req('PUT', '/api/notifications/read-state/')));
  assert.ok(isClassExempt(req('PUT', '/API/Notifications/READ-STATE?x=1')));
  assert.strictEqual(isClassExempt(req('PUT', '/api/notifications/read-state//')), false);
  assert.strictEqual(isClassExempt(req('PUT', '/api/notifications/read-state/x')), false);
  assert.strictEqual(isClassExempt(req('POST', '/api/notifications/read-state')), false);
  assert.strictEqual(isClassExempt(req('GET', '/api/notifications/read-state')), false);
});
