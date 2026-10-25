const supabase = require('../config/supabase');
const cache = require('../utils/cache');
const { requirePetAccess } = require('../utils/access');

const VACC_TTL = 180; // 3 minutes

const upcomingKey  = (userId) => `vaccinations_upcoming_${userId}`;
const perPetKey    = (petId)  => `vaccinations_pet_${petId}`;

// ── Add vaccination record ────────────────────────────────────────────────────
const addVaccination = async (req, res) => {
  try {
    const { pet_id, vaccine_name, administered_date, next_due_date, batch_number, notes } = req.body;
    if (!(await requirePetAccess(pet_id, req.user, res))) return;
    const { data, error } = await supabase.from('vaccinations')
      .insert({ pet_id, vaccine_name, administered_date, next_due_date, vet_id: req.user.role === 'vet' ? req.user.id : null, batch_number, notes })
      .select('*').single();
    if (error) throw error;

    // Invalidate upcoming lists (the pet owner may not be the caller) and per-pet list
    cache.invalidatePattern('vaccinations_upcoming_');
    if (pet_id) cache.invalidate(perPetKey(pet_id));

    res.status(201).json({ success: true, vaccination: data });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
};

// ── Get vaccinations for a pet ────────────────────────────────────────────────
const getVaccinations = async (req, res) => {
  try {
    const { pet_id } = req.params;
    if (!(await requirePetAccess(pet_id, req.user, res))) return;
    const cacheKey = perPetKey(pet_id);

    const cached = cache.get(cacheKey);
    if (cached) {
      return res.json({ success: true, vaccinations: cached, cached: true });
    }

    const { data, error } = await supabase.from('vaccinations')
      .select('*').eq('pet_id', pet_id).order('administered_date', { ascending: false });
    if (error) throw error;

    cache.set(cacheKey, data, VACC_TTL);
    res.json({ success: true, vaccinations: data });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
};

// ── Get upcoming vaccinations for current user's pets ─────────────────────────
const getUpcomingVaccinations = async (req, res) => {
  try {
    const cacheKey = upcomingKey(req.user.id);

    const cached = cache.get(cacheKey);
    if (cached) {
      return res.json({ success: true, vaccinations: cached, cached: true });
    }

    const { data: pets, error: petsError } = await supabase.from('pets').select('id').eq('owner_id', req.user.id);
    if (petsError) throw petsError;
    const petIds = pets.map(p => p.id);
    if (!petIds.length) return res.json({ success: true, vaccinations: [] });
    const today = new Date().toISOString().split('T')[0];
    const { data, error } = await supabase.from('vaccinations')
      .select('*, pets(name)').in('pet_id', petIds)
      .gte('next_due_date', today).order('next_due_date', { ascending: true });
    if (error) throw error;

    cache.set(cacheKey, data, VACC_TTL);
    res.json({ success: true, vaccinations: data });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
};

module.exports = { addVaccination, getVaccinations, getUpcomingVaccinations };
