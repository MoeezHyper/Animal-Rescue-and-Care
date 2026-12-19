/**
 * Lightweight in-memory TTL cache (single process - no Redis).
 *
 * Usage:
 *   const cache = require('../utils/cache');
 *   cache.set('key', value, 60);       // store for 60 seconds
 *   cache.get('key');                   // value, or null if expired/missing
 *   cache.invalidate('key');            // delete one entry
 *   cache.invalidatePattern('prefix_'); // delete all keys starting with prefix
 *   await cache.getOrLoad('key', 60, () => loadFromDb());
 *
 * Rules for callers:
 *   • Only cache data that is the same for everyone who can read the key -
 *     per-user data must carry the user id in the key.
 *   • Every write path that changes cached data must invalidate it.
 *   • Cached values are shared: treat them as read-only (copy before changing).
 */

const MAX_ENTRIES = 2000;

const store = new Map(); // key → { value, expiresAt }
// Loads in progress (getOrLoad). An invalidation drops the matching entry, so
// a load that started before a write never stores its (now stale) result.
const inflight = new Map(); // key → { promise }

const isExpired = (entry, now = Date.now()) => now > entry.expiresAt;

/** Drop expired entries; if still too big, drop the oldest (Map keeps insertion order). */
const prune = () => {
  const now = Date.now();
  for (const [key, entry] of store) {
    if (isExpired(entry, now)) store.delete(key);
  }
  for (const key of store.keys()) {
    if (store.size <= MAX_ENTRIES) break;
    store.delete(key);
  }
};

/**
 * Retrieve a cached value.
 * @param {string} key
 * @returns {*} The cached value, or null if missing / expired.
 */
const get = (key) => {
  const entry = store.get(key);
  if (!entry) return null;
  if (isExpired(entry)) {
    store.delete(key);
    return null;
  }
  return entry.value;
};

/**
 * Store a value with a TTL.
 * @param {string} key
 * @param {*} value
 * @param {number} ttlSeconds  How long to keep the entry (default: 60 s).
 */
const set = (key, value, ttlSeconds = 60) => {
  store.delete(key); // re-insert so the Map order reflects recency
  store.set(key, { value, expiresAt: Date.now() + ttlSeconds * 1000 });
  if (store.size > MAX_ENTRIES) prune();
};

/**
 * Remove a single cache entry (and forget any load in progress for it).
 * @param {string} key
 */
const invalidate = (key) => {
  store.delete(key);
  inflight.delete(key);
};

/**
 * Remove all entries whose key starts with the given prefix.
 * Useful for pet-scoped invalidation: invalidatePattern('nutrition_logs_<petId>').
 * @param {string} prefix
 */
const invalidatePattern = (prefix) => {
  for (const key of store.keys()) {
    if (key.startsWith(prefix)) store.delete(key);
  }
  for (const key of inflight.keys()) {
    if (key.startsWith(prefix)) inflight.delete(key);
  }
};

/**
 * Return the cached value, or run `loader` and cache its result.
 * Concurrent callers for the same key share one load. Errors are not cached,
 * and neither are null/undefined results. If the key is invalidated while the
 * load is running, the result is returned to its callers but not stored.
 * @param {string} key
 * @param {number} ttlSeconds
 * @param {() => Promise<*>} loader
 */
const getOrLoad = (key, ttlSeconds, loader) => {
  const hit = get(key);
  if (hit !== null) return Promise.resolve(hit);

  const running = inflight.get(key);
  if (running) return running.promise;

  const entry = {};
  entry.promise = Promise.resolve()
    .then(loader)
    .then(
      (value) => {
        if (inflight.get(key) === entry) {
          inflight.delete(key);
          if (value !== null && value !== undefined) set(key, value, ttlSeconds);
        }
        return value;
      },
      (err) => {
        if (inflight.get(key) === entry) inflight.delete(key);
        throw err;
      },
    );
  inflight.set(key, entry);
  return entry.promise;
};

/**
 * Return the number of live (non-expired) entries - handy for debug/testing.
 */
const size = () => {
  const now = Date.now();
  let count = 0;
  for (const entry of store.values()) {
    if (!isExpired(entry, now)) count++;
  }
  return count;
};

/** Empty the cache (tests). */
const clear = () => {
  store.clear();
  inflight.clear();
};

module.exports = { get, set, invalidate, invalidatePattern, getOrLoad, size, clear, MAX_ENTRIES };
