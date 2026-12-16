// Migration 005 features, through the real Express app and the fake Supabase
// client, both before the migration (columns / table missing → today's
// behaviour, silently) and after it:
//   • who cancelled an appointment (every cancel path) and the inbox wording
//   • campaign goal reached (set once, also under concurrent donations) and its inbox item
//   • GET / PUT /api/notifications/read-state (merge, validation, scoping, concurrency)
//   • the schema capability probe itself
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
const ahead = (ms) => new Date(Date.now() + ms).toISOString();

const owner = { id: id(), email: 'owner@x.test', name: 'Olivia', role: 'user' };
const donor2 = { id: id(), email: 'd2@x.test', name: 'Dan', role: 'user' };
const stranger = { id: id(), email: 'stranger@x.test', name: 'Sam', role: 'user' };
const vet = { id: id(), email: 'vet@x.test', name: 'Sara', role: 'vet' };
const ngo = { id: id(), email: 'ngo@x.test', name: 'Hope NGO', role: 'ngo' };
const admin = { id: id(), email: 'admin@x.test', name: 'Ali', role: 'admin' };
const users = [owner, donor2, stranger, vet, ngo, admin];

const NOT_MIGRATED = {
  tables: ['notification_reads'],
  columns: { appointments: ['cancelled_by', 'cancelled_at'], fundraising_campaigns: ['goal_reached_at'] },
};
const ALL_ON = { cancelAudit: true, goalReached: true, readState: true };

let h;
let cache;
let ctrl;
let caps;
let goal;
let readCtrl;

test.before(async () => {
  h = await startHarness();
  cache = require(path.join(__dirname, '..', 'utils', 'cache'));
  ctrl = require(path.join(__dirname, '..', 'controllers', 'notificationController'));
  caps = require(path.join(__dirname, '..', 'utils', 'schemaCaps'));
  goal = require(path.join(__dirname, '..', 'utils', 'campaignGoal'));
  readCtrl = require(path.join(__dirname, '..', 'controllers', 'notificationReadController'));
});
test.after(async () => { await h.close(); });

/** Fresh data; `migrated` false → the 005 columns/table are missing and nothing is known yet (probes run). */
const seed = (tables = {}, { migrated = true } = {}) => {
  cache.clear();
  ctrl._internal.resetFeedState();
  h.fake.reset({ users, ...tables });
  if (migrated) caps.reset(ALL_ON);
  else {
    caps.reset();
    h.fake.hooks.missing = NOT_MIGRATED;
  }
};

/** Capture console.error / console.warn while `fn` runs. */
const quietly = async (fn) => {
  const logged = [];
  const { error, warn } = console;
  console.error = (...a) => logged.push(a.join(' '));
  console.warn = (...a) => logged.push(a.join(' '));
  try {
    return { result: await fn(), logged };
  } finally {
    console.error = error;
    console.warn = warn;
  }
};

const feed = async (user) => {
  cache.clear();
  ctrl._internal.resetFeedState();
  const r = await h.get('/api/notifications', user);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return r.body;
};
const byType = (body, type) => body.items.filter((i) => i.type === type);

// ─── capability probe ────────────────────────────────────────────────────────

test('probe: missing column/table → false (cached, silent); present → true; other errors → unknown (null), not logged', async () => {
  seed({}, { migrated: false });
  const { result, logged } = await quietly(async () => [
    await caps.has('cancelAudit'), await caps.has('goalReached'), await caps.has('readState'),
  ]);
  assert.deepEqual(result, [false, false, false]);
  assert.deepEqual(logged, []);
  const n = h.fake.log.selects.length;
  assert.equal(await caps.has('readState'), false);
  assert.equal(h.fake.log.selects.length, n, 'answer is cached');

  // Migration applied: after a reset (the TTL elapsing) the probe finds everything.
  h.fake.hooks.missing = null;
  caps.reset();
  assert.deepEqual([await caps.has('cancelAudit'), await caps.has('goalReached'), await caps.has('readState')], [true, true, true]);

  // Concurrent callers share one probe.
  caps.reset();
  h.fake.log.selects.length = 0;
  await Promise.all([caps.has('goalReached'), caps.has('goalReached'), caps.has('goalReached')]);
  assert.equal(h.fake.log.selects.filter((q) => q.table === 'fundraising_campaigns').length, 1);

  // A non-schema error (outage) → unknown (null) for now, nothing logged.
  caps.reset();
  h.fake.hooks.selectError = { table: 'appointments', error: { message: 'connection reset', code: '08006' } };
  const out = await quietly(() => caps.has('cancelAudit'));
  assert.equal(out.result, null);
  assert.deepEqual(out.logged, []);

  assert.equal(caps.isMissingSchema({ code: '42703' }), true);
  assert.equal(caps.isMissingSchema({ code: 'PGRST205' }), true);
  assert.equal(caps.isMissingSchema({ message: "Could not find the 'cancelled_by' column of 'appointments' in the schema cache" }), true);
  assert.equal(caps.isMissingSchema({ message: 'Could not find a relationship between x and y in the schema cache' }), false);
  assert.equal(caps.isMissingSchema({ code: '23505', message: 'duplicate key' }), false);
  assert.equal(caps.isMissingSchema(null), false);
});

// ─── who cancelled ───────────────────────────────────────────────────────────

const pet = { id: id(), owner_id: owner.id, name: 'Bruno' };
const appt = (over = {}) => ({
  id: id(), pet_id: pet.id, owner_id: owner.id, vet_id: vet.id, appointment_date: ahead(3 * DAY),
  duration_minutes: 30, reason: 'Checkup', status: 'confirmed', created_at: ago(2 * DAY), updated_at: ago(2 * DAY), ...over,
});

test('every cancel path records cancelled_by / cancelled_at (owner, vet cancel, vet reject, admin)', async () => {
  const a1 = appt();
  const a2 = appt({ appointment_date: ahead(4 * DAY) });
  const a3 = appt({ status: 'pending', appointment_date: ahead(5 * DAY) });
  const a4 = appt({ appointment_date: ahead(6 * DAY) });
  seed({ pets: [pet], appointments: [a1, a2, a3, a4] });

  const cases = [[a1, owner], [a2, vet], [a3, vet], [a4, admin]];
  for (const [a, who] of cases) {
    const before = Date.now();
    const r = await h.patch(`/api/appointments/${a.id}`, { status: 'cancelled' }, who);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    const row = h.fake.db.appointments.find((x) => x.id === a.id);
    assert.equal(row.status, 'cancelled');
    assert.equal(row.cancelled_by, who.id, `${who.role} cancel`);
    assert.ok(Date.parse(row.cancelled_at) >= before - 5 && Date.parse(row.cancelled_at) <= Date.now());
    assert.equal(row.cancelled_at, row.updated_at);
  }

  // Not a cancellation → nothing recorded.
  const a5 = appt({ appointment_date: ahead(7 * DAY), status: 'pending' });
  h.fake.db.appointments.push(a5);
  const ok = await h.patch(`/api/appointments/${a5.id}`, { status: 'confirmed' }, vet);
  assert.equal(ok.status, 200);
  assert.equal(h.fake.db.appointments.find((x) => x.id === a5.id).cancelled_by, undefined);
  // The client cannot set the columns itself.
  const forged = await h.patch(`/api/appointments/${a5.id}`, { status: 'cancelled', cancelled_by: owner.id }, vet);
  assert.equal(forged.status, 403);
});

test('cancel before the migration: saved exactly as today, no new columns, nothing logged', async () => {
  const a1 = appt();
  const a2 = appt({ appointment_date: ahead(4 * DAY) });
  seed({ pets: [pet], appointments: [a1, a2] }, { migrated: false });
  const { result, logged } = await quietly(async () => [
    await h.patch(`/api/appointments/${a1.id}`, { status: 'cancelled' }, owner),
    await h.patch(`/api/appointments/${a2.id}`, { status: 'cancelled' }, vet),
  ]);
  for (const r of result) assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.deepEqual(logged, []);
  for (const a of [a1, a2]) {
    const row = h.fake.db.appointments.find((x) => x.id === a.id);
    assert.equal(row.status, 'cancelled');
    assert.ok(!('cancelled_by' in row) && !('cancelled_at' in row));
  }
  const upd = h.fake.log.updates.filter((u) => u.table === 'appointments');
  assert.ok(upd.every((u) => !('cancelled_by' in u.payload)));
});

test('cancel when the probe was stale (columns gone): retried without them and still saved', async () => {
  const a1 = appt();
  seed({ pets: [pet], appointments: [a1] });
  h.fake.hooks.missing = { columns: { appointments: ['cancelled_by', 'cancelled_at'] } };
  const { result, logged } = await quietly(() => h.patch(`/api/appointments/${a1.id}`, { status: 'cancelled' }, owner));
  assert.equal(result.status, 200, JSON.stringify(result.body));
  assert.deepEqual(logged, []);
  assert.equal(h.fake.db.appointments[0].status, 'cancelled');
  assert.equal(await caps.has('cancelAudit'), false, 'remembered as not migrated');
});

test('probe blip (unknown): writes and reads still use the 005 objects when they exist, and fall back silently when not', async () => {
  const blip = { message: 'connection reset', code: '08006' };
  // Migrated, but the probe failed: the cancel still records who did it.
  const a1 = appt();
  seed({ pets: [pet], appointments: [a1] });
  caps.reset();
  h.fake.hooks.selectError = { table: 'appointments', error: blip };
  assert.equal(await caps.has('cancelAudit'), null);
  const r1 = await h.patch(`/api/appointments/${a1.id}`, { status: 'cancelled' }, owner);
  assert.equal(r1.status, 200, JSON.stringify(r1.body));
  assert.equal(h.fake.db.appointments[0].cancelled_by, owner.id);

  // Migrated, probe blip on read-state: answered normally (not "unsupported").
  caps.reset();
  h.fake.hooks.selectError = { table: 'notification_reads', error: blip };
  assert.equal(await caps.has('readState'), null);
  const put = await h.put(RS, { userId: owner.id, readIds: ['a:1'] }, owner);
  assert.equal(put.status, 200, JSON.stringify(put.body));
  assert.equal(put.body.supported, true);

  // Not migrated + probe blip: today's behaviour, nothing logged.
  const a2 = appt();
  seed({ pets: [pet], appointments: [a2] }, { migrated: false });
  // (the fake reports "missing" before a blip, so the blips are injected with the schema present)
  const blipProbe = async (table, feature) => {
    h.fake.hooks.missing = null;
    h.fake.hooks.selectError = { table, error: blip };
    assert.equal(await caps.has(feature), null);
    h.fake.hooks.missing = NOT_MIGRATED;
  };
  const { result, logged } = await quietly(async () => {
    await blipProbe('appointments', 'cancelAudit');
    const c = await h.patch(`/api/appointments/${a2.id}`, { status: 'cancelled' }, vet);
    await blipProbe('notification_reads', 'readState');
    return [c, await h.get(RS, owner)];
  });
  assert.equal(result[0].status, 200, JSON.stringify(result[0].body));
  assert.equal(h.fake.db.appointments[0].status, 'cancelled');
  assert.equal(h.fake.db.appointments[0].cancelled_by, undefined);
  assert.deepEqual(result[1].body, { success: true, supported: false, userId: owner.id });
  assert.deepEqual(logged, []);
});

test('inbox wording: the other side is named, my own cancellation is not shown; at = cancelled_at', async () => {
  const cancelledAt = ago(3 * HOUR);
  const byVet = appt({ status: 'cancelled', cancelled_by: vet.id, cancelled_at: cancelledAt, updated_at: ago(HOUR) });
  const byOwner = appt({ status: 'cancelled', cancelled_by: owner.id, cancelled_at: ago(2 * HOUR), updated_at: ago(2 * HOUR), appointment_date: ahead(4 * DAY) });
  const byAdmin = appt({ status: 'cancelled', cancelled_by: admin.id, cancelled_at: ago(4 * HOUR), updated_at: ago(4 * HOUR), appointment_date: ahead(5 * DAY) });
  const unknown = appt({ status: 'cancelled', updated_at: ago(5 * HOUR), appointment_date: ahead(6 * DAY) }); // before 005
  const deleted = appt({ status: 'cancelled', cancelled_by: null, cancelled_at: ago(6 * HOUR), updated_at: ago(6 * HOUR), appointment_date: ahead(7 * DAY) });
  seed({ pets: [pet], appointments: [byVet, byOwner, byAdmin, unknown, deleted] });

  const o = byType(await feed(owner), 'appointment_status');
  const oid = (a) => `appointment_status:${a.id}:cancelled`;
  assert.deepEqual(o.map((i) => i.id).sort(), [byVet, byAdmin, unknown, deleted].map(oid).sort(), 'own cancellation hidden');
  const get = (list, a) => list.find((i) => i.id === oid(a));
  assert.match(get(o, byVet).body, /^Dr\. Sara cancelled Bruno's visit on \w{3} \d{1,2} \w{3}, \d{1,2}:\d{2} [AP]M\.$/);
  assert.equal(get(o, byVet).at, cancelledAt, 'dated by cancelled_at, not a later notes edit');
  assert.equal(get(o, byVet).meta.actorName, 'Sara');
  assert.equal(get(o, byVet).meta.actorRole, 'vet');
  assert.match(get(o, byAdmin).body, /^Bruno's visit with Dr\. Sara on .+ was cancelled by Ali\.$/);
  assert.match(get(o, unknown).body, /^Bruno's visit with Dr\. Sara on .+ was cancelled\.$/);
  assert.match(get(o, deleted).body, /was cancelled\.$/);

  const v = byType(await feed(vet), 'appointment_status');
  assert.deepEqual(v.map((i) => i.id).sort(), [byOwner, byAdmin, unknown, deleted].map(oid).sort(), 'the vet’s own cancellation hidden');
  assert.match(get(v, byOwner).body, /^Olivia cancelled Bruno's visit on .+\.$/);
  assert.equal(get(v, byOwner).meta.actorName, 'Olivia');
  assert.match(get(v, byAdmin).body, /^Bruno \(Olivia\) on .+ was cancelled by Ali\.$/);
  assert.match(get(v, unknown).body, /^Bruno \(Olivia\) on .+ was cancelled\.$/);
});

test('inbox before the migration: neutral wording, nothing hidden, no warnings or logs', async () => {
  const a = appt({ status: 'cancelled', updated_at: ago(HOUR) });
  seed({ pets: [pet], appointments: [a] }, { migrated: false });
  const { result, logged } = await quietly(async () => [await feed(owner), await feed(vet)]);
  assert.deepEqual(logged, []);
  for (const body of result) {
    assert.deepEqual(body.warnings, []);
    const [item] = byType(body, 'appointment_status');
    assert.equal(item.id, `appointment_status:${a.id}:cancelled`);
    assert.match(item.body, /was cancelled\.$/);
    assert.equal(item.at, a.updated_at);
  }
  // The selects never asked for the new columns once the probe said no.
  const appts = h.fake.log.selects.filter((q) => q.table === 'appointments' && q.cols !== 'cancelled_by,cancelled_at');
  assert.ok(appts.every((q) => !q.cols.includes('cancelled_by')));
  assert.equal(byType(result[0], 'campaign_goal').length, 0);
});

test('inbox: columns vanish after a positive probe → that query falls back, no warning', async () => {
  const a = appt({ status: 'cancelled', updated_at: ago(HOUR) });
  seed({ pets: [pet], appointments: [a] });
  h.fake.hooks.missing = { columns: { appointments: ['cancelled_by', 'cancelled_at'], fundraising_campaigns: ['goal_reached_at'] } };
  const { result, logged } = await quietly(() => feed(owner));
  assert.deepEqual(logged, []);
  assert.deepEqual(result.warnings, []);
  assert.equal(byType(result, 'appointment_status').length, 1);
  assert.equal(await caps.has('cancelAudit'), false);
  assert.equal(await caps.has('goalReached'), false);
});

// ─── campaign goal reached ───────────────────────────────────────────────────

const campaign = (over = {}) => ({
  id: id(), title: 'Winter food', goal_amount: 1000, status: 'active', created_by: ngo.id, created_at: ago(20 * DAY), updated_at: ago(20 * DAY), ...over,
});
const donation = (c, donor, amount, doneMs, over = {}) => ({
  id: id(), donor_id: donor.id, campaign_id: c.id, amount, status: 'completed', is_anonymous: false,
  created_at: new Date(doneMs - MIN).toISOString(), completed_at: new Date(doneMs).toISOString(), ...over,
});
const donate = (user, c, amount, extra = {}) => h.post('/api/donations', {
  amount, campaign_id: c.id, payment_method: 'jazzcash', payment_details: { mobile: '03001234567' }, ...extra,
}, user);

test('goalCrossingTime: completion order (then id), decimals, the crossing donation’s own time', () => {
  const c = { id: 'c' };
  const t0 = Date.parse('2026-12-01T10:00:00.000Z');
  const ds = [
    donation(c, owner, 400.5, t0 + 3 * HOUR, { id: 'b' }),
    donation(c, owner, 300, t0 + HOUR, { id: 'a' }),
    donation(c, owner, 299.5, t0 + 3 * HOUR, { id: 'c' }), // same time as b, sorts after it by id
    donation(c, owner, 5000, t0 + 9 * HOUR, { completed_at: null, created_at: new Date(t0 + 2 * HOUR).toISOString(), id: 'z' }),
  ];
  // a 300 → z 5300 (created_at fallback, 2 h) crosses 1000.
  assert.equal(goal.goalCrossingTime(ds, 1000), new Date(t0 + 2 * HOUR).toISOString());
  const noZ = ds.filter((d) => d.id !== 'z');
  // a 300, b 700.5, c 1000.0 → c crosses exactly at the goal.
  assert.equal(goal.goalCrossingTime(noZ, 1000), noZ[2].completed_at);
  assert.equal(goal.goalCrossingTime(noZ, 1000.01), null);
  assert.equal(goal.goalCrossingTime(noZ, 0), null);
  assert.equal(goal.goalCrossingTime([], 10), null);
});

test('donation that crosses the goal sets goal_reached_at once; later donations keep it', async () => {
  const c = campaign();
  const t0 = Date.now() - 2 * DAY;
  seed({ fundraising_campaigns: [c], donations: [donation(c, owner, 600, t0)] });

  const r1 = await donate(donor2, c, 300);
  assert.equal(r1.status, 201, JSON.stringify(r1.body));
  assert.equal(h.fake.db.fundraising_campaigns[0].goal_reached_at, undefined, '900 < 1000');

  const r2 = await donate(stranger, c, 100);
  assert.equal(r2.status, 201);
  const reachedAt = h.fake.db.fundraising_campaigns[0].goal_reached_at;
  assert.equal(reachedAt, r2.body.donation.completed_at, 'the crossing donation’s completion time');

  const r3 = await donate(owner, c, 5000);
  assert.equal(r3.status, 201);
  assert.equal(h.fake.db.fundraising_campaigns[0].goal_reached_at, reachedAt, 'set once');
  const sets = h.fake.log.updates.filter((u) => u.table === 'fundraising_campaigns' && u.matched);
  assert.equal(sets.length, 1);

  // General-fund donations never touch campaigns.
  const before = h.fake.log.updates.length;
  const g = await h.post('/api/donations', { amount: 100, payment_method: 'jazzcash', payment_details: { mobile: '03001234567' } }, owner);
  assert.equal(g.status, 201);
  assert.equal(h.fake.log.updates.slice(before).filter((u) => u.table === 'fundraising_campaigns').length, 0);
});

test('concurrent donations crossing the goal: goal_reached_at is written by exactly one, with the same value', async () => {
  const c = campaign();
  seed({ fundraising_campaigns: [c], donations: [donation(c, owner, 900, Date.now() - DAY)] });
  h.fake.hooks.selectDelayMs = 5; // both requests read the campaign before either writes
  const [a, b] = await Promise.all([donate(donor2, c, 200), donate(stranger, c, 300)]);
  h.fake.hooks.selectDelayMs = 0;
  assert.equal(a.status, 201);
  assert.equal(b.status, 201);
  const attempts = h.fake.log.updates.filter((u) => u.table === 'fundraising_campaigns');
  assert.equal(attempts.filter((u) => u.matched === 1).length, 1, 'one conditional update wins');
  assert.ok(attempts.every((u) => u.matched <= 1));
  const firstDone = [a, b].map((r) => r.body.donation.completed_at).sort()[0];
  assert.equal(h.fake.db.fundraising_campaigns[0].goal_reached_at, firstDone, 'the donation that crossed first');

  // markGoalReached racing itself directly: one writer.
  const c2 = campaign();
  h.fake.db.fundraising_campaigns.push(c2);
  h.fake.db.donations.push(donation(c2, owner, 1000, Date.now() - HOUR));
  h.fake.log.updates.length = 0;
  h.fake.hooks.selectDelayMs = 3;
  const results = await Promise.all([1, 2, 3, 4].map(() => goal.markGoalReached(c2.id)));
  h.fake.hooks.selectDelayMs = 0;
  assert.equal(results.filter(Boolean).length, 1);
  assert.equal(h.fake.log.updates.filter((u) => u.matched === 1).length, 1);
});

test('lowering the goal below what was raised sets goal_reached_at', async () => {
  const c = campaign({ goal_amount: 5000 });
  const t = Date.now() - DAY;
  seed({ fundraising_campaigns: [c], donations: [donation(c, owner, 1500, t), donation(c, donor2, 1000, t + HOUR)] });
  const r = await h.patch(`/api/donations/campaigns/${c.id}`, { goal_amount: 2000 }, ngo);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(h.fake.db.fundraising_campaigns[0].goal_reached_at, new Date(t + HOUR).toISOString());
  assert.equal(r.body.campaign.goal_reached_at, new Date(t + HOUR).toISOString());
});

test('goal before the migration: donation as today, no campaign update, no item, nothing logged', async () => {
  const c = campaign();
  seed({ fundraising_campaigns: [c], donations: [donation(c, owner, 900, Date.now() - DAY)] }, { migrated: false });
  const { result, logged } = await quietly(async () => [await donate(donor2, c, 500), await feed(donor2), await feed(ngo)]);
  assert.equal(result[0].status, 201, JSON.stringify(result[0].body));
  assert.deepEqual(logged, []);
  assert.equal(h.fake.log.updates.filter((u) => u.table === 'fundraising_campaigns').length, 0);
  for (const body of result.slice(1)) {
    assert.equal(byType(body, 'campaign_goal').length, 0);
    assert.deepEqual(body.warnings, []);
  }
});

test('inbox: 🎉 item for every donor (anonymous too) and the creator; nobody else; only inside the window', async () => {
  const reachedAt = ago(5 * HOUR);
  const c = campaign({ goal_reached_at: reachedAt });
  const old = campaign({ title: 'Old one', goal_reached_at: ago(45 * DAY) });
  const own = campaign({ title: 'Vet clinic roof', created_by: admin.id, goal_amount: 25000, goal_reached_at: ago(HOUR) });
  seed({
    fundraising_campaigns: [c, old, own],
    donations: [
      donation(c, owner, 600, Date.now() - DAY),
      donation(c, donor2, 400, Date.now() - 6 * HOUR, { is_anonymous: true }),
      donation(old, owner, 2000, Date.now() - 46 * DAY),
      donation(c, stranger, 50, Date.now() - 2 * DAY, { status: 'failed', completed_at: null }),
    ],
  });
  for (const who of [owner, donor2]) {
    const items = byType(await feed(who), 'campaign_goal');
    assert.deepEqual(items.map((i) => i.id), [`campaign_goal:${c.id}`], who.name);
    const [it] = items;
    assert.equal(it.title, '🎉 Winter food reached its goal');
    assert.equal(it.body, 'Your donation helped it reach its Rs 1,000 goal. Thank you!');
    assert.equal(it.at, reachedAt);
    assert.deepEqual(it.target, { tab: 'HomeTab', screen: 'CampaignDetail', params: { campaignId: c.id } });
    assert.equal(it.pushed, false);
  }
  const creator = byType(await feed(ngo), 'campaign_goal');
  assert.deepEqual(creator.map((i) => i.id), [`campaign_goal:${c.id}`]);
  assert.equal(creator[0].body, 'Your campaign raised its Rs 1,000 goal. Post an update to thank your donors.');
  assert.deepEqual(byType(await feed(admin), 'campaign_goal').map((i) => i.id), [`campaign_goal:${own.id}`]);
  assert.equal(byType(await feed(stranger), 'campaign_goal').length, 0, 'a failed donation does not count');
  assert.equal(byType(await feed(vet), 'campaign_goal').length, 0);
});

test('inbox: no 🎉 item for someone who only donated after the goal was already reached', async () => {
  const c = campaign({ goal_reached_at: ago(3 * DAY) });
  seed({
    fundraising_campaigns: [c],
    donations: [
      donation(c, owner, 1000, Date.now() - 3 * DAY),
      donation(c, donor2, 100, Date.now() - DAY),
    ],
  });
  assert.deepEqual(byType(await feed(owner), 'campaign_goal').map((i) => i.id), [`campaign_goal:${c.id}`]);
  assert.equal(byType(await feed(donor2), 'campaign_goal').length, 0);
});

test('feed: every source that ran failed → 500 even when goal items are skipped (not migrated)', async () => {
  seed({}, { migrated: false });
  h.fake.hooks.selectError = {
    table: ['street_reports', 'appointments', 'pets', 'adoption_requests', 'adoption_listings', 'donations'],
    error: { message: 'db down' },
    persist: true,
  };
  caps.reset({ cancelAudit: false, goalReached: false, readState: false });
  const { result } = await quietly(() => h.get('/api/notifications', owner));
  h.fake.hooks.selectError = null;
  assert.equal(result.status, 500);
});

// ─── read state ──────────────────────────────────────────────────────────────

const RS = '/api/notifications/read-state';

test('read-state: 401 without a token', async () => {
  seed();
  assert.equal((await h.get(RS)).status, 401);
  assert.equal((await h.put(RS, { readIds: [] })).status, 401);
});

test('read-state before the migration: GET supported:false, PUT is a 200 no-op; nothing logged', async () => {
  seed({}, { migrated: false });
  const { result, logged } = await quietly(async () => [
    await h.get(RS, owner),
    await h.put(RS, { userId: owner.id, lastSeenAt: ago(HOUR), readIds: ['a:1'] }, owner),
  ]);
  assert.deepEqual(logged, []);
  assert.equal(result[0].status, 200);
  assert.deepEqual(result[0].body, { success: true, supported: false, userId: owner.id });
  assert.equal(result[1].status, 200);
  assert.deepEqual(result[1].body, { success: true, supported: false, userId: owner.id });
  assert.equal(h.fake.db.notification_reads.length, 0);
});

test('read-state: create, merge (union, request first, later lastSeenAt), per user', async () => {
  seed();
  let r = await h.get(RS, owner);
  assert.deepEqual(r.body, { success: true, supported: true, userId: owner.id, state: null });

  const t1 = ago(2 * HOUR);
  r = await h.put(RS, { userId: owner.id, lastSeenAt: t1, readIds: ['a:1', 'b:2', 'a:1'] }, owner);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.supported, true);
  assert.equal(r.body.lastSeenAt, t1);
  assert.equal(r.body.count, 2);

  // Older lastSeenAt from another device: ids merge, time stays the later one.
  r = await h.put(RS, { lastSeenAt: ago(5 * HOUR), readIds: ['c:3', 'b:2'] }, owner);
  assert.equal(r.body.lastSeenAt, t1);
  assert.equal(r.body.count, 3);
  r = await h.get(RS, owner);
  assert.deepEqual(r.body.state.readIds, ['c:3', 'b:2', 'a:1']);
  assert.equal(r.body.state.lastSeenAt, t1);

  // A later lastSeenAt wins; no ids is fine.
  const t2 = ago(MIN);
  r = await h.put(RS, { lastSeenAt: t2 }, owner);
  assert.equal(r.body.lastSeenAt, t2);

  // Nothing new → no write.
  const writes = h.fake.log.updates.length;
  r = await h.put(RS, { readIds: ['a:1'] }, owner);
  assert.equal(r.status, 200);
  assert.equal(h.fake.log.updates.length, writes);

  // Another user sees only their own.
  r = await h.get(RS, donor2);
  assert.equal(r.body.state, null);
  await h.put(RS, { readIds: ['x:9'] }, donor2);
  assert.deepEqual((await h.get(RS, donor2)).body.state.readIds, ['x:9']);
  assert.deepEqual((await h.get(RS, owner)).body.state.readIds, ['c:3', 'b:2', 'a:1']);
  assert.equal(h.fake.db.notification_reads.length, 2);
});

test('read-state: newest 500 kept; a future lastSeenAt is clamped to now', async () => {
  seed();
  const first = Array.from({ length: 500 }, (_, i) => `old:${i}`);
  await h.put(RS, { readIds: first }, owner);
  const next = Array.from({ length: 10 }, (_, i) => `new:${i}`);
  const r = await h.put(RS, { readIds: next, lastSeenAt: ahead(DAY) }, owner);
  assert.equal(r.body.count, 500);
  assert.ok(Date.parse(r.body.lastSeenAt) <= Date.now());
  const ids = (await h.get(RS, owner)).body.state.readIds;
  assert.equal(ids.length, 500);
  assert.deepEqual(ids.slice(0, 10), next);
  assert.equal(ids[499], 'old:489', 'the oldest ones dropped');
});

test('read-state: validation (400) and another account’s push (409)', async () => {
  seed();
  const bad = [
    [],
    'nope',
    { readIds: 'a' },
    { readIds: [1] },
    { readIds: [''] },
    { readIds: ['x'.repeat(201)] },
    { readIds: ['bad\nid'] },
    { readIds: Array.from({ length: 501 }, (_, i) => `i${i}`) },
    { lastSeenAt: 'yesterday' },
    { lastSeenAt: 12345 },
    { lastSeenAt: '2026-12-01' },
  ];
  for (const body of bad) {
    const r = await h.put(RS, body, owner);
    assert.equal(r.status, 400, JSON.stringify(body).slice(0, 60));
    assert.equal(r.body.success, false);
  }
  const r = await h.put(RS, { userId: donor2.id, readIds: ['a:1'] }, owner);
  assert.equal(r.status, 409);
  assert.equal(r.body.code, 'user_mismatch');
  assert.equal(h.fake.db.notification_reads.length, 0);
  // Ids with spaces / colons are fine (vaccine keys).
  const ok = await h.put(RS, { readIds: ['vaccine_due:p1:Leptospirosis Booster:7d:2026-12-22'], lastSeenAt: null }, owner);
  assert.equal(ok.status, 200);
});

test('read-state: concurrent pushes from two devices are both kept (first insert race and update race)', async () => {
  seed();
  h.fake.hooks.selectDelayMs = 4;
  const rs = await Promise.all([
    h.put(RS, { readIds: ['d1:a', 'd1:b'] }, owner),
    h.put(RS, { readIds: ['d2:a'], lastSeenAt: ago(HOUR) }, owner),
  ]);
  for (const r of rs) assert.equal(r.status, 200, JSON.stringify(r.body));
  let ids = (await h.get(RS, owner)).body.state.readIds;
  assert.deepEqual([...ids].sort(), ['d1:a', 'd1:b', 'd2:a']);
  assert.equal(h.fake.db.notification_reads.length, 1);

  const more = await Promise.all([
    h.put(RS, { readIds: ['d1:c'] }, owner),
    h.put(RS, { readIds: ['d2:b'] }, owner),
    h.put(RS, { readIds: ['d3:a'] }, owner),
  ]);
  h.fake.hooks.selectDelayMs = 0;
  for (const r of more) assert.equal(r.status, 200, JSON.stringify(r.body));
  ids = (await h.get(RS, owner)).body.state.readIds;
  assert.deepEqual([...ids].sort(), ['d1:a', 'd1:b', 'd1:c', 'd2:a', 'd2:b', 'd3:a']);
});

test('read-state: a stored row with junk is cleaned on read', async () => {
  seed({ notification_reads: [{ user_id: owner.id, last_seen_at: 'not a date', read_ids: ['ok:1', 5, null, 'ok:1', 'ok:2'], updated_at: ago(MIN) }] });
  const r = await h.get(RS, owner);
  assert.deepEqual(r.body.state.readIds, ['ok:1', 'ok:2']);
  assert.equal(r.body.state.lastSeenAt, null);
  const { mergeState } = readCtrl._internal;
  const m = mergeState(null, { lastSeenMs: NaN, ids: [] });
  assert.equal(m.changed, true, 'no row yet → create');
});
