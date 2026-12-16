// utils/freshThrottle.js: the per-user limit on fresh=1 (notifications feed).
const test = require('node:test');
const assert = require('node:assert/strict');
const { createFreshThrottle } = require('../utils/freshThrottle');

test('freshThrottle: once per interval per id; a refused call does not extend the window', () => {
  const t = createFreshThrottle({ intervalMs: 5000 });
  assert.equal(t.allow('u1', 1000), true);
  assert.equal(t.allow('u1', 1001), false);
  assert.equal(t.allow('u1', 5999), false, 'refused just inside the window');
  assert.equal(t.allow('u2', 1500), true, 'other ids are independent');
  assert.equal(t.allow('u1', 6000), true, 'window measured from the last allowed call');
  assert.equal(t.allow('u1', 9000), false);
  assert.equal(t.allow('u1', 11000), true);
  // Numbers and strings are the same id.
  assert.equal(t.allow(7, 0), true);
  assert.equal(t.allow('7', 10), false);
});

test('freshThrottle: a clock that went backwards does not block; clear() forgets', () => {
  const t = createFreshThrottle({ intervalMs: 5000 });
  assert.equal(t.allow('u1', 10_000), true);
  assert.equal(t.allow('u1', 9_000), true);
  assert.equal(t.allow('u1', 9_001), false);
  t.clear();
  assert.equal(t.allow('u1', 9_002), true);
});

test('freshThrottle: memory is bounded (expired entries dropped, at most maxEntries kept)', () => {
  const t = createFreshThrottle({ intervalMs: 5000, maxEntries: 3 });
  for (let i = 0; i < 10; i += 1) t.allow(`u${i}`, 100 + i);
  assert.equal(t.size(), 3, 'capped');
  // The newest three are the ones kept.
  assert.equal(t.allow('u9', 200), false);
  assert.equal(t.allow('u0', 200), true, 'evicted id is allowed again');
  // Long after: older entries expire as new ones arrive.
  assert.equal(t.allow('late', 100_000), true);
  assert.equal(t.size(), 1);
});
