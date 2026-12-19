const http = require('http');
const express = require('express');
const cors = require('cors');
const helmet = require('helmet');
const compression = require('compression');
const morgan = require('morgan');
const multer = require('multer');

const authRoutes = require('./routes/auth');
const petRoutes = require('./routes/pets');
const reportRoutes = require('./routes/reports');
const appointmentRoutes = require('./routes/appointments');
const vetRoutes = require('./routes/vets');
const vaccinationRoutes = require('./routes/vaccinations');
const adoptionRoutes = require('./routes/adoptions');
const donationRoutes = require('./routes/donations');
const nutritionRoutes = require('./routes/nutrition');
const ocrRoutes = require('./routes/ocr');
const aiRoutes = require('./routes/ai');
const adminRoutes = require('./routes/admin');
const notificationRoutes = require('./routes/notifications');
const { health } = require('./controllers/healthController');
const { describeError, logError } = require('./utils/http');
const { MAX_FILE_MB } = require('./middleware/upload');
const { ipGlobalLimiter, debugIpLogger, debugIpEnabled } = require('./middleware/rateLimits');

const app = express();

// Behind a reverse proxy (ngrok, Render, Nginx…) set TRUST_PROXY=1 so req.ip -
// used by the rate limiters - is the client's address, not the proxy's.
if (process.env.TRUST_PROXY) {
  const v = process.env.TRUST_PROXY;
  app.set('trust proxy', /^\d+$/.test(v) ? Number(v) : v === 'true' ? true : v);
  // "true" trusts every X-Forwarded-For entry, so req.ip becomes the left-most
  // one, which the client writes itself: every per-IP limit (flood guard,
  // failed sign-in, email check) could then be dodged with a forged header.
  if (v === 'true') {
    console.warn('[rate-limit] TRUST_PROXY=true lets clients choose their own IP via X-Forwarded-For; use a hop count such as TRUST_PROXY=1.');
  }
} else if (process.env.RENDER) {
  // On Render without TRUST_PROXY, req.ip is Render's proxy, so every user
  // would share one per-IP bucket.
  console.warn('[rate-limit] Running on Render without TRUST_PROXY: all clients share one IP for the per-IP limits. Set TRUST_PROXY=1.');
}

// ─── Security ────────────────────────────────────────────────────────────────
// CORS_ORIGINS: comma-separated list of allowed web origins. Unset or "*" keeps
// the permissive default (the mobile app sends no Origin; Expo web/dev does).
const corsOrigins = String(process.env.CORS_ORIGINS || '*')
  .split(',')
  .map((s) => s.trim().replace(/\/+$/, ''))
  .filter(Boolean);
app.use(helmet());
app.use(cors({
  origin: corsOrigins.length === 0 || corsOrigins.includes('*') ? '*' : corsOrigins,
  methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'],
  // X-Timezone / X-Region-Country / X-Currency / X-Currency-Rate: the app's Region (utils/region.js).
  allowedHeaders: ['Content-Type', 'Authorization', 'X-Timezone', 'X-Region-Country', 'X-Currency', 'X-Currency-Rate'],
  // Lets Expo web read the rate-limit headers (native apps can anyway).
  exposedHeaders: ['Retry-After', 'RateLimit', 'RateLimit-Limit', 'RateLimit-Remaining', 'RateLimit-Reset', 'RateLimit-Policy'],
}));

// ─── Response compression ───────────────────────────────────────────────────
// JSON lists (reports, listings, campaigns, AI history) shrink 70–90 % with
// gzip; tiny bodies (< 1 KB) are sent as-is.
app.use(compression({ threshold: 1024 }));

// ─── Logging ─────────────────────────────────────────────────────────────────
// Before the body parsers so rejected (malformed / oversized) bodies are logged too.
if (process.env.NODE_ENV !== 'test') {
  app.use(morgan(process.env.NODE_ENV === 'production' ? 'combined' : 'dev'));
}

// ─── Global per-IP flood guard (L1) ─────────────────────────────────────────
// Before the body parsers, routers, verifyToken and multer, so a flood is
// rejected before any parsing or Supabase call. /health is never limited.
// Per-user limits live in verifyToken (middleware/rateLimits.js).
if (debugIpEnabled) app.use(debugIpLogger);
app.use(ipGlobalLimiter);

// ─── Body parsers ────────────────────────────────────────────────────────────
// Files go through multer (multipart); JSON bodies are small form data.
app.use(express.json({ limit: '1mb' }));
app.use(express.urlencoded({ extended: true, limit: '1mb' }));

// ─── HTTP caching ────────────────────────────────────────────────────────────
// API data is per-user and changes often, so clients and proxies must not reuse
// it without asking. GETs carry Express's (default, weak) ETag: with
// `private, no-cache` a client revalidates with If-None-Match and gets a cheap
// 304 when nothing changed. Writes are never stored.
app.set('etag', 'weak');
app.use((req, res, next) => {
  const isRead = req.method === 'GET' || req.method === 'HEAD';
  res.set('Cache-Control', isRead && req.path !== '/health' ? 'private, no-cache' : 'no-store');
  res.vary('Authorization');
  next();
});

// ─── Health check ────────────────────────────────────────────────────────────
app.get('/health', health);

// ─── Routes ──────────────────────────────────────────────────────────────────
app.use('/api/auth', authRoutes);
app.use('/api/pets', petRoutes);
app.use('/api/reports', reportRoutes);
app.use('/api/appointments', appointmentRoutes);
app.use('/api/vets', vetRoutes);
app.use('/api/vaccinations', vaccinationRoutes);
app.use('/api/adoptions', adoptionRoutes);
app.use('/api/donations', donationRoutes);
app.use('/api/nutrition', nutritionRoutes);
app.use('/api/ocr', ocrRoutes);
app.use('/api/ai', aiRoutes);
app.use('/api/admin', adminRoutes);
app.use('/api/notifications', notificationRoutes);

// ─── 404 ─────────────────────────────────────────────────────────────────────
app.use((req, res) => res.status(404).json({ success: false, message: 'Route not found' }));

// ─── Error handler ───────────────────────────────────────────────────────────
const MULTER_MESSAGES = {
  LIMIT_FILE_SIZE: [413, `File is too large. The maximum size is ${MAX_FILE_MB} MB.`],
  LIMIT_FILE_COUNT: [400, 'Too many files attached.'],
  LIMIT_PART_COUNT: [400, 'Too many form fields.'],
  LIMIT_FIELD_COUNT: [400, 'Too many form fields.'],
  LIMIT_FIELD_KEY: [400, 'A form field name is too long.'],
  LIMIT_FIELD_VALUE: [400, 'A form field value is too long.'],
};

const MULTIPART_ERROR_RE =
  /^(Unexpected end of (form|file)|Malformed (part header|urlencoded form)|Multipart: Boundary not found|Request (aborted|closed))/i;

// eslint-disable-next-line no-unused-vars
app.use((err, req, res, next) => {
  let status;
  let message;

  if (err instanceof multer.MulterError) {
    if (err.code === 'LIMIT_UNEXPECTED_FILE') {
      [status, message] = [400, err.field ? `Unexpected file field "${err.field}" (or too many files).` : 'Unexpected file field.'];
    } else {
      [status, message] = MULTER_MESSAGES[err.code] || [400, err.message];
    }
  } else if (err.type === 'entity.parse.failed') {
    [status, message] = [400, 'Malformed JSON in request body.'];
  } else if (err.type === 'entity.too.large') {
    [status, message] = [413, 'Request body is too large.'];
  } else if (MULTIPART_ERROR_RE.test(err.message || '')) {
    // Raw busboy errors: truncated/garbled upload or the client went away.
    [status, message] = [400, 'Malformed or interrupted file upload. Please try again.'];
  } else {
    const d = describeError(err);
    const errStatus = Number(err.status || err.statusCode);
    if (d.clientError) {
      [status, message] = [d.status, d.message];
    } else if (errStatus >= 400 && errStatus < 500) {
      // e.g. the router's "Failed to decode param" (400) - not marked safe to expose.
      [status, message] = [errStatus, `${http.STATUS_CODES[errStatus] || 'Bad request'}.`];
    } else {
      logError(`${req.method} ${req.originalUrl}`, err);
      [status, message] = [d.status, d.message];
    }
  }

  if (res.headersSent) return next(err);
  res.status(status).json({ success: false, message });
});

module.exports = app;
