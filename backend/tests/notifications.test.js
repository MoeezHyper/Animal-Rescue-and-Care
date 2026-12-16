// GET /api/notifications through the real Express app and the fake Supabase
// client (tests/helpers/harness.js). Every source, role scoping, partial
// failure, merge rules and the per-user cache.
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const path = require('path');
const { startHarness } = require('./helpers/harness');
const { clinicToday, clinicDayRange, addDays, clinicToEpoch } = require('../utils/slots');

const MIN = 60 * 1000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const id = () => crypto.randomUUID();
const ago = (ms) => new Date(Date.now() - ms).toISOString();
const ahead = (ms) => new Date(Date.now() + ms).toISOString();

const owner = { id: id(), email: 'owner@x.test', name: 'Olivia', role: 'user' };
const other = { id: id(), email: 'other@x.test', name: 'Omar', role: 'user' };
const stranger = { id: id(), email: 'stranger@x.test', name: 'Sam', role: 'user' };
const ngo = { id: id(), email: 'ngo@x.test', name: 'Hope NGO', role: 'ngo' };
const ngo2 = { id: id(), email: 'ngo2@x.test', name: 'Paws NGO', role: 'ngo' };
const vet = { id: id(), email: 'vet@x.test', name: 'Sara', role: 'vet' };
const admin = { id: id(), email: 'admin@x.test', name: 'Admin', role: 'admin' };
const users = [owner, other, stranger, ngo, ngo2, vet, admin];

let h;
let cache;
let ctrl;
let caps;

test.before(async () => {
  h = await startHarness();
  // Same module instance the app uses (loaded by the harness).
  cache = require(path.join(__dirname, '..', 'utils', 'cache'));
  ctrl = require(path.join(__dirname, '..', 'controllers', 'notificationController'));
  caps = require(path.join(__dirname, '..', 'utils', 'schemaCaps'));
});
test.after(async () => { await h.close(); });

const seed = (tables = {}) => {
  cache.clear();
  ctrl._internal.resetFeedState();
  // Migration 005 applied (no probe queries); tests/notificationExtras covers both states.
  caps.reset({ cancelAudit: true, goalReached: true, readState: true });
  h.fake.reset({ users, ...tables });
};

const feed = async (user, query = '') => {
  const r = await h.get(`/api/notifications${query}`, user);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.success, true);
  return r.body;
};
const ids = (body) => body.items.map((i) => i.id);
const byType = (body, type) => body.items.filter((i) => i.type === type);
// Feed queries only: the auth middleware's profile read (fake tokens are not JWTs, so it is never cached) is left out.
const selectCount = () => h.fake.log.selects.filter((q) => q.cols !== 'id, email, role, name').length;

test('401 without a token', async () => {
  seed();
  const r = await h.get('/api/notifications');
  assert.equal(r.status, 401);
  assert.equal(r.body.success, false);
});

test('400 for a bad or too-old since; limit is clamped', async () => {
  seed();
  for (const since of ['yesterday', ago(61 * DAY), ahead(HOUR)]) {
    const r = await h.get(`/api/notifications?since=${encodeURIComponent(since)}`, owner);
    assert.equal(r.status, 400, since);
    assert.equal(r.body.message, 'since must be an ISO date within the last 60 days');
  }
  const ok = await feed(owner, `?since=${encodeURIComponent(ago(DAY))}`);
  assert.deepEqual(ok.items, []);
  assert.deepEqual(ok.warnings, []);
  assert.ok(Date.parse(ok.window.since) <= Date.now() - DAY + MIN);

  // 120 updates on one report: limit 500 → 100, limit 0 → 1, default 60.
  const report = { id: id(), reporter_id: owner.id, report_number: 'RPT-MANY', status: 'in_progress', created_at: ago(5 * DAY), updated_at: ago(MIN) };
  const updates = Array.from({ length: 120 }, (_, i) => ({ id: id(), report_id: report.id, user_id: ngo.id, status: null, note: `n${i}`, created_at: ago((i + 1) * MIN) }));
  seed({ street_reports: [report], report_updates: updates });
  // report_updates is read with limit(100), so the cap is the feed limit itself here.
  assert.equal((await feed(owner, '?limit=500')).items.length, 100);
  assert.equal((await feed(owner, '?limit=0')).items.length, 1);
  assert.equal((await feed(owner, '?limit=abc')).items.length, 60);
});

test('owner: report updates by others appear (incl. a deleted actor); own notes and "Report submitted" do not', async () => {
  const report = { id: id(), reporter_id: owner.id, report_number: 'RPT-AAAA1111', status: 'resolved', created_at: ago(3 * DAY), updated_at: ago(HOUR) };
  const u = (extra) => ({ id: id(), report_id: report.id, ...extra });
  const submitted = u({ user_id: owner.id, status: 'pending', note: 'Report submitted', created_at: ago(3 * DAY) });
  const accepted = u({ user_id: ngo.id, status: 'in_progress', note: 'Case accepted by Hope NGO', created_at: ago(2 * DAY) });
  const ownNote = u({ user_id: owner.id, status: null, note: 'Thanks!', created_at: ago(DAY) });
  const orphan = u({ user_id: null, status: null, note: 'Vet visit booked', created_at: ago(5 * HOUR) });
  const resolved = u({ user_id: ngo.id, status: 'resolved', note: 'Treated and released', created_at: ago(HOUR) });
  seed({ street_reports: [report], report_updates: [submitted, accepted, ownNote, orphan, resolved] });

  const body = await feed(owner);
  assert.deepEqual(ids(body), [`report_update:${resolved.id}`, `report_update:${orphan.id}`, `report_update:${accepted.id}`]);
  const [res, orph, acc] = body.items;
  assert.equal(res.title, 'Report resolved');
  assert.equal(res.body, 'RPT-AAAA1111 · Treated and released — Hope NGO');
  assert.equal(res.tone, 'mint');
  assert.equal(orph.title, 'New note on your report');
  assert.equal(orph.meta.actorName, undefined);
  assert.equal(acc.title, 'Rescuer assigned');
  assert.deepEqual(acc.target, { tab: 'HomeTab', screen: 'ReportDetail', params: { id: report.id } });
  assert.deepEqual(acc.meta, { reportId: report.id, reportNumber: 'RPT-AAAA1111', status: 'in_progress', actorName: 'Hope NGO', actorRole: 'ngo' });
  for (const it of body.items) assert.equal(it.pushed, false);
});

/** A database with rows for every source, all belonging to `who` (and its counterparts). */
const everything = (who) => {
  const pet = { id: id(), owner_id: who.id, name: 'Rex', species: 'dog' };
  const report = { id: id(), reporter_id: who.id, report_number: 'RPT-OTHER', status: 'in_progress', assigned_to: ngo2.id, created_at: ago(DAY), updated_at: ago(HOUR) };
  const listing = { id: id(), posted_by: who.id, pet_name: 'Kitty', created_at: ago(10 * DAY) };
  const ngoListing = { id: id(), posted_by: ngo2.id, pet_name: 'Buddy', created_at: ago(10 * DAY) };
  const campaign = { id: id(), title: 'Other campaign', goal_amount: 1000, created_by: ngo2.id, created_at: ago(20 * DAY) };
  return {
    pets: [pet],
    vaccinations: [{ id: id(), pet_id: pet.id, vaccine_name: 'Giardia', administered_date: addDays(clinicToday(), -300), next_due_date: addDays(clinicToday(), 2) }],
    street_reports: [report],
    report_updates: [{ id: id(), report_id: report.id, user_id: ngo2.id, status: 'in_progress', note: 'On it', created_at: ago(HOUR) }],
    appointments: [
      { id: id(), pet_id: pet.id, owner_id: who.id, vet_id: vet.id, appointment_date: ahead(2 * HOUR), status: 'confirmed', created_at: ago(2 * DAY), updated_at: ago(DAY) },
      { id: id(), pet_id: pet.id, owner_id: who.id, vet_id: vet.id, appointment_date: ago(DAY), status: 'completed', created_at: ago(5 * DAY), updated_at: ago(DAY) },
    ],
    adoption_listings: [listing, ngoListing],
    adoption_requests: [
      { id: id(), listing_id: listing.id, requester_id: ngo2.id, status: 'withdrawn', created_at: ago(2 * DAY), updated_at: ago(DAY) },
      { id: id(), listing_id: ngoListing.id, requester_id: who.id, status: 'rejected', decision_note: 'Sorry', created_at: ago(3 * DAY), updated_at: ago(DAY) },
    ],
    fundraising_campaigns: [campaign],
    donations: [
      { id: id(), donor_id: who.id, campaign_id: campaign.id, amount: 100, status: 'completed', receipt_number: 'DON-X', created_at: ago(DAY), completed_at: ago(DAY) },
      { id: id(), donor_id: who.id, campaign_id: null, amount: 5, status: 'failed', failure_reason: 'Declined', created_at: ago(DAY) },
    ],
    fund_utilizations: [{ id: id(), campaign_id: campaign.id, amount: 50, description: 'Food', created_by: ngo2.id, created_at: ago(HOUR) }],
  };
};

test('isolation: another user never sees the rows of others, across all sources', async () => {
  seed(everything(other));
  const mine = await feed(other);
  const types = new Set(mine.items.map((i) => i.type));
  for (const t of ['report_update', 'appointment_status', 'appointment_reminder', 'vaccine_due', 'adoption_decision', 'adoption_application', 'adoption_withdrawn', 'donation_receipt', 'donation_failed', 'campaign_update']) {
    assert.ok(types.has(t), `other should see ${t}: ${[...types]}`);
  }
  cache.clear();
  const theirs = await feed(stranger);
  assert.deepEqual(theirs.items, []);
  assert.deepEqual(theirs.warnings, []);
});

test('appointment status: confirmed id carries the date; rescheduled + confirmed again → new id', async () => {
  const pet = { id: id(), owner_id: owner.id, name: 'Bruno' };
  const appt = { id: id(), pet_id: pet.id, owner_id: owner.id, vet_id: vet.id, appointment_date: ahead(3 * DAY), status: 'confirmed', created_at: ago(2 * DAY), updated_at: ago(HOUR) };
  const cancelled = { id: id(), pet_id: pet.id, owner_id: owner.id, vet_id: vet.id, appointment_date: ahead(4 * DAY), status: 'cancelled', created_at: ago(2 * DAY), updated_at: ago(2 * HOUR) };
  const pending = { id: id(), pet_id: pet.id, owner_id: owner.id, vet_id: vet.id, appointment_date: ahead(5 * DAY), status: 'pending', created_at: ago(2 * DAY), updated_at: ago(2 * HOUR) };
  seed({ pets: [pet], appointments: [appt, cancelled, pending] });
  const first = byType(await feed(owner), 'appointment_status');
  assert.deepEqual(first.map((i) => i.id), [
    `appointment_status:${appt.id}:confirmed:${Date.parse(appt.appointment_date)}`,
    `appointment_status:${cancelled.id}:cancelled`,
  ]);
  assert.match(first[0].body, /^Dr\. Sara confirmed Bruno's visit on \w{3} \d{1,2} \w{3}, \d{1,2}:\d{2} [AP]M$/);
  assert.equal(first[1].body.endsWith('was cancelled.'), true);
  assert.deepEqual(first[0].target, { tab: 'HomeTab', screen: 'AppointmentDetail', params: { appointmentId: appt.id } });

  const row = h.fake.db.appointments.find((a) => a.id === appt.id);
  row.appointment_date = ahead(6 * DAY);
  row.updated_at = ago(MIN);
  cache.clear();
  const again = byType(await feed(owner), 'appointment_status');
  assert.equal(again[0].id, `appointment_status:${appt.id}:confirmed:${Date.parse(row.appointment_date)}`);
  assert.notEqual(again[0].id, first[0].id);
});

test('reminders: 24 h once due, 1 h only in the last hour, none for cancelled; pushed only for role user', async () => {
  const mk = (who, start, status = 'confirmed') => ({ id: id(), pet_id: null, owner_id: who.id, vet_id: vet.id, appointment_date: start, status, created_at: ago(3 * DAY), updated_at: ago(3 * DAY) });
  const in20h = mk(owner, ahead(20 * HOUR));
  const in30m = mk(owner, ahead(30 * MIN), 'pending');
  const in30h = mk(owner, ahead(30 * HOUR));
  const cancelled = mk(owner, ahead(2 * HOUR), 'cancelled');
  const ngoBooking = mk(ngo, ahead(5 * HOUR));
  seed({ appointments: [in20h, in30m, in30h, cancelled, ngoBooking] });

  const r = byType(await feed(owner), 'appointment_reminder');
  const got = r.map((i) => i.id).sort();
  assert.deepEqual(got, [
    `appointment_reminder:${in20h.id}:24h:${Date.parse(in20h.appointment_date)}`,
    `appointment_reminder:${in30m.id}:1h:${Date.parse(in30m.appointment_date)}`,
    `appointment_reminder:${in30m.id}:24h:${Date.parse(in30m.appointment_date)}`,
  ].sort());
  for (const it of r) {
    assert.equal(it.pushed, true);
    assert.ok(Date.parse(it.at) <= Date.now());
  }
  const oneHour = r.find((i) => i.id.includes(':1h:'));
  assert.equal(oneHour.title, 'Vet appointment in 1 hour');
  assert.equal(oneHour.at, new Date(Date.parse(in30m.appointment_date) - HOUR).toISOString());

  const n = byType(await feed(ngo), 'appointment_reminder');
  assert.equal(n.length, 1);
  assert.equal(n[0].pushed, false);
});

test('vaccines: overdue / due / 7d ids and PKT-midnight `at` are stable across calls; not_started excluded', async () => {
  const today = clinicToday();
  const pet = { id: id(), owner_id: owner.id, name: 'Bruno', species: 'dog', created_at: ago(400 * DAY) };
  const rec = (name, due) => ({ id: id(), pet_id: pet.id, vaccine_name: name, administered_date: addDays(today, -300), next_due_date: due });
  seed({
    pets: [pet],
    vaccinations: [rec('Giardia', addDays(today, 3)), rec('Coronavirus', addDays(today, -2)), rec('Leptospirosis Booster X', today), rec('Lyme', addDays(today, 20))],
  });
  const a = byType(await feed(owner), 'vaccine_due');
  cache.clear();
  const b = byType(await feed(owner), 'vaccine_due');
  assert.deepEqual(a, b);
  const stages = a.map((i) => i.id.split(':').slice(-2)[0]).sort();
  assert.deepEqual(stages, ['7d', 'due', 'overdue']);
  for (const it of a) {
    assert.equal((Date.parse(it.at) + 5 * HOUR) % DAY, 0, `${it.id} at ${it.at} is not a PKT midnight`);
    assert.equal(it.pushed, true);
    assert.match(it.id, new RegExp(`^vaccine_due:${pet.id}:[^:]+(:[^:]+)?:(7d|due|overdue):\\d{4}-\\d{2}-\\d{2}$`));
    assert.deepEqual(it.target, { tab: 'HomeTab', screen: 'Vaccination', params: { petId: pet.id } });
  }
  const soon = a.find((i) => i.id.includes(':7d:'));
  assert.equal(soon.title, 'Vaccine due in 3 days');
  assert.equal(soon.at, new Date(clinicToEpoch(addDays(today, -4), 0)).toISOString());

  // A pet of known age with no records: core vaccines are `not_started` (no date) → no items.
  seed({ pets: [{ id: id(), owner_id: owner.id, name: 'Pup', species: 'dog', age_years: 2, created_at: ago(10 * DAY) }] });
  assert.deepEqual(byType(await feed(owner), 'vaccine_due'), []);
});

test('adoption: decision for the applicant; new + withdrawn applications for the poster; nothing for a third user', async () => {
  const listing = { id: id(), posted_by: ngo.id, pet_name: 'Milo', created_at: ago(10 * DAY) };
  const mine = { id: id(), listing_id: listing.id, requester_id: owner.id, status: 'rejected', decision_note: 'We chose a family with a yard.', created_at: ago(3 * DAY), updated_at: ago(HOUR) };
  const theirs = { id: id(), listing_id: listing.id, requester_id: other.id, status: 'withdrawn', created_at: ago(2 * DAY), updated_at: ago(DAY) };
  const pendingOld = { id: id(), listing_id: listing.id, requester_id: stranger.id, status: 'pending', created_at: ago(40 * DAY), updated_at: ago(40 * DAY) };
  seed({ adoption_listings: [listing], adoption_requests: [mine, theirs, pendingOld] });

  const o = await feed(owner);
  assert.deepEqual(ids(o), [`adoption_decision:${mine.id}:rejected`]);
  assert.equal(o.items[0].title, 'Application not accepted');
  assert.equal(o.items[0].body, 'We chose a family with a yard.');
  assert.deepEqual(o.items[0].target, { tab: 'HomeTab', screen: 'AdoptionDetail', params: { id: listing.id } });

  const n = await feed(ngo);
  const apps = [...byType(n, 'adoption_application'), ...byType(n, 'adoption_withdrawn')];
  assert.deepEqual(apps.map((i) => i.id).sort(), [
    `adoption_application:${mine.id}`, `adoption_application:${theirs.id}`, `adoption_withdrawn:${theirs.id}`,
  ].sort());
  const w = apps.find((i) => i.type === 'adoption_withdrawn');
  assert.equal(w.body, 'Omar withdrew their application for Milo.');
  assert.deepEqual(w.target.params, { listingId: listing.id, petName: 'Milo' });
  assert.equal(byType(n, 'adoption_decision').length, 0);

  assert.deepEqual((await feed(stranger)).items, []);
});

test('donations: receipt (pushed), failed, campaign updates by others; own utilization hidden', async () => {
  const campaign = { id: id(), title: 'Winter food', goal_amount: 10000, created_by: ngo.id, created_at: ago(20 * DAY) };
  const ok = { id: id(), donor_id: owner.id, campaign_id: campaign.id, amount: 1000, status: 'completed', receipt_number: 'DON-2026-ABC123', is_anonymous: false, created_at: ago(2 * DAY), completed_at: ago(2 * DAY - MIN) };
  const bad = { id: id(), donor_id: owner.id, campaign_id: null, amount: 250, status: 'failed', failure_reason: 'Card declined.', created_at: ago(DAY) };
  const ngoOwn = { id: id(), donor_id: ngo.id, campaign_id: campaign.id, amount: 10, status: 'completed', created_at: ago(DAY), completed_at: ago(DAY) };
  const spend = { id: id(), campaign_id: campaign.id, amount: 400, description: 'Bought 20 kg of food', created_by: ngo.id, created_at: ago(HOUR) };
  seed({ fundraising_campaigns: [campaign], donations: [ok, bad, ngoOwn], fund_utilizations: [spend] });

  const o = await feed(owner);
  const receipt = byType(o, 'donation_receipt')[0];
  assert.equal(receipt.id, `donation_receipt:${ok.id}`);
  assert.equal(receipt.pushed, true);
  assert.equal(receipt.body, 'Rs 1,000 to Winter food · Receipt DON-2026-ABC123');
  assert.equal(receipt.at, ok.completed_at);
  assert.deepEqual(receipt.target, { tab: 'HomeTab', screen: 'DonationReceipt', params: { donationId: ok.id } });
  const failed = byType(o, 'donation_failed')[0];
  assert.equal(failed.id, `donation_failed:${bad.id}`);
  assert.equal(failed.body, 'Rs 250 to General fund. Card declined.');
  assert.equal(failed.pushed, false);
  const upd = byType(o, 'campaign_update');
  assert.deepEqual(upd.map((i) => i.id), [`campaign_update:${spend.id}`]);
  assert.equal(upd[0].title, 'Update from Winter food');
  assert.equal(upd[0].body, 'Rs 400 spent: Bought 20 kg of food');

  // The NGO donated to its own campaign and posted the utilization itself.
  const n = await feed(ngo);
  assert.equal(byType(n, 'campaign_update').length, 0);
  assert.deepEqual(byType(n, 'campaign_donation').map((i) => i.id), [`campaign_donation:${ok.id}`]);
});

test('vet: new booking, cancellation, moved booking, today summary with the count (completed visits keep counting)', async () => {
  const pet = { id: id(), owner_id: owner.id, name: 'Bruno' };
  const { start } = clinicDayRange(clinicToday());
  const at = (ms) => new Date(ms).toISOString();
  const booked = { id: id(), pet_id: pet.id, owner_id: owner.id, vet_id: vet.id, appointment_date: ahead(3 * DAY), status: 'pending', created_at: ago(HOUR), updated_at: ago(HOUR) };
  const cancelled = { id: id(), pet_id: pet.id, owner_id: owner.id, vet_id: vet.id, appointment_date: ahead(2 * DAY), status: 'cancelled', created_at: ago(40 * DAY), updated_at: ago(2 * HOUR) };
  const moved = { id: id(), pet_id: pet.id, owner_id: owner.id, vet_id: vet.id, appointment_date: ahead(4 * DAY), status: 'pending', created_at: ago(40 * DAY), updated_at: ago(3 * HOUR) };
  const today1 = { id: id(), pet_id: pet.id, owner_id: owner.id, vet_id: vet.id, appointment_date: at(start + 9 * HOUR), status: 'confirmed', created_at: ago(40 * DAY), updated_at: ago(40 * DAY) };
  const today2 = { id: id(), pet_id: pet.id, owner_id: other.id, vet_id: vet.id, appointment_date: at(start + 23 * HOUR), status: 'pending', created_at: ago(40 * DAY), updated_at: ago(40 * DAY) };
  const todayDone = { id: id(), pet_id: pet.id, owner_id: other.id, vet_id: vet.id, appointment_date: at(start + 8 * HOUR), status: 'completed', created_at: ago(40 * DAY), updated_at: ago(40 * DAY) };
  const todayCancelled = { id: id(), pet_id: pet.id, owner_id: other.id, vet_id: vet.id, appointment_date: at(start + 10 * HOUR), status: 'cancelled', created_at: ago(40 * DAY), updated_at: ago(40 * DAY) };
  const otherVet = { id: id(), pet_id: pet.id, owner_id: owner.id, vet_id: id(), appointment_date: ahead(DAY), status: 'pending', created_at: ago(HOUR), updated_at: ago(HOUR) };
  seed({ pets: [pet], appointments: [booked, cancelled, moved, today1, today2, todayDone, todayCancelled, otherVet] });

  const v = await feed(vet);
  assert.deepEqual(byType(v, 'appointment_booked').map((i) => i.id), [`appointment_booked:${booked.id}`]);
  assert.match(byType(v, 'appointment_booked')[0].body, /^Bruno \(Olivia\) · /);
  assert.deepEqual(byType(v, 'appointment_status').map((i) => i.id), [`appointment_status:${cancelled.id}:cancelled`]);
  assert.deepEqual(byType(v, 'appointment_moved').map((i) => i.id), [`appointment_moved:${moved.id}:${Date.parse(moved.appointment_date)}`]);
  const today = byType(v, 'vet_today');
  assert.deepEqual(today.map((i) => i.id), [`vet_today:${clinicToday()}:3`]);
  assert.equal(today[0].body, 'You have 3 appointments today.');
  assert.equal(today[0].at, new Date(Math.min(start, Date.now())).toISOString());
  assert.deepEqual(today[0].target, { tab: 'HomeTab', screen: 'Appointments', params: {} });
  for (const it of v.items) assert.equal(it.pushed, false);
});

test('ngo: new reports (own excluded, suffixes), assigned-case updates, anonymous donors masked', async () => {
  const r = (extra) => ({ id: id(), report_number: `RPT-${Math.random().toString(16).slice(2, 10).toUpperCase()}`, species: 'Dog', urgency: 'medium', status: 'pending', address: 'Main Blvd, Lahore', created_at: ago(HOUR), updated_at: ago(HOUR), ...extra });
  const own = r({ reporter_id: ngo.id });
  const taken = r({ reporter_id: owner.id, assigned_to: ngo2.id, status: 'in_progress' });
  const mineAssigned = r({ reporter_id: other.id, assigned_to: ngo.id, status: 'in_progress', urgency: 'high', created_at: ago(40 * DAY), updated_at: ago(HOUR) });
  const urgent = r({ reporter_id: owner.id, urgency: 'critical' });
  const note = { id: id(), report_id: mineAssigned.id, user_id: admin.id, status: null, note: 'Ambulance on the way', created_at: ago(30 * MIN) };
  // The row logged when the report was filed is not an update for the assignee.
  const submitted = { id: id(), report_id: mineAssigned.id, user_id: other.id, status: 'pending', note: 'Report submitted', created_at: ago(HOUR) };
  const ngoOwnNote = { id: id(), report_id: mineAssigned.id, user_id: ngo.id, status: null, note: 'Arrived', created_at: ago(20 * MIN) };
  const campaign = { id: id(), title: 'Shelter roof', goal_amount: 5000, created_by: ngo.id, created_at: ago(10 * DAY) };
  const anon = { id: id(), donor_id: owner.id, campaign_id: campaign.id, amount: 700, status: 'completed', is_anonymous: true, created_at: ago(HOUR), completed_at: ago(HOUR) };
  const named = { id: id(), donor_id: other.id, campaign_id: campaign.id, amount: 300, status: 'completed', is_anonymous: false, created_at: ago(2 * HOUR), completed_at: ago(2 * HOUR) };
  seed({ street_reports: [own, taken, mineAssigned, urgent], report_updates: [note, ngoOwnNote, submitted], fundraising_campaigns: [campaign], donations: [anon, named] });

  const n = await feed(ngo);
  const fresh = byType(n, 'report_new');
  assert.deepEqual(fresh.map((i) => i.id).sort(), [`report_new:${taken.id}`, `report_new:${urgent.id}`].sort());
  assert.ok(fresh.find((i) => i.id === `report_new:${taken.id}`).body.endsWith(' · Taken by another rescuer'));
  const u = fresh.find((i) => i.id === `report_new:${urgent.id}`);
  assert.equal(u.title, 'Urgent street report');
  assert.equal(u.tone, 'rose');
  assert.equal(u.body, `${urgent.report_number} · Dog · Main Blvd, Lahore`);

  const upd = byType(n, 'report_update');
  assert.deepEqual(upd.map((i) => i.id), [`report_update:${note.id}`]);
  assert.equal(upd[0].title, "New note on a case you're handling");
  assert.equal(upd[0].body, `${mineAssigned.report_number} · Ambulance on the way — Admin`);

  const gifts = byType(n, 'campaign_donation');
  assert.deepEqual(gifts.map((i) => i.body), ['Anonymous gave Rs 700 to Shelter roof', 'Omar gave Rs 300 to Shelter roof']);
  assert.equal(gifts[0].meta.actorName, undefined);
  assert.ok(!JSON.stringify(gifts[0]).includes(owner.name));
  assert.ok(!JSON.stringify(gifts[0]).includes(owner.id));
  assert.deepEqual(gifts[0].target, { tab: 'HomeTab', screen: 'CampaignDetail', params: { campaignId: campaign.id } });

  // A plain user and a vet never get report_new or campaign_donation.
  for (const who of [stranger, vet]) {
    const b = await feed(who);
    assert.equal(byType(b, 'report_new').length, 0);
    assert.equal(byType(b, 'campaign_donation').length, 0);
  }
});

test('admin: new campaigns (own excluded), donations digest per PKT day, report_new suffix', async () => {
  const theirs = { id: id(), title: 'Rescue van', goal_amount: 250000, created_by: ngo.id, created_at: ago(DAY) };
  const own = { id: id(), title: 'Admin fund', goal_amount: 100, created_by: admin.id, created_at: ago(DAY) };
  const { start } = clinicDayRange(clinicToday());
  const at = (ms) => new Date(ms).toISOString();
  const todayMs = Math.floor((start + Date.now()) / 2); // always earlier today (clinic day)
  const d = (when, amount, status = 'completed') => ({ id: id(), donor_id: owner.id, campaign_id: null, amount, status, created_at: when, completed_at: status === 'completed' ? when : null });
  const report = { id: id(), reporter_id: owner.id, report_number: 'RPT-ADMIN', species: 'Cat', urgency: 'low', status: 'in_progress', assigned_to: ngo.id, address: null, created_at: ago(HOUR), updated_at: ago(HOUR) };
  seed({
    fundraising_campaigns: [theirs, own],
    donations: [d(at(todayMs), 100), d(at(todayMs), 200), d(at(start - HOUR), 50), d(at(start - 2 * HOUR), 5, 'failed'), d(at(start - 10 * DAY), 9)],
    street_reports: [report],
  });

  const a = await feed(admin);
  const camps = byType(a, 'campaign_new');
  assert.deepEqual(camps.map((i) => i.id), [`campaign_new:${theirs.id}`]);
  assert.equal(camps[0].body, 'Rescue van by Hope NGO · goal Rs 250,000');
  const digest = byType(a, 'donations_digest');
  const yesterday = addDays(clinicToday(), -1);
  assert.deepEqual(digest.map((i) => i.id).sort(), [`donations_digest:${clinicToday()}:2`, `donations_digest:${yesterday}:1`].sort());
  const t = digest.find((i) => i.meta.date === clinicToday());
  assert.equal(t.title, 'Donations today');
  assert.equal(t.body, '2 donations · Rs 300 total');
  assert.deepEqual(t.target, { tab: 'HomeTab', screen: 'DonationManage', params: {} });
  const rn = byType(a, 'report_new');
  assert.equal(rn[0].body, 'RPT-ADMIN · Cat · Assigned');
});

test('partial failure: one table errors → 200 with warnings, rest present, not cached; all fail → 500', async () => {
  const s = everything(owner);
  seed(s);
  h.fake.hooks.selectError = { table: 'donations', error: { message: 'boom', code: 'XX000' }, persist: true };
  const errors = [];
  const origError = console.error;
  console.error = (...args) => errors.push(args.join(' '));
  try {
    const b = await feed(owner);
    // campaign_goals reads the same "campaigns I donated to" list, so it fails with donations.
    assert.deepEqual(b.warnings.map((w) => w.source).sort(), ['campaign_goals', 'campaign_updates', 'donations']);
    for (const w of b.warnings) assert.equal(w.message, 'unavailable');
    assert.equal(byType(b, 'donation_receipt').length, 0);
    assert.ok(byType(b, 'report_update').length > 0);
    assert.ok(byType(b, 'appointment_status').length > 0);
    assert.ok(errors.some((e) => e.startsWith('notifications:donations:')));

    // Not cached: the next call queries again and now succeeds.
    h.fake.hooks.selectError = null;
    const before = selectCount();
    const again = await feed(owner);
    assert.ok(selectCount() > before);
    assert.deepEqual(again.warnings, []);
    assert.equal(byType(again, 'donation_receipt').length, 1);

    // A failed name lookup only degrades the wording.
    cache.clear();
    // (campaign_goals reads that table too, and reports its own warning.)
    h.fake.hooks.selectError = { table: 'fundraising_campaigns', error: { message: 'boom' }, persist: true };
    const deg = await feed(owner);
    h.fake.hooks.selectError = null;
    assert.deepEqual(
      [...deg.warnings].sort((x, y) => x.source.localeCompare(y.source)),
      [{ source: 'campaign_goals', message: 'unavailable' }, { source: 'campaigns', message: 'unavailable' }],
    );
    assert.equal(byType(deg, 'donation_receipt')[0].body, 'Rs 100 to a campaign · Receipt DON-X');

    // Every source fails → generic 500.
    cache.clear();
    h.fake.hooks.selectError = {
      table: ['street_reports', 'appointments', 'pets', 'adoption_requests', 'adoption_listings', 'donations'],
      error: { message: 'db down' },
      persist: true,
    };
    const r = await h.get('/api/notifications', owner);
    assert.equal(r.status, 500);
    assert.deepEqual(r.body, { success: false, message: 'Something went wrong. Please try again.' });
    assert.ok(!JSON.stringify(r.body).includes('db down'));
  } finally {
    console.error = origError;
    h.fake.hooks.selectError = null;
  }
});

test('merge: sorted, deduped (NGO is reporter and assignee → one item), limited, at ≤ server_time', async () => {
  const report = { id: id(), reporter_id: ngo.id, assigned_to: ngo.id, report_number: 'RPT-SELF', status: 'in_progress', created_at: ago(DAY), updated_at: ago(MIN) };
  const up = { id: id(), report_id: report.id, user_id: admin.id, status: null, note: 'Checked', created_at: ago(10 * MIN) };
  // A row stamped in the future (clock skew) is clamped to server_time.
  const skew = { id: id(), report_id: report.id, user_id: admin.id, status: null, note: 'Skewed', created_at: ahead(HOUR) };
  const s = everything(ngo);
  seed({ ...s, street_reports: [...s.street_reports, report], report_updates: [...s.report_updates, up, skew] });

  const b = await feed(ngo);
  assert.equal(ids(b).filter((x) => x === `report_update:${up.id}`).length, 1);
  assert.equal(new Set(ids(b)).size, b.items.length);
  const serverTime = Date.parse(b.server_time);
  for (let i = 0; i < b.items.length; i += 1) {
    const it = b.items[i];
    assert.ok(Date.parse(it.at) <= serverTime, `${it.id} ${it.at} > ${b.server_time}`);
    if (i > 0) {
      const prev = b.items[i - 1];
      const d = Date.parse(prev.at) - Date.parse(it.at);
      assert.ok(d > 0 || (d === 0 && prev.id < it.id), `order ${prev.id} / ${it.id}`);
    }
    for (const k of ['id', 'type', 'title', 'body', 'at', 'icon', 'tone', 'pushed', 'target', 'meta']) assert.ok(k in it, `${it.id} lacks ${k}`);
  }
  assert.equal(b.items.find((i) => i.id === `report_update:${skew.id}`).at, b.server_time);
  // Own-report wording wins over "a case you're handling".
  assert.equal(b.items.find((i) => i.id === `report_update:${up.id}`).title, 'New note on your report');

  cache.clear();
  const cut = await feed(ngo, '?limit=3');
  assert.deepEqual(ids(cut), ids(b).slice(0, 3));
});

test('cache: a second call within the TTL does not query; fresh=1 does; keys are per user and role', async () => {
  seed(everything(owner));
  const first = await feed(owner);
  const n1 = selectCount();
  const second = await feed(owner);
  assert.equal(selectCount(), n1, 'cached call must not query');
  assert.deepEqual(second.items, first.items);
  assert.ok(Date.parse(second.server_time) >= Date.parse(first.server_time));

  await feed(owner, '?fresh=1');
  const n2 = selectCount();
  assert.ok(n2 > n1, 'fresh=1 must query');

  // Another user (and the same id under another role) gets its own entry.
  await feed(stranger);
  const n3 = selectCount();
  assert.ok(n3 > n2);
  const asNgo = { ...owner, role: 'ngo' };
  h.fake.db.users.find((u) => u.id === owner.id).role = 'ngo';
  const ngoView = await feed(asNgo);
  assert.ok(selectCount() > n3, 'a different role must not reuse the user entry');
  assert.ok(ngoView.items.every((i) => i.type !== 'appointment_reminder' || i.pushed === false));
  h.fake.db.users.find((u) => u.id === owner.id).role = 'user';

  // A different limit is a different key.
  const n4 = selectCount();
  await feed(owner, '?limit=5');
  assert.ok(selectCount() > n4);
});

test('fresh=1 throttle: once per user per 5 s; a repeat is served from the cache; other users are not affected', async () => {
  assert.equal(ctrl._internal.FRESH_MIN_INTERVAL_MS, 5000);
  seed(everything(owner));
  const n0 = selectCount();
  const first = await feed(owner, '?fresh=1');
  const n1 = selectCount();
  assert.ok(n1 > n0, 'the first fresh=1 queries');

  // The user's own write right after: a second fresh=1 inside the window does not rebuild.
  const lateId = id();
  h.fake.db.report_updates.push({
    id: lateId, report_id: h.fake.db.street_reports[0].id, user_id: ngo.id, status: 'rescued', note: 'Late', created_at: ago(1000),
  });
  const again = await feed(owner, '?fresh=1');
  assert.equal(selectCount(), n1, 'throttled fresh=1 must not query');
  assert.deepEqual(again.items, first.items, 'served the cached result');

  // Another user is throttled separately.
  await feed(stranger, '?fresh=1');
  const n2 = selectCount();
  assert.ok(n2 > n1);

  // Window over (state reset stands in for 5 s passing): fresh=1 rebuilds and sees the write.
  ctrl._internal.resetFeedState();
  const later = await feed(owner, '?fresh=1');
  assert.ok(selectCount() > n2);
  const hasLate = (b) => b.items.some((i) => i.id.includes(lateId));
  assert.equal(hasLate(again), false);
  assert.equal(hasLate(later), true, 'the new update shows up');

  // A throttled fresh=1 with nothing cached (partial result) still builds.
  cache.clear();
  ctrl._internal.resetFeedState();
  h.fake.hooks.selectError = { table: 'donations', error: { message: 'boom' }, persist: true };
  await feed(owner, '?fresh=1');
  const n3 = selectCount();
  const partial = await feed(owner, '?fresh=1');
  assert.ok(selectCount() > n3, 'no cached result to serve → builds');
  assert.ok(partial.warnings.length > 0);
  h.fake.hooks.selectError = null;
});

test('coalescing: identical concurrent calls share one build; a fresh call does not join an older build', async () => {
  seed(everything(owner));
  // Queries of one build.
  await feed(owner);
  const perBuild = selectCount();
  assert.ok(perBuild > 0);

  cache.clear();
  ctrl._internal.resetFeedState();
  h.fake.log.selects.length = 0;
  h.fake.hooks.selectDelayMs = 20;
  const three = await Promise.all([feed(owner), feed(owner), feed(owner)]);
  assert.equal(selectCount(), perBuild, 'three concurrent calls → one build');
  three.slice(1).forEach((b) => assert.deepEqual(b.items, three[0].items));

  // Two concurrent fresh=1 (double pull): the second is throttled and joins the first.
  cache.clear();
  ctrl._internal.resetFeedState();
  h.fake.log.selects.length = 0;
  await Promise.all([feed(owner, '?fresh=1'), feed(owner, '?fresh=1')]);
  assert.equal(selectCount(), perBuild, 'double fresh=1 → one build');

  // Cached result + a fresh build running: a throttled fresh=1 joins the build (newer data).
  ctrl._internal.resetFeedState();
  await feed(owner); // cached
  const lateId = id();
  h.fake.db.report_updates.push({
    id: lateId, report_id: h.fake.db.street_reports[0].id, user_id: ngo.id, status: 'rescued', note: 'Late', created_at: ago(1000),
  });
  h.fake.log.selects.length = 0;
  const pair = await Promise.all([feed(owner, '?fresh=1'), feed(owner, '?fresh=1')]);
  const pairCount = selectCount();
  pair.forEach((b) => assert.ok(b.items.some((i) => i.id === `report_update:${lateId}`), 'both see the new update'));
  ctrl._internal.resetFeedState();
  h.fake.log.selects.length = 0;
  await feed(owner, '?fresh=1');
  assert.equal(pairCount, selectCount(), 'one build');

  // A poll is building when the user's fresh=1 arrives: the fresh call runs its own build.
  // (The vaccination source's own 3-minute cache stays warm: only feed entries are dropped.)
  const perBuild2 = selectCount();
  cache.invalidatePattern('notif:');
  ctrl._internal.resetFeedState();
  h.fake.log.selects.length = 0;
  await Promise.all([feed(owner), feed(owner, '?fresh=1')]);
  assert.equal(selectCount(), 2 * perBuild2, 'fresh=1 must not reuse a build that may predate the write');
  // ...and its result is what gets cached.
  const n = selectCount();
  await feed(owner);
  assert.equal(selectCount(), n, 'cached');
  h.fake.hooks.selectDelayMs = 0;
});
