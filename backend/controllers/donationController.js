const crypto = require('crypto');
const supabase = require('../config/supabase');
const { uploadFile, removeStoredFile } = require('../utils/storageUpload');
const gateway = require('../services/paymentGateway');
const { HttpError, fail, handleError } = require('../utils/http');
const { isUuid, isValidDate: isValidIsoDate, cleanText } = require('../utils/validation');
const cache = require('../utils/cache');
const { TTL, keys, invalidateDonations } = require('../utils/cacheKeys');
const { markGoalReached } = require('../utils/campaignGoal');

// ─────────────────────────────────────────────────────────────────────────────
// Module 12 — Donation & Fundraising Management
//   • online donation processing (via services/paymentGateway — test mode)
//   • donor & donation records
//   • fundraising campaigns + fund utilization (transparency)
//   • receipts for the confirmation screen / notification
// ─────────────────────────────────────────────────────────────────────────────

const CURRENCY = 'PKR';
const MIN_DONATION = 100;
const MAX_DONATION = 1000000;
const MIN_GOAL = 1000;
const MAX_GOAL = 100000000;
const MAX_UTILIZATION = 100000000;
const CATEGORIES = ['general', 'medical', 'food', 'shelter', 'rescue', 'vaccination'];
const CAMPAIGN_STATUSES = ['active', 'completed', 'closed'];
const DONATION_STATUSES = ['pending', 'completed', 'failed', 'refunded'];
const STATUS_RANK = { active: 0, completed: 1, closed: 2 };
const PK_OFFSET_MS = 5 * 60 * 60 * 1000; // Asia/Karachi, UTC+5, no DST
const PAGE_SIZE = 1000; // PostgREST default max rows per request
const DEFAULT_LIMIT = 20;
const MAX_LIMIT = 100;
const MAX_PAGE = 1000;
const GENERAL_FUND = 'General fund';

const AMOUNT_RE = /^\d+(\.\d{1,2})?$/;
const RECEIPT_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // no 0/O/1/I

const DONATION_SELECT = '*, campaign:fundraising_campaigns!campaign_id(id, title, category)';
const DONATION_WITH_DONOR =
  '*, campaign:fundraising_campaigns!campaign_id(id, title, category), donor:users!donor_id(id, name, email)';

const isStaff = (role) => role === 'ngo' || role === 'admin';
const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
const round1 = (n) => Math.round((Number(n) || 0) * 10) / 10;
const clean = (v, max) => cleanText(v, max);
const toBool = (v) => v === true || v === 'true' || v === 1 || v === '1';
const formatRs = (n) =>
  `Rs ${Number(n).toLocaleString('en-PK', { minimumFractionDigits: 0, maximumFractionDigits: 2 })}`;

/** Today's date (YYYY-MM-DD) in Pakistan time. */
const todayPK = (now = Date.now()) => new Date(now + PK_OFFSET_MS).toISOString().slice(0, 10);

/** Start of the current month in Pakistan time, as a UTC epoch ms. */
const startOfMonthPK = (now = Date.now()) => {
  const pk = new Date(now + PK_OFFSET_MS);
  return Date.UTC(pk.getUTCFullYear(), pk.getUTCMonth(), 1) - PK_OFFSET_MS;
};

/**
 * Parse a money amount: number or numeric string, at most 2 decimals, within [min, max].
 * Returns { value } or { error }.
 */
const parseAmount = (raw, { min = MIN_DONATION, max = MAX_DONATION, label = 'Amount' } = {}) => {
  if (raw === undefined || raw === null || raw === '') return { error: `${label} is required.` };
  const s = typeof raw === 'number' ? String(raw) : String(raw).trim().replace(/,/g, '');
  if (typeof raw === 'number' && !Number.isFinite(raw)) return { error: `${label} must be a number.` };
  if (!AMOUNT_RE.test(s)) {
    return { error: `${label} must be a positive number with at most 2 decimal places.` };
  }
  const value = Number(s);
  if (value < min) return { error: `${label} must be at least ${formatRs(min)}.` };
  if (value > max) return { error: `${label} cannot exceed ${formatRs(max)}.` };
  return { value: round2(value) };
};

/** DON-2026-7KQ2MX — year of payment (PKT) + 6 random unambiguous characters. */
const generateReceiptNumber = (date = new Date()) => {
  const year = new Date(date.getTime() + PK_OFFSET_MS).getUTCFullYear();
  const bytes = crypto.randomBytes(6);
  let code = '';
  for (let i = 0; i < 6; i += 1) code += RECEIPT_ALPHABET[bytes[i] % RECEIPT_ALPHABET.length];
  return `DON-${year}-${code}`;
};

const pageParams = (q) => {
  const page = Math.min(MAX_PAGE, Math.max(1, parseInt(q.page, 10) || 1));
  const limit = Math.min(MAX_LIMIT, Math.max(1, parseInt(q.limit, 10) || DEFAULT_LIMIT));
  return { page, limit, from: (page - 1) * limit, to: page * limit - 1 };
};

/** Fetch every row of a query in pages (PostgREST caps a single response). */
const fetchAll = async (buildQuery) => {
  const rows = [];
  for (let from = 0; ; from += PAGE_SIZE) {
    const { data, error } = await buildQuery().range(from, from + PAGE_SIZE - 1);
    if (error) throw error;
    rows.push(...(data || []));
    if (!data || data.length < PAGE_SIZE) return rows;
  }
};

/**
 * Hide the identity of anonymous donors from everyone except admins.
 * Admins see the real donor plus is_anonymous=true.
 */
const maskDonation = (d, role) => {
  if (!d) return d;
  if (d.is_anonymous && role !== 'admin') {
    return { ...d, donor_id: null, donor: { id: null, name: 'Anonymous', email: null } };
  }
  return d;
};

/**
 * What a donation was for: the campaign title, else the general fund.
 * (Derived — donations.purpose is no longer stored.) Needs the campaign embed.
 */
const donationPurpose = (d) => d?.campaign?.title || GENERAL_FUND;

/** Donation as sent to clients; keeps the legacy `purpose` field populated. */
const withPurpose = (d) => (d ? { ...d, purpose: donationPurpose(d) } : d);

const methodLabel = (method, last4) => {
  const name = gateway.METHOD_LABELS[method] || method || 'Payment';
  return last4 ? `${name} ****${last4}` : name;
};

/** Data shown on the confirmation / receipt screen. Only for completed donations. */
const buildReceipt = (d, donorName) => {
  if (!d || d.status !== 'completed') return null;
  return {
    receipt_number: d.receipt_number,
    transaction_id: d.transaction_id,
    donation_id: d.id,
    amount: Number(d.amount),
    currency: d.currency || CURRENCY,
    campaign_id: d.campaign_id || null,
    campaign_title: d.campaign?.title || GENERAL_FUND,
    purpose: donationPurpose(d),
    payment_method: d.payment_method,
    method_label: methodLabel(d.payment_method, d.card_last4),
    card_last4: d.card_last4 || null,
    paid_at: d.completed_at || d.created_at,
    donor_name: donorName || null,
    is_anonymous: Boolean(d.is_anonymous),
    message: d.message || null,
    test_mode: String(d.transaction_id || '').startsWith('TEST-'),
  };
};

// ── Campaign totals ──────────────────────────────────────────────────────────
const emptyTotals = () => ({ raised: 0, donation_count: 0, donors: new Set(), spent: 0 });

/** Map campaign_id → { raised, donation_count, donors:Set, spent } */
const campaignTotals = async (ids) => {
  const totals = new Map(ids.map((id) => [id, emptyTotals()]));
  if (!ids.length) return totals;

  const [donations, utilizations] = await Promise.all([
    fetchAll(() =>
      supabase
        .from('donations')
        .select('id, campaign_id, amount, donor_id')
        .eq('status', 'completed')
        .in('campaign_id', ids)
        .order('id', { ascending: true })
    ),
    fetchAll(() =>
      supabase
        .from('fund_utilizations')
        .select('id, campaign_id, amount')
        .in('campaign_id', ids)
        .order('id', { ascending: true })
    ),
  ]);

  for (const d of donations) {
    const t = totals.get(d.campaign_id);
    if (!t) continue;
    t.raised += Number(d.amount) || 0;
    t.donation_count += 1;
    if (d.donor_id) t.donors.add(d.donor_id);
  }
  for (const u of utilizations) {
    const t = totals.get(u.campaign_id);
    if (t) t.spent += Number(u.amount) || 0;
  }
  return totals;
};

const decorateCampaign = (c, t = emptyTotals(), today = todayPK()) => {
  const goal = Number(c.goal_amount) || 0;
  const raised = round2(t.raised);
  const spent = round2(t.spent);
  const isExpired = Boolean(c.ends_at && c.ends_at < today);
  let daysLeft = null;
  if (c.ends_at) {
    daysLeft = Math.round((Date.parse(`${c.ends_at}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / 86400000);
  }
  return {
    ...c,
    goal_amount: goal,
    raised,
    spent,
    available: round2(raised - spent),
    remaining: round2(Math.max(goal - raised, 0)),
    percent: goal > 0 ? round1((raised / goal) * 100) : 0,
    spent_percent: raised > 0 ? round1((spent / raised) * 100) : 0,
    donor_count: t.donors.size,
    donation_count: t.donation_count,
    is_expired: isExpired,
    days_left: daysLeft,
    accepting_donations: c.status === 'active' && !isExpired,
  };
};

const generalFundTotals = async () => {
  const rows = await fetchAll(() =>
    supabase
      .from('donations')
      .select('id, amount, donor_id')
      .eq('status', 'completed')
      .is('campaign_id', null)
      .order('id', { ascending: true })
  );
  const donors = new Set(rows.map((r) => r.donor_id).filter(Boolean));
  return {
    id: null,
    title: GENERAL_FUND,
    description: 'Unrestricted donations used wherever the need is greatest — rescue, treatment, food and shelter.',
    raised: round2(rows.reduce((s, r) => s + (Number(r.amount) || 0), 0)),
    donation_count: rows.length,
    donor_count: donors.size,
    accepting_donations: true,
  };
};

const loadCampaign = async (id, select = '*') => {
  const { data, error } = await supabase.from('fundraising_campaigns').select(select).eq('id', id).maybeSingle();
  if (error) throw error;
  return data;
};

/** NGO staff may manage campaigns they created (or legacy ones without a creator); admins any. */
const canManageCampaign = (campaign, user) =>
  user.role === 'admin' || (user.role === 'ngo' && (!campaign.created_by || campaign.created_by === user.id));

// ── Idempotency (double-tap protection) ──────────────────────────────────────
// In-memory: protects against duplicate submissions to this server process.
// A persistent store (an idempotency_key column) would be needed for a
// multi-instance deployment.
const IDEMPOTENCY_TTL_MS = 15 * 60 * 1000;
const IDEMPOTENCY_MAX = 5000;
const idempotency = new Map();
const IDEMPOTENCY_KEY_RE = /^[A-Za-z0-9_-]{8,100}$/;

const pruneIdempotency = () => {
  const now = Date.now();
  for (const [k, v] of idempotency) {
    if (v.expires < now || idempotency.size > IDEMPOTENCY_MAX) idempotency.delete(k);
  }
};

// ─────────────────────────────────────────────────────────────────────────────
// POST /api/donations
// Body: { amount, campaign_id?, message?, is_anonymous?, payment_method,
//         payment_details: { card_number, expiry, cvv, card_name } | { mobile },
//         idempotency_key? }
// ─────────────────────────────────────────────────────────────────────────────
const processDonationInner = async (user, body) => {
  const amountCheck = parseAmount(body.amount);
  if (amountCheck.error) return { status: 400, body: { success: false, message: amountCheck.error } };
  const amount = amountCheck.value;

  const method = String(body.payment_method || '').toLowerCase().trim();
  const details = body.payment_details && typeof body.payment_details === 'object' ? body.payment_details : body;

  // Reject malformed payment details before creating any record.
  let safe;
  try {
    safe = gateway.validatePayment(method, details);
  } catch (e) {
    if (e instanceof gateway.PaymentValidationError) {
      return { status: 400, body: { success: false, message: e.message } };
    }
    throw e;
  }

  let campaign = null;
  const campaignId = clean(body.campaign_id, 64);
  if (campaignId && campaignId !== 'general') {
    if (!isUuid(campaignId)) return { status: 400, body: { success: false, message: 'Invalid campaign.' } };
    campaign = await loadCampaign(campaignId, 'id, title, status, ends_at');
    if (!campaign) return { status: 404, body: { success: false, message: 'Campaign not found.' } };
    if (campaign.status !== 'active') {
      return { status: 400, body: { success: false, message: 'This campaign is no longer accepting donations.' } };
    }
    if (campaign.ends_at && campaign.ends_at < todayPK()) {
      return { status: 400, body: { success: false, message: 'This campaign has ended.' } };
    }
  }

  const message = clean(body.message, 500);

  // 1) Record the attempt as pending. Only the last 4 digits are stored.
  const { data: pending, error: insertError } = await supabase
    .from('donations')
    .insert({
      donor_id: user.id,
      amount,
      currency: CURRENCY,
      payment_method: method,
      campaign_id: campaign ? campaign.id : null,
      message,
      is_anonymous: toBool(body.is_anonymous),
      card_last4: safe.last4,
      status: 'pending',
    })
    .select('id')
    .single();
  if (insertError) throw insertError;

  // 2) Charge.
  let result;
  try {
    result = await gateway.charge({ amount, currency: CURRENCY, method, details, reference: pending.id });
  } catch (e) {
    const reason = e instanceof gateway.PaymentValidationError ? e.message : 'Payment gateway unavailable';
    if (!(e instanceof gateway.PaymentValidationError)) console.error('payment gateway error:', e?.message || e);
    const { data: failed, error: failErr } = await supabase
      .from('donations')
      .update({ status: 'failed', failure_reason: reason })
      .eq('id', pending.id)
      .select(DONATION_SELECT)
      .single();
    if (failErr) console.error('donation fail-update error:', failErr.message);
    const status = e instanceof gateway.PaymentValidationError ? 400 : 502;
    return { status, body: { success: false, message: reason, donation: withPurpose(failed) || null } };
  }

  // 3a) Declined.
  if (!result.success) {
    const { data: failed, error } = await supabase
      .from('donations')
      .update({ status: 'failed', failure_reason: result.message, transaction_id: result.transaction_id })
      .eq('id', pending.id)
      .select(DONATION_SELECT)
      .single();
    if (error) console.error('donation fail-update error:', error.message);
    return {
      status: 402,
      body: { success: false, message: result.message, code: result.code, donation: withPurpose(failed) || null },
    };
  }

  // 3b) Paid — finalise with a unique, server-generated receipt number.
  const completedAt = new Date();
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const { data, error } = await supabase
      .from('donations')
      .update({
        status: 'completed',
        transaction_id: result.transaction_id,
        receipt_number: generateReceiptNumber(completedAt),
        completed_at: completedAt.toISOString(),
        failure_reason: null,
      })
      .eq('id', pending.id)
      .select(DONATION_SELECT)
      .single();
    if (!error) {
      // Inbox "reached its goal" (migration 005; a no-op before it). Never fails the donation.
      if (data.campaign_id) await markGoalReached(data.campaign_id);
      return {
        status: 201,
        body: {
          success: true,
          message: 'Donation received — thank you!',
          donation: withPurpose(data),
          receipt: buildReceipt(data, user.name),
          test_mode: gateway.MODE === 'test',
        },
      };
    }
    if (error.code !== '23505') {
      console.error('donation finalise error:', error.message);
      break;
    }
  }
  // The payment went through but the record could not be finalised.
  return {
    status: 500,
    body: {
      success: false,
      message: `Your payment was received (transaction ${result.transaction_id}) but the receipt could not be saved. Please contact support with this transaction ID.`,
      transaction_id: result.transaction_id,
    },
  };
};

// Any attempt that reached the database changes campaign totals and the staff
// dashboards (pending / failed / completed counts), so drop those caches.
const processDonation = async (user, body) => {
  try {
    return await processDonationInner(user, body);
  } finally {
    invalidateDonations();
  }
};

const createDonation = async (req, res) => {
  try {
    const body = req.body || {};
    const rawKey = body.idempotency_key;
    if (rawKey === undefined || rawKey === null || rawKey === '') {
      const out = await processDonation(req.user, body);
      return res.status(out.status).json(out.body);
    }
    if (!IDEMPOTENCY_KEY_RE.test(String(rawKey))) {
      return fail(res, 400, 'idempotency_key must be 8–100 letters, digits, "-" or "_".');
    }

    pruneIdempotency();
    const key = `${req.user.id}:${rawKey}`;
    const fingerprint = JSON.stringify([
      String(body.amount),
      String(body.payment_method || '').toLowerCase(),
      body.campaign_id || null,
    ]);
    let entry = idempotency.get(key);
    if (entry && entry.fingerprint !== fingerprint) {
      return fail(res, 409, 'This idempotency_key was already used for a different donation.');
    }
    if (!entry) {
      entry = {
        fingerprint,
        expires: Date.now() + IDEMPOTENCY_TTL_MS,
        promise: processDonation(req.user, body),
      };
      idempotency.set(key, entry);
      // Don't cache unexpected errors — let the client retry.
      entry.promise.catch(() => idempotency.delete(key));
    }
    const out = await entry.promise;
    return res.status(out.status).json(out.body);
  } catch (err) {
    console.error('createDonation error:', err?.message || err);
    return fail(res, 500, 'Could not process the donation. Please try again.');
  }
};

// ── GET /api/donations/campaigns ─────────────────────────────────────────────
// Query: status=active|completed|closed|all (default all; active listed first)
const listCampaigns = async (req, res) => {
  try {
    const status = String(req.query.status || 'all').toLowerCase();
    if (status !== 'all' && !CAMPAIGN_STATUSES.includes(status)) {
      return fail(res, 400, `Status must be one of: all, ${CAMPAIGN_STATUSES.join(', ')}`);
    }
    // Not user-specific: one shared copy per status filter. The date is part of
    // the key because days_left / is_expired depend on it.
    const today = todayPK();
    const payload = await cache.getOrLoad(keys.campaignList(status, today), TTL.CAMPAIGNS, async () => {
      let query = supabase.from('fundraising_campaigns').select('*').order('created_at', { ascending: false });
      if (status !== 'all') query = query.eq('status', status);
      // The general fund doesn't depend on the campaign rows: start it now.
      const generalFundPromise = generalFundTotals();
      generalFundPromise.catch(() => {}); // awaited below; avoid an unhandled rejection if the query fails first
      const { data, error } = await query;
      if (error) throw error;

      const campaigns = data || [];
      const [totals, generalFund] = await Promise.all([
        campaignTotals(campaigns.map((c) => c.id)),
        generalFundPromise,
      ]);
      const decorated = campaigns
        .map((c) => decorateCampaign(c, totals.get(c.id), today))
        .sort(
          (a, b) =>
            Number(b.accepting_donations) - Number(a.accepting_donations) ||
            (STATUS_RANK[a.status] ?? 9) - (STATUS_RANK[b.status] ?? 9) ||
            String(b.created_at).localeCompare(String(a.created_at))
        );
      return { campaigns: decorated, general_fund: generalFund };
    });

    res.json({ success: true, campaigns: payload.campaigns, general_fund: payload.general_fund, currency: CURRENCY });
  } catch (err) {
    handleError(res, err, 'listCampaigns');
  }
};

// ── GET /api/donations/campaigns/:id ─────────────────────────────────────────
const getCampaign = async (req, res) => {
  try {
    const { id } = req.params;
    if (!isUuid(id)) return fail(res, 404, 'Campaign not found.');
    // Shared (cached) part: campaign, totals, donor wall, spending. The
    // per-viewer bits (is_you, can_manage) are added below.
    const base = await cache.getOrLoad(keys.campaignDetail(id), TTL.CAMPAIGNS, async () => {
      // All four reads only need the id: run them together.
      const [campaign, totals, donorsRes, utilRes] = await Promise.all([
        loadCampaign(id, '*, creator:users!created_by(name)'),
        campaignTotals([id]),
        supabase
          .from('donations')
          .select('id, amount, message, is_anonymous, completed_at, created_at, donor_id, donor:users!donor_id(name)')
          .eq('campaign_id', id)
          .eq('status', 'completed')
          .order('completed_at', { ascending: false, nullsFirst: false })
          .limit(20),
        supabase
          .from('fund_utilizations')
          .select('id, amount, description, spent_on, receipt_url, created_at, recorder:users!created_by(name)')
          .eq('campaign_id', id)
          .order('spent_on', { ascending: false })
          .order('created_at', { ascending: false }),
      ]);
      if (!campaign) return null;
      if (donorsRes.error) throw donorsRes.error;
      if (utilRes.error) throw utilRes.error;
      return { campaign, totals: totals.get(id), donors: donorsRes.data || [], utilizations: utilRes.data || [] };
    });
    if (!base) return fail(res, 404, 'Campaign not found.');
    const { campaign } = base;

    // The public donor wall always respects is_anonymous, whoever is looking.
    const recentDonors = base.donors.map((d) => ({
      id: d.id,
      name: d.is_anonymous ? 'Anonymous' : d.donor?.name || 'Supporter',
      amount: Number(d.amount),
      message: d.message || null,
      date: d.completed_at || d.created_at,
      is_you: d.donor_id === req.user.id,
    }));
    const utilizations = base.utilizations.map((u) => ({ ...u, amount: Number(u.amount) }));

    res.json({
      success: true,
      campaign: {
        ...decorateCampaign(campaign, base.totals),
        can_manage: canManageCampaign(campaign, req.user),
      },
      recent_donors: recentDonors,
      utilizations,
    });
  } catch (err) {
    handleError(res, err, 'getCampaign');
  }
};

// ── Campaign create / update ─────────────────────────────────────────────────
const validateCampaignFields = (body, { partial }) => {
  const out = {};
  const has = (k) => body[k] !== undefined;

  if (!partial || has('title')) {
    const title = clean(body.title, 300);
    if (!title || title.length < 3) return { error: 'Title must be at least 3 characters.' };
    if (title.length > 255) return { error: 'Title must be 255 characters or fewer.' };
    out.title = title;
  }
  if (has('description')) {
    const description = clean(body.description, 6000);
    if (description && description.length > 5000) return { error: 'Description must be 5000 characters or fewer.' };
    out.description = description;
  }
  if (!partial || has('category')) {
    const category = (clean(body.category, 50) || 'general').toLowerCase();
    if (!CATEGORIES.includes(category)) return { error: `Category must be one of: ${CATEGORIES.join(', ')}` };
    out.category = category;
  }
  if (!partial || has('goal_amount')) {
    const goal = parseAmount(body.goal_amount, { min: MIN_GOAL, max: MAX_GOAL, label: 'Goal amount' });
    if (goal.error) return { error: goal.error };
    out.goal_amount = goal.value;
  }
  if (has('ends_at')) {
    const endsAt = clean(body.ends_at, 20);
    if (!endsAt || endsAt === 'null') out.ends_at = null;
    else if (!isValidIsoDate(endsAt)) return { error: 'End date must be in YYYY-MM-DD format.' };
    else if (endsAt < todayPK()) return { error: 'End date cannot be in the past.' };
    else out.ends_at = endsAt;
  }
  if (partial && has('status')) {
    const status = String(body.status).toLowerCase();
    if (!CAMPAIGN_STATUSES.includes(status)) {
      return { error: `Status must be one of: ${CAMPAIGN_STATUSES.join(', ')}` };
    }
    out.status = status;
  }
  return { fields: out };
};

const uploadImage = async (file, folder) => {
  if (!file) return null;
  if (!file.mimetype?.startsWith('image/')) throw new HttpError(400, 'The attached file must be an image.');
  const result = await uploadFile(file.buffer, folder, file.mimetype);
  return result.secure_url;
};

// POST /api/donations/campaigns   (ngo, admin) multipart: image?
const createCampaign = async (req, res) => {
  try {
    const { fields, error } = validateCampaignFields(req.body || {}, { partial: false });
    if (error) return fail(res, 400, error);

    const image_url = await uploadImage(req.file, 'campaigns');
    const { data, error: dbError } = await supabase
      .from('fundraising_campaigns')
      .insert({ ...fields, image_url, status: 'active', created_by: req.user.id })
      .select('*')
      .single();
    if (dbError) {
      removeStoredFile(image_url, { prefix: 'campaigns/', label: 'Campaign image' });
      throw dbError;
    }
    invalidateDonations();
    res.status(201).json({ success: true, campaign: { ...decorateCampaign(data), can_manage: true } });
  } catch (err) {
    handleError(res, err, 'createCampaign');
  }
};

// PATCH /api/donations/campaigns/:id   (ngo, admin) multipart: image?
const updateCampaign = async (req, res) => {
  try {
    const { id } = req.params;
    if (!isUuid(id)) return fail(res, 404, 'Campaign not found.');
    const campaign = await loadCampaign(id);
    if (!campaign) return fail(res, 404, 'Campaign not found.');
    if (!canManageCampaign(campaign, req.user)) {
      return fail(res, 403, 'Only the NGO that created this campaign or an admin can edit it.');
    }

    const { fields, error } = validateCampaignFields(req.body || {}, { partial: true });
    if (error) return fail(res, 400, error);
    if (!Object.keys(fields).length && !req.file) return fail(res, 400, 'Nothing to update.');
    if (req.file) fields.image_url = await uploadImage(req.file, 'campaigns');

    // Totals don't depend on the edited fields: read them alongside the update.
    const [{ data, error: dbError }, totals] = await Promise.all([
      supabase
        .from('fundraising_campaigns')
        .update({ ...fields, updated_at: new Date().toISOString() })
        .eq('id', id)
        .select('*')
        .single(),
      campaignTotals([id]),
    ]);
    if (dbError) {
      removeStoredFile(fields.image_url, { prefix: 'campaigns/', label: 'Campaign image' });
      throw dbError;
    }
    // The previous image is replaced: remove it from storage (best effort).
    if (fields.image_url && campaign.image_url && campaign.image_url !== fields.image_url) {
      removeStoredFile(campaign.image_url, { prefix: 'campaigns/', label: 'Campaign image' });
    }
    // A lower goal may already be met by the donations so far.
    if (fields.goal_amount !== undefined && !data.goal_reached_at) {
      const reachedAt = await markGoalReached(id);
      if (reachedAt) data.goal_reached_at = reachedAt;
    }
    invalidateDonations();
    res.json({ success: true, campaign: { ...decorateCampaign(data, totals.get(id)), can_manage: true } });
  } catch (err) {
    handleError(res, err, 'updateCampaign');
  }
};

// POST /api/donations/campaigns/:id/utilizations   (ngo, admin) multipart: receipt?
// Body: { amount, description, spent_on? }
const addUtilization = async (req, res) => {
  try {
    const { id } = req.params;
    if (!isUuid(id)) return fail(res, 404, 'Campaign not found.');
    // The "before" totals only need the id: read them with the campaign.
    const [campaign, totalsBefore] = await Promise.all([loadCampaign(id), campaignTotals([id])]);
    if (!campaign) return fail(res, 404, 'Campaign not found.');
    if (!canManageCampaign(campaign, req.user)) {
      return fail(res, 403, 'Only the NGO that created this campaign or an admin can record spending.');
    }

    const body = req.body || {};
    const amountCheck = parseAmount(body.amount, { min: 1, max: MAX_UTILIZATION, label: 'Amount' });
    if (amountCheck.error) return fail(res, 400, amountCheck.error);
    const amount = amountCheck.value;

    const description = clean(body.description, 1100);
    if (!description || description.length < 3) return fail(res, 400, 'Please describe what the money was spent on.');
    if (description.length > 1000) return fail(res, 400, 'Description must be 1000 characters or fewer.');

    let spentOn = clean(body.spent_on, 20);
    if (spentOn) {
      if (!isValidIsoDate(spentOn)) return fail(res, 400, 'Spent-on date must be in YYYY-MM-DD format.');
      if (spentOn > todayPK()) return fail(res, 400, 'Spent-on date cannot be in the future.');
    } else {
      spentOn = todayPK();
    }

    const before = totalsBefore.get(id);
    const available = round2(before.raised - before.spent);
    if (amount > available) {
      return fail(
        res,
        400,
        `Amount exceeds the funds available for this campaign (${formatRs(Math.max(available, 0))} of ${formatRs(round2(before.raised))} raised is unspent).`,
        { available }
      );
    }

    let receipt_url = null;
    if (req.file) {
      if (!req.file.mimetype?.startsWith('image/') && req.file.mimetype !== 'application/pdf') {
        return fail(res, 400, 'The receipt must be an image or PDF.');
      }
      receipt_url = (await uploadFile(req.file.buffer, 'fund-receipts', req.file.mimetype)).secure_url;
    }

    const { data, error } = await supabase
      .from('fund_utilizations')
      .insert({ campaign_id: id, amount, description, spent_on: spentOn, receipt_url, created_by: req.user.id })
      .select('*')
      .single();
    if (error) {
      removeStoredFile(receipt_url, { prefix: 'fund-receipts/', label: 'Fund receipt' });
      throw error;
    }
    invalidateDonations();

    // Guard against two entries racing past the cap.
    const after = (await campaignTotals([id])).get(id);
    if (round2(after.spent) > round2(after.raised)) {
      const { error: undoErr } = await supabase.from('fund_utilizations').delete().eq('id', data.id);
      invalidateDonations();
      if (undoErr) throw undoErr;
      removeStoredFile(receipt_url, { prefix: 'fund-receipts/', label: 'Fund receipt' });
      return fail(res, 409, 'Another spending entry was just recorded and this one would exceed the funds raised. Please refresh and try again.');
    }

    res.status(201).json({
      success: true,
      utilization: { ...data, amount: Number(data.amount) },
      campaign: decorateCampaign(campaign, after),
    });
  } catch (err) {
    handleError(res, err, 'addUtilization');
  }
};

// ── GET /api/donations/mine ──────────────────────────────────────────────────
const getMyDonations = async (req, res) => {
  try {
    const { data, error } = await supabase
      .from('donations')
      .select(DONATION_SELECT)
      .eq('donor_id', req.user.id)
      .order('created_at', { ascending: false })
      .limit(500);
    if (error) throw error;

    const donations = (data || []).map((d) => ({ ...withPurpose(d), amount: Number(d.amount) }));
    const completed = donations.filter((d) => d.status === 'completed');
    const causes = new Set(completed.map((d) => d.campaign_id || 'general'));
    res.json({
      success: true,
      donations,
      totals: {
        total_donated: round2(completed.reduce((s, d) => s + d.amount, 0)),
        completed_count: completed.length,
        failed_count: donations.filter((d) => d.status === 'failed').length,
        causes_supported: causes.size,
        last_donation_at: completed[0]?.completed_at || completed[0]?.created_at || null,
        currency: CURRENCY,
      },
    });
  } catch (err) {
    handleError(res, err, 'getMyDonations');
  }
};

// ── GET /api/donations/:id/receipt ───────────────────────────────────────────
const getReceipt = async (req, res) => {
  try {
    const { id } = req.params;
    if (!isUuid(id)) return fail(res, 404, 'Donation not found.');
    const { data, error } = await supabase.from('donations').select(DONATION_WITH_DONOR).eq('id', id).maybeSingle();
    if (error) throw error;
    const isOwner = data && data.donor_id === req.user.id;
    if (!data || (!isOwner && !isStaff(req.user.role))) return fail(res, 404, 'Donation not found.');

    const donation = isOwner ? data : maskDonation(data, req.user.role);
    res.json({
      success: true,
      donation: { ...withPurpose(donation), amount: Number(donation.amount) },
      receipt: buildReceipt(donation, donation.donor?.name),
    });
  } catch (err) {
    handleError(res, err, 'getReceipt');
  }
};

// Find donor ids whose name or email matches (for staff search).
const findDonorIds = async (term) => {
  const safeTerm = term.replace(/[%_,()*\\"]/g, ' ').trim();
  if (!safeTerm) return [];
  const { data, error } = await supabase
    .from('users')
    .select('id')
    .or(`name.ilike.%${safeTerm}%,email.ilike.%${safeTerm}%`)
    .limit(200);
  if (error) throw error;
  return (data || []).map((u) => u.id);
};

// ── GET /api/donations (admin, ngo) ──────────────────────────────────────────
// Query: status, campaign_id (uuid | "general"), from, to (YYYY-MM-DD, PKT),
//        search (donor name/email, or a DON-/TEST- reference), page, limit
const getAllDonations = async (req, res) => {
  try {
    const q = req.query || {};
    const { page, limit, from, to } = pageParams(q);
    const role = req.user.role;

    let query = supabase
      .from('donations')
      .select(DONATION_WITH_DONOR, { count: 'exact' })
      .order('created_at', { ascending: false });

    if (q.status) {
      const status = String(q.status).toLowerCase();
      if (!DONATION_STATUSES.includes(status)) {
        return fail(res, 400, `Status must be one of: ${DONATION_STATUSES.join(', ')}`);
      }
      query = query.eq('status', status);
    }
    if (q.campaign_id) {
      if (q.campaign_id === 'general') query = query.is('campaign_id', null);
      else if (isUuid(q.campaign_id)) query = query.eq('campaign_id', q.campaign_id);
      else return fail(res, 400, 'Invalid campaign filter.');
    }
    if (q.from) {
      if (!isValidIsoDate(q.from)) return fail(res, 400, 'From date must be YYYY-MM-DD.');
      query = query.gte('created_at', new Date(Date.parse(`${q.from}T00:00:00Z`) - PK_OFFSET_MS).toISOString());
    }
    if (q.to) {
      if (!isValidIsoDate(q.to)) return fail(res, 400, 'To date must be YYYY-MM-DD.');
      query = query.lt(
        'created_at',
        new Date(Date.parse(`${q.to}T00:00:00Z`) + 86400000 - PK_OFFSET_MS).toISOString()
      );
    }
    if (q.from && q.to && q.from > q.to) return fail(res, 400, 'From date must be before the To date.');

    const search = clean(q.search, 100);
    if (search) {
      if (/^DON-/i.test(search)) query = query.ilike('receipt_number', `${search.replace(/[%_]/g, '')}%`);
      else if (/^TEST-/i.test(search)) query = query.ilike('transaction_id', `${search.replace(/[%_]/g, '')}%`);
      else {
        const ids = await findDonorIds(search);
        if (!ids.length) return res.json({ success: true, donations: [], total: 0, page, limit });
        query = query.in('donor_id', ids);
        // Searching by name must not reveal who is behind an anonymous donation.
        if (role !== 'admin') query = query.eq('is_anonymous', false);
      }
    }

    const { data, error, count } = await query.range(from, to);
    // Page past the last row: an empty page, not an error.
    if (error?.code === 'PGRST103') return res.json({ success: true, donations: [], total: count ?? 0, page, limit });
    if (error) throw error;
    res.json({
      success: true,
      donations: (data || []).map((d) => ({ ...withPurpose(maskDonation(d, role)), amount: Number(d.amount) })),
      total: count ?? (data || []).length,
      page,
      limit,
    });
  } catch (err) {
    handleError(res, err, 'getAllDonations');
  }
};

/** Completed donations grouped per donor, as seen by `role`. */
const groupDonors = async (role) => {
  const rows = await fetchAll(() =>
    supabase
      .from('donations')
      .select('id, donor_id, amount, created_at, completed_at, is_anonymous, campaign_id, donor:users!donor_id(name, email)')
      .eq('status', 'completed')
      .order('id', { ascending: true })
  );

  const groups = new Map();
  for (const d of rows) {
    const hide = d.is_anonymous && role !== 'admin';
    const key = hide ? 'anonymous' : d.donor_id || 'unknown';
    if (!groups.has(key)) {
      groups.set(key, {
        donor_id: hide ? null : d.donor_id || null,
        name: hide ? 'Anonymous' : d.donor?.name || 'Deleted user',
        email: hide ? null : d.donor?.email || null,
        is_anonymous_group: hide,
        total: 0,
        count: 0,
        anonymous_count: 0,
        last_donation_at: null,
        causes: new Set(),
      });
    }
    const g = groups.get(key);
    g.total += Number(d.amount) || 0;
    g.count += 1;
    if (d.is_anonymous) g.anonymous_count += 1;
    g.causes.add(d.campaign_id || 'general');
    const at = d.completed_at || d.created_at;
    if (!g.last_donation_at || at > g.last_donation_at) g.last_donation_at = at;
  }

  return [...groups.values()].map(({ causes, ...g }) => ({
    ...g,
    total: round2(g.total),
    causes_supported: causes.size,
    ...(role === 'admin' ? {} : { anonymous_count: undefined }),
  }));
};

// ── GET /api/donations/donors (admin, ngo) ───────────────────────────────────
// Query: search, sort=total|recent, page, limit
// NGO staff see anonymous gifts grouped into a single "Anonymous" row; admins
// see the real donor with an anonymous_count.
const getDonors = async (req, res) => {
  try {
    const q = req.query || {};
    const role = req.user.role;
    const { page, limit, from } = pageParams(q);

    // Grouping depends only on the role (admins see behind anonymity), so one
    // cached copy per role; search / sort / paging run per request on a copy.
    const grouped = await cache.getOrLoad(keys.donationStaff('donors', role === 'admin' ? 'admin' : 'staff'), TTL.DONATION_STAFF,
      () => groupDonors(role));
    let donors = grouped.slice();

    const search = clean(q.search, 100)?.toLowerCase();
    if (search) {
      donors = donors.filter(
        (d) => d.name.toLowerCase().includes(search) || (d.email || '').toLowerCase().includes(search)
      );
    }
    if (q.sort === 'recent') donors.sort((a, b) => String(b.last_donation_at).localeCompare(String(a.last_donation_at)));
    else donors.sort((a, b) => b.total - a.total || b.count - a.count);

    res.json({ success: true, donors: donors.slice(from, from + limit), total: donors.length, page, limit });
  } catch (err) {
    handleError(res, err, 'getDonors');
  }
};

// ── GET /api/donations/stats (admin, ngo) ────────────────────────────────────
const getDonationStats = async (req, res) => {
  try {
    const role = req.user.role;
    // Platform-wide figures; only the masking of `recent` depends on the role.
    const stats = await cache.getOrLoad(keys.donationStaff('stats', role === 'admin' ? 'admin' : 'staff'), TTL.DONATION_STAFF,
      () => computeDonationStats(role));
    res.json({ success: true, stats });
  } catch (err) {
    handleError(res, err, 'getDonationStats');
  }
};

const computeDonationStats = async (role) => {
  const [all, campaignsRes, utilizations, recentRes] = await Promise.all([
    fetchAll(() =>
      supabase
        .from('donations')
        .select('id, amount, status, payment_method, campaign_id, donor_id, created_at, completed_at')
        .order('id', { ascending: true })
    ),
    supabase.from('fundraising_campaigns').select('id, title, status, goal_amount'),
    fetchAll(() => supabase.from('fund_utilizations').select('id, amount').order('id', { ascending: true })),
    supabase
      .from('donations')
      .select(DONATION_WITH_DONOR)
      .eq('status', 'completed')
      .order('completed_at', { ascending: false, nullsFirst: false })
      .limit(5),
  ]);
  if (campaignsRes.error) throw campaignsRes.error;
  if (recentRes.error) throw recentRes.error;

  const completed = all.filter((d) => d.status === 'completed');
  const sum = (list) => round2(list.reduce((s, d) => s + (Number(d.amount) || 0), 0));
  const monthStart = startOfMonthPK();
  const thisMonth = completed.filter((d) => Date.parse(d.completed_at || d.created_at) >= monthStart);

  const byStatus = Object.fromEntries(DONATION_STATUSES.map((s) => [s, 0]));
  for (const d of all) if (byStatus[d.status] !== undefined) byStatus[d.status] += 1;

  const methodMap = new Map();
  for (const d of completed) {
    const m = d.payment_method || 'other';
    const e = methodMap.get(m) || { method: m, label: gateway.METHOD_LABELS[m] || m, amount: 0, count: 0 };
    e.amount += Number(d.amount) || 0;
    e.count += 1;
    methodMap.set(m, e);
  }

  const campaigns = campaignsRes.data || [];
  const campaignById = new Map(campaigns.map((c) => [c.id, c]));
  const byCampaignMap = new Map();
  for (const d of completed) {
    const key = d.campaign_id || 'general';
    const c = campaignById.get(d.campaign_id);
    const e = byCampaignMap.get(key) || {
      campaign_id: d.campaign_id || null,
      title: d.campaign_id ? c?.title || 'Deleted campaign' : GENERAL_FUND,
      goal_amount: c ? Number(c.goal_amount) : null,
      raised: 0,
      count: 0,
    };
    e.raised += Number(d.amount) || 0;
    e.count += 1;
    byCampaignMap.set(key, e);
  }
  const byCampaign = [...byCampaignMap.values()]
    .map((e) => ({
      ...e,
      raised: round2(e.raised),
      percent: e.goal_amount ? round1((e.raised / e.goal_amount) * 100) : null,
    }))
    .sort((a, b) => b.raised - a.raised);

  // Legacy shape { label: amount }; label derived like donationPurpose().
  const byPurpose = completed.reduce((acc, d) => {
    const k = campaignById.get(d.campaign_id)?.title || GENERAL_FUND;
    acc[k] = round2((acc[k] || 0) + Number(d.amount));
    return acc;
  }, {});

  const totalRaised = sum(completed);
  const totalSpent = sum(utilizations);
  const donorCount = new Set(completed.map((d) => d.donor_id).filter(Boolean)).size;

  return {
    currency: CURRENCY,
    total: totalRaised, // kept for older clients
    count: completed.length, // kept for older clients
    total_raised: totalRaised,
    donation_count: completed.length,
    donor_count: donorCount,
    average: completed.length ? round2(totalRaised / completed.length) : 0,
    this_month: { raised: sum(thisMonth), count: thisMonth.length },
    by_status: byStatus,
    by_method: [...methodMap.values()].map((e) => ({ ...e, amount: round2(e.amount) })).sort((a, b) => b.amount - a.amount),
    by_campaign: byCampaign,
    byPurpose,
    total_spent: totalSpent,
    unspent_balance: round2(totalRaised - totalSpent),
    active_campaigns: campaigns.filter((c) => c.status === 'active').length,
    recent: (recentRes.data || []).map((d) => ({ ...withPurpose(maskDonation(d, role)), amount: Number(d.amount) })),
  };
};

module.exports = {
  createDonation,
  listCampaigns,
  getCampaign,
  createCampaign,
  updateCampaign,
  addUtilization,
  getMyDonations,
  getReceipt,
  getAllDonations,
  getDonors,
  getDonationStats,
  // exported for tests
  _internal: {
    parseAmount,
    generateReceiptNumber,
    decorateCampaign,
    maskDonation,
    buildReceipt,
    donationPurpose,
    todayPK,
    startOfMonthPK,
    idempotency,
    MIN_DONATION,
    MAX_DONATION,
  },
};
