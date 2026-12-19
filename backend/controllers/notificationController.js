// GET /api/notifications - the in-app notifications feed.
//
// Derived from existing tables only (no notifications table, no push): each
// "source" reads the rows that concern the caller and turns them into items
// (see utils/notificationFeed.js for the event catalog). Sources run in
// parallel; a failing source is logged, reported in `warnings` and left out.
// Read / unread state lives on the device, synced through
// /api/notifications/read-state once migration 005 is applied
// (controllers/notificationReadController.js).
//
// Migration 005 also adds who cancelled a booking and when a campaign reached
// its goal. utils/schemaCaps.js probes for them; until they exist the feed is
// exactly what it was before (neutral cancel wording, no goal items).
//
// Text is written for the viewer's region (utils/region.js: time zone, country,
// currency from the app's headers, else the account, else Pakistan). Migration
// 006 adds street_reports.country_code: NGOs then only get new reports from
// their own country (reports with no country still reach everyone).
const supabase = require('../config/supabase');
const cache = require('../utils/cache');
const { TTL, keys } = require('../utils/cacheKeys');
const { handleError, logError } = require('../utils/http');
const { todayIn, dayRangeIn, DEFAULT_TZ } = require('../utils/timeZone');
const { resolveRegion, knownCountry, regionVariant } = require('../utils/region');
const { loadUpcomingVaccinations } = require('./vaccinationController');
const F = require('../utils/notificationFeed');
const { createFreshThrottle } = require('../utils/freshThrottle');
const caps = require('../utils/schemaCaps');

const DESC = { ascending: false };

/** Await a PostgREST query; throw its error, else return the rows (never null). */
const rows = async (query) => {
  const { data, error } = await query;
  if (error) throw error;
  return data || [];
};

/** A source that does not apply (feature not migrated): neither items nor a failure. */
const SKIP = Symbol('skip');

/**
 * Run `query(extraCols)` with the cancel-audit columns (migration 005) when
 * they exist, else without them (today's columns, today's wording).
 */
const CANCEL_COLS = ',cancelled_by,cancelled_at';
const withCancelAudit = async (query) => {
  if ((await caps.has('cancelAudit')) !== false) { // true, or unknown (probe blip): try
    try {
      return await query(CANCEL_COLS);
    } catch (err) {
      if (!caps.isMissingSchema(err)) throw err;
      caps.markMissing('cancelAudit');
    }
  }
  return query('');
};

/** My own cancellation is not news to me (only known after migration 005). */
const notCancelledByMe = (ctx) => (a) => !(a.status === 'cancelled' && a.cancelled_by && a.cancelled_by === ctx.me);

/**
 * My completed donations:
 *   ids     campaign ids (newest first, ≤ 50)
 *   firstAt campaign id → when my earliest of these donations completed (ms)
 */
const myDonatedCampaigns = async (ctx) => {
  const list = await rows(supabase.from('donations')
    .select('campaign_id,completed_at,created_at')
    .eq('donor_id', ctx.me)
    .eq('status', 'completed')
    .order('created_at', DESC)
    .limit(300));
  const firstAt = new Map();
  list.forEach((d) => {
    const ms = Date.parse(d.completed_at || d.created_at);
    if (!d.campaign_id || !Number.isFinite(ms)) return;
    const prev = firstAt.get(d.campaign_id);
    if (prev === undefined || ms < prev) firstAt.set(d.campaign_id, ms);
  });
  return { ids: F.idList(list.map((d) => d.campaign_id), 50), firstAt };
};

// ─── Sources ─────────────────────────────────────────────────────────────────
// (ctx) => Promise<Array<(names) => item | item[] | null>>
// A source registers the ids it needs names for in ctx.need; the builders it
// returns run after the shared lookup stage.

const isCreationRow = (u) => u.status === 'pending' && u.note === 'Report submitted';

/** Updates on my reports (and, for NGOs, on cases assigned to me). */
const reportUpdates = async (ctx) => {
  const { me, role, sinceIso } = ctx;
  const reportsBy = (col) => rows(supabase.from('street_reports')
    .select('id,report_number,status')
    .eq(col, me)
    .gte('updated_at', sinceIso)
    .order('updated_at', DESC)
    .limit(50));
  const [mine, handling] = await Promise.all([
    reportsBy('reporter_id'),
    role === 'ngo' ? reportsBy('assigned_to') : [],
  ]);
  const ownIds = new Set(mine.map((r) => r.id));
  const reports = new Map();
  [...mine, ...handling].forEach((r) => { if (!reports.has(r.id)) reports.set(r.id, r); });
  const ids = F.idList(reports.keys());
  if (!ids.length) return [];

  const updates = await rows(supabase.from('report_updates')
    .select('id,report_id,user_id,status,note,created_at')
    .in('report_id', ids)
    .gte('created_at', sinceIso)
    .order('created_at', DESC)
    .limit(100));
  // Filtered here, not with .neq: that would also drop rows whose author was deleted (NULL).
  // The "Report submitted" row logged at creation is not an update (report_new covers new reports).
  return updates
    .filter((u) => u.user_id !== me && !isCreationRow(u))
    .map((u) => {
      if (u.user_id) ctx.need.users.add(u.user_id);
      return (names) => F.mapReportUpdate(u, reports.get(u.report_id), names, ctx, { handling: !ownIds.has(u.report_id) });
    });
};

/** My bookings that were confirmed, cancelled or completed. */
const appointmentStatus = async (ctx) => {
  const list = await withCancelAudit((extra) => rows(supabase.from('appointments')
    .select(`id,pet_id,vet_id,appointment_date,status,diagnosis,prescription,updated_at${extra}`)
    .eq('owner_id', ctx.me)
    .gte('updated_at', ctx.sinceIso)
    .in('status', ['confirmed', 'cancelled', 'completed'])
    .order('updated_at', DESC)
    .limit(50)));
  return list.filter(notCancelledByMe(ctx)).map((a) => {
    ctx.need.pets.add(a.pet_id);
    if (a.vet_id) ctx.need.users.add(a.vet_id);
    if (a.status === 'cancelled' && a.cancelled_by) ctx.need.users.add(a.cancelled_by);
    return (names) => F.mapAppointmentStatus(a, names, ctx);
  });
};

/** 24 h / 1 h reminders for my active bookings (the ones already due). */
const appointmentReminders = async (ctx) => {
  const list = await rows(supabase.from('appointments')
    .select('id,pet_id,vet_id,appointment_date,status,created_at')
    .eq('owner_id', ctx.me)
    .in('status', ['pending', 'confirmed'])
    .gte('appointment_date', ctx.sinceIso)
    .lte('appointment_date', new Date(ctx.now + 24 * F.HOUR).toISOString())
    .order('appointment_date', DESC)
    .limit(50));
  return list.map((a) => {
    ctx.need.pets.add(a.pet_id);
    if (a.vet_id) ctx.need.users.add(a.vet_id);
    return (names) => F.mapAppointmentReminders(a, names, ctx);
  });
};

/** Vaccines of my pets that are overdue, due today or due within 7 days. */
const vaccines = async (ctx) => {
  const { vaccinations } = await loadUpcomingVaccinations(ctx.me, { today: todayIn(ctx.tz, ctx.now), country: ctx.country });
  return (vaccinations || []).map((v) => () => F.mapVaccineDue(v, ctx));
};

/** Decisions on my adoption applications. */
const adoptionDecisions = async (ctx) => {
  const list = await rows(supabase.from('adoption_requests')
    .select('id,listing_id,status,decision_note,updated_at')
    .eq('requester_id', ctx.me)
    .in('status', ['approved', 'rejected'])
    .gte('updated_at', ctx.sinceIso)
    .order('updated_at', DESC)
    .limit(50));
  return list.map((r) => {
    ctx.need.listings.add(r.listing_id);
    return (names) => F.mapAdoptionDecision(r, names, ctx);
  });
};

/** New and withdrawn applications on listings I posted. */
const adoptionApplications = async (ctx) => {
  const listings = await rows(supabase.from('adoption_listings')
    .select('id,pet_name')
    .eq('posted_by', ctx.me)
    .order('created_at', DESC)
    .limit(200));
  listings.forEach((l) => ctx.known.listings.set(l.id, l.pet_name));
  const ids = F.idList(listings.map((l) => l.id));
  if (!ids.length) return [];
  const requests = await rows(supabase.from('adoption_requests')
    .select('id,listing_id,requester_id,status,created_at,updated_at')
    .in('listing_id', ids)
    .gte('updated_at', ctx.sinceIso)
    .order('updated_at', DESC)
    .limit(100));
  return requests
    .filter((r) => r.requester_id !== ctx.me)
    .map((r) => {
      if (r.requester_id) ctx.need.users.add(r.requester_id);
      return (names) => F.mapAdoptionApplication(r, names, ctx);
    });
};

/** My completed (receipt) and failed donations. */
const myDonations = async (ctx) => {
  const list = await rows(supabase.from('donations')
    .select('id,amount,status,campaign_id,receipt_number,failure_reason,created_at,completed_at')
    .eq('donor_id', ctx.me)
    .gte('created_at', ctx.sinceIso)
    .order('created_at', DESC)
    .limit(50));
  return list
    .filter((d) => d.status === 'completed' || d.status === 'failed')
    .map((d) => {
      if (d.campaign_id) ctx.need.campaigns.add(d.campaign_id);
      return (names) => F.mapDonation(d, names, ctx);
    });
};

/**
 * Campaigns I donated to (completed, anonymous included) or created that
 * reached their goal in the window (goal_reached_at, migration 005).
 */
const GOAL_COLS = 'id,title,goal_amount,created_by,goal_reached_at';
const campaignGoals = async (ctx) => {
  if ((await caps.has('goalReached')) === false) return SKIP;
  const reached = (query) => rows(query
    .gte('goal_reached_at', ctx.sinceIso)
    .order('goal_reached_at', DESC)
    .limit(50));
  try {
    const [owned, mine] = await Promise.all([
      reached(supabase.from('fundraising_campaigns').select(GOAL_COLS).eq('created_by', ctx.me)),
      myDonatedCampaigns(ctx),
    ]);
    const donated = mine.ids.length
      ? (await reached(supabase.from('fundraising_campaigns').select(GOAL_COLS).in('id', mine.ids)))
        // "Your donation helped": only for donors who gave before (or with) the crossing donation.
        .filter((c) => mine.firstAt.get(c.id) <= Date.parse(c.goal_reached_at))
      : [];
    const byId = new Map();
    [...owned, ...donated].forEach((c) => { if (!byId.has(c.id)) byId.set(c.id, c); });
    return [...byId.values()].map((c) => () => F.mapCampaignGoal(c, ctx));
  } catch (err) {
    if (!caps.isMissingSchema(err)) throw err;
    caps.markMissing('goalReached');
    return SKIP;
  }
};

// ── vet ──

const VET_APPT_COLS = 'id,pet_id,owner_id,appointment_date,status,reason,created_at,updated_at';

const needPetAndOwner = (ctx, a) => {
  ctx.need.pets.add(a.pet_id);
  if (a.owner_id) ctx.need.users.add(a.owner_id);
};

/** Bookings made with me. */
const vetBookings = async (ctx) => {
  const list = await rows(supabase.from('appointments')
    .select(VET_APPT_COLS)
    .eq('vet_id', ctx.me)
    .gte('created_at', ctx.sinceIso)
    .order('created_at', DESC)
    .limit(50));
  return list
    .filter((a) => a.owner_id !== ctx.me)
    .map((a) => {
      needPetAndOwner(ctx, a);
      return (names) => F.mapVetBooking(a, names, ctx);
    });
};

/** My bookings that were cancelled, or moved by the owner (back to pending). */
const vetChanges = async (ctx) => {
  const list = await withCancelAudit((extra) => rows(supabase.from('appointments')
    .select(`${VET_APPT_COLS}${extra}`)
    .eq('vet_id', ctx.me)
    .gte('updated_at', ctx.sinceIso)
    .in('status', ['pending', 'cancelled'])
    .order('updated_at', DESC)
    .limit(50)));
  return list
    .filter((a) => a.owner_id !== ctx.me)
    .filter(notCancelledByMe(ctx))
    .map((a) => {
      needPetAndOwner(ctx, a);
      if (a.status === 'cancelled' && a.cancelled_by) ctx.need.users.add(a.cancelled_by);
      return (names) => F.mapVetChange(a, names, ctx);
    });
};

/**
 * How many appointments I have today (the viewer's day, like the vet dashboard,
 * which counts the phone's day). Completed ones count too, so finishing a visit
 * does not change the count (the id carries it) and re-raise the summary as a
 * new unread item after every visit.
 */
const vetToday = async (ctx) => {
  const { start, end } = dayRangeIn(ctx.tz, todayIn(ctx.tz, ctx.now));
  const list = await rows(supabase.from('appointments')
    .select('id')
    .eq('vet_id', ctx.me)
    .in('status', ['pending', 'confirmed', 'completed'])
    .gte('appointment_date', new Date(start).toISOString())
    .lt('appointment_date', new Date(end).toISOString())
    .order('appointment_date', { ascending: true })
    .limit(200));
  return [() => F.mapVetToday(list.length, ctx)];
};

// ── ngo / admin ──

/**
 * Street reports filed by someone else in the window. An NGO whose country is
 * known only gets reports from that country, plus reports with no country (old
 * rows and old app builds), once migration 006 is applied. Admins see all.
 */
const newReports = async (ctx) => {
  const load = (country) => {
    let query = supabase.from('street_reports')
      .select('id,report_number,species,urgency,status,assigned_to,reporter_id,address,created_at')
      .gte('created_at', ctx.sinceIso);
    if (country) query = query.or(`country_code.is.null,country_code.eq.${country}`);
    return rows(query.order('created_at', DESC).limit(30));
  };
  let list = null;
  if (ctx.role === 'ngo' && ctx.country && (await caps.has('reportCountry')) !== false) {
    try {
      list = await load(ctx.country);
    } catch (err) {
      if (!caps.isMissingSchema(err)) throw err;
      caps.markMissing('reportCountry');
    }
  }
  if (!list) list = await load(null);
  return list.filter((r) => r.reporter_id !== ctx.me).map((r) => () => F.mapNewReport(r, ctx));
};

/** Donations to campaigns I created (anonymous donors stay anonymous). */
const campaignDonations = async (ctx) => {
  const campaigns = await rows(supabase.from('fundraising_campaigns')
    .select('id,title')
    .eq('created_by', ctx.me)
    .order('created_at', DESC)
    .limit(100));
  campaigns.forEach((c) => ctx.known.campaigns.set(c.id, c.title));
  const ids = F.idList(campaigns.map((c) => c.id));
  if (!ids.length) return [];
  const list = await rows(supabase.from('donations')
    .select('id,campaign_id,amount,donor_id,is_anonymous,status,completed_at,created_at')
    .in('campaign_id', ids)
    .eq('status', 'completed')
    .gte('completed_at', ctx.sinceIso)
    .order('completed_at', DESC)
    .limit(50));
  return list
    .filter((d) => !d.donor_id || d.donor_id !== ctx.me)
    .map((d) => {
      if (d.donor_id && !d.is_anonymous) ctx.need.users.add(d.donor_id);
      return (names) => F.mapCampaignDonation(d, names, ctx);
    });
};

/** Admin: campaigns created by others. */
const newCampaigns = async (ctx) => {
  const list = await rows(supabase.from('fundraising_campaigns')
    .select('id,title,goal_amount,created_by,created_at')
    .gte('created_at', ctx.sinceIso)
    .order('created_at', DESC)
    .limit(20));
  return list
    .filter((c) => c.created_by !== ctx.me)
    .map((c) => {
      if (c.created_by) ctx.need.users.add(c.created_by);
      return (names) => F.mapNewCampaign(c, names, ctx);
    });
};

/** Admin: one summary item per clinic day of completed donations (last 7 days). */
const donationsDigest = async (ctx) => {
  const from = Math.max(ctx.since, ctx.now - 7 * 24 * F.HOUR);
  const list = await rows(supabase.from('donations')
    .select('id,amount,completed_at')
    .eq('status', 'completed')
    .gte('completed_at', new Date(from).toISOString())
    .order('completed_at', DESC)
    .limit(500));
  return [() => F.mapDonationsDigest(list, ctx)];
};

const COMMON = [
  ['reports', reportUpdates],
  ['appointments', appointmentStatus],
  ['reminders', appointmentReminders],
  ['vaccinations', vaccines],
  ['adoptions', adoptionDecisions],
  ['adoption_applications', adoptionApplications],
  ['donations', myDonations],
  ['campaign_goals', campaignGoals],
];
const BY_ROLE = {
  user: [],
  vet: [['vet_bookings', vetBookings], ['vet_changes', vetChanges], ['vet_today', vetToday]],
  ngo: [['new_reports', newReports], ['campaign_donations', campaignDonations]],
  admin: [['new_reports', newReports], ['new_campaigns', newCampaigns], ['donations_digest', donationsDigest]],
};

const sourcesFor = (role) => [...COMMON, ...(BY_ROLE[role] || [])];

// ─── Name lookups (one batched stage, no embedded joins) ─────────────────────

const LOOKUPS = [
  ['users', 'users', 'id,name,role', (names, r) => names.users.set(r.id, { name: r.name, role: r.role })],
  ['pets', 'pets', 'id,name', (names, r) => names.pets.set(r.id, r.name)],
  ['listings', 'adoption_listings', 'id,pet_name', (names, r) => names.listings.set(r.id, r.pet_name)],
  ['campaigns', 'fundraising_campaigns', 'id,title', (names, r) => names.campaigns.set(r.id, r.title)],
];

const lookupNames = async (ctx, warnings) => {
  const names = F.emptyNames();
  ctx.known.listings.forEach((v, k) => names.listings.set(k, v));
  ctx.known.campaigns.forEach((v, k) => names.campaigns.set(k, v));
  await Promise.all(LOOKUPS.map(async ([source, table, cols, put]) => {
    const ids = F.idList([...ctx.need[source]].filter((id) => !(names[source].has(id))));
    if (!ids.length) return;
    try {
      const found = await rows(supabase.from(table).select(cols).in('id', ids).order('id').limit(ids.length));
      found.forEach((r) => put(names, r));
    } catch (err) {
      // Names only: the items still go out with generic wording.
      logError(`notifications:${source}`, err);
      warnings.push({ source, message: 'unavailable' });
    }
  }));
  return names;
};

// ─── Handler ─────────────────────────────────────────────────────────────────

/** The viewer's region for the feed text: { tz, money, country }. Defaults = Pakistan (today's text). */
const regionOf = (req) => {
  const r = resolveRegion(req);
  return { tz: r.timeZone, money: { currency: r.currency, rate: r.rate }, country: knownCountry(req) };
};

const buildFeed = async (user, win, region = {}) => {
  const now = win.until;
  const ctx = {
    me: user.id,
    role: user.role,
    tz: region.tz || DEFAULT_TZ,
    money: region.money || null,
    country: region.country || null,
    now,
    since: win.since,
    sinceIso: new Date(win.since).toISOString(),
    need: { users: new Set(), pets: new Set(), listings: new Set(), campaigns: new Set() },
    known: { listings: new Map(), campaigns: new Map() },
  };
  const sources = sourcesFor(user.role);
  const settled = await Promise.allSettled(sources.map(([, run]) => run(ctx)));

  const warnings = [];
  const builders = [];
  settled.forEach((r, i) => {
    const source = sources[i][0];
    if (r.status === 'fulfilled') {
      if (r.value !== SKIP) builders.push(...r.value);
    } else {
      logError(`notifications:${source}`, r.reason);
      warnings.push({ source, message: 'unavailable' });
    }
  });
  // Sources skipped as "not migrated" don't count: if every source that ran failed, it's a 500.
  const ran = settled.filter((r) => !(r.status === 'fulfilled' && r.value === SKIP));
  if (ran.length && ran.every((r) => r.status === 'rejected')) {
    const err = new Error('Every notification source failed');
    err.cause = settled[0]?.reason;
    throw err;
  }

  const names = await lookupNames(ctx, warnings);
  const items = [];
  for (const build of builders) {
    try {
      const out = build(names);
      if (Array.isArray(out)) items.push(...out);
      else if (out) items.push(out);
    } catch (err) {
      logError('notifications:map', err);
    }
  }
  return { items: F.mergeItems(items, win.limit, now), warnings };
};

const isFresh = (v) => v === '1' || v === 'true';

// fresh=1 (pull-to-refresh, after the user's own action) skips the cache read,
// but at most once per user every FRESH_MIN_INTERVAL_MS: a repeat inside that
// window gets the build in progress, else the cached result, else a new build.
const FRESH_MIN_INTERVAL_MS = 5000;
const freshThrottle = createFreshThrottle({ intervalMs: FRESH_MIN_INTERVAL_MS });

// Builds in progress, by cache key: identical concurrent calls share one. A
// fresh call starts its own (the running one may predate the user's write)
// and later calls join that newer build.
const building = new Map(); // key -> { promise }
let buildSeq = 0;

const loadFeed = (key, user, win, { fresh, region }) => {
  const running = building.get(key);
  if (running && !fresh) return running.promise;

  const seq = ++buildSeq;
  const entry = {};
  entry.promise = buildFeed(user, win, region)
    .then(({ items, warnings }) => {
      const result = {
        items,
        window: { since: new Date(win.since).toISOString(), until: new Date(win.until).toISOString() },
        seq,
      };
      // A partial result is not cached: the next call tries the failed sources
      // again. An older build never overwrites a newer one's result.
      const cached = cache.get(key);
      if (!warnings.length && !(cached && cached.seq > seq)) cache.set(key, result, TTL.NOTIFICATIONS);
      return { result, warnings };
    })
    .finally(() => {
      if (building.get(key) === entry) building.delete(key);
    });
  building.set(key, entry);
  return entry.promise;
};

// GET /api/notifications?since=<ISO>&limit=<n>&fresh=1
const getNotifications = async (req, res) => {
  try {
    const now = Date.now();
    const win = F.parseWindow(req.query, now);
    const region = regionOf(req);
    // The text depends on the region; a known country also filters NGO reports.
    const variant = `${regionVariant(resolveRegion(req))}|${region.country || '-'}`;
    const key = keys.notifications(req.user.id, req.user.role, win.sinceKey, win.limit, variant);
    const send = ({ items, window }, warnings = []) => res.json({
      success: true,
      items: structuredClone(items),
      server_time: new Date(now).toISOString(),
      window: { ...window },
      warnings,
    });

    const wantsFresh = isFresh(req.query.fresh);
    const fresh = wantsFresh && freshThrottle.allow(req.user.id, now);
    if (!fresh) {
      // A throttled fresh=1 joins the build in progress (newer than the cache).
      const hit = !(wantsFresh && building.has(key)) && cache.get(key);
      if (hit) return send(hit);
    }

    const { result, warnings } = await loadFeed(key, req.user, win, { fresh, region });
    return send(result, warnings);
  } catch (err) {
    return handleError(res, err, 'getNotifications');
  }
};

/** Tests: forget throttle marks and builds in progress. */
const resetFeedState = () => {
  freshThrottle.clear();
  building.clear();
};

module.exports = {
  getNotifications,
  _internal: { sourcesFor, buildFeed, regionOf, resetFeedState, FRESH_MIN_INTERVAL_MS },
};
