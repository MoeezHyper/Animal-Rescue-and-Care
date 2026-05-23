const supabase = require('../config/supabase');
const { uploadFile } = require('../utils/storageUpload');
const cache = require('../utils/cache');

const PETS_TTL = 120; // 2 minutes

const petsKey = (userId) => `pets_${userId}`;

// ── List all pets for the logged-in user ─────────────────────────────────────
const getMyPets = async (req, res) => {
  try {
    const cacheKey = petsKey(req.user.id);
    const cached = cache.get(cacheKey);
    if (cached) {
      return res.json({ success: true, pets: cached, cached: true });
    }

    const { data, error } = await supabase
      .from('pets').select('*').eq('owner_id', req.user.id).order('created_at', { ascending: false });
    if (error) throw error;

    cache.set(cacheKey, data, PETS_TTL);
    res.json({ success: true, pets: data });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
};

// ── Get a single pet ──────────────────────────────────────────────────────────
const getPet = async (req, res) => {
  try {
    const { data, error } = await supabase
      .from('pets').select('*').eq('id', req.params.id).single();
    if (error) return res.status(404).json({ success: false, message: 'Pet not found' });
    res.json({ success: true, pet: data });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
};

// ── Create a pet ──────────────────────────────────────────────────────────────
const createPet = async (req, res) => {
  try {
    const { name, species, breed, age_years, weight_kg, gender, color, notes, microchip_id } = req.body;
    let avatar_url = null;

    if (req.file) {
      const result = await uploadFile(req.file.buffer, 'pets', req.file.mimetype);
      avatar_url = result.secure_url;
    }

    const { data, error } = await supabase.from('pets')
      .insert({ owner_id: req.user.id, name, species, breed, age_years, weight_kg, gender, color, notes, microchip_id, avatar_url })
      .select('*').single();
    if (error) throw error;

    // Invalidate the pets list so the next getAll fetches fresh data
    cache.invalidate(petsKey(req.user.id));

    res.status(201).json({ success: true, pet: data });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
};

// ── Update a pet ──────────────────────────────────────────────────────────────
const updatePet = async (req, res) => {
  try {
    const updates = { ...req.body };
    if (req.file) {
      const result = await uploadFile(req.file.buffer, 'pets', req.file.mimetype);
      updates.avatar_url = result.secure_url;
    }
    const { data, error } = await supabase.from('pets').update(updates).eq('id', req.params.id).select('*').single();
    if (error) throw error;

    // Invalidate the pets list
    cache.invalidate(petsKey(req.user.id));

    res.json({ success: true, pet: data });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
};

// ── Delete a pet ──────────────────────────────────────────────────────────────
const deletePet = async (req, res) => {
  try {
    const { error } = await supabase.from('pets').delete().eq('id', req.params.id);
    if (error) throw error;

    // Invalidate the pets list AND any AI prediction caches scoped to this pet
    cache.invalidate(petsKey(req.user.id));
    cache.invalidate(`ai_predictions_pet_${req.params.id}`);

    res.json({ success: true, message: 'Pet deleted' });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
};

module.exports = { getMyPets, getPet, createPet, updatePet, deletePet };
