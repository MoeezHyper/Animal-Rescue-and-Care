const supabase = require('../config/supabase');
const {
  ACTIVE_STATUSES, MIN, isValidDate, clinicToday, addDays, clinicDayRange,
  generateSlots, validateSchedule, dayOfWeek, CLINIC_TZ,
} = require('../utils/slots');
const { fail, handleError } = require('../utils/http');
const { isUuid } = require('../utils/validation');
const cache = require('../utils/cache');
const { TTL, keys, invalidateVets } = require('../utils/cacheKeys');

const PROFILE_FIELDS = ['specialization', 'clinic_name', 'clinic_address', 'phone', 'bio', 'experience_years', 'consultation_fee'];
const MAX_DAYS = 31;
const MAX_LONGEST_SLOT = 240; // minutes; matches the DB check on slot_minutes

// PostgREST returns a one-to-one embed as an object, but be tolerant of arrays.
const one = (v) => (Array.isArray(v) ? v[0] || null : v || null);

const sortAvailability = (rows = []) =>
  [...rows].sort((a, b) => a.day_of_week - b.day_of_week || String(a.start_time).localeCompare(String(b.start_time)));

/** Active (pending/confirmed) appointments of a vet that could overlap [fromMs, toMs). */
const fetchActiveAppointments = async (vetId, fromMs, toMs) => {
  const { data, error } = await supabase.from('appointments')
    .select('id, appointment_date, duration_minutes, status')
    .eq('vet_id', vetId)
    .in('status', ACTIVE_STATUSES)
    .gte('appointment_date', new Date(fromMs - MAX_LONGEST_SLOT * MIN).toISOString())
    .lt('appointment_date', new Date(toMs).toISOString());
  if (error) throw error;
  return data || [];
};

const loadAvailability = async (vetId) => {
  const { data, error } = await supabase.from('vet_availability')
    .select('id, day_of_week, start_time, end_time, slot_minutes')
    .eq('vet_id', vetId);
  if (error) throw error;
  return sortAvailability(data || []);
};

/**
 * A vet's weekly schedule. Cached (it changes only through
 * updateMyAvailability, which invalidates it); appointments are never cached,
 * so a slot that was just booked disappears immediately.
 * `fresh: true` bypasses the cache (used when replacing the schedule).
 * The returned array is shared — callers must not modify it.
 */
const fetchAvailability = (vetId, { fresh = false } = {}) =>
  fresh ? loadAvailability(vetId) : cache.getOrLoad(keys.vetAvailability(vetId), TTL.VETS, () => loadAvailability(vetId));

const fetchVetUser = async (id) => {
  if (!isUuid(id)) return null;
  return cache.getOrLoad(keys.vetUser(id), TTL.VETS, async () => {
    const { data, error } = await supabase.from('users')
      .select('id, name, email, avatar_url').eq('id', id).eq('role', 'vet').maybeSingle();
    if (error) throw error;
    return data; // null (not a vet) is not cached
  });
};

const shapeVet = (u, profile, hasAvailability) => ({
  id: u.id,
  name: u.name,
  email: u.email,
  avatar_url: u.avatar_url,
  ...Object.fromEntries(PROFILE_FIELDS.map((k) => [k, profile?.[k] ?? null])),
  has_profile: Boolean(profile),
  has_availability: Boolean(hasAvailability),
});

/** The whole vet directory, shaped and sorted (bookable vets first, then by name). */
const loadVetDirectory = async () => {
  // vet_availability is small (a few rows per vet): read the vet ids that have a
  // schedule in parallel with the users query instead of after it.
  const [{ data: users, error }, { data: avail, error: aErr }] = await Promise.all([
    supabase.from('users')
      .select('id, name, email, avatar_url, vet_profiles(*)')
      .eq('role', 'vet')
      .order('name'),
    supabase.from('vet_availability').select('vet_id'),
  ]);
  if (error) throw error;
  if (aErr) throw aErr;
  const withAvailability = new Set((avail || []).map((a) => a.vet_id));

  const vets = (users || []).map((u) => shapeVet(u, one(u.vet_profiles), withAvailability.has(u.id)));
  vets.sort((a, b) => Number(b.has_availability) - Number(a.has_availability) || String(a.name).localeCompare(String(b.name)));
  return vets;
};

// GET /api/vets?q=
const listVets = async (req, res) => {
  try {
    // Same for every signed-in user → one shared cached copy; filtered per request.
    let vets = await cache.getOrLoad(keys.vetList(), TTL.VETS, loadVetDirectory);

    const q = String(req.query.q || '').trim().toLowerCase();
    if (q) {
      vets = vets.filter((v) => [v.name, v.specialization, v.clinic_name, v.clinic_address]
        .some((f) => String(f || '').toLowerCase().includes(q)));
    }
    res.json({ success: true, vets });
  } catch (err) {
    handleError(res, err, 'listVets');
  }
};

// GET /api/vets/:id
const getVet = async (req, res) => {
  try {
    const id = req.params.id;
    if (!isUuid(id)) return fail(res, 404, 'Vet not found');
    const vet = await cache.getOrLoad(keys.vetDetail(id), TTL.VETS, async () => {
      const [user, { data: profile, error: pErr }, availability] = await Promise.all([
        fetchVetUser(id),
        supabase.from('vet_profiles').select('*').eq('user_id', id).maybeSingle(),
        fetchAvailability(id),
      ]);
      if (pErr) throw pErr;
      if (!user) return null;
      return { ...shapeVet(user, profile, availability.length > 0), availability };
    });
    if (!vet) return fail(res, 404, 'Vet not found');
    res.json({ success: true, vet, timezone: CLINIC_TZ });
  } catch (err) {
    handleError(res, err, 'getVet');
  }
};

// GET /api/vets/:id/slots?date=YYYY-MM-DD   or   ?days=7 (optionally with &from=YYYY-MM-DD)
const getSlots = async (req, res) => {
  try {
    // The schedule read doesn't depend on the role check: run both at once.
    const [user, availability] = await Promise.all([
      fetchVetUser(req.params.id),
      isUuid(req.params.id) ? fetchAvailability(req.params.id) : [],
    ]);
    if (!user) return fail(res, 404, 'Vet not found');

    const now = Date.now();
    const today = clinicToday(now);
    const single = req.query.date !== undefined;
    const startDate = single ? req.query.date : (req.query.from || today);
    if (!isValidDate(startDate)) return fail(res, 400, 'date must be YYYY-MM-DD');

    let days = 1;
    if (!single) {
      days = req.query.days === undefined ? 7 : Number(req.query.days);
      if (!Number.isInteger(days) || days < 1 || days > MAX_DAYS) return fail(res, 400, `days must be 1–${MAX_DAYS}`);
    }

    const dates = Array.from({ length: days }, (_, i) => addDays(startDate, i));
    // Nothing to compute for past dates or vets without a schedule.
    const relevant = dates.filter((d) => d >= today);
    const appointments = availability.length && relevant.length
      ? await fetchActiveAppointments(user.id, clinicDayRange(relevant[0]).start, clinicDayRange(relevant[relevant.length - 1]).end)
      : [];

    const result = dates.map((date) => ({
      date,
      day_of_week: dayOfWeek(date),
      slots: date < today ? [] : generateSlots(date, availability, appointments, { now }),
    }));

    if (single) return res.json({ success: true, timezone: CLINIC_TZ, date: startDate, slots: result[0].slots });
    res.json({ success: true, timezone: CLINIC_TZ, days: result });
  } catch (err) {
    handleError(res, err, 'getSlots');
  }
};

// ─── Vet self-management ─────────────────────────────────────────────────────

const TEXT_LIMITS = { specialization: 255, clinic_name: 255, clinic_address: 1000, phone: 50, bio: 3000 };

/** Validate profile body. Returns { updates } or { error }. */
const validateProfile = (body = {}) => {
  const updates = {};
  for (const [field, max] of Object.entries(TEXT_LIMITS)) {
    if (body[field] === undefined) continue;
    if (body[field] !== null && typeof body[field] !== 'string') return { error: `${field} must be text` };
    const v = (body[field] || '').trim();
    if (v.length > max) return { error: `${field} is too long (max ${max} characters)` };
    updates[field] = v || null;
  }
  if (updates.phone && !/^[+\d][\d\s()-]{4,19}$/.test(updates.phone)) return { error: 'phone looks invalid' };

  if (body.experience_years !== undefined) {
    if (body.experience_years === null || body.experience_years === '') updates.experience_years = null;
    else {
      const n = Number(body.experience_years);
      if (!Number.isInteger(n) || n < 0 || n > 80) return { error: 'experience_years must be a whole number 0–80' };
      updates.experience_years = n;
    }
  }
  if (body.consultation_fee !== undefined) {
    if (body.consultation_fee === null || body.consultation_fee === '') updates.consultation_fee = null;
    else {
      const n = Number(body.consultation_fee);
      if (!Number.isFinite(n) || n < 0 || n > 10000000) return { error: 'consultation_fee must be a positive number' };
      updates.consultation_fee = Math.round(n * 100) / 100;
    }
  }
  return { updates };
};

// GET /api/vets/me/profile
const getMyProfile = async (req, res) => {
  try {
    const { data, error } = await supabase.from('vet_profiles').select('*').eq('user_id', req.user.id).maybeSingle();
    if (error) throw error;
    res.json({ success: true, profile: data || { user_id: req.user.id, ...Object.fromEntries(PROFILE_FIELDS.map((k) => [k, null])) } });
  } catch (err) {
    handleError(res, err, 'getMyProfile');
  }
};

// PUT /api/vets/me/profile
const updateMyProfile = async (req, res) => {
  try {
    const { updates, error: vErr } = validateProfile(req.body);
    if (vErr) return fail(res, 400, vErr);
    const { data, error } = await supabase.from('vet_profiles')
      .upsert({ ...updates, user_id: req.user.id, updated_at: new Date().toISOString() }, { onConflict: 'user_id' })
      .select('*').single();
    if (error) throw error;
    invalidateVets(req.user.id);
    res.json({ success: true, profile: data });
  } catch (err) {
    handleError(res, err, 'updateMyProfile');
  }
};

// GET /api/vets/me/availability
const getMyAvailability = async (req, res) => {
  try {
    res.json({ success: true, timezone: CLINIC_TZ, availability: await fetchAvailability(req.user.id) });
  } catch (err) {
    handleError(res, err, 'getMyAvailability');
  }
};

// PUT /api/vets/me/availability   body: { availability: [{ day_of_week, start_time, end_time, slot_minutes }] }
// Replaces the whole weekly schedule. Existing appointments are not touched.
const updateMyAvailability = async (req, res) => {
  try {
    const input = Array.isArray(req.body) ? req.body : req.body?.availability;
    const { rows, error: vErr } = validateSchedule(input);
    if (vErr) return fail(res, 400, vErr);

    const previous = await fetchAvailability(req.user.id, { fresh: true });
    const { error: delErr } = await supabase.from('vet_availability').delete().eq('vet_id', req.user.id);
    if (delErr) throw delErr;

    if (rows.length) {
      const { error: insErr } = await supabase.from('vet_availability')
        .insert(rows.map((r) => ({ ...r, vet_id: req.user.id })));
      if (insErr) {
        // Put the old schedule back so a failed save doesn't wipe it.
        if (previous.length) {
          const { error: restoreErr } = await supabase.from('vet_availability')
            .insert(previous.map(({ id, ...r }) => ({ ...r, vet_id: req.user.id })));
          if (restoreErr) console.error('updateMyAvailability: restoring old schedule failed:', restoreErr.message);
        }
        throw insErr;
      }
    }
    invalidateVets(req.user.id);
    res.json({ success: true, timezone: CLINIC_TZ, availability: await fetchAvailability(req.user.id, { fresh: true }) });
  } catch (err) {
    // The delete may have gone through even if the insert failed.
    invalidateVets(req.user.id);
    handleError(res, err, 'updateMyAvailability');
  }
};

module.exports = {
  listVets, getVet, getSlots,
  getMyProfile, updateMyProfile, getMyAvailability, updateMyAvailability,
  // shared with appointmentController
  fetchAvailability, fetchActiveAppointments, validateProfile,
};
