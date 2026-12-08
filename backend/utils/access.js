const supabase = require('../config/supabase');
const { isUuid } = require('./validation');

// The backend talks to Supabase with the service key, which bypasses RLS,
// so every ownership check has to happen here.

const VET_ACCESS_STATUSES = ['pending', 'confirmed', 'completed'];

/**
 * Can this user read/write data scoped to the given pet?
 * Owner and admin always; a vet only if they have a non-cancelled appointment for the pet.
 */
const canAccessPet = async (petId, user) => {
  // A malformed id can't match a pet; don't send it to Postgres (22P02).
  if (!isUuid(petId)) return false;

  // Lookup failures are thrown (→ 500), never silently reported as "not found".
  const { data: pet, error } = await supabase
    .from('pets').select('owner_id').eq('id', petId).maybeSingle();
  if (error) throw error;
  if (!pet) return false;
  if (pet.owner_id === user.id || user.role === 'admin') return true;

  if (user.role === 'vet') {
    // A cancelled booking grants nothing — only live or completed appointments count.
    const { count, error: apptError } = await supabase
      .from('appointments')
      .select('id', { count: 'exact', head: true })
      .eq('pet_id', petId)
      .eq('vet_id', user.id)
      .in('status', VET_ACCESS_STATUSES);
    if (apptError) throw apptError;
    return count > 0;
  }
  return false;
};

/**
 * Sends a 404 and returns false when the user cannot access the pet.
 * Usage: if (!(await requirePetAccess(pet_id, req.user, res))) return;
 */
const requirePetAccess = async (petId, user, res) => {
  if (await canAccessPet(petId, user)) return true;
  res.status(404).json({ success: false, message: 'Pet not found' });
  return false;
};

/** Copy only the listed keys that are present in `source`. */
const pick = (source, keys) =>
  Object.fromEntries(keys.filter((k) => source[k] !== undefined).map((k) => [k, source[k]]));

module.exports = { canAccessPet, requirePetAccess, pick };
