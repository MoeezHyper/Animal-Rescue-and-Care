// Appointments use the vet's own time zone (vet_profiles.time_zone, migration
// 006): booking checks a slot against the vet's local hours, and "completed on
// or after its date" and the follow-up check use the vet's local date. Vets
// without a zone, and every vet before 006 is run, keep Pakistan time.
//
// The clock is moved (Date.now + an offset) so the DST change in London is
// always inside the 90-day booking window, whatever day the tests run.
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const path = require('path');
const { startHarness } = require('./helpers/harness');

const id = () => crypto.randomUUID();

const owner = { id: id(), email: 'owner@x.test', name: 'Olivia', role: 'user' };
const londonVet = { id: id(), email: 'london@x.test', name: 'Lucy', role: 'vet' };
const karachiVet = { id: id(), email: 'karachi@x.test', name: 'Kamran', role: 'vet' };
const users = [owner, londonVet, karachiVet];

// 09:00 to 17:00 every day in 60 minute slots, in each vet's own zone.
const allDays = (vetId) => [0, 1, 2, 3, 4, 5, 6].map((d) => ({
  id: id(), vet_id: vetId, day_of_week: d, start_time: '09:00:00', end_time: '17:00:00', slot_minutes: 60,
}));

const NOT_MIGRATED = { columns: { vet_profiles: ['time_zone'], street_reports: ['country_code'] } };

let h;
let cache;
let caps;
const realNow = Date.now;

test.before(async () => {
  h = await startHarness();
  cache = require(path.join(__dirname, '..', 'utils', 'cache'));
  caps = require(path.join(__dirname, '..', 'utils', 'schemaCaps'));
});
test.after(async () => {
  Date.now = realNow;
  await h.close();
});
test.afterEach(() => { Date.now = realNow; });

/** Pretend it is `iso` now (the clock keeps ticking from there). */
const setNow = (iso) => {
  const delta = Date.parse(iso) - realNow();
  Date.now = () => realNow() + delta;
};

const pet = { id: id(), owner_id: owner.id, name: 'Bella', species: 'dog' };

const seed = ({ migrated = true, appointments = [] } = {}) => {
  cache.clear();
  h.fake.reset({
    users,
    pets: [pet],
    appointments,
    vet_profiles: [
      { user_id: londonVet.id, clinic_name: 'Paws London', ...(migrated ? { time_zone: 'Europe/London' } : {}) },
      { user_id: karachiVet.id, clinic_name: 'Paws Karachi', ...(migrated ? { time_zone: null } : {}) },
    ],
    vet_availability: [...allDays(londonVet.id), ...allDays(karachiVet.id)],
  });
  caps.reset({ cancelAudit: true, goalReached: true, readState: true });
  if (!migrated) h.fake.hooks.missing = NOT_MIGRATED;
};

const book = (vet, when) => h.post('/api/appointments', {
  pet_id: pet.id, vet_id: vet.id, appointment_date: when, reason: 'Check-up',
}, owner);

test('a London vet is booked in London time on both sides of the DST change', async () => {
  // Saturday 20 March 2027; London moves to BST on Sunday 28 March.
  setNow('2027-03-20T12:00:00Z');
  seed();

  // Friday 26 March (GMT): 09:00 London is 09:00 UTC.
  let r = await book(londonVet, '2027-03-26T09:00:00.000Z');
  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.equal(r.body.appointment.appointment_date, '2027-03-26T09:00:00+00:00');

  // Monday 29 March (BST): 09:00 London is 08:00 UTC.
  r = await book(londonVet, '2027-03-29T08:00:00.000Z');
  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.equal(r.body.appointment.appointment_date, '2027-03-29T09:00:00+01:00');
  assert.equal(r.body.appointment.duration_minutes, 60);

  // 08:00 London in winter is before opening time.
  r = await book(londonVet, '2027-03-26T08:00:00.000Z');
  assert.equal(r.status, 409, JSON.stringify(r.body));
  // 16:00 UTC in summer is 17:00 London: closing time, no slot.
  r = await book(londonVet, '2027-03-29T16:00:00.000Z');
  assert.equal(r.status, 409, JSON.stringify(r.body));
  // 09:00 Pakistan time (04:00 UTC) is the middle of the night in London.
  r = await book(londonVet, '2027-03-26T04:00:00.000Z');
  assert.equal(r.status, 409, JSON.stringify(r.body));
});

test('a vet without a zone keeps Pakistan time', async () => {
  setNow('2027-03-20T12:00:00Z');
  seed();
  let r = await book(karachiVet, '2027-03-26T04:00:00.000Z');
  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.equal(r.body.appointment.appointment_date, '2027-03-26T09:00:00+05:00');
  // 09:00 UTC is 14:00 in Karachi: also a slot (09:00 to 17:00 PKT).
  r = await book(karachiVet, '2027-03-29T09:00:00.000Z');
  assert.equal(r.status, 201, JSON.stringify(r.body));
  // 13:00 UTC is 18:00 in Karachi: closed.
  r = await book(karachiVet, '2027-03-29T13:00:00.000Z');
  assert.equal(r.status, 409, JSON.stringify(r.body));
});

test('before migration 006 a London vet is still booked in Pakistan time', async () => {
  setNow('2027-03-20T12:00:00Z');
  seed({ migrated: false });
  let r = await book(londonVet, '2027-03-29T04:00:00.000Z');
  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.equal(r.body.appointment.appointment_date, '2027-03-29T09:00:00+05:00');
  r = await book(londonVet, '2027-03-29T16:00:00.000Z');
  assert.equal(r.status, 409, JSON.stringify(r.body));
});

test('rescheduling checks the London vet\'s hours too', async () => {
  setNow('2027-03-20T12:00:00Z');
  const appt = {
    id: id(), pet_id: pet.id, owner_id: owner.id, vet_id: londonVet.id,
    appointment_date: '2027-03-26T09:00:00+00:00', duration_minutes: 60, reason: 'Check-up', status: 'confirmed',
  };
  seed({ appointments: [appt] });
  let r = await h.patch(`/api/appointments/${appt.id}`, { appointment_date: '2027-03-26T04:00:00.000Z' }, owner);
  assert.equal(r.status, 409, JSON.stringify(r.body));
  r = await h.patch(`/api/appointments/${appt.id}`, { appointment_date: '2027-03-29T15:00:00.000Z' }, owner);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.appointment.appointment_date, '2027-03-29T16:00:00+01:00');
});

test('completion and the follow-up date use the vet\'s own date', async () => {
  // 20:00 UTC on 10 Jan is 20:00 in London (10 Jan) but 01:00 on 11 Jan in Karachi.
  const evening = {
    id: id(), pet_id: pet.id, owner_id: owner.id, vet_id: londonVet.id,
    appointment_date: '2027-01-10T20:00:00+00:00', duration_minutes: 60, reason: 'Check-up', status: 'confirmed',
  };
  // 09:00 London on 11 Jan.
  const tomorrow = {
    id: id(), pet_id: pet.id, owner_id: owner.id, vet_id: londonVet.id,
    appointment_date: '2027-01-11T09:00:00+00:00', duration_minutes: 60, reason: 'Check-up', status: 'confirmed',
  };
  // 18:00 UTC on 10 Jan: 10 Jan in London, still 10 Jan (23:00) in Karachi.
  setNow('2027-01-10T18:00:00Z');
  seed({ appointments: [evening, tomorrow] });

  // On the vet's day it can be completed, with a follow-up the same day.
  let r = await h.patch(`/api/appointments/${evening.id}`, {
    status: 'completed', diagnosis: 'Healthy', follow_up_date: '2027-01-10',
  }, londonVet);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(h.fake.db.appointments.find((a) => a.id === evening.id).status, 'completed');

  // Tomorrow's visit (London date) can't be completed yet.
  r = await h.patch(`/api/appointments/${tomorrow.id}`, { status: 'completed' }, londonVet);
  assert.equal(r.status, 400, JSON.stringify(r.body));
  assert.equal(r.body.message, 'An appointment can only be completed on or after its date');
});

test('for a Karachi vet the same evening visit is the next day, as before', async () => {
  const evening = {
    id: id(), pet_id: pet.id, owner_id: owner.id, vet_id: karachiVet.id,
    appointment_date: '2027-01-10T20:00:00+00:00', duration_minutes: 60, reason: 'Check-up', status: 'confirmed',
  };
  setNow('2027-01-10T18:00:00Z');
  seed({ appointments: [evening] });
  const r = await h.patch(`/api/appointments/${evening.id}`, { status: 'completed' }, karachiVet);
  assert.equal(r.status, 400, JSON.stringify(r.body));
  assert.equal(r.body.message, 'An appointment can only be completed on or after its date');
});
