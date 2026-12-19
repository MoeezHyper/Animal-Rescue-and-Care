// PATCH /api/appointments/:id through the real Express app and the fake
// Supabase client: who may cancel or reschedule a visit, and the plain error
// strings the app shows.
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const path = require('path');
const { startHarness } = require('./helpers/harness');
const { clinicToday, addDays, clinicToEpoch, toClinicIso } = require('../utils/slots');

const id = () => crypto.randomUUID();

const owner = { id: id(), email: 'owner@x.test', name: 'Olivia', role: 'user' };
const vet = { id: id(), email: 'vet@x.test', name: 'Sara', role: 'vet' };
const admin = { id: id(), email: 'admin@x.test', name: 'Admin', role: 'admin' };
const admin2 = { id: id(), email: 'admin2@x.test', name: 'Second admin', role: 'admin' };
const users = [owner, vet, admin, admin2];

// A visit a few days ahead at 10:00 clinic time, and a free slot at 11:00 the
// same day (the vet works 09:00 to 17:00 every day in 30 minute slots).
const day = addDays(clinicToday(), 3);
const at = (minutes) => toClinicIso(clinicToEpoch(day, minutes));
const visitStart = at(10 * 60);
const freeSlot = at(11 * 60);
const availability = [0, 1, 2, 3, 4, 5, 6].map((d) => ({
  id: id(), vet_id: vet.id, day_of_week: d, start_time: '09:00:00', end_time: '17:00:00', slot_minutes: 30,
}));

let h;
let cache;
let caps;

test.before(async () => {
  h = await startHarness();
  cache = require(path.join(__dirname, '..', 'utils', 'cache'));
  caps = require(path.join(__dirname, '..', 'utils', 'schemaCaps'));
});
test.after(async () => { await h.close(); });

const seed = (bookedBy) => {
  cache.clear();
  caps.reset({ cancelAudit: true, goalReached: true, readState: true });
  const pet = { id: id(), owner_id: bookedBy.id, name: 'Bella', species: 'dog' };
  const appt = {
    id: id(), pet_id: pet.id, owner_id: bookedBy.id, vet_id: vet.id,
    appointment_date: visitStart, duration_minutes: 30, reason: 'Check-up', status: 'confirmed',
  };
  h.fake.reset({ users, pets: [pet], appointments: [appt] });
  // Not one of the fake's default tables; reset() leaves it alone, so set it each time.
  h.fake.db.vet_availability = availability.map((r) => ({ ...r }));
  return appt;
};
const row = (appt) => h.fake.db.appointments.find((a) => a.id === appt.id);

test('an admin who booked the visit can reschedule it like an owner', async () => {
  const appt = seed(admin);
  const r = await h.patch(`/api/appointments/${appt.id}`, { appointment_date: freeSlot }, admin);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(Date.parse(row(appt).appointment_date), Date.parse(freeSlot));
  // A moved visit goes back to the vet for confirmation, as for any owner.
  assert.equal(row(appt).status, 'pending');
});

test('an admin who booked the visit can cancel it like an owner', async () => {
  const appt = seed(admin);
  const r = await h.patch(`/api/appointments/${appt.id}`, { status: 'cancelled' }, admin);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(row(appt).status, 'cancelled');
  assert.equal(row(appt).cancelled_by, admin.id);
});

test('an admin cannot reschedule someone else\'s visit', async () => {
  const appt = seed(owner);
  const r = await h.patch(`/api/appointments/${appt.id}`, { appointment_date: freeSlot }, admin2);
  assert.equal(r.status, 403, JSON.stringify(r.body));
  assert.equal(row(appt).appointment_date, visitStart);
});

test('an admin who booked the visit still changes other fields as staff', async () => {
  const appt = seed(admin);
  const r = await h.patch(`/api/appointments/${appt.id}`, { notes: 'Bring the vaccine card' }, admin);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(row(appt).notes, 'Bring the vaccine card');
});

test('the owner can still reschedule and cancel', async () => {
  let appt = seed(owner);
  let r = await h.patch(`/api/appointments/${appt.id}`, { appointment_date: freeSlot }, owner);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  appt = seed(owner);
  r = await h.patch(`/api/appointments/${appt.id}`, { status: 'cancelled' }, owner);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(row(appt).status, 'cancelled');
});

test('the vet keeps the staff rules', async () => {
  // Cancel still works (confirmed -> cancelled is an allowed change).
  let appt = seed(owner);
  let r = await h.patch(`/api/appointments/${appt.id}`, { status: 'cancelled' }, vet);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(row(appt).status, 'cancelled');

  // A vet cannot move the visit.
  appt = seed(owner);
  r = await h.patch(`/api/appointments/${appt.id}`, { appointment_date: freeSlot }, vet);
  assert.equal(r.status, 403, JSON.stringify(r.body));

  // A finished visit can't be changed again, in plain words.
  appt = seed(owner);
  row(appt).status = 'cancelled';
  r = await h.patch(`/api/appointments/${appt.id}`, { status: 'confirmed' }, vet);
  assert.equal(r.status, 400);
  assert.equal(r.body.message, "This visit can't be marked confirmed now.");
});

test('the follow-up date error is in plain words', async () => {
  const appt = seed(owner);
  row(appt).appointment_date = toClinicIso(clinicToEpoch(clinicToday(), 0) - 2 * 24 * 3600 * 1000);
  const r = await h.patch(`/api/appointments/${appt.id}`, {
    status: 'completed', diagnosis: 'Healthy', follow_up_date: addDays(clinicToday(), -10),
  }, vet);
  assert.equal(r.status, 400, JSON.stringify(r.body));
  assert.equal(r.body.message, "The follow-up date can't be before the visit.");
});

test('booking without a pet or vet asks for both', async () => {
  seed(owner);
  const r = await h.post('/api/appointments', { reason: 'Check-up' }, owner);
  assert.equal(r.status, 400);
  assert.equal(r.body.message, 'Please choose a pet and a vet.');
});
