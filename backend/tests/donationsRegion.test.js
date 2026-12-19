// Donations and the viewer's region (Settings > Region): decimal commas in
// amounts, "today" in the request's time zone (X-Timezone) for campaign end
// dates, admin date filters and "this month", and old app builds (no headers)
// keeping exactly the Pakistan-time behaviour.
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const { startHarness } = require('./helpers/harness');
const { todayIn, startOfMonthIn } = require('../utils/timeZone');
const { invalidateDonations } = require('../utils/cacheKeys');
const gateway = require('../services/paymentGateway');

const id = () => crypto.randomUUID();
const KARACHI = 'Asia/Karachi';

const donor = { id: id(), email: 'donor@x.test', name: 'Dana', role: 'user' };
const ngo = { id: id(), email: 'ngo@x.test', name: 'Hope NGO', role: 'ngo' };
const admin = { id: id(), email: 'admin@x.test', name: 'Ali', role: 'admin' };
const users = [donor, ngo, admin];

const tz = (zone) => ({ 'X-Timezone': zone });
const card = { card_number: '4242424242424242', expiry: '12/39', cvv: '123', card_name: 'Dana Khan' };

/**
 * A zone whose date differs from Karachi's right now. Kiritimati (UTC+14) and
 * Pago Pago (UTC-11) are 25 hours apart, so at least one of them always does.
 */
const otherDayZone = () => {
  const pk = todayIn(KARACHI);
  for (const zone of ['Pacific/Kiritimati', 'Pacific/Pago_Pago']) {
    const d = todayIn(zone);
    if (d !== pk) return { zone, date: d, pk };
  }
  throw new Error('no zone with another date');
};

let h;
let internal;

test.before(async () => {
  h = await startHarness();
  internal = require('../controllers/donationController')._internal;
});

test.after(async () => {
  await h.close();
});

const fresh = (seed = {}) => {
  h.fake.reset({ users, ...seed });
  invalidateDonations();
};

const campaignRow = (extra = {}) => ({
  id: id(),
  title: 'Winter shelter',
  description: 'Blankets',
  category: 'shelter',
  goal_amount: 150000,
  status: 'active',
  ends_at: null,
  created_by: ngo.id,
  created_at: new Date().toISOString(),
  ...extra,
});

// ─── Pure helpers ───────────────────────────────────────────────────────────

test('parseAmount: decimal comma like the app, numbers unchanged', () => {
  const { parseAmount } = internal;
  const cases = [
    ['150,50', 150.5],
    ['150,5', 150.5],
    ['1,500', 1500],
    ['1,500,000', 1500000],
    ['1.500.000', 1500000],
    ['1.234,56', 1234.56],
    ['1,234.56', 1234.56],
    ['12,345', 12345],
    ['1,50,000', 150000],
    ['1,00,000.50', 100000.5],
    ['1,23,456', 123456],
    ['5,00,000', 500000],
    ['150.50', 150.5],
    [' 500 ', 500],
    ['500', 500],
    [500, 500],
    [150.5, 150.5],
  ];
  for (const [raw, want] of cases) {
    assert.deepEqual(parseAmount(raw, { max: 1e8 }), { value: want }, String(raw));
  }
  // One dot is always a decimal point (today's behaviour), so '1.234' has too many decimals.
  for (const raw of ['abc', '1,2,3', '-5', '1.234', '100.', '.5', '1,2,345', '150.505']) {
    assert.match(parseAmount(raw).error, /at most 2 decimal places/, raw);
  }
  // Server messages stay in PKR.
  assert.equal(parseAmount('50').error, 'Amount must be at least Rs 100.');
  assert.equal(parseAmount('2000000').error, 'Amount cannot exceed Rs 1,000,000.');
  assert.equal(parseAmount('').error, 'Amount is required.');
  assert.equal(parseAmount(Number.NaN).error, 'Amount must be a number.');
});

test('todayPK / startOfMonthPK are byte-identical to the old fixed UTC+5 rule', () => {
  const PK = 5 * 60 * 60 * 1000;
  const oldToday = (now) => new Date(now + PK).toISOString().slice(0, 10);
  const oldMonth = (now) => {
    const pk = new Date(now + PK);
    return Date.UTC(pk.getUTCFullYear(), pk.getUTCMonth(), 1) - PK;
  };
  const start = Date.UTC(2026, 0, 1);
  for (let i = 0; i < 400; i += 1) {
    const now = start + i * 22.5 * 60 * 60 * 1000;
    assert.equal(internal.todayPK(now), oldToday(now));
    assert.equal(internal.startOfMonthPK(now), oldMonth(now));
  }
});

test('generateReceiptNumber: year in the donor\'s time zone (PKT by default)', () => {
  const at = new Date('2026-12-31T20:00:00Z'); // 01:00 on 1 Jan in Karachi, 20:00 on 31 Dec in London
  assert.match(internal.generateReceiptNumber(at), /^DON-2027-[A-Z2-9]{6}$/);
  assert.match(internal.generateReceiptNumber(at, KARACHI), /^DON-2027-/);
  assert.match(internal.generateReceiptNumber(at, 'Europe/London'), /^DON-2026-/);
});

test('card name: any script counts as a name', () => {
  const base = { card_number: '4242424242424242', expiry: '12/39', cvv: '123' };
  for (const name of ['Dana Khan', 'محمد علی', 'राहुल शर्मा', 'José Núñez']) {
    assert.equal(gateway.validatePayment('card', { ...base, card_name: name }).holder, name);
  }
  for (const name of ['12', '--', '  ', '1234 5678']) {
    assert.throws(() => gateway.validatePayment('card', { ...base, card_name: name }), /name on the card/);
  }
});

// ─── Donating ───────────────────────────────────────────────────────────────

test('POST /donations: "150,50" is Rs 150.50, "1,500" is Rs 1,500', async () => {
  fresh();
  const a = await h.post('/api/donations', { amount: '150,50', payment_method: 'card', payment_details: card }, donor);
  assert.equal(a.status, 201, JSON.stringify(a.body));
  assert.equal(a.body.donation.amount, 150.5);
  const b = await h.post('/api/donations', { amount: '1,500', payment_method: 'card', payment_details: card }, donor);
  assert.equal(b.status, 201, JSON.stringify(b.body));
  assert.equal(b.body.donation.amount, 1500);
  assert.equal(b.body.donation.currency, 'PKR');
  const c = await h.post('/api/donations', { amount: '1,2,3', payment_method: 'card', payment_details: card }, donor);
  assert.equal(c.status, 400);
  assert.match(c.body.message, /at most 2 decimal places/);
});

test('POST /donations: "has this campaign ended?" uses the donor\'s day; old builds use Karachi', async () => {
  const { zone, date, pk } = otherDayZone();
  // Ends on the earlier of the two days: ended for the later zone only.
  const endsAt = date < pk ? date : pk;
  const laterIsZone = date > pk;
  const campaign = campaignRow({ ends_at: endsAt });
  fresh({ fundraising_campaigns: [campaign] });

  const body = { amount: '500', payment_method: 'card', payment_details: card, campaign_id: campaign.id };
  const old = await h.post('/api/donations', body, donor);
  const withZone = await h.post('/api/donations', body, donor, tz(zone));
  const ended = (r) => r.status === 400 && r.body.message === 'This campaign has ended.';
  if (laterIsZone) {
    assert.equal(old.status, 201, JSON.stringify(old.body));
    assert.ok(ended(withZone), JSON.stringify(withZone.body));
  } else {
    assert.ok(ended(old), JSON.stringify(old.body));
    assert.equal(withZone.status, 201, JSON.stringify(withZone.body));
  }
});

// ─── Campaigns ──────────────────────────────────────────────────────────────

test('GET /campaigns and /campaigns/:id: is_expired and days_left follow the viewer\'s day', async () => {
  const { zone, date, pk } = otherDayZone();
  const campaign = campaignRow({ ends_at: pk });
  fresh({ fundraising_campaigns: [campaign] });

  const expectFor = (today) => ({
    is_expired: pk < today,
    days_left: Math.round((Date.parse(`${pk}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / 86400000),
  });

  const listOld = await h.get('/api/donations/campaigns', donor);
  assert.equal(listOld.status, 200);
  const cOld = listOld.body.campaigns.find((c) => c.id === campaign.id);
  assert.deepEqual({ is_expired: cOld.is_expired, days_left: cOld.days_left }, expectFor(pk));
  assert.equal(cOld.days_left, 0);

  const listZone = await h.get('/api/donations/campaigns', donor, tz(zone));
  const cZone = listZone.body.campaigns.find((c) => c.id === campaign.id);
  assert.deepEqual({ is_expired: cZone.is_expired, days_left: cZone.days_left }, expectFor(date));

  // Detail: the cached copy is shared, the decoration is per viewer.
  const dOld = await h.get(`/api/donations/campaigns/${campaign.id}`, donor);
  const dZone = await h.get(`/api/donations/campaigns/${campaign.id}`, donor, tz(zone));
  const dOld2 = await h.get(`/api/donations/campaigns/${campaign.id}`, donor);
  assert.deepEqual({ is_expired: dOld.body.campaign.is_expired, days_left: dOld.body.campaign.days_left }, expectFor(pk));
  assert.deepEqual({ is_expired: dZone.body.campaign.is_expired, days_left: dZone.body.campaign.days_left }, expectFor(date));
  assert.deepEqual(dOld2.body.campaign, dOld.body.campaign);
});

test('POST /campaigns: "End date cannot be in the past" uses the creator\'s day', async () => {
  const { zone, date, pk } = otherDayZone();
  fresh();
  const earlier = date < pk ? date : pk;
  const laterIsZone = date > pk;
  const body = { title: 'Rescue van', description: 'Fuel', category: 'rescue', goal_amount: '150,000', ends_at: earlier };

  const old = await h.post('/api/donations/campaigns', body, ngo);
  const withZone = await h.post('/api/donations/campaigns', body, ngo, tz(zone));
  const past = (r) => r.status === 400 && r.body.message === 'End date cannot be in the past.';
  if (laterIsZone) {
    assert.equal(old.status, 201, JSON.stringify(old.body));
    assert.ok(past(withZone), JSON.stringify(withZone.body));
    assert.equal(old.body.campaign.goal_amount, 150000);
    assert.equal(old.body.campaign.days_left, 0);
  } else {
    assert.ok(past(old), JSON.stringify(old.body));
    assert.equal(withZone.status, 201, JSON.stringify(withZone.body));
    assert.equal(withZone.body.campaign.days_left, 0);
  }

  // Goal minimum message stays in PKR.
  const low = await h.post('/api/donations/campaigns', { ...body, ends_at: undefined, goal_amount: '999' }, ngo);
  assert.equal(low.status, 400);
  assert.equal(low.body.message, 'Goal amount must be at least Rs 1,000.');
});

// ─── Staff views ────────────────────────────────────────────────────────────

const completedDonation = (at, amount = 1000) => ({
  id: id(),
  donor_id: donor.id,
  amount,
  currency: 'PKR',
  payment_method: 'card',
  campaign_id: null,
  status: 'completed',
  is_anonymous: false,
  created_at: at,
  completed_at: at,
});

test('GET /donations?from&to: days in the viewer\'s zone; Karachi without headers', async () => {
  // 20:00 UTC on 1 June: 2 June 01:00 in Karachi, 1 June 21:00 in London.
  const d = completedDonation('2026-06-01T20:00:00.000Z');
  fresh({ donations: [d] });
  const url = '/api/donations?from=2026-06-01&to=2026-06-01';
  const old = await h.get(url, admin);
  assert.equal(old.status, 200, JSON.stringify(old.body));
  assert.equal(old.body.donations.length, 0);
  const london = await h.get(url, admin, tz('Europe/London'));
  assert.equal(london.body.donations.length, 1);
  const june2 = await h.get('/api/donations?from=2026-06-02&to=2026-06-02', admin);
  assert.equal(june2.body.donations.length, 1);
});

test('GET /donations/stats: "this month" in the viewer\'s zone, Karachi key unchanged', async () => {
  // One hour before Karachi's month started: already this month in Tokyo (UTC+9).
  const kStart = startOfMonthIn(KARACHI);
  const at = new Date(kStart - 60 * 60 * 1000).toISOString();
  fresh({ donations: [completedDonation(at, 700), completedDonation(new Date().toISOString(), 300)] });

  const inMonth = (zone) => [at, null].filter((x) => x === null || Date.parse(x) >= startOfMonthIn(zone)).length;
  const old = await h.get('/api/donations/stats', admin);
  assert.equal(old.status, 200, JSON.stringify(old.body));
  assert.equal(old.body.stats.this_month.count, inMonth(KARACHI));
  assert.equal(old.body.stats.this_month.count, 1);
  const tokyo = await h.get('/api/donations/stats', admin, tz('Asia/Tokyo'));
  assert.equal(tokyo.body.stats.this_month.count, inMonth('Asia/Tokyo'));
  // Asking again without headers still gets the Karachi copy (separate cache entries).
  const again = await h.get('/api/donations/stats', admin);
  assert.equal(again.body.stats.this_month.count, 1);
  assert.equal(again.body.stats.currency, 'PKR');
});
