// Fixed-window, in-memory rate limiter (no extra dependency). Fine for a
// single server process; a multi-instance deployment would need a shared store.

/**
 * @param {object} opts
 * @param {number} opts.windowMs  window length
 * @param {number} opts.max       requests allowed per key per window
 * @param {string} [opts.message] 429 message
 * @param {(req) => string} [opts.key] defaults to the signed-in user, else the IP
 */
const createRateLimiter = ({
  windowMs,
  max,
  message = 'Too many requests. Please try again shortly.',
  key = (req) => (req.user?.id ? `u:${req.user.id}` : `ip:${req.ip || 'unknown'}`),
}) => {
  const hits = new Map(); // key → { start, count }

  const prune = (now) => {
    for (const [k, v] of hits) {
      if (now - v.start > windowMs) hits.delete(k);
    }
  };

  return (req, res, next) => {
    const now = Date.now();
    const k = key(req);
    const entry = hits.get(k);
    if (!entry || now - entry.start > windowMs) {
      hits.set(k, { start: now, count: 1 });
      if (hits.size > 10000) prune(now);
      return next();
    }
    entry.count += 1;
    if (entry.count > max) {
      const retryAfter = Math.max(1, Math.ceil((entry.start + windowMs - now) / 1000));
      res.set('Retry-After', String(retryAfter));
      return res.status(429).json({ success: false, message });
    }
    return next();
  };
};

module.exports = { createRateLimiter };
