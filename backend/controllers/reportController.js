const supabase = require('../config/supabase');
const { uploadFile, removeStoredFile } = require('../utils/storageUpload');
const { fail, handleError } = require('../utils/http');
const { isUuid, cleanText, clampInt } = require('../utils/validation');
const cache = require('../utils/cache');
const { TTL, keys } = require('../utils/cacheKeys');
const caps = require('../utils/schemaCaps');
const { knownCountry, isCountryCode } = require('../utils/region');

// ─────────────────────────────────────────────────────────────────────────────
// Module 8 - Street Animal Reporting & Rescue Coordination
// ─────────────────────────────────────────────────────────────────────────────

const STATUSES = ['pending', 'in_progress', 'resolved', 'closed'];
const URGENCIES = ['low', 'medium', 'high', 'critical'];
const URGENCY_RANK = { critical: 0, high: 1, medium: 2, low: 3 };

// Allowed status transitions. Some need a note explaining why.
//   pending → in_progress → resolved → closed
//   pending → closed           (invalid / duplicate report - note required)
//   resolved → in_progress     (reopen - note required)
const TRANSITIONS = {
  pending: ['in_progress', 'closed'],
  in_progress: ['resolved'],
  resolved: ['closed', 'in_progress'],
  closed: [],
};
const NOTE_REQUIRED = new Set(['pending>closed', 'resolved>in_progress']);

const REPORT_SELECT =
  '*, reporter:users!reporter_id(name, email), assignee:users!assigned_to(name, email)';
const TIMELINE_SELECT = 'id, status, note, created_at, user_id, user:users!user_id(name, role)';

const REPORT_NUMBER_RE = /^RPT-[A-Z0-9]{4,20}$/;

const MAX_TEXT = 2000;
const MAX_NOTE = 1000;
const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 100;
const SORT_WINDOW = 500; // rows fetched when sorting by distance/urgency in JS

const MAX_OFFSET = 10000;

const isStaff = (role) => role === 'ngo' || role === 'admin';
const clean = (v, max = MAX_TEXT) => cleanText(v, max);

// ── Report country (migration 006: street_reports.country_code) ──────────────
// NULL = unknown (old rows, old app builds): such reports are visible to every
// NGO. Until the migration is run nothing is stored or filtered.

/** Where the animal is: the device's reverse geocode, else the reporter's region, else null. */
const reportCountryOf = (req) => {
  const fromBody = String(req.body?.country_code ?? '').trim().toUpperCase();
  if (isCountryCode(fromBody)) return fromBody;
  return knownCountry(req);
};

/**
 * Staff asked for ?country=mine: { supported, country, apply } where apply adds
 * "my country or no country" to a query. supported = migration 006 is (or may
 * be) applied; apply is null when nothing should be filtered.
 */
const countryScope = async (req) => {
  const country = knownCountry(req);
  const supported = (await caps.has('reportCountry')) !== false;
  const wanted = isStaff(req.user.role) && req.query?.country === 'mine';
  const apply = supported && wanted && country
    ? (query) => query.or(`country_code.is.null,country_code.eq.${country}`)
    : null;
  return { supported, country, apply };
};

/** Run `build(apply)` with the country filter; on a missing column (migration rolled back) run it unfiltered. */
const withCountryFilter = async (scope, build) => {
  if (scope.apply) {
    try {
      return await build(scope.apply);
    } catch (err) {
      if (!caps.isMissingSchema(err)) throw err;
      caps.markMissing('reportCountry');
      scope.supported = false;
      scope.apply = null;
    }
  }
  return build(null);
};

// Parse a coordinate; returns undefined when absent, NaN when invalid.
const parseCoord = (v, min, max) => {
  if (v === undefined || v === null || v === '') return undefined;
  const n = Number(v);
  return Number.isFinite(n) && n >= min && n <= max ? n : NaN;
};

// Great-circle distance in km.
const haversineKm = (lat1, lng1, lat2, lng2) => {
  const toRad = (d) => (d * Math.PI) / 180;
  const R = 6371;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(a)));
};

// Append a row to the coordination log. Never throws - the log is secondary to
// the main write, so a failure here is logged rather than surfaced.
const logUpdate = async (reportId, userId, status, note) => {
  const { error } = await supabase
    .from('report_updates')
    .insert({ report_id: reportId, user_id: userId, status: status || null, note: note || null });
  if (error) console.error('report_updates insert failed:', error.message);
};

const fetchTimeline = async (reportId) => {
  const { data, error } = await supabase
    .from('report_updates')
    .select(TIMELINE_SELECT)
    .eq('report_id', reportId)
    .order('created_at', { ascending: true });
  if (error) {
    console.error('report_updates select failed:', error.message);
    return [];
  }
  return data || [];
};

// Loads a report by column, applying the visibility rule:
// regular users only see their own reports; vet/ngo/admin see all.
const loadVisibleReport = async (req, column, value) => {
  const { data, error } = await supabase
    .from('street_reports')
    .select(REPORT_SELECT)
    .eq(column, value)
    .maybeSingle();
  if (error) throw error;
  if (!data) return null;
  if (req.user.role === 'user' && data.reporter_id !== req.user.id) return null;
  return data;
};

const withTimeline = async (report) => ({ ...report, timeline: await fetchTimeline(report.id) });

// ── POST /api/reports ────────────────────────────────────────────────────────
const createReport = async (req, res) => {
  try {
    const body = req.body || {};
    const species = clean(body.species, 100);
    const description = clean(body.description);
    const address = clean(body.address, 500);
    const animal_condition = clean(body.animal_condition, 500);
    const urgency = clean(body.urgency, 20)?.toLowerCase() || 'medium';

    if (!description && !req.file) {
      return fail(res, 400, 'Please add a photo or a description of the animal.');
    }
    if (!URGENCIES.includes(urgency)) {
      return fail(res, 400, `Urgency must be one of: ${URGENCIES.join(', ')}`);
    }

    const latitude = parseCoord(body.latitude, -90, 90);
    const longitude = parseCoord(body.longitude, -180, 180);
    if (Number.isNaN(latitude) || Number.isNaN(longitude)) {
      return fail(res, 400, 'Latitude must be between -90 and 90 and longitude between -180 and 180.');
    }
    if ((latitude === undefined) !== (longitude === undefined)) {
      return fail(res, 400, 'Both latitude and longitude are required for a location.');
    }
    if (latitude === undefined && !address) {
      return fail(res, 400, 'Please share your location or type the address where the animal is.');
    }

    let image_url = null;
    if (req.file) {
      if (!req.file.mimetype?.startsWith('image/')) {
        return fail(res, 400, 'The attached file must be an image.');
      }
      const result = await uploadFile(req.file.buffer, 'reports', req.file.mimetype);
      image_url = result.secure_url;
    }

    const row = {
      reporter_id: req.user.id,
      species,
      description,
      animal_condition,
      urgency,
      latitude: latitude ?? null,
      longitude: longitude ?? null,
      address,
      image_url,
    };
    const insert = (values) => supabase.from('street_reports').insert(values).select(REPORT_SELECT).single();
    // The country is only sent when known and the column exists (migration 006).
    const country_code = reportCountryOf(req);
    let result = null;
    if (country_code && (await caps.has('reportCountry')) !== false) {
      result = await insert({ ...row, country_code });
      if (result.error && caps.isMissingSchema(result.error)) {
        caps.markMissing('reportCountry');
        result = null;
      }
    }
    if (!result) result = await insert(row);
    const { data, error } = result;
    if (error) {
      removeStoredFile(image_url, { prefix: 'reports/', label: 'Report image' });
      throw error;
    }

    await logUpdate(data.id, req.user.id, 'pending', 'Report submitted');

    res.status(201).json({ success: true, report: data, report_number: data.report_number });
  } catch (err) {
    handleError(res, err, 'createReport');
  }
};

// ── GET /api/reports ─────────────────────────────────────────────────────────
// Query: status (comma list or "open"), urgency (comma list), mine=1,
//        assigned=me|unassigned, lat, lng, sort=newest|urgency|distance,
//        limit, offset
const getReports = async (req, res) => {
  try {
    const q = req.query || {};
    const role = req.user.role;
    const staff = isStaff(role);

    const limit = clampInt(q.limit, { min: 1, max: MAX_LIMIT, fallback: DEFAULT_LIMIT });
    const offset = clampInt(q.offset, { min: 0, max: MAX_OFFSET, fallback: 0 });

    const statusList = q.status === 'open'
      ? ['pending', 'in_progress']
      : String(q.status || '').split(',').map((s) => s.trim()).filter(Boolean);
    if (statusList.some((s) => !STATUSES.includes(s))) {
      return fail(res, 400, `Invalid status filter. Use: ${STATUSES.join(', ')} or open`);
    }
    const urgencyList = String(q.urgency || '').split(',').map((s) => s.trim()).filter(Boolean);
    if (urgencyList.some((u) => !URGENCIES.includes(u))) {
      return fail(res, 400, `Invalid urgency filter. Use: ${URGENCIES.join(', ')}`);
    }

    // Distance is only offered to rescuers/admins.
    let origin = null;
    if (staff && q.lat !== undefined && q.lng !== undefined) {
      const lat = parseCoord(q.lat, -90, 90);
      const lng = parseCoord(q.lng, -180, 180);
      if (Number.isNaN(lat) || Number.isNaN(lng) || lat === undefined || lng === undefined) {
        return fail(res, 400, 'Invalid lat/lng.');
      }
      origin = { lat, lng };
    }

    const mine = q.mine === '1' || q.mine === 'true' || role === 'user';
    let sort = q.sort || (origin ? 'distance' : staff && !mine ? 'urgency' : 'newest');
    if (!['newest', 'urgency', 'distance'].includes(sort)) sort = 'newest';
    if (sort === 'distance' && !origin) sort = staff && !mine ? 'urgency' : 'newest';
    const jsSort = sort !== 'newest';

    const scope = await countryScope(req);
    const run = async (applyCountry) => {
      let query = supabase
        .from('street_reports')
        .select(REPORT_SELECT, { count: 'exact' })
        .order('created_at', { ascending: false });

      if (mine) query = query.eq('reporter_id', req.user.id);
      if (statusList.length) query = query.in('status', statusList);
      if (urgencyList.length) query = query.in('urgency', urgencyList);
      if (staff && q.assigned === 'me') query = query.eq('assigned_to', req.user.id);
      if (staff && q.assigned === 'unassigned') query = query.is('assigned_to', null);
      if (applyCountry) query = applyCountry(query);

      query = jsSort ? query.range(0, SORT_WINDOW - 1) : query.range(offset, offset + limit - 1);

      const out = await query;
      if (out.error && out.error.code !== 'PGRST103') throw out.error;
      return out;
    };
    const { data, error, count } = await withCountryFilter(scope, run);
    const country_filter = { supported: scope.supported, country: scope.country };
    // Offset past the last row: an empty page, not an error.
    if (error?.code === 'PGRST103') {
      return res.json({ success: true, reports: [], total: count ?? 0, limit, offset, sort, country_filter });
    }

    let reports = data || [];
    if (origin) {
      reports = reports.map((r) => {
        const lat = r.latitude == null ? NaN : Number(r.latitude);
        const lng = r.longitude == null ? NaN : Number(r.longitude);
        const distance_km = Number.isFinite(lat) && Number.isFinite(lng)
          ? Math.round(haversineKm(origin.lat, origin.lng, lat, lng) * 100) / 100
          : null;
        return { ...r, distance_km };
      });
    }
    if (jsSort) {
      const byUrgency = (a, b) =>
        (URGENCY_RANK[a.urgency] ?? 2) - (URGENCY_RANK[b.urgency] ?? 2) ||
        new Date(b.created_at) - new Date(a.created_at);
      const byDistance = (a, b) => {
        if (a.distance_km == null && b.distance_km == null) return byUrgency(a, b);
        if (a.distance_km == null) return 1;
        if (b.distance_km == null) return -1;
        return a.distance_km - b.distance_km || byUrgency(a, b);
      };
      reports = [...reports].sort(sort === 'distance' ? byDistance : byUrgency).slice(offset, offset + limit);
    }

    res.json({ success: true, reports, total: count ?? reports.length, limit, offset, sort, country_filter });
  } catch (err) {
    handleError(res, err, 'getReports');
  }
};

// ── GET /api/reports/stats ───────────────────────────────────────────────────
// Query: country=mine (staff) counts only reports from the caller's country
// plus reports with no country, like GET /api/reports.
const getReportStats = async (req, res) => {
  try {
    // Exact counts (not a row fetch) so totals stay right past PostgREST's row cap.
    const scoped = !isStaff(req.user.role) && req.user.role !== 'vet';
    // Only staff asking for it pay for the capability check.
    const scope = isStaff(req.user.role) && req.query?.country === 'mine'
      ? await countryScope(req)
      : { apply: null };
    const countAll = (applyCountry) => {
      const countWhere = (apply) => {
        let query = supabase.from('street_reports').select('id', { count: 'exact', head: true });
        if (scoped) query = query.eq('reporter_id', req.user.id);
        if (applyCountry) query = applyCountry(query);
        return apply(query).then(({ count, error }) => {
          if (error) throw error;
          return count || 0;
        });
      };
      return Promise.all([
        countWhere((q) => q),
        countWhere((q) => q.eq('assigned_to', req.user.id).in('status', ['pending', 'in_progress'])),
        ...STATUSES.map((status) => countWhere((q) => q.eq('status', status))),
      ]);
    };
    const [total, assignedToMe, ...byStatus] = await withCountryFilter(scope, countAll);
    const counts = { pending: 0, in_progress: 0, resolved: 0, closed: 0, total, assigned_to_me: assignedToMe };
    STATUSES.forEach((status, i) => { counts[status] = byStatus[i]; });
    res.json({ success: true, counts });
  } catch (err) {
    handleError(res, err, 'getReportStats');
  }
};

// ── GET /api/reports/:id ─────────────────────────────────────────────────────
const getReport = async (req, res) => {
  try {
    if (!isUuid(req.params.id)) return fail(res, 404, 'Report not found');
    // The id is known up front, so the timeline is read alongside the report
    // (and simply discarded if the caller may not see it).
    const [report, timeline] = await Promise.all([
      loadVisibleReport(req, 'id', req.params.id),
      fetchTimeline(req.params.id),
    ]);
    if (!report) return fail(res, 404, 'Report not found');
    res.json({ success: true, report: { ...report, timeline } });
  } catch (err) {
    handleError(res, err, 'getReport');
  }
};

// ── GET /api/reports/track/:report_number ────────────────────────────────────
const trackReport = async (req, res) => {
  try {
    const number = String(req.params.report_number || '').trim().toUpperCase();
    if (!REPORT_NUMBER_RE.test(number)) {
      return fail(res, 400, 'Report IDs look like RPT-1A2B3C4D.');
    }
    const report = await loadVisibleReport(req, 'report_number', number);
    if (!report) return fail(res, 404, 'No report found with that ID');
    res.json({ success: true, report: await withTimeline(report) });
  } catch (err) {
    handleError(res, err, 'trackReport');
  }
};

// Loads a report for a write action (no visibility filtering - callers check).
const loadForWrite = async (id) => {
  if (!isUuid(id)) return null;
  const { data, error } = await supabase
    .from('street_reports')
    .select('id, reporter_id, assigned_to, status, report_number')
    .eq('id', id)
    .maybeSingle();
  if (error) throw error;
  return data;
};

const reloadDetail = async (id) => {
  const [{ data, error }, timeline] = await Promise.all([
    supabase.from('street_reports').select(REPORT_SELECT).eq('id', id).single(),
    fetchTimeline(id),
  ]);
  if (error) throw error;
  return { ...data, timeline };
};

// ── PATCH /api/reports/:id/status (ngo/admin) ────────────────────────────────
const updateReportStatus = async (req, res) => {
  try {
    const status = clean(req.body?.status, 20);
    const note = clean(req.body?.note, MAX_NOTE);
    if (!STATUSES.includes(status)) {
      return fail(res, 400, `Status must be one of: ${STATUSES.join(', ')}`);
    }

    const report = await loadForWrite(req.params.id);
    if (!report) return fail(res, 404, 'Report not found');

    // An NGO may only move cases that are unassigned or assigned to them.
    if (req.user.role === 'ngo' && report.assigned_to && report.assigned_to !== req.user.id) {
      return fail(res, 403, 'This case is assigned to another rescuer.');
    }

    if (report.status === status) return fail(res, 400, `Report is already ${status.replace('_', ' ')}.`);
    if (!TRANSITIONS[report.status]?.includes(status)) {
      return fail(res, 400, `Cannot change status from ${report.status} to ${status}.`);
    }
    if (NOTE_REQUIRED.has(`${report.status}>${status}`) && !note) {
      return fail(res, 400,
        status === 'closed'
          ? 'Please add a note explaining why this report is being closed (e.g. duplicate or invalid).'
          : 'Please add a note explaining why this case is being reopened.');
    }

    const patch = { status, updated_at: new Date().toISOString() };
    // Starting work on an unassigned case claims it for the NGO doing it.
    if (status === 'in_progress' && !report.assigned_to && req.user.role === 'ngo') {
      patch.assigned_to = req.user.id;
    }

    const { data: updated, error } = await supabase
      .from('street_reports')
      .update(patch)
      .eq('id', report.id)
      .eq('status', report.status) // optimistic guard against concurrent changes
      .select('id');
    if (error) throw error;
    if (!updated?.length) return fail(res, 409, 'This report was just updated by someone else. Please refresh.');

    await logUpdate(report.id, req.user.id, status, note || `Status changed to ${status.replace('_', ' ')}`);

    res.json({ success: true, report: await reloadDetail(report.id) });
  } catch (err) {
    handleError(res, err, 'updateReportStatus');
  }
};

// ── POST /api/reports/:id/assign (ngo: self, admin: any ngo user) ────────────
const assignReport = async (req, res) => {
  try {
    const report = await loadForWrite(req.params.id);
    if (!report) return fail(res, 404, 'Report not found');
    if (report.status !== 'pending' && report.status !== 'in_progress') {
      return fail(res, 400, `Cannot assign a ${report.status} report.`);
    }

    let assigneeId = req.user.id;
    let assigneeName = req.user.name;
    if (req.user.role === 'admin') {
      const target = clean(req.body?.user_id, 64);
      if (!target || !isUuid(target)) return fail(res, 400, 'user_id of an NGO rescuer is required.');
      const { data: ngo, error } = await supabase
        .from('users').select('id, name, role').eq('id', target).maybeSingle();
      if (error) throw error;
      if (!ngo) return fail(res, 404, 'User not found');
      if (ngo.role !== 'ngo') return fail(res, 400, 'Reports can only be assigned to NGO users.');
      assigneeId = ngo.id;
      assigneeName = ngo.name;
    } else if (report.assigned_to && report.assigned_to !== req.user.id) {
      return fail(res, 409, 'This case has already been accepted by another rescuer.');
    }

    if (report.assigned_to === assigneeId && report.status === 'in_progress') {
      return fail(res, 400, 'Report is already assigned to this rescuer.');
    }

    // Optimistic guard: only write if status and assignee are still what we checked,
    // so two rescuers can't both accept, and a just-closed report isn't reopened.
    let query = supabase
      .from('street_reports')
      .update({ assigned_to: assigneeId, status: 'in_progress', updated_at: new Date().toISOString() })
      .eq('id', report.id)
      .eq('status', report.status);
    query = report.assigned_to ? query.eq('assigned_to', report.assigned_to) : query.is('assigned_to', null);
    const { data: updated, error } = await query.select('id');
    if (error) throw error;
    if (!updated?.length) {
      return fail(res, 409, 'This case was just updated by another rescuer. Please refresh.');
    }

    const note = clean(req.body?.note, MAX_NOTE);
    const text = assigneeId === req.user.id
      ? `Case accepted by ${assigneeName || 'rescuer'}`
      : `Case assigned to ${assigneeName || 'rescuer'}`;
    await logUpdate(report.id, req.user.id, 'in_progress', note ? `${text}: ${note}` : text);

    res.json({ success: true, report: await reloadDetail(report.id) });
  } catch (err) {
    handleError(res, err, 'assignReport');
  }
};

// ── POST /api/reports/:id/notes (ngo/admin, or the reporter on own report) ───
const addReportNote = async (req, res) => {
  try {
    const note = clean(req.body?.note, MAX_NOTE);
    if (!note) return fail(res, 400, 'Note cannot be empty.');

    const report = await loadForWrite(req.params.id);
    const isReporter = report && report.reporter_id === req.user.id;
    if (!report || (!isStaff(req.user.role) && !isReporter)) {
      // Don't reveal other users' reports exist.
      if (!report || req.user.role === 'user') return fail(res, 404, 'Report not found');
      return fail(res, 403, 'Only rescuers, admins or the reporter can add notes.');
    }

    const { data, error } = await supabase
      .from('report_updates')
      .insert({ report_id: report.id, user_id: req.user.id, status: null, note })
      .select(TIMELINE_SELECT)
      .single();
    if (error) throw error;

    const { error: touchErr } = await supabase
      .from('street_reports').update({ updated_at: new Date().toISOString() }).eq('id', report.id);
    if (touchErr) console.error('report updated_at touch failed:', touchErr.message);

    res.status(201).json({ success: true, update: data });
  } catch (err) {
    handleError(res, err, 'addReportNote');
  }
};

// ── GET /api/reports/rescuers (admin) - NGO users a case can be assigned to ──
const getRescuers = async (req, res) => {
  try {
    // Admin-only, same for every admin; dropped when someone becomes an NGO user.
    const rescuers = await cache.getOrLoad(keys.rescuers(), TTL.RESCUERS, async () => {
      const { data, error } = await supabase
        .from('users').select('id, name, email').eq('role', 'ngo').order('name', { ascending: true });
      if (error) throw error;
      return data || [];
    });
    res.json({ success: true, rescuers });
  } catch (err) {
    handleError(res, err, 'getRescuers');
  }
};

module.exports = {
  getRescuers,
  createReport,
  getReports,
  getReportStats,
  getReport,
  trackReport,
  updateReportStatus,
  assignReport,
  addReportNote,
  // exported for tests
  _internals: { TRANSITIONS, haversineKm },
};
