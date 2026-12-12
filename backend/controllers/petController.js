const supabase = require('../config/supabase');
const { uploadFile, removeStoredFile } = require('../utils/storageUpload');
const cache = require('../utils/cache');
const { requirePetAccess, pick, invalidatePetOwner } = require('../utils/access');
const { handleError } = require('../utils/http');

const PET_FIELDS = ['name', 'species', 'breed', 'age_years', 'weight_kg', 'gender', 'color', 'notes'];
const TEXT_MAX = { name: 255, species: 100, breed: 255, gender: 20, color: 100, notes: 5000 };

const PETS_TTL = 120; // 2 minutes

const petsKey = (userId) => `pets_${userId}`;

// Vaccination schedules depend on the owner's pets (species, age), so pet
// changes must drop them too. Key formats must match vaccinationController.
const invalidateVaccinations = (userId, petId) => {
  cache.invalidate(`vaccinations_upcoming_${userId}`);
  if (petId) cache.invalidate(`vaccinations_pet_${petId}`);
};

// Multipart bodies arrive as strings: trim them and turn blanks into NULL so
// numeric columns (age_years, weight_kg) don't reject "" from an empty input.
// Returns { fields } or { error } (a 400 message).
const cleanPetFields = (body) => {
  const fields = pick(body || {}, PET_FIELDS);
  for (const [key, value] of Object.entries(fields)) {
    if (typeof value === 'string') {
      const trimmed = value.trim();
      fields[key] = trimmed === '' || trimmed === 'null' ? null : trimmed;
    } else if (value !== null && typeof value !== 'number') {
      return { error: `${key} has an invalid value` };
    }
  }
  for (const [key, max] of Object.entries(TEXT_MAX)) {
    if (typeof fields[key] === 'string' && fields[key].length > max) {
      return { error: `${key} must be at most ${max} characters` };
    }
  }
  for (const [key, label, max] of [['age_years', 'Age', 100], ['weight_kg', 'Weight', 1000]]) {
    if (fields[key] === undefined || fields[key] === null) continue;
    const n = Number(fields[key]);
    if (!Number.isFinite(n) || n < 0 || n > max) return { error: `${label} must be a number between 0 and ${max}` };
    fields[key] = n;
  }
  return { fields };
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
    handleError(res, err, 'getMyPets');
  }
};

// ── Get a single pet ──────────────────────────────────────────────────────────
const getPet = async (req, res) => {
  try {
    if (!(await requirePetAccess(req.params.id, req.user, res))) return;
    const { data, error } = await supabase
      .from('pets').select('*').eq('id', req.params.id).maybeSingle();
    // A database failure is a 500 (logged), not a misleading "not found".
    if (error) throw error;
    if (!data) return res.status(404).json({ success: false, message: 'Pet not found' });
    res.json({ success: true, pet: data });
  } catch (err) {
    handleError(res, err, 'getPet');
  }
};

// ── Create a pet ──────────────────────────────────────────────────────────────
const createPet = async (req, res) => {
  try {
    const { fields, error: invalid } = cleanPetFields(req.body);
    if (invalid) return res.status(400).json({ success: false, message: invalid });
    if (!fields.name) {
      return res.status(400).json({ success: false, message: 'Pet name is required' });
    }
    if (req.file && !req.file.mimetype?.startsWith('image/')) {
      return res.status(400).json({ success: false, message: 'The pet photo must be an image' });
    }
    let avatar_url = null;

    if (req.file) {
      const result = await uploadFile(req.file.buffer, 'pets', req.file.mimetype);
      avatar_url = result.secure_url;
    }

    const { data, error } = await supabase.from('pets')
      .insert({ ...fields, owner_id: req.user.id, avatar_url })
      .select('*').single();
    if (error) {
      removeStoredFile(avatar_url, { prefix: 'pets/', label: 'Pet avatar' });
      throw error;
    }

    // Invalidate the pets list so the next getAll fetches fresh data
    cache.invalidate(petsKey(req.user.id));
    invalidateVaccinations(req.user.id);

    res.status(201).json({ success: true, pet: data });
  } catch (err) {
    handleError(res, err, 'createPet');
  }
};

// ── Update a pet ──────────────────────────────────────────────────────────────
const updatePet = async (req, res) => {
  try {
    // Only whitelisted fields — never let the client change owner_id or id.
    const { fields: updates, error: invalid } = cleanPetFields(req.body);
    if (invalid) return res.status(400).json({ success: false, message: invalid });
    if ('name' in updates && !updates.name) {
      return res.status(400).json({ success: false, message: 'Pet name cannot be empty' });
    }
    if (req.file && !req.file.mimetype?.startsWith('image/')) {
      return res.status(400).json({ success: false, message: 'The pet photo must be an image' });
    }
    if (!Object.keys(updates).length && !req.file) {
      return res.status(400).json({ success: false, message: 'Nothing to update' });
    }
    if (req.file) {
      const result = await uploadFile(req.file.buffer, 'pets', req.file.mimetype);
      updates.avatar_url = result.secure_url;
    }
    // The old avatar is kept on purpose: adoption listings may reuse its URL.
    const { data, error } = await supabase.from('pets').update(updates)
      .eq('id', req.params.id).eq('owner_id', req.user.id).select('*').maybeSingle();
    if (error || !data) removeStoredFile(updates.avatar_url, { prefix: 'pets/', label: 'Pet avatar' });
    if (error) throw error;
    if (!data) return res.status(404).json({ success: false, message: 'Pet not found' });

    // Invalidate the pets list
    cache.invalidate(petsKey(req.user.id));
    invalidateVaccinations(req.user.id, data.id);

    res.json({ success: true, pet: data });
  } catch (err) {
    handleError(res, err, 'updatePet');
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
    // A vet's scans of this pet are cascaded too, so every user's "all" and
    // per-type history lists are dropped, not just the owner's.
    cache.invalidate(petsKey(req.user.id));
    cache.invalidatePattern(`ai_predictions_pet_${req.params.id}_`);
    cache.invalidatePattern('ai_predictions_all_');
    cache.invalidatePattern('ai_predictions_type_');
    invalidateVaccinations(req.user.id, req.params.id);
    invalidatePetOwner(req.params.id);

    res.json({ success: true, message: 'Pet deleted' });
  } catch (err) {
    handleError(res, err, 'deletePet');
  }
};

module.exports = { getMyPets, getPet, createPet, updatePet, deletePet };
