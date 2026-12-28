const supabase = require('../config/supabase');

const CHECK_TIMEOUT_MS = 3000;

const withTimeout = (promise, ms) =>
  Promise.race([promise, new Promise((resolve) => setTimeout(() => resolve('timeout'), ms))]);

const checkDatabase = async () => {
  try {
    const result = await withTimeout(
      supabase.from('users').select('id', { head: true }).limit(1),
      CHECK_TIMEOUT_MS,
    );
    if (result === 'timeout') return 'timeout';
    return result.error ? 'error' : 'ok';
  } catch {
    return 'error';
  }
};

// /health is unauthenticated and never rate limited (Render health checks,
// uptime monitors), so the detail check (1 DB query) is shared: concurrent
// requests wait for one run and its result is reused for
// HEALTH_DETAIL_CACHE_MS (default 5000; 0 = off). Spamming ?detail=1 then
// costs at most one DB query per interval.
const parseCacheMs = (raw) => {
  if (raw === undefined || String(raw).trim() === '') return 5000;
  const s = String(raw).trim();
  return /^\d+$/.test(s) ? Number(s) : 5000;
};
const DETAIL_CACHE_MS = parseCacheMs(process.env.HEALTH_DETAIL_CACHE_MS);
let detailCache = null; // { at, checks }
let detailFlight = null;

const runChecks = async () => ({ database: await checkDatabase() });

const detailChecks = () => {
  const t = Date.now();
  if (detailCache && t - detailCache.at < DETAIL_CACHE_MS) return Promise.resolve(detailCache.checks);
  if (!detailFlight) {
    detailFlight = runChecks()
      .then((checks) => {
        if (DETAIL_CACHE_MS > 0) detailCache = { at: Date.now(), checks };
        return checks;
      })
      .finally(() => { detailFlight = null; });
  }
  return detailFlight;
};

// GET /health            → { status: 'OK', timestamp }  (cheap liveness probe)
// GET /health?detail=1   → adds checks: { database }; 503 if the DB is down
const health = async (req, res) => {
  const base = { status: 'OK', timestamp: new Date().toISOString() };
  const { detail } = req.query;
  if (!detail || detail === '0' || detail === 'false') return res.json(base);

  const { database } = await detailChecks();
  const dbOk = database === 'ok';
  res.status(dbOk ? 200 : 503).json({
    ...base,
    status: dbOk ? 'OK' : 'DOWN',
    uptime_seconds: Math.round(process.uptime()),
    checks: { database },
  });
};

module.exports = { health, _resetHealthCache: () => { detailCache = null; } };
