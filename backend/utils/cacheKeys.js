// Shared cache keys + invalidation helpers for data that is the same for every
// reader (vet directory, campaigns, adoption listings, ...). Kept in one place
// so the read paths and the write paths in other modules can't drift apart.
const cache = require('./cache');

const TTL = {
  AUTH: 30, // token → profile (capped at the token's own expiry)
  PET_OWNER: 60, // pet id → owner id (access checks)
  VETS: 60, // vet directory, profiles, weekly schedules
  CAMPAIGNS: 60, // campaign list / detail with totals
  DONATION_STAFF: 30, // staff dashboards (stats, donors)
  ADOPTION_LIST: 60, // public adoption listings
  ADMIN: 30, // admin health overview
  RESCUERS: 60, // NGO users a report can be assigned to
  NOTIFICATIONS: 15, // one user's in-app notifications feed (bounds staleness; not invalidated)
};

const keys = {
  auth: (userId, tokenHash) => `auth:${userId}:${tokenHash}`,
  petOwner: (petId) => `pet_owner:${petId}`,
  vetList: () => 'vets:list',
  vetBasicList: () => 'vets:basic',
  vetUser: (id) => `vets:user:${id}`,
  vetDetail: (id) => `vets:detail:${id}`,
  vetAvailability: (id) => `vets:avail:${id}`,
  vetTimeZone: (id) => `vets:tz:${id}`,
  campaignList: (status, today) => `donations:campaigns:${status}:${today}`,
  campaignDetail: (id) => `donations:campaign:${id}`,
  donationStaff: (what, role) => `donations:staff:${what}:${role}`,
  adoptionList: (params) => `adoptions:list:${JSON.stringify(params)}`,
  adminOverview: () => 'admin:health_overview',
  rescuers: () => 'reports:rescuers',
  // variant: the viewer's region (utils/region.regionVariant); without it the old key.
  notifications: (userId, role, sinceKey, limit, variant) =>
    `notif:${userId}:${role}:${sinceKey || 'default'}:${limit}${variant ? `:${variant}` : ''}`,
};

/** A user's cached auth profile (role changes must take effect at once). */
const invalidateAuth = (userId) => cache.invalidatePattern(`auth:${userId}:`);

/** Vet directory entries (list + one vet's detail / schedule). */
const invalidateVets = (vetId) => {
  cache.invalidate(keys.vetList());
  cache.invalidate(keys.vetBasicList());
  if (vetId) {
    cache.invalidate(keys.vetUser(vetId));
    cache.invalidate(keys.vetDetail(vetId));
    cache.invalidate(keys.vetAvailability(vetId));
    cache.invalidate(keys.vetTimeZone(vetId));
  }
};

/** Campaign lists/details and the staff donation dashboards. */
const invalidateDonations = () => cache.invalidatePattern('donations:');

/** Public adoption listing pages. */
const invalidateAdoptionListings = () => cache.invalidatePattern('adoptions:list:');

/** Lists that depend on users' roles (after a role change). */
const invalidateRoleLists = (userId) => {
  invalidateAuth(userId);
  invalidateVets(userId);
  cache.invalidate(keys.rescuers());
};

module.exports = {
  TTL,
  keys,
  invalidateAuth,
  invalidateVets,
  invalidateDonations,
  invalidateAdoptionListings,
  invalidateRoleLists,
};
