/**
 * petHealthCache.js
 *
 * AsyncStorage-backed TTL cache for the Pet Health section.
 *
 * Cached data:
 *   pet_health_pets            → all pets for the user  (TTL: 120 s)
 *   pet_health_ai_all          → all AI predictions     (TTL: 60 s)
 *   pet_health_ai_<petId>      → AI predictions by pet  (TTL: 60 s)
 *   pet_health_vaccinations    → upcoming vaccinations  (TTL: 180 s)
 */

import AsyncStorage from '@react-native-async-storage/async-storage';

const PETS_TTL_MS    = 120_000;  // 2 minutes — pets change infrequently
const AI_TTL_MS      =  60_000;  // 1 minute  — new scans can happen any time
const VACC_TTL_MS    = 180_000;  // 3 minutes — vaccination schedule is stable

// AsyncStorage is shared by every account that signs in on this device, so
// keys are namespaced by the signed-in user's id (set from MainNavigator).
// Without this, a second account would briefly see the first one's pets.
let scope = 'anon';

/** @param {string|null|undefined} userId */
export const setPetHealthCacheScope = (userId) => {
  scope = userId ? String(userId) : 'anon';
};

const KEYS = {
  get pets()         { return `pet_health_${scope}_pets`; },
  get aiAll()        { return `pet_health_${scope}_ai_all`; },
  aiPet:             (petId) => `pet_health_${scope}_ai_${petId}`,
  get vaccinations() { return `pet_health_${scope}_vaccinations`; },
};

// ── Internal helpers ──────────────────────────────────────────────────────────

const _read = async (key, ttlMs) => {
  try {
    const raw = await AsyncStorage.getItem(key);
    if (!raw) return null;
    const { data, timestamp } = JSON.parse(raw);
    if (Date.now() - timestamp > ttlMs) {
      await AsyncStorage.removeItem(key);
      return null;
    }
    return data;
  } catch {
    return null;
  }
};

const _write = async (key, data) => {
  try {
    await AsyncStorage.setItem(key, JSON.stringify({ data, timestamp: Date.now() }));
  } catch {
    // Non-fatal
  }
};

const _remove = async (...keys) => {
  try {
    await AsyncStorage.multiRemove(keys);
  } catch {
    // Non-fatal
  }
};

// ── Pets list ─────────────────────────────────────────────────────────────────

/** @returns {Promise<Array|null>} */
export const getCachedPets = () => _read(KEYS.pets, PETS_TTL_MS);

/** @param {Array} data */
export const setCachedPets = (data) => _write(KEYS.pets, data);

/** Invalidate pets list (call after create/update/delete pet). */
export const invalidatePetsCache = () => _remove(KEYS.pets);

// ── AI Predictions ────────────────────────────────────────────────────────────

/** All predictions (dashboard view). @returns {Promise<Array|null>} */
export const getCachedAIAll = () => _read(KEYS.aiAll, AI_TTL_MS);

/** @param {Array} data */
export const setCachedAIAll = (data) => _write(KEYS.aiAll, data);

/** Per-pet predictions (PetDetailScreen). @returns {Promise<Array|null>} */
export const getCachedAIPet = (petId) => _read(KEYS.aiPet(petId), AI_TTL_MS);

/** @param {string} petId @param {Array} data */
export const setCachedAIPet = (petId, data) => _write(KEYS.aiPet(petId), data);

/**
 * Invalidate all AI prediction caches for a specific pet AND the global list.
 * Call after a new AI scan is saved (i.e. after savePrediction on backend).
 * @param {string} [petId]
 */
export const invalidateAICache = (petId) => {
  const keys = [KEYS.aiAll];
  if (petId) keys.push(KEYS.aiPet(petId));
  return _remove(...keys);
};

// ── Vaccinations ──────────────────────────────────────────────────────────────

/** @returns {Promise<Array|null>} */
export const getCachedVaccinations = () => _read(KEYS.vaccinations, VACC_TTL_MS);

/** @param {Array} data */
export const setCachedVaccinations = (data) => _write(KEYS.vaccinations, data);

/** Invalidate vaccination cache (call after adding a new record). */
export const invalidateVaccinationsCache = () => _remove(KEYS.vaccinations);

// ── Full invalidation ─────────────────────────────────────────────────────────

/**
 * Wipe every pet-health cache entry.
 * Useful after logout or major data changes.
 * @param {string[]} [petIds] Known pet IDs to clear per-pet AI caches for.
 */
export const invalidateAllPetHealthCache = async (petIds = []) => {
  const keys = [KEYS.pets, KEYS.aiAll, KEYS.vaccinations];
  petIds.forEach((id) => keys.push(KEYS.aiPet(id)));
  return _remove(...keys);
};
