// Slot generation for vet appointments.
//
// Vet availability is stored as clinic-local wall-clock times (TIME columns).
// The clinic time zone is the vet's own IANA zone (vet_profiles.time_zone, see
// vetController.fetchVetTimeZone); Asia/Karachi is the default for every vet
// without one. Every function below takes that zone as an optional last
// argument. For Asia/Karachi (fixed UTC+05:00, no DST) the results are exactly
// the old fixed-offset ones; other zones use utils/timeZone.js (Intl, DST aware).
// Appointment instants are stored as TIMESTAMPTZ and compared in epoch ms.
const tzUtil = require('./timeZone');

const CLINIC_TZ = 'Asia/Karachi';
const CLINIC_OFFSET_MINUTES = 5 * 60; // UTC+05:00
const MIN = 60 * 1000;
const DAY = 24 * 60 * MIN;

const ACTIVE_STATUSES = ['pending', 'confirmed'];

const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const TIME_RE = /^([01]\d|2[0-3]):([0-5]\d)(?::([0-5]\d))?$/;

const pad = (n) => String(n).padStart(2, '0');

/** 'YYYY-MM-DD' → { y, m, d } or null if not a real calendar date. */
const parseDate = (str) => {
  const m = DATE_RE.exec(String(str || ''));
  if (!m) return null;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const probe = new Date(Date.UTC(y, mo - 1, d));
  if (probe.getUTCFullYear() !== y || probe.getUTCMonth() !== mo - 1 || probe.getUTCDate() !== d) return null;
  return { y, m: mo, d };
};

const isValidDate = (str) => parseDate(str) !== null;

/** 'HH:MM' or 'HH:MM:SS' → minutes after midnight, or null. */
const parseTime = (str) => {
  const m = TIME_RE.exec(String(str || '').trim());
  if (!m) return null;
  return Number(m[1]) * 60 + Number(m[2]);
};

/** minutes after midnight → 'HH:MM' */
const formatTime = (minutes) => `${pad(Math.floor(minutes / 60))}:${pad(minutes % 60)}`;

/** Weekday (0 = Sunday) of a calendar date; independent of any time zone. */
const dayOfWeek = (dateStr) => {
  const p = parseDate(dateStr);
  return new Date(Date.UTC(p.y, p.m - 1, p.d)).getUTCDay();
};

/**
 * Clinic-local date + minutes → epoch ms. null only when that wall time does not
 * exist in `tz` (skipped by a DST change); never null for Asia/Karachi.
 */
const clinicToEpoch = (dateStr, minutes, tz = CLINIC_TZ) => tzUtil.zonedToEpoch(tz, dateStr, minutes);

/** Epoch ms → { date: 'YYYY-MM-DD', minutes, seconds, ms } in clinic-local time. */
const epochToClinic = (ms, tz = CLINIC_TZ) => {
  const { date, minutes, seconds, ms: millis } = tzUtil.partsIn(tz, ms);
  return { date, minutes, seconds, ms: millis };
};

/** Epoch ms → ISO string in clinic time with the zone's offset, e.g. 2026-10-26T09:00:00+05:00 */
const toClinicIso = (ms, tz = CLINIC_TZ) => tzUtil.toZonedIso(tz, ms);

/** Today's date in the clinic time zone. */
const clinicToday = (now = Date.now(), tz = CLINIC_TZ) => tzUtil.todayIn(tz, now);

/** dateStr + n days → 'YYYY-MM-DD' */
const addDays = (dateStr, n) => {
  const p = parseDate(dateStr);
  const d = new Date(Date.UTC(p.y, p.m - 1, p.d + n));
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
};

/** UTC range [start, end) covering one clinic-local day (23 or 25 hours on DST change days). */
const clinicDayRange = (dateStr, tz = CLINIC_TZ) => tzUtil.dayRangeIn(tz, dateStr);

const toMs = (value) => (value instanceof Date ? value.getTime() : new Date(value).getTime());

/**
 * Free slots for one clinic-local date.
 * @param {string} dateStr               'YYYY-MM-DD' (clinic-local)
 * @param {Array}  availability          rows { day_of_week, start_time, end_time, slot_minutes }
 * @param {Array}  appointments          active rows { id, appointment_date, duration_minutes }
 * @param {object} opts                  { now: epoch ms, excludeId: appointment id to ignore,
 *                                         timeZone: the vet's IANA zone (default Asia/Karachi) }
 * @returns {Array} [{ start, end, time, slot_minutes }]  start/end are ISO strings with the
 *                                       zone's offset at that instant (+05:00 for Karachi)
 */
const generateSlots = (dateStr, availability = [], appointments = [], opts = {}) => {
  if (!isValidDate(dateStr)) return [];
  const now = opts.now ?? Date.now();
  const tz = opts.timeZone || CLINIC_TZ;
  const dow = dayOfWeek(dateStr);

  const busy = appointments
    .filter((a) => a && a.id !== opts.excludeId && (!a.status || ACTIVE_STATUSES.includes(a.status)))
    .map((a) => {
      const start = toMs(a.appointment_date);
      return { start, end: start + (Number(a.duration_minutes) || 30) * MIN };
    })
    .filter((b) => Number.isFinite(b.start));

  const seen = new Set();
  const slots = [];
  for (const row of availability) {
    if (Number(row.day_of_week) !== dow) continue;
    const from = parseTime(row.start_time);
    const to = parseTime(row.end_time);
    const step = Number(row.slot_minutes) || 30;
    if (from === null || to === null || to <= from || step <= 0) continue;

    for (let t = from; t + step <= to; t += step) {
      const start = clinicToEpoch(dateStr, t, tz);
      // A wall time skipped by a DST change is not a slot (start, or end inside the gap).
      if (start === null) continue;
      const end = start + step * MIN;
      if (
        t + step < 24 * 60
        && tzUtil.offsetMinutesAt(tz, start) !== tzUtil.offsetMinutesAt(tz, end)
        && clinicToEpoch(dateStr, t + step, tz) === null
      ) continue;
      if (start <= now) continue; // already started / in the past
      if (seen.has(start)) continue; // the repeated hour when clocks go back
      if (busy.some((b) => b.start < end && start < b.end)) continue; // overlaps a booking
      seen.add(start);
      slots.push({ start: toClinicIso(start, tz), end: toClinicIso(end, tz), time: formatTime(t), slot_minutes: step, _ms: start });
    }
  }
  slots.sort((a, b) => a._ms - b._ms);
  return slots.map(({ _ms, ...s }) => s);
};

/**
 * Is `requested` (any ISO/Date) exactly one of the free slots?
 * Returns { ok: true, slot } or { ok: false, reason }.
 */
const findFreeSlot = (requested, availability, appointments, opts = {}) => {
  const ms = toMs(requested);
  if (!Number.isFinite(ms)) return { ok: false, reason: 'Invalid appointment date' };
  const now = opts.now ?? Date.now();
  if (ms <= now) return { ok: false, reason: 'That time is in the past' };
  const { date } = epochToClinic(ms, opts.timeZone || CLINIC_TZ);
  const slot = generateSlots(date, availability, appointments, opts).find((s) => toMs(s.start) === ms);
  if (!slot) return { ok: false, reason: 'That time is not an available slot for this vet' };
  return { ok: true, slot, date };
};

/** Validate and normalise a weekly schedule. Returns { rows } or { error }. */
const validateSchedule = (input) => {
  if (!Array.isArray(input)) return { error: 'availability must be an array' };
  if (input.length > 50) return { error: 'Too many time ranges (max 50)' };
  const rows = [];
  for (const [i, r] of input.entries()) {
    const label = `Range ${i + 1}`;
    const day = Number(r?.day_of_week);
    if (!Number.isInteger(day) || day < 0 || day > 6) return { error: `${label}: day_of_week must be 0–6` };
    const from = parseTime(r.start_time);
    const to = parseTime(r.end_time);
    if (from === null || to === null) return { error: `${label}: times must be HH:MM` };
    if (to <= from) return { error: `${label}: end time must be after start time` };
    const slot = r.slot_minutes === undefined || r.slot_minutes === null || r.slot_minutes === '' ? 30 : Number(r.slot_minutes);
    if (!Number.isInteger(slot) || slot < 10 || slot > 240) return { error: `${label}: slot length must be 10–240 minutes` };
    if (to - from < slot) return { error: `${label}: range is shorter than one slot` };
    rows.push({ day_of_week: day, start_time: `${formatTime(from)}:00`, end_time: `${formatTime(to)}:00`, slot_minutes: slot, _from: from, _to: to });
  }
  rows.sort((a, b) => a.day_of_week - b.day_of_week || a._from - b._from);
  for (let i = 1; i < rows.length; i += 1) {
    const prev = rows[i - 1];
    const cur = rows[i];
    if (prev.day_of_week === cur.day_of_week && cur._from < prev._to) {
      return { error: `Overlapping time ranges on day ${cur.day_of_week} (${formatTime(prev._from)}–${formatTime(prev._to)} and ${formatTime(cur._from)}–${formatTime(cur._to)})` };
    }
  }
  return { rows: rows.map(({ _from, _to, ...r }) => r) };
};

module.exports = {
  CLINIC_TZ,
  CLINIC_OFFSET_MINUTES,
  ACTIVE_STATUSES,
  MIN,
  DAY,
  parseDate,
  isValidDate,
  parseTime,
  formatTime,
  dayOfWeek,
  clinicToEpoch,
  epochToClinic,
  toClinicIso,
  clinicToday,
  addDays,
  clinicDayRange,
  generateSlots,
  findFreeSlot,
  validateSchedule,
};
