const supabase = require('../config/supabase');
const { uploadFile } = require('../utils/storageUpload');
const cache = require('../utils/cache');
const { requirePetAccess, pick } = require('../utils/access');

const PET_FIELDS = ['name', 'species', 'breed', 'age_years', 'weight_kg', 'gender', 'color', 'notes', 'microchip_id'];

const PETS_TTL = 120; // 2 minutes

const petsKey = (userId) => `pets_${userId}`;

// Multipart bodies arrive as strings: trim them and turn blanks into NULL so
// numeric columns (age_years, weight_kg) don't reject "" from an empty input.
const cleanPetFields = (body) => {
  const fields = pick(body || {}, PET_FIELDS);
  for (const [key, value] of Object.entries(fields)) {
    if (typeof value === 'string') {
      const trimmed = value.trim();
      fields[key] = trimmed === '' || trimmed === 'null' ? null : trimmed;
    }
  }
  return fields;
};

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
    if (!(await requirePetAccess(req.params.id, req.user, res))) return;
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
    const fields = cleanPetFields(req.body);
    if (!fields.name) {
      return res.status(400).json({ success: false, message: 'Pet name is required' });
    }
    let avatar_url = null;

    if (req.file) {
      const result = await uploadFile(req.file.buffer, 'pets', req.file.mimetype);
      avatar_url = result.secure_url;
    }

    const { data, error } = await supabase.from('pets')
      .insert({ ...fields, owner_id: req.user.id, avatar_url })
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
    // Only whitelisted fields — never let the client change owner_id or id.
    const updates = cleanPetFields(req.body);
    if ('name' in updates && !updates.name) {
      return res.status(400).json({ success: false, message: 'Pet name cannot be empty' });
    }
    if (req.file) {
      const result = await uploadFile(req.file.buffer, 'pets', req.file.mimetype);
      updates.avatar_url = result.secure_url;
    }
    const { data, error } = await supabase.from('pets').update(updates)
      .eq('id', req.params.id).eq('owner_id', req.user.id).select('*').maybeSingle();
    if (error) throw error;
    if (!data) return res.status(404).json({ success: false, message: 'Pet not found' });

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
    const { data, error } = await supabase.from('pets').delete()
      .eq('id', req.params.id).eq('owner_id', req.user.id).select('id');
    if (error) throw error;
    if (!data.length) return res.status(404).json({ success: false, message: 'Pet not found' });

    // Invalidate the pets list AND the AI history caches: predictions go with
    // the pet (ON DELETE CASCADE), so cached lists would show ghost entries.
    // Key formats must match aiController (aiPetKey / aiAllKey / aiTypeKey).
    cache.invalidate(petsKey(req.user.id));
    cache.invalidatePattern(`ai_predictions_pet_${req.params.id}_`);
    cache.invalidate(`ai_predictions_all_${req.user.id}`);
    cache.invalidatePattern('ai_predictions_type_');

    res.json({ success: true, message: 'Pet deleted' });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
};

module.exports = { getMyPets, getPet, createPet, updatePet, deletePet };
