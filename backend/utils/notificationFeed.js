// Pure helpers for the in-app notifications feed (GET /api/notifications).
// No Supabase here: window parsing, date and money text, the row → item
// mappers for every event type, and the final merge.
//
// Dates and times are written in the viewer's time zone (ctx.tz, from the
// request; utils/region.js), never the server's TZ. Without one it is
// Asia/Karachi, which keeps the fixed UTC+05:00 text old app builds get.
// Amounts are stored in PKR and shown in the viewer's currency (ctx.money);
// PKR gives exactly the old "Rs 1,500" text.
const { badRequest } = require('./http');
const { clampInt } = require('./validation');
const { addDays, MIN, DAY } = require('./slots');
const { DEFAULT_TZ, partsIn, todayIn, startOfDayIn } = require('./timeZone');
const { formatMoneyFor } = require('./region');

const HOUR = 60 * MIN;
const DEFAULT_WINDOW_DAYS = 30;
const MAX_WINDOW_DAYS = 60;
const DEFAULT_LIMIT = 60;
const MAX_LIMIT = 100;
const MAX_IN_IDS = 200;
const TEXT_MAX = 140;
const ADDRESS_MAX = 60;
const SINCE_MESSAGE = 'since must be an ISO date within the last 60 days';

const DOW = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const ISO_RE = /^\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?)?$/i;

// ─── Window ──────────────────────────────────────────────────────────────────

/**
 * Query → { since: ms, until: ms, sinceKey, limit }. Throws a 400 HttpError
 * when `since` is not an ISO date-time within [now − 60 d, now].
 */
const parseWindow = (query = {}, now = Date.now()) => {
  const limit = clampInt(query.limit, { min: 1, max: MAX_LIMIT, fallback: DEFAULT_LIMIT });
  const raw = query.since;
  if (raw === undefined || raw === null || raw === '') {
    return { since: now - DEFAULT_WINDOW_DAYS * DAY, until: now, sinceKey: 'default', limit };
  }
  const str = Array.isArray(raw) ? null : String(raw).trim();
  // A date-time without a zone is read as clinic time (Date.parse would use the server's TZ).
  const zoned = str && /[T ]\d{2}:\d{2}/.test(str) && !/(?:Z|[+-]\d{2}:?\d{2})$/i.test(str) ? `${str}+05:00` : str;
  const ms = str && ISO_RE.test(str) ? Date.parse(zoned) : NaN;
  if (!Number.isFinite(ms) || ms < now - MAX_WINDOW_DAYS * DAY || ms > now) throw badRequest(SINCE_MESSAGE);
  // Minute precision: the cache key, and what the queries use.
  const since = Math.floor(ms / MIN) * MIN;
  return { since, until: now, sinceKey: new Date(since).toISOString().slice(0, 16), limit };
};

// ─── Viewer's time + text ────────────────────────────────────────────────────

const toMs = (v) => {
  if (v === null || v === undefined || v === '') return NaN;
  if (v instanceof Date) return v.getTime();
  if (typeof v === 'number') return v;
  return Date.parse(v);
};

const iso = (ms) => new Date(ms).toISOString();

/** 'YYYY-MM-DD' of an instant in `tz` (default Asia/Karachi). */
const pktDate = (ms, tz = DEFAULT_TZ) => partsIn(tz, ms).date;

/** 00:00 of a 'YYYY-MM-DD' date in `tz` → epoch ms (the first minute that exists on a DST day). */
const pktMidnight = (dateStr, tz = DEFAULT_TZ) => startOfDayIn(tz, dateStr);

const yearOf = (dateStr) => Number(String(dateStr).slice(0, 4));

/** 'YYYY-MM-DD' → "Tue 22 Dec" (+ " 2027" when not the current year in `tz`). */
const formatDay = (dateStr, now = Date.now(), tz = DEFAULT_TZ) => {
  const [y, m, d] = String(dateStr).split('-').map(Number);
  if (!y || !m || !d) return String(dateStr || '');
  const dow = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
  const year = y !== yearOf(todayIn(tz, now)) ? ` ${y}` : '';
  return `${DOW[dow]} ${d} ${MONTHS[m - 1]}${year}`;
};

/** Instant → "3:30 PM" in `tz`. */
const formatClock = (ms, tz = DEFAULT_TZ) => {
  const { minutes } = partsIn(tz, ms);
  const h24 = Math.floor(minutes / 60);
  const h = h24 % 12 || 12;
  return `${h}:${String(minutes % 60).padStart(2, '0')} ${h24 >= 12 ? 'PM' : 'AM'}`;
};

/** Instant → "Tue 22 Dec, 3:30 PM" in `tz`. */
const formatWhen = (v, now = Date.now(), tz = DEFAULT_TZ) => {
  const ms = toMs(v);
  if (!Number.isFinite(ms)) return 'the booked time';
  return `${formatDay(pktDate(ms, tz), now, tz)}, ${formatClock(ms, tz)}`;
};

/** Always PKR: same rule as donationController.formatRs. */
const formatRs = (n) =>
  `Rs ${Number(n || 0).toLocaleString('en-PK', { minimumFractionDigits: 0, maximumFractionDigits: 2 })}`;

/** An amount stored in PKR, in the viewer's currency (ctx.money); PKR is exactly formatRs. */
const money = (n, ctx) => (ctx && ctx.money ? formatMoneyFor(n, ctx.money) : formatRs(n));

const cut = (s, max = TEXT_MAX) => {
  const t = String(s ?? '').replace(/\s+/g, ' ').trim();
  return t.length > max ? `${t.slice(0, max - 1).trimEnd()}…` : t;
};

const capFirst = (s) => (s ? s.charAt(0).toUpperCase() + s.slice(1) : s);
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

// ─── Targets ─────────────────────────────────────────────────────────────────

const ALL_ROLES = ['user', 'vet', 'ngo', 'admin'];
const STAFF = ['ngo', 'admin'];
/** HomeStack screens an inbox item may open, and the roles that can reach them. */
const SCREEN_ROLES = {
  ReportDetail: ALL_ROLES,
  AppointmentDetail: ALL_ROLES,
  Appointments: ALL_ROLES,
  Vaccination: ALL_ROLES,
  AdoptionDetail: ALL_ROLES,
  ManageAdoptionRequests: ALL_ROLES,
  Adoption: ALL_ROLES,
  CampaignDetail: ALL_ROLES,
  DonationReceipt: ALL_ROLES,
  MyDonations: ALL_ROLES,
  AllPredictions: ALL_ROLES,
  MedicalRecordDetail: ALL_ROLES,
  RescueCoordination: STAFF,
  DonationManage: STAFF,
};

const targetFor = (screen, params, role) => {
  if (!SCREEN_ROLES[screen] || !SCREEN_ROLES[screen].includes(role)) return null;
  return { tab: 'HomeTab', screen, params: params ? { ...params } : {} };
};

// ─── Item building ───────────────────────────────────────────────────────────

const META_KEYS = new Set([
  'reportId', 'reportNumber', 'status', 'urgency', 'appointmentId', 'appointmentDate', 'petId', 'petName',
  'listingId', 'requestId', 'donationId', 'campaignId', 'amount', 'count', 'date', 'actorName', 'actorRole',
]);

const cleanMeta = (meta = {}) => {
  const out = {};
  for (const [k, v] of Object.entries(meta)) {
    if (META_KEYS.has(k) && v !== undefined && v !== null && v !== '') out[k] = v;
  }
  return out;
};

/** Build one item; null when `at` is not a valid instant. */
const makeItem = ({ id, type, title, body, at, icon, tone, pushed = false, screen, params, meta }, ctx) => {
  const ms = toMs(at);
  if (!id || !Number.isFinite(ms)) return null;
  return {
    id,
    type,
    title,
    body: body || '',
    at: iso(ms),
    icon,
    tone,
    pushed: Boolean(pushed),
    target: screen ? targetFor(screen, params, ctx.role) : null,
    meta: cleanMeta(meta),
  };
};

/**
 * Name lookups (filled by the controller's lookup stage).
 *   users: Map id → { name, role }, pets: Map id → name,
 *   listings: Map id → pet_name, campaigns: Map id → title
 */
const emptyNames = () => ({ users: new Map(), pets: new Map(), listings: new Map(), campaigns: new Map() });
const userName = (names, id) => (id && names.users.get(id)?.name) || null;
const userRole = (names, id) => (id && names.users.get(id)?.role) || null;
const petName = (names, id) => (id && names.pets.get(id)) || null;
const vetLabel = (names, id) => {
  const n = userName(names, id);
  if (!n) return 'the vet';
  // Vets who typed "Dr." into their own name keep just one.
  return /^dr\b\.?/i.test(n.trim()) ? n.trim() : `Dr. ${n}`;
};

/**
 * Who cancelled a booking (appointments.cancelled_by, migration 005), seen by
 * `me`: 'self' (the item is dropped), 'vet', 'owner', 'other' (an admin), or
 * null when it was not recorded (older rows, not migrated, deleted account).
 */
const cancelActor = (a, me) => {
  const by = a.cancelled_by;
  if (!by) return null;
  if (by === me) return 'self';
  if (by === a.vet_id) return 'vet';
  if (by === a.owner_id) return 'owner';
  return 'other';
};
const cancelledAt = (a) => a.cancelled_at || a.updated_at;

// ─── Mappers (row → item) ────────────────────────────────────────────────────
// ctx = { me, role, now, tz?, money?, country? }; names = lookup maps.

const ACCEPT_RE = /^Case (accepted by|assigned to)\b/i;

/** report_updates row (+ its report) → item. `handling`: an assigned case, not my own report. */
const mapReportUpdate = (u, report, names, ctx, { handling = false } = {}) => {
  const note = u.note ? String(u.note) : '';
  let title;
  let icon = 'megaphone-outline';
  let tone = 'rose';
  switch (u.status) {
    case 'in_progress':
      title = ACCEPT_RE.test(note) ? 'Rescuer assigned' : 'Rescue in progress';
      break;
    case 'resolved':
      title = 'Report resolved';
      icon = 'checkmark-circle-outline';
      tone = 'mint';
      break;
    case 'closed':
      title = 'Report closed';
      break;
    case 'pending':
      title = 'Report reopened';
      break;
    default:
      title = handling ? "New note on a case you're handling" : 'New note on your report';
  }
  const actorName = userName(names, u.user_id);
  const number = report?.report_number || 'Your report';
  let body = note ? `${number} · ${cut(note)}` : number;
  // The accept / assign notes already name the rescuer.
  if (actorName && !note.includes(actorName)) body += ` · ${actorName}`;
  return makeItem({
    id: `report_update:${u.id}`,
    type: 'report_update',
    title,
    body,
    at: u.created_at,
    icon,
    tone,
    screen: 'ReportDetail',
    params: { id: u.report_id },
    meta: {
      reportId: u.report_id,
      reportNumber: report?.report_number,
      status: u.status,
      actorName,
      actorRole: userRole(names, u.user_id),
    },
  }, ctx);
};

/** Owner side: confirmed / cancelled / completed. */
const mapAppointmentStatus = (a, names, ctx) => {
  const start = toMs(a.appointment_date);
  const pet = petName(names, a.pet_id);
  const petPos = pet ? `${pet}'s` : "your pet's";
  const vet = vetLabel(names, a.vet_id);
  const when = formatWhen(start, ctx.now, ctx.tz);
  let id;
  let title;
  let body;
  let icon = 'calendar-outline';
  if (a.status === 'confirmed') {
    id = `appointment_status:${a.id}:confirmed:${Number.isFinite(start) ? start : 0}`;
    title = 'Appointment confirmed';
    body = `${capFirst(vet)} confirmed ${petPos} visit on ${when}`;
  } else if (a.status === 'cancelled') {
    const actor = cancelActor(a, ctx.me);
    if (actor === 'self') return null; // my own cancellation is not news to me
    id = `appointment_status:${a.id}:cancelled`;
    title = 'Appointment cancelled';
    if (actor === 'vet') body = `${capFirst(vet)} cancelled ${petPos} visit on ${when}.`;
    else if (actor === 'other' && userName(names, a.cancelled_by)) {
      body = `${capFirst(petPos)} visit with ${vet} on ${when} was cancelled by ${userName(names, a.cancelled_by)}.`;
    } else body = `${capFirst(petPos)} visit with ${vet} on ${when} was cancelled.`;
  } else if (a.status === 'completed') {
    id = `appointment_status:${a.id}:completed`;
    title = 'Visit completed';
    icon = 'checkmark-done-outline';
    body = a.diagnosis || a.prescription
      ? `${capFirst(vet)} added visit notes for ${pet || 'your pet'}`
      : `${capFirst(petPos)} visit was marked completed`;
  } else {
    return null;
  }
  const actorId = a.status === 'cancelled' ? a.cancelled_by : null;
  return makeItem({
    id, type: 'appointment_status', title, body,
    at: a.status === 'cancelled' ? cancelledAt(a) : a.updated_at,
    icon, tone: 'sky',
    screen: 'AppointmentDetail', params: { appointmentId: a.id },
    meta: {
      appointmentId: a.id, appointmentDate: a.appointment_date, petId: a.pet_id, petName: pet, status: a.status,
      actorName: userName(names, actorId), actorRole: userRole(names, actorId),
    },
  }, ctx);
};

/**
 * Owner side: 24 h / 1 h reminders that are already due. A booking made after
 * a reminder's time never got that phone reminder: the item is dated at the
 * booking, `pushed` is false, and the 24 h one says "today" when it is today
 * (or is left out when the booking was made within the last hour, where the
 * 1 h item covers it).
 */
const mapAppointmentReminders = (a, names, ctx) => {
  const start = toMs(a.appointment_date);
  if (!Number.isFinite(start)) return [];
  const created = toMs(a.created_at);
  const pet = capFirst(petName(names, a.pet_id) || 'your pet');
  const vet = vetLabel(names, a.vet_id);
  const out = [];
  const stages = [
    { key: '24h', ms: 24 * HOUR, title: 'Vet appointment tomorrow', when: formatWhen(start, ctx.now, ctx.tz) },
    { key: '1h', ms: HOUR, title: 'Vet appointment in 1 hour', when: formatClock(start, ctx.tz) },
  ];
  const hasCreated = Number.isFinite(created);
  for (const s of stages) {
    const fire = start - s.ms;
    if (fire > ctx.now) continue;
    if (s.key === '24h' && hasCreated && created > start - HOUR) continue;
    const late = hasCreated && created > fire;
    const at = late ? created : fire;
    const title = s.key === '24h' && pktDate(start, ctx.tz) === pktDate(at, ctx.tz) ? 'Vet appointment today' : s.title;
    out.push(makeItem({
      id: `appointment_reminder:${a.id}:${s.key}:${start}`,
      type: 'appointment_reminder',
      title,
      body: `${pet} with ${vet} at ${s.when}`,
      at,
      icon: 'alarm-outline',
      tone: 'sky',
      pushed: ctx.role === 'user' && !late,
      screen: 'AppointmentDetail',
      params: { appointmentId: a.id },
      meta: { appointmentId: a.id, appointmentDate: a.appointment_date, petId: a.pet_id, petName: petName(names, a.pet_id) },
    }, ctx));
  }
  return out;
};

/** One `loadUpcomingVaccinations` entry → item (or null when not due within 7 days / undated). */
const mapVaccineDue = (v, ctx) => {
  const due = v.next_due_date;
  const days = Number(v.days_until);
  if (!due || v.status === 'not_started' || !Number.isFinite(days) || days > 7) return null;
  let stage;
  let fromDate;
  let title;
  const pet = v.pet_name || v.pets?.name || 'Your pet';
  const vaccine = v.vaccine_name || 'a vaccine';
  let body;
  if (days < 0) {
    stage = 'overdue';
    fromDate = addDays(due, 1);
    title = 'Vaccine overdue';
    body = `${pet}'s ${vaccine} was due on ${formatDay(due, ctx.now, ctx.tz)}. Book a vet visit soon.`;
  } else if (days === 0) {
    stage = 'due';
    fromDate = due;
    title = 'Vaccine due today';
    body = `${pet}'s ${vaccine} is due today.`;
  } else {
    stage = '7d';
    fromDate = addDays(due, -7);
    title = `Vaccine due in ${plural(days, 'day')}`;
    body = `${pet}'s ${vaccine} is due on ${formatDay(due, ctx.now, ctx.tz)}.`;
  }
  return makeItem({
    id: `vaccine_due:${v.pet_id}:${v.vaccine_key}:${stage}:${due}`,
    type: 'vaccine_due',
    title,
    body,
    at: Math.min(pktMidnight(fromDate, ctx.tz), ctx.now),
    icon: 'medkit-outline',
    tone: 'butter',
    pushed: ctx.role === 'user',
    screen: 'Vaccination',
    params: { petId: v.pet_id, ...(v.vaccine_key ? { vaccineKey: v.vaccine_key } : {}) },
    meta: { petId: v.pet_id, petName: v.pet_name, status: stage, date: due },
  }, ctx);
};

const mapAdoptionDecision = (r, names, ctx) => {
  const pet = names.listings.get(r.listing_id) || 'the pet';
  const approved = r.status === 'approved';
  if (!approved && r.status !== 'rejected') return null;
  const note = r.decision_note ? cut(r.decision_note) : '';
  const body = approved
    ? `Your application for ${pet} was approved.${note ? ` ${note}` : ''}`
    : note || `Your application for ${pet} was not accepted.`;
  return makeItem({
    id: `adoption_decision:${r.id}:${r.status}`,
    type: 'adoption_decision',
    title: approved ? 'Application approved' : 'Application not accepted',
    body,
    at: r.updated_at,
    icon: approved ? 'heart-outline' : 'heart-dislike-outline',
    tone: approved ? 'mint' : 'rose',
    screen: 'AdoptionDetail',
    params: { id: r.listing_id },
    meta: { listingId: r.listing_id, requestId: r.id, petName: names.listings.get(r.listing_id), status: r.status },
  }, ctx);
};

/** Poster side: new application and/or withdrawal for one request row. */
const mapAdoptionApplication = (r, names, ctx) => {
  const pet = names.listings.get(r.listing_id) || 'your pet';
  const who = userName(names, r.requester_id);
  const params = { listingId: r.listing_id, petName: names.listings.get(r.listing_id) || '' };
  const meta = { listingId: r.listing_id, requestId: r.id, petName: names.listings.get(r.listing_id), actorName: who };
  const out = [];
  if (toMs(r.created_at) >= ctx.since) {
    out.push(makeItem({
      id: `adoption_application:${r.id}`,
      type: 'adoption_application',
      title: 'New adoption application',
      body: `${who || 'Someone'} applied to adopt ${pet}.`,
      at: r.created_at,
      icon: 'person-add-outline',
      tone: 'rose',
      screen: 'ManageAdoptionRequests',
      params,
      meta,
    }, ctx));
  }
  if (r.status === 'withdrawn' && toMs(r.updated_at) >= ctx.since) {
    out.push(makeItem({
      id: `adoption_withdrawn:${r.id}`,
      type: 'adoption_withdrawn',
      title: 'Application withdrawn',
      body: `${who || 'Someone'} withdrew their application for ${pet}.`,
      at: r.updated_at,
      icon: 'return-up-back-outline',
      tone: 'rose',
      screen: 'ManageAdoptionRequests',
      params,
      meta: { ...meta, status: 'withdrawn' },
    }, ctx));
  }
  return out;
};

const causeOf = (names, campaignId) => (campaignId ? names.campaigns.get(campaignId) || 'a campaign' : 'General fund');

const mapDonation = (d, names, ctx) => {
  const amount = Number(d.amount);
  const cause = causeOf(names, d.campaign_id);
  const meta = { donationId: d.id, campaignId: d.campaign_id, amount, status: d.status };
  if (d.status === 'completed') {
    const receipt = d.receipt_number ? ` · Receipt ${d.receipt_number}` : '';
    return makeItem({
      id: `donation_receipt:${d.id}`,
      type: 'donation_receipt',
      title: 'Donation received',
      body: `${money(amount, ctx)} to ${cause}${receipt}`,
      at: d.completed_at || d.created_at,
      icon: 'receipt-outline',
      tone: 'peach',
      pushed: true,
      screen: 'DonationReceipt',
      params: { donationId: d.id },
      meta,
    }, ctx);
  }
  if (d.status === 'failed') {
    const reason = d.failure_reason ? ` ${cut(d.failure_reason)}` : '';
    return makeItem({
      id: `donation_failed:${d.id}`,
      type: 'donation_failed',
      title: "Donation didn't go through",
      body: `${money(amount, ctx)} to ${cause}.${reason}`,
      at: d.created_at,
      icon: 'close-circle-outline',
      tone: 'rose',
      screen: 'MyDonations',
      params: {},
      meta,
    }, ctx);
  }
  return null;
};

// ── vet ──

const vetApptMeta = (a, names) => ({
  appointmentId: a.id, appointmentDate: a.appointment_date, petId: a.pet_id, petName: petName(names, a.pet_id), status: a.status,
});
const petAndOwner = (a, names) => {
  const pet = capFirst(petName(names, a.pet_id) || 'a pet');
  const owner = userName(names, a.owner_id);
  return owner ? `${pet} (${owner})` : pet;
};

const mapVetBooking = (a, names, ctx) => makeItem({
  id: `appointment_booked:${a.id}`,
  type: 'appointment_booked',
  title: 'New booking',
  body: `${petAndOwner(a, names)} · ${formatWhen(a.appointment_date, ctx.now, ctx.tz)}`,
  at: a.created_at,
  icon: 'calendar-outline',
  tone: 'sky',
  screen: 'AppointmentDetail',
  params: { appointmentId: a.id },
  meta: vetApptMeta(a, names),
}, ctx);

const MOVED_MIN_GAP_MS = 60 * 1000;

/** Vet side: a cancelled booking, or a pending one the owner moved. */
const mapVetChange = (a, names, ctx) => {
  const base = {
    tone: 'sky', screen: 'AppointmentDetail', params: { appointmentId: a.id }, meta: vetApptMeta(a, names), at: a.updated_at,
  };
  if (a.status === 'cancelled') {
    const actor = cancelActor(a, ctx.me);
    if (actor === 'self') return null; // the vet cancelled it themselves
    const when = formatWhen(a.appointment_date, ctx.now, ctx.tz);
    const by = userName(names, a.cancelled_by);
    let body;
    if (actor === 'owner') {
      const pet = petName(names, a.pet_id);
      body = `${by || 'The owner'} cancelled ${pet ? `${capFirst(pet)}'s` : 'their pet\'s'} visit on ${when}.`;
    } else if (actor === 'other' && by) {
      body = `${petAndOwner(a, names)} on ${when} was cancelled by ${by}.`;
    } else {
      body = `${petAndOwner(a, names)} on ${when} was cancelled.`;
    }
    return makeItem({
      ...base,
      at: cancelledAt(a),
      id: `appointment_status:${a.id}:cancelled`,
      type: 'appointment_status',
      title: 'Appointment cancelled',
      body,
      icon: 'calendar-outline',
      meta: { ...base.meta, actorName: by, actorRole: userRole(names, a.cancelled_by) },
    }, ctx);
  }
  if (a.status === 'pending' && toMs(a.updated_at) - toMs(a.created_at) > MOVED_MIN_GAP_MS) {
    return makeItem({
      ...base,
      id: `appointment_moved:${a.id}:${toMs(a.appointment_date)}`,
      type: 'appointment_moved',
      title: 'Booking updated',
      body: `${petAndOwner(a, names)} is now on ${formatWhen(a.appointment_date, ctx.now, ctx.tz)}.`,
      icon: 'swap-horizontal-outline',
    }, ctx);
  }
  return null;
};

const mapVetToday = (count, ctx) => {
  if (!(count > 0)) return null;
  const today = todayIn(ctx.tz || DEFAULT_TZ, ctx.now);
  return makeItem({
    id: `vet_today:${today}:${count}`,
    type: 'vet_today',
    title: "Today's schedule",
    body: `You have ${plural(count, 'appointment')} today.`,
    at: Math.min(pktMidnight(today, ctx.tz), ctx.now),
    icon: 'today-outline',
    tone: 'sky',
    screen: 'Appointments',
    params: {},
    meta: { count, date: today },
  }, ctx);
};

// ── ngo / admin ──

const URGENT = new Set(['high', 'critical']);

const mapNewReport = (r, ctx) => {
  const urgent = URGENT.has(r.urgency);
  let suffix = '';
  if (r.assigned_to) {
    if (ctx.role === 'admin') suffix = ' · Assigned';
    else suffix = r.assigned_to === ctx.me ? ' · Assigned to you' : ' · Taken by another rescuer';
  }
  const where = r.address ? ` · ${cut(r.address, ADDRESS_MAX)}` : '';
  return makeItem({
    id: `report_new:${r.id}`,
    type: 'report_new',
    title: urgent ? 'Urgent street report' : 'New street report',
    body: `${r.report_number || 'Report'} · ${r.species || 'Animal'}${where}${suffix}`,
    at: r.created_at,
    icon: 'alert-circle-outline',
    tone: urgent && r.status === 'pending' ? 'rose' : 'butter',
    screen: 'ReportDetail',
    params: { id: r.id },
    meta: { reportId: r.id, reportNumber: r.report_number, status: r.status, urgency: r.urgency },
  }, ctx);
};

const mapCampaignDonation = (d, names, ctx) => {
  const donor = d.is_anonymous ? 'Anonymous' : userName(names, d.donor_id) || 'Someone';
  const campaign = names.campaigns.get(d.campaign_id) || 'your campaign';
  return makeItem({
    id: `campaign_donation:${d.id}`,
    type: 'campaign_donation',
    title: 'New donation',
    body: `${donor} gave ${money(d.amount, ctx)} to ${campaign}`,
    at: d.completed_at,
    icon: 'gift-outline',
    tone: 'peach',
    screen: 'CampaignDetail',
    params: { campaignId: d.campaign_id },
    meta: { campaignId: d.campaign_id, donationId: d.id, amount: Number(d.amount), actorName: d.is_anonymous ? null : userName(names, d.donor_id) },
  }, ctx);
};

/**
 * A campaign I donated to (completed donation, anonymous included) or created
 * reached its goal (fundraising_campaigns.goal_reached_at, migration 005).
 * One item per campaign, whoever is asking.
 */
const mapCampaignGoal = (c, ctx) => {
  const title = cut(c.title || 'A campaign', 60);
  const goal = money(c.goal_amount, ctx);
  const mine = c.created_by && c.created_by === ctx.me;
  return makeItem({
    id: `campaign_goal:${c.id}`,
    type: 'campaign_goal',
    title: `🎉 ${title} reached its goal`,
    body: mine
      ? `Your campaign raised its ${goal} goal.`
      : `Your donation helped it reach its ${goal} goal. Thank you!`,
    at: c.goal_reached_at,
    icon: 'trophy-outline',
    tone: 'mint',
    screen: 'CampaignDetail',
    params: { campaignId: c.id },
    meta: { campaignId: c.id, amount: Number(c.goal_amount) },
  }, ctx);
};

const mapNewCampaign = (c, names, ctx) => {
  const by = userName(names, c.created_by);
  return makeItem({
    id: `campaign_new:${c.id}`,
    type: 'campaign_new',
    title: 'New campaign',
    body: `${cut(c.title || 'Untitled', 80)}${by ? ` by ${by}` : ''} · goal ${money(c.goal_amount, ctx)}`,
    at: c.created_at,
    icon: 'flag-outline',
    tone: 'peach',
    screen: 'CampaignDetail',
    params: { campaignId: c.id },
    meta: { campaignId: c.id, amount: Number(c.goal_amount), actorName: by },
  }, ctx);
};

/** Admin: completed donations → one item per day in the viewer's zone (last 7 days). */
const mapDonationsDigest = (rows, ctx) => {
  const tz = ctx.tz || DEFAULT_TZ;
  const days = new Map();
  const today = todayIn(tz, ctx.now);
  const oldest = pktMidnight(addDays(today, -6), tz);
  for (const d of rows) {
    const ms = toMs(d.completed_at);
    if (!Number.isFinite(ms) || ms < oldest || ms < ctx.since) continue;
    const day = pktDate(ms, tz);
    const g = days.get(day) || { count: 0, total: 0, latest: 0 };
    g.count += 1;
    g.total += Number(d.amount) || 0;
    g.latest = Math.max(g.latest, ms);
    days.set(day, g);
  }
  return [...days.entries()].map(([day, g]) => makeItem({
    id: `donations_digest:${day}:${g.count}`,
    type: 'donations_digest',
    title: day === today ? 'Donations today' : `Donations on ${formatDay(day, ctx.now, tz)}`,
    body: `${plural(g.count, 'donation')} · ${money(Math.round(g.total * 100) / 100, ctx)} total`,
    at: g.latest,
    icon: 'stats-chart-outline',
    tone: 'peach',
    screen: 'DonationManage',
    params: {},
    meta: { count: g.count, amount: Math.round(g.total * 100) / 100, date: day },
  }, ctx));
};

// ─── Merge ───────────────────────────────────────────────────────────────────

/** Drop nulls, dedupe by id (first wins), clamp `at` to ≤ now, sort (at desc, id asc), cut to limit. */
const mergeItems = (items, limit = DEFAULT_LIMIT, now = Date.now()) => {
  const seen = new Map();
  for (const it of items) {
    if (!it || !it.id || seen.has(it.id)) continue;
    const ms = Math.min(toMs(it.at), now);
    if (!Number.isFinite(ms)) continue;
    seen.set(it.id, { ...it, at: iso(ms) });
  }
  return [...seen.values()]
    .sort((a, b) => (toMs(b.at) - toMs(a.at)) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
    .slice(0, Math.max(0, limit));
};

/** At most MAX_IN_IDS distinct, non-empty ids (for `.in()`). */
const idList = (values, max = MAX_IN_IDS) => {
  const out = [];
  const seen = new Set();
  for (const v of values) {
    if (!v || seen.has(v)) continue;
    seen.add(v);
    out.push(v);
    if (out.length >= max) break;
  }
  return out;
};

module.exports = {
  HOUR,
  DEFAULT_WINDOW_DAYS,
  MAX_WINDOW_DAYS,
  DEFAULT_LIMIT,
  MAX_LIMIT,
  MAX_IN_IDS,
  SINCE_MESSAGE,
  SCREEN_ROLES,
  parseWindow,
  toMs,
  pktDate,
  pktMidnight,
  formatDay,
  formatClock,
  formatWhen,
  formatRs,
  money,
  cut,
  targetFor,
  cleanMeta,
  makeItem,
  emptyNames,
  mapReportUpdate,
  mapAppointmentStatus,
  mapAppointmentReminders,
  mapVaccineDue,
  mapAdoptionDecision,
  mapAdoptionApplication,
  mapDonation,
  mapVetBooking,
  mapVetChange,
  mapVetToday,
  mapNewReport,
  mapCampaignDonation,
  mapNewCampaign,
  mapCampaignGoal,
  mapDonationsDigest,
  cancelActor,
  mergeItems,
  idList,
};
