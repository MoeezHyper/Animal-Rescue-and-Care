/**
 * nutritionCache.js
 *
 * TTL cache for nutrition logs and calorie summaries — a thin wrapper over
 * the generic utils/queryCache.js, so entries are scoped to the signed-in
 * user and wiped on logout (they used to be keyed by pet id only and
 * survived sign-out on a shared device).
 *
 * Keys (see utils/queryKeys.js):
 *   ['nutrition', petId, 'logs']    → TTL 60 s
 *   ['nutrition', petId, 'summary'] → TTL 120 s
 */
import { getQueryEntry, hydrateQuery, isFresh, setQueryData } from './queryCache';
import { invalidateNutritionQueries, qk, TTL } from './queryKeys';

// The virtual 'generic' tracker pet has no server data, so never cache it.
const isCacheablePet = (petId) => !!petId && petId !== 'generic';

const readFresh = async (key, ttl) => {
  await hydrateQuery(key);
  const entry = getQueryEntry(key);
  return isFresh(entry, ttl) ? entry.data : null;
};

/**
 * Get cached nutrition logs for a pet (null if stale / missing).
 * @param {string} petId
 * @returns {Promise<Array|null>}
 */
export const getCachedLogs = async (petId) =>
  isCacheablePet(petId) ? readFresh(qk.nutritionLogs(petId), TTL.nutritionLogs) : null;

/**
 * Store nutrition logs for a pet.
 * @param {string} petId
 * @param {Array} data
 */
export const setCachedLogs = async (petId, data) => {
  if (isCacheablePet(petId)) setQueryData(qk.nutritionLogs(petId), data);
};

/**
 * Get cached calorie summary for a pet (null if stale / missing).
 * @param {string} petId
 * @returns {Promise<Object|null>}
 */
export const getCachedSummary = async (petId) =>
  isCacheablePet(petId) ? readFresh(qk.nutritionSummary(petId), TTL.nutritionSummary) : null;

/**
 * Store the calorie summary for a pet.
 * @param {string} petId
 * @param {Object} data
 */
export const setCachedSummary = async (petId, data) => {
  if (isCacheablePet(petId)) setQueryData(qk.nutritionSummary(petId), data);
};

/**
 * Invalidate all cached nutrition data for a pet (call after adding/deleting a log).
 * @param {string} petId
 */
export const invalidateCache = async (petId) => {
  if (!isCacheablePet(petId)) return;
  await invalidateNutritionQueries(petId);
};
