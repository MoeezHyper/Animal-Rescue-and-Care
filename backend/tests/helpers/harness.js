// Test harness: the real Express app with a fake Supabase client and a stub
// Flask AI service on localhost. Nothing touches a real database or model.
//
//   const h = await startHarness();   // in before()
//   await h.post('/api/ai/breed/dog', form, user);
//   h.flask.calls                      // requests the stub Flask received
//   await h.close();                   // in after()
const http = require('http');
const path = require('path');
const { createFake } = require('./fakeSupabase');

const BACKEND = path.resolve(__dirname, '..', '..');

/** Stub Flask: answers each path from `routes` ({ status, body }) and records calls. */
const startFlaskStub = () =>
  new Promise((resolve) => {
    const calls = [];
    const routes = {};
    const server = http.createServer((req, res) => {
      const chunks = [];
      req.on('data', (c) => chunks.push(c));
      req.on('end', () => {
        calls.push({ path: req.url, bytes: Buffer.concat(chunks).length });
        const route = routes[req.url] || { status: 500, body: { error: 'inference_failed', message: 'no stub', code: 'INFERENCE_FAILED' } };
        res.writeHead(route.status, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(route.body));
      });
    });
    server.listen(0, '127.0.0.1', () => resolve({ server, calls, routes, port: server.address().port }));
  });

const startHarness = async () => {
  const flask = await startFlaskStub();

  process.env.NODE_ENV = 'test';
  process.env.SUPABASE_URL = 'https://fake.supabase.co';
  process.env.SUPABASE_SERVICE_KEY = 'test-key';
  process.env.FLASK_AI_URL = `http://127.0.0.1:${flask.port}`;
  // The fake tokens are "tok-<id>", not JWTs; the rate-limit tests turn this back on.
  process.env.AUTH_JWT_PRECHECK ??= '0';
  // Functional tests must never depend on the rate limits (the rate-limit
  // tests set explicit small limits instead).
  process.env.RATE_LIMIT_MULTIPLIER ??= '10';

  // Swap the Supabase client before any controller loads it.
  const fake = createFake();
  const supaPath = require.resolve(path.join(BACKEND, 'config', 'supabase.js'));
  require.cache[supaPath] = { id: supaPath, filename: supaPath, loaded: true, exports: fake.client };

  const app = require(path.join(BACKEND, 'app.js'));
  const server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const base = `http://127.0.0.1:${server.address().port}`;

  // A user may carry its own `token` (e.g. jwtFor(user)); default "tok-<id>".
  const auth = (user) => ({ Authorization: `Bearer ${user.token || `tok-${user.id}`}` });

  /** POST multipart/JSON as `user` (a users row), plus optional extra headers. Returns { status, body }. */
  const post = async (url, body, user, extra = {}) => {
    const headers = { ...auth(user), ...extra };
    const init = { method: 'POST', headers };
    if (body instanceof FormData) init.body = body;
    else if (body !== undefined) {
      init.body = JSON.stringify(body);
      headers['Content-Type'] = 'application/json';
    }
    const res = await fetch(base + url, init);
    return { status: res.status, body: await res.json().catch(() => null) };
  };

  /** GET as `user` (a users row; omit for no token), plus optional extra headers. Returns { status, body }. */
  const get = async (url, user, extra = {}) => {
    const headers = { ...(user ? auth(user) : {}), ...extra };
    const res = await fetch(base + url, { headers });
    return { status: res.status, body: await res.json().catch(() => null) };
  };

  /** Any method with an optional JSON body as `user` (omit for no token), plus optional extra headers. Returns { status, body }. */
  const send = async (method, url, body, user, extra = {}) => {
    const headers = { ...(user ? auth(user) : {}), ...extra };
    const init = { method, headers };
    if (body !== undefined) {
      init.body = JSON.stringify(body);
      headers['Content-Type'] = 'application/json';
    }
    const res = await fetch(base + url, init);
    return { status: res.status, body: await res.json().catch(() => null) };
  };
  const patch = (url, body, user, extra) => send('PATCH', url, body, user, extra);
  const put = (url, body, user, extra) => send('PUT', url, body, user, extra);

  const close = async () => {
    await new Promise((r) => server.close(r));
    await new Promise((r) => flask.server.close(r));
  };

  return { fake, flask, post, get, patch, put, send, base, close };
};

/** FormData with one file part plus text fields. */
const form = (field, { bytes = Buffer.from('fake-bytes'), type = 'image/jpeg', name = 'upload.jpg' } = {}, fields = {}) => {
  const fd = new FormData();
  fd.append(field, new Blob([bytes], { type }), name);
  for (const [k, v] of Object.entries(fields)) {
    if (v !== undefined) fd.append(k, typeof v === 'string' ? v : JSON.stringify(v));
  }
  return fd;
};

/**
 * A JWT-shaped token for `user` that the fake Supabase accepts (signature
 * "valid"). `sig` other than "valid" makes a forged token; `exp` in seconds.
 */
const jwtFor = (user, { exp = Math.floor(Date.now() / 1000) + 3600, sig = 'valid', sub = user?.id, extra = {} } = {}) => {
  const enc = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
  return `${enc({ alg: 'HS256', typ: 'JWT' })}.${enc({ sub, exp, role: 'authenticated', ...extra })}.${sig}`;
};

module.exports = { startHarness, form, jwtFor };
