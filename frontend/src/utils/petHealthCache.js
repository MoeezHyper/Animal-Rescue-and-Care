/**
 * petHealthCache.js
 *
 * TTL cache for the Pet Health section. Kept as a thin wrapper over the
 * generic utils/queryCache.js so the pet list, AI history and upcoming
 * vaccinations are shared with every other screen (same keys), are scoped
 * to the signed-in user, are invalidated together after mutations and are
 * wiped on logout.
 *
 * Cached data (key → TTL, see utils/queryKeys.js):
 *   ['pets']                     all pets for the user  (120 s)
 *   ['predictions', 'all']       all AI predictions     (60 s)
 *   ['predictions', 'pet', id]   AI predictions by pet  (60 s)
 *   ['vaccinations', 'upcoming'] upcoming vaccinations  (180 s)
 *
 * Getters resolve to the cached value when younger than its TTL, else null.
 */
import {
  getQueryEntry,
  hydrateQuery,
  invalidateQueries,
  isFresh,
  setQueryData,
} from './queryCache';
import { invalidatePetQueries, invalidatePredictionQueries, qk, TTL } from './queryKeys';

const readFresh = async (key, ttl) => {
  await hydrateQuery(key);
  const entry = getQueryEntry(key);
  return isFresh(entry, ttl) ? entry.data : null;
};

/**
 * Kept for MainNavigator's existing call. The cache scope is now owned by
 * AuthContext (set on every session change, cleared on sign-out); setting it
 * from a render here could re-point it at a user who is signing out.
 * @param {string|null|undefined} _userId
 */
export const setPetHealthCacheScope = (_userId) => {};

// ── Pets list ─────────────────────────────────────────────────────────────────

/** @returns {Promise<Array|null>} */
export const getCachedPets = () => readFresh(qk.pets(), TTL.pets);

/** @param {Array} data */
export const setCachedPets = (data) => setQueryData(qk.pets(), data);

/**
 * Invalidate the pets list and every list that shows pet names / photos
 * (appointments, vaccinations, predictions, nutrition). Call after
 * create / update / delete pet.
 */
export const invalidatePetsCache = () => invalidatePetQueries();

// ── AI Predictions ────────────────────────────────────────────────────────────

/** All predictions (dashboard view). @returns {Promise<Array|null>} */
export const getCachedAIAll = () => readFresh(qk.predictions(), TTL.predictions);

/** @param {Array} data */
export const setCachedAIAll = (data) => setQueryData(qk.predictions(), data);

/** Per-pet predictions (PetDetailScreen). @returns {Promise<Array|null>} */
export const getCachedAIPet = (petId) => readFresh(qk.predictions(petId), TTL.predictions);

/**
 * Per-pet predictions already in memory and younger than their TTL, read
 * synchronously (no AsyncStorage) - lets a screen pick its first frame.
 * @returns {Array|null}
 */
export const peekCachedAIPet = (petId) => {
  const entry = getQueryEntry(qk.predictions(petId));
  return isFresh(entry, TTL.predictions) && Array.isArray(entry.data) ? entry.data : null;
};

/** @param {string} petId @param {Array} data */
export const setCachedAIPet = (petId, data) => setQueryData(qk.predictions(petId), data);

/**
 * Invalidate the AI prediction caches (global list and every pet's list).
 * Call after a new AI scan is saved.
 * @param {string} [_petId] kept for API compatibility
 */
export const invalidateAICache = (_petId) => invalidatePredictionQueries();

// ── Vaccinations ──────────────────────────────────────────────────────────────

/** @returns {Promise<Array|null>} */
export const getCachedVaccinations = () => readFresh(qk.vaccinationsUpcoming(), TTL.vaccinations);

/** @param {Array} data */
export const setCachedVaccinations = (data) => setQueryData(qk.vaccinationsUpcoming(), data);

/** Invalidate vaccination caches (call after adding / editing / removing a record). */
export const invalidateVaccinationsCache = () => invalidateQueries(['vaccinations']);
