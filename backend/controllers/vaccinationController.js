const supabase = require('../config/supabase');
const cache = require('../utils/cache');
const { canAccessPet, requirePetAccess, pick } = require('../utils/access');
const { uploadFile, deleteFile } = require('../utils/storageUpload');
const { storagePathFromUrl } = require('../utils/storagePath');
const { HttpError, fail, handleError: sendError } = require('../utils/http');
const { isUuid } = require('../utils/validation');
const {
  computeSchedule, suggestNextDue, todayInKarachi, isValidDate, addDays, UPCOMING_DAYS,
} = require('../utils/vaccineSchedule');
const { resolveRegion, knownCountry } = require('../utils/region');
const { todayIn } = require('../utils/timeZone');

const VACC_TTL = 180; // 3 minutes

// Every key of one user's upcoming list starts with this prefix: the base key
// holds a small marker and each (today, country) variant has its own entry.
// Dropping the base key (petController does that) or the whole prefix makes
// every variant stale.
const upcomingKey = (userId) => `vaccinations_upcoming_${userId}`;
const upcomingVariantKey = (userId, today, country) => `${upcomingKey(userId)}:${today}:${country || ''}`;
const perPetKey = (petId) => `vaccinations_pet_${petId}`;

const PET_SELECT = 'id, owner_id, name, species, breed, age_years, created_at';
// Two joins to `users` need aliases + FK column hints or PostgREST rejects them.
const RECORD_SELECT = '*, vet:users!vet_id(name), adder:users!added_by(name)';
const RECORD_FIELDS = ['vaccine_name', 'administered_date', 'next_due_date', 'dose_number', 'batch_number', 'clinic_name', 'notes'];
const CERT_TYPES = ['image/jpeg', 'image/png', 'image/webp', 'image/gif', 'application/pdf'];
const MAX_LEN = { vaccine_name: 255, batch_number: 255, clinic_name: 255, notes: 2000 };

class ValidationError extends HttpError {
  constructor(message) { super(400, message); this.name = 'ValidationError'; }
}

const loadPet = async (petId) => {
  const { data, error } = await supabase.from('pets').select(PET_SELECT).eq('id', petId).maybeSingle();
  if (error) throw error;
  return data;
};

const loadPetRecords = async (petId) => {
  const { data, error } = await supabase.from('vaccinations').select('*').eq('pet_id', petId);
  if (error) throw error;
  return data || [];
};

/** Drop every cached view that includes this pet's vaccinations. */
const invalidateFor = (pet, callerId) => {
  if (!pet) return;
  cache.invalidate(perPetKey(pet.id));
  if (pet.owner_id) cache.invalidatePattern(upcomingKey(pet.owner_id));
  if (callerId && callerId !== pet.owner_id) cache.invalidatePattern(upcomingKey(callerId));
};

/** The caller's calendar date and country: { today, country } (country null when unknown). */
const regionToday = (req) => ({
  today: todayIn(resolveRegion(req).timeZone),
  country: knownCountry(req),
});

// Never throws: a failed file cleanup must not fail the request. Await it where
// the response should only go out once the old file is gone.
const removeCertificate = async (url) => {
  const path = storagePathFromUrl(url);
  if (!path) return;
  try {
    await deleteFile(path);
  } catch (e) {
    console.warn('Vaccination certificate cleanup failed:', e.message);
  }
};

/**
 * Whitelist + clean body fields (multipart sends strings; "" → null) and
 * validate them against the merged record. Throws ValidationError.
 */
const cleanFields = (body, existing = null, today = todayInKarachi()) => {
  const fields = pick(body || {}, RECORD_FIELDS);
  for (const [k, v] of Object.entries(fields)) {
    if (v === null) continue;
    if (typeof v !== 'string' && typeof v !== 'number') throw new ValidationError(`Invalid ${k}`);
    const t = String(v).trim();
    fields[k] = t === '' || t === 'null' ? null : t;
  }

  for (const [k, max] of Object.entries(MAX_LEN)) {
    if (fields[k] && fields[k].length > max) throw new ValidationError(`${k.replace('_', ' ')} is too long (max ${max} characters)`);
  }
  if ('dose_number' in fields && fields.dose_number !== null) {
    const n = Number(fields.dose_number);
    if (!Number.isInteger(n) || n < 1 || n > 10) throw new ValidationError('Dose number must be a whole number from 1 to 10');
    fields.dose_number = n;
  }
  for (const k of ['administered_date', 'next_due_date']) {
    if (fields[k] && !isValidDate(fields[k])) throw new ValidationError(`${k.replace(/_/g, ' ')} must be a real date in YYYY-MM-DD format`);
  }

  const merged = { ...(existing || {}), ...fields };
  if (!merged.vaccine_name) throw new ValidationError('Vaccine name is required');
  if (!merged.administered_date) throw new ValidationError('Administered date is required');
  if (merged.administered_date > today) throw new ValidationError('Administered date cannot be in the future');
  if (merged.next_due_date) {
    if (merged.next_due_date <= merged.administered_date) throw new ValidationError('Next due date must be after the administered date');
    if (merged.next_due_date > addDays(merged.administered_date, 366 * 10)) throw new ValidationError('Next due date is too far in the future');
  }
  return fields;
};

const checkCertificate = (file) => {
  if (file && !CERT_TYPES.includes(file.mimetype)) {
    throw new ValidationError('Certificate must be an image (JPEG, PNG, WebP) or PDF');
  }
};

/**
 * Load a record + its pet and check write permission:
 * pet owner, admin, or the vet who added / administered it.
 */
const loadRecordForWrite = async (id, user, res) => {
  if (!isUuid(id)) { fail(res, 404, 'Vaccination record not found'); return null; }
  const { data: record, error } = await supabase.from('vaccinations').select('*').eq('id', id).maybeSingle();
  if (error) throw error;
  if (!record) { fail(res, 404, 'Vaccination record not found'); return null; }
  const pet = await loadPet(record.pet_id);
  const isOwner = pet && pet.owner_id === user.id;
  const isVetAuthor = user.role === 'vet' && (record.added_by === user.id || record.vet_id === user.id);
  if (isOwner || user.role === 'admin' || isVetAuthor) return { record, pet };
  if (pet && (await canAccessPet(pet.id, user))) {
    fail(res, 403, 'Only the pet owner, an admin or the vet who added this record can change it');
  } else {
    fail(res, 404, 'Vaccination record not found');
  }
  return null;
};

const handleError = (res, err) => sendError(res, err, 'Vaccination error');

// ── POST /api/vaccinations  (multipart; optional `certificate` file) ─────────
const addVaccination = async (req, res) => {
  let uploaded = null;
  try {
    const petId = req.body?.pet_id;
    if (!petId) return fail(res, 400, 'pet_id is required');
    if (!(await requirePetAccess(petId, req.user, res))) return;

    const { today, country } = regionToday(req);
    const fields = cleanFields(req.body, null, today);
    checkCertificate(req.file);
    // Fill next due date / dose number from the standard schedule when not given.
    const [pet, existing] = await Promise.all([loadPet(petId), loadPetRecords(petId)]);
    if (!pet) return fail(res, 404, 'Pet not found');

    const suggestion = suggestNextDue(pet, existing, fields.vaccine_name, fields.administered_date, {
      dose_number: fields.dose_number, today, country,
    });
    let nextDueSource = fields.next_due_date ? 'manual' : null;
    if (!fields.next_due_date && suggestion.next_due_date) {
      fields.next_due_date = suggestion.next_due_date;
      nextDueSource = 'schedule';
    }
    if (fields.dose_number == null && suggestion.dose_number) fields.dose_number = suggestion.dose_number;

    if (req.file) {
      uploaded = await uploadFile(req.file.buffer, 'vaccinations', req.file.mimetype);
      fields.certificate_url = uploaded.secure_url;
    }

    const { data, error } = await supabase.from('vaccinations')
      .insert({
        ...fields,
        pet_id: petId,
        vet_id: req.user.role === 'vet' ? req.user.id : null,
        added_by: req.user.id,
      })
      .select(RECORD_SELECT).single();
    if (error) throw error;
    uploaded = null;

    invalidateFor(pet, req.user.id);
    res.status(201).json({
      success: true,
      vaccination: data,
      suggested_next_due_date: suggestion.next_due_date,
      next_due_source: nextDueSource,
    });
  } catch (err) {
    if (uploaded) removeCertificate(uploaded.secure_url);
    handleError(res, err);
  }
};

// ── PATCH /api/vaccinations/record/:id  (multipart; `certificate`, `remove_certificate`) ──
const updateVaccination = async (req, res) => {
  let uploaded = null;
  try {
    const loaded = await loadRecordForWrite(req.params.id, req.user, res);
    if (!loaded) return;
    const { record, pet } = loaded;

    const fields = cleanFields(req.body, record, regionToday(req).today);
    checkCertificate(req.file);
    const removeCert = ['true', '1', true].includes(req.body?.remove_certificate);
    if (!Object.keys(fields).length && !req.file && !removeCert) return fail(res, 400, 'Nothing to update');

    if (req.file) {
      uploaded = await uploadFile(req.file.buffer, 'vaccinations', req.file.mimetype);
      fields.certificate_url = uploaded.secure_url;
    } else if (removeCert) {
      fields.certificate_url = null;
    }
    fields.updated_at = new Date().toISOString();

    const { data, error } = await supabase.from('vaccinations')
      .update(fields).eq('id', record.id).select(RECORD_SELECT).single();
    if (error) throw error;
    uploaded = null;

    if ('certificate_url' in fields && record.certificate_url && record.certificate_url !== fields.certificate_url) {
      await removeCertificate(record.certificate_url);
    }
    invalidateFor(pet || { id: record.pet_id }, req.user.id);
    res.json({ success: true, vaccination: data });
  } catch (err) {
    if (uploaded) removeCertificate(uploaded.secure_url);
    handleError(res, err);
  }
};

// ── DELETE /api/vaccinations/record/:id ──────────────────────────────────────
const deleteVaccination = async (req, res) => {
  try {
    const loaded = await loadRecordForWrite(req.params.id, req.user, res);
    if (!loaded) return;
    const { record, pet } = loaded;
    const { error } = await supabase.from('vaccinations').delete().eq('id', record.id);
    if (error) throw error;
    if (record.certificate_url) await removeCertificate(record.certificate_url);
    invalidateFor(pet || { id: record.pet_id }, req.user.id);
    res.json({ success: true, message: 'Vaccination record deleted' });
  } catch (err) {
    handleError(res, err);
  }
};

// ── GET /api/vaccinations/record/:id ─────────────────────────────────────────
const getVaccinationRecord = async (req, res) => {
  try {
    if (!isUuid(req.params.id)) return fail(res, 404, 'Vaccination record not found');
    const { data, error } = await supabase.from('vaccinations')
      .select(RECORD_SELECT).eq('id', req.params.id).maybeSingle();
    if (error) throw error;
    if (!data || !(await canAccessPet(data.pet_id, req.user))) return fail(res, 404, 'Vaccination record not found');
    res.json({ success: true, vaccination: data });
  } catch (err) {
    handleError(res, err);
  }
};

// ── GET /api/vaccinations/:pet_id - full history, newest first ───────────────
const getVaccinations = async (req, res) => {
  try {
    const { pet_id } = req.params;
    if (!(await requirePetAccess(pet_id, req.user, res))) return;
    const cacheKey = perPetKey(pet_id);
    const cached = cache.get(cacheKey);
    if (cached) return res.json({ success: true, vaccinations: cached, cached: true });

    const { data, error } = await supabase.from('vaccinations')
      .select(RECORD_SELECT).eq('pet_id', pet_id)
      .order('administered_date', { ascending: false, nullsFirst: false })
      .order('created_at', { ascending: false });
    if (error) throw error;

    cache.set(cacheKey, data || [], VACC_TTL);
    res.json({ success: true, vaccinations: data || [] });
  } catch (err) {
    handleError(res, err);
  }
};

// ── GET /api/vaccinations/:pet_id/schedule ───────────────────────────────────
const getSchedule = async (req, res) => {
  try {
    const { pet_id } = req.params;
    if (!(await requirePetAccess(pet_id, req.user, res))) return;
    const [pet, records] = await Promise.all([loadPet(pet_id), loadPetRecords(pet_id)]);
    if (!pet) return fail(res, 404, 'Pet not found');
    const schedule = computeSchedule(pet, records, regionToday(req));
    res.json({
      success: true,
      pet: { id: pet.id, name: pet.name, species: pet.species, age_years: pet.age_years },
      ...schedule,
    });
  } catch (err) {
    handleError(res, err);
  }
};

// ── GET /api/vaccinations/:pet_id/suggest?vaccine_name=&administered_date=&exclude_id= ──
const getSuggestion = async (req, res) => {
  try {
    const { pet_id } = req.params;
    const { vaccine_name, administered_date, exclude_id } = req.query;
    if (!(await requirePetAccess(pet_id, req.user, res))) return;
    if (!vaccine_name || typeof vaccine_name !== 'string' || vaccine_name.length > 255 || !isValidDate(administered_date)) {
      return fail(res, 400, 'vaccine_name and administered_date (YYYY-MM-DD) are required');
    }
    const [pet, records] = await Promise.all([loadPet(pet_id), loadPetRecords(pet_id)]);
    if (!pet) return fail(res, 404, 'Pet not found');
    res.json({
      success: true,
      ...suggestNextDue(pet, records, vaccine_name, administered_date, {
        ...regionToday(req),
        excludeId: typeof exclude_id === 'string' ? exclude_id : undefined,
      }),
    });
  } catch (err) {
    handleError(res, err);
  }
};

// ── GET /api/vaccinations/upcoming - the caller's own pets: overdue, due within
//    30 days, and core vaccines never started ─────────────────────────────────
/**
 * Due / overdue / soon vaccinations across the user's pets (3-minute cache).
 * Returns { vaccinations, summary, today, cached } (no `today` for a user
 * without pets, as before; `cached` is true on a cache hit). Shared with the
 * notifications feed; treat the arrays as read-only (they are cached).
 * opts: { today: 'YYYY-MM-DD' in the user's zone (default: today in Karachi),
 *         country: 'GB' (default: none, which keeps the Pakistan rules) }.
 */
const loadUpcomingVaccinations = async (userId, { today: todayOpt, country: countryOpt } = {}) => {
  const today = isValidDate(todayOpt) ? todayOpt : todayInKarachi();
  const country = typeof countryOpt === 'string' && /^[A-Z]{2}$/.test(countryOpt) ? countryOpt : null;
  const markerKey = upcomingKey(userId);
  const cacheKey = upcomingVariantKey(userId, today, country);
  const marker = cache.get(markerKey);
  const hit = marker ? cache.get(cacheKey) : null;
  if (hit && hit.marker === marker) return { ...hit.payload, cached: true };
  const storeMarker = marker || { at: Date.now() };
  const store = (payload) => {
    // The marker lives as long as the newest variant, so a variant never outlives it.
    cache.set(markerKey, storeMarker, VACC_TTL);
    cache.set(cacheKey, { marker: storeMarker, payload }, VACC_TTL);
  };

  const { data: pets, error: petsError } = await supabase.from('pets').select(PET_SELECT).eq('owner_id', userId);
  if (petsError) throw petsError;
  const empty = { vaccinations: [], summary: { overdue: 0, due_soon: 0, upcoming: 0, not_started: 0 } };
  if (!pets?.length) {
    // Cached too (createPet invalidates it), so pet-less users don't query on every visit.
    store(empty);
    return { ...empty, cached: false };
  }

  const { data: records, error } = await supabase.from('vaccinations')
    .select('*').in('pet_id', pets.map((p) => p.id));
  if (error) throw error;

  const byPet = new Map(pets.map((p) => [p.id, []]));
  (records || []).forEach((r) => byPet.get(r.pet_id)?.push(r));

  const list = [];
  for (const pet of pets) {
    const sched = computeSchedule(pet, byPet.get(pet.id), { today, country });
    for (const item of sched.items) {
      const dated = item.next_due_date && item.days_until <= UPCOMING_DAYS;
      // Core vaccines never given count even when the age is unknown, the same
      // as the Vaccinations screen, so Home never says "Vaccines OK" for a pet
      // that has had none. The notification feed skips not_started items.
      const startNow = item.status === 'not_started' && item.core;
      if (!dated && !startNow) continue;
      list.push({
        id: `${pet.id}:${item.vaccine_key}`,
        record_id: item.last_record?.id || null,
        pet_id: pet.id,
        pet_name: pet.name,
        pets: { name: pet.name },
        vaccine_key: item.vaccine_key,
        vaccine_name: item.vaccine_name,
        core: item.core,
        status: item.status,
        next_due_date: item.next_due_date,
        days_until: item.days_until,
        last_given: item.last_given,
        dose_label: item.dose_label,
        note: item.note,
      });
    }
  }
  const rank = { overdue: 0, due_soon: 1, upcoming: 2, not_started: 3 };
  list.sort((a, b) => (rank[a.status] - rank[b.status])
    || String(a.next_due_date || '9999').localeCompare(String(b.next_due_date || '9999'))
    || a.pet_name.localeCompare(b.pet_name));

  const summary = { overdue: 0, due_soon: 0, upcoming: 0, not_started: 0 };
  list.forEach((i) => { summary[i.status] = (summary[i.status] || 0) + 1; });

  const payload = { vaccinations: list, summary, today };
  store(payload);
  return { ...payload, cached: false };
};

const getUpcomingVaccinations = async (req, res) => {
  try {
    const { cached, ...payload } = await loadUpcomingVaccinations(req.user.id, regionToday(req));
    if (cached) return res.json({ success: true, ...payload, cached: true });
    res.json({ success: true, ...payload });
  } catch (err) {
    handleError(res, err);
  }
};

module.exports = {
  addVaccination,
  updateVaccination,
  deleteVaccination,
  getVaccinationRecord,
  getVaccinations,
  getSchedule,
  getSuggestion,
  getUpcomingVaccinations,
  loadUpcomingVaccinations,
  _internal: { cleanFields, storagePathFromUrl, ValidationError },
};
