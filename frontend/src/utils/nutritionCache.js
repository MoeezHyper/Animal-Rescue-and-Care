/**
 * nutritionCache.js
 *
 * AsyncStorage-backed TTL cache for nutrition logs and calorie summaries.
 *
 * Keys stored:
 *   nutrition_logs_<petId>    → { data: [...], timestamp: ms }
 *   nutrition_summary_<petId> → { data: {...}, timestamp: ms }
 *
 * TTLs:
 *   Logs    — 60 seconds
 *   Summary — 120 seconds
 */

import AsyncStorage from '@react-native-async-storage/async-storage';

const LOGS_TTL_MS    = 60_000;   // 60 seconds
const SUMMARY_TTL_MS = 120_000;  // 120 seconds

const logsKey    = (petId) => `nutrition_logs_${petId}`;
const summaryKey = (petId) => `nutrition_summary_${petId}`;

// The virtual 'generic' tracker pet has no server data, so never cache it.
const isCacheablePet = (petId) => !!petId && petId !== 'generic';

// ── Internal helpers ──────────────────────────────────────────────────────────

/**
 * Read a JSON entry from AsyncStorage and return its `data` field if not stale.
 * @param {string} key
 * @param {number} ttlMs
 * @returns {Promise<*|null>} Cached value or null if missing / expired.
 */
const _read = async (key, ttlMs) => {
  try {
    const raw = await AsyncStorage.getItem(key);
    if (!raw) return null;
    const { data, timestamp } = JSON.parse(raw);
    if (Date.now() - timestamp > ttlMs) {
      await AsyncStorage.removeItem(key); // proactively evict
      return null;
    }
    return data;
  } catch {
    return null;
  }
};

/**
 * Write a value to AsyncStorage with the current timestamp.
 * @param {string} key
 * @param {*} data
 */
const _write = async (key, data) => {
  try {
    await AsyncStorage.setItem(key, JSON.stringify({ data, timestamp: Date.now() }));
  } catch {
    // Non-fatal — silently swallow storage errors
  }
};

// ── Public API ────────────────────────────────────────────────────────────────

/**
 * Get cached nutrition logs for a pet.
 * Returns the log array if fresh, or null if stale / missing.
 * @param {string} petId
 * @returns {Promise<Array|null>}
 */
export const getCachedLogs = async (petId) =>
  isCacheablePet(petId) ? _read(logsKey(petId), LOGS_TTL_MS) : null;

/**
 * Store nutrition logs for a pet.
 * @param {string} petId
 * @param {Array} data
 */
export const setCachedLogs = async (petId, data) => {
  if (isCacheablePet(petId)) await _write(logsKey(petId), data);
};

/**
 * Get cached calorie summary for a pet.
 * Returns the summary object if fresh, or null if stale / missing.
 * @param {string} petId
 * @returns {Promise<Object|null>}
 */
export const getCachedSummary = async (petId) =>
  isCacheablePet(petId) ? _read(summaryKey(petId), SUMMARY_TTL_MS) : null;

/**
 * Store the calorie summary for a pet.
 * @param {string} petId
 * @param {Object} data
 */
export const setCachedSummary = async (petId, data) => {
  if (isCacheablePet(petId)) await _write(summaryKey(petId), data);
};

/**
 * Invalidate all cached nutrition data for a pet (call after adding/deleting a log).
 * @param {string} petId
 */
export const invalidateCache = async (petId) => {
  if (!isCacheablePet(petId)) return;
  try {
    await AsyncStorage.multiRemove([logsKey(petId), summaryKey(petId)]);
  } catch {
    // Non-fatal
  }
};
