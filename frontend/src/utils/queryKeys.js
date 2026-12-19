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
  // Staff / admin aggregates (donation stats, platform health overview).
  staffStats: 2 * MIN,
  // Vet's own profile + weekly hours (only the "finish setting up" card).
  vetSetup: 2 * MIN,
};

export const qk = {
  pets: () => ['pets'],
  // petId omitted → every prediction of the user
  predictions: (petId) => (petId ? ['predictions', 'pet', String(petId)] : ['predictions', 'all']),
  vaccinationsUpcoming: () => ['vaccinations', 'upcoming'],
  vets: (q = '') => ['vets', 'list', q],
  vet: (id) => ['vets', 'one', String(id)],
  // The signed-in vet's own setup state ({ profile, hours }).
  vetSetup: () => ['vets', 'me', 'setup'],
  appointments: (scope) => ['appointments', scope],
  appointmentHistory: (petId) => ['appointments', 'history', petId ? String(petId) : 'all'],
  campaigns: (status = 'all') => ['campaigns', 'list', status],
  campaign: (id) => ['campaigns', 'one', String(id)],
  myDonations: () => ['donations', 'mine'],
  // Staff donation stats: the server masks anonymous donors by role.
  donationStats: (role) => ['donations', 'stats', role || ''],
  adoptionBrowse: (params) => ['adoptions', 'browse', params],
  adoptionListing: (id) => ['adoptions', 'one', String(id)],
  myAdoptionListings: () => ['adoptions', 'mine'],
  myAdoptionRequests: () => ['adoptions', 'requests'],
  // Applications for one of the caller's listings (+ the listing itself).
  adoptionListingRequests: (listingId) => ['adoptions', 'listingRequests', String(listingId)],
  reports: (params) => ['reports', 'list', params],
  // Admin dashboard: newest 5 reports + the total count.
  reportsLatest: (role) => ['reports', 'latest', role || ''],
  // Case counts per status (+ assigned to me); scoped by role on the server.
  reportStats: (role) => ['reports', 'stats', role || ''],
  // Rescue case list (NGO / admin dashboard). Location is not part of the key:
  // the fetcher always sends the current position.
  reportCases: (params) => ['reports', 'cases', params],
  // One report, by id or by its public report number.
  report: (id, reportNumber) => (id ? ['reports', 'one', String(id)] : ['reports', 'track', String(reportNumber || '')]),
  nutritionLogs: (petId) => ['nutrition', String(petId), 'logs'],
  nutritionSummary: (petId) => ['nutrition', String(petId), 'summary'],
  notifications: () => ['notifications'],
  // Admin: platform-wide AI health overview (also feeds All Uploads).
  adminHealthOverview: () => ['admin', 'health'],
};

// ── Invalidation after mutations ──────────────────────────────────────────────
// Broad on purpose: a stale list costs one extra request, a missed
// invalidation shows wrong data.

/** Pet added / edited / removed (names & photos appear in most lists). */
export const invalidatePetQueries = () =>
  invalidateQueries(['pets'], ['predictions'], ['vaccinations'], ['appointments'], ['nutrition'], ['notifications'], ['admin']);

/** New AI scan saved (also counted in the admin health overview). */
export const invalidatePredictionQueries = () => invalidateQueries(['predictions'], ['admin']);

/** Vaccination added / edited / removed. */
export const invalidateVaccinationQueries = () => invalidateQueries(['vaccinations'], ['notifications']);

/** Booked, rescheduled, cancelled, confirmed, completed. */
export const invalidateAppointmentQueries = () => invalidateQueries(['appointments'], ['notifications']);

/** Vet edited their profile or availability (list shows "bookable", dashboard setup card). */
export const invalidateVetQueries = () => invalidateQueries(['vets']);

/** Donation made, campaign created / edited (stats included). */
export const invalidateDonationQueries = () => invalidateQueries(['campaigns'], ['donations'], ['notifications']);

/** Listing posted / edited / deleted, application sent / withdrawn / decided. */
export const invalidateAdoptionQueries = () => invalidateQueries(['adoptions'], ['notifications']);

/** Report filed, status changed, assigned, note added (lists, counts, cases, one report). */
export const invalidateReportQueries = () => invalidateQueries(['reports'], ['notifications']);

/** Nutrition log added / deleted. */
export const invalidateNutritionQueries = (petId) =>
  invalidateQueries(petId ? ['nutrition', String(petId)] : ['nutrition']);
