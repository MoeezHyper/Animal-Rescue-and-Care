const { createClient } = require('@supabase/supabase-js');
const { assertEnv } = require('./env');

// Fail with a clear message rather than supabase-js's "supabaseUrl is required".
assertEnv();

// Service key: bypasses RLS, so every access check lives in the controllers.
const supabase = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_KEY, {
  auth: { persistSession: false, autoRefreshToken: false },
});

module.exports = supabase;
