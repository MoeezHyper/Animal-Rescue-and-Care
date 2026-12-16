// HTTP 429 ("slow down") handling shared by the API layer, the query cache,
// the inbox, the scan queue and the screens. No React Native imports
// (host-testable).
//
// The backend answers a rate-limited request with
//   429 { success: false, code: 'RATE_LIMITED', message, retryAfter }  +  Retry-After: <s>
// (older endpoint limiters send only { success: false, message } + Retry-After).
//
// Rules the app follows:
//   - a user action that gets a 429 shows the server's friendly message (or
//     RATE_LIMIT_MESSAGE) and is never retried automatically;
//   - background work (inbox polling, read-state sync, reminder resync, the
//     scan queue, the role retry) waits out Retry-After, never toasts a 429 and
//     never retries in a tight loop;
//   - background requests made while a cooldown from an earlier 429 is still
//     running are answered locally (no network call) with a synthetic 429.

export const RETRY_AFTER_DEFAULT_MS = 10_000;
export const RETRY_AFTER_MIN_MS = 1000;
export const RETRY_AFTER_MAX_MS = 15 * 60_000;
// A stale-data toast for a rate-limited pull-to-refresh at most this often.
export const RATE_LIMIT_TOAST_GAP_MS = 30_000;

const clamp = (ms) => Math.min(RETRY_AFTER_MAX_MS, Math.max(RETRY_AFTER_MIN_MS, Math.round(ms)));

/**
 * Retry-After header value → milliseconds, or null when missing / unreadable.
 * Accepts delta-seconds ("30") and an HTTP-date ("Wed, 21 Oct 2026 07:28:00 GMT").
 * Not clamped (see retryAfterMsFrom).
 */
export const parseRetryAfter = (value, now = Date.now()) => {
  if (value == null) return null;
  const raw = String(Array.isArray(value) ? value[0] : value).trim();
  if (!raw) return null;
  if (/^\d+(\.\d+)?$/.test(raw)) return Number(raw) * 1000;
  // Only an HTTP-date (a month / weekday name and an hh:mm:ss time), never a
  // bare number-ish string: Date.parse is lenient and would turn junk such as
  // "Retry 5" into a date in 2001 (= "retry now").
  if (!/[a-z]/i.test(raw) || !/\d{1,2}:\d{2}:\d{2}/.test(raw)) return null;
  const at = Date.parse(raw);
  if (Number.isNaN(at)) return null;
  return Math.max(0, at - now);
};

/** Reads a header from axios headers (object / AxiosHeaders) or fetch Headers. */
export const headerValue = (headers, name) => {
  if (!headers) return null;
  try {
    if (typeof headers.get === 'function') {
      const v = headers.get(name);
      if (v != null) return v;
    }
  } catch (_e) {
    // not a Headers-like object
  }
  const lower = name.toLowerCase();
  if (headers[lower] != null) return headers[lower];
  const key = Object.keys(headers).find((k) => k.toLowerCase() === lower);
  return key ? headers[key] : null;
};

/**
 * How long to wait after a 429: the Retry-After header, else the body's
 * `retryAfter` (seconds), else RETRY_AFTER_DEFAULT_MS; clamped to 1 s .. 15 min.
 */
export const retryAfterMsFrom = ({ header, body, now = Date.now() } = {}) => {
  let ms = parseRetryAfter(header, now);
  if (ms == null && body && typeof body === 'object') {
    const s = Number(body.retryAfter);
    if (body.retryAfter != null && body.retryAfter !== '' && Number.isFinite(s) && s >= 0) ms = s * 1000;
  }
  return clamp(ms == null ? RETRY_AFTER_DEFAULT_MS : ms);
};

const waitPhrase = (ms) => {
  if (!Number.isFinite(ms) || ms <= 0) return 'a few seconds';
  const s = Math.max(1, Math.ceil(ms / 1000));
  if (s <= 90) return `${s} ${s === 1 ? 'second' : 'seconds'}`;
  const m = Math.ceil(s / 60);
  return `about ${m} ${m === 1 ? 'minute' : 'minutes'}`;
};

/** Friendly text for a 429 without a server message. */
export const rateLimitMessage = (retryAfterMs) =>
  `You're doing that a bit too quickly. Please wait ${waitPhrase(retryAfterMs)} and try again.`;

/** Any error shape the app throws (axios-wrapped, aiUpload, synthetic). */
export const isRateLimited = (err) =>
  Boolean(err) && (err.rateLimited === true || (err.status ?? err.response?.status) === 429);

/** Milliseconds to wait before retrying a rate-limited error; null for other errors. */
export const getRetryAfterMs = (err, now = Date.now()) => {
  if (!isRateLimited(err)) return null;
  if (Number.isFinite(err.retryAfterMs) && err.retryAfterMs > 0) return clamp(err.retryAfterMs);
  return retryAfterMsFrom({
    header: headerValue(err.response?.headers, 'retry-after'),
    body: err.data ?? err.response?.data,
    now,
  });
};

/**
 * Limiter class of a request, the same split the backend makes (GET/HEAD =
 * read, multipart = upload, other writes = write; the inbox read-state PUT and
 * the per-IP sign-up email check have their own limiters).
 */
export const requestClass = ({ method, url, multipart } = {}) => {
  const m = String(method || 'get').toUpperCase();
  // The sign-up email check is limited per IP (shared by everyone behind a
  // carrier's CGNAT), not per user: its 429 must not hold back the user's reads.
  if (/\/auth\/email-available(\?|$)/.test(String(url || ''))) return 'emailCheck';
  if (m === 'GET' || m === 'HEAD') return 'read';
  if (multipart) return 'upload';
  if (m === 'PUT' && /\/notifications\/read-state(\?|$)/.test(String(url || ''))) return 'readState';
  return 'write';
};

/** Per-class "wait until" times after a 429 (process-wide, see `cooldowns`). */
export function createCooldowns({ now = () => Date.now() } = {}) {
  const until = new Map();
  return {
    /** A 429 for this class: background requests wait `ms`. Never shortens a running cooldown. */
    note(cls, ms) {
      if (!cls || !Number.isFinite(ms) || ms <= 0) return;
      const t = now() + ms;
      if (t > (until.get(cls) || 0)) until.set(cls, t);
    },
    /** Milliseconds left for this class (0 when none). */
    remaining(cls) {
      const t = until.get(cls) || 0;
      const left = t - now();
      if (left <= 0) {
        until.delete(cls);
        return 0;
      }
      return left;
    },
    clear() {
      until.clear();
    },
  };
}

export const cooldowns = createCooldowns();

/** Forget every cooldown (e.g. another user signed in: the limits are per user). */
export const clearRateLimitCooldowns = () => cooldowns.clear();

/**
 * The error a background request gets during a cooldown (no network call
 * made). Same shape as the API layer's 429 errors.
 */
export const rateLimitedError = (retryAfterMs, message = null) => {
  const ms = clamp(retryAfterMs);
  const err = new Error(message || rateLimitMessage(ms));
  err.status = 429;
  err.data = { success: false, code: 'RATE_LIMITED', message: err.message, retryAfter: Math.ceil(ms / 1000) };
  err.rateLimited = true;
  err.retryAfterMs = ms;
  err.synthetic = true;
  return err;
};

/**
 * Should a "couldn't refresh" toast be shown for this error?
 *   - errors other than 429: yes (unchanged behaviour);
 *   - a 429 from background work (poll, focus refetch): never;
 *   - a 429 from a user action (pull-to-refresh): yes, at most once per
 *     RATE_LIMIT_TOAST_GAP_MS.
 */
export const shouldToastStaleError = (err, { userInitiated = false, now = Date.now(), lastRateLimitToastAt = -Infinity } = {}) => {
  if (!err) return false;
  if (!isRateLimited(err)) return true;
  if (!userInitiated || err.background) return false;
  return now - lastRateLimitToastAt >= RATE_LIMIT_TOAST_GAP_MS;
};
