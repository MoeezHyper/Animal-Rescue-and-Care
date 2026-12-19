// GET / PUT /api/notifications/read-state - the inbox read state of the
// signed-in user, so it follows them across devices (table notification_reads,
// migration 005). The phone keeps its own copy and stays the source of truth
// while this is unsupported or unreachable.
//
//   GET  → { success, supported, userId, state: { lastSeenAt, readIds, updatedAt } | null }
//   PUT  { userId?, lastSeenAt?, readIds?[] } → merged server-side:
//          readIds = union (the request's ids first, then the stored ones), newest 500;
//          lastSeenAt = the later of the two.
//          → { success, supported, userId, lastSeenAt, updatedAt, count }
// Before the migration: GET → { success, supported: false }, PUT → 200 { success, supported: false } (no-op).
// Every query is scoped to req.user.id. A `userId` in the body that is not the
// caller (a stale push after an account switch) is refused with 409.
const supabase = require('../config/supabase');
const caps = require('../utils/schemaCaps');
const { badRequest, fail, handleError } = require('../utils/http');

const MAX_IDS = 500;
const MAX_ID_LENGTH = 200;
const MAX_ATTEMPTS = 4;
const COLS = 'user_id,last_seen_at,read_ids,updated_at';
// Text, no control characters (ids look like `report_update:<uuid>` or `vaccine_due:<pet>:<key>:7d:<date>`).
const ID_RE = /^[^\u0000-\u001f\u007f]+$/;
const ISO_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})$/i;

const toMs = (v) => (v ? Date.parse(v) : NaN);
const isoOrNull = (ms) => (Number.isFinite(ms) ? new Date(ms).toISOString() : null);

/** Stored read_ids → a clean list (the column is JSONB, so be defensive). */
const cleanIds = (raw) => {
  if (!Array.isArray(raw)) return [];
  const out = [];
  const seen = new Set();
  for (const id of raw) {
    if (typeof id !== 'string' || !id || id.length > MAX_ID_LENGTH || seen.has(id)) continue;
    seen.add(id);
    out.push(id);
    if (out.length >= MAX_IDS) break;
  }
  return out;
};

const shape = (row) => ({
  lastSeenAt: isoOrNull(toMs(row.last_seen_at)),
  readIds: cleanIds(row.read_ids),
  updatedAt: row.updated_at || null,
});

const unsupported = (req) => ({ success: true, supported: false, userId: req.user.id });

/** Validate the PUT body → { lastSeenMs, ids } or throw a 400. */
const parseBody = (body, now) => {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw badRequest('Send a JSON object');

  let lastSeenMs = NaN;
  if (body.lastSeenAt !== undefined && body.lastSeenAt !== null) {
    const ms = typeof body.lastSeenAt === 'string' && ISO_RE.test(body.lastSeenAt) ? Date.parse(body.lastSeenAt) : NaN;
    if (!Number.isFinite(ms)) throw badRequest('lastSeenAt must be an ISO date-time');
    // A phone clock that runs ahead must not mark tomorrow's items read.
    lastSeenMs = Math.min(ms, now);
  }

  const ids = [];
  if (body.readIds !== undefined && body.readIds !== null) {
    if (!Array.isArray(body.readIds)) throw badRequest('readIds must be a list');
    if (body.readIds.length > MAX_IDS) throw badRequest(`readIds can hold at most ${MAX_IDS} ids`);
    const seen = new Set();
    for (const id of body.readIds) {
      if (typeof id !== 'string' || !id || id.length > MAX_ID_LENGTH || !ID_RE.test(id)) {
        throw badRequest('readIds must be non-empty text ids');
      }
      if (!seen.has(id)) {
        seen.add(id);
        ids.push(id);
      }
    }
  }
  return { lastSeenMs, ids };
};

/** Merge the request into the stored row: union of ids (request first), the later lastSeenAt. */
const mergeState = (stored, { lastSeenMs, ids }) => {
  const before = stored ? cleanIds(stored.read_ids) : [];
  const merged = cleanIds([...ids, ...before]);
  const storedMs = stored ? toMs(stored.last_seen_at) : NaN;
  let last = storedMs;
  if (Number.isFinite(lastSeenMs) && (!Number.isFinite(storedMs) || lastSeenMs > storedMs)) last = lastSeenMs;
  const known = new Set(before);
  const sameTime = last === storedMs || (Number.isNaN(last) && Number.isNaN(storedMs));
  const changed = !stored
    || !sameTime
    || merged.length !== before.length
    || merged.some((id) => !known.has(id));
  return { readIds: merged, lastSeenMs: last, changed };
};

const loadRow = async (userId) => {
  const { data, error } = await supabase.from('notification_reads').select(COLS).eq('user_id', userId).maybeSingle();
  if (error) throw error;
  return data;
};

// GET /api/notifications/read-state
const getReadState = async (req, res) => {
  try {
    if ((await caps.has('readState')) === false) return res.json(unsupported(req));
    let row;
    try {
      row = await loadRow(req.user.id);
    } catch (err) {
      if (!caps.isMissingSchema(err)) throw err;
      caps.markMissing('readState');
      return res.json(unsupported(req));
    }
    return res.json({ success: true, supported: true, userId: req.user.id, state: row ? shape(row) : null });
  } catch (err) {
    return handleError(res, err, 'getReadState');
  }
};

// PUT /api/notifications/read-state
const putReadState = async (req, res) => {
  try {
    const me = req.user.id;
    const body = req.body;
    if (body && typeof body === 'object' && body.userId !== undefined && body.userId !== null && body.userId !== me) {
      return fail(res, 409, 'This read state belongs to another account.', { code: 'user_mismatch' });
    }
    const input = parseBody(body, Date.now());
    if ((await caps.has('readState')) === false) return res.json(unsupported(req));

    try {
      // Optimistic concurrency: two devices pushing at once both get merged.
      for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt += 1) {
        const stored = await loadRow(me);
        const next = mergeState(stored, input);
        let saved = stored;
        if (!stored) {
          const { data, error } = await supabase.from('notification_reads')
            .insert({ user_id: me, last_seen_at: isoOrNull(next.lastSeenMs), read_ids: next.readIds })
            .select(COLS)
            .maybeSingle();
          if (error && error.code === '23505') continue; // created by a concurrent request: merge into it
          if (error) throw error;
          saved = data;
        } else if (next.changed) {
          const { data, error } = await supabase.from('notification_reads')
            .update({ last_seen_at: isoOrNull(next.lastSeenMs), read_ids: next.readIds, updated_at: new Date().toISOString() })
            .eq('user_id', me)
            .eq('updated_at', stored.updated_at)
            .select(COLS)
            .maybeSingle();
          if (error) throw error;
          if (!data) continue; // changed since we read it: merge again
          saved = data;
        }
        const out = shape(saved);
        return res.json({
          success: true, supported: true, userId: me, lastSeenAt: out.lastSeenAt, updatedAt: out.updatedAt, count: out.readIds.length,
        });
      }
      return fail(res, 409, 'The read state is being updated from another device. Please try again.', { code: 'busy' });
    } catch (err) {
      if (!caps.isMissingSchema(err)) throw err;
      caps.markMissing('readState');
      return res.json(unsupported(req));
    }
  } catch (err) {
    return handleError(res, err, 'putReadState');
  }
};

module.exports = { getReadState, putReadState, _internal: { parseBody, mergeState, cleanIds, MAX_IDS } };
