/**
 * Lightweight in-memory TTL cache.
 *
 * Usage:
 *   const cache = require('../utils/cache');
 *   cache.set('key', value, 60);      // store for 60 seconds
 *   cache.get('key');                  // returns value or null if expired/missing
 *   cache.invalidate('key');           // delete one entry
 *   cache.invalidatePattern('prefix_');// delete all keys starting with prefix
 */

const store = new Map(); // key → { value, expiresAt }

/**
 * Retrieve a cached value.
 * @param {string} key
 * @returns {*} The cached value, or null if missing / expired.
 */
const get = (key) => {
  const entry = store.get(key);
  if (!entry) return null;
  if (Date.now() > entry.expiresAt) {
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
  store.set(key, {
    value,
    expiresAt: Date.now() + ttlSeconds * 1000,
  });
};

/**
 * Remove a single cache entry.
 * @param {string} key
 */
const invalidate = (key) => {
  store.delete(key);
};

/**
 * Remove all entries whose key starts with the given prefix.
 * Useful for pet-scoped invalidation: invalidatePattern('nutrition_logs_<petId>').
 * @param {string} prefix
 */
const invalidatePattern = (prefix) => {
  for (const key of store.keys()) {
    if (key.startsWith(prefix)) {
      store.delete(key);
    }
  }
};

/**
 * Return the number of live (non-expired) entries — handy for debug/testing.
 */
const size = () => {
  const now = Date.now();
  let count = 0;
  for (const entry of store.values()) {
    if (now <= entry.expiresAt) count++;
  }
  return count;
};

module.exports = { get, set, invalidate, invalidatePattern, size };
