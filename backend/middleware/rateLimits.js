// Every rate limiter of the API, in four layers (see backend/README.md, "Rate limiting"):
//
//   L1 ipGlobalLimiter   app.js, before body parsing/auth/multer; per IP; skips /health
//   L2 authFailLimiter   inside verifyToken; per IP; counts only tokens Supabase rejected
//   L3 applyUserLimits   inside verifyToken once req.user is set; per user; every
//                        authenticated route, before authorizeRoles and multer
//   L4 endpoint limiters routes (ai, ocr, donation, report, read-state, email check)
//
// Every number can be overridden with an RL_* env var (read once at load).
const { createRateLimiter, createConcurrencyLimiter, waitMessage, envInt, envFloat, envBool, ipKey } =
  require('../utils/rateLimit');

const SECOND = 1000;
const MINUTE = 60 * SECOND;

const userKey = (req) => (req.user?.id ? `u:${req.user.id}` : null);

/** Effective numbers (before RATE_LIMIT_MULTIPLIER / role multipliers). */
const LIMITS = {
  ip10s: envInt('RL_IP_10S', 1000),
  ip60s: envInt('RL_IP_60S', 5000),
  authFail60s: envInt('RL_AUTHFAIL_60S', 30),
  authFail15m: envInt('RL_AUTHFAIL_15M', 100),
  read10s: envInt('RL_READ_10S', 60),
  read60s: envInt('RL_READ_60S', 240),
  write10s: envInt('RL_WRITE_10S', 15),
  write60s: envInt('RL_WRITE_60S', 60),
  upload10s: envInt('RL_UPLOAD_10S', 15),
  upload60s: envInt('RL_UPLOAD_60S', 45),
  uploadConcurrency: envInt('RL_UPLOAD_CONCURRENCY', 3, { allowZero: true }),
  staffMultiplier: envFloat('RL_STAFF_MULTIPLIER', 1.5),
  adminMultiplier: envFloat('RL_ADMIN_MULTIPLIER', 2),
  emailCheck60s: envInt('RL_EMAIL_CHECK_60S', 10),
  ai60s: envInt('RL_AI_60S', 20),
  ocr60s: envInt('RL_OCR_60S', 10),
  donation60s: envInt('RL_DONATION_60S', 20),
  report10m: envInt('RL_REPORT_10M', 10),
  readState60s: envInt('RL_READSTATE_60S', 60),
  maxKeys: envInt('RL_MAX_KEYS', 20000),
};

// ─── L1: global per-IP flood guard ───────────────────────────────────────────
// Deliberately generous: many users can share one public IP (carrier CGNAT,
// a classroom Wi-Fi). Fairness lives in L3. Never limits /health (Render health
// checks, uptime monitors) or CORS preflights.
//
// Only what Express itself routes to the health controller is skipped: GET or
// HEAD, "/health" in any case, at most one trailing slash, and no request body.
// Anything else ("/health//" is a 404, POST /health, a GET carrying a 1 MB
// JSON body that express.json would parse) stays under the per-IP limit, so
// the exemption cannot be used to reach the body parsers or the 404 handler
// without a limit. Health probes never send a body.
const hasRequestBody = (req) => {
  const len = req.headers['content-length'];
  return (len !== undefined && len !== '0') || req.headers['transfer-encoding'] !== undefined;
};
const isHealthProbe = (req) =>
  (req.method === 'GET' || req.method === 'HEAD')
  && /^\/health\/?$/i.test(String(req.path || ''))
  && !hasRequestBody(req);

const ipGlobalLimiter = createRateLimiter({
  name: 'ip-global',
  windows: [
    { windowMs: 10 * SECOND, max: LIMITS.ip10s },
    { windowMs: MINUTE, max: LIMITS.ip60s },
  ],
  key: ipKey,
  skip: (req) => req.method === 'OPTIONS' || isHealthProbe(req),
  headers: 'block', // a 5000/min IP bucket in every response would only be noise
  maxKeys: LIMITS.maxKeys * 2,
  message: waitMessage('Too many requests from your network.'),
});

// RATE_LIMIT_DEBUG_IP=1: log req.ip and the proxy hop count for the first 20
// requests, to confirm TRUST_PROXY is right behind Render (never the XFF values).
const debugIpEnabled = envBool('RATE_LIMIT_DEBUG_IP', false);
let debugIpLeft = 20;
const debugIpLogger = (req, res, next) => {
  if (debugIpEnabled && debugIpLeft > 0) {
    debugIpLeft -= 1;
    const xff = String(req.headers['x-forwarded-for'] || '');
    const hops = xff ? xff.split(',').filter((s) => s.trim()).length : 0;
    console.log(`[rate-limit] debug-ip ip=${req.ip} ips=${(req.ips || []).length} xff_entries=${hops}`);
  }
  next();
};

// ─── L2: failed-token limiter (used by verifyToken, not as middleware) ───────
// Counts only tokens Supabase Auth rejected; checked before each Supabase call.
const authFailLimiter = createRateLimiter({
  name: 'auth-fail',
  windows: [
    { windowMs: MINUTE, max: LIMITS.authFail60s },
    { windowMs: 15 * MINUTE, max: LIMITS.authFail15m },
  ],
  key: ipKey,
  maxKeys: LIMITS.maxKeys,
  message: waitMessage('Too many sign-in attempts from your network.'),
});

// ─── L3: per-user limits ─────────────────────────────────────────────────────

const roleMultiplier = (req) => {
  const role = req.user?.role;
  if (role === 'admin') return LIMITS.adminMultiplier;
  if (role === 'vet' || role === 'ngo') return LIMITS.staffMultiplier;
  return 1;
};

const userReadLimiter = createRateLimiter({
  name: 'user-read',
  windows: [
    { windowMs: 10 * SECOND, max: LIMITS.read10s },
    { windowMs: MINUTE, max: LIMITS.read60s },
  ],
  key: userKey,
  multiplier: roleMultiplier,
  maxKeys: LIMITS.maxKeys,
});

const userWriteLimiter = createRateLimiter({
  name: 'user-write',
  windows: [
    { windowMs: 10 * SECOND, max: LIMITS.write10s },
    { windowMs: MINUTE, max: LIMITS.write60s },
  ],
  key: userKey,
  multiplier: roleMultiplier,
  maxKeys: LIMITS.maxKeys,
});

// Uploads: no role multiplier (memory and Storage cost the same for everyone).
const userUploadLimiter = createRateLimiter({
  name: 'user-upload',
  windows: [
    { windowMs: 10 * SECOND, max: LIMITS.upload10s },
    { windowMs: MINUTE, max: LIMITS.upload60s },
  ],
  key: userKey,
  maxKeys: LIMITS.maxKeys,
  message: waitMessage('Too many uploads in a short time.'),
});

// Bounds multer's in-memory buffers per user to RL_UPLOAD_CONCURRENCY uploads.
const uploadConcurrency = createConcurrencyLimiter({
  name: 'user-upload-inflight',
  max: LIMITS.uploadConcurrency,
  key: userKey,
  retryAfter: 5,
  message: 'Another upload is still in progress. Please wait for it to finish.',
});

/** read (GET/HEAD), upload (multipart write) or write (any other method). */
const classifyRequest = (req) => {
  const m = req.method;
  if (m === 'GET' || m === 'HEAD') return 'read';
  const type = String(req.headers['content-type'] || '').toLowerCase();
  if (type.startsWith('multipart/')) return 'upload';
  return 'write';
};

// Background syncs that already have their own endpoint limiter. Matches
// exactly what Express routes to that handler (case-insensitive, at most one
// trailing slash), so the exemption never applies to a request that would
// miss readStateLimiter (e.g. ".../read-state//" is a 404, not the route).
const READ_STATE_RE = /^\/api\/notifications\/read-state\/?$/i;
const isClassExempt = (req) =>
  req.method === 'PUT' && READ_STATE_RE.test(String(req.originalUrl || req.url || '').split('?')[0]);

/**
 * Per-user fairness limits. verifyToken ends both success paths (cache hit and
 * fresh verify) with this, so it covers every authenticated route and runs
 * before authorizeRoles, multer and the endpoint limiters.
 */
const applyUserLimits = (req, res, next) => {
  if (req._rlUserApplied) return next();
  req._rlUserApplied = true;
  if (!req.user?.id || isClassExempt(req)) return next();
  const cls = classifyRequest(req);
  if (cls === 'read') return userReadLimiter(req, res, next);
  if (cls === 'write') return userWriteLimiter(req, res, next);
  // Upload: the concurrency cap first (it counts nothing when it blocks), then the rate.
  return uploadConcurrency(req, res, () => userUploadLimiter(req, res, next));
};

// ─── L4: endpoint-specific limiters ──────────────────────────────────────────

// Unauthenticated (signup screen), so per IP: makes bulk email enumeration impractical.
const emailCheckLimiter = createRateLimiter({
  name: 'email-check',
  windows: [{ windowMs: MINUTE, max: LIMITS.emailCheck60s }],
  key: ipKey,
  maxKeys: LIMITS.maxKeys,
});

// Model inference on the Flask service is CPU-heavy; per signed-in user.
const aiLimiter = createRateLimiter({
  name: 'ai',
  windows: [{ windowMs: MINUTE, max: LIMITS.ai60s }],
  maxKeys: LIMITS.maxKeys,
  message: 'Too many AI scans in a short time. Please wait a minute and try again.',
});

// OCR of multi-page PDFs can take a minute of CPU each.
const ocrLimiter = createRateLimiter({
  name: 'ocr',
  windows: [{ windowMs: MINUTE, max: LIMITS.ocr60s }],
  maxKeys: LIMITS.maxKeys,
  message: 'Too many documents processed in a short time. Please wait a minute and try again.',
});

// Payment attempts (also limits card-testing against the gateway).
const donationLimiter = createRateLimiter({
  name: 'donation',
  windows: [{ windowMs: MINUTE, max: LIMITS.donation60s }],
  maxKeys: LIMITS.maxKeys,
  message: 'Too many payment attempts. Please wait a minute and try again.',
});

// Street reports upload a photo and alert NGOs; stops spam and accidental double-submits.
const reportLimiter = createRateLimiter({
  name: 'report',
  windows: [{ windowMs: 10 * MINUTE, max: LIMITS.report10m }],
  maxKeys: LIMITS.maxKeys,
  message: 'Too many reports in a short time. Please wait a few minutes and try again.',
});

// Inbox read-state pushes: the app debounces them (~1.5 s), so this only stops a runaway client.
const readStateLimiter = createRateLimiter({
  name: 'read-state',
  windows: [{ windowMs: MINUTE, max: LIMITS.readState60s }],
  maxKeys: LIMITS.maxKeys,
  message: 'Too many updates in a short time. Please wait a minute.',
});

module.exports = {
  LIMITS,
  // L1
  ipGlobalLimiter,
  debugIpLogger,
  debugIpEnabled,
  // L2
  authFailLimiter,
  // L3
  applyUserLimits,
  classifyRequest,
  isClassExempt,
  isHealthProbe,
  roleMultiplier,
  userReadLimiter,
  userWriteLimiter,
  userUploadLimiter,
  uploadConcurrency,
  // L4
  emailCheckLimiter,
  aiLimiter,
  ocrLimiter,
  donationLimiter,
  reportLimiter,
  readStateLimiter,
};
