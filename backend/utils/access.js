const supabase = require('../config/supabase');

// The backend talks to Supabase with the service key, which bypasses RLS,
// so every ownership check has to happen here.

/**
 * Can this user read/write data scoped to the given pet?
 * Owner and admin always; a vet only if they have an appointment for the pet.
 */
const canAccessPet = async (petId, user) => {
  if (!petId) return false;

  const { data: pet } = await supabase
    .from('pets').select('owner_id').eq('id', petId).maybeSingle();
  if (!pet) return false;
  if (pet.owner_id === user.id || user.role === 'admin') return true;

  if (user.role === 'vet') {
    const { count } = await supabase
      .from('appointments')
      .select('id', { count: 'exact', head: true })
      .eq('pet_id', petId)
      .eq('vet_id', user.id);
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
