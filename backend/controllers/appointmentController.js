const supabase = require('../config/supabase');
const { pick, canAccessPet } = require('../utils/access');
const { ACTIVE_STATUSES, MIN, clinicDayRange, epochToClinic, clinicToday, findFreeSlot, isValidDate } = require('../utils/slots');
const { fetchAvailability, fetchActiveAppointments, fetchVetTimeZone } = require('./vetController');
const { fail, handleError } = require('../utils/http');
const { isUuid } = require('../utils/validation');
const cache = require('../utils/cache');
const { TTL, keys } = require('../utils/cacheKeys');
const caps = require('../utils/schemaCaps');

const SELECT = '*, pets(name, species), owner:users!owner_id(name, email), vet:users!vet_id(name, email)';
const MAX_BOOKING_DAYS_AHEAD = 90;
// An active appointment stays "upcoming" this long after its start, so today's
// visits remain on the vet's list until they're completed.
const UPCOMING_GRACE_MS = 24 * 60 * MIN;
const TEXT_MAX = 5000;

// Allowed status changes by the assigned vet / admin.
const TRANSITIONS = {
  pending: ['confirmed', 'cancelled', 'completed'],
  confirmed: ['completed', 'cancelled'],
  completed: [],
  cancelled: [],
};
const CONSULTATION_FIELDS = ['diagnosis', 'prescription', 'follow_up_date'];

const isUniqueViolation = (err) => err?.code === '23505';
const SLOT_TAKEN = 'Sorry, that slot just got booked. Please pick another time.';

/**
 * Check that `when` is a real free slot of the vet. The vet's weekly hours are
 * in the vet's own time zone (Asia/Karachi unless the vet saved another one).
 * Returns { ok, slot } or { ok: false, status, message }.
 */
const validateSlot = async (vetId, when, excludeId) => {
  const ms = new Date(when).getTime();
  if (!when || !Number.isFinite(ms)) return { ok: false, status: 400, message: 'appointment_date must be a valid date/time' };
  const now = Date.now();
  if (ms <= now) return { ok: false, status: 409, message: 'That time is in the past. Please pick another slot.' };
  if (ms > now + MAX_BOOKING_DAYS_AHEAD * 24 * 60 * MIN) {
    return { ok: false, status: 400, message: `Appointments can be booked up to ${MAX_BOOKING_DAYS_AHEAD} days ahead` };
  }
  const tz = await fetchVetTimeZone(vetId);
  const { date } = epochToClinic(ms, tz);
  const range = clinicDayRange(date, tz);
  const [availability, appointments] = await Promise.all([
    fetchAvailability(vetId),
    fetchActiveAppointments(vetId, range.start, range.end),
  ]);
  const result = findFreeSlot(ms, availability, appointments, { now, excludeId, timeZone: tz });
  if (!result.ok) return { ok: false, status: 409, message: `${result.reason}. Please pick another slot.` };
  return { ok: true, slot: result.slot };
};

const cleanText = (v) => {
  if (v === null) return null;
  if (typeof v !== 'string') return undefined;
  const t = v.trim();
  return t ? t.slice(0, TEXT_MAX) : null;
};

// POST /api/appointments   { pet_id, vet_id, appointment_date, reason }
const createAppointment = async (req, res) => {
  try {
    const { pet_id, vet_id, appointment_date } = req.body || {};
    if (!isUuid(pet_id) || !isUuid(vet_id)) return fail(res, 400, 'Please choose a pet and a vet.');
    if (vet_id === req.user.id) return fail(res, 400, 'You cannot book an appointment with yourself');
    const reason = cleanText(req.body.reason);
    if (!reason) return fail(res, 400, 'Please give a reason for the visit');

    // You can only book for your own pet, and only with a real vet.
    const [{ data: pet, error: petErr }, { data: vet, error: vetErr }] = await Promise.all([
      supabase.from('pets').select('id').eq('id', pet_id).eq('owner_id', req.user.id).maybeSingle(),
      supabase.from('users').select('id').eq('id', vet_id).eq('role', 'vet').maybeSingle(),
    ]);
    if (petErr || vetErr) throw petErr || vetErr;
    if (!pet) return fail(res, 404, 'Pet not found');
    if (!vet) return fail(res, 400, 'Invalid vet');

    const check = await validateSlot(vet_id, appointment_date);
    if (!check.ok) return fail(res, check.status, check.message, { code: check.status === 409 ? 'slot_unavailable' : undefined });

    const { data, error } = await supabase.from('appointments')
      .insert({
        pet_id,
        owner_id: req.user.id,
        vet_id,
        appointment_date: check.slot.start,
        duration_minutes: check.slot.slot_minutes,
        reason,
        status: 'pending',
      })
      .select(SELECT).single();
    if (isUniqueViolation(error)) return fail(res, 409, SLOT_TAKEN, { code: 'slot_unavailable' });
    if (error) throw error;
    res.status(201).json({ success: true, appointment: data });
  } catch (err) {
    handleError(res, err, 'createAppointment');
  }
};

const scopeQuery = (query, req) => {
  if (req.user.role === 'vet') return query.eq('vet_id', req.user.id);
  if (req.user.role === 'admin') return query;
  return query.eq('owner_id', req.user.id); // 'user' and anyone else: only their own bookings
};

// GET /api/appointments?scope=upcoming|past&pet_id=&status=
const getAppointments = async (req, res) => {
  try {
    const { scope, pet_id, status } = req.query;
    if (scope && !['upcoming', 'past', 'all'].includes(scope)) return fail(res, 400, 'scope must be upcoming, past or all');
    if (pet_id && !isUuid(pet_id)) return fail(res, 400, 'Invalid pet_id');
    if (status && !Object.keys(TRANSITIONS).includes(status)) return fail(res, 400, 'Invalid status');

    const cutoff = new Date(Date.now() - UPCOMING_GRACE_MS).toISOString();
    let query = scopeQuery(supabase.from('appointments').select(SELECT), req);
    if (pet_id) query = query.eq('pet_id', pet_id);
    if (status) query = query.eq('status', status);

    if (scope === 'upcoming') {
      query = query.in('status', ACTIVE_STATUSES).gte('appointment_date', cutoff)
        .order('appointment_date', { ascending: true });
    } else if (scope === 'past') {
      query = query.or(`status.in.(completed,cancelled),appointment_date.lt."${cutoff}"`)
        .order('appointment_date', { ascending: false });
    } else {
      query = query.order('appointment_date', { ascending: true });
    }

    const { data, error } = await query.limit(300);
    if (error) throw error;
    res.json({ success: true, appointments: data || [] });
  } catch (err) {
    handleError(res, err, 'getAppointments');
  }
};

const loadForUser = async (id, user) => {
  if (!isUuid(id)) return null;
  const { data, error } = await supabase.from('appointments').select(SELECT).eq('id', id).maybeSingle();
  if (error) throw error;
  if (!data) return null;
  const allowed = data.owner_id === user.id || data.vet_id === user.id || user.role === 'admin';
  return allowed ? data : null;
};

// GET /api/appointments/:id
const getAppointment = async (req, res) => {
  try {
    const appt = await loadForUser(req.params.id, req.user);
    if (!appt) return fail(res, 404, 'Appointment not found');
    res.json({ success: true, appointment: appt });
  } catch (err) {
    handleError(res, err, 'getAppointment');
  }
};

// PATCH /api/appointments/:id
//   vet (assigned): status, notes, diagnosis, prescription, follow_up_date
//   admin:          status, notes
//   owner:          { status: 'cancelled' } before the start, or { appointment_date } to reschedule
const updateAppointment = async (req, res) => {
  try {
    const appt = await loadForUser(req.params.id, req.user);
    if (!appt) return fail(res, 404, 'Appointment not found');

    const body = req.body || {};
    const isVet = appt.vet_id === req.user.id;
    // An admin who booked this visit for their own pet cancels or reschedules
    // it like any owner (same rules); every other change goes through staff.
    const bodyKeys = Object.keys(body);
    const ownerRequest = bodyKeys.length === 1
      && ((bodyKeys[0] === 'status' && body.status === 'cancelled') || bodyKeys[0] === 'appointment_date');
    const actsAsOwner = !isVet && appt.owner_id === req.user.id && ownerRequest;
    const isStaff = !actsAsOwner && (isVet || req.user.role === 'admin');
    const now = Date.now();
    const startMs = new Date(appt.appointment_date).getTime();
    // The visit's date is the vet's local date (the vet's own time zone).
    const visitDate = async () => epochToClinic(startMs, await fetchVetTimeZone(appt.vet_id)).date;
    let updates;

    if (isStaff) {
      const allowed = isVet ? ['status', 'notes', ...CONSULTATION_FIELDS] : ['status', 'notes'];
      const extra = Object.keys(body).filter((k) => !allowed.includes(k));
      if (extra.length) return fail(res, 403, `Not allowed to change: ${extra.join(', ')}`);
      updates = pick(body, allowed);

      if (updates.status !== undefined && updates.status !== appt.status) {
        if (!(TRANSITIONS[appt.status] || []).includes(updates.status)) {
          return fail(res, 400, `This visit can't be marked ${updates.status} now.`);
        }
        if (updates.status === 'completed' && (await visitDate()) > clinicToday(now, await fetchVetTimeZone(appt.vet_id))) {
          return fail(res, 400, 'An appointment can only be completed on or after its date');
        }
      } else {
        delete updates.status;
      }

      const finalStatus = updates.status || appt.status;
      const consultation = CONSULTATION_FIELDS.filter((k) => updates[k] !== undefined);
      if (consultation.length && finalStatus !== 'completed') {
        return fail(res, 400, 'Consultation details can only be recorded when completing the appointment');
      }

      for (const k of ['notes', 'diagnosis', 'prescription']) {
        if (updates[k] === undefined) continue;
        const v = cleanText(updates[k]);
        if (v === undefined) return fail(res, 400, `${k} must be text`);
        updates[k] = v;
      }
      if (updates.follow_up_date !== undefined) {
        if (updates.follow_up_date === null || updates.follow_up_date === '') updates.follow_up_date = null;
        else if (!isValidDate(updates.follow_up_date)) return fail(res, 400, 'follow_up_date must be YYYY-MM-DD');
        else if (updates.follow_up_date < (await visitDate())) return fail(res, 400, "The follow-up date can't be before the visit.");
      }
    } else {
      // Owner
      const keys = Object.keys(body);
      if (keys.length === 1 && keys[0] === 'status' && body.status === 'cancelled') {
        if (!ACTIVE_STATUSES.includes(appt.status)) return fail(res, 400, `This appointment is already ${appt.status}`);
        if (startMs <= now) return fail(res, 400, 'Appointments can only be cancelled before they start');
        updates = { status: 'cancelled' };
      } else if (keys.length === 1 && keys[0] === 'appointment_date') {
        if (!ACTIVE_STATUSES.includes(appt.status)) return fail(res, 400, `This appointment is already ${appt.status}`);
        if (startMs <= now) return fail(res, 400, 'Appointments can only be rescheduled before they start');
        const check = await validateSlot(appt.vet_id, body.appointment_date, appt.id);
        if (!check.ok) return fail(res, check.status, check.message, { code: check.status === 409 ? 'slot_unavailable' : undefined });
        updates = { appointment_date: check.slot.start, duration_minutes: check.slot.slot_minutes, status: 'pending' };
      } else {
        return fail(res, 403, 'You can only cancel or reschedule your appointment');
      }
    }

    if (!Object.keys(updates).length) return fail(res, 400, 'Nothing to update');
    updates.updated_at = new Date().toISOString();

    // Every cancel path (owner, assigned vet, admin) records who cancelled and
    // when (migration 005), so the other side's inbox can say who did it.
    // Before the migration these columns don't exist and are left out.
    const cancelling = updates.status === 'cancelled' && appt.status !== 'cancelled';
    if (cancelling && (await caps.has('cancelAudit')) !== false) {
      updates.cancelled_by = req.user.id;
      updates.cancelled_at = updates.updated_at;
    }
    const save = () => supabase.from('appointments')
      .update(updates).eq('id', appt.id).select(SELECT).single();
    let { data, error } = await save();
    if (error && updates.cancelled_by && caps.isMissingSchema(error)) {
      caps.markMissing('cancelAudit');
      delete updates.cancelled_by;
      delete updates.cancelled_at;
      ({ data, error } = await save());
    }
    if (isUniqueViolation(error)) return fail(res, 409, SLOT_TAKEN, { code: 'slot_unavailable' });
    if (error) throw error;
    res.json({ success: true, appointment: data });
  } catch (err) {
    handleError(res, err, 'updateAppointment');
  }
};

// GET /api/appointments/history?pet_id=   - completed consultations
//   with pet_id: owner, admin, or a vet who has seen the pet (sees all vets' consultations for it)
//   without:     owner → all own pets; vet → consultations they performed; admin → all
const getHistory = async (req, res) => {
  try {
    const { pet_id } = req.query;
    let query = supabase.from('appointments').select(SELECT).eq('status', 'completed');
    if (pet_id) {
      if (!isUuid(pet_id) || !(await canAccessPet(pet_id, req.user))) return fail(res, 404, 'Pet not found');
      query = query.eq('pet_id', pet_id);
    } else {
      query = scopeQuery(query, req);
    }
    const { data, error } = await query.order('appointment_date', { ascending: false }).limit(200);
    if (error) throw error;
    res.json({ success: true, history: data || [] });
  } catch (err) {
    handleError(res, err, 'getHistory');
  }
};

// GET /api/appointments/vets - kept for older clients; /api/vets has the full profile.
const getVets = async (req, res) => {
  try {
    const vets = await cache.getOrLoad(keys.vetBasicList(), TTL.VETS, async () => {
      const { data, error } = await supabase.from('users')
        .select('id, name, email, avatar_url').eq('role', 'vet');
      if (error) throw error;
      return data || [];
    });
    res.json({ success: true, vets });
  } catch (err) {
    handleError(res, err, 'getVets');
  }
};

module.exports = { createAppointment, getAppointments, getAppointment, updateAppointment, getHistory, getVets };
