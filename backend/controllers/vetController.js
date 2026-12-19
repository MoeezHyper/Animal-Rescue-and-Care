const supabase = require('../config/supabase');
const {
  ACTIVE_STATUSES, MIN, isValidDate, clinicToday, addDays, clinicDayRange,
  generateSlots, validateSchedule, dayOfWeek, CLINIC_TZ,
} = require('../utils/slots');
const { fail, handleError } = require('../utils/http');
const { isUuid } = require('../utils/validation');
const cache = require('../utils/cache');
const { TTL, keys, invalidateVets } = require('../utils/cacheKeys');
const caps = require('../utils/schemaCaps');
const { DEFAULT_TZ, isValidTimeZone } = require('../utils/timeZone');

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
 * The returned array is shared - callers must not modify it.
 */
const fetchAvailability = (vetId, { fresh = false } = {}) =>
  fresh ? loadAvailability(vetId) : cache.getOrLoad(keys.vetAvailability(vetId), TTL.VETS, () => loadAvailability(vetId));

// ─── The vet's own time zone (vet_profiles.time_zone, migration 006) ─────────
// NULL, not migrated yet, or not a valid zone → Asia/Karachi, as before 006.

/**
 * The time zone stored for a vet: { supported, zone }. supported is false while
 * migration 006 has not been run (zone is then always null). Throws on other errors.
 */
const readStoredTimeZone = async (vetId) => {
  if ((await caps.has('vetTimeZone')) === false) return { supported: false, zone: null };
  const { data, error } = await supabase.from('vet_profiles')
    .select('time_zone').eq('user_id', vetId).maybeSingle();
  if (error) {
    if (caps.isMissingSchema(error)) {
      caps.markMissing('vetTimeZone');
      return { supported: false, zone: null };
    }
    throw error;
  }
  return { supported: true, zone: isValidTimeZone(data?.time_zone) ? data.time_zone : null };
};

/** A vet's IANA time zone for slots and bookings (cached; Asia/Karachi when none is saved). */
const fetchVetTimeZone = async (vetId) => {
  if (!isUuid(vetId)) return DEFAULT_TZ;
  if ((await caps.has('vetTimeZone')) === false) return DEFAULT_TZ;
  return cache.getOrLoad(keys.vetTimeZone(vetId), TTL.VETS, async () => (await readStoredTimeZone(vetId)).zone || DEFAULT_TZ);
};

/** Optional body.time_zone → { zone } (null when absent) or { error }. */
const timeZoneFromBody = (body) => {
  const v = body?.time_zone;
  if (v === undefined || v === null || v === '') return { zone: null };
  if (typeof v !== 'string' || !isValidTimeZone(v.trim())) return { error: 'Choose a valid time zone.' };
  return { zone: v.trim() };
};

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
  // The zone the vet's weekly hours are in (Asia/Karachi until the vet saves one).
  time_zone: isValidTimeZone(profile?.time_zone) ? profile.time_zone : DEFAULT_TZ,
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
    res.json({ success: true, vet, timezone: vet.time_zone || CLINIC_TZ });
  } catch (err) {
    handleError(res, err, 'getVet');
  }
};

// GET /api/vets/:id/slots?date=YYYY-MM-DD   or   ?days=7 (optionally with &from=YYYY-MM-DD)
const getSlots = async (req, res) => {
  try {
    // The schedule read doesn't depend on the role check: run both at once.
    // Dates and times are in the vet's own zone (date keys are vet-local dates).
    const [user, availability, tz] = await Promise.all([
      fetchVetUser(req.params.id),
      isUuid(req.params.id) ? fetchAvailability(req.params.id) : [],
      fetchVetTimeZone(req.params.id),
    ]);
    if (!user) return fail(res, 404, 'Vet not found');

    const now = Date.now();
    const today = clinicToday(now, tz);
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
      ? await fetchActiveAppointments(user.id, clinicDayRange(relevant[0], tz).start, clinicDayRange(relevant[relevant.length - 1], tz).end)
      : [];

    const result = dates.map((date) => ({
      date,
      day_of_week: dayOfWeek(date),
      slots: date < today ? [] : generateSlots(date, availability, appointments, { now, timeZone: tz }),
    }));

    if (single) return res.json({ success: true, timezone: tz, date: startDate, slots: result[0].slots });
    res.json({ success: true, timezone: tz, days: result });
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
  // Also accepts US formats like (555) 123-4567 and 555.123.4567.
  if (updates.phone && !/^[+\d(][\d\s().-]{4,24}$/.test(updates.phone)) return { error: 'phone looks invalid' };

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
    // time_zone: null when none is saved yet or migration 006 has not been run.
    const profile = data || { user_id: req.user.id, ...Object.fromEntries(PROFILE_FIELDS.map((k) => [k, null])) };
    res.json({ success: true, profile: { ...profile, time_zone: isValidTimeZone(profile.time_zone) ? profile.time_zone : null } });
  } catch (err) {
    handleError(res, err, 'getMyProfile');
  }
};

// PUT /api/vets/me/profile
const updateMyProfile = async (req, res) => {
  try {
    const { updates, error: vErr } = validateProfile(req.body);
    if (vErr) return fail(res, 400, vErr);
    // The app sends the phone's zone on its own, so a zone this server can't
    // read is ignored rather than blocking the profile save.
    const { zone } = timeZoneFromBody(req.body);

    const row = { ...updates, user_id: req.user.id, updated_at: new Date().toISOString() };
    // The phone's zone is only a first guess: stored when the vet has no zone
    // and no weekly hours yet. Hours set before then are in Pakistan time, and
    // moving them is only done on the hours screen, where the zone is shown.
    if (zone) {
      const stored = await readStoredTimeZone(req.user.id);
      if (stored.supported && !stored.zone) {
        const hours = zone === DEFAULT_TZ ? [] : await fetchAvailability(req.user.id, { fresh: true });
        if (!hours.length) row.time_zone = zone;
      }
    }
    const save = () => supabase.from('vet_profiles').upsert(row, { onConflict: 'user_id' }).select('*').single();
    let { data, error } = await save();
    if (error && row.time_zone && caps.isMissingSchema(error)) {
      caps.markMissing('vetTimeZone');
      delete row.time_zone;
      ({ data, error } = await save());
    }
    if (error) throw error;
    invalidateVets(req.user.id);
    res.json({ success: true, profile: data });
  } catch (err) {
    handleError(res, err, 'updateMyProfile');
  }
};

/** { timezone, time_zone_saved, time_zone_supported } for the vet's own hours screen. */
const ownTimeZoneFields = ({ supported, zone }) => ({
  timezone: zone || DEFAULT_TZ,
  time_zone_saved: Boolean(zone),
  time_zone_supported: Boolean(supported),
});

// GET /api/vets/me/availability
const getMyAvailability = async (req, res) => {
  try {
    const [stored, availability] = await Promise.all([
      readStoredTimeZone(req.user.id),
      fetchAvailability(req.user.id),
    ]);
    res.json({ success: true, ...ownTimeZoneFields(stored), availability });
  } catch (err) {
    handleError(res, err, 'getMyAvailability');
  }
};

/**
 * Save the vet's time zone (creates the profile row if missing). Ignored while
 * migration 006 has not been run. → { supported, zone }
 */
const saveVetTimeZone = async (vetId, zone) => {
  if ((await caps.has('vetTimeZone')) === false) return { supported: false, zone: null };
  const { error } = await supabase.from('vet_profiles')
    .upsert({ user_id: vetId, time_zone: zone, updated_at: new Date().toISOString() }, { onConflict: 'user_id' });
  if (error) {
    if (caps.isMissingSchema(error)) {
      caps.markMissing('vetTimeZone');
      return { supported: false, zone: null };
    }
    throw error;
  }
  return { supported: true, zone };
};

// PUT /api/vets/me/availability
//   body: { availability: [{ day_of_week, start_time, end_time, slot_minutes }], time_zone? }
// Replaces the whole weekly schedule. Existing appointments are not touched.
// time_zone (optional, IANA name): the zone the hours are in.
const updateMyAvailability = async (req, res) => {
  try {
    const input = Array.isArray(req.body) ? req.body : req.body?.availability;
    const { rows, error: vErr } = validateSchedule(input);
    if (vErr) return fail(res, 400, vErr);
    const { zone, error: tzErr } = timeZoneFromBody(Array.isArray(req.body) ? {} : req.body);
    if (tzErr) return fail(res, 400, tzErr);

    // The zone first: if it can't be saved, the schedule is left as it was.
    const savedZone = zone ? await saveVetTimeZone(req.user.id, zone) : null;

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
    const [stored, availability] = await Promise.all([
      savedZone && savedZone.supported ? savedZone : readStoredTimeZone(req.user.id),
      fetchAvailability(req.user.id, { fresh: true }),
    ]);
    res.json({ success: true, ...ownTimeZoneFields(stored), availability });
  } catch (err) {
    // The delete may have gone through even if the insert failed.
    invalidateVets(req.user.id);
    handleError(res, err, 'updateMyAvailability');
  }
};

module.exports = {
  listVets, getVet, getSlots,
  getMyProfile, updateMyProfile, getMyAvailability, updateMyAvailability,
  // shared with appointmentController / notificationController
  fetchAvailability, fetchActiveAppointments, validateProfile, fetchVetTimeZone,
};
