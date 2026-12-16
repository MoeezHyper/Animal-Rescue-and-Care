/**
 * Cache keys, TTLs and post-mutation invalidation for utils/queryCache.js.
 *
 * Every key starts with a resource name, so invalidating ['appointments']
 * also invalidates ['appointments', 'past'], ['appointments', 'history', …].
 * Keys are scoped by user id inside queryCache, so they never contain it.
 */
import { invalidateQueries } from './queryCache';

const SEC = 1000;
const MIN = 60 * SEC;

export const TTL = {
  pets: 2 * MIN,
  predictions: 1 * MIN,
  vaccinations: 3 * MIN,
  vets: 5 * MIN,
  vet: 2 * MIN,
  // Bookings change from both sides (owner books, vet confirms).
  appointments: 30 * SEC,
  campaigns: 1 * MIN,
  donations: 1 * MIN,
  adoptions: 1 * MIN,
  reports: 30 * SEC,
  nutritionLogs: 1 * MIN,
  nutritionSummary: 2 * MIN,
  // In-app inbox; the bell / inbox screen also poll every minute while visible.
  notifications: 30 * SEC,
};

export const qk = {
  pets: () => ['pets'],
  // petId omitted → every prediction of the user
  predictions: (petId) => (petId ? ['predictions', 'pet', String(petId)] : ['predictions', 'all']),
  vaccinationsUpcoming: () => ['vaccinations', 'upcoming'],
  vets: (q = '') => ['vets', 'list', q],
  vet: (id) => ['vets', 'one', String(id)],
  appointments: (scope) => ['appointments', scope],
  appointmentHistory: (petId) => ['appointments', 'history', petId ? String(petId) : 'all'],
  campaigns: (status = 'all') => ['campaigns', 'list', status],
  campaign: (id) => ['campaigns', 'one', String(id)],
  myDonations: () => ['donations', 'mine'],
  adoptionBrowse: (params) => ['adoptions', 'browse', params],
  adoptionListing: (id) => ['adoptions', 'one', String(id)],
  myAdoptionListings: () => ['adoptions', 'mine'],
  myAdoptionRequests: () => ['adoptions', 'requests'],
  reports: (params) => ['reports', 'list', params],
  nutritionLogs: (petId) => ['nutrition', String(petId), 'logs'],
  nutritionSummary: (petId) => ['nutrition', String(petId), 'summary'],
  notifications: () => ['notifications'],
};

// ── Invalidation after mutations ──────────────────────────────────────────────
// Broad on purpose: a stale list costs one extra request, a missed
// invalidation shows wrong data.

/** Pet added / edited / removed (names & photos appear in most lists). */
export const invalidatePetQueries = () =>
  invalidateQueries(['pets'], ['predictions'], ['vaccinations'], ['appointments'], ['nutrition'], ['notifications']);

/** New AI scan saved. */
export const invalidatePredictionQueries = () => invalidateQueries(['predictions']);

/** Vaccination added / edited / removed. */
export const invalidateVaccinationQueries = () => invalidateQueries(['vaccinations'], ['notifications']);

/** Booked, rescheduled, cancelled, confirmed, completed. */
export const invalidateAppointmentQueries = () => invalidateQueries(['appointments'], ['notifications']);

/** Vet edited their profile or availability (list shows "bookable"). */
export const invalidateVetQueries = () => invalidateQueries(['vets']);

/** Donation made, campaign created / edited, utilization recorded. */
export const invalidateDonationQueries = () => invalidateQueries(['campaigns'], ['donations'], ['notifications']);

/** Listing posted / edited / deleted, application sent / withdrawn / decided. */
export const invalidateAdoptionQueries = () => invalidateQueries(['adoptions'], ['notifications']);

/** Report filed, status changed, assigned, note added. */
export const invalidateReportQueries = () => invalidateQueries(['reports'], ['notifications']);

/** Nutrition log added / deleted. */
export const invalidateNutritionQueries = (petId) =>
  invalidateQueries(petId ? ['nutrition', String(petId)] : ['nutrition']);
