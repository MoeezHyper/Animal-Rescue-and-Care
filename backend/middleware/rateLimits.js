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

module.exports = { emailCheckLimiter, aiLimiter, ocrLimiter, donationLimiter };
