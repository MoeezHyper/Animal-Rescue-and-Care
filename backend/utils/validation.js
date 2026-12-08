// Small input helpers shared by the controllers.

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/** True for a UUID string (any version). Use before querying a uuid column. */
const isUuid = (v) => typeof v === 'string' && UUID_RE.test(v);

/** True for a real calendar date in YYYY-MM-DD form (rejects 2026-02-30). */
const isValidDate = (value) => {
  if (typeof value !== 'string' || !DATE_RE.test(value)) return false;
  const d = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === value;
};

/**
 * Trim a free-text value and cap its length. Blank input — and the literal
 * "null"/"undefined" strings FormData sends for missing values — become null.
 */
const cleanText = (value, max = 255) => {
  if (value === undefined || value === null) return null;
  const text = String(value).trim();
  if (!text || text === 'null' || text === 'undefined') return null;
  return text.slice(0, max);
};

/**
 * Parse an integer query param and clamp it to [min, max].
 * Missing or non-numeric input gives `fallback`.
 */
const clampInt = (value, { min, max, fallback }) => {
  const n = parseInt(value, 10);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(Math.max(n, min), max);
};

/**
 * Express param middleware: answer 404 for a malformed id instead of letting
 * Postgres reject it (22P02).  router.param('id', uuidParam('Pet not found'))
 */
const uuidParam = (message = 'Not found') => (req, res, next, value) => {
  if (isUuid(value)) return next();
  return res.status(404).json({ success: false, message });
};

module.exports = { UUID_RE, isUuid, isValidDate, cleanText, clampInt, uuidParam };
