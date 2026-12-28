// Background save queue for scans analysed on the phone (pure core).
//
// When the phone has produced a result, the screen shows it at once and the
// upload that stores it in the user's history (file + `device_result` /
// `device_ocr`) is queued here instead of being awaited. The queue:
//   - persists every entry (storage index + one key per entry) and a copy of
//     the scanned file (outside the picker's cache), so a scan survives an app
//     restart, offline use and cache cleanup;
//   - uploads one entry at a time, only for the signed-in user who made it;
//   - retries network failures, timeouts and 5xx with exponential backoff, and
//     gives up (status 'failed', kept for Retry / Discard) once an entry has
//     been failing for MAX_AGE_MS;
//   - honours a 429 ("slow down"): waits out Retry-After (plus jitter) without
//     counting it as a failed attempt, and pauses the whole queue of that user
//     meanwhile (the server's limit is per user, not per scan);
//   - paces uploads at least UPLOAD_MIN_GAP_MS apart while draining;
//   - keeps a vet report whose reading the backend refuses (400
//     INVALID_DEVICE_RESULT): it is sent once more as an unread report, which
//     can be read again or filled in by hand (a refused AI result is dropped);
//   - waits for a new sign-in after a 401, drops entries the backend refuses
//     for good (other 4xx: pet gone, file too large, unreadable file…);
//   - sends a client id (`client_scan_id`, the entry id) with every attempt,
//     so a retry of an upload that actually went through returns the saved
//     row instead of creating a second one (backend utils/clientScan.js).
//
// This file has no React Native imports (host-testable); services/scanSync.js
// wires it to AsyncStorage, expo-file-system, the API and AppState.

export const BACKOFF_MS = [5000, 15000, 60000, 5 * 60000, 15 * 60000, 60 * 60000];
export const MAX_AGE_MS = 7 * 24 * 3600 * 1000;
// Upper bound between two checks while the app is active (the "light interval").
export const TICK_MS = 60000;
// A successful network call elsewhere retries offline entries at most this often.
export const NUDGE_MIN_GAP_MS = 10000;
// While the app is active and a scan waits because the phone was offline, a
// cheap reachability check (deps.probe) runs this often; when the server is
// reachable again after a failed check, those scans are retried at once
// instead of waiting out their backoff (up to an hour).
export const PROBE_MS = 30000;
// Minimum time between the starts of two uploads (at most 5 per 10 s while
// draining a backlog; the backend allows 15 uploads per 10 s per user).
export const UPLOAD_MIN_GAP_MS = 2000;
// Never retry a rate-limited upload sooner than this, whatever Retry-After says.
export const RATE_LIMIT_MIN_WAIT_MS = 5000;
// Used when a 429 carries no Retry-After.
export const RATE_LIMIT_DEFAULT_WAIT_MS = 10000;
// Up to +20 % on top of Retry-After, so several phones don't come back in lockstep.
export const RATE_LIMIT_JITTER = 0.2;

// Shown for a scan whose result the backend refused (its own text is technical).
const REFUSED_MESSAGE = "This result wasn't accepted. Update the app and scan again.";

/** What is sent for a vet report the phone couldn't read: it is saved without details. */
export const unreadReport = (message) => ({
  error: 'no_text',
  code: 'NO_TEXT',
  message: message || "The text in this report couldn't be read.",
});

const STORAGE_PREFIX = 'scanSync:v1:';
export const INDEX_KEY = `${STORAGE_PREFIX}index`;
export const entryKey = (id) => `${STORAGE_PREFIX}entry:${id}`;
const RECENT_LIMIT = 30;

/** Backoff before retry number `attempts` (1-based). */
export const backoffFor = (attempts) => BACKOFF_MS[Math.max(0, Math.min(attempts, BACKOFF_MS.length) - 1)];

/** RFC 4122 v4 UUID (crypto.getRandomValues when available). */
export const newClientId = (randomBytes) => {
  let bytes = null;
  try {
    if (randomBytes) bytes = randomBytes(16);
    else if (globalThis.crypto && typeof globalThis.crypto.getRandomValues === 'function') {
      bytes = globalThis.crypto.getRandomValues(new Uint8Array(16));
    }
  } catch {
    bytes = null;
  }
  if (!bytes) {
    bytes = new Uint8Array(16);
    for (let i = 0; i < 16; i += 1) bytes[i] = Math.floor(Math.random() * 256);
  }
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
};

// Retry-After of a 429 in ms: err.retryAfterMs (set by the API layer), else
// the body's retryAfter (seconds), else RATE_LIMIT_DEFAULT_WAIT_MS.
const retryAfterOf = (err, data) => {
  if (Number.isFinite(err?.retryAfterMs) && err.retryAfterMs > 0) return err.retryAfterMs;
  const s = Number(data && typeof data === 'object' ? data.retryAfter : NaN);
  if (Number.isFinite(s) && s > 0) return s * 1000;
  return RATE_LIMIT_DEFAULT_WAIT_MS;
};

/**
 * What to do after a failed upload. Works for both error shapes the app's API
 * layer throws (aiUpload: err.response.{status,data}; axiosClient: err.status /
 * err.data).
 *   retry     no response (offline, timeout), 408, 429 (with retryAfterMs and
 *             rateLimited: true), 5xx
 *   refused   400 INVALID_DEVICE_RESULT: the result itself, not the file, was refused
 *   auth      401 (the API layer already tried a token refresh)
 *   drop      any other 4xx (403/404 pet gone, 413 too large, 400/422 bad file…)
 */
export const classifySaveError = (err) => {
  const status = err?.response?.status ?? err?.status ?? null;
  const data = err?.response?.data ?? err?.data ?? null;
  const code = data && typeof data === 'object' && data.code ? String(data.code).toUpperCase() : null;
  const message = String((data && typeof data === 'object' && data.message) || err?.message || 'Upload failed');
  // The API layer stopped because another user signed in meanwhile (it never
  // sends a scan with someone else's session): wait for the owner's sign-in.
  if (err?.userChanged) return { kind: 'auth', network: false, status: null, code: 'USER_CHANGED', message };
  if (!status || typeof status !== 'number') {
    // A timeout means the server was reachable but slow: a reachability check
    // succeeding says nothing about it, so it only waits out its backoff.
    const timeout = Boolean(err?.isTimeout || err?.code === 'ECONNABORTED' || /timed? ?out|too long/i.test(message));
    return { kind: 'retry', network: true, timeout, status: null, code, message };
  }
  if (status === 400 && code === 'INVALID_DEVICE_RESULT') return { kind: 'refused', network: false, status, code, message };
  if (status === 401) return { kind: 'auth', network: false, status, code, message };
  if (status === 429) {
    return {
      kind: 'retry', network: false, status, code, message, rateLimited: true, retryAfterMs: retryAfterOf(err, data),
    };
  }
  if (status === 408 || status >= 500) return { kind: 'retry', network: false, status, code, message };
  return { kind: 'drop', network: false, status, code, message };
};

/**
 * One state for the UI, from an entry (still queued) and/or its outcome
 * (finished in this session):
 *   saving | offline (retrying later) | auth (waits for sign-in) | failed (gave up)
 *   | saved | dropped (refused by the backend) | discarded | null (unknown)
 */
export const describeSaveState = (entry, outcome) => {
  if (outcome?.status === 'saved') return 'saved';
  if (outcome?.status === 'dropped') return 'dropped';
  if (outcome?.status === 'discarded') return 'discarded';
  if (!entry) return null;
  if (entry.status === 'failed') return 'failed';
  if (entry.status === 'saving') return 'saving';
  if (entry.waitingForAuth) return 'auth';
  // Asked to slow down: still on its way, nothing for the user to do.
  if (entry.lastError?.rateLimited) return 'saving';
  if (entry.lastError) return 'offline';
  return 'saving';
};

const pick = (obj, keys) => {
  const out = {};
  keys.forEach((k) => { if (obj[k] !== undefined) out[k] = obj[k]; });
  return out;
};

const toPercent = (value) => {
  const n = Number(value);
  if (value == null || !Number.isFinite(n)) return null;
  return Math.round(Math.max(0, Math.min(100, n <= 1 ? n * 100 : n)) * 100) / 100;
};

const isIsoDate = (v) => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v)
  && !Number.isNaN(new Date(`${v}T00:00:00Z`).getTime())
  && new Date(`${v}T00:00:00Z`).toISOString().slice(0, 10) === v;

/**
 * A queued AI scan shaped like an /ai/predictions row, for history lists
 * ("Waiting to sync" items). The scanned image is the local copy.
 */
export const toPendingPrediction = (entry) => {
  const result = entry.payload && typeof entry.payload === 'object' ? { ...entry.payload, engine: 'device' } : null;
  return {
    id: `pending:${entry.id}`,
    pending: true,
    scanId: entry.id,
    syncState: describeSaveState(entry, null),
    prediction_type: entry.meta?.predictionType || null,
    pet_id: entry.fields?.pet_id || null,
    user_id: entry.userId,
    result,
    confidence: toPercent(result?.confidence),
    input_url: entry.file?.uri || null,
    created_at: new Date(entry.createdAt).toISOString(),
  };
};

/**
 * A queued OCR upload shaped like a medical_records row (what the backend
 * will store: same prefill and _meta), for the records list and the detail
 * screen while it syncs.
 */
export const toPendingRecord = (entry) => {
  const p = entry.payload && typeof entry.payload === 'object' ? entry.payload : {};
  const failed = 'error' in p || !p.text && !p.structured;
  const structured = !failed && p.structured && typeof p.structured === 'object' ? p.structured : {};
  const f = entry.fields || {};
  const petName = entry.meta?.petName || null;
  return {
    id: null,
    pending: true,
    scanId: entry.id,
    syncState: describeSaveState(entry, null),
    pet_id: f.pet_id || null,
    pet: f.pet_id && petName ? { id: f.pet_id, name: petName } : null,
    user_id: entry.userId,
    record_type: (f.record_type && String(f.record_type).trim().slice(0, 100)) || 'Other',
    vet_name: (f.vet_name && String(f.vet_name).trim().slice(0, 255))
      || (structured.vet_name ? String(structured.vet_name).slice(0, 255) : null),
    visit_date: f.visit_date || (isIsoDate(structured.visit_date) ? structured.visit_date : null),
    summary: failed ? null : p.summary || null,
    extracted_text: failed ? null : p.text || '',
    structured_data: failed
      ? {}
      : { ...structured, _meta: { confidence: p.confidence ?? null, pages: p.pages ?? null, engine: 'device' } },
    ocr_status: failed ? 'failed' : 'completed',
    ocr_message: failed ? p.message || null : null,
    document_url: null,
    local_uri: entry.file?.uri || null,
    file_type: entry.file?.type || null,
    created_at: new Date(entry.createdAt).toISOString(),
  };
};

/**
 * @param {object} deps
 * @param {{getItem, setItem, removeItem}} deps.storage   AsyncStorage-like
 * @param {{persist?: (uri, id, name) => {uri, size?}, remove?: (uri) => void, exists?: (uri) => boolean,
 *   list?: () => Array<{name, uri}>, resolve?: (uri) => string}} [deps.files]   list: the copies on
 *   disk (orphan clean-up); resolve: a stored copy's uri in the current app container
 * @param {Record<string, (form, ctx) => Promise<{data}>>} deps.uploaders   endpoint key → API call;
 *   ctx = { userId, isCurrentUser() }: the call must not send (or re-send after a
 *   token refresh / network retry) once isCurrentUser() is false.
 * @param {() => FormData} [deps.makeForm]
 * @param {() => number} [deps.now]
 * @param {{setTimeout, clearTimeout}} [deps.timers]
 * @param {(entry, data) => any} [deps.onSaved]   e.g. cache invalidation
 * @param {(...args) => void} [deps.log]
 * @param {() => string} [deps.newId]
 * @param {() => Promise<boolean>} [deps.probe]   cheap "is the server reachable?" check
 *   (e.g. GET /health), used every PROBE_MS while scans wait because the phone was offline
 * @param {() => number} [deps.random]   0..1 (jitter after a 429)
 * @param {number} [deps.minGapMs]   pacing between upload starts (UPLOAD_MIN_GAP_MS)
 */
export function createScanQueue({
  storage,
  files = {},
  uploaders,
  makeForm = () => new FormData(),
  now = () => Date.now(),
  timers = { setTimeout: (fn, ms) => setTimeout(fn, ms), clearTimeout: (t) => clearTimeout(t) },
  onSaved,
  log = () => {},
  newId = () => newClientId(),
  probe = null,
  random = Math.random,
  minGapMs = UPLOAD_MIN_GAP_MS,
} = {}) {
  const entries = new Map(); // id -> entry (in insertion order = oldest first)
  const outcomes = new Map(); // id -> { status: 'saved'|'dropped'|'discarded', data?, message?, entry }
  const waiters = new Map(); // id -> [resolve]
  const listeners = new Set();
  let loadPromise = null;
  let activeUser = null;
  let appActive = true;
  let current = null; // the processing pass in progress
  let rerun = false;
  let timer = null;
  let lastNudge = -Infinity;
  let lastProbe = -Infinity;
  let lastProbeFail = -Infinity; // when a reachability check last failed
  let probing = false;
  let lastUploadAt = -Infinity; // start of the last upload (pacing)
  // userId -> time before which none of that user's scans is sent (after a 429).
  const pauses = new Map();
  // Ids the user just tapped "Retry" on: sent first, and as the user's own
  // request (not background), so the API layer's 429 cooldown doesn't answer
  // it locally. Memory only: after a restart they are ordinary queued scans.
  const manualRetries = new Set();
  let writeChain = Promise.resolve();
  let snapshot = Object.freeze([]);

  // ── persistence ────────────────────────────────────────────────────────────
  const chain = (fn) => {
    writeChain = writeChain.then(fn).catch((err) => log('[scanSync] storage write failed:', err?.message || err));
    return writeChain;
  };
  const stored = (e) => pick(e, [
    'id', 'userId', 'kind', 'endpoint', 'fileField', 'fields', 'resultField', 'payload', 'file',
    'meta', 'createdAt', 'retryFrom', 'attempts', 'nextAttemptAt', 'lastError', 'status', 'waitingForAuth', 'prepared',
  ]);
  const writeIndex = () => chain(async () => {
    await load();
    await storage.setItem(INDEX_KEY, JSON.stringify([...entries.keys()]));
  });
  const writeEntry = (e) => chain(async () => {
    await load();
    if (!entries.has(e.id)) return;
    await storage.setItem(entryKey(e.id), JSON.stringify(stored(entries.get(e.id))));
  });
  const deleteStored = (id) => chain(async () => {
    await load();
    await storage.removeItem(entryKey(id));
    await storage.setItem(INDEX_KEY, JSON.stringify([...entries.keys()]));
  });

  const load = () => {
    if (!loadPromise) {
      loadPromise = (async () => {
        let complete = true; // every stored entry was read (safe to clean up orphan copies)
        try {
          const raw = await storage.getItem(INDEX_KEY);
          const ids = raw ? JSON.parse(raw) : [];
          for (const id of Array.isArray(ids) ? ids : []) {
            if (entries.has(id)) continue;
            try {
              const e = JSON.parse(await storage.getItem(entryKey(id)));
              if (!e || e.id !== id || !e.userId || !e.endpoint) continue;
              // The app was closed mid-upload: try again (the client id makes it safe).
              if (e.status === 'saving') e.status = 'pending';
              // iOS moves the app's container on updates: re-point the copy
              // at the current documents folder.
              if (e.file?.copied && e.file.uri && files.resolve) {
                try {
                  const uri = files.resolve(e.file.uri);
                  if (uri) e.file = { ...e.file, uri };
                } catch (err) {
                  log('[scanSync] could not resolve', e.file.uri, err?.message || err);
                }
              }
              e.prepared = true;
              entries.set(id, e);
            } catch (err) {
              complete = false;
              log('[scanSync] skipping unreadable entry', id, err?.message || err);
            }
          }
        } catch (err) {
          complete = false;
          log('[scanSync] could not read the queue:', err?.message || err);
        }
        if (complete) sweepOrphans();
        // A 429 pause outlives an app restart (entries keep their retryAt).
        entries.forEach((e) => {
          if (e.lastError?.rateLimited && e.lastError.retryAt) pauseUser(e.userId, e.lastError.retryAt);
        });
        // Oldest first.
        const sorted = [...entries.values()].sort((a, b) => a.createdAt - b.createdAt);
        entries.clear();
        sorted.forEach((e) => entries.set(e.id, e));
        rebuild();
        emit({ type: 'loaded' });
      })();
    }
    return loadPromise;
  };

  // ── events ─────────────────────────────────────────────────────────────────
  const rebuild = () => {
    snapshot = Object.freeze([...entries.values()].reverse().map((e) => Object.freeze({ ...e })));
  };
  const emit = (event) => {
    listeners.forEach((fn) => {
      try { fn(event); } catch (err) { log('[scanSync] listener error', err?.message || err); }
    });
  };
  const changed = (e, type = 'change') => {
    rebuild();
    emit({ type, id: e?.id, entry: e ? { ...e } : null });
  };
  const finish = (id, outcome) => {
    outcomes.set(id, outcome);
    if (outcomes.size > RECENT_LIMIT) outcomes.delete(outcomes.keys().next().value);
    const list = waiters.get(id) || [];
    waiters.delete(id);
    list.forEach((resolve) => resolve(outcome));
  };

  const update = (e, patch) => {
    Object.assign(e, patch);
    writeEntry(e);
    changed(e);
  };

  const removeFile = (e) => {
    if (e.file?.copied && e.file.uri && files.remove) {
      try { files.remove(e.file.uri); } catch (err) { log('[scanSync] could not delete', e.file.uri, err?.message || err); }
    }
  };

  // Copies left behind by an entry that never got stored (app killed between
  // the copy and the first write) or whose stored entry was lost. Copies are
  // named <entry id>.<ext>; anything else in the folder is left alone.
  const UUID_NAME = /^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(\.[a-z0-9]{1,8})?$/i;
  const sweepOrphans = () => {
    if (!files.list || !files.remove) return;
    try {
      (files.list() || []).forEach(({ name, uri }) => {
        const m = UUID_NAME.exec(String(name || ''));
        if (!m || entries.has(m[1]) || !uri) return;
        log('[scanSync] removing orphan copy', name);
        try { files.remove(uri); } catch (err) { log('[scanSync] could not delete', uri, err?.message || err); }
      });
    } catch (err) {
      log('[scanSync] could not list the copies:', err?.message || err);
    }
  };

  const remove = (e, outcome, type) => {
    removeFile(e);
    entries.delete(e.id);
    deleteStored(e.id);
    rebuild();
    finish(e.id, { ...outcome, entry: { ...e } });
    emit({ type, id: e.id, entry: { ...e }, ...outcome });
  };

  const drop = (e, reason, message, status = null) => {
    log(`[scanSync] dropped ${e.kind} scan ${e.id} (${reason}): ${message}`);
    remove(e, { status: 'dropped', reason, message, httpStatus: status }, 'dropped');
  };

  // ── scheduling ─────────────────────────────────────────────────────────────
  const clearTimer = () => {
    if (timer) timers.clearTimeout(timer);
    timer = null;
  };
  const isDueCandidate = (e) => e.userId === activeUser && e.status === 'pending' && !e.waitingForAuth && e.prepared;

  function pauseUser(userId, until) {
    if (userId && until > (pauses.get(userId) || 0)) pauses.set(userId, until);
  }
  // Earliest time the next upload may start: after the signed-in user's 429
  // pause and UPLOAD_MIN_GAP_MS after the previous upload started.
  const gateAt = () => Math.max(lastUploadAt + minGapMs, (activeUser && pauses.get(activeUser)) || 0);
  // A wake-up (foreground, nudge, retryAll, sign-in) never moves a scan before
  // the time a 429 asked it to wait until.
  const wakeAt = (e, t) => {
    const retryAt = e.lastError?.retryAt;
    return Number.isFinite(retryAt) && retryAt > t ? Math.max(e.nextAttemptAt || 0, retryAt) : t;
  };

  // Scans waiting out a backoff because the phone was offline (not slow).
  const offlineWaiting = (t = now()) => [...entries.values()].filter((e) => isDueCandidate(e)
    && e.lastError?.network && !e.lastError.timeout && (e.nextAttemptAt || 0) > t);
  // Retry them now. byProbe: only those that failed before the last failed
  // reachability check (so a server that answers /health but keeps failing
  // uploads isn't hammered every PROBE_MS; backoff and nudges still apply).
  const wakeOffline = (t, byProbe = false) => {
    let touched = false;
    offlineWaiting(t).forEach((e) => {
      if (byProbe && !((e.lastError.at ?? 0) <= lastProbeFail)) return;
      e.nextAttemptAt = t;
      touched = true;
    });
    return touched;
  };
  const probeDue = (t) => Boolean(probe) && appActive && Boolean(activeUser) && !probing
    && t - lastProbe >= PROBE_MS && offlineWaiting(t).length > 0;

  const runProbe = () => {
    probing = true;
    lastProbe = now();
    Promise.resolve()
      .then(() => probe())
      .then((ok) => Boolean(ok), () => false)
      .then((ok) => {
        const t = now();
        if (!ok) lastProbeFail = t;
        else if (wakeOffline(t, true)) log('[scanSync] server reachable again; retrying offline scans now');
      })
      .finally(() => {
        probing = false;
        if (appActive) run();
      });
  };

  const schedule = (delay) => {
    clearTimer();
    timer = timers.setTimeout(() => {
      timer = null;
      if (probeDue(now())) runProbe();
      else run();
    }, Math.max(0, delay));
  };
  const kick = () => schedule(0);

  const scheduleNext = () => {
    if (!activeUser || !appActive) {
      clearTimer();
      return;
    }
    const waiting = [...entries.values()].filter(isDueCandidate);
    if (!waiting.length) {
      clearTimer();
      return;
    }
    const t = now();
    const soonest = Math.max(Math.min(...waiting.map((e) => e.nextAttemptAt || 0)), gateAt());
    let delay = Math.min(TICK_MS, Math.max(0, soonest - t));
    if (probe && offlineWaiting(t).length) delay = Math.min(delay, Math.max(0, lastProbe + PROBE_MS - t));
    schedule(delay);
  };

  const nextDue = () => {
    const t = now();
    if (t < gateAt()) return null;
    for (const id of manualRetries) {
      const e = entries.get(id);
      if (!e || !isDueCandidate(e)) manualRetries.delete(id);
      else if ((e.nextAttemptAt || 0) <= t) return e;
    }
    for (const e of entries.values()) {
      if (isDueCandidate(e) && (e.nextAttemptAt || 0) <= t) return e;
    }
    return null;
  };

  // One processing pass at a time; uploads run strictly one after another.
  const run = () => {
    if (current) {
      rerun = true;
      return current;
    }
    current = (async () => {
      try {
        await load();
        for (;;) {
          rerun = false;
          if (!activeUser) break;
          const e = nextDue();
          if (!e) break;
          // eslint-disable-next-line no-await-in-loop
          await attempt(e);
        }
      } catch (err) {
        log('[scanSync] processing error:', err?.message || err);
      }
    })().finally(() => {
      current = null;
      if (rerun) {
        rerun = false;
        kick();
      } else {
        scheduleNext();
      }
    });
    return current;
  };

  // ── one upload ─────────────────────────────────────────────────────────────
  const buildForm = (e) => {
    const form = makeForm();
    form.append(e.fileField, { uri: e.file.uri, name: e.file.name, type: e.file.type });
    Object.entries(e.fields || {}).forEach(([k, v]) => {
      if (v !== undefined && v !== null && v !== '') form.append(k, String(v));
    });
    if (e.payload != null && e.resultField) {
      form.append(e.resultField, JSON.stringify(e.payload));
    }
    form.append('client_scan_id', e.id);
    return form;
  };

  const attempt = async (e) => {
    const upload = uploaders[e.endpoint];
    if (typeof upload !== 'function') {
      drop(e, 'unknown_endpoint', `No uploader for ${e.endpoint}`);
      return;
    }
    if (files.exists && e.file?.uri) {
      let present = true;
      try { present = files.exists(e.file.uri); } catch { present = true; }
      if (!present) {
        drop(e, 'file_missing', 'The scanned file is no longer on this device.');
        return;
      }
    }
    // Never send one user's scan with another user's session.
    if (activeUser !== e.userId) return;

    update(e, { status: 'saving' });
    lastUploadAt = now();
    let response;
    let error;
    const owner = e.userId;
    try {
      const manual = manualRetries.delete(e.id);
      response = await upload(buildForm(e), { userId: owner, isCurrentUser: () => activeUser === owner, background: !manual });
    } catch (err) {
      error = err || new Error('Upload failed');
    }

    const cur = entries.get(e.id);
    if (!cur) {
      // Discarded meanwhile (only allowed when not saving) - nothing to update.
      return;
    }
    if (!error) {
      const data = response?.data ?? null;
      try {
        await onSaved?.(cur, data);
      } catch (err) {
        log('[scanSync] onSaved failed:', err?.message || err);
      }
      remove(cur, { status: 'saved', data }, 'saved');
      return;
    }

    const c = classifySaveError(error);
    const lastError = {
      message: c.message, status: c.status, code: c.code, network: c.network, timeout: Boolean(c.timeout), at: now(),
    };
    if (c.kind === 'refused') {
      log(`[scanSync] backend refused the result of ${cur.id}: ${c.message}`);
      if (cur.kind === 'ocr' && cur.payload && !('error' in cur.payload)) {
        update(cur, { status: 'pending', payload: unreadReport(), nextAttemptAt: now(), lastError: null });
        return;
      }
      drop(cur, 'rejected', REFUSED_MESSAGE, c.status);
      return;
    }
    if (c.kind === 'auth') {
      update(cur, { status: 'pending', waitingForAuth: true, lastError });
      return;
    }
    if (c.kind === 'retry' && c.rateLimited) {
      // The server asked this user to slow down: not a failure of this scan.
      // Wait Retry-After (+ jitter), without growing the backoff, and hold
      // every other scan of the user back until then too.
      if (now() - (cur.retryFrom || cur.createdAt) >= MAX_AGE_MS) {
        log(`[scanSync] giving up on ${cur.id}: ${c.message}`);
        update(cur, { status: 'failed', lastError: { ...lastError, rateLimited: true, gaveUp: true } });
        emit({ type: 'failed', id: cur.id, entry: { ...cur } });
        return;
      }
      const r = Math.min(1, Math.max(0, Number(random()) || 0));
      const retryAt = now() + Math.round(Math.max(c.retryAfterMs, RATE_LIMIT_MIN_WAIT_MS) * (1 + RATE_LIMIT_JITTER * r));
      pauseUser(owner, retryAt);
      log(`[scanSync] rate limited; next upload in ${Math.round((retryAt - now()) / 1000)} s`);
      update(cur, { status: 'pending', nextAttemptAt: retryAt, lastError: { ...lastError, rateLimited: true, retryAt } });
      return;
    }
    if (c.kind === 'retry') {
      const attempts = (cur.attempts || 0) + 1;
      if (now() - (cur.retryFrom || cur.createdAt) >= MAX_AGE_MS) {
        log(`[scanSync] giving up on ${cur.id} after ${attempts} attempts: ${c.message}`);
        update(cur, { status: 'failed', attempts, lastError: { ...lastError, gaveUp: true } });
        emit({ type: 'failed', id: cur.id, entry: { ...cur } });
        return;
      }
      update(cur, { status: 'pending', attempts, nextAttemptAt: now() + backoffFor(attempts), lastError });
      // Check reachability right away: if the phone is offline that check
      // fails too, and the next one that succeeds retries this scan at once.
      if (c.network && !c.timeout) lastProbe = -Infinity;
      return;
    }
    drop(cur, c.status === 413 ? 'too_large' : c.status === 403 || c.status === 404 ? 'not_found' : 'rejected', c.message, c.status);
  };

  // Copy the picked file out of the picker's cache before the first attempt.
  const prepare = (id) => {
    const e = entries.get(id);
    if (!e) return;
    if (files.persist && e.file?.uri && !e.file.copied) {
      try {
        const copy = files.persist(e.file.uri, e.id, e.file.name);
        if (copy?.uri) {
          e.file = { ...e.file, original: e.file.uri, uri: copy.uri, copied: true, size: copy.size ?? e.file.size };
        }
      } catch (err) {
        log('[scanSync] could not copy the scanned file, using the original:', err?.message || err);
      }
    }
    e.prepared = true;
    writeEntry(e);
    writeIndex();
    changed(e);
    run();
  };

  // ── public API ─────────────────────────────────────────────────────────────
  const api = {
    /** Load persisted entries (idempotent). */
    init: () => load(),

    /** Signed-in user (null when signed out). Also an auth event: retries entries waiting for a sign-in. */
    setUser(userId) {
      const next = userId ? String(userId) : null;
      const switched = next !== activeUser;
      activeUser = next;
      if (!activeUser) {
        clearTimer();
        rebuild();
        emit({ type: 'user' });
        return;
      }
      load().then(() => {
        if (activeUser !== next) return;
        const t = now();
        let touched = false;
        entries.forEach((e) => {
          if (e.userId !== next || e.status !== 'pending') return;
          if (e.waitingForAuth || (switched && e.lastError)) {
            e.waitingForAuth = false;
            e.nextAttemptAt = wakeAt(e, t);
            writeEntry(e);
            touched = true;
          }
        });
        rebuild();
        emit({ type: 'user' });
        if (touched || switched) kick();
      });
    },

    getUser: () => activeUser,
    canEnqueue: () => Boolean(activeUser),

    /** App foreground / background (AppState). Coming back retries now. */
    setAppActive(active) {
      appActive = Boolean(active);
      if (!appActive) {
        clearTimer();
        return;
      }
      const t = now();
      entries.forEach((e) => {
        if (e.userId === activeUser && e.status === 'pending' && e.lastError && !e.waitingForAuth) e.nextAttemptAt = wakeAt(e, t);
      });
      kick();
    },

    /** A request elsewhere just succeeded: the network is back, retry offline entries (throttled). */
    nudge() {
      const t = now();
      if (!appActive || t - lastNudge < NUDGE_MIN_GAP_MS || current) return;
      let touched = false;
      entries.forEach((e) => {
        if (e.userId === activeUser && e.status === 'pending' && e.lastError?.network && (e.nextAttemptAt || 0) > t
          && wakeAt(e, t) === t) {
          e.nextAttemptAt = t;
          touched = true;
        }
      });
      if (touched) {
        lastNudge = t;
        kick();
      }
    },

    /**
     * Queue a save. Returns at once: { id, status: 'pending', promise }.
     * promise resolves with the outcome ({ status: 'saved', data } | dropped | discarded).
     */
    enqueue({
      userId = activeUser, kind = 'ai', endpoint, fileField, file, fields = {}, resultField = 'device_result', payload = null, meta = {},
    }) {
      if (!userId) throw new Error('scanSync: nobody is signed in');
      if (typeof uploaders[endpoint] !== 'function') throw new Error(`scanSync: unknown endpoint ${endpoint}`);
      if (!file?.uri || !fileField) throw new Error('scanSync: a file is required');
      const t = now();
      const id = newId();
      const cleanFields = {};
      Object.entries(fields || {}).forEach(([k, v]) => {
        if (v !== undefined && v !== null && v !== '') cleanFields[k] = String(v);
      });
      const e = {
        id,
        userId: String(userId),
        kind,
        endpoint,
        fileField,
        fields: cleanFields,
        resultField,
        payload,
        file: { uri: file.uri, name: file.name || 'upload', type: file.type || 'application/octet-stream', size: file.size ?? null },
        meta: meta || {},
        createdAt: t,
        retryFrom: t,
        attempts: 0,
        nextAttemptAt: t,
        lastError: null,
        status: 'pending',
        waitingForAuth: false,
        prepared: false,
      };
      entries.set(id, e);
      changed(e, 'enqueued');
      const promise = api.waitFor(id);
      // After the caller has rendered the result: copy the file, persist, upload.
      timers.setTimeout(() => prepare(id), 0);
      return { id, status: 'pending', promise };
    },

    /**
     * Try one entry again now (also revives a 'failed' one). The user's own
     * "Retry" may go before a 429's Retry-After; another 429 reschedules it.
     */
    retry(id) {
      const e = entries.get(id);
      if (!e || e.status === 'saving') return false;
      const t = now();
      pauses.delete(e.userId);
      manualRetries.add(id);
      update(e, { status: 'pending', nextAttemptAt: t, retryFrom: t, waitingForAuth: false });
      kick();
      return true;
    },

    /** Try every entry of the signed-in user now (a 429's Retry-After still applies). */
    retryAll() {
      const t = now();
      let n = 0;
      entries.forEach((e) => {
        if (e.userId !== activeUser || e.status === 'saving') return;
        // Like retry(id): also tries an entry that waited for a sign-in (the
        // owner is signed in now; the 401 may have been a one-off).
        Object.assign(e, {
          status: 'pending', nextAttemptAt: wakeAt(e, t), retryFrom: e.status === 'failed' ? t : e.retryFrom, waitingForAuth: false,
        });
        writeEntry(e);
        n += 1;
      });
      if (n) {
        changed(null);
        kick();
      }
      return n;
    },

    /** Delete a queued scan without saving it (not while it is uploading). */
    discard(id) {
      const e = entries.get(id);
      if (!e || e.status === 'saving') return false;
      remove(e, { status: 'discarded' }, 'discarded');
      return true;
    },

    /** Entries of the signed-in user (newest first). filter: { kind, petId, endpointPrefix } */
    list({ kind, petId, all = false } = {}) {
      return snapshot.filter((e) => (all || e.userId === activeUser)
        && (!kind || e.kind === kind)
        && (!petId || e.fields?.pet_id === String(petId)));
    },
    get: (id) => snapshot.find((e) => e.id === id) || null,
    /** Final outcome of an entry that finished in this session, or null. */
    getOutcome: (id) => outcomes.get(id) || null,
    waitFor(id) {
      if (outcomes.has(id)) return Promise.resolve(outcomes.get(id));
      if (!entries.has(id)) return Promise.resolve({ status: 'unknown' });
      return new Promise((resolve) => {
        const list = waiters.get(id) || [];
        list.push(resolve);
        waiters.set(id, list);
      });
    },
    /** listener(event): { type: enqueued|change|saved|dropped|discarded|failed|loaded|user, id, entry, data? } */
    subscribe(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    /** Frozen list of every entry (newest first); a new array after each change. */
    getSnapshot: () => snapshot,
    /** Process due entries now (e.g. tests, "Retry now"). Resolves when idle. */
    flush: async () => {
      do {
        // eslint-disable-next-line no-await-in-loop
        await run();
        // eslint-disable-next-line no-await-in-loop
        await writeChain;
      } while (current || nextDue());
    },
    /** Waits for pending storage writes (tests). */
    settled: () => writeChain,
  };
  return api;
}
