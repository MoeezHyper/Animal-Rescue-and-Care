// Street report country (migration 006: street_reports.country_code), through
// the real Express app and the fake Supabase client:
//   • createReport stores the country (device geocode > reporter's region > none)
//   • GET /api/reports and /api/reports/stats with country=mine (staff)
//   • the NGO inbox only gets new reports from its own country (plus unknown ones)
//   • before the migration: nothing stored, nothing filtered, inserts retried
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const path = require('path');
const { startHarness } = require('./helpers/harness');

const MIN = 60 * 1000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const id = () => crypto.randomUUID();
const ago = (ms) => new Date(Date.now() - ms).toISOString();

const reporter = { id: id(), email: 'rep@x.test', name: 'Rita', role: 'user' };
const ngo = { id: id(), email: 'ngo@x.test', name: 'Hope NGO', role: 'ngo' };
const admin = { id: id(), email: 'admin@x.test', name: 'Admin', role: 'admin' };
const vet = { id: id(), email: 'vet@x.test', name: 'Sara', role: 'vet' };
const users = [reporter, ngo, admin, vet];

const GB = { 'X-Region-Country': 'GB', 'X-Timezone': 'Europe/London' };
const PK = { 'X-Region-Country': 'PK', 'X-Timezone': 'Asia/Karachi' };
const NOT_MIGRATED = { columns: { street_reports: ['country_code'] } };

let h;
let cache;
let caps;
let notif;

test.before(async () => {
  h = await startHarness();
  cache = require(path.join(__dirname, '..', 'utils', 'cache'));
  caps = require(path.join(__dirname, '..', 'utils', 'schemaCaps'));
  notif = require(path.join(__dirname, '..', 'controllers', 'notificationController'));
});
test.after(async () => { await h.close(); });

/** Fresh data; migrated false → the 006 column is missing and the probe runs. */
const seed = (tables = {}, { migrated = true } = {}) => {
  cache.clear();
  notif._internal.resetFeedState();
  h.fake.reset({ users, ...tables });
  if (migrated) caps.reset({ cancelAudit: true, goalReached: true, readState: true, reportCountry: true });
  else {
    caps.reset({ cancelAudit: true, goalReached: true, readState: true });
    h.fake.hooks.missing = NOT_MIGRATED;
  }
};

const form = (extra = {}) => {
  const f = new FormData();
  f.append('species', 'Dog');
  f.append('description', 'Injured dog near the park');
  f.append('urgency', 'high');
  f.append('latitude', '51.5');
  f.append('longitude', '-0.12');
  for (const [k, v] of Object.entries(extra)) f.append(k, v);
  return f;
};
const create = async (extra, headers) => {
  const r = await h.post('/api/reports', form(extra), reporter, headers);
  assert.equal(r.status, 201, JSON.stringify(r.body));
  return h.fake.db.street_reports.find((x) => x.id === r.body.report.id);
};

const report = (over = {}) => ({
  id: id(), reporter_id: reporter.id, report_number: `RPT-${id().slice(0, 8).toUpperCase()}`,
  species: 'Dog', urgency: 'high', status: 'pending', assigned_to: null, address: 'Somewhere',
  created_at: ago(HOUR), updated_at: ago(HOUR), ...over,
});

test('create: body country wins, else the reporter region, else nothing', async () => {
  seed();
  assert.equal((await create({ country_code: 'gb' }, PK)).country_code, 'GB');
  assert.equal((await create({}, GB)).country_code, 'GB');
  // An unknown code is ignored (falls back to the reporter region).
  assert.equal((await create({ country_code: 'XX' }, PK)).country_code, 'PK');
  // Old app build: no headers, no body field → nothing stored (NULL, visible to all).
  const old = await create({});
  assert.equal(old.country_code, undefined);
});

test('create before migration 006: probe says no → plain insert; a stale "yes" → insert retried without the column', async () => {
  seed({}, { migrated: false });
  const row = await create({ country_code: 'GB' }, GB);
  assert.equal(row.country_code, undefined);
  assert.equal(await caps.has('reportCountry'), false);

  // The capability cache still says "migrated" but the column is gone.
  seed({}, { migrated: true });
  h.fake.hooks.missing = NOT_MIGRATED;
  const retried = await create({ country_code: 'GB' }, GB);
  assert.equal(retried.country_code, undefined);
  assert.equal(h.fake.db.street_reports.length, 1);
  assert.equal(await caps.has('reportCountry'), false, 'marked missing');
});

const mixed = () => {
  const gb = report({ country_code: 'GB', report_number: 'RPT-GB000001' });
  const pk = report({ country_code: 'PK', report_number: 'RPT-PK000001', urgency: 'critical' });
  const none = report({ country_code: null, report_number: 'RPT-NONE0001', status: 'in_progress' });
  return { gb, pk, none };
};
const numbers = (body) => body.reports.map((r) => r.report_number).sort();

test('list: country=mine filters for staff (unknown country always included); without it, everything', async () => {
  const { gb, pk, none } = mixed();
  seed({ street_reports: [gb, pk, none] });

  const mine = await h.get('/api/reports?country=mine', ngo, GB);
  assert.equal(mine.status, 200);
  assert.deepEqual(numbers(mine.body), ['RPT-GB000001', 'RPT-NONE0001']);
  assert.equal(mine.body.total, 2);
  assert.deepEqual(mine.body.country_filter, { supported: true, country: 'GB' });

  const all = await h.get('/api/reports', ngo, GB);
  assert.deepEqual(numbers(all.body), ['RPT-GB000001', 'RPT-NONE0001', 'RPT-PK000001']);

  // Urgency sort (JS sort path) is filtered too.
  const sorted = await h.get('/api/reports?country=mine&sort=urgency', ngo, PK);
  assert.deepEqual(numbers(sorted.body), ['RPT-NONE0001', 'RPT-PK000001']);

  // Old build (no headers): country unknown → no filter, country null.
  const old = await h.get('/api/reports?country=mine', ngo);
  assert.equal(old.body.reports.length, 3);
  assert.deepEqual(old.body.country_filter, { supported: true, country: null });

  // A regular user only ever sees their own reports; country=mine is ignored.
  const user = await h.get('/api/reports?country=mine', reporter, PK);
  assert.equal(user.body.reports.length, 3);
});

test('stats: country=mine counts the same reports as the list', async () => {
  const { gb, pk, none } = mixed();
  seed({ street_reports: [gb, pk, none] });
  const mine = await h.get('/api/reports/stats?country=mine', ngo, GB);
  assert.equal(mine.status, 200);
  assert.equal(mine.body.counts.total, 2);
  assert.equal(mine.body.counts.pending, 1);
  assert.equal(mine.body.counts.in_progress, 1);

  const all = await h.get('/api/reports/stats', ngo, GB);
  assert.equal(all.body.counts.total, 3);
  assert.equal(all.body.counts.pending, 2);
});

test('list and stats before migration 006: unfiltered, supported false', async () => {
  const { gb, pk, none } = mixed();
  [gb, pk, none].forEach((r) => { delete r.country_code; });
  seed({ street_reports: [gb, pk, none] }, { migrated: false });
  const mine = await h.get('/api/reports?country=mine', ngo, GB);
  assert.equal(mine.status, 200);
  assert.equal(mine.body.reports.length, 3);
  assert.deepEqual(mine.body.country_filter, { supported: false, country: 'GB' });
  const stats = await h.get('/api/reports/stats?country=mine', ngo, GB);
  assert.equal(stats.status, 200);
  assert.equal(stats.body.counts.total, 3);

  // Stale "migrated" answer: the filtered query fails, then runs unfiltered.
  seed({ street_reports: [gb, pk, none] }, { migrated: true });
  h.fake.hooks.missing = NOT_MIGRATED;
  const retried = await h.get('/api/reports?country=mine', ngo, GB);
  assert.equal(retried.status, 200);
  assert.equal(retried.body.reports.length, 3);
  assert.equal(retried.body.country_filter.supported, false);
  seed({ street_reports: [gb, pk, none] }, { migrated: true });
  h.fake.hooks.missing = NOT_MIGRATED;
  const stale = await h.get('/api/reports/stats?country=mine', ngo, GB);
  assert.equal(stale.status, 200);
  assert.equal(stale.body.counts.total, 3);
});

const inbox = async (user, headers) => {
  cache.clear();
  notif._internal.resetFeedState();
  const r = await h.get('/api/notifications', user, headers);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return r.body.items.filter((i) => i.type === 'report_new').map((i) => i.meta.reportNumber).sort();
};

test('inbox: an NGO gets new reports from its country and unknown ones; admins get all', async () => {
  const { gb, pk, none } = mixed();
  seed({ street_reports: [gb, pk, none] });
  assert.deepEqual(await inbox(ngo, GB), ['RPT-GB000001', 'RPT-NONE0001']);
  assert.deepEqual(await inbox(ngo, PK), ['RPT-NONE0001', 'RPT-PK000001']);
  // Old build (no headers, no account region): everything, like today.
  assert.deepEqual(await inbox(ngo), ['RPT-GB000001', 'RPT-NONE0001', 'RPT-PK000001']);
  // The account region (user_metadata) is enough when the headers are missing.
  h.fake.db.users.find((u) => u.id === ngo.id).user_metadata = { region: { country: null, detected: 'GB' } };
  assert.deepEqual(await inbox(ngo), ['RPT-GB000001', 'RPT-NONE0001']);
  delete h.fake.db.users.find((u) => u.id === ngo.id).user_metadata;
  assert.deepEqual(await inbox(admin, GB), ['RPT-GB000001', 'RPT-NONE0001', 'RPT-PK000001']);
});

test('inbox before migration 006: no filter, no failure (and a stale answer falls back)', async () => {
  const { gb, pk, none } = mixed();
  [gb, pk, none].forEach((r) => { delete r.country_code; });
  seed({ street_reports: [gb, pk, none] }, { migrated: false });
  assert.deepEqual(await inbox(ngo, GB), ['RPT-GB000001', 'RPT-NONE0001', 'RPT-PK000001']);

  seed({ street_reports: [gb, pk, none] }, { migrated: true });
  h.fake.hooks.missing = NOT_MIGRATED;
  cache.clear();
  notif._internal.resetFeedState();
  const r = await h.get('/api/notifications', ngo, GB);
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.warnings, []);
  assert.equal(r.body.items.filter((i) => i.type === 'report_new').length, 3);
  assert.equal(await caps.has('reportCountry'), false);
});

test('inbox text follows the viewer: London time, GBP amounts; cache entries are per region', async () => {
  const pet = { id: id(), owner_id: reporter.id, name: 'Rex' };
  // London is 4 or 5 hours behind Karachi, so the two texts always differ.
  const start = Date.now() + 20 * HOUR;
  const F = require(path.join(__dirname, '..', 'utils', 'notificationFeed'));
  assert.notEqual(F.formatClock(start), F.formatClock(start, 'Europe/London'));
  const appt = {
    id: id(), pet_id: pet.id, owner_id: reporter.id, vet_id: vet.id, status: 'confirmed',
    appointment_date: new Date(start).toISOString(), created_at: ago(2 * DAY), updated_at: ago(HOUR),
  };
  const donation = {
    id: id(), donor_id: reporter.id, amount: 3750, status: 'completed', campaign_id: null,
    receipt_number: 'RCP-1', created_at: ago(HOUR), completed_at: ago(HOUR),
  };
  seed({ pets: [pet], appointments: [appt], donations: [donation] });

  const get = async (headers) => {
    const r = await h.get('/api/notifications', reporter, headers);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    return r.body.items;
  };
  const karachi = await get();
  const confirmedPk = karachi.find((i) => i.type === 'appointment_status');
  assert.equal(confirmedPk.body, `Dr. Sara confirmed Rex's visit on ${F.formatWhen(start, Date.now())}`);
  assert.equal(karachi.find((i) => i.type === 'donation_receipt').body, 'Rs 3,750 to General fund · Receipt RCP-1');

  // Same user, a phone in London showing GBP: not served from the Karachi entry.
  const london = await get({ ...GB, 'X-Currency': 'GBP', 'X-Currency-Rate': '0.00266667' });
  const confirmedGb = london.find((i) => i.type === 'appointment_status');
  assert.equal(confirmedGb.body, `Dr. Sara confirmed Rex's visit on ${F.formatWhen(start, Date.now(), 'Europe/London')}`);
  assert.equal(london.find((i) => i.type === 'donation_receipt').body, '≈ £10.00 to General fund · Receipt RCP-1');

  // And back: both entries are cached (no feed queries) and unchanged.
  const feedSelects = () => h.fake.log.selects.filter((q) => q.table !== 'users').length;
  const n = feedSelects();
  assert.deepEqual(await get(), karachi);
  assert.deepEqual(await get({ ...GB, 'X-Currency': 'GBP', 'X-Currency-Rate': '0.00266667' }), london);
  assert.equal(feedSelects(), n, 'served from the per-region cache entries');
});
