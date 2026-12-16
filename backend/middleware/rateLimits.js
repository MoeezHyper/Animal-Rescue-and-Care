const { createRateLimiter } = require('../utils/rateLimit');

const MINUTE = 60 * 1000;

// Unauthenticated (signup screen), so per IP: makes bulk email enumeration impractical.
const emailCheckLimiter = createRateLimiter({
  windowMs: MINUTE,
  max: 10,
  key: (req) => `ip:${req.ip || 'unknown'}`,
});

// Model inference on the Flask service is CPU-heavy; per signed-in user.
const aiLimiter = createRateLimiter({
  windowMs: MINUTE,
  max: 20,
  message: 'Too many AI scans in a short time. Please wait a minute and try again.',
});

// OCR of multi-page PDFs can take a minute of CPU each.
const ocrLimiter = createRateLimiter({
  windowMs: MINUTE,
  max: 10,
  message: 'Too many documents processed in a short time. Please wait a minute and try again.',
});

// Payment attempts (also limits card-testing against the gateway).
const donationLimiter = createRateLimiter({
  windowMs: MINUTE,
  max: 20,
  message: 'Too many payment attempts. Please wait a minute and try again.',
});

// Street reports upload a photo and alert NGOs; stops spam and accidental double-submits.
const reportLimiter = createRateLimiter({
  windowMs: 10 * MINUTE,
  max: 10,
  message: 'Too many reports in a short time. Please wait a few minutes and try again.',
});

// Inbox read-state pushes: the app debounces them (~1.5 s), so this only stops a runaway client.
const readStateLimiter = createRateLimiter({
  windowMs: MINUTE,
  max: 60,
  message: 'Too many updates in a short time. Please wait a minute.',
});

module.exports = { emailCheckLimiter, aiLimiter, ocrLimiter, donationLimiter, reportLimiter, readStateLimiter };
