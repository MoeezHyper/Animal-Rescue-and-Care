// Environment checks run once at startup, so a missing/typo'd variable fails
// fast with a clear message instead of as a confusing error on the first request.

const REQUIRED = ['SUPABASE_URL', 'SUPABASE_SERVICE_KEY'];

const isHttpUrl = (value) => {
  try {
    const u = new URL(value);
    return u.protocol === 'http:' || u.protocol === 'https:';
  } catch {
    return false;
  }
};

/** Returns a list of problems (empty when the environment is usable). */
const checkEnv = (env = process.env) => {
  const problems = [];
  for (const name of REQUIRED) {
    if (!String(env[name] || '').trim()) problems.push(`${name} is not set`);
  }
  if (env.SUPABASE_URL && !isHttpUrl(env.SUPABASE_URL)) {
    problems.push('SUPABASE_URL must be a full URL, e.g. https://your-project.supabase.co');
  }
  if (env.FLASK_AI_URL && !isHttpUrl(env.FLASK_AI_URL)) {
    problems.push('FLASK_AI_URL must be a full URL, e.g. http://localhost:5001');
  }
  if (env.PORT && !/^\d{1,5}$/.test(String(env.PORT).trim())) {
    problems.push('PORT must be a number');
  }
  return problems;
};

/** Throw one readable error listing every problem. */
const assertEnv = (env = process.env) => {
  const problems = checkEnv(env);
  if (problems.length) {
    const err = new Error(
      `Invalid backend configuration:\n  - ${problems.join('\n  - ')}\n` +
        'Copy backend/.env.example to backend/.env and fill in the values.',
    );
    err.code = 'INVALID_ENV';
    throw err;
  }
};

module.exports = { checkEnv, assertEnv, REQUIRED };
