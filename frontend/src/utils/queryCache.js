/**
 * queryCache.js — small stale-while-revalidate cache for read-heavy screens.
 *
 * - In memory (instant on re-mount) + AsyncStorage (instant after app restart).
 * - Every entry is namespaced by the signed-in user id (`setQueryCacheScope`),
 *   and everything is wiped on logout / user switch (`clearQueryCache`).
 * - Concurrent identical requests share one promise.
 * - `invalidateQueries(prefix)` marks matching entries stale, drops their
 *   persisted copy and tells mounted screens to refetch.
 * - A response that started before a logout or an invalidation is never
 *   written back (it may describe the pre-mutation / previous-user state).
 * - After a 429 ("slow down") the entry keeps `retryAt`: until then, non-forced
 *   fetches (mount / focus / invalidation refetch) serve the cached data and
 *   send nothing; forced ones (pull-to-refresh, Retry button) still go out.
 *
 * Keys are arrays, e.g. ['vets', ''] or ['appointments', { scope: 'past' }].
 * A prefix (['vets'] or 'vets') matches every key that starts with it.
 *
 * Fetchers must resolve to plain JSON-serialisable data (not axios responses).
 */
import AsyncStorage from '@react-native-async-storage/async-storage';
import { getRetryAfterMs, isRateLimited } from './rateLimit';

const STORAGE_PREFIX = 'qc:v1:';
// A persisted entry older than this is ignored (shown data would be too old).
const MAX_PERSISTED_AGE_MS = 7 * 24 * 3600 * 1000;
// Don't persist big payloads (Android AsyncStorage rows are limited).
const MAX_PERSIST_CHARS = 400_000;
// Memory entries without subscribers beyond this count are evicted (oldest first).
const MAX_MEMORY_ENTRIES = 150;

// Keys written by the older per-feature caches (petHealthCache /
// nutritionCache before they moved onto this module); wiped on logout too.
const LEGACY_PREFIXES = ['pet_health_', 'nutrition_logs_', 'nutrition_summary_'];

export const DEFAULT_TTL_MS = 60_000;

let scope = 'anon';
// Bumped by clearQueryCache(): fetches started under an older generation are dropped.
let generation = 0;
let seqCounter = 0;
// Bumped by every invalidateQueries(); a storage read that spans one is discarded.
let invalidationEpoch = 0;

/** fullKey -> entry. Entries are immutable; every change replaces the object. */
const memory = new Map();
/** fullKey -> { promise, seq, gen } */
const inflight = new Map();
/** fullKey -> Set<() => void> */
const listeners = new Map();
/** fullKey -> Promise (AsyncStorage read in progress) */
const hydrating = new Map();
/** fullKey -> true once storage has been checked in this session/scope */
const hydrated = new Set();

const EMPTY = Object.freeze({
  data: undefined,
  hasData: false,
  updatedAt: 0,
  error: null,
  fetching: false,
  invalidation: 0,
  // fetch seq numbers <= this were started before the last invalidation
  minSeq: 0,
  // after a 429: no non-forced fetch before this time (ms epoch)
  retryAt: 0,
});

// ── keys ──────────────────────────────────────────────────────────────────────

const stableStringify = (value) => {
  if (value === null || typeof value !== 'object') return JSON.stringify(value ?? null);
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
  const keys = Object.keys(value)
    .filter((k) => value[k] !== undefined)
    .sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${stableStringify(value[k])}`).join(',')}}`;
};

/** ['vets', { q: 'a' }] -> 'vets|{"q":"a"}' */
export const serializeKey = (key) => {
  const parts = Array.isArray(key) ? key : [key];
  return parts
    .map((p) => (p !== null && typeof p === 'object' ? stableStringify(p) : String(p ?? '')))
    .join('|');
};

const fullKeyOf = (keyStr) => `${scope}::${keyStr}`;
const storageKeyOf = (keyStr) => `${STORAGE_PREFIX}${scope}:${keyStr}`;
const keyStrOfFull = (fullKey) => fullKey.slice(fullKey.indexOf('::') + 2);

const matchesPrefix = (keyStr, prefixStr) =>
  keyStr === prefixStr || keyStr.startsWith(`${prefixStr}|`);

// ── store ─────────────────────────────────────────────────────────────────────

const notify = (fullKey) => {
  const set = listeners.get(fullKey);
  if (set) set.forEach((fn) => { try { fn(); } catch (_e) { /* listener errors are not ours */ } });
};

const setEntry = (fullKey, patch) => {
  const prev = memory.get(fullKey) || EMPTY;
  const next = { ...prev, ...patch };
  memory.delete(fullKey); // re-insert → Map order doubles as LRU order
  memory.set(fullKey, next);
  notify(fullKey);
  return next;
};

const trimMemory = () => {
  if (memory.size <= MAX_MEMORY_ENTRIES) return;
  for (const key of memory.keys()) {
    if (memory.size <= MAX_MEMORY_ENTRIES) break;
    if (!listeners.get(key)?.size && !inflight.has(key)) {
      memory.delete(key);
      hydrated.delete(key);
    }
  }
};

const persist = (keyStr, data, updatedAt) => {
  // Nothing is written to disk while signed out (e.g. a late response after
  // logout): disk entries must always belong to a user so logout can wipe them.
  if (scope === 'anon') return;
  let raw;
  try {
    raw = JSON.stringify({ data, updatedAt });
  } catch (_e) {
    return;
  }
  if (raw.length > MAX_PERSIST_CHARS) return;
  AsyncStorage.setItem(storageKeyOf(keyStr), raw).catch(() => {});
};

/** Current entry for a key (sync, memory only). */
export const getQueryEntry = (key) => memory.get(fullKeyOf(serializeKey(key))) || EMPTY;

/** Cached data for a key, or undefined. */
export const getQueryData = (key) => getQueryEntry(key).data;

/** Subscribe to changes of one key. Returns an unsubscribe function. */
export const subscribeQuery = (key, fn) => {
  const fullKey = fullKeyOf(serializeKey(key));
  let set = listeners.get(fullKey);
  if (!set) {
    set = new Set();
    listeners.set(fullKey, set);
  }
  set.add(fn);
  return () => {
    set.delete(fn);
    if (!set.size && listeners.get(fullKey) === set) listeners.delete(fullKey);
  };
};

/**
 * Load a persisted copy into memory (once per key per session). Never
 * overwrites newer in-memory data.
 */
export const hydrateQuery = (key) => {
  const keyStr = serializeKey(key);
  const fullKey = fullKeyOf(keyStr);
  if (hydrated.has(fullKey)) return Promise.resolve();
  if (hydrating.has(fullKey)) return hydrating.get(fullKey);
  const gen = generation;
  const epoch = invalidationEpoch;
  const p = AsyncStorage.getItem(storageKeyOf(keyStr))
    .then((raw) => {
      if (gen !== generation || epoch !== invalidationEpoch || !raw) return;
      const parsed = JSON.parse(raw);
      if (!parsed || typeof parsed.updatedAt !== 'number') return;
      if (Date.now() - parsed.updatedAt > MAX_PERSISTED_AGE_MS) {
        AsyncStorage.removeItem(storageKeyOf(keyStr)).catch(() => {});
        return;
      }
      const current = memory.get(fullKey);
      if (current?.hasData && current.updatedAt >= parsed.updatedAt) return;
      setEntry(fullKey, { data: parsed.data, hasData: true, updatedAt: parsed.updatedAt });
    })
    .catch(() => {})
    .finally(() => {
      hydrating.delete(fullKey);
      if (gen === generation) hydrated.add(fullKey);
    });
  hydrating.set(fullKey, p);
  return p;
};

/** True when the entry has data younger than `ttl`. */
export const isFresh = (entry, ttl = DEFAULT_TTL_MS) =>
  Boolean(entry?.hasData) && Date.now() - entry.updatedAt < ttl;

/**
 * Run `fetcher` for `key` (deduped) and cache the result.
 * Resolves with the fetched data; rejects with the fetcher's error.
 *
 * options: { persist = true }
 */
export const fetchQuery = (key, fetcher, { persist: shouldPersist = true } = {}) => {
  const keyStr = serializeKey(key);
  const fullKey = fullKeyOf(keyStr);
  const running = inflight.get(fullKey);
  if (running && running.gen === generation) return running.promise;

  const gen = generation;
  const seq = ++seqCounter;
  // Like a manual reload: the previous error goes away while retrying.
  setEntry(fullKey, { fetching: true, error: null });

  const promise = Promise.resolve()
    .then(() => fetcher())
    .then(
      (data) => {
        const stillCurrent = gen === generation && inflight.get(fullKey)?.seq === seq;
        if (stillCurrent) inflight.delete(fullKey);
        const entry = memory.get(fullKey) || EMPTY;
        // Logged out meanwhile, or the key was invalidated after this request
        // started: hand the data to the caller but don't cache it.
        if (gen === generation && seq > entry.minSeq) {
          const updatedAt = Date.now();
          setEntry(fullKey, {
            data,
            hasData: true,
            updatedAt,
            error: null,
            retryAt: 0,
            fetching: stillCurrent ? false : entry.fetching,
          });
          hydrated.add(fullKey);
          if (shouldPersist) persist(keyStr, data, updatedAt);
          trimMemory();
        } else if (stillCurrent) {
          setEntry(fullKey, { fetching: false });
        }
        return data;
      },
      (error) => {
        const stillCurrent = gen === generation && inflight.get(fullKey)?.seq === seq;
        if (stillCurrent) {
          inflight.delete(fullKey);
          const patch = { error, fetching: false };
          if (isRateLimited(error)) patch.retryAt = Date.now() + (getRetryAfterMs(error) || 0);
          setEntry(fullKey, patch);
        }
        throw error;
      },
    );
  inflight.set(fullKey, { promise, seq, gen });
  return promise;
};

/**
 * Return cached data when fresh, otherwise fetch. Checks the persisted copy
 * first. `force: true` always fetches. After a 429, a non-forced call sends
 * nothing until the entry's `retryAt`: it returns the cached data (stale) or
 * rejects with the 429 error when there is none.
 */
export const ensureQuery = async (key, fetcher, { ttl = DEFAULT_TTL_MS, force = false, persist: p = true } = {}) => {
  if (!force) {
    await hydrateQuery(key);
    const entry = getQueryEntry(key);
    if (isFresh(entry, ttl)) return entry.data;
    if (entry.retryAt > Date.now()) {
      if (entry.hasData) return entry.data;
      if (entry.error) throw entry.error;
    }
  }
  return fetchQuery(key, fetcher, { persist: p });
};

/**
 * Milliseconds until a 429's `retryAt` for this key has passed (0 when there is
 * none). A screen whose refetch was held back by it (e.g. after the user's own
 * change invalidated the key) refetches once after this delay, so the change
 * still shows up without a pull-to-refresh.
 */
export const retryDelayOf = (key, now = Date.now()) => Math.max(0, (getQueryEntry(key).retryAt || 0) - now);

/** Write data for a key directly (e.g. the result of a mutation). */
export const setQueryData = (key, updater, { persist: shouldPersist = true } = {}) => {
  const keyStr = serializeKey(key);
  const fullKey = fullKeyOf(keyStr);
  const prev = memory.get(fullKey) || EMPTY;
  const data = typeof updater === 'function' ? updater(prev.data) : updater;
  const updatedAt = Date.now();
  setEntry(fullKey, { data, hasData: true, updatedAt, error: null });
  hydrated.add(fullKey);
  if (shouldPersist) persist(keyStr, data, updatedAt);
};

/**
 * Mark every entry whose key starts with one of `prefixes` as stale, drop its
 * persisted copy and ask mounted subscribers to refetch. In-flight requests
 * for those keys are detached so the next fetch is a fresh one.
 */
export const invalidateQueries = (...prefixes) => {
  invalidationEpoch += 1;
  const prefixStrs = prefixes.map(serializeKey);
  const scopePrefix = `${scope}::`;
  const touched = [];
  for (const [fullKey, entry] of memory) {
    if (!fullKey.startsWith(scopePrefix)) continue;
    const keyStr = keyStrOfFull(fullKey);
    if (!prefixStrs.some((pre) => matchesPrefix(keyStr, pre))) continue;
    touched.push([fullKey, entry]);
  }
  touched.forEach(([fullKey, entry]) => {
    inflight.delete(fullKey);
    memory.set(fullKey, {
      ...entry,
      updatedAt: 0,
      fetching: false,
      minSeq: seqCounter,
      invalidation: entry.invalidation + 1,
    });
  });
  // Notify after all entries are updated, so listeners see a consistent store.
  touched.forEach(([fullKey]) => notify(fullKey));

  const storageScopePrefix = `${STORAGE_PREFIX}${scope}:`;
  return AsyncStorage.getAllKeys()
    .then((keys) => {
      const doomed = keys.filter((k) => {
        if (!k.startsWith(storageScopePrefix)) return false;
        const keyStr = k.slice(storageScopePrefix.length);
        return prefixStrs.some((pre) => matchesPrefix(keyStr, pre));
      });
      return doomed.length ? AsyncStorage.multiRemove(doomed) : null;
    })
    .catch(() => {});
};

/**
 * Namespace subsequent reads/writes by user id. Switching to a different
 * signed-in user drops the previous user's memory entries.
 */
export const setQueryCacheScope = (userId) => {
  const next = userId ? String(userId) : 'anon';
  if (next === scope) return;
  const prev = scope;
  scope = next;
  if (prev !== 'anon') {
    // Different account on this device: nothing of the previous one may leak.
    generation += 1;
    inflight.clear();
    hydrating.clear();
    hydrated.clear();
    for (const key of [...memory.keys()]) {
      if (key.startsWith(`${prev}::`)) memory.delete(key);
    }
  }
};

export const getQueryCacheScope = () => scope;

/**
 * Wipe everything (memory + every persisted entry of every user). Call on
 * logout / sign-out. In-flight requests can no longer write back.
 */
export const clearQueryCache = async () => {
  generation += 1;
  inflight.clear();
  hydrating.clear();
  hydrated.clear();
  const keys = [...memory.keys()];
  memory.clear();
  keys.forEach(notify);
  try {
    const all = await AsyncStorage.getAllKeys();
    const doomed = all.filter(
      (k) => k.startsWith(STORAGE_PREFIX) || LEGACY_PREFIXES.some((pre) => k.startsWith(pre)),
    );
    if (doomed.length) await AsyncStorage.multiRemove(doomed);
  } catch (_e) {
    // Best-effort.
  }
};
