const supabase = require('../config/supabase');
const { ping } = require('../services/flaskClient');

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
// uptime monitors), so the detail checks (1 DB query + a Flask ping) are shared:
// concurrent requests wait for one run and its result is reused for
// HEALTH_DETAIL_CACHE_MS (default 5000; 0 = off). Spamming ?detail=1 then
// costs at most one DB query and one Flask ping per interval.
const parseCacheMs = (raw) => {
  if (raw === undefined || String(raw).trim() === '') return 5000;
  const s = String(raw).trim();
  return /^\d+$/.test(s) ? Number(s) : 5000;
};
const DETAIL_CACHE_MS = parseCacheMs(process.env.HEALTH_DETAIL_CACHE_MS);
let detailCache = null; // { at, checks }
let detailFlight = null;

const runChecks = async () => {
  const [database, ai_service] = await Promise.all([checkDatabase(), ping(CHECK_TIMEOUT_MS)]);
  return { database, ai_service };
};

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
// GET /health?detail=1   → adds checks: { database, ai_service }; 503 if the DB is down
const health = async (req, res) => {
  const base = { status: 'OK', timestamp: new Date().toISOString() };
  const { detail } = req.query;
  if (!detail || detail === '0' || detail === 'false') return res.json(base);

  const { database, ai_service } = await detailChecks();
  const dbOk = database === 'ok';
  const status = !dbOk ? 'DOWN' : ai_service === 'ok' ? 'OK' : 'DEGRADED';
  res.status(dbOk ? 200 : 503).json({
    ...base,
    status,
    uptime_seconds: Math.round(process.uptime()),
    checks: { database, ai_service },
  });
};

module.exports = { health, _resetHealthCache: () => { detailCache = null; } };
