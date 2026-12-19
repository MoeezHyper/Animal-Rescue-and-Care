// Pure helpers of the notifications feed (utils/notificationFeed.js):
// window parsing, clinic-time formatting, row → item mappers and the merge.
const test = require('node:test');
const assert = require('node:assert/strict');
const F = require('../utils/notificationFeed');
const { clinicToEpoch, addDays, clinicToday } = require('../utils/slots');

const MIN = 60 * 1000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
// Wed 16 Dec 2026, 12:00 PKT (07:00Z).
const NOW = Date.parse('2026-12-16T07:00:00.000Z');
const ctx = (over = {}) => ({ me: 'me', role: 'user', now: NOW, since: NOW - 30 * DAY, ...over });
const names = (over = {}) => {
  const n = F.emptyNames();
  for (const [k, entries] of Object.entries(over)) for (const [id, v] of entries) n[k].set(id, v);
  return n;
};
const isPktMidnight = (iso) => (Date.parse(iso) + 5 * HOUR) % DAY === 0;

test('parseWindow: defaults, minute precision, 60-day bound, limit clamp', () => {
  const d = F.parseWindow({}, NOW);
  assert.equal(d.since, NOW - 30 * DAY);
  assert.equal(d.sinceKey, 'default');
  assert.equal(d.limit, 60);

  const w = F.parseWindow({ since: '2026-12-10T05:30:45.123Z', limit: '20' }, NOW);
  assert.equal(new Date(w.since).toISOString(), '2026-12-10T05:30:00.000Z');
  assert.equal(w.sinceKey, '2026-12-10T05:30');
  assert.equal(w.limit, 20);

  assert.equal(F.parseWindow({ limit: '500' }, NOW).limit, 100);
  assert.equal(F.parseWindow({ limit: '0' }, NOW).limit, 1);
  assert.equal(F.parseWindow({ limit: 'abc' }, NOW).limit, 60);

  for (const since of ['nope', '2026-13-45T00:00:00Z', new Date(NOW - 61 * DAY).toISOString(), new Date(NOW + HOUR).toISOString(), '1765862400000']) {
    assert.throws(() => F.parseWindow({ since }, NOW), (e) => e.status === 400 && e.message === F.SINCE_MESSAGE, since);
  }
  assert.throws(() => F.parseWindow({ since: ['a', 'b'] }, NOW), (e) => e.status === 400);
  // Offsets are accepted.
  assert.equal(F.parseWindow({ since: '2026-12-10T10:30:00+05:00' }, NOW).sinceKey, '2026-12-10T05:30');
  // No zone → clinic time, whatever the server TZ.
  assert.equal(F.parseWindow({ since: '2026-12-10T10:30:00' }, NOW).sinceKey, '2026-12-10T05:30');
  assert.equal(F.parseWindow({ since: '2026-12-10 10:30' }, NOW).sinceKey, '2026-12-10T05:30');
});

test('clinic-time formatting does not depend on the server TZ', () => {
  assert.equal(F.formatWhen('2026-12-22T10:30:00.000Z', NOW), 'Tue 22 Dec, 3:30 PM');
  assert.equal(F.formatWhen('2026-12-21T19:05:00.000Z', NOW), 'Tue 22 Dec, 12:05 AM');
  assert.equal(F.formatWhen('2027-01-02T07:00:00.000Z', NOW), 'Sat 2 Jan 2027, 12:00 PM');
  assert.equal(F.formatDay('2026-12-25', NOW), 'Fri 25 Dec');
  assert.equal(F.pktDate(Date.parse('2026-12-16T19:00:00Z')), '2026-12-17');
  assert.equal(F.formatRs(1000), 'Rs 1,000');
  assert.equal(F.formatRs(1234.5), 'Rs 1,234.5');
  assert.equal(F.cut('a'.repeat(200)).length, 140);
});

test('targetFor: role table; staff-only screens are null for user and vet', () => {
  assert.deepEqual(F.targetFor('ReportDetail', { id: 'r' }, 'user'), { tab: 'HomeTab', screen: 'ReportDetail', params: { id: 'r' } });
  for (const role of ['user', 'vet']) {
    assert.equal(F.targetFor('DonationManage', {}, role), null);
    assert.equal(F.targetFor('RescueCoordination', {}, role), null);
  }
  for (const role of ['ngo', 'admin']) assert.ok(F.targetFor('DonationManage', {}, role));
  assert.equal(F.targetFor('Nope', {}, 'admin'), null);
});

test('mapReportUpdate: titles by status / note; actor suffix; handling wording', () => {
  const report = { id: 'r1', report_number: 'RPT-1' };
  const n = names({ users: [['ngo', { name: 'Hope NGO', role: 'ngo' }]] });
  const base = { id: 'u', report_id: 'r1', user_id: 'ngo', created_at: '2026-12-16T06:00:00Z' };
  const accepted = F.mapReportUpdate({ ...base, status: 'in_progress', note: 'Case accepted by Hope NGO' }, report, n, ctx());
  assert.equal(accepted.title, 'Rescuer assigned');
  assert.equal(accepted.body, 'RPT-1 · Case accepted by Hope NGO');
  assert.equal(accepted.id, 'report_update:u');
  assert.deepEqual(accepted.target, { tab: 'HomeTab', screen: 'ReportDetail', params: { id: 'r1' } });
  assert.equal(accepted.meta.actorRole, 'ngo');
  assert.equal(F.mapReportUpdate({ ...base, status: 'in_progress', note: 'On the way' }, report, n, ctx()).title, 'Rescue in progress');
  const resolved = F.mapReportUpdate({ ...base, status: 'resolved', note: 'Treated' }, report, n, ctx());
  assert.equal(resolved.title, 'Report resolved');
  assert.equal(resolved.tone, 'mint');
  assert.equal(resolved.body, 'RPT-1 · Treated · Hope NGO');
  assert.equal(F.mapReportUpdate({ ...base, status: 'closed', note: 'dup' }, report, n, ctx()).title, 'Report closed');
  assert.equal(F.mapReportUpdate({ ...base, status: null, note: 'hi' }, report, n, ctx()).title, 'New note on your report');
  assert.equal(F.mapReportUpdate({ ...base, status: null, note: 'hi' }, report, n, ctx(), { handling: true }).title, "New note on a case you're handling");
  const orphan = F.mapReportUpdate({ ...base, user_id: null, status: null, note: 'hi' }, report, n, ctx());
  assert.equal(orphan.body, 'RPT-1 · hi');
  assert.equal(orphan.pushed, false);
});

test('appointment mappers: status ids carry the date; reminders fire only when due', () => {
  const start = NOW + 20 * HOUR;
  const a = { id: 'a1', pet_id: 'p', vet_id: 'v', appointment_date: new Date(start).toISOString(), status: 'confirmed', updated_at: '2026-12-16T06:00:00Z', created_at: '2026-12-10T06:00:00Z' };
  const n = names({ users: [['v', { name: 'Sara', role: 'vet' }]], pets: [['p', 'Bruno']] });
  const s = F.mapAppointmentStatus(a, n, ctx());
  assert.equal(s.id, `appointment_status:a1:confirmed:${start}`);
  assert.match(s.body, /^Dr\. Sara confirmed Bruno's visit on /);
  assert.equal(F.mapAppointmentStatus({ ...a, status: 'cancelled' }, n, ctx()).body.endsWith('was cancelled.'), true);
  assert.equal(F.mapAppointmentStatus({ ...a, status: 'completed', diagnosis: 'x' }, n, ctx()).body, 'Dr. Sara added visit notes for Bruno');
  assert.equal(F.mapAppointmentStatus({ ...a, status: 'completed' }, F.emptyNames(), ctx()).body, "Your pet's visit was marked completed");
  assert.equal(F.mapAppointmentStatus({ ...a, status: 'pending' }, n, ctx()), null);

  const r = F.mapAppointmentReminders(a, n, ctx());
  assert.deepEqual(r.map((x) => x.id), [`appointment_reminder:a1:24h:${start}`]);
  assert.equal(r[0].at, new Date(start - 24 * HOUR).toISOString());
  assert.equal(r[0].pushed, true);
  assert.equal(r[0].title, 'Vet appointment tomorrow');
  assert.equal(F.mapAppointmentReminders(a, n, ctx({ role: 'ngo' }))[0].pushed, false);
  const soon = { ...a, appointment_date: new Date(NOW + 30 * MIN).toISOString(), created_at: new Date(NOW - 2 * HOUR).toISOString() };
  const both = F.mapAppointmentReminders(soon, n, ctx());
  assert.deepEqual(both.map((x) => x.id.split(':')[2]), ['24h', '1h']);
  // Booked after the 24 h mark: dated at the booking, not sent to the phone, says "today".
  assert.equal(both[0].at, soon.created_at);
  assert.equal(both[0].pushed, false);
  assert.equal(both[0].title, 'Vet appointment today');
  assert.equal(both[1].pushed, true);
  assert.equal(both[1].at, new Date(NOW - 30 * MIN).toISOString());
  // Booked within the last hour: only the 1 h item, dated at the booking, not pushed.
  const late = F.mapAppointmentReminders({ ...soon, created_at: new Date(NOW - 10 * MIN).toISOString() }, n, ctx());
  assert.deepEqual(late.map((x) => [x.id.split(':')[2], x.pushed, x.at]), [['1h', false, new Date(NOW - 10 * MIN).toISOString()]]);
  assert.equal(F.mapAppointmentReminders({ ...a, appointment_date: new Date(NOW + 30 * HOUR).toISOString() }, n, ctx()).length, 0);
});

test('mapVaccineDue: stages, deterministic PKT-midnight `at`, undated / not_started / far items excluded', () => {
  const today = clinicToday(NOW);
  const v = (days, extra = {}) => ({
    pet_id: 'p', pet_name: 'Bruno', vaccine_key: 'rabies', vaccine_name: 'Rabies',
    status: days < 0 ? 'overdue' : 'due_soon', next_due_date: addDays(today, days), days_until: days, ...extra,
  });
  const over = F.mapVaccineDue(v(-3), ctx());
  assert.equal(over.id, `vaccine_due:p:rabies:overdue:${addDays(today, -3)}`);
  assert.equal(over.at, new Date(clinicToEpoch(addDays(today, -2), 0)).toISOString());
  assert.equal(over.title, 'Vaccine overdue');
  const due = F.mapVaccineDue(v(0), ctx());
  assert.equal(due.id, `vaccine_due:p:rabies:due:${today}`);
  assert.equal(due.title, 'Vaccine due today');
  assert.ok(isPktMidnight(due.at));
  const soon = F.mapVaccineDue(v(3), ctx());
  assert.equal(soon.title, 'Vaccine due in 3 days');
  assert.equal(soon.at, new Date(clinicToEpoch(addDays(today, -4), 0)).toISOString());
  assert.equal(F.mapVaccineDue(v(1), ctx()).title, 'Vaccine due in 1 day');
  assert.equal(soon.pushed, true);
  assert.equal(F.mapVaccineDue(v(3), ctx({ role: 'vet' })).pushed, false);
  assert.deepEqual(soon.target, { tab: 'HomeTab', screen: 'Vaccination', params: { petId: 'p', vaccineKey: 'rabies' } });
  assert.equal(F.mapVaccineDue(v(8), ctx()), null);
  assert.equal(F.mapVaccineDue({ ...v(0), next_due_date: null, days_until: null, status: 'not_started' }, ctx()), null);
});

test('adoption + donation mappers', () => {
  const n = names({ listings: [['l', 'Milo']], users: [['req', { name: 'Ali', role: 'user' }]], campaigns: [['c', 'Winter food']] });
  const ok = F.mapAdoptionDecision({ id: 'q', listing_id: 'l', status: 'approved', decision_note: 'Come Friday', updated_at: '2026-12-15T00:00:00Z' }, n, ctx());
  assert.equal(ok.id, 'adoption_decision:q:approved');
  assert.equal(ok.body, 'Your application for Milo was approved. Come Friday');
  const no = F.mapAdoptionDecision({ id: 'q', listing_id: 'l', status: 'rejected', updated_at: '2026-12-15T00:00:00Z' }, n, ctx());
  assert.equal(no.body, 'Your application for Milo was not accepted.');
  assert.equal(no.tone, 'rose');

  const apps = F.mapAdoptionApplication({ id: 'q', listing_id: 'l', requester_id: 'req', status: 'withdrawn', created_at: '2026-12-14T00:00:00Z', updated_at: '2026-12-15T00:00:00Z' }, n, ctx());
  assert.deepEqual(apps.map((i) => i.id), ['adoption_application:q', 'adoption_withdrawn:q']);
  assert.equal(apps[0].body, 'Ali applied to adopt Milo.');
  assert.deepEqual(apps[0].target.params, { listingId: 'l', petName: 'Milo' });
  // Created before the window: only the withdrawal.
  const old = F.mapAdoptionApplication({ id: 'q', listing_id: 'l', requester_id: 'req', status: 'withdrawn', created_at: '2026-10-01T00:00:00Z', updated_at: '2026-12-15T00:00:00Z' }, n, ctx());
  assert.deepEqual(old.map((i) => i.type), ['adoption_withdrawn']);

  const rec = F.mapDonation({ id: 'd', amount: '1000', status: 'completed', campaign_id: 'c', receipt_number: 'DON-1', created_at: '2026-12-15T00:00:00Z', completed_at: '2026-12-15T00:01:00Z' }, n, ctx());
  assert.equal(rec.body, 'Rs 1,000 to Winter food · Receipt DON-1');
  assert.equal(rec.pushed, true);
  assert.equal(rec.at, '2026-12-15T00:01:00.000Z');
  const general = F.mapDonation({ id: 'd', amount: 50, status: 'failed', campaign_id: null, failure_reason: 'Card declined', created_at: '2026-12-15T00:00:00Z' }, n, ctx());
  assert.equal(general.body, 'Rs 50 to General fund. Card declined');
  assert.equal(general.pushed, false);
  assert.equal(F.mapDonation({ id: 'd', amount: 50, status: 'pending', created_at: '2026-12-15T00:00:00Z' }, n, ctx()), null);
});

test('mapNewReport suffixes; mapCampaignDonation masks anonymous donors; digest per PKT day', () => {
  const r = { id: 'r', report_number: 'RPT-9', species: null, urgency: 'critical', status: 'pending', assigned_to: null, address: 'x'.repeat(100), created_at: '2026-12-16T00:00:00Z' };
  const a = F.mapNewReport(r, ctx({ role: 'ngo' }));
  assert.equal(a.title, 'Urgent street report');
  assert.equal(a.tone, 'rose');
  assert.ok(a.body.startsWith('RPT-9 · Animal · '));
  assert.ok(a.body.length < 90);
  assert.ok(F.mapNewReport({ ...r, assigned_to: 'me' }, ctx({ role: 'ngo' })).body.endsWith(' · Assigned to you'));
  assert.ok(F.mapNewReport({ ...r, assigned_to: 'x' }, ctx({ role: 'ngo' })).body.endsWith(' · Taken by another rescuer'));
  assert.ok(F.mapNewReport({ ...r, assigned_to: 'x' }, ctx({ role: 'admin' })).body.endsWith(' · Assigned'));
  assert.equal(F.mapNewReport({ ...r, status: 'in_progress' }, ctx({ role: 'ngo' })).tone, 'butter');

  const n = names({ users: [['donor', { name: 'Zara', role: 'user' }]], campaigns: [['c', 'Shelter']] });
  const anon = F.mapCampaignDonation({ id: 'd', campaign_id: 'c', amount: 500, donor_id: 'donor', is_anonymous: true, completed_at: '2026-12-16T00:00:00Z' }, n, ctx({ role: 'ngo' }));
  assert.equal(anon.body, 'Anonymous gave Rs 500 to Shelter');
  assert.equal(anon.meta.actorName, undefined);
  assert.equal(F.mapCampaignDonation({ id: 'd', campaign_id: 'c', amount: 500, donor_id: 'donor', is_anonymous: false, completed_at: '2026-12-16T00:00:00Z' }, n, ctx()).body, 'Zara gave Rs 500 to Shelter');

  // PKT day boundary: 18:59Z is still the 16th in PKT, 19:00Z is the 17th.
  const now = Date.parse('2026-12-17T10:00:00Z');
  const digest = F.mapDonationsDigest([
    { amount: 100, completed_at: '2026-12-16T19:00:00Z' },
    { amount: 50.5, completed_at: '2026-12-17T09:00:00Z' },
    { amount: 25, completed_at: '2026-12-16T18:59:00Z' },
    { amount: 1, completed_at: '2026-12-01T00:00:00Z' }, // older than 7 days
  ], ctx({ role: 'admin', now, since: now - 30 * DAY }));
  assert.deepEqual(digest.map((i) => i.id).sort(), ['donations_digest:2026-12-16:1', 'donations_digest:2026-12-17:2']);
  const today = digest.find((i) => i.meta.date === '2026-12-17');
  assert.equal(today.title, 'Donations today');
  assert.equal(today.body, '2 donations · Rs 150.5 total');
  assert.equal(today.at, '2026-12-17T09:00:00.000Z');
  assert.equal(digest.find((i) => i.meta.date === '2026-12-16').title, 'Donations on Wed 16 Dec');
  assert.equal(F.mapDonationsDigest([], ctx({ role: 'admin' })).length, 0);
  assert.equal(F.mapVetToday(0, ctx({ role: 'vet' })), null);
  assert.equal(F.mapVetToday(2, ctx({ role: 'vet' })).id, `vet_today:${clinicToday(NOW)}:2`);
});

test('mergeItems: dedupe (first wins), clamp to now, sort at desc then id asc, cut', () => {
  const it = (id, at, extra = {}) => ({ id, at, title: id, ...extra });
  const out = F.mergeItems([
    it('b', '2026-12-16T06:00:00Z'),
    it('a', '2026-12-16T06:00:00Z'),
    it('c', '2026-12-16T05:00:00Z'),
    it('a', '2026-12-16T08:00:00Z', { title: 'dup' }),
    it('future', '2026-12-17T00:00:00Z'),
    it('bad', 'not a date'),
    null,
  ], 10, NOW);
  assert.deepEqual(out.map((i) => i.id), ['future', 'a', 'b', 'c']);
  assert.equal(out[0].at, new Date(NOW).toISOString());
  assert.equal(out.find((i) => i.id === 'a').title, 'a');
  assert.equal(F.mergeItems(out, 2, NOW).length, 2);
});

test('cleanMeta keeps only allowed keys', () => {
  assert.deepEqual(F.cleanMeta({ reportId: 'r', email: 'x@y', phone: '1', address: 'z', amount: 0, petName: null }), { reportId: 'r', amount: 0 });
});
