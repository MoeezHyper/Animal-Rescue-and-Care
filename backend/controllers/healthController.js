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

// GET /health            → { status: 'OK', timestamp }  (cheap liveness probe)
// GET /health?detail=1   → adds checks: { database, ai_service }; 503 if the DB is down
const health = async (req, res) => {
  const base = { status: 'OK', timestamp: new Date().toISOString() };
  const { detail } = req.query;
  if (!detail || detail === '0' || detail === 'false') return res.json(base);

  const [database, ai_service] = await Promise.all([checkDatabase(), ping(CHECK_TIMEOUT_MS)]);
  const dbOk = database === 'ok';
  const status = !dbOk ? 'DOWN' : ai_service === 'ok' ? 'OK' : 'DEGRADED';
  res.status(dbOk ? 200 : 503).json({
    ...base,
    status,
    uptime_seconds: Math.round(process.uptime()),
    checks: { database, ai_service },
  });
};

module.exports = { health };
