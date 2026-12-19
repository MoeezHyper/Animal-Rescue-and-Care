// Optional schema features (db/migrations/005_notifications.sql, 006_region.sql).
//
// The backend must run both before and after the user applies migrations 005 and 006.
// Each feature is probed once with a tiny SELECT; the answer is cached:
//   migrated      → for FOUND_TTL_MS (re-checked rarely; it never goes away)
//   not migrated  → for MISSING_TTL_MS (so running the migration is picked up
//                   within a few minutes, with no restart)
//   probe failed for another reason (network, outage) → "unknown" (null) for
//                   ERROR_TTL_MS, without logging. Callers then try the new
//                   columns/table anyway and fall back on a missing-schema
//                   error, so a blip neither loses a write (who cancelled, goal
//                   reached) nor tells phones "unsupported" for minutes.
// A query that hits a missing column/table later (e.g. the migration was rolled
// back) calls markMissing() and falls back the same way. Nothing here logs: the
// not-migrated state is expected, not an error.
const supabase = require('../config/supabase');

const MIN = 60 * 1000;
const FOUND_TTL_MS = 30 * MIN;
const MISSING_TTL_MS = 3 * MIN;
const ERROR_TTL_MS = 30 * 1000;

/** feature → [table, columns] probed with `select(columns).limit(1)`. */
const FEATURES = {
  cancelAudit: ['appointments', 'cancelled_by,cancelled_at'],
  goalReached: ['fundraising_campaigns', 'goal_reached_at'],
  readState: ['notification_reads', 'user_id,last_seen_at,read_ids,updated_at'],
  // 006: the vet's own time zone, and the country a street report came from.
  vetTimeZone: ['vet_profiles', 'time_zone'],
  reportCountry: ['street_reports', 'country_code'],
};

// PG: 42703 undefined_column, 42P01 undefined_table.
// PostgREST: PGRST204 column not in the schema cache, PGRST205 table not in the schema cache.
const MISSING_CODES = new Set(['42703', '42P01', 'PGRST204', 'PGRST205']);
const MISSING_RE = /\b(column|relation|table)\b.* does not exist|could not find the .*\b(column|table)\b/i;

/** True when a Supabase/PostgREST error means "this column or table does not exist". */
const isMissingSchema = (err) => {
  if (!err) return false;
  if (MISSING_CODES.has(String(err.code || ''))) return true;
  return MISSING_RE.test(String(err.message || ''));
};

const state = new Map(); // feature → { value, until } | { pending }

const remember = (feature, value, ttl) => {
  state.set(feature, { value, until: Date.now() + ttl });
  return value;
};

const probe = async (feature) => {
  const [table, cols] = FEATURES[feature];
  try {
    const { error } = await supabase.from(table).select(cols).limit(1);
    if (!error) return remember(feature, true, FOUND_TTL_MS);
    if (isMissingSchema(error)) return remember(feature, false, MISSING_TTL_MS);
    return remember(feature, null, ERROR_TTL_MS);
  } catch (_e) {
    return remember(feature, null, ERROR_TTL_MS);
  }
};

/**
 * Promise<boolean|null>: is `feature` available in the database? null = unknown
 * (the probe failed for another reason). Cached; concurrent calls share one probe.
 */
const has = (feature) => {
  if (!FEATURES[feature]) return Promise.resolve(false);
  const s = state.get(feature);
  if (s && s.pending) return s.pending;
  if (s && s.until > Date.now()) return Promise.resolve(s.value);
  const pending = probe(feature);
  state.set(feature, { pending });
  return pending;
};

/** A query just hit a missing column/table of `feature`: fall back until the next probe. */
const markMissing = (feature) => remember(feature, false, MISSING_TTL_MS);

/** Tests: forget every answer, or set some ({ feature: boolean }). */
const reset = (values) => {
  state.clear();
  if (values) Object.entries(values).forEach(([k, v]) => remember(k, Boolean(v), FOUND_TTL_MS));
};

module.exports = {
  FEATURES,
  MISSING_TTL_MS,
  FOUND_TTL_MS,
  ERROR_TTL_MS,
  isMissingSchema,
  has,
  markMissing,
  reset,
};
