// In-memory rate limiting (no extra dependency). One server process holds all
// state, so counters reset on restart; a multi-instance deployment would need a
// shared store (the per-limiter Map below is the seam for that).
//
// Algorithm: GCRA (generic cell rate algorithm, equivalent to a token bucket),
// with one or more windows per limiter. For a window { windowMs: W, max: L } the
// emission interval is T = W / L and each key keeps a "theoretical arrival
// time" (tat). A request is allowed when, for every window,
//     max(tat, now) + T - W <= now
// i.e. a full bucket allows L requests at once and then refills at L per W.
// There is no fixed-window boundary, so a client cannot get 2x the limit by
// bursting at the end of one window and the start of the next, and a blocked
// request uses up no quota (waiting out Retry-After always works).
//
// Global env switches (read once when this module loads):
//   RATE_LIMIT_DISABLED=1      every limiter passes requests through, no headers
//   RATE_LIMIT_MULTIPLIER=<n>  scales every limit (float > 0, result >= 1)
//   RATE_LIMIT_LOG=0           no block logs and no 60 s summary
//   RL_MAX_KEYS=<n>            max keys per limiter (default 20000)

const { performance } = require('perf_hooks');

// ─── Env parsing ─────────────────────────────────────────────────────────────

const warnedEnv = new Set();
const warnEnv = (name, fallback) => {
  if (warnedEnv.has(name)) return;
  warnedEnv.add(name);
  // The value itself is never printed.
  console.warn(`[rate-limit] Ignoring invalid ${name}; using the default (${fallback}).`);
};

/**
 * Read a numeric env var. Unset or empty -> `def`. Invalid -> `def` and one
 * warning naming the variable.
 * @param {string} name
 * @param {number} def
 * @param {object} [o]
 * @param {boolean} [o.integer=true]  require a whole number
 * @param {boolean} [o.allowZero=false] accept 0 (used as "off")
 */
const envNumber = (name, def, { integer = true, allowZero = false, env = process.env } = {}) => {
  const raw = env[name];
  if (raw === undefined || String(raw).trim() === '') return def;
  const s = String(raw).trim();
  const ok = integer ? /^\d+$/.test(s) : /^(\d+(\.\d*)?|\.\d+)$/.test(s);
  const n = ok ? Number(s) : NaN;
  if (!Number.isFinite(n) || (integer && !Number.isSafeInteger(n)) || n < 0 || (n === 0 && !allowZero)) {
    warnEnv(name, def);
    return def;
  }
  return n;
};
const envInt = (name, def, o = {}) => envNumber(name, def, { ...o, integer: true });
const envFloat = (name, def, o = {}) => envNumber(name, def, { ...o, integer: false });

/** "1"/"true"/"yes"/"on" -> true, "0"/"false"/"no"/"off" -> false, else `def`. */
const envBool = (name, def, env = process.env) => {
  const raw = env[name];
  if (raw === undefined || String(raw).trim() === '') return def;
  const s = String(raw).trim().toLowerCase();
  if (['1', 'true', 'yes', 'on'].includes(s)) return true;
  if (['0', 'false', 'no', 'off'].includes(s)) return false;
  warnEnv(name, def ? '1' : '0');
  return def;
};

const settings = {
  disabled: envBool('RATE_LIMIT_DISABLED', false),
  multiplier: envFloat('RATE_LIMIT_MULTIPLIER', 1),
  log: envBool('RATE_LIMIT_LOG', true),
  maxKeys: envInt('RL_MAX_KEYS', 20000),
};

if (settings.disabled) {
  if (process.env.NODE_ENV === 'production') {
    console.warn('[rate-limit] WARNING: RATE_LIMIT_DISABLED is set in production. Every endpoint is unlimited.');
  } else {
    console.warn('[rate-limit] RATE_LIMIT_DISABLED is set: all rate limiters pass requests through.');
  }
} else if (settings.multiplier !== 1 && process.env.NODE_ENV !== 'test') {
  console.warn(`[rate-limit] RATE_LIMIT_MULTIPLIER=${settings.multiplier}: every limit is scaled.`);
}

// ─── Shared helpers ──────────────────────────────────────────────────────────

const SECOND = 1000;
const EPS = 1e-6; // absorbs floating-point error in max * multiplier
// GCRA tolerance. tat values are performance.now() timestamps that grow with
// uptime (2.6e9 ms after a month), so the rounding error of L additions of T
// outgrows a fixed 1e-6 ms epsilon after a few weeks and silently turns
// "L per window" into "L-1". A request may arrive up to 50 µs (or T/4,
// whichever is smaller) early: far below anything observable, far above the
// rounding error at any realistic uptime.
const TOL_MS = 0.05;
const TOL_FRACTION = 0.25;
const tolerance = (T) => Math.min(TOL_MS, T * TOL_FRACTION);
const LARGE_BODY_BYTES = 1024 * 1024;
const SWEEP_EVERY_MS = 30 * SECOND;
const SUMMARY_EVERY_MS = 60 * SECOND;
const ERROR_LOG_EVERY_MS = 60 * SECOND;

const monotonicNow = () => performance.now();

/** Expand an IPv6 address to its 8 hextets (numbers), or null if malformed. */
const ipv6Groups = (addr) => {
  let s = String(addr).split('%')[0].toLowerCase(); // drop a zone id (fe80::1%eth0)
  const v4 = /(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(s);
  if (v4) {
    const b = v4.slice(1).map(Number);
    s = `${s.slice(0, v4.index)}${((b[0] << 8) | b[1]).toString(16)}:${((b[2] << 8) | b[3]).toString(16)}`;
  }
  const halves = s.split('::');
  if (halves.length > 2) return null;
  const head = halves[0] ? halves[0].split(':') : [];
  const tail = halves.length === 2 && halves[1] ? halves[1].split(':') : [];
  const fill = halves.length === 2 ? 8 - head.length - tail.length : 0;
  if (fill < 0 || (halves.length === 1 && head.length !== 8)) return null;
  const groups = [...head, ...Array(fill).fill('0'), ...tail].map((g) => parseInt(g, 16));
  return groups.length === 8 && groups.every((g) => Number.isInteger(g) && g >= 0 && g <= 0xffff) ? groups : null;
};

/**
 * Rate-limit key for a client address.
 * - IPv4 and IPv4-mapped IPv6 (::ffff:1.2.3.4) -> "ip:1.2.3.4" (one key for both forms)
 * - IPv6 -> its /64 ("ip:2400:abcd:1:2::/64"). A /64 is one subscriber's
 *   network (mobile carriers hand each phone a /64); keying on the full
 *   address would let one client rotate through 2^64 addresses and get a
 *   fresh per-IP budget (L1, failed sign-in, email check) for each.
 */
const ipKeyFor = (ip) => {
  const s = String(ip || '').trim();
  if (!s) return 'ip:unknown';
  const mapped = /^::ffff:(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})$/i.exec(s);
  if (mapped) return `ip:${mapped[1]}`;
  if (!s.includes(':')) return `ip:${s}`;
  const g = ipv6Groups(s);
  if (!g) return `ip:${s}`;
  return `ip:${g.slice(0, 4).map((x) => x.toString(16)).join(':')}::/64`;
};
const ipKey = (req) => ipKeyFor(req?.ip);

const defaultKey = (req) => (req.user?.id ? `u:${req.user.id}` : ipKey(req));

const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

/** Friendly default 429 text: "... Please wait 7 seconds and try again." */
const waitMessage = (prefix) => (retryAfter) =>
  `${prefix} Please wait ${plural(retryAfter, 'second')} and try again.`;

/** Route for logs: method + path, never the query string (it can carry an email). */
const routeOf = (req) => {
  const base = req.baseUrl || '';
  const rest = req.route?.path ?? req.path ?? '';
  const path = base && rest === '/' ? base : `${base}${rest}`;
  return `${req.method} ${path || '/'}`;
};

/** A body Node would otherwise have to drain before reusing the connection. */
const hasLargeBody = (req) => {
  const len = Number(req.headers?.['content-length']);
  if (Number.isFinite(len)) return len > LARGE_BODY_BYTES;
  return Boolean(req.headers?.['transfer-encoding']);
};

/**
 * Write the IETF RateLimit header fields (draft) for `info` unless a previous
 * limiter on this request already reported something more constraining
 * (lower remaining; on a tie, the longer reset wins).
 */
const applyHeaders = (res, info, { force = false } = {}) => {
  if (!res || res.headersSent) return;
  const prev = res.locals?.rateLimit;
  if (!force && prev && (prev.remaining < info.remaining
    || (prev.remaining === info.remaining && prev.reset >= info.reset))) return;
  if (res.locals) res.locals.rateLimit = { remaining: info.remaining, reset: info.reset, limit: info.limit };
  res.set('RateLimit-Limit', String(info.limit));
  res.set('RateLimit-Remaining', String(info.remaining));
  res.set('RateLimit-Reset', String(info.reset));
  res.set('RateLimit-Policy', info.policy);
  res.set('RateLimit', `limit=${info.limit}, remaining=${info.remaining}, reset=${info.reset}`);
};

/**
 * The shared 429 response:
 *   { success:false, code:'RATE_LIMITED', message, retryAfter }
 * with Retry-After, Cache-Control: no-store and (for large unread bodies)
 * Connection: close, so Node does not drain an upload it will not use.
 */
const sendRateLimited = (req, res, { retryAfter, message, info }) => {
  const seconds = Math.max(1, Math.ceil(Number(retryAfter) || 1));
  if (info) applyHeaders(res, { ...info, remaining: 0 }, { force: true });
  res.set('Retry-After', String(seconds));
  res.set('Cache-Control', 'no-store');
  if (hasLargeBody(req)) res.set('Connection', 'close');
  const text = typeof message === 'function' ? message(seconds, req) : message;
  return res.status(429).json({ success: false, code: 'RATE_LIMITED', message: text, retryAfter: seconds });
};

// ─── Registry: periodic sweep + 60 s summary log ─────────────────────────────

const registry = new Set();
let timers = null;

const logSummary = () => {
  if (!settings.log) return;
  const parts = [];
  let total = 0;
  for (const l of registry) {
    const s = l._takeStats();
    if (!s) continue;
    total += s.blocked;
    parts.push(`${l.limiterName} ${s.blocked} blocked (${plural(s.keys, 'key')})`);
  }
  if (total > 0) console.warn(`[rate-limit] 60s summary: ${parts.join(', ')}`);
};

const ensureTimers = () => {
  if (timers) return;
  timers = {
    sweep: setInterval(() => { for (const l of registry) l.sweep(); }, SWEEP_EVERY_MS),
    summary: setInterval(logSummary, SUMMARY_EVERY_MS),
  };
  timers.sweep.unref?.();
  timers.summary.unref?.();
};

/** Tests: clear the state of every registered limiter. */
const resetAll = () => { for (const l of registry) l.reset(); };

// ─── Factory ─────────────────────────────────────────────────────────────────

/**
 * Create a rate limiter. The result is Express middleware with extra methods.
 *
 * @param {object} opts
 * @param {string} [opts.name]   for logs ('user-read', 'ai', ...)
 * @param {{windowMs:number,max:number}[]} [opts.windows]  one or more windows
 * @param {number} [opts.windowMs]  legacy single window
 * @param {number} [opts.max]       legacy single window
 * @param {(req) => string|null} [opts.key]  null/'' -> not limited; default user, else IP
 * @param {(req) => boolean} [opts.skip]
 * @param {(req) => number} [opts.multiplier]  per-request scale (roles), default 1
 * @param {string|((retryAfter:number, req) => string)} [opts.message]
 * @param {'always'|'block'|'never'} [opts.headers='always']  when to write RateLimit-* headers
 * @param {number} [opts.maxKeys]
 * @param {() => number} [opts.now]  ms clock (tests)
 * @param {object} [opts.settings]  override the global env settings (tests)
 *
 * Methods: .check(key, mult) (peek, no state change), .consume(key, mult)
 * (allow + count, or block), .hit(key, mult) (count unconditionally, capped at
 * a full bucket), .refund(key, mult) (give one back), .reset(), .size(), .sweep().
 */
const createRateLimiter = (opts = {}) => {
  const {
    name = 'limiter',
    key = defaultKey,
    skip = null,
    multiplier = null,
    message = waitMessage("You're doing that a bit too quickly."),
    headers = 'always',
    now = monotonicNow,
    logPrefix = '[rate-limit]',
  } = opts;
  const cfg = { ...settings, ...(opts.settings || {}) };
  const maxKeys = Math.max(1, Math.floor(opts.maxKeys ?? cfg.maxKeys));
  const windows = (opts.windows || [{ windowMs: opts.windowMs, max: opts.max }]).map((w) => {
    const windowMs = Number(w.windowMs);
    const max = Number(w.max);
    if (!(windowMs > 0) || !(max > 0)) throw new Error(`rate limiter "${name}": invalid window`);
    return { windowMs, max };
  });
  const n = windows.length;

  const store = new Map(); // key -> { tat: Float64Array(n), blocked: boolean }
  let stats = { blocked: 0, keys: new Set() };
  let lastSweepAt = -Infinity;
  let lastCapLogAt = -Infinity;
  let lastErrorLogAt = -Infinity;

  /** Effective limit of every window for this request (>= 1). */
  const limitsFor = (mult) => {
    const m = cfg.multiplier * (Number.isFinite(mult) && mult > 0 ? mult : 1);
    return windows.map((w) => Math.max(1, Math.floor(w.max * m + EPS)));
  };
  const policyOf = (limits) =>
    windows.map((w, i) => `${limits[i]};w=${Math.round(w.windowMs / SECOND)}`).join(', ');

  const isIdle = (entry, t) => {
    for (let i = 0; i < n; i++) if (entry.tat[i] > t) return false;
    return true;
  };

  const sweep = () => {
    const t = now();
    lastSweepAt = t;
    for (const [k, entry] of store) if (isIdle(entry, t)) store.delete(k);
  };

  /** Make room for a new key: sweep (at most once a second), then evict the oldest. */
  const makeRoom = (t) => {
    if (store.size < maxKeys) return;
    if (t - lastSweepAt >= SECOND) sweep();
    if (store.size < maxKeys) return;
    if (cfg.log && t - lastCapLogAt >= 60 * SECOND) {
      lastCapLogAt = t;
      console.warn(`${logPrefix} ${name} key cap reached (${maxKeys}); evicting the oldest keys`);
    }
    while (store.size >= maxKeys) store.delete(store.keys().next().value);
  };

  /**
   * Evaluate one request for `k` at time t. Returns
   * { allowed, retryAfter, limit, remaining, reset, policy, newTat, entry }.
   */
  const evaluate = (k, mult, t) => {
    const limits = limitsFor(mult);
    const entry = store.get(k);
    const newTat = new Float64Array(n);
    let allowed = true;
    let wait = 0;
    for (let i = 0; i < n; i++) {
      const W = windows[i].windowMs;
      const T = W / limits[i];
      const tat0 = Math.max(entry ? entry.tat[i] : t, t);
      newTat[i] = tat0 + T;
      const over = newTat[i] - W - t;
      if (over > tolerance(T)) {
        allowed = false;
        wait = Math.max(wait, over);
      }
    }
    // Header values from the binding window (fewest remaining; tie -> longest reset).
    let b = null;
    for (let i = 0; i < n; i++) {
      const W = windows[i].windowMs;
      const T = W / limits[i];
      const after = allowed ? newTat[i] : Math.max(entry ? entry.tat[i] : t, t);
      const remaining = allowed ? Math.max(0, Math.floor((t + W - after + tolerance(T)) / T)) : 0;
      const reset = Math.max(0, Math.ceil((after - t) / SECOND - EPS / SECOND));
      if (!b || remaining < b.remaining || (remaining === b.remaining && reset > b.reset)) {
        b = { limit: limits[i], remaining, reset };
      }
    }
    return {
      allowed,
      retryAfter: allowed ? 0 : Math.max(1, Math.ceil(wait / SECOND)),
      limit: b.limit,
      remaining: b.remaining,
      reset: b.reset,
      policy: policyOf(limits),
      newTat,
      entry,
    };
  };

  const commit = (k, entry, tat, t) => {
    let e = entry;
    if (!e) {
      makeRoom(t);
      e = { tat, blocked: false };
    } else {
      e.tat = tat;
      store.delete(k); // re-insert: Map order approximates LRU
    }
    e.blocked = false;
    store.set(k, e);
  };

  const passInfo = { allowed: true, retryAfter: 0, limit: 0, remaining: 0, reset: 0, policy: '' };

  /** Peek: would one request for `k` be allowed now? Changes nothing. */
  const check = (k, mult = 1) => {
    if (cfg.disabled) return { ...passInfo };
    const { newTat, entry, ...info } = evaluate(k, mult, now());
    return info;
  };

  /** Allow and count one request, or block it (a blocked request is not counted). */
  const consume = (k, mult = 1) => {
    if (cfg.disabled) return { ...passInfo };
    const t = now();
    const { newTat, entry, ...info } = evaluate(k, mult, t);
    if (info.allowed) commit(k, entry, newTat, t);
    return info;
  };

  /** Count one event unconditionally (e.g. a failed login), capped at a full bucket. */
  const hit = (k, mult = 1) => {
    if (cfg.disabled) return { ...passInfo };
    const t = now();
    const limits = limitsFor(mult);
    const entry = store.get(k);
    const tat = new Float64Array(n);
    for (let i = 0; i < n; i++) {
      const W = windows[i].windowMs;
      const T = W / limits[i];
      tat[i] = Math.min(Math.max(entry ? entry.tat[i] : t, t) + T, t + W);
    }
    commit(k, entry, tat, t);
    return check(k, mult);
  };

  /** Give back one unit counted by consume()/hit() (e.g. a reservation that turned out fine). */
  const refund = (k, mult = 1) => {
    if (cfg.disabled) return;
    const entry = store.get(k);
    if (!entry) return;
    const t = now();
    const limits = limitsFor(mult);
    for (let i = 0; i < n; i++) {
      const T = windows[i].windowMs / limits[i];
      entry.tat[i] = Math.max(entry.tat[i] - T, t);
    }
    if (isIdle(entry, t)) store.delete(k);
  };

  /** Log a block once per episode (until the key is next allowed) and count it. */
  const noteBlock = (req, k, retryAfter) => {
    stats.blocked += 1;
    if (stats.keys.size < 10000) stats.keys.add(k);
    const entry = store.get(k);
    if (entry) {
      if (entry.blocked) return;
      entry.blocked = true;
    }
    if (cfg.log) {
      const role = req?.user?.role || '-';
      const route = req ? routeOf(req) : '-';
      console.warn(`${logPrefix} block limiter=${name} key=${k} role=${role} route=${route} retryAfter=${retryAfter}s`);
    }
  };

  /** Send the 429 for a blocked `info` (logs once per episode). */
  const block = (req, res, k, info) => {
    noteBlock(req, k, info.retryAfter);
    return sendRateLimited(req, res, {
      retryAfter: info.retryAfter,
      message,
      info: headers === 'never' ? null : info,
    });
  };

  const failOpen = (err) => {
    const t = Date.now();
    if (t - lastErrorLogAt < ERROR_LOG_EVERY_MS) return;
    lastErrorLogAt = t;
    console.error(`${logPrefix} ${name} failed (letting the request through):`, err?.message || err);
  };

  const middleware = (req, res, next) => {
    if (cfg.disabled) return next();
    let info;
    let k;
    try {
      if (skip && skip(req)) return next();
      k = key(req);
      if (k === null || k === undefined || k === '') return next();
      const mult = multiplier ? Number(multiplier(req)) : 1;
      info = consume(k, mult);
      if (!info.allowed) return block(req, res, k, info);
      if (headers === 'always') applyHeaders(res, info);
    } catch (err) {
      failOpen(err);
    }
    return next();
  };

  const reset = () => {
    store.clear();
    stats = { blocked: 0, keys: new Set() };
  };

  Object.assign(middleware, {
    limiterName: name,
    windows,
    check,
    consume,
    hit,
    refund,
    block,
    noteBlock,
    reset,
    sweep,
    size: () => store.size,
    has: (k) => store.has(k),
    _takeStats: () => {
      if (stats.blocked === 0) return { blocked: 0, keys: 0 };
      const out = { blocked: stats.blocked, keys: stats.keys.size };
      stats = { blocked: 0, keys: new Set() };
      return out;
    },
    _failOpen: failOpen,
    _cfg: cfg,
  });

  if (opts.register !== false) {
    registry.add(middleware);
    ensureTimers();
  }
  return middleware;
};

// ─── Concurrency limiter (in-flight requests per key) ────────────────────────

/**
 * At most `max` requests in flight per key. A slot is taken when the request
 * passes and released once, on the response's `finish` or `close` (aborted).
 */
const createConcurrencyLimiter = ({
  name = 'concurrency',
  max,
  key = defaultKey,
  retryAfter = 5,
  message = 'Another upload is still in progress. Please wait for it to finish.',
  logPrefix = '[rate-limit]',
  ...rest
} = {}) => {
  const cfg = { ...settings, ...(rest.settings || {}) };
  const cap = Math.max(0, Math.floor(Number(max) || 0));
  const effective = cap === 0 ? 0 : Math.max(1, Math.floor(cap * cfg.multiplier + EPS));
  const inflight = new Map(); // key -> { count, blocked }
  let stats = { blocked: 0, keys: new Set() };
  let lastErrorLogAt = -Infinity;

  const release = (k) => {
    const e = inflight.get(k);
    if (!e) return;
    e.count -= 1;
    if (e.count <= 0) inflight.delete(k);
  };

  const middleware = (req, res, next) => {
    if (cfg.disabled || effective === 0) return next();
    try {
      const k = key(req);
      if (k === null || k === undefined || k === '') return next();
      const e = inflight.get(k) || { count: 0, blocked: false };
      if (e.count >= effective) {
        stats.blocked += 1;
        if (stats.keys.size < 10000) stats.keys.add(k);
        if (!e.blocked && cfg.log) {
          console.warn(`${logPrefix} block limiter=${name} key=${k} role=${req.user?.role || '-'} route=${routeOf(req)} retryAfter=${retryAfter}s`);
        }
        e.blocked = true;
        return sendRateLimited(req, res, { retryAfter, message });
      }
      e.count += 1;
      e.blocked = false;
      inflight.set(k, e);
      let done = false;
      const onDone = () => {
        if (done) return;
        done = true;
        res.removeListener('finish', onDone);
        res.removeListener('close', onDone);
        release(k);
      };
      res.on('finish', onDone);
      res.on('close', onDone);
    } catch (err) {
      const t = Date.now();
      if (t - lastErrorLogAt >= ERROR_LOG_EVERY_MS) {
        lastErrorLogAt = t;
        console.error(`${logPrefix} ${name} failed (letting the request through):`, err?.message || err);
      }
    }
    return next();
  };

  Object.assign(middleware, {
    limiterName: name,
    max: effective,
    inFlight: (k) => inflight.get(k)?.count || 0,
    size: () => inflight.size,
    reset: () => { inflight.clear(); stats = { blocked: 0, keys: new Set() }; },
    sweep: () => {},
    _takeStats: () => {
      if (stats.blocked === 0) return { blocked: 0, keys: 0 };
      const out = { blocked: stats.blocked, keys: stats.keys.size };
      stats = { blocked: 0, keys: new Set() };
      return out;
    },
  });

  if (rest.register !== false) {
    registry.add(middleware);
    ensureTimers();
  }
  return middleware;
};

// ─── Bounded expiring set (auth caches) ──────────────────────────────────────

/**
 * A Set of keys that expire at a given wall-clock time, with at most `max`
 * entries (the oldest is evicted first). Used for the negative token cache
 * and the recently-verified token set.
 */
const createExpiringSet = ({ max = 10000, now = Date.now } = {}) => {
  const map = new Map(); // key -> expiresAt (ms)
  let lastSweepAt = -Infinity;
  const sweep = () => {
    const t = now();
    lastSweepAt = t;
    for (const [k, exp] of map) if (exp <= t) map.delete(k);
  };
  return {
    add(k, expiresAt) {
      const t = now();
      if (!(expiresAt > t)) return;
      map.delete(k);
      if (map.size >= max) {
        if (t - lastSweepAt >= SECOND) sweep();
        while (map.size >= max) map.delete(map.keys().next().value);
      }
      map.set(k, expiresAt);
    },
    has(k) {
      const exp = map.get(k);
      if (exp === undefined) return false;
      if (exp <= now()) {
        map.delete(k);
        return false;
      }
      return true;
    },
    delete: (k) => map.delete(k),
    clear: () => map.clear(),
    size: () => map.size,
    sweep,
  };
};

module.exports = {
  createRateLimiter,
  ipKey,
  ipKeyFor,
  createConcurrencyLimiter,
  createExpiringSet,
  sendRateLimited,
  applyHeaders,
  waitMessage,
  envInt,
  envFloat,
  envBool,
  settings,
  resetAll,
  registry,
  _logSummary: logSummary,
};
