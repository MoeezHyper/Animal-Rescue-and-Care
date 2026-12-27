// In-memory stand-in for the supabase-js client used by the backend tests.
// Implements just enough of the query builder, auth and storage APIs for the
// AI and OCR controllers. It never talks to the network or a real database.
//
// Auth: a bearer token "tok-<user id>" signs in as that user (row in `users`).
// A JWT-shaped token (header.payload.signature) whose payload `sub` is a known
// user and whose signature is "valid" also signs in (rate-limit tests).
const crypto = require('crypto');

const TABLES = [
  'users', 'pets', 'appointments', 'ai_predictions', 'medical_records',
  'street_reports', 'report_updates', 'adoption_listings', 'adoption_requests',
  'donations', 'fundraising_campaigns', 'vaccinations',
  'notification_reads', 'vet_profiles', 'vet_availability',
];

// Primary keys other than `id` (an insert of a duplicate fails with 23505).
const PRIMARY_KEYS = { notification_reads: 'user_id', vet_profiles: 'user_id' };
// Tables whose upsert merges into the existing row with the same key (like
// PostgREST's merge-duplicates). Other tables keep the simple insert behaviour.
const UPSERT_MERGE = { vet_profiles: 'user_id' };
// Tables with an updated_at trigger (set_updated_at) that tests rely on: every
// update sets a new, strictly increasing updated_at, like NOW() in a new transaction.
const UPDATED_AT_TRIGGER = new Set(['notification_reads']);

/** Column names a select list reads: `a, b:c, rel:table(x, y)` → ['a', 'c', 'rel']. */
const selectedColumns = (cols) => String(cols || '*')
  .replace(/\([^)]*\)/g, '')
  .split(',')
  .map((t) => t.trim().split(':').pop().split('!')[0].trim())
  .filter((t) => t && t !== '*');

const ISO_TS = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/;

/** Postgres-like comparison for range filters: timestamps by instant, numbers numerically. */
const compare = (a, b) => {
  if (typeof a === 'string' && typeof b === 'string' && ISO_TS.test(a) && ISO_TS.test(b)) {
    return Date.parse(a) - Date.parse(b);
  }
  if (typeof a === 'number' || typeof b === 'number') return Number(a) - Number(b);
  return a > b ? 1 : a < b ? -1 : 0;
};
const isNil = (v) => v === null || v === undefined;

function createFake() {
  const db = {};
  const log = { uploads: [], removed: [] };
  // selectError: { table, error, persist? } - the next select on `table` (a name or
  // a list of names) returns `error`; one-shot unless `persist` is true.
  // selectDelayMs: every select waits this long (lets overlapping requests interleave).
  // missing: { tables: [..], columns: { table: [..] } } - schema objects that do not
  // exist yet (a migration not applied): queries touching them fail like PostgREST does.
  // authError: every getUser call returns this error (e.g. a Supabase 5xx).
  const hooks = { insertError: null, uploadError: null, uploadDelayMs: 0, selectError: null, selectDelayMs: 0, missing: null, authError: null };
  // Every select that ran: { table, cols } (tests count queries).
  log.selects = [];
  // Every update that ran: { table, payload, matched } (matched = rows changed).
  log.updates = [];
  // Number of auth.getUser calls (rate-limit tests count Supabase Auth round trips).
  log.getUser = 0;
  let lastTriggerMs = 0;

  const reset = (seed = {}) => {
    for (const t of TABLES) db[t] = [];
    for (const [t, rows] of Object.entries(seed)) db[t] = rows.map((r) => ({ ...r }));
    log.uploads.length = 0;
    log.removed.length = 0;
    log.selects.length = 0;
    log.updates.length = 0;
    log.getUser = 0;
    hooks.authError = null;
    hooks.missing = null;
    hooks.insertError = null;
    hooks.selectError = null;
    hooks.uploadError = null;
    hooks.uploadDelayMs = 0;
    hooks.selectDelayMs = 0;
  };
  reset();

  // `*, pet:pets(id, name, species, breed)` → attach the pet row.
  const embed = (table, row, cols) => {
    const out = { ...row };
    if (table === 'medical_records' && /pet:pets\(/.test(cols)) {
      const pet = db.pets.find((p) => p.id === row.pet_id);
      out.pet = pet ? { id: pet.id, name: pet.name, species: pet.species, breed: pet.breed } : null;
    }
    if (table === 'users' && /vet_profiles\(/.test(cols)) {
      const profile = (db.vet_profiles || []).find((p) => p.user_id === row.id);
      out.vet_profiles = profile ? { ...profile } : null;
    }
    return out;
  };

  const readColumn = (row, col) => {
    if (!col.includes('->')) return row[col];
    const parts = col.split(/(->>?)/);
    let value = row[parts[0]];
    let asText = false;
    for (let i = 1; i < parts.length; i += 2) {
      if (value === null || value === undefined || typeof value !== 'object') return null;
      value = value[parts[i + 1]];
      asText = parts[i] === '->>';
    }
    if (value === undefined || value === null) return null;
    return asText && typeof value !== 'string' ? JSON.stringify(value) : value;
  };

  // SQL ILIKE: % is any text, _ is any one character, NULL never matches.
  const ilike = (value, pattern) => !isNil(value) && new RegExp(`^${
    String(pattern).replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/%/g, '[^]*').replace(/_/g, '[^]')
  }$`, 'i').test(String(value));

  class Query {
    constructor(table) {
      this.table = table;
      this.op = 'select';
      this.filters = [];
      this.cols = '*';
      this.singleMode = null;
      this.lim = null;
      this.sorts = [];
      this.countMode = null;
      this.head = false;
      this.usedCols = [];
      this.rangeFrom = null;
    }

    use(c) { this.usedCols.push(String(c).split('->')[0]); }

    select(cols = '*', opts = {}) {
      this.cols = cols;
      if (opts.count) this.countMode = opts.count;
      if (opts.head) this.head = true;
      return this;
    }

    insert(payload) { this.op = 'insert'; this.payload = payload; return this; }
    upsert(payload, opts = {}) {
      this.op = 'insert';
      this.payload = payload;
      this.upsertOpts = { ignoreDuplicates: false, ...opts };
      return this;
    }
    update(payload) { this.op = 'update'; this.payload = payload; return this; }
    delete() { this.op = 'delete'; return this; }
    // Plain columns, or a PostgREST JSON path: `col->key->>leaf` (->> compares as text).
    eq(c, v) { this.use(c); this.filters.push((r) => readColumn(r, c) === v); return this; }
    in(c, vs) { this.use(c); this.filters.push((r) => vs.includes(r[c])); return this; }
    // Range / inequality filters: NULL never matches (SQL semantics).
    neq(c, v) { this.use(c); this.filters.push((r) => !isNil(r[c]) && r[c] !== v); return this; }
    gt(c, v) { this.use(c); this.filters.push((r) => !isNil(r[c]) && compare(r[c], v) > 0); return this; }
    gte(c, v) { this.use(c); this.filters.push((r) => !isNil(r[c]) && compare(r[c], v) >= 0); return this; }
    lt(c, v) { this.use(c); this.filters.push((r) => !isNil(r[c]) && compare(r[c], v) < 0); return this; }
    lte(c, v) { this.use(c); this.filters.push((r) => !isNil(r[c]) && compare(r[c], v) <= 0); return this; }
    ilike(c, v) { this.use(c); this.filters.push((r) => ilike(r[c], v)); return this; }
    is(c, v) { this.use(c); this.filters.push((r) => (v === null ? isNil(r[c]) : r[c] === v)); return this; }
    or(expr) {
      // The "col.eq.x,col.ilike.x%,col.in.(a,b),col.is.null" forms.
      const parts = expr.match(/[a-z_]+\.((?:eq|ilike)\.[^,]+|in\.\([^)]*\)|is\.null)/g) || [];
      const tests = parts.map((p) => {
        const [col, op, ...rest] = p.split('.');
        const val = rest.join('.');
        this.use(col);
        if (op === 'is') return (r) => isNil(r[col]);
        if (op === 'in') {
          const vs = val.replace(/^\(|\)$/g, '').split(',');
          return (r) => vs.includes(String(r[col]));
        }
        if (op === 'ilike') return (r) => ilike(r[col], val);
        return (r) => String(r[col]) === val;
      });
      this.filters.push((r) => tests.some((t) => t(r)));
      return this;
    }
    // Postgres default: NULLS LAST ascending, NULLS FIRST descending.
    order(c, { ascending = true, nullsFirst } = {}) {
      this.use(c);
      this.sorts.push({ c, ascending, nullsFirst: nullsFirst ?? !ascending });
      return this;
    }
    limit(n) { this.lim = n; return this; }
    range(from, to) { this.rangeFrom = from; this.lim = to - from + 1; return this; }
    maybeSingle() { this.singleMode = 'maybe'; return this; }
    single() { this.singleMode = 'one'; return this; }
    then(resolve, reject) {
      const wait = this.op === 'select' && hooks.selectDelayMs
        ? new Promise((r) => setTimeout(r, hooks.selectDelayMs))
        : Promise.resolve();
      return wait.then(() => this.exec()).then(resolve, reject);
    }

    /** A PostgREST-like error when the query touches a table/column that does not exist yet. */
    missingError() {
      const m = hooks.missing;
      if (!m) return null;
      if ((m.tables || []).includes(this.table)) {
        return { code: 'PGRST205', message: `Could not find the table 'public.${this.table}' in the schema cache` };
      }
      const gone = new Set((m.columns || {})[this.table] || []);
      if (!gone.size) return null;
      const payloadCols = (this.op === 'insert' || this.op === 'update')
        ? (Array.isArray(this.payload) ? this.payload : [this.payload]).flatMap((p) => Object.keys(p || {}))
        : [];
      const hitPayload = payloadCols.find((c) => gone.has(c));
      if (hitPayload) {
        return { code: 'PGRST204', message: `Could not find the '${hitPayload}' column of '${this.table}' in the schema cache` };
      }
      const hit = [...selectedColumns(this.cols), ...this.usedCols].find((c) => gone.has(c));
      return hit ? { code: '42703', message: `column ${this.table}.${hit} does not exist` } : null;
    }

    exec() {
      const rows = db[this.table];
      if (!rows) return { data: null, error: { message: `no table ${this.table}` } };
      const missing = this.missingError();
      if (missing) return { data: null, error: missing };
      const match = (r) => this.filters.every((f) => f(r));
      let out;

      if (this.op === 'insert') {
        if (hooks.insertError && hooks.insertError.table === this.table) {
          const { error } = hooks.insertError;
          hooks.insertError = null;
          return { data: null, error };
        }
        const items = (Array.isArray(this.payload) ? this.payload : [this.payload]).map((p) => ({
          id: crypto.randomUUID(),
          created_at: new Date().toISOString(),
          ...(UPDATED_AT_TRIGGER.has(this.table) ? { updated_at: new Date().toISOString() } : {}),
          // Round-trip through JSON like a jsonb column would.
          ...JSON.parse(JSON.stringify(p)),
        }));
        const mergeKey = this.upsertOpts && UPSERT_MERGE[this.table];
        if (mergeKey) {
          out = items.map((it) => {
            const existing = rows.find((r) => r[mergeKey] === it[mergeKey]);
            if (!existing) {
              rows.push(it);
              return it;
            }
            if (!this.upsertOpts.ignoreDuplicates) {
              const { id: _id, created_at: _c, ...fields } = it;
              Object.assign(existing, fields);
            }
            return existing;
          });
          out = out.map((r) => embed(this.table, r, this.cols));
          if (this.singleMode === 'one') {
            return out.length === 1 ? { data: out[0], error: null } : { data: null, error: { message: `expected 1 row, got ${out.length}`, code: 'PGRST116' } };
          }
          if (this.singleMode === 'maybe') return { data: out[0] || null, error: null };
          return { data: out, error: null };
        }
        const pk = PRIMARY_KEYS[this.table];
        if (pk && items.some((it) => rows.some((r) => r[pk] === it[pk]))) {
          return { data: null, error: { code: '23505', message: `duplicate key value violates unique constraint "${this.table}_pkey"` } };
        }
        rows.push(...items);
        out = items;
      } else if (this.op === 'update') {
        out = rows.filter(match);
        out.forEach((r) => {
          Object.assign(r, JSON.parse(JSON.stringify(this.payload)));
          if (UPDATED_AT_TRIGGER.has(this.table)) {
            lastTriggerMs = Math.max(Date.now(), lastTriggerMs + 1);
            r.updated_at = new Date(lastTriggerMs).toISOString();
          }
        });
        log.updates.push({ table: this.table, payload: JSON.parse(JSON.stringify(this.payload)), matched: out.length });
      } else if (this.op === 'delete') {
        out = rows.filter(match);
        db[this.table] = rows.filter((r) => !match(r));
      } else {
        const se = hooks.selectError;
        if (se && (Array.isArray(se.table) ? se.table.includes(this.table) : se.table === this.table)) {
          if (!se.persist) hooks.selectError = null;
          return { data: null, error: se.error };
        }
        log.selects.push({ table: this.table, cols: this.cols });
        out = rows.filter(match);
        if (this.countMode && this.head) return { data: null, count: out.length, error: null };
        if (this.sorts.length) {
          const fns = this.sorts.map(({ c, ascending, nullsFirst }) => (a, b) => {
            const an = isNil(a[c]);
            const bn = isNil(b[c]);
            if (an || bn) return an && bn ? 0 : (an ? -1 : 1) * (nullsFirst ? 1 : -1);
            return compare(a[c], b[c]) * (ascending ? 1 : -1);
          });
          out = [...out].sort((a, b) => {
            for (const f of fns) {
              const d = f(a, b);
              if (d) return d;
            }
            return 0;
          });
        }
        if (this.rangeFrom != null) out = out.slice(this.rangeFrom);
        if (this.lim != null) out = out.slice(0, this.lim);
      }

      out = out.map((r) => embed(this.table, r, this.cols));
      if (this.singleMode === 'one') {
        return out.length === 1
          ? { data: out[0], error: null }
          : { data: null, error: { message: `expected 1 row, got ${out.length}`, code: 'PGRST116' } };
      }
      if (this.singleMode === 'maybe') return { data: out[0] || null, error: null };
      return { data: out, error: null };
    }
  }

  const client = {
    from: (table) => new Query(table),
    auth: {
      getUser: async (token) => {
        log.getUser += 1;
        if (hooks.authError) return { data: { user: null }, error: hooks.authError };
        let id = String(token).startsWith('tok-') ? String(token).slice(4) : null;
        const parts = String(token).split('.');
        if (!id && parts.length === 3 && parts[2] === 'valid') {
          try {
            const payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
            if (!payload.exp || payload.exp * 1000 > Date.now()) id = payload.sub;
          } catch { /* not a JWT */ }
        }
        const user = id && db.users.find((u) => u.id === id);
        return user
          ? { data: { user: { id: user.id, email: user.email, user_metadata: user.user_metadata || {} } }, error: null }
          : { data: { user: null }, error: { message: 'invalid token', status: 401 } };
      },
    },
    storage: {
      from: () => ({
        upload: async (name, buffer, opts) => {
          // A slow storage upload lets overlapping requests interleave (tests).
          if (hooks.uploadDelayMs) await new Promise((r) => setTimeout(r, hooks.uploadDelayMs));
          if (hooks.uploadError) return { error: hooks.uploadError };
          log.uploads.push({ name, size: buffer.length, contentType: opts?.contentType });
          return { data: { path: name }, error: null };
        },
        getPublicUrl: (name) => ({
          data: { publicUrl: `https://fake.supabase.co/storage/v1/object/public/animal-rescue/${name}` },
        }),
        remove: async (paths) => {
          log.removed.push(...paths);
          return { data: paths, error: null };
        },
      }),
    },
  };

  return { client, db, log, hooks, reset };
}

module.exports = { createFake };
